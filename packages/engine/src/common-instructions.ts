import { type Database, type Executor, eq, schema } from "@talos/db";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { caches } from "./cache";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { can, getMembership, type Membership } from "./organizations";

/**
 * Standing instructions shared across every agent in a workspace (`organization_settings.common_instructions`)
 * and per-group instructions (`agent_groups.instructions`), unless an agent opts out via
 * `agents.skip_common_instructions` (docs/adr/doug-0086-common-agent-instructions.md).
 */

const { agentGroups, organizationSettings } = schema;

/** Maximum character length for workspace-wide common instructions. */
export const COMMON_INSTRUCTIONS_MAX = 20_000;

/** Maximum character length for group-wide instructions. */
export const GROUP_INSTRUCTIONS_MAX = 10_000;

export interface CommonInstructionsView {
  instructions: string;
  canEdit: boolean;
}

export interface GroupInstructionsInfo {
  id: string;
  name: string;
  instructions: string;
}

/** Validates and normalizes instructions text against a character budget. */
export function normalizeInstructions(raw: string, max: number, label: string): string {
  const cleaned = raw.trim();
  if (cleaned.length > max) {
    throw new ValidationError(`${label} cannot exceed ${max} characters`, "validation.too_long", { max });
  }
  return cleaned;
}

/** Anyone with `configure` or `manage_agents` may edit workspace-wide common instructions. */
export function canEditCommonInstructions(membership: Membership | null | undefined): boolean {
  return Boolean(membership && (can(membership, "configure") || can(membership, "manage_agents")));
}

/**
 * Reads the workspace's standing instructions for all agents, cached in `caches.commonInstructions`
 * (`${orgId}:org`) so prompt building across channels shares a single cached prefix.
 */
export async function commonInstructionsForOrg(db: Executor, orgId: string): Promise<string> {
  const key = `${orgId}:org`;
  const hit = caches.commonInstructions.get(key);
  if (typeof hit === "string") return hit;
  const [row] = await db
    .select({ instructions: organizationSettings.commonInstructions })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  const value = (row?.instructions ?? "").trim();
  caches.commonInstructions.set(key, value);
  return value;
}

/**
 * Reads the group name and standing instructions for one agent's `groupId` (`${orgId}:groups`).
 * Returns null when the agent has no group or the group's instructions are empty.
 */
export async function groupInstructionsForAgent(
  db: Executor,
  orgId: string,
  groupId: string | null | undefined,
): Promise<GroupInstructionsInfo | null> {
  if (!groupId) return null;
  const key = `${orgId}:groups`;
  let byId = caches.commonInstructions.get(key) as Map<string, GroupInstructionsInfo> | undefined;
  if (!(byId instanceof Map)) {
    const rows = await db
      .select({ id: agentGroups.id, name: agentGroups.name, instructions: agentGroups.instructions })
      .from(agentGroups)
      .where(eq(agentGroups.orgId, orgId));
    byId = new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, instructions: r.instructions.trim() }]));
    caches.commonInstructions.set(key, byId);
  }
  const info = byId.get(groupId);
  if (!info?.instructions) return null;
  return info;
}

/** Formats the `# Instructions for all agents` prompt section, or empty string when blank. */
export function commonInstructionsBlock(text: string): string {
  const clean = text.trim();
  return clean ? `# Instructions for all agents\n${demoteEmbeddedH1(clean)}` : "";
}

/**
 * Shifts top-level `# ` headings inside embedded text (an agent's, the workspace's or a group's instructions, the
 * organization's context) to `## `, outside fenced code blocks, so `contextSections` keeps the whole text under its
 * parent heading: a CLI session never drops or reorders a part of it, and a "# Approvals" written there never merges
 * into the system's own (docs/adr/doug-0142-agent-instructions-clarity-and-architecture.md §4).
 */
export function demoteEmbeddedH1(text: string): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s*```/.test(line)) {
        fenced = !fenced;
        return line;
      }
      return !fenced && /^# /.test(line) ? `#${line}` : line;
    })
    .join("\n");
}

/** Formats the `# Instructions for <group.name>` prompt section, or empty string when blank. */
export function groupInstructionsBlock(group: Pick<GroupInstructionsInfo, "name" | "instructions"> | null): string {
  if (!group) return "";
  const clean = group.instructions.trim();
  if (!clean) return "";
  return `# Instructions for ${group.name.trim() || "this group"}\n${demoteEmbeddedH1(clean)}`;
}

/** Reads workspace common instructions for any member, along with whether the caller can edit them. */
export async function getCommonInstructions(
  db: Database,
  userId: string,
  orgId: string,
): Promise<CommonInstructionsView> {
  const membership = await getMembership(db, userId, orgId);
  if (!membership) throw new NotFoundError("Organization not found");
  return {
    instructions: await commonInstructionsForOrg(db, orgId),
    canEdit: canEditCommonInstructions(membership),
  };
}

/** Updates workspace-wide common instructions, invalidates cache, and writes an audit entry without logging prompt text. */
export async function setCommonInstructions(
  db: Database,
  actorId: string,
  orgId: string,
  instructions: string,
): Promise<CommonInstructionsView> {
  const membership = await getMembership(db, actorId, orgId);
  if (!membership) throw new NotFoundError("Organization not found");
  if (!canEditCommonInstructions(membership)) {
    throw new ForbiddenError("You can't change this workspace's common instructions");
  }
  const clean = normalizeInstructions(instructions, COMMON_INSTRUCTIONS_MAX, "commonInstructions");
  await db.transaction(async (tx) => {
    await tx
      .insert(organizationSettings)
      .values({ orgId, commonInstructions: clean })
      .onConflictDoUpdate({
        target: organizationSettings.orgId,
        set: { commonInstructions: clean, updatedAt: new Date() },
      });
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "organization.common_instructions_updated",
      target: { type: "organization", id: orgId },
      details: { chars: clean.length, empty: clean.length === 0 },
    });
  });
  caches.commonInstructions.delete(`${orgId}:org`);
  return { instructions: clean, canEdit: true };
}
