import { and, type Database, desc, type Executor, eq, inArray, isNotNull, isNull, schema, sql } from "@talos/db";
import { recordAudit } from "./audit";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { type MachineRow, machineOnline } from "./machines";
import { assertActiveMembership, can, getMembership, requireActiveMembership } from "./organizations";

const { accountMachineLinks, agentRuns, agents, channelMembers, machineCalibrations, machines, organizations } = schema;

/**
 * Agents on several computers of the same account (docs/adr/doug-0160-cross-machine-agent-channels.md): which
 * computer each agent works on, what a channel's agents span, and a person's own computers from their other
 * workspaces brought into this one (`account_machine_links`). Rows only: the hub and the runner are unchanged.
 */

/** Where an agent works, as its teammates, the router and the apps read it. */
export interface TeamMachine {
  id: string;
  name: string;
  /** `linux`, `darwin`, `windows` or `other`. */
  os: string;
  online: boolean;
  /** The workspace's agents running there now. */
  activeRuns: number;
  /** How many agents may think there at once, when its measurement was applied (ADR doug-0076); null: unknown. */
  maxConcurrent: number | null;
  /** Another workspace's computer brought in under the same account. */
  linked: boolean;
}

const OS_NAMES: Record<string, string> = { darwin: "macOS", windows: "Windows", linux: "Linux" };
export const osWords = (os: string) => OS_NAMES[os] ?? os;

/** `computer "PC" (Windows, online, 1 running)` for the prompts. */
export function machineWords(m: TeamMachine) {
  const parts = [
    m.os && m.os !== "other" ? osWords(m.os) : "",
    m.online ? "online" : "offline",
    m.activeRuns > 0 ? `${m.activeRuns}${m.maxConcurrent ? ` of ${m.maxConcurrent}` : ""} running` : "",
    m.linked ? "from another workspace" : "",
  ].filter(Boolean);
  return `computer "${m.name.replace(/["\n]/g, " ")}" (${parts.join(", ")})`;
}

/** The latest applied measurement's brains at once, by computer. */
async function appliedLimits(db: Executor, machineIds: string[]) {
  if (machineIds.length === 0) return new Map<string, number>();
  const rows = await db
    .select({ machineId: machineCalibrations.machineId, limits: machineCalibrations.appliedLimits })
    .from(machineCalibrations)
    .where(and(inArray(machineCalibrations.machineId, machineIds), isNotNull(machineCalibrations.appliedAt)))
    .orderBy(desc(machineCalibrations.appliedAt));
  const out = new Map<string, number>();
  for (const r of rows) {
    if (out.has(r.machineId)) continue;
    const n = Number((r.limits as { brainMaxProcesses?: unknown } | null)?.brainMaxProcesses);
    if (Number.isFinite(n) && n > 0) out.set(r.machineId, n);
  }
  return out;
}

/** How many of the workspace's agents run on each computer now. */
async function runningOn(db: Executor, orgId: string, machineIds: string[]) {
  if (machineIds.length === 0) return new Map<string, number>();
  const rows = await db
    .select({ machineId: agents.machineId, n: sql<number>`count(*)::int` })
    .from(agentRuns)
    .innerJoin(agents, and(eq(agents.orgId, agentRuns.orgId), eq(agents.id, agentRuns.agentId)))
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.status, "running"), inArray(agents.machineId, machineIds)))
    .groupBy(agents.machineId);
  return new Map(rows.flatMap((r) => (r.machineId ? [[r.machineId, Number(r.n)] as const] : [])));
}

/** These computers of the workspace as `TeamMachine`s (removed ones left out). */
async function teamMachinesOf(db: Executor, orgId: string, machineIds: string[], now = new Date()) {
  const ids = [...new Set(machineIds)];
  if (ids.length === 0) return new Map<string, TeamMachine>();
  const [rows, running, limits] = await Promise.all([
    db
      .select({
        id: machines.id,
        name: machines.name,
        os: machines.os,
        online: machines.online,
        lastSeenAt: machines.lastSeenAt,
        deletedAt: machines.deletedAt,
      })
      .from(machines)
      .where(and(eq(machines.orgId, orgId), inArray(machines.id, ids), isNull(machines.deletedAt))),
    runningOn(db, orgId, ids),
    appliedLimits(db, ids),
  ]);
  return new Map(
    rows.map((m) => [
      m.id,
      {
        id: m.id,
        name: m.name,
        os: m.os,
        online: machineOnline(m, now),
        activeRuns: running.get(m.id) ?? 0,
        maxConcurrent: limits.get(m.id) ?? null,
        linked: false,
      } satisfies TeamMachine,
    ]),
  );
}

