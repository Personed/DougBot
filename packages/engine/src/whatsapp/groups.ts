import { bareJid, isGroupJid, jidPhone, type WhatsAppGroupInfo } from "@talos/adapters";
import { and, type Database, eq, inArray, isNotNull, isNull, or, schema, sql } from "@talos/db";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { caches } from "../cache";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { publishChannelsChanged } from "../events";
import { getGuardrailsConfig, type WorkspaceGuardrailsConfig } from "../guardrails";
import { type DlpConfig, type DlpFinding, scanDlpText } from "../guardrails-dlp";
import { can, getMembership, requireActiveMembership } from "../organizations";
import {
  accountToken,
  gatewayOrNull,
  publishWhatsAppChanged,
  type WhatsAppAccountRow,
  type WhatsAppDeps,
} from "./accounts";
import { isAccountAvailableToOrg, resolveSharedGroupOrg } from "./shared";

/**
 * A WhatsApp group's autopilot (docs/adr/doug-0161-whatsapp-group-autopilot.md), opted into one group at a time. A
 * group with no `whatsapp_group_configs` row behaves exactly as doug-0007 says: the number's agent, without tools,
 * when called. With one, the group says who answers, when a message reaches it, whose messages count and what it does
 * then: nothing, a suggestion, a reply without tools, or a real run with the agent's tools in a private channel of the
 * workspace, where its approvals and trail live. Who someone is in a group is never taken from WhatsApp's names: a
 * sender is a member only through a conversation a member linked to themselves, checked again on every message.
 */

export type WhatsAppGroupConfigRow = typeof schema.whatsappGroupConfigs.$inferSelect;
type ChatRow = typeof schema.whatsappChats.$inferSelect;

export const WHATSAPP_GROUP_AUTOPILOT_JOB = "whatsapp.group_autopilot";
/** The most addresses an allowlist keeps. */
export const WHATSAPP_GROUP_ALLOWLIST_MAX = 200;
export const WHATSAPP_GROUP_INSTRUCTIONS_MAX = 4000;
/** The longest quiet after a person writes from the number in a group: a day. */
export const WHATSAPP_GROUP_QUIET_MAX = 24 * 60;

export interface WhatsAppGroupConfigInput {
  autopilotMode?: schema.WhatsAppGroupAutopilotMode;
  triggerMode?: schema.WhatsAppGroupTriggerMode;
  senderPolicy?: schema.WhatsAppGroupSenderPolicy;
  allowedSenderJids?: string[];
  agentId?: string | null;
  instructions?: string | null;
  quietMinutes?: number | null;
}

/** The group's settings as the apps read them; `configured: false` is a group still on doug-0007's default. */
export interface WhatsAppGroupConfigView {
  chatId: string;
  accountId: string;
  configured: boolean;
  autopilotMode: schema.WhatsAppGroupAutopilotMode;
  triggerMode: schema.WhatsAppGroupTriggerMode;
  senderPolicy: schema.WhatsAppGroupSenderPolicy;
  allowedSenderJids: string[];
  agentId: string | null;
  linkedChannelId: string | null;
  instructions: string;
  quietMinutes: number | null;
  updatedAt: string | null;
  /** Whether the asker may change it (`manage_connectors`). */
  canEdit: boolean;
}

export function groupConfigView(
  chat: Pick<ChatRow, "id" | "accountId">,
  row: WhatsAppGroupConfigRow | null,
  canEdit: boolean,
): WhatsAppGroupConfigView {
  return {
    chatId: chat.id,
    accountId: chat.accountId,
    configured: row !== null,
    autopilotMode: row?.autopilotMode ?? "off",
    triggerMode: row?.triggerMode ?? "mention",
    senderPolicy: row?.senderPolicy ?? "team_only",
    allowedSenderJids: row?.allowedSenderJids ?? [],
    agentId: row?.agentId ?? null,
    linkedChannelId: row?.linkedChannelId ?? null,
    instructions: row?.instructions ?? "",
    quietMinutes: row?.quietMinutes ?? null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    canEdit,
  };
}

export async function groupConfigOf(db: Database, chatId: string): Promise<WhatsAppGroupConfigRow | null> {
  const [row] = await db
    .select()
    .from(schema.whatsappGroupConfigs)
    .where(eq(schema.whatsappGroupConfigs.chatId, chatId));
  return row ?? null;
}

