import { and, asc, type Database, desc, eq, inArray, isNull, schema, sql } from "@talos/db";
import { catalogModelOf, contextWindowOf } from "@talos/providers";
import { brainOf } from "./brain-settings";
import {
  type CompactionMode,
  type CompactionStoppedReason,
  compactionModeOf,
  effectiveWindow,
  loadLatestConversationBrainSession,
} from "./brains/compaction";
import { isComputerBrain } from "./brains/types";
import { channelIncludesAgent, postRefusal, requireChannelAccess } from "./channels";
import {
  type ContextDeps,
  currentChannelSummary,
  currentThreadSummary,
  ensureChannelSummary,
  ensureThreadSummary,
} from "./context/summaries";
import { inSessionSql, sessionWindowAt } from "./conversation-sessions";
import { NotFoundError } from "./errors";
import { can } from "./organizations";
import { closedRefusal } from "./standing";

const { agents, brainSessions, channelMembers, messages, users } = schema;

const COMPACT_INSTRUCTIONS_MAX = 500;
const CHANNEL_SUMMARY_MESSAGES_MAX = 400;

export interface ConversationContextStatus {
  channelId: string;
  channelKind: string;
  threadId: string | null;
  agent: {
    id: string;
    name: string;
    handle: string;
    brain: string;
    model: string | null;
    autoCompact: boolean;
    contextTokens: number | null;
  } | null;
  session: {
    id: string;
    provider: string;
    compactionMode: CompactionMode;
    usedTokens: number | null;
    windowTokens: number | null;
    effectiveWindowTokens: number | null;
    percent: number | null;
    compactionPending: boolean;
    compactionStoppedReason: CompactionStoppedReason;
    compactionInstructions: string | null;
    updatedAt: string;
  } | null;
  conversation: {
    messageCount: number;
    summary: {
      id: string;
      content: string;
      coversUntil: string | null;
      updatedAt: string;
    } | null;
  };
}

export interface CompactConversationResult {
  mode: "scheduled" | "summarized" | "nothing_to_compact" | "unavailable";
  sessionId: string | null;
  provider: string | null;
  agentId: string | null;
  instructions: string | null;
  messageCount: number | null;
  summaryId: string | null;
  summaryPreview: string | null;
}

type ChannelAgentRow = {
  id: string;
  name: string;
  handle: string;
  brain: string;
  model: string;
  brainModel: string | null;
  machineId: string | null;
  autoCompact: boolean;
  contextTokens: number | null;
};

async function resolveConversationAgent(
  db: Database,
  orgId: string,
  channelId: string,
  requestedAgentId?: string | null,
): Promise<ChannelAgentRow | null> {
  if (requestedAgentId) {
    const member = await channelIncludesAgent(db, orgId, channelId, requestedAgentId);
    if (!member) throw new NotFoundError("Agent not found in this conversation");
    const [row] = await db
      .select({
        id: agents.id,
        name: agents.name,
        handle: agents.handle,
        brain: agents.brain,
        model: agents.model,
        brainModel: agents.brainModel,
        machineId: agents.machineId,
        autoCompact: agents.autoCompact,
        contextTokens: agents.contextTokens,
      })
      .from(agents)
      .where(
        and(
          eq(agents.orgId, orgId),
          eq(agents.id, requestedAgentId),
          isNull(agents.archivedAt),
          isNull(agents.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  }
  const [row] = await db
    .select({
      id: agents.id,
      name: agents.name,
      handle: agents.handle,
      brain: agents.brain,
      model: agents.model,
      brainModel: agents.brainModel,
      machineId: agents.machineId,
      autoCompact: agents.autoCompact,
      contextTokens: agents.contextTokens,
    })
    .from(channelMembers)
    .innerJoin(agents, eq(agents.id, channelMembers.agentId))
    .where(
      and(
        eq(channelMembers.orgId, orgId),
        eq(channelMembers.channelId, channelId),
        eq(agents.orgId, orgId),
        isNull(agents.archivedAt),
        isNull(agents.deletedAt),
      ),
    )
    .orderBy(asc(channelMembers.createdAt), asc(agents.createdAt))
    .limit(1);
  return row ?? null;
}

async function assertThreadExists(db: Database, orgId: string, channelId: string, threadId: string) {
  const [root] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, channelId),
        eq(messages.id, threadId),
        isNull(messages.deletedAt),
      ),
    )
    .limit(1);
  if (!root) throw new NotFoundError("Thread not found");
}

async function threadMessageCount(db: Database, orgId: string, threadId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        isNull(messages.deletedAt),
        sql`(${messages.id} = ${threadId}::uuid or ${messages.threadId} = ${threadId}::uuid)`,
      ),
    );
  return row?.n ?? 0;
}

