import { randomUUID } from "node:crypto";
import { and, type Database, type Executor, eq, gt, inArray, lte, rowsOf, schema, sql } from "@talos/db";

/**
 * Sessions of the DougBot panel (docs/adr/doug-0079-person-browser.md, addendum 2026-12-11). Each one is the thread
 * under the first message typed in a panel (`meta.panelSession`), worked in the tab of that panel. The panel lists the
 * person's latest ones with who answers, whether its agent is at work or waits on them, and opens or focuses them.
 *
 * An agent may offer to open sessions in new tabs (`person_browser_open_sessions`): each offer is a one-use token, kept
 * as a short-lived row like the tab calls (`verifications`), that the new panel sends with its first message; the
 * server reads who offered it from the row, never from the panel.
 */

/** How long an agent's offer to open a session waits for the person's click and the new panel's first message. */
export const OPEN_SESSION_MS = 10 * 60_000;
/** At most this many sessions in one offer; and a session an agent opened opens none itself. */
export const OPEN_SESSIONS_MAX = 4;

const OPEN = "tab-open:";
/** The row's key names its workspace and person, so nobody else's message can find it, let alone spend it. */
const openKey = (orgId: string, userId: string, token: string) => `${OPEN}${orgId}:${userId}:${token}`;

export interface OpenedBy {
  agentId: string;
  runId: string;
}

/** Keeps the agent's offer for each session; returns one token per session, in order. */
export async function offerOpenedSessions(
  db: Executor,
  input: { orgId: string; userId: string; agentId: string; runId: string; count: number },
  now = Date.now(),
): Promise<string[]> {
  const tokens = Array.from({ length: Math.min(input.count, OPEN_SESSIONS_MAX) }, () => randomUUID());
  if (!tokens.length) return [];
  // Offers nobody took are dropped as new ones come, like the tab calls.
  await db
    .delete(schema.verifications)
    .where(
      and(
        sql`${schema.verifications.identifier} like ${`${OPEN}%`}`,
        lte(schema.verifications.expiresAt, new Date(now)),
      ),
    );
  await db.insert(schema.verifications).values(
    tokens.map((token) => ({
      id: randomUUID(),
      identifier: openKey(input.orgId, input.userId, token),
      value: JSON.stringify({ orgId: input.orgId, userId: input.userId, agentId: input.agentId, runId: input.runId }),
      expiresAt: new Date(now + OPEN_SESSION_MS),
    })),
  );
  return tokens;
}

/** Drops an offer's tokens the person declined or never opened. */
export async function dropOpenedSessions(
  db: Executor,
  input: { orgId: string; userId: string; tokens: string[] },
): Promise<void> {
  if (!input.tokens.length) return;
  await db.delete(schema.verifications).where(
    inArray(
      schema.verifications.identifier,
      input.tokens.map((t) => openKey(input.orgId, input.userId, t)),
    ),
  );
}

/** The offer behind a new session's first message, once: null when it isn't this person's, expired or used. */
export async function takeOpenedSession(
  db: Executor,
  input: { orgId: string; userId: string; token: string },
  now = Date.now(),
): Promise<OpenedBy | null> {
  if (!/^[0-9a-f-]{36}$/i.test(input.token)) return null;
  const [row] = await db
    .delete(schema.verifications)
    .where(
      and(
        eq(schema.verifications.identifier, openKey(input.orgId, input.userId, input.token)),
        gt(schema.verifications.expiresAt, new Date(now)),
      ),
    )
    .returning({ value: schema.verifications.value });
  if (!row) return null;
  try {
    const v = JSON.parse(row.value) as { orgId?: string; userId?: string; agentId?: string; runId?: string };
    if (!v.agentId || !v.runId) return null;
    return { agentId: v.agentId, runId: v.runId };
  } catch {
    return null;
  }
}

/** The session's state for its row: its agent at work, waiting on the person (a card), or done. */
export type PanelSessionState = "working" | "waiting" | "idle";

