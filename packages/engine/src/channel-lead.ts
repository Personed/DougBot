import { and, type Database, eq, isNull, schema } from "@talos/db";
import { type AiStatusDeps, agentAiState } from "./ai-status";
import { canTalkTo, speakerFor } from "./audience";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { caches } from "./cache";
import { channelPoliciesOf, type OrgChannelLeadMode } from "./channel-policies";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { MULTI_MACHINE_LEAD_LINE } from "./machine-channels";
import { can, getMembership, requirePermission } from "./organizations";
import { isRightHand, rightHandId } from "./right-hand";

const { agents, channelMembers, organizationSettings, rightHandBrains } = schema;

export const ORG_CHANNEL_LEAD_MODES = ["off", "explicit", "doug_default"] as const;

/**
 * Concise per-turn guidance injected into `# Where you are` when the running agent acts as the channel's lead
 * (docs/adr/doug-0097-channel-lead-and-context.md §1). Lives in the per-turn block, never the cached session prefix.
 */
export const CHANNEL_LEAD_PROMPT = [
  "You are acting as the lead of this channel for this turn.",
  "- Break down multi-agent or open requests and delegate specialist parts to the channel's members with tell_agent or ask_agent instead of doing specialist work yourself when a member owns it.",
  "- Do not repeat work another member is already doing; handle directly only what is simple or clearly yours.",
  "- Consolidate delegated results into one clear, direct answer for the person.",
].join("\n");

/**
 * The lead's guidance for this turn: with the channel's agents on two or more computers, also to split big work across
 * them in parallel (docs/adr/doug-0160-cross-machine-agent-channels.md §2).
 */
export const channelLeadPrompt = (spansComputers: boolean) =>
  spansComputers ? `${CHANNEL_LEAD_PROMPT}\n${MULTI_MACHINE_LEAD_LINE}` : CHANNEL_LEAD_PROMPT;

/** The cache key `setChannelLeadMode` and `updateOrgSettings` drop when the mode changes. */
export const channelLeadModeCacheKey = (orgId: string) => `${orgId}:channel-lead`;

/** Workspace-level channel lead mode (`organization_settings.channel_lead_mode`), cached per org and defaulting to `'off'`. */
export async function channelLeadModeOf(db: Database, orgId: string): Promise<OrgChannelLeadMode> {
  return caches.orgs.getOrLoad(channelLeadModeCacheKey(orgId), async () => {
    const [row] = await db
      .select({ channelLeadMode: organizationSettings.channelLeadMode })
      .from(organizationSettings)
      .where(eq(organizationSettings.orgId, orgId));
    const mode = row?.channelLeadMode;
    if (mode === "explicit" || mode === "doug_default") return mode;
    return "off";
  }) as Promise<OrgChannelLeadMode>;
}

export interface ChannelLeadModeView {
  mode: OrgChannelLeadMode;
  canEdit: boolean;
}

/** Reads workspace channel lead mode for Settings › Geral (`configure` or `manage_channels`). */
export async function getChannelLeadMode(db: Database, userId: string, orgId: string): Promise<ChannelLeadModeView> {
  const membership = await getMembership(db, userId, orgId);
  if (!membership) throw new NotFoundError("Organization not found");
  if (!can(membership, "configure") && !can(membership, "manage_channels")) {
    throw new ForbiddenError("You can't see this workspace's settings");
  }
  return {
    mode: await channelLeadModeOf(db, orgId),
    canEdit: can(membership, "configure") || can(membership, "manage_channels"),
  };
}

/**
 * Updates `organization_settings.channel_lead_mode` (docs/adr/doug-0097-channel-lead-and-context.md §2).
 * Requires `configure`, `manage_channels`, or `administrator`, and writes an audit row.
 */
export async function setChannelLeadMode(
  db: Database,
  actorId: string,
  orgId: string,
  mode: OrgChannelLeadMode,
): Promise<ChannelLeadModeView> {
  if (!ORG_CHANNEL_LEAD_MODES.includes(mode)) {
    throw new ValidationError("Invalid channel lead mode", "channel_lead.invalid_mode");
  }
  const membership = await getMembership(db, actorId, orgId);
  if (!membership || (!can(membership, "configure") && !can(membership, "manage_channels"))) {
    await requirePermission(db, actorId, orgId, "configure");
  }
  const before = await channelLeadModeOf(db, orgId);
  await db
    .insert(organizationSettings)
    .values({ orgId, channelLeadMode: mode, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: organizationSettings.orgId,
      set: { channelLeadMode: mode, updatedAt: new Date() },
    });
  caches.orgs.delete(channelLeadModeCacheKey(orgId));
  if (before !== mode) {
    await recordAudit(db, {
      orgId,
      ...actingFor(actorId),
      action: "organization.channel_lead_mode_changed",
      target: { type: "organization", id: orgId },
      details: { before, after: mode },
    });
  }
  return { mode, canEdit: true };
}

export interface ResolveChannelLeadInput {
  orgId: string;
  channelId: string;
  authorUserId: string | null;
  /** Eligible router candidates in the channel (optional; queried from `channel_members` when omitted). */
  candidates?: readonly { id: string }[];
  /** Agents currently out of office (budget/quota exhausted) that must not be selected as lead. */
  outOfOffice?: ReadonlySet<string>;
  /** AI status dependencies so `no_ai` / `plan_not_shared` degrade cleanly to no lead. */
  ai?: Omit<AiStatusDeps, "db">;
}

