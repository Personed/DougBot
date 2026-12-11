import { BRAIN_PREWARM_PROTOCOL } from "@talos/adapters/machine-protocol";
import type { Database } from "@talos/db";
import { and, desc, eq, gt, inArray, isNull, ne, schema, sql } from "@talos/db";
import type { MachineHub } from "./machine-hub";

/**
 * A person typing in a conversation where an agent thinks as a Claude Code session: its computer starts that
 * session's process now (`brain.prewarm`), so the turn their message starts finds it warm instead of waiting for the
 * CLI to start (a cold start took 0.44 s, p95 1.08 s, in half the interactive turns). Only in a person's DM with one
 * agent (docs/adr/doug-0095-idle-cli-sessions-and-process-cleanup.md, addendum 2026-12-05): in a shared channel the
 * person may be writing to someone else. Only sessions that already answered there, on a computer that is on and
 * knows the op; the computer starts nothing it has no launch of.
 */

/** A conversation asks again at most this often: typing frames come every few seconds while a person writes. */
export const PREWARM_EVERY_MS = 60_000;
/**
 * Sessions whose last turn is older than this aren't warmed: the conversation moved on. A day, as long as the runner
 * keeps a launch (`PREWARM_LAUNCH_MS`): a fifth of the people who came back to an agent's DM in a day did so after 6 h.
 */
export const PREWARM_RECENT_MS = 24 * 60 * 60_000;
/** At most this many agents' sessions per conversation (the router picks up to two). */
export const PREWARM_AGENTS = 2;
/** Conversations remembered for `PREWARM_EVERY_MS`; past it the oldest are forgotten. */
const ASKED_KEPT = 2000;

export interface TypingIn {
  orgId: string;
  channelId: string;
  threadId: string | null;
}

export interface CliPrewarm {
  /** A typing frame came in; resolves with the sessions whose computer was asked (tests). */
  typing(where: TypingIn): Promise<number>;
}

export function createCliPrewarm(deps: {
  db: Database;
  hub: Pick<MachineHub, "call" | "status">;
  now?: () => number;
}): CliPrewarm {
  const now = deps.now ?? Date.now;
  const asked = new Map<string, number>();

  return {
    async typing(where) {
      const conversation = where.threadId ?? where.channelId;
      const key = `${where.orgId}:${conversation}`;
      const at = now();
      const last = asked.get(key);
      if (last !== undefined && at - last < PREWARM_EVERY_MS) return 0;
      asked.delete(key);
      asked.set(key, at);
      for (const old of asked.keys()) {
        if (asked.size <= ASKED_KEPT) break;
        asked.delete(old);
      }
      // A person and one agent: whoever types there writes to it.
      const cm = schema.channelMembers;
      const [dm] = await deps.db
        .select({ people: sql<number>`count(${cm.userId})`, agents: sql<number>`count(${cm.agentId})` })
        .from(schema.channels)
        .innerJoin(cm, eq(cm.channelId, schema.channels.id))
        .where(
          and(
            eq(schema.channels.orgId, where.orgId),
            eq(schema.channels.id, where.channelId),
            eq(schema.channels.kind, "dm"),
          ),
        );
      if (!dm || Number(dm.people) > 1 || Number(dm.agents) !== 1) return 0;
      const s = schema.agentCliSessions;
      const rows = await deps.db
        .select({
          agentId: s.agentId,
          handle: schema.agents.handle,
          sessionId: s.sessionId,
          machineId: s.machineId,
          conversation: s.conversation,
        })
        .from(s)
        .innerJoin(schema.agents, eq(schema.agents.id, s.agentId))
        .where(
          and(
            eq(s.orgId, where.orgId),
            inArray(s.conversation, [...new Set([conversation, where.channelId])]),
            eq(s.brain, "claude_code"),
            ne(s.state, "closed"),
            gt(s.lastTurnAt, new Date(at - PREWARM_RECENT_MS)),
            isNull(schema.agents.archivedAt),
            isNull(schema.agents.deletedAt),
          ),
        )
        .orderBy(desc(s.lastTurnAt))
        .limit(PREWARM_AGENTS * 2);
      // The thread's own session first, then the channel's, one per agent.
      const picked = new Map<string, (typeof rows)[number]>();
      for (const row of [...rows].sort(
        (a, b) => Number(b.conversation === conversation) - Number(a.conversation === conversation),
      ))
        if (!picked.has(row.agentId) && picked.size < PREWARM_AGENTS) picked.set(row.agentId, row);
      let sent = 0;
      for (const row of picked.values()) {
        const status = await deps.hub.status(row.machineId).catch(() => null);
        if (!status?.online || status.protocol < BRAIN_PREWARM_PROTOCOL) continue;
        sent += 1;
        // A head start: whatever the computer answers, the turn starts the process itself as before.
        void deps.hub
          .call<"brain.prewarm">(row.machineId, {
            op: "brain.prewarm",
            agent: { id: row.agentId, handle: row.handle },
            session: row.sessionId,
          })
          .catch(() => undefined);
      }
      return sent;
    },
  };
}