async function channelSessionMessages(db: Database, orgId: string, channelId: string) {
  const window = await sessionWindowAt(db, orgId, channelId, new Date());
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, channelId),
        isNull(messages.threadId),
        isNull(messages.deletedAt),
        window ? inSessionSql(window) : undefined,
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(CHANNEL_SUMMARY_MESSAGES_MAX);
  rows.reverse();
  const userIds = [...new Set(rows.flatMap((m) => (m.authorUserId ? [m.authorUserId] : [])))];
  const agentIds = [...new Set(rows.flatMap((m) => (m.authorAgentId ? [m.authorAgentId] : [])))];
  const names = new Map<string, string>();
  if (userIds.length > 0) {
    for (const u of await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))) {
      names.set(u.id, u.name);
    }
  }
  if (agentIds.length > 0) {
    for (const a of await db
      .select({ id: agents.id, handle: agents.handle })
      .from(agents)
      .where(inArray(agents.id, agentIds))) {
      names.set(a.id, `@${a.handle}`);
    }
  }
  return { rows, names };
}

/**
 * Returns live context occupancy, active computer-brain session budget, auto-compaction state,
 * and durable summary metadata for `/context` (docs/adr/doug-0172-composer-slash-commands.md).
 */
export async function getConversationContextStatus(
  db: Database,
  userId: string,
  orgId: string,
  channelId: string,
  opts: {
    threadId?: string | null;
    agentId?: string | null;
    machines?: { status(machineId: string): Promise<{ protocol?: number | null } | null> } | null;
  } = {},
): Promise<ConversationContextStatus> {
  const place = await requireChannelAccess(db, userId, orgId, channelId);
  const threadId = opts.threadId ?? null;
  if (threadId) await assertThreadExists(db, orgId, channelId, threadId);

  const agent = await resolveConversationAgent(db, orgId, channelId, opts.agentId);
  const window = threadId ? null : await sessionWindowAt(db, orgId, channelId, new Date());
  const rawSessionRow = agent
    ? await loadLatestConversationBrainSession(db, orgId, channelId, { threadRootId: threadId, agentId: agent.id })
    : null;
  const sessionRow = rawSessionRow && (!window || rawSessionRow.updatedAt >= window.from) ? rawSessionRow : null;

  let machineProtocol: number | null | undefined;
  const brain = agent ? brainOf(agent.brain) : "model";
  if (agent && isComputerBrain(brain) && agent.machineId && opts.machines) {
    machineProtocol = (await opts.machines.status(agent.machineId).catch(() => null))?.protocol;
  }

  let messageCount = 0;
  if (threadId) {
    messageCount = await threadMessageCount(db, orgId, threadId);
  } else {
    const [row] = await db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          eq(messages.channelId, channelId),
          isNull(messages.threadId),
          isNull(messages.deletedAt),
          window ? inSessionSql(window) : undefined,
        ),
      );
    messageCount = row?.n ?? 0;
  }

  const rawSummary = threadId
    ? await currentThreadSummary(db, orgId, threadId)
    : await currentChannelSummary(db, orgId, channelId);
  const summary = rawSummary && (threadId || !window || rawSummary.updatedAt >= window.from) ? rawSummary : null;

  const agentModel = agent ? (brain === "model" ? agent.model : (agent.brainModel ?? null)) : null;
  const modelCatalogWindow = agentModel ? (contextWindowOf(catalogModelOf(agentModel) ?? agentModel) ?? null) : null;
  const reportedWindow = sessionRow?.contextWindow ?? modelCatalogWindow;
  const effWindow = effectiveWindow(reportedWindow, agent?.contextTokens ?? null);
  const used = sessionRow?.lastUsedTokens ?? null;
  const percent =
    used !== null && effWindow !== null && effWindow > 0 ? Math.min(100, Math.round((used / effWindow) * 100)) : null;

  return {
    channelId,
    channelKind: place.channel.kind,
    threadId,
    agent: agent
      ? {
          id: agent.id,
          name: agent.name,
          handle: agent.handle,
          brain,
          model: agentModel,
          autoCompact: agent.autoCompact !== false,
          contextTokens: agent.contextTokens ?? null,
        }
      : null,
    session:
      agent && sessionRow
        ? {
            id: sessionRow.id,
            provider: sessionRow.provider,
            compactionMode: compactionModeOf(brain, machineProtocol),
            usedTokens: used,
            windowTokens: sessionRow.contextWindow ?? null,
            effectiveWindowTokens: effWindow,
            percent,
            compactionPending: sessionRow.compactionPending === true,
            compactionStoppedReason: sessionRow.compactionStoppedReason ?? null,
            compactionInstructions: sessionRow.compactionInstructions ?? null,
            updatedAt: sessionRow.updatedAt.toISOString(),
          }
        : null,
    conversation: {
      messageCount,
      summary: summary
        ? {
            id: summary.id,
            content: summary.content,
            coversUntil: summary.coversUntil ? summary.coversUntil.toISOString() : null,
            updatedAt: summary.updatedAt.toISOString(),
          }
        : null,
    },
  };
}

