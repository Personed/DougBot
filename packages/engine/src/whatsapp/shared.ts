import { bareJid, isGroupJid } from "@talos/adapters";
import { and, asc, type Database, eq, inArray, isNotNull, ne, or, schema } from "@talos/db";
import { appLocale } from "@talos/i18n/locale";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { can, getMembership, requirePermission } from "../organizations";
import { rightHandId } from "../right-hand";
import {
  accountToken,
  gatewayOrNull,
  inSendTurn,
  publishWhatsAppChanged,
  type WhatsAppAccountRow,
  type WhatsAppDeps,
} from "./accounts";
import { storeWhatsAppMessage } from "./inbound";

/**
 * Shared Doug WhatsApp number across workspaces (docs/adr/doug-0172-shared-doug-whatsapp.md).
 * One connected number (Evolution QR or Meta Cloud API) owned by `account.orgId` can be shared
 * with other workspaces managed by the same person (`whatsapp_account_shares`), routing:
 * - 1:1 DMs to the member's active workspace (`whatsapp_shared_member_routes`, switched via `/ws`),
 * - Groups to the explicitly bound workspace (`whatsapp_shared_group_routes`, bound via UI or `/ws`).
 * Never exposes the home workspace's client chats or unshared groups to adopted workspaces.
 */

type SharedDeps = Pick<WhatsAppDeps, "db" | "pubsub"> &
  Partial<Pick<WhatsAppDeps, "gateway" | "metaGateway" | "keyWrappers">>;

export interface SharedWorkspaceOption {
  orgId: string;
  name: string;
  sharedAt?: string;
}

export interface WhatsAppAccountSharesView {
  accountId: string;
  sharedWith: (SharedWorkspaceOption & { sharedAt: string })[];
  availableOrgs: SharedWorkspaceOption[];
}

/** All org ids allowed to use this number: its home workspace first, followed by shared workspaces. */
export async function accountAllowedOrgIds(db: Database, account: Pick<WhatsAppAccountRow, "id" | "orgId">) {
  const rows = await db
    .select({ orgId: schema.whatsappAccountShares.orgId })
    .from(schema.whatsappAccountShares)
    .where(eq(schema.whatsappAccountShares.accountId, account.id))
    .orderBy(asc(schema.whatsappAccountShares.createdAt));
  return [account.orgId, ...rows.map((r) => r.orgId)];
}

/** Whether `orgId` owns `account` or has an active share row for it. */
export async function isAccountAvailableToOrg(
  db: Database,
  account: Pick<WhatsAppAccountRow, "id" | "orgId">,
  orgId: string,
): Promise<boolean> {
  if (account.orgId === orgId) return true;
  const [row] = await db
    .select({ id: schema.whatsappAccountShares.id })
    .from(schema.whatsappAccountShares)
    .where(and(eq(schema.whatsappAccountShares.accountId, account.id), eq(schema.whatsappAccountShares.orgId, orgId)));
  return row !== undefined;
}

/** Whether this number is currently shared with at least one other workspace. */
export async function hasAccountShares(db: Database, accountId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.whatsappAccountShares.id })
    .from(schema.whatsappAccountShares)
    .where(eq(schema.whatsappAccountShares.accountId, accountId))
    .limit(1);
  return row !== undefined;
}

/** All WhatsApp numbers owned by other workspaces that are shared into `orgId`. */
export async function listSharedWhatsAppAccountsForOrg(db: Database, orgId: string) {
  const rows = await db
    .select({
      account: schema.whatsappAccounts,
      homeOrgName: schema.organizations.name,
      sharedAt: schema.whatsappAccountShares.createdAt,
    })
    .from(schema.whatsappAccountShares)
    .innerJoin(schema.whatsappAccounts, eq(schema.whatsappAccounts.id, schema.whatsappAccountShares.accountId))
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.whatsappAccounts.orgId))
    .where(eq(schema.whatsappAccountShares.orgId, orgId))
    .orderBy(asc(schema.whatsappAccountShares.createdAt));
  return rows;
}

