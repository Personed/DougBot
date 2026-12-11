import { and, asc, desc, type Executor, eq, isNull, schema, sql } from "@talos/db";
import { LEARN_JOB } from "../context/learn";
import { memoryReviewSettingsOf } from "../context/memory-review";
import { enqueue } from "../outbox";
import type { AgentCliSession } from "./bindings";

/**
 * Learning in the background, skills as the CLI's own (docs/adr/doug-0068-agent-as-cli-session.md §6). A session is
 * reviewed after every `REVIEW_EVERY_TURNS` turns, and when it goes idle (`unloadIdleSessions`) with at least
 * `REVIEW_IDLE_TURNS` turns not yet reviewed: the `cli_session.review` job queues the learning a run's end runs
 * (`context.learn`, ADR 0120) for its latest runs, the same job and the same key, so a run is never learned twice.
 * The agent's skills reach the CLI as `SKILL.md` folders (`cliSkillsFor`, written by the runner).
 */

export const CLI_REVIEW_JOB = "cli_session.review";
export const REVIEW_EVERY_TURNS = 20;
export const REVIEW_IDLE_TURNS = 3;
/** Most runs of the session one review learns from. */
const REVIEW_RUNS = 5;

type Pace = Pick<AgentCliSession, "id" | "orgId" | "turns" | "reviewedTurns">;

/** Whether the session is due a review: past its turn count, or idle with a few turns unreviewed. */
export const reviewDue = (b: Pace, idle: boolean) =>
  b.turns - b.reviewedTurns >= (idle ? REVIEW_IDLE_TURNS : REVIEW_EVERY_TURNS);

/** Queues the session's review when it is due (once per turn count). */
export async function queueReviewIfDue(db: Executor, b: Pace, idle: boolean): Promise<boolean> {
  if (!reviewDue(b, idle)) return false;
  return enqueue(db, {
    orgId: b.orgId,
    kind: CLI_REVIEW_JOB,
    payload: { bindingId: b.id },
    dedupeKey: `${CLI_REVIEW_JOB}:${b.id}:${b.turns}`,
  });
}

/** The job: the learning of the session's latest finished runs, queued; its turns marked reviewed. */
export async function reviewCliSession(db: Executor, input: { orgId: string; bindingId: string }) {
  const { agentCliSessions, agentRuns } = schema;
  const [b] = await db
    .select()
    .from(agentCliSessions)
    .where(and(eq(agentCliSessions.orgId, input.orgId), eq(agentCliSessions.id, input.bindingId)));
  if (!b) return { queued: 0 };
  // When the unified background reviewer is active (docs/adr/doug-0096-memory-reviewer.md), skip legacy context.learn.
  if ((await memoryReviewSettingsOf(db, input.orgId)).interval > 0) {
    await db
      .update(agentCliSessions)
      .set({ reviewedTurns: b.turns })
      .where(and(eq(agentCliSessions.orgId, b.orgId), eq(agentCliSessions.id, b.id)));
    return { queued: 0 };
  }
  const runs = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, b.orgId),
        eq(agentRuns.agentId, b.agentId),
        eq(agentRuns.brainSessionId, b.sessionId),
        eq(agentRuns.status, "done"),
        eq(agentRuns.background, false),
      ),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(REVIEW_RUNS);
  let queued = 0;
  for (const r of runs) {
    const added = await enqueue(db, {
      orgId: b.orgId,
      kind: LEARN_JOB,
      payload: { runId: r.id, signal: "code" },
      dedupeKey: `${LEARN_JOB}:${r.id}`,
    });
    if (added) queued++;
  }
  await db
    .update(agentCliSessions)
    .set({ reviewedTurns: b.turns })
    .where(and(eq(agentCliSessions.orgId, b.orgId), eq(agentCliSessions.id, b.id)));
  return { queued };
}

/** A skill as the runner writes it (`skills/<slug>/SKILL.md`). */
export interface CliSkill {
  slug: string;
  description: string;
  body: string;
}

/** The agent's enabled skills, for its CLI to load as its own. */
export async function cliSkillsFor(db: Executor, orgId: string, agentId: string): Promise<CliSkill[]> {
  const { agentSkills, skillRevisions, skills } = schema;
  return db
    .select({
      slug: skills.slug,
      description: sql<string>`coalesce(${skillRevisions.description}, ${skills.description})`,
      body: sql<string>`coalesce(${skillRevisions.body}, ${skills.body})`,
    })
    .from(agentSkills)
    .innerJoin(skills, eq(skills.id, agentSkills.skillId))
    .leftJoin(
      skillRevisions,
      and(eq(skillRevisions.skillId, skills.id), eq(skillRevisions.revision, agentSkills.installedRevision)),
    )
    .where(
      and(
        eq(agentSkills.orgId, orgId),
        eq(agentSkills.agentId, agentId),
        eq(agentSkills.enabled, true),
        isNull(skills.deletedAt),
      ),
    )
    .orderBy(asc(skills.slug))
    .limit(100);
}