/**
 * Resolves the effective channel lead for one message, or `null` when plain routing should run
 * (docs/adr/doug-0097-channel-lead-and-context.md §2).
 *
 * Non-negotiable guards:
 * - Always `null` when `channel_lead_mode === 'off'`, `channel.kind !== 'channel'`, or `channel.leadMode === 'none'`.
 * - An explicit lead (`lead_mode === 'agent'`) must be active, not on operator hold, not `outOfOffice`, a channel
 *   member (or the right hand), within `audienceSql` for `authorUserId`, and have usable AI.
 * - Conditional Doug default (`lead_mode === 'inherit'` + `channel_lead_mode === 'doug_default'`) never takes private
 *   channels (unless Doug is already an explicit member), DMs, `task`/`file` channels, people-only channels, single-
 *   specialist channels, or channels where `authorUserId` is outside Doug's audience or Doug lacks usable AI.
 * - Any unavailability degrades cleanly to `null` (plain router); a channel never stalls waiting on a lead.
 */
export async function resolveChannelLead(db: Database, input: ResolveChannelLeadInput): Promise<string | null> {
  const mode = await channelLeadModeOf(db, input.orgId);
  if (mode === "off") return null;
  const policy = await channelPoliciesOf(db, input.orgId, input.channelId);
  if (policy?.kind !== "channel" || policy.leadMode === "none") return null;

  const isEligible = async (agentId: string, requireMemberUnlessRightHand: boolean): Promise<boolean> => {
    if (input.outOfOffice?.has(agentId)) return false;
    const [agent] = await db
      .select({
        id: agents.id,
        orgId: agents.orgId,
        builtin: agents.builtin,
        ownerUserId: agents.ownerUserId,
        audienceMode: agents.audienceMode,
        audienceUserIds: agents.audienceUserIds,
        audienceRoleIds: agents.audienceRoleIds,
        consultable: agents.consultable,
        archivedAt: agents.archivedAt,
        deletedAt: agents.deletedAt,
        operatorHoldAt: agents.operatorHoldAt,
        brain: agents.brain,
        model: agents.model,
        credentialId: agents.credentialId,
        machineId: agents.machineId,
        brainAccountId: agents.brainAccountId,
        brainAccountPinned: agents.brainAccountPinned,
        fallbackMode: agents.fallbackMode,
        planForOthers: agents.planForOthers,
      })
      .from(agents)
      .where(and(eq(agents.orgId, input.orgId), eq(agents.id, agentId)));
    if (!agent || agent.archivedAt !== null || agent.deletedAt !== null || agent.operatorHoldAt !== null) {
      return false;
    }
    if (requireMemberUnlessRightHand && !isRightHand(agent)) {
      const [member] = await db
        .select({ channelId: channelMembers.channelId })
        .from(channelMembers)
        .where(
          and(
            eq(channelMembers.orgId, input.orgId),
            eq(channelMembers.channelId, input.channelId),
            eq(channelMembers.agentId, agentId),
          ),
        )
        .limit(1);
      if (!member) return false;
    }
    if (input.authorUserId) {
      const speaker = await speakerFor(db, input.orgId, input.authorUserId);
      if (!canTalkTo(agent, input.authorUserId, speaker)) return false;
    }
    if (input.ai) {
      const state = await agentAiState({ db, ...input.ai }, agent, undefined, input.authorUserId ?? undefined).catch(
        () => ({ state: "no_ai" as const }),
      );
      if (state.state !== "ready") return false;
      if ("standIn" in state && (state.standIn?.code === "plan_not_shared" || state.standIn?.via === "house")) {
        return false;
      }
    } else if (
      isRightHand(agent) &&
      agent.brain !== "model" &&
      agent.brainAccountId &&
      !agent.planForOthers &&
      input.authorUserId &&
      input.authorUserId !== agent.ownerUserId
    ) {
      // Lightweight fallback when `ai` deps aren't passed: honor `plan_not_shared` unless the author has their own brain.
      const [personal] = await db
        .select({ userId: rightHandBrains.userId })
        .from(rightHandBrains)
        .where(and(eq(rightHandBrains.orgId, input.orgId), eq(rightHandBrains.userId, input.authorUserId)))
        .limit(1);
      if (!personal) return false;
    }
    return true;
  };

  if (policy.leadMode === "agent") {
    if (!policy.leadAgentId) return null;
    return (await isEligible(policy.leadAgentId, true)) ? policy.leadAgentId : null;
  }

  // `policy.leadMode === "inherit"`: only active when workspace mode is `doug_default`.
  if (mode !== "doug_default") return null;
  const dougId = await rightHandId(db, input.orgId);
  if (!dougId) return null;

  // Determine active agent members in this channel (and whether Doug is an explicit member).
  const memberRows = await db
    .select({ agentId: channelMembers.agentId })
    .from(channelMembers)
    .innerJoin(agents, eq(agents.id, channelMembers.agentId))
    .where(
      and(
        eq(channelMembers.orgId, input.orgId),
        eq(channelMembers.channelId, input.channelId),
        isNull(agents.archivedAt),
        isNull(agents.deletedAt),
      ),
    );
  const memberAgentIds = new Set(memberRows.flatMap((r) => (r.agentId ? [r.agentId] : [])));
  const dougIsMember = memberAgentIds.has(dougId);

  // Private channels never auto-adopt Doug unless Doug is already an explicit member.
  if (policy.visibility !== "public" && !dougIsMember) return null;

  // Count distinct active agents besides Doug (using provided candidates when available, else active members).
  const pool = input.candidates ? input.candidates.map((c) => c.id) : [...memberAgentIds];
  const otherAgents = new Set(pool.filter((id) => id !== dougId));

  // People-only channels (0 agents) and single-specialist channels (1 specialist, Doug not a member) never adopt Doug.
  if (otherAgents.size === 0) return null;
  if (otherAgents.size === 1 && !dougIsMember) return null;

  return (await isEligible(dougId, false)) ? dougId : null;
}