/** Map of `accountId -> sharedOrgIds[]` for a set of owned accounts. */
export async function sharedOrgIdsByAccount(db: Database, accountIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (accountIds.length === 0) return map;
  const rows = await db
    .select({
      accountId: schema.whatsappAccountShares.accountId,
      orgId: schema.whatsappAccountShares.orgId,
    })
    .from(schema.whatsappAccountShares)
    .where(inArray(schema.whatsappAccountShares.accountId, accountIds))
    .orderBy(asc(schema.whatsappAccountShares.createdAt));
  for (const row of rows) {
    const list = map.get(row.accountId) ?? [];
    list.push(row.orgId);
    map.set(row.accountId, list);
  }
  return map;
}

/** Workspaces this number is shared with, and other workspaces the caller manages that can adopt it. */
export async function listWhatsAppAccountShares(
  db: Database,
  userId: string,
  orgId: string,
  accountId: string,
): Promise<WhatsAppAccountSharesView> {
  await requirePermission(db, userId, orgId, "manage_connectors");
  const [account] = await db
    .select()
    .from(schema.whatsappAccounts)
    .where(and(eq(schema.whatsappAccounts.id, accountId), eq(schema.whatsappAccounts.orgId, orgId)));
  if (!account) throw new NotFoundError("WhatsApp number not found");

  const sharedRows = await db
    .select({
      orgId: schema.whatsappAccountShares.orgId,
      name: schema.organizations.name,
      sharedAt: schema.whatsappAccountShares.createdAt,
    })
    .from(schema.whatsappAccountShares)
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.whatsappAccountShares.orgId))
    .where(eq(schema.whatsappAccountShares.accountId, accountId))
    .orderBy(asc(schema.organizations.name));

  const sharedSet = new Set(sharedRows.map((r) => r.orgId));

  // Find all other active workspaces where this user holds `manage_connectors`.
  const memberships = await db
    .select({
      orgId: schema.organizations.id,
      name: schema.organizations.name,
    })
    .from(schema.organizationMembers)
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.organizationMembers.orgId))
    .where(and(eq(schema.organizationMembers.userId, userId), ne(schema.organizations.id, orgId)))
    .orderBy(asc(schema.organizations.name));

  const availableOrgs: SharedWorkspaceOption[] = [];
  for (const row of memberships) {
    if (sharedSet.has(row.orgId)) continue;
    const m = await getMembership(db, userId, row.orgId);
    if (m && can(m, "manage_connectors")) {
      availableOrgs.push({ orgId: row.orgId, name: row.name });
    }
  }

  return {
    accountId,
    sharedWith: sharedRows.map((r) => ({ orgId: r.orgId, name: r.name, sharedAt: r.sharedAt.toISOString() })),
    availableOrgs,
  };
}

/** Share a number owned by `orgId` with `targetOrgId` (caller must hold `manage_connectors` in both). */
export async function shareWhatsAppAccount(
  deps: SharedDeps,
  userId: string,
  orgId: string,
  accountId: string,
  targetOrgId: string,
) {
  if (orgId === targetOrgId) throw new ValidationError("This number already belongs to this workspace");
  await requirePermission(deps.db, userId, orgId, "manage_connectors");
  await requirePermission(deps.db, userId, targetOrgId, "manage_connectors");
  const [account] = await deps.db
    .select()
    .from(schema.whatsappAccounts)
    .where(and(eq(schema.whatsappAccounts.id, accountId), eq(schema.whatsappAccounts.orgId, orgId)));
  if (!account) throw new NotFoundError("WhatsApp number not found");

  await deps.db
    .insert(schema.whatsappAccountShares)
    .values({ accountId: account.id, orgId: targetOrgId, sharedBy: userId })
    .onConflictDoNothing({ target: [schema.whatsappAccountShares.accountId, schema.whatsappAccountShares.orgId] });

  // Turn on `teamDoug` automatically when the home org has a Doug so members can talk with it seamlessly.
  if (!account.teamDoug && (await rightHandId(deps.db, orgId))) {
    await deps.db
      .update(schema.whatsappAccounts)
      .set({ teamDoug: true })
      .where(eq(schema.whatsappAccounts.id, account.id));
  }

  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "whatsapp.account_shared",
    target: { type: "whatsapp_account", id: account.id },
    details: { targetOrgId },
  });
  await recordAudit(deps.db, {
    orgId: targetOrgId,
    ...actingFor(userId),
    action: "whatsapp.account_shared",
    target: { type: "whatsapp_account", id: account.id },
    details: { sourceOrgId: orgId },
  });

  await publishWhatsAppChanged(deps, account, { also: [userId] });
  return listWhatsAppAccountShares(deps.db, userId, orgId, accountId);
}

