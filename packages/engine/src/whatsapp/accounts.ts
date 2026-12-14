import { createHash, randomBytes } from "node:crypto";
import {
  bareJid,
  createFfmpegWhatsAppMedia,
  createMetaCloudGateway,
  isVoiceOutId,
  type KeyWrapper,
  type PubSub,
  serializeMetaCloudToken,
  type VoiceOut,
  type WhatsAppGateway,
  WhatsAppGatewayError,
  type WhatsAppMediaTools,
} from "@talos/adapters";
import { and, asc, type Database, eq, inArray, schema, sql } from "@talos/db";
import { openSecret, sealSecret } from "../crypto";
import { NotFoundError, ValidationError } from "../errors";
import { publishUserEvent } from "../events";
import { can, requireActiveMembership, requirePermission } from "../organizations";
import { rightHandId } from "../right-hand";
import { normalizeAutoReplyConfig } from "./auto-reply";
import { createWhatsAppFileCache, type WhatsAppFileCache } from "./file-cache";
import { buildPixPayload } from "./pix";
import { enqueueWhatsAppSend } from "./send-queue";
import { isAccountAvailableToOrg, listSharedWhatsAppAccountsForOrg, sharedOrgIdsByAccount } from "./shared";

/**
 * WhatsApp numbers of a workspace. Who may do what:
 * - connecting, renaming, removing a number and choosing its people and its agent: `manage_connectors`;
 * - reading and answering a number's conversations: only the people on its list (`people`), whoever manages
 *   connectors included only when listed. The person who connects a number starts on its list.
 * The gateway holds the sessions of the numbers connected by QR code; nothing here reaches it without `gateway` (no
 * `WHATSAPP_GATEWAY_URL`: every such call answers "off"). A number of Meta's own Cloud API needs no gateway, so
 * WhatsApp is on in every install, the ones with no Docker included (Mac, Windows, a terminal install).
 */
export interface WhatsAppDeps {
  db: Database;
  gateway: WhatsAppGateway | null;
  /** Meta's Cloud API, for numbers of `provider` `meta`. Absent: Meta's own address; tests pass a fake. */
  metaGateway?: WhatsAppGateway | null;
  /** The current wrapper first, then the ones that only unwrap. */
  keyWrappers: KeyWrapper[];
  pubsub?: PubSub;
  /** This server's address as the gateway reaches it (`WHATSAPP_HOOK_URL`), without a trailing slash. */
  hookBase: string;
  /** Text to speech, for the agent's voice notes (`whatsapp/voice-notes.ts`); absent: it writes. */
  voiceOut?: VoiceOut | null;
  /**
   * ffmpeg for files a person sends and voice messages an iPhone plays (`whatsapp/media.ts`). Absent: the one on this
   * server's path; null: none (files go as they came).
   */
  media?: WhatsAppMediaTools | null;
  /** Where fetched and sent files are kept to be played in pieces (`whatsapp/file-cache.ts`). Absent: this server's. */
  files?: WhatsAppFileCache;
}

let ownMedia: WhatsAppMediaTools | null | undefined;
let ownFiles: WhatsAppFileCache | undefined;
/** The ffmpeg tools these deps use (`media`), the server's own when absent. */
export function whatsappMedia(deps: Pick<WhatsAppDeps, "media">): WhatsAppMediaTools | null {
  if (deps.media !== undefined) return deps.media;
  if (ownMedia === undefined) ownMedia = createFfmpegWhatsAppMedia();
  return ownMedia;
}
/** The file copies these deps use (`files`), the server's own when absent. */
export function whatsappFiles(deps: Pick<WhatsAppDeps, "files">): WhatsAppFileCache {
  if (deps.files) return deps.files;
  ownFiles ??= createWhatsAppFileCache();
  return ownFiles;
}

export type WhatsAppAccountRow = typeof schema.whatsappAccounts.$inferSelect;

export const WHATSAPP_LABEL_MAX = 40;
export const WHATSAPP_AGENT_MODES = ["auto", "suggest"] as const;
export type WhatsAppAgentMode = (typeof WHATSAPP_AGENT_MODES)[number];
/**
 * How the agent may talk on a number: the wait before it reads a conversation (seconds), how fast it types, how
 * many messages an answer may be, and how long it stays quiet after a person wrote (minutes). The wait has a floor:
 * an answer that comes back at once is what a machine does.
 */
