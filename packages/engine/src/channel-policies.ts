import { and, type Database, eq, schema, sql } from "@talos/db";
import { caches } from "./cache";

const { agents, channelMembers, channels } = schema;

export type OrgChannelLeadMode = "off" | "explicit" | "doug_default";
export const CHANNEL_LEAD_MODES = ["inherit", "agent", "none"] as const;
export type ChannelLeadMode = (typeof CHANNEL_LEAD_MODES)[number];
export const CHANNEL_BROWSER_MODES = ["members", "agent", "none"] as const;
export type ChannelBrowserMode = (typeof CHANNEL_BROWSER_MODES)[number];

export interface ChannelPolicies {
  kind: string;
  visibility: string;
  leadMode: ChannelLeadMode;
  leadAgentId: string | null;
  isolated: boolean;
  browserMode: ChannelBrowserMode;
  browserAgentId: string | null;
}

export type ChannelBrowserVerdict =
  | { allowed: true }
  | { allowed: false; reason: "none"; text: string }
  | {
      allowed: false;
      reason: "other_agent";
      agentId: string;
      handle: string | null;
      name: string | null;
      text: string;
    };

/**
 * Per-turn rule shown inside `# Where you are` when a channel has `channels.isolated = true`
 * (docs/adr/doug-0097-channel-lead-and-context.md §4).
 */
export const ISOLATED_MEMORY_RULE =
  "This channel is isolated: anything you save with remember, save_how_to or learn here stays scoped to this channel only (never shared to your other chats or workspace copies), and you cannot edit or forget memories from outside this channel.";

/** Loads the channel's policy columns (cached through `caches.channels`). */
export async function channelPoliciesOf(
  db: Database,
  orgId: string,
  channelId: string,
): Promise<ChannelPolicies | null> {
  const row = (await caches.channels.getOrLoad(`${orgId}:${channelId}`, async () => {
    const [found] = await db
      .select()
      .from(channels)
      .where(and(eq(channels.id, channelId), eq(channels.orgId, orgId)));
    return found ?? null;
  })) as typeof channels.$inferSelect | null;
  if (!row) return null;
  return {
    kind: row.kind,
    visibility: row.visibility,
    leadMode: (row.leadMode ?? "inherit") as ChannelLeadMode,
    leadAgentId: row.leadAgentId ?? null,
    isolated: Boolean(row.isolated),
    browserMode: (row.browserMode ?? "members") as ChannelBrowserMode,
    browserAgentId: row.browserAgentId ?? null,
  };
}

/**
 * Whether `channelId` is an isolated channel (`channels.isolated = true` on a `kind = 'channel'` room).
 * Exported for memory tools, background learning and memory reviewers (docs/adr/doug-0097-channel-lead-and-context.md §4).
 */
export async function isChannelIsolated(db: Database, orgId: string, channelId: string): Promise<boolean> {
  const policy = await channelPoliciesOf(db, orgId, channelId);
  return Boolean(policy && policy.kind === "channel" && policy.isolated);
}

/**
 * Fail-closed check of whether `agentId` may use browser tools (`browser_*`) or `web_task` in `channelId`
 * (docs/adr/doug-0097-channel-lead-and-context.md §4).
 */
export async function channelBrowserVerdict(
  db: Database,
  orgId: string,
  channelId: string,
  agentId: string,
): Promise<ChannelBrowserVerdict> {
  const policy = await channelPoliciesOf(db, orgId, channelId);
  if (policy?.kind !== "channel" || policy.browserMode === "members") {
    return { allowed: true };
  }
  if (policy.browserMode === "none") {
    return {
      allowed: false,
      reason: "none",
      text: "Browser access is turned off in this channel. Do the work without the browser, or tell the person that the browser is disabled in this channel.",
    };
  }
  // `browserMode === "agent"`: fail-closed whenever the designated agent is missing, archived/deleted or not a member.
  if (!policy.browserAgentId) {
    return {
      allowed: false,
      reason: "none",
      text: "Browser access is turned off in this channel (no active browser agent is set). Do the work without the browser, or tell the person.",
    };
  }
  const [designated] = await db
    .select({
      id: agents.id,
      name: agents.name,
      handle: agents.handle,
      archivedAt: agents.archivedAt,
      deletedAt: agents.deletedAt,
      member: channelMembers.channelId,
    })
    .from(agents)
    .leftJoin(
      channelMembers,
      and(
        eq(channelMembers.orgId, orgId),
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.agentId, agents.id),
      ),
    )
    .where(and(eq(agents.orgId, orgId), eq(agents.id, policy.browserAgentId)))
    .limit(1);
  if (!designated || designated.archivedAt !== null || designated.deletedAt !== null || !designated.member) {
    return {
      allowed: false,
      reason: "none",
      text: "Browser access is turned off in this channel because the designated browser agent is no longer active here. Do the work without the browser, or tell the person.",
    };
  }
  if (designated.id === agentId) return { allowed: true };
  return {
    allowed: false,
    reason: "other_agent",
    agentId: designated.id,
    handle: designated.handle,
    name: designated.name,
    text: `In this channel, only ${designated.name} (@${designated.handle}) may use the browser. Do not call browser tools or web_task here; hand browser steps to @${designated.handle} with tell_agent or ask_agent.`,
  };
}

/**
 * Per-turn browser policy line injected into `# Where you are` when the channel restricts browser access,
 * or `null` when default (`members`) or not a channel (docs/adr/doug-0097-channel-lead-and-context.md §4).
 */
export async function channelBrowserRuleLine(
  db: Database,
  orgId: string,
  channelId: string,
  agentId: string,
): Promise<string | null> {
  const policy = await channelPoliciesOf(db, orgId, channelId);
  if (policy?.kind !== "channel" || policy.browserMode === "members") return null;
  const verdict = await channelBrowserVerdict(db, orgId, channelId, agentId);
  if (verdict.allowed) {
    return "Browser rule here: only you may use the browser in this channel. Other members hand their browser steps to you.";
  }
  return `Browser rule here: ${verdict.text}`;
}

/**
 * Atomically fails-closed channel policies referencing `agentId` when that agent leaves a channel (`channelId` set)
 * or is archived/deleted (all channels in `orgId`):
 * - `browser_agent_id = agentId` → `browser_mode = 'none'`, `browser_agent_id = null` (fail-closed, never opens to all).
 * - `lead_agent_id = agentId` → `lead_agent_id = null`, and if `lead_mode = 'agent'` sets `lead_mode = 'none'`.
 */
export async function demoteChannelAgentPolicies(
  db: Database,
  orgId: string,
  agentId: string,
  channelId?: string,
): Promise<string[]> {
  const scope = channelId ? and(eq(channels.orgId, orgId), eq(channels.id, channelId)) : eq(channels.orgId, orgId);
  const browserAffected = await db
    .update(channels)
    .set({ browserMode: "none", browserAgentId: null })
    .where(and(scope, eq(channels.browserAgentId, agentId)))
    .returning({ id: channels.id });
  const leadAffected = await db
    .update(channels)
    .set({
      leadAgentId: null,
      leadMode: sql`CASE WHEN ${channels.leadMode} = 'agent' THEN 'none' ELSE ${channels.leadMode} END`,
    })
    .where(and(scope, eq(channels.leadAgentId, agentId)))
    .returning({ id: channels.id });
  const ids = [...new Set([...browserAffected.map((r) => r.id), ...leadAffected.map((r) => r.id)])];
  for (const id of ids) caches.channels.delete(`${orgId}:${id}`);
  return ids;
}
