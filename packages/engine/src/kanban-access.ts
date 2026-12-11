import { and, type Executor, eq, inArray, schema } from "@talos/db";
import { ForbiddenError } from "./errors";
import { can, getMembership, requireActiveMembership } from "./organizations";
import { AUDIENCE_MAX } from "./task-access";

type KanbanBoardAudienceMode = schema.KanbanBoardAudienceMode;

const { kanbanBoards, organizationMembers, organizationMemberRoles, orgRoles } = schema;

export const KANBAN_AUDIENCE_MODES: readonly KanbanBoardAudienceMode[] = ["everyone", "people", "owner"];
export const KANBAN_AUDIENCE_MAX = AUDIENCE_MAX;

export type KanbanActor =
  | { type: "person"; userId: string }
  | { type: "agent"; agentId: string; onBehalfOfUserId?: string | null };

export interface BoardAudience {
  mode: KanbanBoardAudienceMode;
  userIds: string[];
  roleIds: string[];
}

export interface BoardPrivacyRow {
  id: string;
  orgId: string;
  createdByType: string | null;
  createdById: string | null;
  audienceMode: KanbanBoardAudienceMode;
  audienceUserIds: string[];
  audienceRoleIds: string[];
}

export const actorUserId = (actor: KanbanActor): string | null =>
  actor.type === "person" ? actor.userId : (actor.onBehalfOfUserId ?? null);

export const boardAudienceOf = (
  board: Pick<BoardPrivacyRow, "audienceMode" | "audienceUserIds" | "audienceRoleIds">,
): BoardAudience => ({
  mode: board.audienceMode,
  userIds: board.audienceMode === "everyone" ? [] : [...board.audienceUserIds],
  roleIds: board.audienceMode === "everyone" ? [] : [...board.audienceRoleIds],
});

/** Clean user/role lists for storing board audience, capping at KANBAN_AUDIENCE_MAX. */
export async function cleanBoardAudience(
  db: Executor,
  orgId: string,
  input: { mode: KanbanBoardAudienceMode; userIds?: readonly string[]; roleIds?: readonly string[] },
  creatorUserId?: string | null,
): Promise<{ audienceMode: KanbanBoardAudienceMode; audienceUserIds: string[]; audienceRoleIds: string[] }> {
  const mode: KanbanBoardAudienceMode = KANBAN_AUDIENCE_MODES.includes(input.mode) ? input.mode : "everyone";
  if (mode === "everyone") {
    return { audienceMode: "everyone", audienceUserIds: [], audienceRoleIds: [] };
  }
  const rawUsers = [...new Set((input.userIds ?? []).filter(Boolean))].slice(0, KANBAN_AUDIENCE_MAX);
  const rawRoles = [...new Set((input.roleIds ?? []).filter(Boolean))].slice(0, KANBAN_AUDIENCE_MAX);
  if (mode === "owner" && creatorUserId && !rawUsers.includes(creatorUserId) && rawUsers.length < KANBAN_AUDIENCE_MAX) {
    rawUsers.push(creatorUserId);
  }
  const [validUsers, validRoles] = await Promise.all([
    rawUsers.length
      ? db
          .select({ userId: organizationMembers.userId })
          .from(organizationMembers)
          .where(and(eq(organizationMembers.orgId, orgId), inArray(organizationMembers.userId, rawUsers)))
      : Promise.resolve([]),
    rawRoles.length
      ? db
          .select({ id: orgRoles.id })
          .from(orgRoles)
          .where(and(eq(orgRoles.orgId, orgId), inArray(orgRoles.id, rawRoles), eq(orgRoles.kind, "custom")))
      : Promise.resolve([]),
  ]);
  return {
    audienceMode: mode,
    audienceUserIds: validUsers.map((r) => r.userId),
    audienceRoleIds: validRoles.map((r) => r.id),
  };
}

/** Which role ids a user holds in this org. */
async function userRoleIdsOf(db: Executor, orgId: string, userId: string): Promise<Set<string>> {
  const rows = await db
    .select({ roleId: organizationMemberRoles.roleId })
    .from(organizationMemberRoles)
    .where(and(eq(organizationMemberRoles.orgId, orgId), eq(organizationMemberRoles.userId, userId)));
  return new Set(rows.map((r) => r.roleId));
}

export async function canSeeBoardRow(
  db: Executor,
  actor: KanbanActor,
  board: BoardPrivacyRow,
  prefetchedRoles?: Set<string>,
): Promise<boolean> {
  if (board.audienceMode === "everyone") return true;
  const uid = actorUserId(actor);
  if (!uid) return false;
  if (board.createdByType === "person" && board.createdById === uid) return true;
  if (board.audienceMode === "owner") {
    return board.createdByType !== "person" && board.audienceUserIds.includes(uid);
  }
  if (board.audienceUserIds.includes(uid)) return true;
  if (board.audienceRoleIds.length === 0) return false;
  const roles = prefetchedRoles ?? (await userRoleIdsOf(db, board.orgId, uid));
  return board.audienceRoleIds.some((rid) => roles.has(rid));
}

