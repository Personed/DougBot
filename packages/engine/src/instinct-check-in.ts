import type { PubSub } from "@talos/adapters";
import { and, type Database, desc, type Executor, eq, isNull, rowsOf, schema, sql } from "@talos/db";
import { runAuthority } from "./authority";
import { endsAsking } from "./brakes";
import { publishDelivery } from "./delivery";
import { stillHere } from "./follow-through";
import { cutText } from "./format";
import { INSTINCT_DEFAULT } from "./instinct";
import { deliverNoticeToRun } from "./run-resume";
import { type AgentRun, replyThreadOf } from "./runs";

/**
 * Instinct mode's check-in (docs/adr/doug-0080-instinct-mode.md): a question an agent left unanswered gets one notice
 * that wakes it in that conversation, inside the person's day, never more than twice a day per person.
 */

const { agentRuns, messages, organizationMembers, organizationSettings } = schema;

/**
 * When a question nobody answered gets its one check-in: from 10 to 29 hours after the run ended (a sweep each hour
 * meets every one inside a day's window, the night being shorter than that span), only between 09:00 and 19:30 where
 * the person is, and at most two a day per person in a workspace.
 */
export const CHECK_IN = {
  afterHours: 10,
  beforeHours: 29,
  windowStart: 9 * 60,
  windowEnd: 19 * 60 + 30,
  perPersonPerDay: 2,
} as const;

/** Minutes past midnight at `timezone` (UTC when it isn't one). */
export function localMinutes(timezone: string | null | undefined, now: Date): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    return n("hour") * 60 + n("minute");
  } catch {
    return now.getUTCHours() * 60 + now.getUTCMinutes();
  }
}

export const inCheckInWindow = (timezone: string | null | undefined, now: Date) => {
  const m = localMinutes(timezone, now);
  return m >= CHECK_IN.windowStart && m < CHECK_IN.windowEnd;
};

/**
 * Words of an open proposal or commitment left waiting for the person's confirmation even when the last sentence
 * doesn't end with `?` (ADR doug-0089 §5).
 */
const OPEN_PROPOSAL_WORDS =
  /\b(deixei\s+(?:pronto|preparado|o\s+rascunho).*?(?:aprovar|confirmar|revisar)|aguardando\s+(?:sua|a\s+sua)\s+(?:aprova[çc][ãa]o|confirma[çc][ãa]o|resposta|decis[ãa]o)|assim\s+que\s+voc[êe]\s+(?:confirmar|aprovar)|me\s+avise\s+se\s+(?:aprova|podemos\s+seguir|quer\s+que\s+eu)|waiting\s+for\s+your\s+(?:approval|confirmation|go-ahead)|ready\s+for\s+your\s+(?:approval|review)|let\s+me\s+know\s+(?:once|when|if)\s+you\s+(?:approve|confirm|want\s+me\s+to\s+proceed))\b/i;

/**
 * The agent's last word in the run's conversation when it is a question, an open proposal card (unacted `block_actions`
 * or `meta.proactiveProposals`), or an explicit commitment waiting on the person, and nobody wrote since; else null.
 */
async function openQuestion(db: Executor, run: AgentRun): Promise<string | null> {
  const thread = replyThreadOf(run);
  const [last] = await db
    .select({ id: messages.id, authorAgentId: messages.authorAgentId, body: messages.body, meta: messages.meta })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, run.orgId),
        eq(messages.channelId, run.channelId),
        thread ? eq(messages.threadId, thread) : isNull(messages.threadId),
        isNull(messages.deletedAt),
        sql`${messages.meta}->'notice' is null`,
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  if (!last || last.authorAgentId !== run.agentId) return null;
  if (endsAsking(last.body) || OPEN_PROPOSAL_WORDS.test(last.body.slice(-600))) return last.body;
  const meta = (last.meta ?? {}) as {
    artifacts?: { id?: string }[];
    proactiveProposals?: unknown[];
  };
  if (Array.isArray(meta.proactiveProposals) && meta.proactiveProposals.length > 0) return last.body;
  const artifactIds = Array.isArray(meta.artifacts)
    ? meta.artifacts.map((a) => (typeof a?.id === "string" ? a.id : "")).filter(Boolean)
    : [];
  if (artifactIds.length > 0) {
    const [pendingAct] = rowsOf<{ id: string }>(
      await db.execute(sql`
        select id from ${schema.blockActions}
        where org_id = ${run.orgId}::uuid
          and artifact_id in (${sql.join(
            artifactIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})
          and done_at is null
        limit 1`),
    );
    if (pendingAct) return last.body;
  }
  return null;
}