/** Revoke a workspace's access to a shared number; allowed by a manager of either workspace. */
export async function unshareWhatsAppAccount(
  deps: SharedDeps,
  userId: string,
  orgId: string,
  accountId: string,
  targetOrgId: string,
) {
  await requirePermission(deps.db, userId, orgId, "manage_connectors");
  const [account] = await deps.db
    .select()
    .from(schema.whatsappAccounts)
    .where(eq(schema.whatsappAccounts.id, accountId));
  if (!account) throw new NotFoundError("WhatsApp number not found");
  if (orgId !== account.orgId && orgId !== targetOrgId) {
    throw new ForbiddenError("Only a manager of the owning or shared workspace may remove this share");
  }

  await deps.db.transaction(async (tx) => {
    await tx
      .delete(schema.whatsappAccountShares)
      .where(
        and(
          eq(schema.whatsappAccountShares.accountId, account.id),
          eq(schema.whatsappAccountShares.orgId, targetOrgId),
        ),
      );
    await tx
      .delete(schema.whatsappSharedMemberRoutes)
      .where(
        and(
          eq(schema.whatsappSharedMemberRoutes.accountId, account.id),
          eq(schema.whatsappSharedMemberRoutes.orgId, targetOrgId),
        ),
      );
    await tx
      .delete(schema.whatsappSharedGroupRoutes)
      .where(
        and(
          eq(schema.whatsappSharedGroupRoutes.accountId, account.id),
          eq(schema.whatsappSharedGroupRoutes.orgId, targetOrgId),
        ),
      );
    await tx
      .delete(schema.whatsappGroupConfigs)
      .where(
        and(eq(schema.whatsappGroupConfigs.accountId, account.id), eq(schema.whatsappGroupConfigs.orgId, targetOrgId)),
      );
  });

  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "whatsapp.account_unshared",
    target: { type: "whatsapp_account", id: account.id },
    details: { targetOrgId, sourceOrgId: account.orgId },
  });

  await publishWhatsAppChanged(deps, account, { also: [userId] });
  return { ok: true as const };
}

/**
 * Active workspace for a linked member writing 1:1 on `account`, or null if they are not an active member of any
 * workspace allowed on `account`.
 */
export async function resolveSharedMemberOrg(
  db: Database,
  account: Pick<WhatsAppAccountRow, "id" | "orgId">,
  userId: string,
): Promise<string | null> {
  const allowed = await accountAllowedOrgIds(db, account);
  if (allowed.length === 1) {
    return (await getMembership(db, userId, account.orgId)) ? account.orgId : null;
  }
  const [route] = await db
    .select({ orgId: schema.whatsappSharedMemberRoutes.orgId })
    .from(schema.whatsappSharedMemberRoutes)
    .where(
      and(
        eq(schema.whatsappSharedMemberRoutes.accountId, account.id),
        eq(schema.whatsappSharedMemberRoutes.userId, userId),
      ),
    );
  if (route && allowed.includes(route.orgId) && (await getMembership(db, userId, route.orgId))) {
    return route.orgId;
  }
  for (const candidate of allowed) {
    if (await getMembership(db, userId, candidate)) return candidate;
  }
  return null;
}

/** Persist the active workspace for `userId` on `accountId`. */
export async function setSharedMemberOrg(db: Database, accountId: string, userId: string, orgId: string) {
  await db
    .insert(schema.whatsappSharedMemberRoutes)
    .values({ accountId, userId, orgId, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [schema.whatsappSharedMemberRoutes.accountId, schema.whatsappSharedMemberRoutes.userId],
      set: { orgId, updatedAt: new Date() },
    });
}

/** Which workspace owns a group chat on `account`: explicit share route if still active, else `account.orgId`. */
export async function resolveSharedGroupOrg(
  db: Database,
  account: Pick<WhatsAppAccountRow, "id" | "orgId">,
  chatId: string,
): Promise<string> {
  const [route] = await db
    .select({ orgId: schema.whatsappSharedGroupRoutes.orgId })
    .from(schema.whatsappSharedGroupRoutes)
    .where(eq(schema.whatsappSharedGroupRoutes.chatId, chatId));
  if (!route || route.orgId === account.orgId) return account.orgId;
  return (await isAccountAvailableToOrg(db, account, route.orgId)) ? route.orgId : account.orgId;
}