/** The computer each of these agents works on (an agent with none is left out). */
export async function agentMachines(
  db: Executor,
  orgId: string,
  agentIds: readonly string[],
): Promise<Map<string, TeamMachine>> {
  const ids = [...new Set(agentIds)].filter(Boolean);
  if (ids.length === 0) return new Map();
  const homes = await db
    .select({ id: agents.id, machineId: agents.machineId })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), inArray(agents.id, ids), isNotNull(agents.machineId)));
  const byId = await teamMachinesOf(
    db,
    orgId,
    homes.flatMap((h) => (h.machineId ? [h.machineId] : [])),
  );
  return new Map(
    homes.flatMap((h) => {
      const m = h.machineId ? byId.get(h.machineId) : undefined;
      return m ? [[h.id, m] as const] : [];
    }),
  );
}

/** The distinct computers of a set of agents, the busiest share first. */
export function distinctMachines(byAgent: Map<string, TeamMachine>): (TeamMachine & { agentIds: string[] })[] {
  const out = new Map<string, TeamMachine & { agentIds: string[] }>();
  for (const [agentId, m] of byAgent) {
    const seen = out.get(m.id);
    if (seen) seen.agentIds.push(agentId);
    else out.set(m.id, { ...m, agentIds: [agentId] });
  }
  return [...out.values()].sort((a, b) => b.agentIds.length - a.agentIds.length || a.name.localeCompare(b.name));
}

/** The active agents of a conversation and the computer each works on. */
export async function channelAgentMachines(db: Executor, orgId: string, channelId: string) {
  const members = await db
    .select({ agentId: channelMembers.agentId })
    .from(channelMembers)
    .innerJoin(agents, and(eq(agents.orgId, channelMembers.orgId), eq(agents.id, channelMembers.agentId)))
    .where(and(eq(channelMembers.orgId, orgId), eq(channelMembers.channelId, channelId), isNull(agents.archivedAt)));
  return agentMachines(
    db,
    orgId,
    members.flatMap((m) => (m.agentId ? [m.agentId] : [])),
  );
}

/**
 * Said to the agents of a conversation whose agents work on two or more computers: big work splits into independent
 * parts, one per computer, by `tell_agent`, and files cross between them through the Drive.
 */
export function multiMachinePrompt(spread: (TeamMachine & { handles: string[] })[]) {
  if (spread.length < 2) return "";
  const lines = spread.map((m) => `- ${machineWords(m)}: ${m.handles.map((h) => `@${h}`).join(", ")}`);
  return [
    "# Computers in this conversation",
    "The agents here work on different computers of the same people:",
    ...lines,
    "- A big job splits into independent parts, one per computer, handed at the same time with tell_agent (or ask_agent for an answer you need), so the computers work in parallel: give each part to an agent on an online computer with room, and to the computer whose system and tools fit it.",
    "- Each computer has its own files: pass work between them as Drive files (artifact_ids), never as paths on your own computer.",
    "- Say which computer has which part, and bring the results together in one answer.",
  ].join("\n");
}

/** What the channel lead adds when its channel's agents span several computers. */
export const MULTI_MACHINE_LEAD_LINE =
  "- The members here work on different computers (# Computers in this conversation): split big work into parallel parts across them, weighing which are online, their system and how busy they are, and share files through the Drive.";

// ── A person's own computers from their other workspaces ─────────────────────

/** Whether this person is an active member of this workspace now. */
async function activeMember(db: Database, userId: string, orgId: string) {
  const membership = await getMembership(db, userId, orgId);
  if (!membership) return null;
  try {
    assertActiveMembership(membership);
    return membership;
  } catch {
    return null;
  }
}

/** A computer this person paired for themselves (never one marked the workspace's), not removed. */
const ownedBy = (m: Pick<MachineRow, "kind" | "pairedByUserId" | "belongsToWorkspace" | "deletedAt">, userId: string) =>
  m.kind === "connected" && m.pairedByUserId === userId && !m.belongsToWorkspace && !m.deletedAt;

export interface AccountMachine {
  id: string;
  name: string;
  os: string;
  online: boolean;
  orgId: string;
  orgName: string;
  /** `native`: it is this workspace's; `linked`: brought in already; `available`: can be brought in. */
  state: "native" | "linked" | "available";
}