export interface PanelSession {
  /** The root message's id: the session's thread. */
  id: string;
  channelId: string;
  /** The agent that answers it (its first run's), null before any did. */
  agentId: string | null;
  /** What the person asked first, as typed. */
  title: string;
  startedAt: string;
  lastAt: string;
  state: PanelSessionState;
  /** The panel it was typed in (its tab link): the extension finds its tab by it. */
  tabLink: string | null;
  /** An agent opened it in a new tab. */
  openedByAgentId: string | null;
}

/**
 * The person's latest panel sessions in a workspace, newest activity first. Only their own: the root is theirs and
 * its conversation is one they still read (`channel_members`, or a channel open to the workspace).
 */
export async function panelSessions(
  db: Database,
  input: { orgId: string; userId: string; limit?: number },
): Promise<PanelSession[]> {
  const limit = Math.min(Math.max(input.limit ?? 30, 1), 50);
  const rows = rowsOf<{
    id: string;
    channel_id: string;
    body: string;
    created_at: Date | string;
    meta: Record<string, unknown> | null;
    agent_id: string | null;
    last_at: Date | string | null;
    working: boolean;
    waiting: boolean;
  }>(
    await db.execute(sql`
      select m.id, m.channel_id, m.body, m.created_at, m.meta,
        (select r.agent_id from agent_runs r where r.org_id = m.org_id and r.thread_root_id = m.id
          order by r.created_at limit 1) as agent_id,
        (select max(t.created_at) from messages t where t.org_id = m.org_id and t.thread_id = m.id
          and t.deleted_at is null) as last_at,
        exists (select 1 from agent_runs r where r.org_id = m.org_id and r.thread_root_id = m.id
          and r.status in ('queued', 'running')) as working,
        exists (select 1 from agent_runs r where r.org_id = m.org_id and r.thread_root_id = m.id
          and (r.status = 'waiting_approval' or (r.status = 'waiting_input' and r.waiting_machine_id is null))) as waiting
      from messages m
      join channels c on c.id = m.channel_id and c.org_id = m.org_id
      where m.org_id = ${input.orgId}::uuid and m.author_user_id = ${input.userId}
        and m.thread_id is null and m.deleted_at is null and m.meta->>'panelSession' = 'true'
        and m.created_at > now() - interval '60 days'
        and (exists (select 1 from channel_members cm where cm.channel_id = c.id and cm.user_id = ${input.userId})
          or (c.kind = 'channel' and c.visibility = 'public')) and c.deleted_at is null
      order by greatest(m.created_at, coalesce((select max(t.created_at) from messages t where t.org_id = m.org_id
        and t.thread_id = m.id and t.deleted_at is null), m.created_at)) desc
      limit ${limit}`),
  );
  const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();
  return rows.map((r) => {
    const opened = r.meta?.openedBy as { agentId?: unknown } | undefined;
    return {
      id: r.id,
      channelId: r.channel_id,
      agentId: r.agent_id,
      title: r.body.replace(/\s+/g, " ").trim().slice(0, 200),
      startedAt: iso(r.created_at),
      lastAt: iso(r.last_at ?? r.created_at),
      state: r.working ? "working" : r.waiting ? "waiting" : "idle",
      tabLink: typeof r.meta?.tabLink === "string" ? r.meta.tabLink : null,
      openedByAgentId: typeof opened?.agentId === "string" ? opened.agentId : null,
    };
  });
}

/** The run's session was opened by an agent (it opens none itself), read from its thread's root. */
export async function openedByAgent(db: Executor, input: { orgId: string; rootId: string }): Promise<boolean> {
  const [row] = await db
    .select({ meta: schema.messages.meta })
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, input.orgId), eq(schema.messages.id, input.rootId)))
    .limit(1);
  return Boolean((row?.meta as Record<string, unknown> | null | undefined)?.openedBy);
}