/**
 * Bind a group chat on a shared number to `targetOrgId` (or back to `account.orgId`).
 * Caller must hold `manage_connectors` in `targetOrgId` (and in `orgId`, the workspace initiating the change).
 */
export async function setSharedGroupWorkspace(
  deps: SharedDeps,
  userId: string,
  orgId: string,
  accountId: string,
  chatId: string,
  targetOrgId: string,
) {
  await requirePermission(deps.db, userId, orgId, "manage_connectors");
  await requirePermission(deps.db, userId, targetOrgId, "manage_connectors");
  const [account] = await deps.db
    .select()
    .from(schema.whatsappAccounts)
    .where(eq(schema.whatsappAccounts.id, accountId));
  if (!account || !(await isAccountAvailableToOrg(deps.db, account, orgId))) {
    throw new NotFoundError("WhatsApp number not found");
  }
  if (!(await isAccountAvailableToOrg(deps.db, account, targetOrgId))) {
    throw new ValidationError("This number is not shared with that workspace");
  }
  const [chat] = await deps.db
    .select()
    .from(schema.whatsappChats)
    .where(and(eq(schema.whatsappChats.id, chatId), eq(schema.whatsappChats.accountId, account.id)));
  if (!chat || !chat.group) throw new NotFoundError("Group conversation not found");

  const [targetOrg] = await deps.db
    .select({ id: schema.organizations.id, name: schema.organizations.name })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, targetOrgId));
  if (!targetOrg) throw new NotFoundError("Workspace not found");

  const targetDoug = await rightHandId(deps.db, targetOrgId);

  await deps.db.transaction(async (tx) => {
    if (targetOrgId === account.orgId) {
      await tx.delete(schema.whatsappSharedGroupRoutes).where(eq(schema.whatsappSharedGroupRoutes.chatId, chat.id));
    } else {
      await tx
        .insert(schema.whatsappSharedGroupRoutes)
        .values({ accountId: account.id, chatId: chat.id, orgId: targetOrgId, linkedBy: userId })
        .onConflictDoUpdate({
          target: schema.whatsappSharedGroupRoutes.chatId,
          set: { orgId: targetOrgId, linkedBy: userId },
        });
    }
    // Clear any group config belonging to a different workspace and ensure a Doug autopilot config for the target org.
    const [existing] = await tx
      .select()
      .from(schema.whatsappGroupConfigs)
      .where(eq(schema.whatsappGroupConfigs.chatId, chat.id));
    if (existing && existing.orgId !== targetOrgId) {
      await tx.delete(schema.whatsappGroupConfigs).where(eq(schema.whatsappGroupConfigs.id, existing.id));
    }
    if (!existing || existing.orgId !== targetOrgId) {
      await tx.insert(schema.whatsappGroupConfigs).values({
        orgId: targetOrgId,
        accountId: account.id,
        chatId: chat.id,
        autopilotMode: targetDoug ? "autopilot" : "off",
        triggerMode: "mention",
        senderPolicy: "team_only",
        allowedSenderJids: [],
        agentId: targetDoug,
        updatedByUserId: userId,
      });
    }
  });

  await recordAudit(deps.db, {
    orgId: targetOrgId,
    ...actingFor(userId),
    action: "whatsapp.group_workspace_set",
    target: { type: "whatsapp_chat", id: chat.id },
    details: { accountId: account.id, targetOrgId },
  });
  await publishWhatsAppChanged(deps, account, { chatId: chat.id, also: [userId] });
  return { chatId: chat.id, orgId: targetOrgId, orgName: targetOrg.name };
}

/** Find a linked userId for a sender JID on `account.id` (from 1:1 chats on this number). */
async function linkedUserOnAccount(db: Database, accountId: string, senderJid: string): Promise<string | null> {
  const addr = bareJid(senderJid);
  if (!addr || isGroupJid(addr)) return null;
  const chats = schema.whatsappChats;
  const rows = await db
    .selectDistinct({ userId: chats.memberUserId })
    .from(chats)
    .where(
      and(
        eq(chats.accountId, accountId),
        eq(chats.group, false),
        isNotNull(chats.memberUserId),
        or(eq(chats.jid, addr), eq(chats.lid, addr)),
      ),
    );
  const users = [...new Set(rows.map((r) => r.userId).filter((u): u is string => !!u))];
  return users.length === 1 ? (users[0] as string) : null;
}