export const WHATSAPP_AGENT_STYLE_BOUNDS = {
  waitSeconds: { min: 3, max: 300 },
  paces: ["fast", "natural", "slow"] as const,
  messages: { min: 1, max: 3 },
  quietMinutes: { min: 5, max: 24 * 60 },
};
/** The most a number's instructions for its agent may hold: a few pages, read on every answer. */
export const WHATSAPP_INSTRUCTIONS_MAX = 20_000;
/** A QR code WhatsApp still accepts: it makes a new one about every 20 s, and the gateway tells each. */
export const WHATSAPP_QR_FRESH_MS = 60_000;

export interface WhatsAppAgentStyle {
  /** Seconds it waits after a message before reading the conversation. */
  waitSeconds: number;
  /** How fast it types. */
  pace: "fast" | "natural" | "slow";
  /** The most messages one answer is split in. */
  messages: number;
  /** Minutes it stays quiet in a conversation after a person wrote there. */
  quietMinutes: number;
  /** It sends voice notes: always to a voice message, now and then on its own (`whatsapp/voice-notes.ts`). */
  voiceNotes: boolean;
  /** The voice it speaks in (the provider's id); null: the default one. */
  voice: string | null;
}

export interface WhatsAppAccountView {
  id: string;
  label: string;
  status: WhatsAppAccountRow["status"];
  phone: string | null;
  /** The name the phone shows for itself (outside text). */
  pushName: string;
  /** A `data:image/png` address to show now; null when there is none or it is too old to read. */
  qr: string | null;
  people: string[];
  agentId: string | null;
  /** How the agent carries itself on this number (Markdown); null for someone who can't change the number. */
  instructions: string | null;
  /** The agent answers this number's conversations now. */
  agentOn: boolean;
  /** How the agent acts when `agentOn`: replies on its own (`auto`) or prepares suggestions for a person (`suggest`). */
  agentMode: WhatsAppAgentMode;
  /** How the agent talks here (`WHATSAPP_AGENT_STYLE`). */
  agentStyle: WhatsAppAgentStyle;
  /** The number answers with an AI of its own (`whatsapp/brain.ts`); false: with its agent's. */
  ownAi: boolean;
  /** The team talks with the Doug on this number (`teamDougHere`, docs/adr/doug-0043-doug-on-whatsapp.md). */
  teamDoug: boolean;
  /** What carries the number: the gateway, or Meta's own Cloud API. */
  provider: WhatsAppAccountRow["provider"];
  /** What the number answers by rule; null: nothing. */
  autoReply: schema.WhatsAppAutoReplyConfig | null;
  /** Where its Pix charges are paid to; null: it makes none. */
  pixConfig: schema.WhatsAppPixConfig | null;
  /** The board its conversations become cards on. */
  kanbanBoardId: string | null;
  /** Messages nobody opened, conversations waiting for a person, and chats with a pending suggestion; 0 for someone not on its list. */
  unreadCount: number;
  needsPersonCount: number;
  suggestionsCount: number;
  /** Whether the asker may read and answer its conversations. */
  mine: boolean;
  /** Whether the asker may change or remove it. */
  manage: boolean;
  /** True when this number belongs to another workspace and is shared here for the Doug (`doug-0172`). */
  shared?: boolean;
  /** Owning workspace id and name when `shared` is true. */
  sharedFromOrgId?: string | null;
  sharedFromOrgName?: string | null;
  /** Workspace ids this owned number is currently shared with (`manage` only). */
  sharedOrgIds?: string[];
  createdAt: string;
}

/**
 * The Doug answers this conversation (docs/adr/doug-0043-doug-on-whatsapp.md): the number has it on for the team and
 * the contact is a member of the workspace. Not in a group: a group is no one person. Everyone else stays with the
 * number's own rule (its agent, or only people).
 */
export const teamDougHere = (
  account: Partial<Pick<WhatsAppAccountRow, "teamDoug">>,
  chat: Pick<typeof schema.whatsappChats.$inferSelect, "group"> &
    Partial<Pick<typeof schema.whatsappChats.$inferSelect, "memberUserId">>,
) => account.teamDoug === true && !chat.group && !!chat.memberUserId;

/** The gateway, or the refusal every call makes without one. */
export function whatsappGateway(deps: Pick<WhatsAppDeps, "gateway">): WhatsAppGateway {
  if (!deps.gateway) throw new NotFoundError("WhatsApp is off on this server");
  return deps.gateway;
}

let ownMeta: WhatsAppGateway | undefined;

/** Meta's gateway: these deps' own, else this server's. */
function metaGateway(deps: Pick<WhatsAppDeps, "metaGateway">): WhatsAppGateway {
  if (deps.metaGateway) return deps.metaGateway;
  ownMeta ??= createMetaCloudGateway();
  return ownMeta;
}

type GatewayDeps = Pick<WhatsAppDeps, "gateway" | "metaGateway">;

