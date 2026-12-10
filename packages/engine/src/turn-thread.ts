import type { PubSub } from "@dougbot/adapters";
import { type Database, type Executor, eq, rowsOf, schema, sql } from "@dougbot/db";
import { publishChannelEvent } from "./events";
import { FOLLOW_UP_JOB } from "./follow-through";
import { inChannelRun } from "./run-scope";
import { workTopic } from "./works";

/** A run still at work this long after its first line in the channel goes on in that line's thread (ADR 0261). */
export const TURN_THREAD_AFTER_MS = 30_000;

/**
 * A run a person asked in a regular channel's main timeline posts its first words there ("Vou levantar os números
 * agora."); everything it posts after them goes in the thread under that message (ADR 0261). From the post on, the
 * message is the run's thread root and the run answers under it (`reply_in_thread`, ADR 0214), so its later messages,
 * cards, files and live events land there by `replyThreadOf`. The message keeps who asked (`meta.turnThread.askedBy`,
 * read by `askedBy`): their next messages in the main timeline still reach the run. They follow the thread, so its
 * replies count as unread for them. DMs, task, file and code conversations, threads, long work and background runs are
 * never moved. Returns whether it answers under the message now, also when it already did (two callers may race).
 */
export async function openTurnThread(tx: Executor, runId: string, messageId: string): Promise<boolean> {
  const rows = rowsOf<{ asker: string }>(
    await tx.execute(sql`with candidates as (
        select r.id, q.author_user_id as asker
        from agent_runs r, messages m, messages q, channels c
        where r.id = ${runId}::uuid and r.status in ('queued', 'running') and r.work_id is null and not r.background
          and ${inChannelRun(sql`r`)}
          and m.org_id = r.org_id and m.id = ${messageId}::uuid
          and m.channel_id = r.channel_id and m.thread_id is null
          and q.org_id = r.org_id and q.id = r.trigger_message_id and q.author_type = 'person'
          and c.id = r.channel_id and c.kind = 'channel'
      ), moved as (
        update agent_runs r set thread_root_id = ${messageId}::uuid, reply_in_thread = true, updated_at = now()
        where exists (select 1 from candidates cand where cand.id = r.id)
        returning r.id, r.org_id, r.channel_id
      ), marked as (
        update messages mm set meta = mm.meta || jsonb_build_object('turnThread', jsonb_build_object('askedBy', (select cand.asker from candidates cand)))
        where mm.id = ${messageId}::uuid and exists (select 1 from moved mv where mv.org_id = mm.org_id)
        returning mm.id
      ), followed as (
        insert into thread_follows (org_id, channel_id, root_message_id, user_id, following)
        select mv.org_id, mv.channel_id, ${messageId}::uuid, cand.asker, true from moved mv
        join candidates cand on cand.id = mv.id
        on conflict do nothing
        returning user_id
      )
      select cand.asker from moved mv join candidates cand on cand.id = mv.id
      union all
      select null from agent_runs r where r.id = ${runId}::uuid and r.thread_root_id = ${messageId}::uuid
        and r.reply_in_thread and not exists (select 1 from moved)`),
  );
  return rows.length > 0;
}

/**
 * The run's first line went out in the channel and it is still at work `TURN_THREAD_AFTER_MS` later: the rest goes
 * in that line's thread, its live row with it, and the executor holding the run follows (`run.moved`, `adoptWork`).
 * A run that ended, posted its second message (which moved it) or moved elsewhere meanwhile is left as it is.
 */
export async function openTurnThreadAfterWork(db: Database, pubsub: PubSub | undefined, runId: string, lineId: string) {
  const [run] = await db
    .select({
      channelId: schema.agentRuns.channelId,
      agentId: schema.agentRuns.agentId,
      threadRootId: schema.agentRuns.threadRootId,
      replyInThread: schema.agentRuns.replyInThread,
    })
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, runId));
  if (!run || (run.replyInThread && run.threadRootId === lineId)) return false;
  if (!(await db.transaction((tx) => openTurnThread(tx, runId, lineId)))) return false;
  if (pubsub) {
    const at = { channelId: run.channelId, agentId: run.agentId, runId };
    await publishChannelEvent(pubsub, { type: "agent.idle", ...at, threadId: null });
    await publishChannelEvent(pubsub, { type: "agent.thinking", ...at, threadId: lineId });
    await pubsub.publish(workTopic(runId), { type: "run.moved", runId }).catch(() => {});
  }
  return true;
}