/** The person's time zone in the workspace: their own, else the workspace's. */
async function personTimezone(db: Executor, orgId: string, userId: string): Promise<string> {
  const [row] = await db
    .select({ own: organizationMembers.timezone, org: organizationSettings.timezone })
    .from(organizationMembers)
    .leftJoin(organizationSettings, eq(organizationSettings.orgId, organizationMembers.orgId))
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
  return row?.own || row?.org || "UTC";
}

/** Check-ins this person got in the workspace in the last day. */
async function checkInsToday(db: Executor, orgId: string, userId: string, now: Date): Promise<number> {
  const [row] = rowsOf<{ n: number }>(
    await db.execute(sql`
      select count(*)::int as n from ${messages}
      where org_id = ${orgId}::uuid
        and created_at > ${new Date(now.getTime() - 24 * 3600_000)}
        and meta->'notice'->>'kind' = 'instinct_check_in'
        and meta->'notice'->'refs'->>'userId' = ${userId}`),
  );
  return row?.n ?? 0;
}

/**
 * One pass of the check-ins (the workers' `instinctCheckIns` tick): conversation runs of workspaces in instinct mode
 * that ended 10 to 29 hours ago with the agent's question as the conversation's last word, never checked in on, each
 * for a person who is in their day and hasn't had two today. Each gets the `instinct_check_in` notice, which wakes the
 * agent there (`INSTINCT_CHECK_IN_GUIDANCE`). Returns how many went out.
 */
export async function sweepInstinctCheckIns(
  deps: { db: Database; pubsub?: PubSub; maxPerDay?: number },
  now = new Date(),
) {
  const { db } = deps;
  const maxPerDay = Math.max(1, deps.maxPerDay ?? CHECK_IN.perPersonPerDay);
  const from = new Date(now.getTime() - CHECK_IN.beforeHours * 3600_000);
  const to = new Date(now.getTime() - CHECK_IN.afterHours * 3600_000);
  const candidates = rowsOf<{ id: string }>(
    await db.execute(sql`
      select r.id from ${agentRuns} r
      left join ${organizationSettings} s on s.org_id = r.org_id
      where coalesce(s.instinct_mode, ${INSTINCT_DEFAULT})
        and r.status = 'done' and not r.background and r.work_id is null
        and r.reply_message_id is not null
        and r.finished_at > ${from} and r.finished_at <= ${to}
        and not exists (
          select 1 from ${agentRuns} later
          where later.org_id = r.org_id and later.channel_id = r.channel_id
            and later.thread_root_id = r.thread_root_id and later.created_at > r.created_at)
        and not exists (
          select 1 from ${messages} m
          where m.org_id = r.org_id and m.channel_id = r.channel_id and m.created_at > r.finished_at
            and m.meta->'notice'->>'kind' = 'instinct_check_in'
            and m.meta->'notice'->'refs'->>'runId' = r.id::text)
      order by r.finished_at
      limit 200`),
  );
  let sent = 0;
  for (const { id } of candidates) {
    const [run] = await db.select().from(agentRuns).where(eq(agentRuns.id, id));
    if (!run?.finishedAt) continue;
    const question = await openQuestion(db, run);
    if (!question) continue;
    const authority = await runAuthority(db, run);
    if (authority.kind !== "person") continue;
    const personId = authority.personId;
    if (!inCheckInWindow(await personTimezone(db, run.orgId, personId), now)) continue;
    if ((await checkInsToday(db, run.orgId, personId, now)) >= maxPerDay) continue;
    if (!(await stillHere(db, run))) continue;
    const hours = Math.round((now.getTime() - run.finishedAt.getTime()) / 3600_000);
    const delivered = await db.transaction((tx) =>
      deliverNoticeToRun(tx, run, {
        kind: "instinct_check_in",
        text: cutText(question, 600),
        refs: { runId: run.id, userId: personId, hours: String(hours) },
      }),
    );
    await publishDelivery(deps.pubsub, delivered).catch(() => {});
    sent++;
  }
  return sent;
}