/**
 * The person's own connected computers in every workspace where they are an active member, each with whether it is
 * this workspace's, brought in already, or can be. Only their own: never a computer someone else paired.
 */
export async function listAccountPersonalMachines(
  db: Database,
  userId: string,
  currentOrgId: string,
): Promise<AccountMachine[]> {
  await requireActiveMembership(db, userId, currentOrgId);
  const orgRows = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(schema.organizationMembers)
    .innerJoin(organizations, eq(organizations.id, schema.organizationMembers.orgId))
    .where(eq(schema.organizationMembers.userId, userId));
  const active: { id: string; name: string }[] = [];
  for (const o of orgRows) if (await activeMember(db, userId, o.id)) active.push(o);
  if (active.length === 0) return [];
  const rows = await db
    .select()
    .from(machines)
    .where(
      and(
        inArray(
          machines.orgId,
          active.map((o) => o.id),
        ),
        eq(machines.pairedByUserId, userId),
        eq(machines.kind, "connected"),
        eq(machines.belongsToWorkspace, false),
        isNull(machines.deletedAt),
      ),
    )
    .orderBy(machines.createdAt);
  const links = await db
    .select({ machineId: accountMachineLinks.sourceMachineId })
    .from(accountMachineLinks)
    .where(eq(accountMachineLinks.orgId, currentOrgId));
  const linked = new Set(links.map((l) => l.machineId));
  const names = new Map(active.map((o) => [o.id, o.name]));
  const now = new Date();
  return rows.map((m) => ({
    id: m.id,
    name: m.name,
    os: m.os,
    online: machineOnline(m, now),
    orgId: m.orgId,
    orgName: names.get(m.orgId) ?? "",
    state: m.orgId === currentOrgId ? "native" : linked.has(m.id) ? "linked" : "available",
  }));
}

export interface MachineLinkView {
  id: string;
  machineId: string;
  name: string;
  os: string;
  online: boolean;
  sourceOrgId: string;
  sourceOrgName: string;
  ownerUserId: string;
  /** The person asking may remove it (its owner, or an administrator). */
  canRemove: boolean;
  createdAt: string;
}

type LinkRow = typeof accountMachineLinks.$inferSelect;

/**
 * A link still holds: its owner is an active member of both workspaces, and the computer is still theirs, in the
 * workspace the link names, not removed. Read again on every use, so leaving either workspace ends it at once.
 */
async function linkHolds(db: Database, link: LinkRow): Promise<MachineRow | null> {
  const [machine] = await db.select().from(machines).where(eq(machines.id, link.sourceMachineId));
  if (!machine || machine.orgId !== link.sourceOrgId || !ownedBy(machine, link.ownerUserId)) return null;
  const [here, there] = await Promise.all([
    activeMember(db, link.ownerUserId, link.orgId),
    activeMember(db, link.ownerUserId, link.sourceOrgId),
  ]);
  return here && there ? machine : null;
}

/**
 * A computer as this workspace may reach it: one of its own, or a person's own computer from another workspace
 * brought in by a link that still holds (`linkHolds`). Null otherwise: nothing of another workspace leaks.
 */
export async function resolveOrgMachine(
  db: Database,
  orgId: string,
  machineId: string,
): Promise<{ machine: MachineRow; link: LinkRow | null } | null> {
  const [native] = await db
    .select()
    .from(machines)
    .where(and(eq(machines.orgId, orgId), eq(machines.id, machineId), isNull(machines.deletedAt)));
  if (native) return { machine: native, link: null };
  const [link] = await db
    .select()
    .from(accountMachineLinks)
    .where(and(eq(accountMachineLinks.orgId, orgId), eq(accountMachineLinks.sourceMachineId, machineId)));
  if (!link) return null;
  const machine = await linkHolds(db, link);
  return machine ? { machine, link } : null;
}

