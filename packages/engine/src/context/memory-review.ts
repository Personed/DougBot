import type { PubSub } from "@talos/adapters";
import { and, asc, type Database, desc, type Executor, eq, gt, inArray, isNull, lte, schema, sql } from "@talos/db";
import { getAgent, requireAgentEditor } from "../agents";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { caches } from "../cache";
import { requireChannelAccess } from "../channels";
import { BudgetExceededError, ForbiddenError, NotFoundError, UsageCapExceededError, ValidationError } from "../errors";
import { publishListChanged, publishMessageCreated } from "../events";
import { checkGuardrailPause, formatGuardrailPauseMessage, GUARDRAIL_PAUSED_ERROR } from "../guardrails";
import { isMemoryReviewLine } from "../learned-words";
import { insertMessage, messageView } from "../messages";
import { can, getMembership, requirePermission } from "../organizations";
import { enqueue } from "../outbox";
import { isRightHand } from "../right-hand";
import { replyThreadOf } from "../runs";
import { saveReviewedSkill } from "./learned-skills";
import { applyMemoryReview, type MemoryReviewChange } from "./memory-review-apply";
import {
  acceptedSkillSuggestion,
  MEMORY_ITEM_LIMIT,
  memoryReviewPrompt,
  parseMemoryReviewOutput,
  type ReviewChatMessage,
  type ReviewMemoryEntry,
  type ReviewSkillEntry,
  redactForReview,
  type SkillReviewSuggestion,
} from "./memory-review-prompt";
import { resolveReviewModel } from "./review-model";
import { parseSkillWriterOutput, revisionKeepsSkill, skillWriterPrompt, writerCanRevise } from "./skill-learning";
import { heldByPersonRuleSkill, holdsPersonRules, withReviewNote } from "./skill-rules";
import { collectWorkSteps, type SkillSuggestionMeta, type WorkStep } from "./skill-suggestion";
import { type ContextDeps, isTrustedMessage } from "./summaries";

const {
  agentActions,
  agents,
  agentRuns,
  agentSkills,
  channels,
  contextItems,
  memoryReviewState,
  messages,
  organizationSettings,
  skillRevisions,
  skills,
  users,
} = schema;

/**
 * Single background memory & skill reviewer (docs/adr/doug-0096-memory-reviewer.md).
 * Replaces multiple competing writers (context.learn, context.reflect, daily consolidation mutations,
 * session compaction memory writes, promoteHowTos, decayAgentSkills, agents.learned) whenever a workspace
 * enables `memory_review_interval > 0`.
 */

export const MEMORY_REVIEW_JOB = "memory.review";
export const MEMORY_REVIEW_INTERVALS = [0, 10, 20, 40] as const;
export type MemoryReviewInterval = (typeof MEMORY_REVIEW_INTERVALS)[number];
export const SKILL_LEARNING_MODES = ["automatic", "ask", "off"] as const;
export type SkillLearningMode = (typeof SKILL_LEARNING_MODES)[number];

export const MEMORY_REVIEW_IDLE_MS = 15 * 60_000;
export const MEMORY_REVIEW_IDLE_TURNS = 3;
export const MEMORY_REVIEW_STALE_LOCK_MS = 5 * 60_000;
export const MEMORY_REVIEW_MAX_MESSAGES = 200;
export const AGENT_SKILLS_CAP = 50;

const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
const ACTIVE_RUN_STATUSES = ["queued", "running"] as const;

export interface MemoryReviewSettings {
  interval: MemoryReviewInterval;
  skillLearning: SkillLearningMode;
}

export interface MemoryReviewSettingsView extends MemoryReviewSettings {
  canEdit: boolean;
}

export { isMemoryReviewLine };

function parseInterval(value: number | null | undefined): MemoryReviewInterval {
  if (value === 10 || value === 20 || value === 40) return value;
  return 0;
}

function parseSkillLearning(value: string | null | undefined): SkillLearningMode {
  if (value === "ask" || value === "off") return value;
  return "automatic";
}

/** The cache key `setMemoryReviewSettings` and `updateOrgSettings` drop when the settings change. */
export const memoryReviewSettingsCacheKey = (orgId: string) => `${orgId}:memory-review`;

/** Reads the workspace's memory review settings (cached per org and invalidated on change; null interval resolves to 0 = Off for safe rollout). */
export async function memoryReviewSettingsOf(db: Executor, orgId: string): Promise<MemoryReviewSettings> {
  return caches.orgs.getOrLoad(memoryReviewSettingsCacheKey(orgId), async () => {
    const [row] = await db
      .select({
        interval: organizationSettings.memoryReviewInterval,
        skillLearning: organizationSettings.skillLearningMode,
      })
      .from(organizationSettings)
      .where(eq(organizationSettings.orgId, orgId));
    return {
      interval: parseInterval(row?.interval),
      skillLearning: parseSkillLearning(row?.skillLearning),
    };
  }) as Promise<MemoryReviewSettings>;
}

/** Settings view for Configurações › Geral (`configure` to read, `administrator` to edit). */
export async function getMemoryReviewSettings(
  db: Database,
  actorId: string,
  orgId: string,
): Promise<MemoryReviewSettingsView> {
  const membership = await getMembership(db, actorId, orgId);
  if (!membership) throw new NotFoundError("Organization not found");
  if (!can(membership, "configure")) throw new ForbiddenError("You can't see this workspace's settings");
  const settings = await memoryReviewSettingsOf(db, orgId);
  return { ...settings, canEdit: can(membership, "administrator") };
}