/** The group whose autopilot runs in this channel, when one does. */
export async function groupConfigOfChannel(db: Database, orgId: string, channelId: string) {
  const [row] = await db
    .select()
    .from(schema.whatsappGroupConfigs)
    .where(
      and(eq(schema.whatsappGroupConfigs.orgId, orgId), eq(schema.whatsappGroupConfigs.linkedChannelId, channelId)),
    );
  return row ?? null;
}

/** Who answers in this group: its own agent, else the number's (only when the group belongs to the number's own workspace). */
export const groupAnswerer = (
  config: (Pick<WhatsAppGroupConfigRow, "agentId"> & Partial<Pick<WhatsAppGroupConfigRow, "orgId">>) | null,
  account: Pick<WhatsAppAccountRow, "agentId"> & Partial<Pick<WhatsAppAccountRow, "orgId">>,
) => {
  if (config?.agentId) return config.agentId;
  if (config?.orgId && account.orgId && config.orgId !== account.orgId) return null;
  return account.agentId;
};

/**
 * A sender's address as the allowlist keeps it: a phone number (`+55 11 9…`, digits, or `…@s.whatsapp.net`) as its
 * WhatsApp address, a hidden id (`…@lid`) as it is. Null: neither.
 */
export function normalizeGroupSenderJid(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (/^\d{6,20}@lid$/.test(trimmed)) return trimmed;
  const bare = bareJid(trimmed);
  if (jidPhone(bare)) return bare;
  const digits = trimmed.replace(/\D/g, "");
  if (/^[+\d\s().-]+$/.test(trimmed) && digits.length >= 8 && digits.length <= 15) return `${digits}@s.whatsapp.net`;
  return null;
}

/**
 * The workspace member a group message's sender is, or null. Only a one-to-one conversation on any of the workspace's
 * numbers that a member linked to themselves (`whatsapp_chats.member_user_id`, set only by that member or someone who
 * manages members) says so, matched by the sender's number or hidden id; and only while they are still an active member
 * (`getMembership`, which reads a blocked account as none). The name a phone gives itself (`PushName`) never counts.
 * Two members linked to the same address: nobody (no guess).
 */
export async function resolveGroupSenderMember(
  db: Database,
  orgId: string,
  sender: { jid: string; lid?: string | null },
  accountId?: string,
): Promise<string | null> {
  const addresses = [...new Set([sender.jid, sender.lid].filter((a): a is string => !!a).map(bareJid))].filter(
    (a) => !isGroupJid(a),
  );
  if (addresses.length === 0) return null;
  const chats = schema.whatsappChats;
  const scope = accountId ? or(eq(chats.orgId, orgId), eq(chats.accountId, accountId)) : eq(chats.orgId, orgId);
  const rows = await db
    .selectDistinct({ userId: chats.memberUserId })
    .from(chats)
    .where(
      and(
        scope,
        eq(chats.group, false),
        isNotNull(chats.memberUserId),
        or(inArray(chats.jid, addresses), inArray(chats.lid, addresses)),
      ),
    );
  const users = [...new Set(rows.map((r) => r.userId).filter((u): u is string => !!u))];
  if (users.length !== 1) return null;
  const userId = users[0] as string;
  return (await getMembership(db, userId, orgId)) ? userId : null;
}

/** Whether a group message reaches the agent by the group's trigger: called, in a conversation it was called into, or always. */
export function groupTriggered(
  trigger: schema.WhatsAppGroupTriggerMode,
  input: { called: boolean; sessionOpen: boolean },
): boolean {
  if (trigger === "always") return true;
  if (trigger === "session") return input.called || input.sessionOpen;
  return input.called;
}

/** Whether this sender's messages may reach the agent: a verified member, a listed address, or anyone. */
export function groupSenderAllowed(
  config: Pick<WhatsAppGroupConfigRow, "senderPolicy" | "allowedSenderJids">,
  sender: { member: string | null; jid: string; lid?: string | null },
): boolean {
  if (config.senderPolicy === "anyone") return true;
  if (sender.member) return true;
  if (config.senderPolicy !== "allowlist") return false;
  const listed = new Set(config.allowedSenderJids.map((j) => j.toLowerCase()));
  return [sender.jid, sender.lid].some((a) => !!a && listed.has(bareJid(a).toLowerCase()));
}

/**
 * Where the agent stands in a configured group: `off` (the group's mode, or someone turned it off here), `person` (left
 * to a person), `quiet` (paused, or a person wrote from the number less than the quiet time ago; a suggestion is never
 * quieted by that, a person sends it) or `on`.
 */