/** Filter a list of board rows to those visible to the actor, fetching roles at most once. */
export async function filterVisibleBoards<T extends BoardPrivacyRow>(
  db: Executor,
  actor: KanbanActor,
  orgId: string,
  boards: readonly T[],
): Promise<T[]> {
  if (boards.length === 0) return [];
  const uid = actorUserId(actor);
  const needsRoleCheck = Boolean(
    uid && boards.some((b) => b.audienceMode === "people" && b.audienceRoleIds.length > 0),
  );
  const roles = uid && needsRoleCheck ? await userRoleIdsOf(db, orgId, uid) : undefined;
  const visible: T[] = [];
  for (const b of boards) {
    if (await canSeeBoardRow(db, actor, b, roles)) visible.push(b);
  }
  return visible;
}

/** Board ids in `orgId` that the actor is permitted to read. */
export async function visibleBoardIdsFor(db: Executor, actor: KanbanActor, orgId: string): Promise<Set<string>> {
  const rows = await db
    .select({
      id: kanbanBoards.id,
      orgId: kanbanBoards.orgId,
      createdByType: kanbanBoards.createdByType,
      createdById: kanbanBoards.createdById,
      audienceMode: kanbanBoards.audienceMode,
      audienceUserIds: kanbanBoards.audienceUserIds,
      audienceRoleIds: kanbanBoards.audienceRoleIds,
    })
    .from(kanbanBoards)
    .where(eq(kanbanBoards.orgId, orgId));
  const visible = await filterVisibleBoards(db, actor, orgId, rows);
  return new Set(visible.map((b) => b.id));
}

export async function requireBoardAccess(db: Executor, actor: KanbanActor, board: BoardPrivacyRow): Promise<void> {
  if (actor.type === "person") {
    await requireActiveMembership(db, actor.userId, board.orgId);
  }
  if (!(await canSeeBoardRow(db, actor, board))) {
    throw new ForbiddenError("You do not have access to this board", "board_access_denied");
  }
}

export async function canManageBoardAccess(db: Executor, actor: KanbanActor, board: BoardPrivacyRow): Promise<boolean> {
  const uid = actorUserId(actor);
  if (!uid) return false;
  if (board.createdByType === "person" && board.createdById === uid) return true;
  if (!(await canSeeBoardRow(db, actor, board))) return false;
  const membership = await getMembership(db, uid, board.orgId);
  if (!membership) return false;
  return membership.role === "owner" || can(membership, "administrator");
}

export async function requireBoardManageAccess(
  db: Executor,
  actor: KanbanActor,
  board: BoardPrivacyRow,
): Promise<void> {
  if (!(await canManageBoardAccess(db, actor, board))) {
    throw new ForbiddenError(
      "Only the board creator or an administrator can change board access",
      "board_access_denied",
    );
  }
}

/** Subset of `userIds` who are org members AND can read the given board (for notifications). */
export async function boardReadersAmong(db: Executor, boardId: string, userIds: readonly string[]): Promise<string[]> {
  const unique = [...new Set(userIds.filter(Boolean))];
  if (unique.length === 0) return [];
  const [board] = await db
    .select({
      id: kanbanBoards.id,
      orgId: kanbanBoards.orgId,
      createdByType: kanbanBoards.createdByType,
      createdById: kanbanBoards.createdById,
      audienceMode: kanbanBoards.audienceMode,
      audienceUserIds: kanbanBoards.audienceUserIds,
      audienceRoleIds: kanbanBoards.audienceRoleIds,
    })
    .from(kanbanBoards)
    .where(eq(kanbanBoards.id, boardId));
  if (!board) return [];

  const members = await db
    .select({ userId: organizationMembers.userId })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, board.orgId), inArray(organizationMembers.userId, unique)));
  const memberIds = members.map((m) => m.userId);
  if (memberIds.length === 0) return [];
  if (board.audienceMode === "everyone") return memberIds;

  const roleHolders =
    board.audienceMode === "people" && board.audienceRoleIds.length > 0
      ? new Set(
          (
            await db
              .select({ userId: organizationMemberRoles.userId })
              .from(organizationMemberRoles)
              .where(
                and(
                  eq(organizationMemberRoles.orgId, board.orgId),
                  inArray(organizationMemberRoles.userId, memberIds),
                  inArray(organizationMemberRoles.roleId, board.audienceRoleIds),
                ),
              )
          ).map((r) => r.userId),
        )
      : new Set<string>();

  return memberIds.filter((uid) => {
    if (board.createdByType === "person" && board.createdById === uid) return true;
    if (board.audienceMode === "owner") {
      return board.createdByType !== "person" && board.audienceUserIds.includes(uid);
    }
    return board.audienceUserIds.includes(uid) || roleHolders.has(uid);
  });
}