/** Updates workspace memory review settings (owners and administrators only, audited). */
export async function setMemoryReviewSettings(
  db: Database,
  actorId: string,
  orgId: string,
  input: { interval?: number; skillLearning?: string },
): Promise<MemoryReviewSettingsView> {
  await requirePermission(db, actorId, orgId, "administrator");
  const current = await memoryReviewSettingsOf(db, orgId);
  let interval = current.interval;
  if (input.interval !== undefined) {
    if (!MEMORY_REVIEW_INTERVALS.includes(input.interval as MemoryReviewInterval)) {
      throw new ValidationError("Interval must be 0, 10, 20 or 40 turns.");
    }
    interval = input.interval as MemoryReviewInterval;
  }
  let skillLearning = current.skillLearning;
  if (input.skillLearning !== undefined) {
    if (!SKILL_LEARNING_MODES.includes(input.skillLearning as SkillLearningMode)) {
      throw new ValidationError("Skill learning mode must be automatic, ask or off.");
    }
    skillLearning = input.skillLearning as SkillLearningMode;
  }

  await db
    .insert(organizationSettings)
    .values({ orgId, memoryReviewInterval: interval, skillLearningMode: skillLearning, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: organizationSettings.orgId,
      set: { memoryReviewInterval: interval, skillLearningMode: skillLearning, updatedAt: new Date() },
    });
  caches.orgs.delete(memoryReviewSettingsCacheKey(orgId));

  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "org.memory_review_changed",
    target: { type: "organization", id: orgId },
    details: { before: current, after: { interval, skillLearning } },
  });

  return { interval, skillLearning, canEdit: true };
}

/**
 * Checks whether a channel is an eligible 1:1 human↔agent DM (excludes public/private channels,
 * human↔human DMs, agent↔agent DMs, and external chats).
 */
export async function eligibleDmConversation(
  db: Executor,
  orgId: string,
  channelId: string,
  expectedAgentId?: string,
): Promise<{ agentId: string; personId: string } | null> {
  const [ch] = await db
    .select({ kind: channels.kind, dmKey: channels.dmKey, archivedAt: channels.archivedAt })
    .from(channels)
    .where(and(eq(channels.orgId, orgId), eq(channels.id, channelId)));
  if (!ch || ch.kind !== "dm" || ch.archivedAt) return null;
  const parts = (ch.dmKey ?? "").split("|").filter(Boolean);
  const people = parts.filter((p) => p.startsWith("u:")).map((p) => p.slice(2));
  const agentParts = parts.filter((p) => p.startsWith("a:")).map((p) => p.slice(2));
  if (people.length !== 1 || agentParts.length !== 1) return null;
  const agentId = agentParts[0]!;
  const personId = people[0]!;
  if (expectedAgentId && agentId !== expectedAgentId) return null;
  return { agentId, personId };
}

function conversationMatchSql(orgId: string, agentId: string, channelId: string, threadId: string | null) {
  return and(
    eq(memoryReviewState.orgId, orgId),
    eq(memoryReviewState.agentId, agentId),
    eq(memoryReviewState.channelId, channelId),
    sql`coalesce(${memoryReviewState.threadId}, ${ZERO_UUID}::uuid) = ${threadId ?? ZERO_UUID}::uuid`,
  );
}

async function ensureStateRow(
  db: Executor,
  input: { orgId: string; agentId: string; channelId: string; threadId: string | null },
) {
  const [existing] = await db
    .select()
    .from(memoryReviewState)
    .where(conversationMatchSql(input.orgId, input.agentId, input.channelId, input.threadId));
  if (existing) return existing;
  await db
    .insert(memoryReviewState)
    .values({
      orgId: input.orgId,
      agentId: input.agentId,
      channelId: input.channelId,
      threadId: input.threadId,
    })
    .onConflictDoNothing();
  const [row] = await db
    .select()
    .from(memoryReviewState)
    .where(conversationMatchSql(input.orgId, input.agentId, input.channelId, input.threadId));
  if (!row) throw new Error("memory_review_state upsert failed");
  return row;
}

async function hasActiveRunInConversation(
  db: Executor,
  orgId: string,
  agentId: string,
  channelId: string,
  threadId: string | null,
  excludeRunId?: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: agentRuns.id, threadRootId: agentRuns.threadRootId, triggerMessageId: agentRuns.triggerMessageId })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        eq(agentRuns.agentId, agentId),
        eq(agentRuns.channelId, channelId),
        inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
        excludeRunId ? sql`${agentRuns.id} <> ${excludeRunId}::uuid` : undefined,
      ),
    );
  return rows.some((r) => replyThreadOf(r) === threadId);
}