export function groupAgentState(
  account: Pick<WhatsAppAccountRow, "agentQuietMinutes">,
  chat: Pick<ChatRow, "agentOff" | "needsPerson" | "personAt" | "pausedUntil">,
  config: Pick<WhatsAppGroupConfigRow, "autopilotMode" | "quietMinutes">,
  now = new Date(),
): "on" | "quiet" | "off" | "person" {
  if (config.autopilotMode === "off" || chat.agentOff) return "off";
  if (chat.needsPerson) return "person";
  const quiet = config.quietMinutes ?? account.agentQuietMinutes;
  const personUntil =
    config.autopilotMode !== "suggest" && chat.personAt ? chat.personAt.getTime() + quiet * 60_000 : 0;
  if (Math.max(personUntil, chat.pausedUntil?.getTime() ?? 0) > now.getTime()) return "quiet";
  return "on";
}

/**
 * What every reply into a group is scanned for before it reaches the gateway (docs/adr/doug-0161): the workspace's own
 * DLP detectors and terms, and always CPF, CNPJ, cards and Pix keys, since a group is read by people outside. The
 * workspace's `block` (and `approve`, which nobody can give in a group) keeps the reply in the app; anything else sends
 * it with each match replaced.
 */
export function groupDlpConfig(guardrails: Pick<WorkspaceGuardrailsConfig, "dlp">): DlpConfig {
  const d = guardrails.dlp;
  const on = d.mode !== "off";
  return {
    mode: d.mode === "block" || d.mode === "approve" ? "block" : "redact",
    detectors: {
      cpf: true,
      cnpj: true,
      creditCard: true,
      pixKey: true,
      email: on && d.detectors.email,
      phoneBr: on && d.detectors.phoneBr,
    },
    customTerms: d.customTerms,
    scope: "outbound",
  };
}

/**
 * A reply bound for a WhatsApp group, through `groupDlpConfig`: the words to send (redacted), or null when the
 * workspace blocks them. A finding is audited (`whatsapp.group_dlp`), with masked samples only.
 */
export async function screenGroupOutbound(
  db: Database,
  account: Pick<WhatsAppAccountRow, "id" | "orgId">,
  chatId: string,
  text: string,
  by: { agentId: string | null },
): Promise<{ text: string | null; findings: DlpFinding[] }> {
  const config = groupDlpConfig(await getGuardrailsConfig(db, account.orgId));
  const scan = scanDlpText(text, config);
  if (!scan.matched) return { text, findings: [] };
  const blocked = config.mode === "block";
  await recordAudit(db, {
    orgId: account.orgId,
    actor: by.agentId ? { type: "agent", id: by.agentId } : { type: "system", id: null },
    action: "whatsapp.group_dlp",
    target: { type: "whatsapp_chat", id: chatId },
    details: {
      accountId: account.id,
      action: blocked ? "blocked" : "redacted",
      findings: scan.findings.map((f) => ({ detector: f.detector, count: f.count, samples: f.samplesMasked })),
    },
  }).catch(() => {});
  return { text: blocked ? null : scan.redacted, findings: scan.findings };
}

async function groupChat(db: Database, orgId: string, chatId: string) {
  const [chat] = await db.select().from(schema.whatsappChats).where(eq(schema.whatsappChats.id, chatId));
  if (!chat) throw new NotFoundError("Conversation not found");
  const [account] = await db
    .select()
    .from(schema.whatsappAccounts)
    .where(eq(schema.whatsappAccounts.id, chat.accountId));
  if (!account) throw new NotFoundError("Conversation not found");
  if (account.orgId === orgId) return { chat, account, shared: false };
  if (!chat.group || !(await isAccountAvailableToOrg(db, account, orgId))) {
    throw new NotFoundError("Conversation not found");
  }
  const boundOrgId = await resolveSharedGroupOrg(db, account, chat.id);
  if (boundOrgId !== orgId) throw new NotFoundError("Conversation not found");
  return { chat, account, shared: true };
}

/** The group, for one of its number's people or someone who manages connectors; anyone else reads "not found". */
async function requireGroupReader(db: Database, userId: string, orgId: string, chatId: string) {
  const membership = await requireActiveMembership(db, userId, orgId);
  const found = await groupChat(db, orgId, chatId);
  const manage = can(membership, "manage_connectors");
  if (!found.shared && !manage && !found.account.people.includes(userId)) {
    throw new NotFoundError("Conversation not found");
  }
  if (!found.chat.group) throw new ValidationError("Only a group has an autopilot", "whatsapp.not_group");
  return { ...found, manage };
}