/** The computers brought into this workspace whose links still hold, as every member reads them. */
export async function listMachineLinks(db: Database, userId: string, orgId: string): Promise<MachineLinkView[]> {
  const membership = await requireActiveMembership(db, userId, orgId);
  const links = await db
    .select({ link: accountMachineLinks, sourceOrgName: organizations.name })
    .from(accountMachineLinks)
    .innerJoin(organizations, eq(organizations.id, accountMachineLinks.sourceOrgId))
    .where(eq(accountMachineLinks.orgId, orgId))
    .orderBy(accountMachineLinks.createdAt);
  const now = new Date();
  const out: MachineLinkView[] = [];
  for (const { link, sourceOrgName } of links) {
    const machine = await linkHolds(db, link);
    if (!machine) continue;
    out.push({
      id: link.id,
      machineId: machine.id,
      name: link.label ?? machine.name,
      os: machine.os,
      online: machineOnline(machine, now),
      sourceOrgId: link.sourceOrgId,
      sourceOrgName,
      ownerUserId: link.ownerUserId,
      canRemove: link.ownerUserId === userId || can(membership, "administrator"),
      createdAt: link.createdAt.toISOString(),
    });
  }
  return out;
}

/**
 * Brings one of the person's own computers from another workspace into this one. They must be an active member of
 * both, and the computer theirs (paired by them, not marked the workspace's). Bringing it again changes nothing.
 */
export async function linkAccountMachine(
  db: Database,
  orgId: string,
  userId: string,
  sourceMachineId: string,
): Promise<MachineLinkView> {
  await requireActiveMembership(db, userId, orgId);
  const [machine] = await db
    .select()
    .from(machines)
    .where(and(eq(machines.id, sourceMachineId), isNull(machines.deletedAt)));
  // Someone else's computer reads as none: whether it exists is not theirs to learn.
  if (!machine || !ownedBy(machine, userId)) throw new NotFoundError("Computer not found", "machine.not_found");
  if (machine.orgId === orgId) {
    throw new ValidationError("This computer is already this workspace's", "machine_link.same_workspace");
  }
  await requireActiveMembership(db, userId, machine.orgId).catch(() => {
    throw new NotFoundError("Computer not found", "machine.not_found");
  });
  const [made] = await db
    .insert(accountMachineLinks)
    .values({ orgId, sourceOrgId: machine.orgId, sourceMachineId: machine.id, ownerUserId: userId })
    .onConflictDoNothing()
    .returning({ id: accountMachineLinks.id });
  if (made) {
    await recordAudit(db, {
      orgId,
      actor: { type: "person", id: userId },
      action: "machine.linked",
      target: { type: "machine", id: machine.id },
      details: { name: machine.name, from: machine.orgId },
    });
  }
  const view = (await listMachineLinks(db, userId, orgId)).find((l) => l.machineId === machine.id);
  if (!view) throw new NotFoundError("Computer not found", "machine.not_found");
  return view;
}

/** Takes a brought computer out of this workspace: its owner, or an administrator. Its own workspace keeps it. */
export async function unlinkAccountMachine(db: Database, orgId: string, userId: string, sourceMachineId: string) {
  const membership = await requireActiveMembership(db, userId, orgId);
  const [link] = await db
    .select()
    .from(accountMachineLinks)
    .where(and(eq(accountMachineLinks.orgId, orgId), eq(accountMachineLinks.sourceMachineId, sourceMachineId)));
  if (!link) throw new NotFoundError("Computer not found", "machine.not_found");
  if (link.ownerUserId !== userId && !can(membership, "administrator")) {
    throw new ForbiddenError("Only the computer's owner or an administrator can remove it here", "machine.forbidden");
  }
  await db.delete(accountMachineLinks).where(eq(accountMachineLinks.id, link.id));
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: userId },
    action: "machine.unlinked",
    target: { type: "machine", id: sourceMachineId },
    details: { from: link.sourceOrgId },
  });
}

/** A workspace's own computers and the ones brought in, as `TeamMachine`s (the router's and the lead's map). */
export async function workspaceMachineRoster(db: Database, orgId: string): Promise<TeamMachine[]> {
  const own = await db
    .select({ id: machines.id })
    .from(machines)
    .where(and(eq(machines.orgId, orgId), isNull(machines.deletedAt)));
  const mine = [
    ...(
      await teamMachinesOf(
        db,
        orgId,
        own.map((m) => m.id),
      )
    ).values(),
  ];
  const links = await db.select().from(accountMachineLinks).where(eq(accountMachineLinks.orgId, orgId));
  const now = new Date();
  const brought: TeamMachine[] = [];
  for (const link of links) {
    const machine = await linkHolds(db, link);
    if (!machine) continue;
    brought.push({
      id: machine.id,
      name: link.label ?? machine.name,
      os: machine.os,
      online: machineOnline(machine, now),
      activeRuns: 0,
      maxConcurrent: null,
      linked: true,
    });
  }
  return [...mine, ...brought];
}