/**
 * What carries this number, or null without one (a number of the gateway's on a server that has none). A Meta number
 * needs no gateway here. What Meta sent is kept in the shape a received file has, so it opens again the same way.
 */
export function gatewayOrNull(
  deps: Partial<GatewayDeps>,
  account: Pick<WhatsAppAccountRow, "provider">,
): WhatsAppGateway | null {
  if (account.provider !== "meta") return deps.gateway ?? null;
  const meta = metaGateway(deps);
  return {
    ...meta,
    async sendFile(token, input) {
      const sent = await meta.sendFile(token, input);
      const id = (sent.message as { metaMediaId?: unknown } | null)?.metaMediaId;
      if (typeof id !== "string") return sent;
      const bareMime = input.mimeType.split(";")[0]?.trim() || "application/octet-stream";
      const part: Record<string, unknown> = {
        id,
        mimetype: bareMime,
        fileName: input.fileName,
        ...(input.kind === "audio" && input.voice && bareMime === "audio/ogg" ? { ptt: true, PTT: true } : {}),
        ...(input.kind === "video" && input.gif ? { gifPlayback: true } : {}),
      };
      return { ...sent, message: { [`${input.kind}Message`]: part } };
    },
  };
}

/** What carries this number, or the refusal every call makes without one. */
export function gatewayForAccount(deps: GatewayDeps, account: Pick<WhatsAppAccountRow, "provider">): WhatsAppGateway {
  return gatewayOrNull(deps, account) ?? whatsappGateway(deps);
}

/** One send in its conversation's turn (`send-queue.ts`), whoever sends: a person, a rule or the agent. */
export function inSendTurn<T>(account: Pick<WhatsAppAccountRow, "id">, to: string, task: () => Promise<T>): Promise<T> {
  return enqueueWhatsAppSend(`${account.id}:${bareJid(to)}`, task);
}

const tokenAad = (orgId: string, id: string) => `whatsapp:${orgId}:${id}`;
export const hookHash = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** The number's token at the gateway, opened for one call. */
export function accountToken(deps: Pick<WhatsAppDeps, "keyWrappers">, row: WhatsAppAccountRow) {
  return openSecret(
    deps.keyWrappers,
    { ciphertext: row.tokenCiphertext, wrappedDataKey: row.wrappedDataKey, kekId: row.kekId },
    tokenAad(row.orgId, row.id),
  );
}

type Waiting = { unread: number; needsPerson: number; suggestions: number };

/** What waits in each number's conversations. */
async function waitingOf(db: Database, accountIds: string[]) {
  const chats = schema.whatsappChats;
  const rows = accountIds.length
    ? await db
        .select({
          accountId: chats.accountId,
          unread: sql<number>`coalesce(sum(${chats.unread}), 0)::int`,
          needsPerson: sql<number>`(count(*) filter (where ${chats.needsPerson}))::int`,
          suggestions: sql<number>`(count(*) filter (where ${chats.suggestion} is not null))::int`,
        })
        .from(chats)
        .where(inArray(chats.accountId, accountIds))
        .groupBy(chats.accountId)
    : [];
  return new Map(rows.map((row): [string, Waiting] => [row.accountId, row]));
}