/** `GET …/whatsapp/chats/{chatId}/group-config`. */
export async function getWhatsAppGroupConfig(
  deps: Pick<WhatsAppDeps, "db">,
  userId: string,
  orgId: string,
  chatId: string,
) {
  const { chat, manage } = await requireGroupReader(deps.db, userId, orgId, chatId);
  return groupConfigView(chat, await groupConfigOf(deps.db, chat.id), manage);
}

const MODES = new Set<string>(schema.WHATSAPP_GROUP_AUTOPILOT_MODES);
const TRIGGERS = new Set<string>(schema.WHATSAPP_GROUP_TRIGGER_MODES);
const POLICIES = new Set<string>(schema.WHATSAPP_GROUP_SENDER_POLICIES);

/**
 * `PUT …/whatsapp/chats/{chatId}/group-config`: only someone who manages connectors, since an autopilot acts with the
 * agent's tools for whoever the group lets in. Every field is optional; what is left out stays. `autopilot` makes the
 * group's private channel now when it has none. Audited as `whatsapp.group_config_set`.
 */
export async function setWhatsAppGroupConfig(
  deps: Pick<WhatsAppDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  chatId: string,
  input: WhatsAppGroupConfigInput,
) {
  const { chat, account, manage } = await requireGroupReader(deps.db, userId, orgId, chatId);
  if (!manage) {
    throw new ForbiddenError("Only someone who manages connectors sets a group's autopilot", "whatsapp.group_manage");
  }
  if (input.autopilotMode !== undefined && !MODES.has(input.autopilotMode)) throw new ValidationError("Unknown mode");
  if (input.triggerMode !== undefined && !TRIGGERS.has(input.triggerMode)) throw new ValidationError("Unknown trigger");
  if (input.senderPolicy !== undefined && !POLICIES.has(input.senderPolicy))
    throw new ValidationError("Unknown policy");
  let allowed: string[] | undefined;
  if (input.allowedSenderJids !== undefined) {
    allowed = [];
    for (const raw of input.allowedSenderJids) {
      const jid = normalizeGroupSenderJid(raw);
      if (!jid) throw new ValidationError(`Not a WhatsApp number: ${raw.slice(0, 40)}`, "whatsapp.group_sender");
      if (!allowed.includes(jid)) allowed.push(jid);
    }
    if (allowed.length > WHATSAPP_GROUP_ALLOWLIST_MAX) {
      throw new ValidationError(`At most ${WHATSAPP_GROUP_ALLOWLIST_MAX} addresses`);
    }
  }
  if (input.agentId) {
    const [agent] = await deps.db
      .select({ id: schema.agents.id })
      .from(schema.agents)
      .where(
        and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, input.agentId), isNull(schema.agents.archivedAt)),
      );
    if (!agent) throw new ValidationError("Choose one of this workspace's agents", "whatsapp.no_agent");
  }
  const instructions =
    input.instructions === undefined
      ? undefined
      : (input.instructions ?? "").trim().slice(0, WHATSAPP_GROUP_INSTRUCTIONS_MAX);
  if (
    input.quietMinutes !== undefined &&
    input.quietMinutes !== null &&
    (!Number.isInteger(input.quietMinutes) || input.quietMinutes < 0 || input.quietMinutes > WHATSAPP_GROUP_QUIET_MAX)
  ) {
    throw new ValidationError(`Quiet minutes go from 0 to ${WHATSAPP_GROUP_QUIET_MAX}`);
  }
  const before = await groupConfigOf(deps.db, chat.id);
  const set = {
    ...(input.autopilotMode !== undefined ? { autopilotMode: input.autopilotMode } : {}),
    ...(input.triggerMode !== undefined ? { triggerMode: input.triggerMode } : {}),
    ...(input.senderPolicy !== undefined ? { senderPolicy: input.senderPolicy } : {}),
    ...(allowed !== undefined ? { allowedSenderJids: allowed } : {}),
    ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
    ...(instructions !== undefined ? { instructions: instructions || null } : {}),
    ...(input.quietMinutes !== undefined ? { quietMinutes: input.quietMinutes } : {}),
    updatedByUserId: userId,
    updatedAt: new Date(),
  };
  const [row] = await deps.db
    .insert(schema.whatsappGroupConfigs)
    .values({ orgId, accountId: account.id, chatId: chat.id, ...set })
    .onConflictDoUpdate({ target: schema.whatsappGroupConfigs.chatId, set })
    .returning();
  if (!row) throw new Error("group config not stored");
  let config = row;
  if (config.autopilotMode === "autopilot") {
    const agentId = groupAnswerer(config, account);
    if (!agentId) throw new ValidationError("Choose who answers in this group first", "whatsapp.no_agent");
    const channelId = await ensureGroupChannel(deps, config, chat, account, agentId);
    config = { ...config, linkedChannelId: channelId };
  }
  await recordAudit(deps.db, {
    orgId,
    // Also from an agent's tool, inside automatic work (`whatsapp_group_rules`).
    ...actingFor(userId),
    action: "whatsapp.group_config_set",
    target: { type: "whatsapp_chat", id: chat.id },
    details: {
      accountId: account.id,
      from: before
        ? {
            autopilotMode: before.autopilotMode,
            triggerMode: before.triggerMode,
            senderPolicy: before.senderPolicy,
            agentId: before.agentId,
          }
        : null,
      to: {
        autopilotMode: config.autopilotMode,
        triggerMode: config.triggerMode,
        senderPolicy: config.senderPolicy,
        agentId: config.agentId,
        allowed: config.allowedSenderJids.length,
      },
    },
  });
  await publishWhatsAppChanged(deps, account, { chatId: chat.id, also: [userId] });
  return groupConfigView(chat, config, true);
}