/**
 * A run that moved under its first message and posted nothing more there goes back to answering in the main timeline
 * when it ends: a run whose one message was its answer ends as it always did, so Continuar, a retry or a hand-on from
 * it is placed in the main timeline. Returns whether it went back.
 */
export async function closeEmptyTurnThread(tx: Executor, runId: string): Promise<boolean> {
  const rows = rowsOf<{ id: string }>(
    await tx.execute(sql`update agent_runs r set thread_root_id = r.trigger_message_id, reply_in_thread = false,
        updated_at = now()
      where r.id = ${runId}::uuid and r.reply_in_thread and r.thread_root_id <> r.trigger_message_id
        and exists (select 1 from messages root where root.org_id = r.org_id and root.id = r.thread_root_id
          and root.meta ? 'turnThread')
        and not exists (select 1 from messages t where t.org_id = r.org_id and t.channel_id = r.channel_id
          and t.thread_id = r.thread_root_id)
      returning r.id`),
  );
  return rows.length > 0;
}

/**
 * A run that answered in a thread of its own (under its first line, ADR 0261, or under the message that asked it,
 * ADR 0214) ended done, and nothing there waits: no run at work or waiting, no open question, no pending approval, no
 * open request to another agent, no return (`follow_up`) still to come, and no task holding the thread
 * (`docs/adr/doug-0018-tasks-hold-threads.md`). The thread closes itself, as "Fechar" does but by nobody (`closed_by`
 * null), and anyone's reply reopens it. A thread a person started with "Responder" is never the run's own (its runs
 * answer there without `reply_in_thread`), nor is a mission's, a work's or a background run's. The apps hear it at
 * once. Returns the thread that closed.
 */
export async function closeDoneTurnThread(
  db: Executor,
  pubsub: PubSub | undefined,
  runId: string,
): Promise<{ channelId: string; threadId: string } | null> {
  const [row] = rowsOf<{ channel_id: string; root_message_id: string }>(
    await db.execute(sql`with r as (
        select r.org_id, r.channel_id, r.thread_root_id from agent_runs r
        join channels c on c.id = r.channel_id and c.kind = 'channel'
        where r.id = ${runId}::uuid and r.status = 'done' and r.reply_in_thread and r.work_id is null
          and not r.background
      ), quiet as (
        select r.* from r
        where exists (select 1 from messages t where t.org_id = r.org_id and t.channel_id = r.channel_id
            and t.thread_id = r.thread_root_id and t.deleted_at is null)
          and not exists (select 1 from agent_runs o where o.org_id = r.org_id and o.thread_root_id = r.thread_root_id
            and o.id <> ${runId}::uuid and o.status in ('queued', 'running', 'waiting_approval', 'waiting_input'))
          and not exists (select 1 from agent_questions q where q.org_id = r.org_id and q.thread_id = r.thread_root_id
            and q.status = 'open' and q.expires_at > now())
          and not exists (select 1 from approvals a where a.org_id = r.org_id and a.thread_root_id = r.thread_root_id
            and a.status = 'pending')
          and not exists (select 1 from agent_consultations hc join agent_runs ar on ar.id = hc.asker_run_id
            where hc.org_id = r.org_id and hc.status = 'open' and ar.org_id = r.org_id
              and ar.thread_root_id = r.thread_root_id)
          and not exists (select 1 from messages fm where fm.org_id = r.org_id and fm.channel_id = r.channel_id
            and fm.thread_id = r.thread_root_id and fm.meta->'notice'->>'kind' = 'follow_up'
            and exists (select 1 from outbox o where o.kind = ${FOLLOW_UP_JOB} and o.status in ('pending', 'processing')
              and o.payload->>'messageId' = fm.id::text))
          and not exists (select 1 from issues i where i.org_id = r.org_id and i.thread_root_id = r.thread_root_id)
      )
      insert into threads (id, org_id, channel_id, root_message_id, state, closed_at)
      select gen_random_uuid(), org_id, channel_id, thread_root_id, 'closed', now() from quiet
      on conflict (org_id, root_message_id) do update set state = 'closed', closed_by = null, closed_at = now(),
        resolved_suggested_at = null, updated_at = now()
        where threads.state = 'open'
      returning channel_id, root_message_id`),
  );
  if (!row) return null;
  const closed = { channelId: row.channel_id, threadId: row.root_message_id };
  if (pubsub)
    await publishChannelEvent(pubsub, { type: "thread.updated", ...closed, change: "closed", state: "closed" });
  return closed;
}