async function postOrHoldNotice(
  deps: { db: Database; pubsub?: PubSub },
  stateId: string,
  target: { orgId: string; agentId: string; channelId: string; threadId: string | null },
  notice: schema.MemoryReviewHeldNotice,
): Promise<{ held: boolean; messageId?: string }> {
  const active = await hasActiveRunInConversation(
    deps.db,
    target.orgId,
    target.agentId,
    target.channelId,
    target.threadId,
  );
  if (active) {
    await deps.db
      .update(memoryReviewState)
      .set({
        heldNotices: sql`${memoryReviewState.heldNotices} || ${JSON.stringify([notice])}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(memoryReviewState.id, stateId));
    return { held: true };
  }
  const msg = await insertMessage(deps.db, {
    orgId: target.orgId,
    channelId: target.channelId,
    threadId: target.threadId,
    author: { type: "agent", agentId: target.agentId, runId: null, hop: 0, stretchId: null },
    body: notice.body,
    meta: notice.meta,
  });
  if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(msg));
  return { held: false, messageId: msg.id };
}

/** Publishes any silent review notices held while a run was active in this conversation. */
export async function flushHeldNotices(
  deps: { db: Database; pubsub?: PubSub },
  target: { orgId: string; agentId: string; channelId: string; threadId: string | null },
  excludeRunId?: string,
): Promise<number> {
  const [state] = await deps.db
    .select()
    .from(memoryReviewState)
    .where(conversationMatchSql(target.orgId, target.agentId, target.channelId, target.threadId));
  if (!state || state.heldNotices.length === 0) return 0;
  if (
    await hasActiveRunInConversation(
      deps.db,
      target.orgId,
      target.agentId,
      target.channelId,
      target.threadId,
      excludeRunId,
    )
  ) {
    return 0;
  }
  const notices = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ heldNotices: memoryReviewState.heldNotices })
      .from(memoryReviewState)
      .where(eq(memoryReviewState.id, state.id))
      .for("update");
    if (!row || row.heldNotices.length === 0) return [] as schema.MemoryReviewHeldNotice[];
    await tx
      .update(memoryReviewState)
      .set({ heldNotices: [], updatedAt: new Date() })
      .where(eq(memoryReviewState.id, state.id));
    return row.heldNotices;
  });
  for (const notice of notices) {
    const msg = await insertMessage(deps.db, {
      orgId: target.orgId,
      channelId: target.channelId,
      threadId: target.threadId,
      author: { type: "agent", agentId: target.agentId, runId: null, hop: 0, stretchId: null },
      body: notice.body,
      meta: notice.meta,
    });
    if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(msg));
  }
  return notices.length;
}

async function latestMessageIdInConversation(
  db: Executor,
  orgId: string,
  channelId: string,
  threadId: string | null,
): Promise<string | null> {
  const [row] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, channelId),
        threadId ? eq(messages.threadId, threadId) : isNull(messages.threadId),
        isNull(messages.deletedAt),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  return row?.id ?? null;
}

async function enqueueMemoryReview(
  db: Executor,
  input: {
    orgId: string;
    agentId: string;
    channelId: string;
    threadId: string | null;
    reason: "turns" | "idle" | "clear" | "thread_closed" | "pending";
  },
): Promise<boolean> {
  if (await checkGuardrailPause(db, input.orgId, { agentId: input.agentId, personWaiting: false })) {
    return false;
  }
  return enqueue(db, {
    orgId: input.orgId,
    kind: MEMORY_REVIEW_JOB,
    payload: {
      agentId: input.agentId,
      channelId: input.channelId,
      threadId: input.threadId,
      reason: input.reason,
    },
    dedupeKey: `${MEMORY_REVIEW_JOB}:${input.orgId}:${input.agentId}`,
  });
}

/**
 * Trigger 1 (turn count) + held notice release: called at the end of a completed turn.
 * Counts ONLY 1:1 human↔agent DMs and side threads inside them; ignores channels, external chats,
 * agent-only DMs, routines (`background`), and failed/canceled runs.
 */
export async function recordReviewTurn(
  deps: { db: Database; pubsub?: PubSub },
  run: Pick<
    typeof agentRuns.$inferSelect,
    "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId" | "status" | "background"
  >,
  input: { memoryCommitted: boolean; skillCommitted?: boolean },
): Promise<boolean> {
  if (run.background) return false;
  if (run.status !== "done") return false;
  const settings = await memoryReviewSettingsOf(deps.db, run.orgId);
  if (settings.interval <= 0) return false;
  const dm = await eligibleDmConversation(deps.db, run.orgId, run.channelId, run.agentId);
  if (!dm) return false;

  const threadId = replyThreadOf(run);
  await flushHeldNotices(deps, { orgId: run.orgId, agentId: run.agentId, channelId: run.channelId, threadId }, run.id);

  const state = await ensureStateRow(deps.db, {
    orgId: run.orgId,
    agentId: run.agentId,
    channelId: run.channelId,
    threadId,
  });
  const now = new Date();

  if (input.memoryCommitted || input.skillCommitted) {
    // Reset turn counter when memory or a skill already landed in-turn; only advance cursor when skill learning is
    // off and only memory was committed, so workflow lessons stay visible.
    const nextCursor =
      input.memoryCommitted && !input.skillCommitted && settings.skillLearning === "off"
        ? await latestMessageIdInConversation(deps.db, run.orgId, run.channelId, threadId)
        : state.lastReviewedMessageId;
    await deps.db
      .update(memoryReviewState)
      .set({
        turnsSinceReview: 0,
        lastTurnAt: now,
        lastReviewedMessageId: nextCursor,
        updatedAt: now,
      })
      .where(eq(memoryReviewState.id, state.id));
    return false;
  }

  const [updated] = await deps.db
    .update(memoryReviewState)
    .set({
      turnsSinceReview: sql`${memoryReviewState.turnsSinceReview} + 1`,
      lastTurnAt: now,
      updatedAt: now,
    })
    .where(eq(memoryReviewState.id, state.id))
    .returning({ turnsSinceReview: memoryReviewState.turnsSinceReview });

  if ((updated?.turnsSinceReview ?? 0) >= settings.interval) {
    return enqueueMemoryReview(deps.db, {
      orgId: run.orgId,
      agentId: run.agentId,
      channelId: run.channelId,
      threadId,
      reason: "turns",
    });
  }
  return false;
}

/** Trigger 3 (chat clear / "Nova sessão"): queues immediate review of unreviewed messages before the reset. */
export async function onChatCleared(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  channelId: string,
): Promise<boolean> {
  const settings = await memoryReviewSettingsOf(deps.db, orgId);
  if (settings.interval <= 0) return false;
  const dm = await eligibleDmConversation(deps.db, orgId, channelId);
  if (!dm) return false;
  const state = await ensureStateRow(deps.db, { orgId, agentId: dm.agentId, channelId, threadId: null });
  const latest = await latestMessageIdInConversation(deps.db, orgId, channelId, null);
  if (!latest || latest === state.lastReviewedMessageId) return false;
  return enqueueMemoryReview(deps.db, {
    orgId,
    agentId: dm.agentId,
    channelId,
    threadId: null,
    reason: "clear",
  });
}

/** Trigger 4 (side thread closed): queues immediate review if the closed thread belongs to a 1:1 DM and has new turns. */
export async function onSideThreadClosed(
  deps: { db: Database },
  orgId: string,
  channelId: string,
  rootId: string,
): Promise<boolean> {
  const settings = await memoryReviewSettingsOf(deps.db, orgId);
  if (settings.interval <= 0) return false;
  const dm = await eligibleDmConversation(deps.db, orgId, channelId);
  if (!dm) return false;
  const [state] = await deps.db
    .select()
    .from(memoryReviewState)
    .where(conversationMatchSql(orgId, dm.agentId, channelId, rootId));
  if (!state || state.turnsSinceReview <= 0) return false;
  return enqueueMemoryReview(deps.db, {
    orgId,
    agentId: dm.agentId,
    channelId,
    threadId: rootId,
    reason: "thread_closed",
  });
}

/**
 * Trigger 2 (idle sweep, ≥ 15 min idle with ≥ 3 unreviewed turns): called periodically by workers.
 * Runs purely via Model Gateway and never wakes idle CLI/computer-brain sessions.
 */
export async function enqueueIdleMemoryReviews(
  deps: Pick<ContextDeps, "db">,
  now = new Date(),
  idleMs = MEMORY_REVIEW_IDLE_MS,
): Promise<number> {
  const idleBefore = new Date(now.getTime() - idleMs);
  const staleBefore = new Date(now.getTime() - MEMORY_REVIEW_STALE_LOCK_MS);
  const rows = await deps.db
    .select({
      state: memoryReviewState,
      interval: organizationSettings.memoryReviewInterval,
    })
    .from(memoryReviewState)
    .innerJoin(organizationSettings, eq(organizationSettings.orgId, memoryReviewState.orgId))
    .where(
      and(
        gt(organizationSettings.memoryReviewInterval, 0),
        sql`${memoryReviewState.turnsSinceReview} >= ${MEMORY_REVIEW_IDLE_TURNS}`,
        lte(memoryReviewState.lastTurnAt, idleBefore),
        sql`(${memoryReviewState.runningSince} is null or ${memoryReviewState.runningSince} < ${staleBefore.toISOString()}::timestamptz)`,
      ),
    )
    .limit(200);

  let queued = 0;
  for (const { state } of rows) {
    if (await checkGuardrailPause(deps.db, state.orgId, { agentId: state.agentId, personWaiting: false })) {
      continue;
    }
    if (await hasActiveRunInConversation(deps.db, state.orgId, state.agentId, state.channelId, state.threadId)) {
      continue;
    }
    const added = await enqueueMemoryReview(deps.db, {
      orgId: state.orgId,
      agentId: state.agentId,
      channelId: state.channelId,
      threadId: state.threadId,
      reason: "idle",
    });
    if (added) queued++;
  }
  return queued;
}

async function loadConversationMessages(
  db: Database,
  orgId: string,
  channelId: string,
  threadId: string | null,
  afterMessageId: string | null,
  beforeMessageId?: string | null,
): Promise<{
  messages: ReviewChatMessage[];
  lastMessageId: string | null;
  runIds: string[];
  hasUntrusted: boolean;
  earlierSuggestions: string[];
}> {
  let afterAt: Date | null = null;
  if (afterMessageId) {
    const [cursor] = await db
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.id, afterMessageId)));
    afterAt = cursor?.createdAt ?? null;
  }
  let beforeAt: Date | null = null;
  if (beforeMessageId) {
    const [bound] = await db
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.id, beforeMessageId)));
    beforeAt = bound?.createdAt ?? null;
  }

  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, channelId),
        threadId ? eq(messages.threadId, threadId) : isNull(messages.threadId),
        isNull(messages.deletedAt),
        afterAt ? gt(messages.createdAt, afterAt) : undefined,
        beforeAt ? lte(messages.createdAt, beforeAt) : undefined,
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(MEMORY_REVIEW_MAX_MESSAGES);
  rows.reverse();

  const userIds = [...new Set(rows.flatMap((m) => (m.authorUserId ? [m.authorUserId] : [])))];
  const userNames = new Map<string, string>();
  if (userIds.length > 0) {
    for (const u of await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))) {
      userNames.set(u.id, u.name);
    }
  }

  const chat: ReviewChatMessage[] = [];
  const runIds = new Set<string>();
  const earlierSuggestions: string[] = [];
  let hasUntrusted = false;

  for (const m of rows) {
    if (beforeMessageId && m.id === beforeMessageId) continue;
    const meta = (m.meta ?? null) as Record<string, unknown> | null;
    if (isMemoryReviewLine(meta)) {
      const sug = meta?.skillSuggestion as SkillSuggestionMeta | undefined;
      if (sug?.lesson) earlierSuggestions.push(`${sug.name}: ${sug.lesson}`);
      continue;
    }
    if (!isTrustedMessage(m)) hasUntrusted = true;
    if (m.agentRunId) runIds.add(m.agentRunId);
    chat.push({
      id: m.id,
      author: m.authorType === "person" ? "user" : m.authorType === "agent" ? "agent" : "system",
      authorName: m.authorUserId ? userNames.get(m.authorUserId) : undefined,
      text: m.body,
      createdAt: m.createdAt,
    });
  }

  const lastMessageId = rows.at(-1)?.id ?? afterMessageId;
  return { messages: chat, lastMessageId, runIds: [...runIds], hasUntrusted, earlierSuggestions };
}

async function loadAgentReviewSkills(
  db: Database,
  orgId: string,
  agentId: string,
  writtenSkillIds: ReadonlySet<string> = new Set(),
): Promise<{ skills: ReviewSkillEntry[]; personRuleBodies: string[] }> {
  const rows = await db
    .select({
      skillId: skills.id,
      slug: skills.slug,
      name: skills.name,
      description: sql<string>`coalesce(${skillRevisions.description}, ${skills.description})`,
      body: sql<string>`coalesce(${skillRevisions.body}, ${skills.body})`,
      metadata: sql<Record<string, unknown>>`coalesce(${skillRevisions.metadata}, ${skills.metadata})`.mapWith(
        (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value),
      ),
      origin: skills.origin,
      ownerAgentId: skills.ownerAgentId,
      locked: skills.locked,
      houseSkill: skills.houseSkill,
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
        eq(skills.orgId, orgId),
        isNull(skills.deletedAt),
      ),
    )
    .orderBy(asc(skills.name));

  const entries: ReviewSkillEntry[] = [];
  const personRuleBodies: string[] = [];
  for (const r of rows) {
    const personRules = holdsPersonRules(r.metadata);
    const writtenInChat = writtenSkillIds.has(r.skillId);
    const noteOnly = personRules || writtenInChat;
    if (noteOnly && r.body) personRuleBodies.push(r.body);
    entries.push({
      skillId: r.skillId,
      slug: r.slug,
      name: r.name,
      description: r.description,
      // Only own, unlocked, non-house skills may be automatically updated by the reviewer.
      canUpdate: r.houseSkill === null && !r.locked && r.origin === "agent" && r.ownerAgentId === agentId,
      personRules,
      writtenInChat,
      noteOnly,
      metadata: r.metadata,
      body: r.body,
    });
  }
  return { skills: entries, personRuleBodies };
}

function summarizeChangesLine(changes: readonly MemoryReviewChange[]): string {
  const added = changes.filter((c) => c.action === "added").length;
  const updated = changes.filter((c) => c.action === "updated").length;
  const forgotten = changes.filter((c) => c.action === "forgotten").length;
  const parts: string[] = [];
  if (added > 0) parts.push(`${added} adicionada${added === 1 ? "" : "s"}`);
  if (updated > 0) parts.push(`${updated} atualizada${updated === 1 ? "" : "s"}`);
  if (forgotten > 0) parts.push(`${forgotten} esquecida${forgotten === 1 ? "" : "s"}`);
  return `Memória revisada: ${parts.join(", ")}.`;
}

function skillEventLine(action: "created" | "updated", name: string): string {
  return action === "created" ? `Skill criada: ${name}.` : `Skill revisada: ${name}.`;
}

async function runSkillWriter(
  deps: ContextDeps,
  agent: typeof agents.$inferSelect,
  resolved: { model: string; credentialId?: string | null },
  suggestion: Pick<SkillReviewSuggestion, "action" | "skillId" | "name" | "message">,
  chat: readonly ReviewChatMessage[],
  workSteps: readonly WorkStep[],
  ownerUserId?: string | null,
  personWaiting = false,
): Promise<{ action: "created" | "updated"; skillId: string; slug: string; name: string; revision: number } | null> {
  const { db, gateway } = deps;
  let current: { description: string; instructions: string; revision: number } | undefined;
  let currentMetadata: Record<string, unknown> | undefined;
  if (suggestion.action === "update" || suggestion.action === "note") {
    if (!suggestion.skillId) return null;
    const [row] = await db
      .select({
        skill: skills,
        installedRevision: agentSkills.installedRevision,
        revDescription: skillRevisions.description,
        revBody: skillRevisions.body,
        revMetadata: skillRevisions.metadata,
      })
      .from(agentSkills)
      .innerJoin(skills, eq(skills.id, agentSkills.skillId))
      .leftJoin(
        skillRevisions,
        and(eq(skillRevisions.skillId, skills.id), eq(skillRevisions.revision, agentSkills.installedRevision)),
      )
      .where(
        and(
          eq(agentSkills.orgId, agent.orgId),
          eq(agentSkills.agentId, agent.id),
          eq(agentSkills.enabled, true),
          eq(skills.id, suggestion.skillId),
          eq(skills.orgId, agent.orgId),
          isNull(skills.deletedAt),
        ),
      );
    if (!row || row.skill.houseSkill !== null || row.skill.locked) return null;
    const body = row.revBody ?? row.skill.body;
    const description = row.revDescription ?? row.skill.description;
    const meta = row.revMetadata ?? row.skill.metadata ?? {};
    currentMetadata = meta;
    // Person-rule skills (or skills created/updated in this chat) are never rewritten by the background reviewer:
    // append at most one line under `## Review notes` when not already covered by the skill body.
    if (suggestion.action === "note" || holdsPersonRules(meta)) {
      if (!suggestion.message.trim() || redactForReview(suggestion.message) !== suggestion.message) return null;
      if (heldByPersonRuleSkill([suggestion.message], [body])) return null;
      const nextBody = withReviewNote(body, suggestion.message);
      if (redactForReview(nextBody) !== nextBody) return null;
      return saveReviewedSkill(
        { db, judge: deps.judge },
        {
          action: "update",
          orgId: agent.orgId,
          agentId: agent.id,
          skillId: suggestion.skillId,
          expectedRevision: row.installedRevision ?? row.skill.version,
          description,
          instructions: nextBody,
          metadata: meta,
          createdByKind: "reviewer",
          createdById: agent.id,
        },
      );
    }
    if (!writerCanRevise(body)) return null;
    if (redactForReview(body) !== body) return null;
    current = {
      description,
      instructions: body,
      revision: row.installedRevision ?? row.skill.version,
    };
  }

  const profile = {
    name: agent.name,
    role: agent.role,
    instructionsSummary: agent.houseTemplate ? "" : agent.instructions.slice(0, 600),
  };
  const prompt = skillWriterPrompt(profile, suggestion, chat, workSteps, current);
  const res = await gateway.completeForAgent({
    orgId: agent.orgId,
    agentId: agent.id,
    agent,
    model: resolved.model,
    credentialId: resolved.credentialId,
    kind: "summary",
    personWaiting,
    system: "You write concise, general agent skills in JSON. Never use tools.",
    messages: [{ role: "user", content: prompt }],
    maxTokens: 4096,
  });

  const draft = parseSkillWriterOutput(res.text);
  if (!draft) return null;
  if (redactForReview(draft.instructions) !== draft.instructions) return null;
  if (redactForReview(draft.description) !== draft.description) return null;
  if (current && !revisionKeepsSkill(current.instructions, draft.instructions)) return null;

  return saveReviewedSkill(
    { db, judge: deps.judge },
    suggestion.action === "update"
      ? {
          action: "update",
          orgId: agent.orgId,
          agentId: agent.id,
          skillId: suggestion.skillId!,
          expectedRevision: current?.revision,
          description: draft.description,
          instructions: draft.instructions,
          metadata: currentMetadata,
          createdByKind: "reviewer",
          createdById: agent.id,
        }
      : {
          action: "create",
          orgId: agent.orgId,
          agentId: agent.id,
          name: suggestion.name,
          description: draft.description,
          instructions: draft.instructions,
          ownerUserId,
          createdByKind: "reviewer",
          createdById: agent.id,
        },
  );
}

export interface MemoryReviewJobPayload {
  orgId: string;
  agentId: string;
  channelId: string;
  threadId: string | null;
  reason?: string;
}

export interface MemoryReviewJobResult {
  status: "done" | "deferred" | "skipped" | "no_model" | "aborted_epoch" | "error";
  changes: number;
  skillAction?: "created" | "updated" | "suggested" | null;
}

/**
 * Outbox handler for `memory.review` (docs/adr/doug-0096-memory-reviewer.md).
 * Serialized per `(orgId, agentId)` via atomic DB claim (`running_since`); failures are caught silently.
 */
export async function runMemoryReviewJob(
  deps: ContextDeps,
  payload: MemoryReviewJobPayload,
): Promise<MemoryReviewJobResult> {
  const { db, gateway } = deps;
  if (await checkGuardrailPause(db, payload.orgId, { agentId: payload.agentId, personWaiting: false })) {
    return { status: "skipped", changes: 0 };
  }
  const now = new Date();
  const staleBefore = new Date(now.getTime() - MEMORY_REVIEW_STALE_LOCK_MS);

  // Atomic per-agent claim: at most one review per agent at a time.
  const claim = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`memory-review:${payload.orgId}:${payload.agentId}`}))`,
    );
    const target = await ensureStateRow(tx, {
      orgId: payload.orgId,
      agentId: payload.agentId,
      channelId: payload.channelId,
      threadId: payload.threadId,
    });
    const busy = await tx
      .select({ id: memoryReviewState.id })
      .from(memoryReviewState)
      .where(
        and(
          eq(memoryReviewState.orgId, payload.orgId),
          eq(memoryReviewState.agentId, payload.agentId),
          gt(memoryReviewState.runningSince, staleBefore),
        ),
      )
      .limit(1);
    if (busy.length > 0) {
      await tx
        .update(memoryReviewState)
        .set({ pending: true, pendingReason: payload.reason ?? "queued", updatedAt: now })
        .where(eq(memoryReviewState.id, target.id));
      return { claimed: false as const, state: target };
    }
    const [claimed] = await tx
      .update(memoryReviewState)
      .set({ runningSince: now, pending: false, pendingReason: null, updatedAt: now })
      .where(eq(memoryReviewState.id, target.id))
      .returning();
    return { claimed: true as const, state: claimed ?? target };
  });

  if (!claim.claimed) return { status: "deferred", changes: 0 };
  const state = claim.state;

  try {
    const settings = await memoryReviewSettingsOf(db, payload.orgId);
    if (settings.interval <= 0) return { status: "skipped", changes: 0 };

    const dm = await eligibleDmConversation(db, payload.orgId, payload.channelId, payload.agentId);
    if (!dm) return { status: "skipped", changes: 0 };

    const agent = await getAgent(db, payload.orgId, payload.agentId);
    if (!agent || agent.archivedAt || agent.deletedAt) return { status: "skipped", changes: 0 };

    const excerpt = await loadConversationMessages(
      db,
      payload.orgId,
      payload.channelId,
      payload.threadId,
      state.lastReviewedMessageId,
    );

    const advanceCursor = async () => {
      await db
        .update(memoryReviewState)
        .set({
          turnsSinceReview: 0,
          lastReviewedMessageId: excerpt.lastMessageId,
          updatedAt: new Date(),
        })
        .where(eq(memoryReviewState.id, state.id));
    };

    if (!excerpt.messages.some((m) => m.author === "user")) {
      await advanceCursor();
      return { status: "skipped", changes: 0 };
    }

    const resolved = await resolveReviewModel(deps, agent);
    if (!resolved) {
      await advanceCursor();
      return { status: "no_model", changes: 0 };
    }

    // Snapshot agent's active memories right before model call.
    const rightHand = isRightHand(agent);
    const readAt = new Date();
    const activeRows = await db
      .select()
      .from(contextItems)
      .where(
        and(
          eq(contextItems.orgId, payload.orgId),
          eq(contextItems.agentId, payload.agentId),
          eq(contextItems.status, "active"),
          isNull(contextItems.supersededBy),
          rightHand
            ? and(eq(contextItems.scopeType, "person"), eq(contextItems.scopeId, dm.personId))
            : sql`${contextItems.scopeType} <> 'person'`,
        ),
      );

    const memories: ReviewMemoryEntry[] = activeRows.map((r) => ({
      id: r.id,
      text: r.content,
      kind: r.kind,
      inclusion: r.inclusion === "essential" ? "essential" : "searchable",
      origin: r.createdByKind === "person" ? "manual" : "auto",
      userControlled: r.userControlled || r.createdByKind === "person" || r.kind === "rule",
      updatedAt: r.updatedAt,
    }));
    const essentialChars = memories
      .filter((m) => m.inclusion === "essential")
      .reduce((sum, m) => sum + m.text.length, 0);

    const learningEnabled = settings.skillLearning !== "off";
    const writtenSkillIds = new Set<string>();
    if (excerpt.runIds.length > 0) {
      const skillActionRows = await db
        .select({ targetId: agentActions.targetId })
        .from(agentActions)
        .where(
          and(
            eq(agentActions.orgId, payload.orgId),
            inArray(agentActions.runId, excerpt.runIds),
            inArray(agentActions.kind, ["skill.created", "skill.updated"]),
          ),
        );
      for (const row of skillActionRows) {
        if (row.targetId) writtenSkillIds.add(row.targetId);
      }
    }
    const [loadedSkills, workSteps] = await Promise.all([
      loadAgentReviewSkills(db, payload.orgId, payload.agentId, writtenSkillIds),
      learningEnabled ? collectWorkSteps(db, payload.orgId, excerpt.runIds) : Promise.resolve([] as WorkStep[]),
    ]);
    const reviewSkills = learningEnabled ? loadedSkills.skills : [];
    const canCreate = learningEnabled && reviewSkills.length < AGENT_SKILLS_CAP;

    const profile = {
      name: agent.name,
      role: agent.role,
      // Exclude `house_template` text from the review prompt (ADR doug-0063).
      instructionsSummary: agent.houseTemplate ? "" : agent.instructions.slice(0, 600),
    };

    const { prompt, shownIds } = memoryReviewPrompt(
      profile,
      { memories, limit: MEMORY_ITEM_LIMIT, essentialChars },
      excerpt.messages,
      learningEnabled
        ? {
            skills: reviewSkills,
            earlierSuggestions: excerpt.earlierSuggestions,
            automatic: settings.skillLearning === "automatic",
            canCreate,
            workSteps,
          }
        : undefined,
    );

    const res = await gateway.completeForAgent({
      orgId: payload.orgId,
      agentId: payload.agentId,
      agent,
      model: resolved.model,
      credentialId: resolved.credentialId,
      kind: "summary",
      system: "You review agent conversations and output one strict JSON object. Never use tools.",
      messages: [{ role: "user", content: prompt }],
      maxTokens: 2048,
    });

    await advanceCursor();

    const parsed = parseMemoryReviewOutput(res.text);
    if (!parsed) return { status: "done", changes: 0 };

    const applied = await applyMemoryReview(
      { db, judge: deps.judge },
      {
        orgId: payload.orgId,
        agentId: payload.agentId,
        channelId: payload.channelId,
        epoch: agent.memoryReviewEpoch,
        readAt,
        shownIds,
        isRightHand: rightHand,
        dmPersonId: dm.personId,
        trust: excerpt.hasUntrusted ? "low" : "high",
        sourceIds: excerpt.messages.map((m) => m.id),
        personRuleBodies: loadedSkills.personRuleBodies,
      },
      parsed.operations,
    );

    if (applied.abortedByEpoch) return { status: "aborted_epoch", changes: 0 };

    const committedChanges = applied.changes.filter((c) => c.action !== "not_changed");
    if (committedChanges.length > 0) {
      await publishListChanged(deps.pubsub, payload.orgId, "memory").catch(() => {});
      await postOrHoldNotice(
        { db, pubsub: deps.pubsub },
        state.id,
        { orgId: payload.orgId, agentId: payload.agentId, channelId: payload.channelId, threadId: payload.threadId },
        {
          body: summarizeChangesLine(committedChanges),
          meta: {
            memoryReview: true,
            memoryChanges: applied.changes.map((c) => ({
              action: c.action,
              ...(c.itemId ? { itemId: c.itemId } : {}),
              text: redactForReview(c.text),
              ...(c.previousText ? { previousText: redactForReview(c.previousText) } : {}),
              ...(c.inclusion ? { inclusion: c.inclusion } : {}),
            })),
          },
        },
      );
    }

    // Evaluate optional skill lesson (max 1 per review).
    let skillAction: MemoryReviewJobResult["skillAction"] = null;
    if (learningEnabled && parsed.skill) {
      const accepted = acceptedSkillSuggestion(parsed.skill, reviewSkills, canCreate);
      if (accepted) {
        const emitAskCard = async () => {
          const suggestionMeta: SkillSuggestionMeta = {
            action: accepted.action,
            ...(accepted.skillId ? { skillId: accepted.skillId } : {}),
            name: accepted.name,
            lesson: accepted.message,
            status: "pending",
          };
          await postOrHoldNotice(
            { db, pubsub: deps.pubsub },
            state.id,
            {
              orgId: payload.orgId,
              agentId: payload.agentId,
              channelId: payload.channelId,
              threadId: payload.threadId,
            },
            {
              body: redactForReview(accepted.message),
              meta: { skillSuggestion: suggestionMeta },
            },
          );
          skillAction = "suggested";
        };

        if (settings.skillLearning === "automatic") {
          const saved = await runSkillWriter(
            deps,
            agent,
            resolved,
            accepted,
            excerpt.messages,
            workSteps,
            dm.personId,
          ).catch(() => null);
          if (saved) {
            skillAction = saved.action;
            await postOrHoldNotice(
              { db, pubsub: deps.pubsub },
              state.id,
              {
                orgId: payload.orgId,
                agentId: payload.agentId,
                channelId: payload.channelId,
                threadId: payload.threadId,
              },
              {
                body: skillEventLine(saved.action, saved.name),
                meta: {
                  memoryReview: true,
                  skillEvent: {
                    action: saved.action,
                    skillId: saved.skillId,
                    slug: saved.slug,
                    name: saved.name,
                    revision: saved.revision,
                  },
                },
              },
            );
          } else {
            // Fallback to Ask-first card so a failed or guarded write doesn't lose the lesson.
            await emitAskCard();
          }
        } else if (settings.skillLearning === "ask") {
          await emitAskCard();
        }
      }
    }

    return { status: "done", changes: committedChanges.length, skillAction };
  } catch (error) {
    if (error instanceof UsageCapExceededError) return { status: "skipped", changes: 0 };
    // Silent failure: log/report without surfacing chat errors or causing infinite retries on budget/filter refusals.
    if (!(error instanceof BudgetExceededError)) {
      deps.errors?.capture(error, {
        feature: "memory_review",
        org_id: payload.orgId,
        agent_id: payload.agentId,
      });
    }
    return { status: "error", changes: 0 };
  } finally {
    // Release lock and re-enqueue the oldest pending conversation for this agent if any arrived while busy.
    await db
      .update(memoryReviewState)
      .set({ runningSince: null, updatedAt: new Date() })
      .where(eq(memoryReviewState.id, state.id))
      .catch(() => {});

    const [nextPending] = await db
      .select()
      .from(memoryReviewState)
      .where(
        and(
          eq(memoryReviewState.orgId, payload.orgId),
          eq(memoryReviewState.agentId, payload.agentId),
          eq(memoryReviewState.pending, true),
        ),
      )
      .orderBy(asc(memoryReviewState.updatedAt))
      .limit(1)
      .catch(() => []);

    if (nextPending) {
      await enqueueMemoryReview(db, {
        orgId: nextPending.orgId,
        agentId: nextPending.agentId,
        channelId: nextPending.channelId,
        threadId: nextPending.threadId,
        reason: "pending",
      }).catch(() => {});
    }
  }
}

/**
 * Validates that `actorId` may edit `agentId` (`requireAgentEditor`, ADR 0085 addendum of 2026-11-17),
 * can read the conversation, and that `messageId` is a skill-suggestion card authored by `agentId`
 * (docs/adr/doug-0096-memory-reviewer.md).
 */
async function loadSkillSuggestionMessage(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  messageId: string,
) {
  const { agent } = await requireAgentEditor(db, actorId, orgId, agentId);
  if (agent.archivedAt) throw new NotFoundError("Agent not found");

  const [msg] = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.id, messageId),
        eq(messages.authorType, "agent"),
        eq(messages.authorAgentId, agentId),
        isNull(messages.deletedAt),
      ),
    );
  if (!msg) throw new NotFoundError("Suggestion message not found");
  await requireChannelAccess(db, actorId, orgId, msg.channelId);

  const meta = (msg.meta ?? {}) as Record<string, unknown>;
  const sug = meta.skillSuggestion as SkillSuggestionMeta | undefined;
  if (
    !sug ||
    typeof sug !== "object" ||
    (sug.action !== "create" && sug.action !== "update" && sug.action !== "note") ||
    typeof sug.name !== "string" ||
    !sug.name ||
    typeof sug.lesson !== "string" ||
    !sug.lesson
  ) {
    throw new ValidationError("Message is not a skill suggestion");
  }
  return { msg, meta, sug };
}

/**
 * Idempotent Save action for an `Ask first` skill suggestion card (docs/adr/doug-0096-memory-reviewer.md).
 * Runs the same tool-less skill writer without starting a full agent turn.
 */
export async function saveSkillSuggestion(
  deps: ContextDeps,
  actorId: string,
  orgId: string,
  agentId: string,
  messageId: string,
): Promise<{
  alreadySaved: boolean;
  action: "created" | "updated";
  skillId: string;
  slug: string;
  name: string;
  revision: number;
}> {
  const { db } = deps;
  const { msg, meta, sug } = await loadSkillSuggestionMessage(db, actorId, orgId, agentId, messageId);
  if (sug.status === "saved" && sug.savedSkillId) {
    return {
      alreadySaved: true,
      action: sug.action === "create" ? "created" : "updated",
      skillId: sug.savedSkillId,
      slug: sug.name,
      name: sug.name,
      revision: sug.savedRevision ?? 1,
    };
  }
  if (sug.status === "dismissed") throw new ValidationError("This skill suggestion was already dismissed");

  const paused = await checkGuardrailPause(db, orgId, { agentId, personWaiting: true });
  if (paused) throw new ForbiddenError(formatGuardrailPauseMessage(paused), GUARDRAIL_PAUSED_ERROR);

  const agent = await getAgent(db, orgId, agentId);
  if (!agent || agent.archivedAt || agent.deletedAt) throw new NotFoundError("Agent not found");

  const resolved = await resolveReviewModel(deps, agent);
  if (!resolved) throw new ValidationError("No model available to write this skill right now");

  const excerpt = await loadConversationMessages(db, orgId, msg.channelId, msg.threadId, null, msg.id);
  const workSteps = await collectWorkSteps(db, orgId, excerpt.runIds);
  const dm = await eligibleDmConversation(db, orgId, msg.channelId, agentId);

  const saved = await runSkillWriter(
    deps,
    agent,
    resolved,
    { action: sug.action, skillId: sug.skillId, name: sug.name, message: sug.lesson },
    excerpt.messages,
    workSteps,
    dm?.personId ?? actorId,
    true,
  );
  if (!saved) throw new ValidationError("Could not write a valid skill revision from this conversation");

  const updatedMeta = {
    ...meta,
    skillSuggestion: {
      ...sug,
      status: "saved" as const,
      savedSkillId: saved.skillId,
      savedRevision: saved.revision,
    },
  };
  await db
    .update(messages)
    .set({ meta: updatedMeta })
    .where(and(eq(messages.orgId, orgId), eq(messages.id, msg.id)));

  const state = await ensureStateRow(db, { orgId, agentId, channelId: msg.channelId, threadId: msg.threadId });
  await postOrHoldNotice(
    { db, pubsub: deps.pubsub },
    state.id,
    { orgId, agentId, channelId: msg.channelId, threadId: msg.threadId },
    {
      body: skillEventLine(saved.action, saved.name),
      meta: {
        memoryReview: true,
        skillEvent: {
          action: saved.action,
          skillId: saved.skillId,
          slug: saved.slug,
          name: saved.name,
          revision: saved.revision,
        },
      },
    },
  );

  return { alreadySaved: false, ...saved };
}

/** Dismisses a pending `Ask first` skill suggestion card so it is not offered again. */
export async function dismissSkillSuggestion(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  messageId: string,
): Promise<{ dismissed: true }> {
  const { msg, meta, sug } = await loadSkillSuggestionMessage(db, actorId, orgId, agentId, messageId);
  if (sug.status !== "saved") {
    await db
      .update(messages)
      .set({ meta: { ...meta, skillSuggestion: { ...sug, status: "dismissed" } } })
      .where(and(eq(messages.orgId, orgId), eq(messages.id, msg.id)));
  }
  return { dismissed: true };
}