/** A channel's name from a group's (`whatsapp-familia-silva-1a2b`): what `CHANNEL_NAME_PATTERN` takes. */
export function groupChannelName(groupName: string, id: string) {
  const slug = groupName
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return `whatsapp-${slug ? `${slug}-` : ""}${id.replace(/-/g, "").slice(-6)}`;
}

/**
 * The group's private channel of the workspace, made the first time it is needed: where the autopilot's runs answer,
 * ask their approvals and keep their trail. Its members: who set the autopilot and the number's people; its agent, by
 * mention only (the router never picks it there for anyone else's message).
 */
export async function ensureGroupChannel(
  deps: Pick<WhatsAppDeps, "db" | "pubsub">,
  config: WhatsAppGroupConfigRow,
  chat: Pick<ChatRow, "id" | "name">,
  account: Pick<WhatsAppAccountRow, "orgId" | "people" | "label">,
  agentId: string,
): Promise<string> {
  const { db } = deps;
  const orgId = config.orgId;
  if (config.linkedChannelId) {
    const [alive] = await db
      .select({ id: schema.channels.id })
      .from(schema.channels)
      .where(
        and(
          eq(schema.channels.orgId, orgId),
          eq(schema.channels.id, config.linkedChannelId),
          isNull(schema.channels.archivedAt),
        ),
      );
    if (alive) {
      await placeInGroupChannel(db, orgId, alive.id, { agentId });
      return alive.id;
    }
  }
  const people = [
    ...new Set(
      [config.updatedByUserId, ...(orgId === account.orgId ? account.people : [])].filter((u): u is string => !!u),
    ),
  ];
  let channelId: string | null = null;
  for (let attempt = 0; attempt < 3 && !channelId; attempt++) {
    const name = groupChannelName(chat.name, attempt === 0 ? config.id : Bun.randomUUIDv7());
    const [made] = await db
      .insert(schema.channels)
      .values({
        orgId,
        name,
        topic: `WhatsApp group "${chat.name.slice(0, 80)}" on "${account.label.slice(0, 40)}": the autopilot's work and approvals.`,
        visibility: "private",
        createdByUserId: config.updatedByUserId,
      })
      .onConflictDoNothing()
      .returning({ id: schema.channels.id });
    channelId = made?.id ?? null;
  }
  if (!channelId) throw new Error("group channel not made");
  for (const userId of people) {
    if (await getMembership(db, userId, orgId)) await placeInGroupChannel(db, orgId, channelId, { userId });
  }
  await placeInGroupChannel(db, orgId, channelId, { agentId });
  await db
    .update(schema.whatsappGroupConfigs)
    .set({ linkedChannelId: channelId })
    .where(eq(schema.whatsappGroupConfigs.id, config.id));
  await publishChannelsChanged(deps.pubsub, orgId);
  return channelId;
}

