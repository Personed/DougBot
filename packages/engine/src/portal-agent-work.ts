import { type Database, type Executor, rowsOf, sql } from "@talos/db";

/**
 * An agent put on a card of the portal (docs/adr/doug-0104-portal-agent-queue.md): where its work on the card's task
 * stands. `working`: a run of it is on the task now. `queued`: the task waits its turn, either parked behind the
 * agent's other work (`agents.task_limit`) or with its run in line for the agent's computer; `place` is its turn
 * among the agent's posts waiting so, the earliest production day first (1: next).
 */
export interface PortalAgentWork {
  agentId: string;
  state: "working" | "queued";
  place: number | null;
}

/** The outbox job of a parked wake, the same as dispatch's `INBOX_JOB` (kept here so neither module imports the other). */
const PARKED_JOB = "agent_inbox.deliver";

/** No production day sorts after every day. */
const NO_DAY = "9999-12-31";

/**
 * Each open portal task with an agent at work on it or waiting for it, by task id. Read from the agent's last start on
 * the task (`agent_asked`): its runs in that conversation and its parked wake. Only the task's lead counts.
 */
export async function portalAgentWork(db: Executor, orgId: string): Promise<Map<string, PortalAgentWork>> {
  const rows = rowsOf<{
    issue_id: string;
    agent_id: string;
    due: string | null;
    asked_at: string;
    run_state: "working" | "line" | null;
    parked: boolean;
  }>(
    await db.execute(sql`
      with lead as (
        select distinct on (ia.issue_id) ia.issue_id, ia.assignee_id::text as agent_id
        from issue_assignees ia
        join issues i on i.id = ia.issue_id
        where i.org_id = ${orgId}::uuid and i.source->>'type' = 'portal' and i.status not in ('done', 'canceled')
        order by ia.issue_id, ia.position, ia.created_at
      ), asked as (
        select distinct on (a.issue_id) a.issue_id, l.agent_id, a.data->>'channelId' as channel_id,
          coalesce(a.data->>'threadId', a.data->>'messageId') as root_id, a.data->>'messageId' as message_id,
          a.created_at as asked_at
        from issue_activity a
        join lead l on l.issue_id = a.issue_id and l.agent_id = a.data->>'agentId'
        where a.org_id = ${orgId}::uuid and a.event = 'agent_asked'
        order by a.issue_id, a.created_at desc
      )
      select asked.issue_id, asked.agent_id, i.due_date::text as due, asked.asked_at::text as asked_at,
        (select case when bool_or(coalesce(r.transcript->'waitingForBrain'->>'code', '') <> 'busy') then 'working'
                     else 'line' end
           from agent_runs r
           where r.org_id = ${orgId}::uuid and r.agent_id::text = asked.agent_id
             and r.channel_id::text = asked.channel_id and r.thread_root_id::text = asked.root_id
             and r.status in ('queued', 'running')
           having count(*) > 0) as run_state,
        exists (select 1 from outbox o
           where o.org_id = ${orgId}::uuid and o.kind = ${PARKED_JOB} and o.status in ('pending', 'processing')
             and o.payload->>'agentId' = asked.agent_id and o.payload->>'messageId' = asked.message_id) as parked
      from asked join issues i on i.id = asked.issue_id`),
  );
  const out = new Map<string, PortalAgentWork>();
  const waiting = new Map<string, typeof rows>();
  for (const row of rows) {
    if (row.run_state === "working") {
      out.set(row.issue_id, { agentId: row.agent_id, state: "working", place: null });
    } else if (row.run_state === "line" || row.parked) {
      waiting.set(row.agent_id, [...(waiting.get(row.agent_id) ?? []), row]);
    }
  }
  for (const [agentId, list] of waiting) {
    list.sort(
      (a, b) => (a.due ?? NO_DAY).localeCompare(b.due ?? NO_DAY) || Date.parse(a.asked_at) - Date.parse(b.asked_at),
    );
    list.forEach((row, i) => {
      out.set(row.issue_id, { agentId, state: "queued", place: i + 1 });
    });
  }
  return out;
}

/** One task's standing (see `portalAgentWork`), or null when no agent is on it or waiting for it. */
export async function portalTaskWork(db: Executor, orgId: string, issueId: string) {
  return (await portalAgentWork(db, orgId)).get(issueId) ?? null;
}

/**
 * A parked wake for a portal task waits while the same agent has another portal task parked whose production day is
 * earlier (or the same day, asked first): the queue goes by production day, not by whichever wake looks first. False
 * for anything that isn't a portal task's start.
 */
export async function portalTaskWaitsBehind(
  db: Executor | Database,
  orgId: string,
  agentId: string,
  messageId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ ahead: boolean }>(
    await db.execute(sql`
      with mine as (
        select coalesce(i.due_date::text, ${NO_DAY}) as due, a.created_at
        from issue_activity a join issues i on i.id = a.issue_id
        where a.org_id = ${orgId}::uuid and a.event = 'agent_asked' and a.data->>'messageId' = ${messageId}
          and i.source->>'type' = 'portal'
        order by a.created_at desc limit 1
      )
      select exists (
        select 1 from mine, outbox o
        join issue_activity a on a.org_id = o.org_id and a.event = 'agent_asked'
          and a.data->>'messageId' = o.payload->>'messageId'
        join issues i on i.id = a.issue_id
        where o.org_id = ${orgId}::uuid and o.kind = ${PARKED_JOB} and o.status = 'pending'
          and o.payload->>'agentId' = ${agentId} and o.payload->>'messageId' <> ${messageId}
          and i.source->>'type' = 'portal' and i.status not in ('done', 'canceled')
          and (coalesce(i.due_date::text, ${NO_DAY}), a.created_at) < (mine.due, mine.created_at)
      ) as ahead`),
  );
  return Boolean(row?.ahead);
}

type Locale = "pt-BR" | "en";

const WORDS: Record<
  Locale,
  { working: (task: string) => string; queued: (task: string, place: number | null) => string }
> = {
  "pt-BR": {
    working: (task) => `Oi! Recebi a tarefa ${task} e já estou produzindo. Te aviso aqui quando ficar pronta.`,
    queued: (task, place) =>
      `Oi! Recebi a tarefa ${task}. Ela entrou na minha fila${place ? ` (${place}ª)` : ""}: começo assim que terminar o que estou fazendo, pela ordem das datas de produção.`,
  },
  en: {
    working: (task) => `Hi! I got task ${task} and I'm already on it. I'll tell you here when it's ready.`,
    queued: (task, place) =>
      `Hi! I got task ${task}. It's in my queue${place ? ` (#${place})` : ""}: I'll start as soon as I finish what I'm on, in order of production day.`,
  },
};

/** What the agent says to the person who put it on the card, in their language. */
export function receivedLine(
  locale: string | null | undefined,
  task: { number: number; title: string },
  work: PortalAgentWork | null,
) {
  const words = WORDS[locale?.toLowerCase().startsWith("pt") ? "pt-BR" : "en"];
  const name = `#${task.number} "${task.title.slice(0, 120)}"`;
  return work?.state === "queued" ? words.queued(name, work.place) : words.working(name);
}