/**
 * Triggers manual context compaction (`/compact [instructions]`) on an active computer-brain session
 * or summarizes the current thread / session conversation into durable context without clearing visible history.
 */
export async function compactConversationNow(
  deps: { db: Database; context?: ContextDeps | null },
  userId: string,
  orgId: string,
  channelId: string,
  opts: {
    threadId?: string | null;
    agentId?: string | null;
    instructions?: string | null;
  } = {},
): Promise<CompactConversationResult> {
  const { db } = deps;
  const place = await requireChannelAccess(db, userId, orgId, channelId);
  const closed = closedRefusal(place.membership.standing);
  if (closed) throw closed;
  if (!can(place.membership, "post") && !can(place.workspace, "administrator")) {
    throw postRefusal(place.workspace);
  }
  const threadId = opts.threadId ?? null;
  if (threadId) await assertThreadExists(db, orgId, channelId, threadId);

  const instructions = opts.instructions?.trim().slice(0, COMPACT_INSTRUCTIONS_MAX) || null;
  const agent = await resolveConversationAgent(db, orgId, channelId, opts.agentId);
  const brain = agent ? brainOf(agent.brain) : "model";
  const window = threadId ? null : await sessionWindowAt(db, orgId, channelId, new Date());

  if (agent && isComputerBrain(brain)) {
    const rawSessionRow = await loadLatestConversationBrainSession(db, orgId, channelId, {
      threadRootId: threadId,
      agentId: agent.id,
    });
    const sessionRow = rawSessionRow && (!window || rawSessionRow.updatedAt >= window.from) ? rawSessionRow : null;
    if (sessionRow && (brain === "claude_code" || brain === "codex" || brain === "antigravity")) {
      await db
        .update(brainSessions)
        .set({
          compactionPending: true,
          compactionInstructions: instructions,
          compactionStoppedReason: null,
          ineffectiveCompactions: 0,
          failedCompactions: 0,
          updatedAt: new Date(),
        })
        .where(and(eq(brainSessions.orgId, orgId), eq(brainSessions.id, sessionRow.id)));

      let summaryId: string | null = null;
      let summaryPreview: string | null = null;
      if (threadId && deps.context) {
        const count = await threadMessageCount(db, orgId, threadId);
        if (count >= 2) {
          const item = await ensureThreadSummary(deps.context, orgId, threadId, {
            force: true,
            instructions,
          }).catch(() => null);
          summaryId = item?.id ?? null;
          summaryPreview = item?.content ? item.content.slice(0, 240) : null;
        }
      }
      return {
        mode: "scheduled",
        sessionId: sessionRow.id,
        provider: sessionRow.provider,
        agentId: agent.id,
        instructions,
        messageCount: null,
        summaryId,
        summaryPreview,
      };
    }
  }

  if (!deps.context) {
    return {
      mode: "unavailable",
      sessionId: null,
      provider: agent ? brain : null,
      agentId: agent?.id ?? null,
      instructions,
      messageCount: null,
      summaryId: null,
      summaryPreview: null,
    };
  }

  if (threadId) {
    const count = await threadMessageCount(db, orgId, threadId);
    if (count < 2) {
      return {
        mode: "nothing_to_compact",
        sessionId: null,
        provider: agent ? brain : null,
        agentId: agent?.id ?? null,
        instructions,
        messageCount: count,
        summaryId: null,
        summaryPreview: null,
      };
    }
    const item = await ensureThreadSummary(deps.context, orgId, threadId, { force: true, instructions });
    return {
      mode: item ? "summarized" : "nothing_to_compact",
      sessionId: null,
      provider: agent ? brain : null,
      agentId: agent?.id ?? null,
      instructions,
      messageCount: count,
      summaryId: item?.id ?? null,
      summaryPreview: item?.content ? item.content.slice(0, 240) : null,
    };
  }

  const { rows, names } = await channelSessionMessages(db, orgId, channelId);
  if (rows.length < 2) {
    return {
      mode: "nothing_to_compact",
      sessionId: null,
      provider: agent ? brain : null,
      agentId: agent?.id ?? null,
      instructions,
      messageCount: rows.length,
      summaryId: null,
      summaryPreview: null,
    };
  }
  const item = await ensureChannelSummary(deps.context, orgId, channelId, rows, names, { instructions });
  return {
    mode: item ? "summarized" : "nothing_to_compact",
    sessionId: null,
    provider: agent ? brain : null,
    agentId: agent?.id ?? null,
    instructions,
    messageCount: rows.length,
    summaryId: item?.id ?? null,
    summaryPreview: item?.content ? item.content.slice(0, 240) : null,
  };
}