/** Puts a person or the group's agent (by mention only) in its channel; nothing when already there. */
export async function placeInGroupChannel(
  db: Database,
  orgId: string,
  channelId: string,
  member: { userId: string } | { agentId: string },
) {
  if ("userId" in member) {
    await db.insert(schema.channelMembers).values({ orgId, channelId, userId: member.userId }).onConflictDoNothing();
  } else {
    await db
      .insert(schema.channelMembers)
      .values({ orgId, channelId, agentId: member.agentId, autoReply: false })
      .onConflictDoNothing();
  }
  caches.channelMembers.delete(`${orgId}:${channelId}`);
}

export interface WhatsAppGroupParticipantView {
  jid: string;
  lid: string | null;
  phone: string | null;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  /** The workspace member this address is linked to (`resolveGroupSenderMember`), or null. */
  member: { userId: string; name: string } | null;
}

/**
 * `GET …/whatsapp/chats/{chatId}/group-info`: the group's subject, description and members as WhatsApp tells them now,
 * each member with the workspace person it is linked to. `supported: false`: the number's gateway has no groups
 * (Meta's Cloud API) or isn't connected.
 */
export async function whatsappGroupInfo(deps: WhatsAppDeps, userId: string, orgId: string, chatId: string) {
  const { chat, account } = await requireGroupReader(deps.db, userId, orgId, chatId);
  return {
    ...(await readGroupInfo(deps, account, chat)),
    config: groupConfigView(chat, await groupConfigOf(deps.db, chat.id), false),
  };
}

/** What `whatsappGroupInfo` reads, without the asker's check (the agents' tool checks its own). */
export async function readGroupInfo(
  deps: WhatsAppDeps,
  account: WhatsAppAccountRow,
  chat: Pick<ChatRow, "jid" | "name">,
): Promise<{ supported: boolean; subject: string; description: string; participants: WhatsAppGroupParticipantView[] }> {
  const gateway = gatewayOrNull(deps, account);
  if (!gateway?.groupInfo || account.status !== "connected") {
    return { supported: false, subject: chat.name, description: "", participants: [] };
  }
  const info: WhatsAppGroupInfo | null = await gateway.groupInfo(await accountToken(deps, account), chat.jid);
  if (!info) return { supported: true, subject: chat.name, description: "", participants: [] };
  const participants: WhatsAppGroupParticipantView[] = [];
  const memberIds = new Map<string, string | null>();
  for (const p of info.participants.slice(0, 1024)) {
    const member = await resolveGroupSenderMember(deps.db, account.orgId, { jid: p.jid, lid: p.lid });
    memberIds.set(p.jid, member);
  }
  const ids = [...new Set([...memberIds.values()].filter((u): u is string => !!u))];
  const names = ids.length
    ? new Map(
        (
          await deps.db
            .select({ id: schema.users.id, name: schema.users.name })
            .from(schema.users)
            .where(inArray(schema.users.id, ids))
        ).map((u) => [u.id, u.name]),
      )
    : new Map<string, string>();
  for (const p of info.participants.slice(0, 1024)) {
    const member = memberIds.get(p.jid) ?? null;
    participants.push({
      jid: p.jid,
      lid: p.lid,
      phone: jidPhone(p.jid),
      isAdmin: p.isAdmin,
      isSuperAdmin: p.isSuperAdmin,
      member: member ? { userId: member, name: names.get(member) ?? "" } : null,
    });
  }
  return { supported: true, subject: info.subject || chat.name, description: info.description, participants };
}

/** Keeps a poll's vote on the poll's message (`raw.pollVotes`, by voter), as a reaction is kept. */
export async function keepPollVote(
  db: Database,
  accountId: string,
  vote: { pollId: string; voter: string; selected: string[] },
) {
  const [row] = await db
    .update(schema.whatsappMessages)
    .set({
      raw: sql`jsonb_set(coalesce(${schema.whatsappMessages.raw}, '{}'::jsonb), '{pollVotes}', coalesce(${schema.whatsappMessages.raw}->'pollVotes', '{}'::jsonb) || jsonb_build_object(${vote.voter}::text, to_jsonb(${JSON.stringify(vote.selected)}::jsonb)))`,
    })
    .where(
      and(
        eq(schema.whatsappMessages.accountId, accountId),
        eq(schema.whatsappMessages.waId, vote.pollId),
        eq(schema.whatsappMessages.kind, "poll"),
      ),
    )
    .returning({ chatId: schema.whatsappMessages.chatId });
  return row?.chatId ?? null;
}