/** Send a system reply on WhatsApp for `/ws` commands and store it without triggering quiet mode. */
async function sendCommandReply(
  deps: SharedDeps,
  account: WhatsAppAccountRow,
  chat: typeof schema.whatsappChats.$inferSelect,
  text: string,
) {
  const gateway = gatewayOrNull(deps, account);
  if (!gateway || !deps.keyWrappers) return;
  const token = await accountToken({ keyWrappers: deps.keyWrappers }, account);
  const sent = await inSendTurn(account, chat.jid, () => gateway.sendText(token, { to: chat.jid, text }));
  const stored = await storeWhatsAppMessage(deps.db, account, {
    id: sent.id,
    chat: bareJid(chat.jid),
    sender: account.jid ?? "",
    senderName: account.pushName,
    fromMe: true,
    group: chat.group,
    groupName: chat.group ? chat.name : "",
    at: sent.at,
    kind: "text",
    text,
    replyTo: null,
    media: null,
    raw: { _wsCommand: true },
  });
  if (!stored.fresh) {
    await deps.db
      .update(schema.whatsappChats)
      .set({ personAt: chat.personAt })
      .where(eq(schema.whatsappChats.id, chat.id));
  }
}

/** The active right hand's display name in a workspace, for shared-number answers. */
async function rightHandName(db: Database, orgId: string): Promise<string | null> {
  const id = await rightHandId(db, orgId);
  if (!id) return null;
  const [agent] = await db.select({ name: schema.agents.name }).from(schema.agents).where(eq(schema.agents.id, id));
  return agent?.name ?? null;
}

const WS_COMMAND = /^\/(?:ws|workspace)(?:\s+(.*))?$/i;

function matchWorkspace(orgs: { id: string; name: string }[], query: string) {
  const q = query.trim();
  if (!q) return null;
  const num = Number.parseInt(q, 10);
  if (/^\d+$/.test(q) && num >= 1 && num <= orgs.length) return orgs[num - 1] ?? null;
  const lower = q.toLowerCase();
  return (
    orgs.find((o) => o.name.toLowerCase() === lower) ??
    orgs.find((o) => o.name.toLowerCase().startsWith(lower)) ??
    orgs.find((o) => o.name.toLowerCase().includes(lower)) ??
    null
  );
}

/**
 * Handles `/ws` and `/workspace` commands on a shared WhatsApp number (both 1:1 DM and groups).
 * Returns `true` when the message was handled as a command (so it is not forwarded to any agent).
 */