function view(
  row: WhatsAppAccountRow,
  userId: string,
  manage: boolean,
  waiting?: Waiting,
  now = Date.now(),
  sharing?: { shared: boolean; sharedFromOrgId?: string; sharedFromOrgName?: string; sharedOrgIds?: string[] },
): WhatsAppAccountView {
  const isShared = sharing?.shared === true;
  const mine = isShared ? true : row.people.includes(userId);
  const fresh = !isShared && row.status === "qr" && row.qrAt && now - row.qrAt.getTime() < WHATSAPP_QR_FRESH_MS;
  return {
    id: row.id,
    label: row.label,
    status: row.status,
    phone: row.phone,
    pushName: row.pushName,
    // Only someone who may connect it reads its code: reading it is taking the number.
    qr: !isShared && manage && fresh ? row.qrImage : null,
    people: isShared ? [] : row.people,
    agentId: isShared ? null : row.agentId,
    instructions: !isShared && manage ? row.instructions : null,
    agentOn: !isShared && row.agentId !== null && row.agentOn,
    agentMode: row.agentMode === "suggest" ? "suggest" : "auto",
    agentStyle: {
      waitSeconds: row.agentWaitSeconds,
      pace: row.agentPace,
      messages: row.agentMessages,
      quietMinutes: row.agentQuietMinutes,
      voiceNotes: row.agentVoiceNotes,
      voice: row.agentVoice,
    },
    ownAi: !isShared && row.agentId !== null && row.brain !== null,
    teamDoug: isShared ? true : row.teamDoug,
    provider: row.provider,
    autoReply: isShared ? null : (row.autoReply ?? null),
    pixConfig: isShared ? null : (row.pixConfig ?? null),
    kanbanBoardId: isShared ? null : (row.kanbanBoardId ?? null),
    unreadCount: !isShared && mine ? (waiting?.unread ?? 0) : 0,
    needsPersonCount: !isShared && mine ? (waiting?.needsPerson ?? 0) : 0,
    suggestionsCount: !isShared && mine ? (waiting?.suggestions ?? 0) : 0,
    mine,
    manage: isShared ? false : manage,
    ...(isShared
      ? {
          shared: true,
          sharedFromOrgId: sharing?.sharedFromOrgId ?? row.orgId,
          sharedFromOrgName: sharing?.sharedFromOrgName ?? null,
        }
      : {
          shared: false,
          ...(manage && sharing?.sharedOrgIds ? { sharedOrgIds: sharing.sharedOrgIds } : {}),
        }),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Tells the number's people, and whoever asked, that something of it changed: their apps read again. */
export async function publishWhatsAppChanged(
  deps: Pick<WhatsAppDeps, "pubsub">,
  row: Pick<WhatsAppAccountRow, "id" | "orgId" | "people">,
  extra: { chatId?: string; also?: string[] } = {},
) {
  const event = { type: "whatsapp.changed", accountId: row.id, ...(extra.chatId ? { chatId: extra.chatId } : {}) };
  for (const userId of new Set([...row.people, ...(extra.also ?? [])])) {
    await publishUserEvent(deps.pubsub, row.orgId, userId, event);
  }
}

/** The numbers the asker may use, and every number for someone who manages connectors, plus shared Doug numbers. */
export async function listWhatsAppAccounts(deps: WhatsAppDeps, userId: string, orgId: string) {
  const membership = await requireActiveMembership(deps.db, userId, orgId);
  const manage = can(membership, "manage_connectors");
  const rows = await deps.db
    .select()
    .from(schema.whatsappAccounts)
    .where(eq(schema.whatsappAccounts.orgId, orgId))
    .orderBy(asc(schema.whatsappAccounts.createdAt));
  const shown = rows.filter((row) => manage || row.people.includes(userId));
  const [waiting, shareMap, sharedRows] = await Promise.all([
    waitingOf(
      deps.db,
      shown.map((row) => row.id),
    ),
    manage
      ? sharedOrgIdsByAccount(
          deps.db,
          shown.map((row) => row.id),
        )
      : Promise.resolve(new Map<string, string[]>()),
    listSharedWhatsAppAccountsForOrg(deps.db, orgId),
  ]);
  const ownedViews = shown.map((row) =>
    view(row, userId, manage, waiting.get(row.id), Date.now(), {
      shared: false,
      sharedOrgIds: shareMap.get(row.id) ?? [],
    }),
  );
  const sharedViews = sharedRows.map(({ account, homeOrgName }) =>
    view(account, userId, false, undefined, Date.now(), {
      shared: true,
      sharedFromOrgId: account.orgId,
      sharedFromOrgName: homeOrgName,
    }),
  );
  return {
    // Always: a number of Meta's Cloud API needs no gateway, so a manager may connect the first one on any server.
    on: true,
    // Numbers by QR code (WhatsApp Web) need the gateway; without one, Meta's Cloud API is the only way in.
    qr: deps.gateway !== null,
    manage,
    accounts: [...ownedViews, ...sharedViews],
  };
}

/** Resolve an owned or shared WhatsApp account for `orgId` (`doug-0172`). */
export async function requireWhatsAppAccountForOrg(db: Database, userId: string, orgId: string, accountId: string) {
  await requireActiveMembership(db, userId, orgId);
  const [row] = await db.select().from(schema.whatsappAccounts).where(eq(schema.whatsappAccounts.id, accountId));
  if (!row) throw new NotFoundError("WhatsApp number not found");
  if (row.orgId === orgId) {
    if (!row.people.includes(userId)) throw new NotFoundError("WhatsApp number not found");
    return { account: row, shared: false as const };
  }
  if (!(await isAccountAvailableToOrg(db, row, orgId))) throw new NotFoundError("WhatsApp number not found");
  return { account: row, shared: true as const };
}

async function accountRow(db: Database, orgId: string, accountId: string) {
  const [row] = await db
    .select()
    .from(schema.whatsappAccounts)
    .where(and(eq(schema.whatsappAccounts.orgId, orgId), eq(schema.whatsappAccounts.id, accountId)));
  if (!row) throw new NotFoundError("WhatsApp number not found");
  return row;
}

/** The number, for someone on its list. Anyone else gets "not found": a number's existence is its people's. */
export async function requireWhatsAppUse(db: Database, userId: string, orgId: string, accountId: string) {
  await requireActiveMembership(db, userId, orgId);
  const row = await accountRow(db, orgId, accountId);
  if (!row.people.includes(userId)) throw new NotFoundError("WhatsApp number not found");
  return row;
}

function cleanLabel(label: string) {
  const clean = label.trim().replace(/\s+/g, " ");
  if (!clean) throw new ValidationError("Give the number a name");
  if (clean.length > WHATSAPP_LABEL_MAX)
    throw new ValidationError(`A name has at most ${WHATSAPP_LABEL_MAX} characters`);
  return clean;
}

/** Asks the gateway to start (or restart) the number's session; its QR code arrives as an event. */
async function startSession(deps: WhatsAppDeps, row: WhatsAppAccountRow) {
  // Meta's numbers have no session to start: they answer to their token alone.
  if (row.provider === "meta") return;
  const gateway = whatsappGateway(deps);
  await gateway.connect(await accountToken(deps, row), {
    webhookUrl: `${deps.hookBase}/api/webhooks/whatsapp`,
  });
}

/** A new number: its place at the gateway, then its session. The QR code follows (`whatsapp.changed`). */
export async function createWhatsAppAccount(
  deps: WhatsAppDeps,
  userId: string,
  orgId: string,
  input: { label: string },
) {
  await requirePermission(deps.db, userId, orgId, "manage_connectors");
  const gateway = whatsappGateway(deps);
  const label = cleanLabel(input.label);
  const id = Bun.randomUUIDv7();
  const token = randomBytes(24).toString("hex");
  const hookSecret = randomBytes(32).toString("hex");
  // The gateway shows this name in its own logs: the row's id says which number without saying whose.
  const { instanceId } = await gateway.createInstance({ name: `agentes-${id}`, token });
  const sealed = await sealSecret(deps.keyWrappers[0] as KeyWrapper, token, tokenAad(orgId, id));
  const [row] = await deps.db
    .insert(schema.whatsappAccounts)
    .values({
      id,
      orgId,
      label,
      instanceId,
      tokenCiphertext: sealed.ciphertext,
      wrappedDataKey: sealed.wrappedDataKey,
      kekId: sealed.kekId,
      hookHash: hookHash(hookSecret),
      people: [userId],
      createdBy: userId,
    })
    .returning();
  if (!row) throw new Error("whatsapp account not inserted");
  try {
    await startSession(deps, row);
  } catch (error) {
    // Nothing to keep of a number that never started: the gateway's side goes too, as far as it answers.
    await deps.db.delete(schema.whatsappAccounts).where(eq(schema.whatsappAccounts.id, id));
    await gateway.deleteInstance(instanceId).catch(() => {});
    throw error;
  }
  await publishWhatsAppChanged(deps, row);
  return view(row, userId, true);
}

const META_FIELD_MAX = 2000;

/**
 * A number of Meta's own Cloud API: no QR code, only what Meta's console gives. `webhookPath` and `verifyToken` are
 * what to paste there, and are told only here: the secret in the path is kept as its hash, the token sealed.
 */
export async function createMetaWhatsAppAccount(
  deps: Pick<WhatsAppDeps, "db" | "keyWrappers" | "pubsub">,
  userId: string,
  orgId: string,
  input: { label: string; phoneNumberId: string; accessToken: string; verifyToken?: string; appSecret?: string },
) {
  await requirePermission(deps.db, userId, orgId, "manage_connectors");
  const label = cleanLabel(input.label);
  const phoneNumberId = input.phoneNumberId.trim();
  const accessToken = input.accessToken.trim();
  const appSecret = input.appSecret?.trim() || undefined;
  const verifyToken = input.verifyToken?.trim() || randomBytes(24).toString("hex");
  if (!/^\d{5,32}$/.test(phoneNumberId)) throw new ValidationError("Type the Phone Number ID from Meta's console");
  if (!accessToken) throw new ValidationError("Paste the access token from Meta's console");
  if ([accessToken, appSecret ?? "", verifyToken].some((value) => value.length > META_FIELD_MAX)) {
    throw new ValidationError("That is too long");
  }
  const id = Bun.randomUUIDv7();
  const hookSecret = randomBytes(32).toString("hex");
  const token = serializeMetaCloudToken({ phoneNumberId, accessToken, appSecret, verifyToken });
  const sealed = await sealSecret(deps.keyWrappers[0] as KeyWrapper, token, tokenAad(orgId, id));
  const [row] = await deps.db
    .insert(schema.whatsappAccounts)
    .values({
      id,
      orgId,
      label,
      provider: "meta",
      status: "connected",
      instanceId: phoneNumberId,
      tokenCiphertext: sealed.ciphertext,
      wrappedDataKey: sealed.wrappedDataKey,
      kekId: sealed.kekId,
      hookHash: hookHash(hookSecret),
      people: [userId],
      createdBy: userId,
    })
    .returning();
  if (!row) throw new Error("whatsapp account not inserted");
  await publishWhatsAppChanged(deps, row);
  return { account: view(row, userId, true), webhookPath: `/api/webhooks/whatsapp-meta/${hookSecret}`, verifyToken };
}

/**
 * Marks connected numbers whose instance the gateway no longer knows as disconnected (an upgrade to a new gateway,
 * or a gateway database reset). A network or configuration failure changes nothing: the phone may still hold the
 * session. Answers how many rows were put right.
 */
export async function reconcileWhatsAppGatewaySessions(deps: WhatsAppDeps) {
  if (!deps.gateway) return 0;
  const rows = await deps.db
    .select()
    .from(schema.whatsappAccounts)
    .where(eq(schema.whatsappAccounts.status, "connected"));
  let missing = 0;
  for (const row of rows) {
    if (row.provider === "meta") continue;
    try {
      await deps.gateway.status(await accountToken(deps, row));
    } catch (error) {
      if (!(error instanceof WhatsAppGatewayError) || error.status !== 404 || error.message !== "instance not found")
        continue;
      const [updated] = await deps.db
        .update(schema.whatsappAccounts)
        .set({ status: "disconnected", lastError: "The WhatsApp gateway has no session for this number" })
        .where(eq(schema.whatsappAccounts.id, row.id))
        .returning();
      if (!updated) continue;
      missing++;
      await publishWhatsAppChanged(deps, updated);
    }
  }
  return missing;
}

/**
 * A number the phone no longer holds gets a new place at the gateway. The whatsmeow gateway drops a logged-out
 * device's keys, and reconnecting that device then only updates settings and never makes a new QR code; a new instance
 * always does. A session the phone still holds (a drop that comes back by itself) keeps its instance. The old
 * one goes as far as the gateway answers: its device left WhatsApp already.
 */
async function freshInstanceIfOut(deps: WhatsAppDeps, row: WhatsAppAccountRow) {
  const gateway = whatsappGateway(deps);
  const held = await gateway
    .status(await accountToken(deps, row))
    .then((status) => status.loggedIn)
    .catch(() => false);
  if (held) return {};
  const token = randomBytes(24).toString("hex");
  const { instanceId } = await gateway.createInstance({ name: `agentes-${row.id}`, token });
  const sealed = await sealSecret(deps.keyWrappers[0] as KeyWrapper, token, tokenAad(row.orgId, row.id));
  await gateway.deleteInstance(row.instanceId).catch(() => {});
  return {
    instanceId,
    tokenCiphertext: sealed.ciphertext,
    wrappedDataKey: sealed.wrappedDataKey,
    kekId: sealed.kekId,
  };
}

/**
 * A new QR code for a number that is out (`logged_out`, `disconnected`, or one whose code was never read). Its
 * events' address changes with it: the old secret stops being one.
 */
export async function reconnectWhatsAppAccount(deps: WhatsAppDeps, userId: string, orgId: string, accountId: string) {
  await requirePermission(deps.db, userId, orgId, "manage_connectors");
  const current = await accountRow(deps.db, orgId, accountId);
  if (current.provider === "meta") {
    // Nothing to read again, and its webhook's address stays the one pasted at Meta: only whether its token still works.
    const live = await gatewayForAccount(deps, current).status(await accountToken(deps, current));
    if (!live.loggedIn) throw new ValidationError("Meta doesn't accept this number's access token any more");
    const [row] = await deps.db
      .update(schema.whatsappAccounts)
      .set({ status: "connected", lastError: null })
      .where(and(eq(schema.whatsappAccounts.id, accountId), eq(schema.whatsappAccounts.orgId, orgId)))
      .returning();
    if (!row) throw new NotFoundError("WhatsApp number not found");
    await publishWhatsAppChanged(deps, row, { also: [userId] });
    return view(row, userId, true, (await waitingOf(deps.db, [row.id])).get(row.id));
  }
  if (current.status === "connected") {
    // An upgrade can leave the app's row connected while the new gateway has never heard of its instance. That
    // number must be paired again; one the gateway really still holds keeps the refusal.
    const held = await whatsappGateway(deps)
      .status(await accountToken(deps, current))
      .then((status) => status.loggedIn)
      .catch(() => false);
    if (held) throw new ValidationError("This number is connected");
  }
  const fresh = await freshInstanceIfOut(deps, current);
  const [row] = await deps.db
    .update(schema.whatsappAccounts)
    .set({
      ...fresh,
      status: "pending",
      qrImage: null,
      qrAt: null,
      lastError: null,
    })
    .where(and(eq(schema.whatsappAccounts.id, accountId), eq(schema.whatsappAccounts.orgId, orgId)))
    .returning();
  if (!row) throw new NotFoundError("WhatsApp number not found");
  await startSession(deps, row);
  await publishWhatsAppChanged(deps, row, { also: [userId] });
  return view(row, userId, true);
}

/**
 * Ends the number's WhatsApp Web session and clears its keys at the gateway. The row and conversations stay here;
 * reconnecting starts a new instance and shows a new QR code.
 */
export async function logoutWhatsAppAccount(deps: WhatsAppDeps, userId: string, orgId: string, accountId: string) {
  await requirePermission(deps.db, userId, orgId, "manage_connectors");
  const current = await accountRow(deps.db, orgId, accountId);
  if (current.provider === "meta") throw new ValidationError("A Meta number has no WhatsApp Web session to disconnect");
  await whatsappGateway(deps).logout(await accountToken(deps, current));
  const [row] = await deps.db
    .update(schema.whatsappAccounts)
    .set({ status: "logged_out", qrImage: null, qrAt: null, lastError: null })
    .where(and(eq(schema.whatsappAccounts.id, accountId), eq(schema.whatsappAccounts.orgId, orgId)))
    .returning();
  if (!row) throw new NotFoundError("WhatsApp number not found");
  await publishWhatsAppChanged(deps, row, { also: [userId] });
  return view(row, userId, true);
}

/** Its name, its people (members of the workspace) and the agent that answers it (null: nobody but people). */
export async function updateWhatsAppAccount(
  deps: Pick<WhatsAppDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  accountId: string,
  input: {
    label?: string;
    people?: string[];
    agentId?: string | null;
    instructions?: string;
    agentOn?: boolean;
    agentMode?: WhatsAppAgentMode;
    agentStyle?: Partial<WhatsAppAgentStyle>;
    teamDoug?: boolean;
    autoReply?: Partial<schema.WhatsAppAutoReplyConfig> | null;
    pixConfig?: schema.WhatsAppPixConfig | null;
    kanbanBoardId?: string | null;
  },
) {
  await requirePermission(deps.db, userId, orgId, "manage_connectors");
  const current = await accountRow(deps.db, orgId, accountId);
  const set: Partial<WhatsAppAccountRow> = {};
  if (input.label !== undefined) set.label = cleanLabel(input.label);
  if (input.people !== undefined) {
    const people = [...new Set(input.people)];
    const members = people.length
      ? await deps.db
          .select({ userId: schema.organizationMembers.userId })
          .from(schema.organizationMembers)
          .where(and(eq(schema.organizationMembers.orgId, orgId), inArray(schema.organizationMembers.userId, people)))
      : [];
    if (members.length !== people.length) throw new ValidationError("Everyone on the list must be a member");
    set.people = people;
  }
  if (input.agentId !== undefined) {
    if (input.agentId !== null) {
      const [agent] = await deps.db
        .select({ id: schema.agents.id })
        .from(schema.agents)
        .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, input.agentId)));
      if (!agent) throw new ValidationError("That agent isn't in this workspace");
    }
    set.agentId = input.agentId;
    // The number's own AI was chosen among that agent's accounts and computer: another agent starts on its own.
    if (input.agentId !== current.agentId) set.brain = null;
    // A number with no agent has nothing to turn on.
    if (input.agentId === null) set.agentOn = false;
  }
  if (input.agentOn !== undefined) {
    const agentId = input.agentId !== undefined ? input.agentId : current.agentId;
    if (input.agentOn && !agentId) throw new ValidationError("Choose the agent that answers first");
    set.agentOn = input.agentOn && agentId !== null;
  }
  if (input.agentMode !== undefined) {
    if (!WHATSAPP_AGENT_MODES.includes(input.agentMode)) throw new ValidationError("Unknown agent mode");
    set.agentMode = input.agentMode;
  }
  if (input.teamDoug !== undefined) {
    if (typeof input.teamDoug !== "boolean") throw new ValidationError("The Doug is on or off");
    // Only a workspace that has its Doug (an archived one answers nobody).
    if (input.teamDoug && !(await rightHandId(deps.db, orgId))) {
      throw new ValidationError("This workspace has no Doug", "whatsapp.no_doug");
    }
    set.teamDoug = input.teamDoug;
  }
  if (input.autoReply !== undefined) {
    set.autoReply = input.autoReply === null ? null : normalizeAutoReplyConfig(input.autoReply);
  }
  if (input.pixConfig !== undefined) {
    if (input.pixConfig === null) set.pixConfig = null;
    else {
      // Kept as a charge writes it, and refused now rather than on the first charge.
      const { key, merchantName, city } = buildPixPayload(input.pixConfig);
      set.pixConfig = { key, merchantName, city };
    }
  }
  if (input.kanbanBoardId !== undefined) {
    if (input.kanbanBoardId !== null) {
      const [board] = await deps.db
        .select({ id: schema.kanbanBoards.id })
        .from(schema.kanbanBoards)
        .where(and(eq(schema.kanbanBoards.orgId, orgId), eq(schema.kanbanBoards.id, input.kanbanBoardId)));
      if (!board) throw new ValidationError("That board isn't in this workspace");
    }
    set.kanbanBoardId = input.kanbanBoardId;
  }
  if (input.instructions !== undefined) {
    const instructions = input.instructions.replace(/\r\n?/g, "\n").trim();
    if (instructions.length > WHATSAPP_INSTRUCTIONS_MAX) {
      throw new ValidationError(`Instructions have at most ${WHATSAPP_INSTRUCTIONS_MAX} characters`);
    }
    set.instructions = instructions;
  }
  if (input.agentStyle) {
    const style = input.agentStyle;
    const within = (value: number, range: { min: number; max: number }, what: string) => {
      if (!Number.isInteger(value) || value < range.min || value > range.max) {
        throw new ValidationError(`${what} goes from ${range.min} to ${range.max}`);
      }
      return value;
    };
    const bounds = WHATSAPP_AGENT_STYLE_BOUNDS;
    if (style.waitSeconds !== undefined)
      set.agentWaitSeconds = within(style.waitSeconds, bounds.waitSeconds, "The wait");
    if (style.messages !== undefined) set.agentMessages = within(style.messages, bounds.messages, "Messages");
    if (style.quietMinutes !== undefined) {
      set.agentQuietMinutes = within(style.quietMinutes, bounds.quietMinutes, "The quiet time");
    }
    if (style.voiceNotes !== undefined) {
      if (typeof style.voiceNotes !== "boolean") throw new ValidationError("Voice notes are on or off");
      set.agentVoiceNotes = style.voiceNotes;
    }
    if (style.voice !== undefined) {
      if (style.voice !== null && !isVoiceOutId(style.voice)) throw new ValidationError("Not a voice");
      set.agentVoice = style.voice;
    }
    if (style.pace !== undefined) {
      if (!bounds.paces.includes(style.pace)) throw new ValidationError("Unknown pace");
      set.agentPace = style.pace;
    }
  }
  const waiting = (await waitingOf(deps.db, [accountId])).get(accountId);
  if (Object.keys(set).length === 0) return view(current, userId, true, waiting);
  const [row] = await deps.db
    .update(schema.whatsappAccounts)
    .set(set)
    .where(and(eq(schema.whatsappAccounts.id, accountId), eq(schema.whatsappAccounts.orgId, orgId)))
    .returning();
  if (!row) throw new NotFoundError("WhatsApp number not found");
  // Whoever left the list hears it too: their app drops the number.
  await publishWhatsAppChanged(deps, row, { also: [...current.people, userId] });
  return view(row, userId, true, waiting);
}

/**
 * Removes the number: its session ends on the phone too, and its conversations here go with it. A gateway that
 * doesn't answer doesn't keep the number here: its side is cleaned by hand then, and the error says so.
 */
export async function removeWhatsAppAccount(deps: WhatsAppDeps, userId: string, orgId: string, accountId: string) {
  await requirePermission(deps.db, userId, orgId, "manage_connectors");
  const row = await accountRow(deps.db, orgId, accountId);
  let leftover: string | null = null;
  if (row.provider === "meta") {
    // Meta keeps no session for it: what it has there is changed in Meta's own console.
  } else if (deps.gateway) {
    const gateway = deps.gateway;
    try {
      if (row.status === "connected") await gateway.logout(await accountToken(deps, row)).catch(() => {});
      await gateway.deleteInstance(row.instanceId);
    } catch (error) {
      leftover = String(error);
    }
  } else {
    leftover = "the gateway is off";
  }
  await deps.db
    .delete(schema.whatsappAccounts)
    .where(and(eq(schema.whatsappAccounts.id, accountId), eq(schema.whatsappAccounts.orgId, orgId)));
  await publishWhatsAppChanged(deps, row, { also: [userId] });
  return { removed: true, leftover };
}