export async function handleSharedWorkspaceCommand(
  deps: SharedDeps,
  account: WhatsAppAccountRow,
  chatId: string,
  senderJid: string,
  text: string,
): Promise<boolean> {
  const match = WS_COMMAND.exec(text.trim());
  if (!match) return false;
  if (!(await hasAccountShares(deps.db, account.id))) return false;

  const [chat] = await deps.db.select().from(schema.whatsappChats).where(eq(schema.whatsappChats.id, chatId));
  if (!chat || chat.accountId !== account.id) return false;

  const userId = chat.group ? await linkedUserOnAccount(deps.db, account.id, senderJid) : chat.memberUserId;
  if (!userId) return false;

  const [user] = await deps.db
    .select({ locale: schema.users.locale })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  const pt = (user?.locale ? appLocale([user.locale]) : "pt-BR") === "pt-BR";

  const allowedIds = await accountAllowedOrgIds(deps.db, account);
  const orgRows = await deps.db
    .select({ id: schema.organizations.id, name: schema.organizations.name })
    .from(schema.organizations)
    .where(inArray(schema.organizations.id, allowedIds));
  const orgById = new Map(orgRows.map((o) => [o.id, o]));
  const orderedOrgs = allowedIds.map((id) => orgById.get(id)).filter((o): o is { id: string; name: string } => !!o);

  const arg = (match[1] ?? "").trim();

  if (!chat.group) {
    // 1:1 DM: member can switch between any shared workspace they belong to.
    const memberOrgs: { id: string; name: string }[] = [];
    for (const org of orderedOrgs) {
      if (await getMembership(deps.db, userId, org.id)) memberOrgs.push(org);
    }
    if (memberOrgs.length === 0) return false;

    const currentOrgId = await resolveSharedMemberOrg(deps.db, account, userId);
    const currentOrg = memberOrgs.find((o) => o.id === currentOrgId) ?? memberOrgs[0];

    if (!arg) {
      const list = memberOrgs
        .map((o, i) => `${i + 1}. ${o.name}${o.id === currentOrg?.id ? (pt ? " (atual)" : " (current)") : ""}`)
        .join("\n");
      const reply = pt
        ? `Workspace atual: *${currentOrg?.name}*\n\nWorkspaces disponíveis neste número:\n${list}\n\nPara trocar, envie */ws número* ou */ws nome*.`
        : `Current workspace: *${currentOrg?.name}*\n\nAvailable workspaces on this number:\n${list}\n\nTo switch, send */ws number* or */ws name*.`;
      await sendCommandReply(deps, account, chat, reply).catch(() => {});
      return true;
    }

    const picked = matchWorkspace(memberOrgs, arg);
    if (!picked) {
      const reply = pt
        ? `Não encontrei o workspace "${arg}". Envie */ws* para ver a lista.`
        : `Couldn't find workspace "${arg}". Send */ws* to see the list.`;
      await sendCommandReply(deps, account, chat, reply).catch(() => {});
      return true;
    }

    await setSharedMemberOrg(deps.db, account.id, userId, picked.id);
    const assistant = (await rightHandName(deps.db, picked.id)) ?? (pt ? "o assistente" : "the assistant");
    const reply = pt
      ? `Pronto! Agora você está falando com *${assistant}* no workspace *${picked.name}*.`
      : `Done! You're now talking to *${assistant}* in workspace *${picked.name}*.`;
    await sendCommandReply(deps, account, chat, reply).catch(() => {});
    return true;
  }

  // Group: only managers (`manage_connectors`) can rebind a group; any verified member can inspect with `/ws`.
  const currentOrgId = await resolveSharedGroupOrg(deps.db, account, chat.id);
  const currentOrg = orgById.get(currentOrgId);
  const managedOrgs: { id: string; name: string }[] = [];
  for (const org of orderedOrgs) {
    const m = await getMembership(deps.db, userId, org.id);
    if (m && can(m, "manage_connectors")) managedOrgs.push(org);
  }

  if (!arg) {
    if (managedOrgs.length === 0) {
      const reply = pt
        ? `Este grupo está conectado ao workspace *${currentOrg?.name ?? ""}*.`
        : `This group is connected to workspace *${currentOrg?.name ?? ""}*.`;
      await sendCommandReply(deps, account, chat, reply).catch(() => {});
      return true;
    }
    const list = managedOrgs
      .map((o, i) => `${i + 1}. ${o.name}${o.id === currentOrgId ? (pt ? " (atual)" : " (current)") : ""}`)
      .join("\n");
    const reply = pt
      ? `Este grupo está conectado ao workspace *${currentOrg?.name ?? ""}*.\n\nPara trocar o workspace deste grupo, envie */ws número* ou */ws nome*:\n${list}`
      : `This group is connected to workspace *${currentOrg?.name ?? ""}*.\n\nTo bind this group to another workspace, send */ws number* or */ws name*:\n${list}`;
    await sendCommandReply(deps, account, chat, reply).catch(() => {});
    return true;
  }

  if (managedOrgs.length === 0) {
    const reply = pt
      ? "Apenas quem gerencia conectores pode trocar o workspace deste grupo."
      : "Only someone who manages connectors can change this group's workspace.";
    await sendCommandReply(deps, account, chat, reply).catch(() => {});
    return true;
  }

  const picked = matchWorkspace(managedOrgs, arg);
  if (!picked) {
    const reply = pt
      ? `Não encontrei o workspace "${arg}". Envie */ws* para ver os workspaces disponíveis.`
      : `Couldn't find workspace "${arg}". Send */ws* to see available workspaces.`;
    await sendCommandReply(deps, account, chat, reply).catch(() => {});
    return true;
  }

  await setSharedGroupWorkspace(deps, userId, picked.id, account.id, chat.id, picked.id);
  const assistant = (await rightHandName(deps.db, picked.id)) ?? (pt ? "o assistente" : "the assistant");
  const reply = pt
    ? `Pronto! Este grupo agora está conectado a *${assistant}* no workspace *${picked.name}*.`
    : `Done! This group is now connected to *${assistant}* in workspace *${picked.name}*.`;
  await sendCommandReply(deps, account, chat, reply).catch(() => {});
  return true;
}
