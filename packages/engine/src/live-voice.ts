import { type KeyWrapper, MAX_NOTIFY_BYTES, type PubSub, type ZimMedia } from "@talos/adapters";
import { and, asc, type Database, desc, eq, inArray, isNull, lt, or, schema, sql } from "@talos/db";
import {
  CREDIT_NANO_USD,
  DEFAULT_GEMINI_VOICE,
  DEFAULT_HOUSE_VOICE,
  DEFAULT_LIVE_VOICE,
  GEMINI_LIVE_MODEL,
  GEMINI_LIVE_URL,
  GEMINI_VOICE_INPUT_SAMPLE_RATE,
  GEMINI_VOICE_OUTPUT_SAMPLE_RATE,
  geminiVoiceCostForSeconds,
  geminiVoiceFor,
  HOUSE_VOICE_ENGINE,
  HOUSE_VOICE_MODEL,
  HOUSE_VOICE_SAMPLE_RATE,
  HOUSE_VOICE_URL,
  houseVoiceFor,
  isGeminiVoice,
  isHouseVoice,
  isLiveVoice,
  LIVE_VOICE_API,
  LIVE_VOICE_MIN_SECONDS,
  LIVE_VOICE_MODEL,
  LIVE_VOICE_NANO_USD_PER_SECOND,
  type LiveVoiceEngine,
  liveVoiceChoices,
  liveVoiceCost,
  liveVoiceFor,
} from "@talos/providers/live-voice";
import { type Agent, getAgent } from "./agents";
import type { ArtifactDeps } from "./artifacts";
import { audienceSql } from "./audience";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { addChannelMember, channelHasAgent, channelIncludesAgent, requireChannelAccess } from "./channels";
import { commonInstructionsForOrg, groupInstructionsForAgent } from "./common-instructions";
import { zoneOf } from "./context";
import { teamMemoryForPrompt } from "./context/tools";
import { decryptCredential, defaultCredentials, providerKeyOf } from "./credentials";
import { openSecret, sealSecret } from "./crypto";
import { agentInstructions, houseAwayText, houseInstructions } from "./doug-team/protected";
import { ConflictError, ForbiddenError, NotFoundError, TooManyError, ValidationError } from "./errors";
import { publishUserEvent } from "./events";
import { assertLiveVoiceAllowed, recordLiveVoiceUsage } from "./gateway";
import { geminiSession } from "./live-voice-gemini";
import { type HouseSessionSetup, houseOpening, houseSession, type LiveDialectEvent } from "./live-voice-house";
import {
  agentCallInstructions,
  type ChatLine,
  callInstructions,
  clockText,
  listenInstructions,
  sampleInstructions,
  type VoiceAgent,
} from "./live-voice-prompt";
import { type AgentReplyMessage, isAnswerMessage, spokenDelegationReply } from "./live-voice-reply";
import { askThatFits, splitSaid, transcriptMessage } from "./live-voice-transcript";
import { RELAY_MUTE, RELAY_UNMUTE, type RelayVoiceClient } from "./live-voice-wallet";
import { readableBody, readableWords } from "./message-preview";
import { MAX_MESSAGE_LENGTH } from "./messages";
import { can, getMembership, requirePermission } from "./organizations";
import { rightHandId } from "./right-hand";
import { isTerminal } from "./runs";
import { monthStartUtc } from "./usage";
import type { WalletCharges } from "./wallet/charges";
import type { DougWallet } from "./wallet/doug-wallet";

type LiveRoomLine = schema.LiveRoomLine;
type LiveRoomPerson = schema.LiveRoomPerson;

/**
 * Live voice with GPT-Live (ADR doug-0006): a workspace's OpenAI key, sessions opened from the server (the key never
 * leaves it) whose audio goes between the person's browser and OpenAI over WebRTC, and voice rooms where people and
 * agents talk. Each session is billed when it ends, through the gateway's `recordLiveVoiceUsage`.
 */

const {
  liveVoiceKeys,
  liveVoiceSessions,
  liveVoiceRooms,
  organizations,
  agents,
  users,
  messages,
  channelMembers,
  messageReactions,
  agentRuns,
} = schema;

/** A socket to OpenAI beside the browser's own connection, for the session's usage and its time limit. */
export interface SidebandSocket {
  send(data: string): void;
  close(): void;
}
export type OpenSideband = (
  url: string,
  apiKey: string,
  /** `open`, when the socket says so: the wallet relay tells a session it reached from one OpenAI no longer has. */
  on: { open?(): void; message(data: string): void; close(): void },
) => SidebandSocket;
/** The session a house voice socket is for: through TALOS's wallet relay it names the workspace and its limit. */
export interface HouseSocketSession {
  orgId: string;
  sessionId: string;
  maxSeconds: number;
}
/** A socket to the house voice's model: like the sideband, and it says when it opened. */
export type OpenHouseSocket = (
  url: string,
  apiKey: string,
  on: { open(): void; message(data: string): void; close(): void },
  session?: HouseSocketSession,
) => SidebandSocket;

/** The house voice here (docs/adr/doug-0036-house-voice.md, docs/adr/doug-0135-doug-wallet.md §8.2). */
export interface HouseVoiceDeps {
  /** The house key; empty through the wallet relay, which holds it. */
  apiKey: string;
  /** The wallet as this server reaches it: its price and balance. */
  media: ZimMedia;
  open: OpenHouseSocket;
  /**
   * What an ended session was charged, once, by its id. Absent: the wallet's `chargeCall` (a server that reaches the
   * wallet itself). Through the relay: what the relay charged. Throws when it can't say yet (tried again).
   */
  charge?: (session: { orgId: string; id: string }, seconds: number) => Promise<{ credits: number }>;
  /** Whether it is served now (a relay server: the relay lists it). Absent: always. */
  served?: () => Promise<boolean>;
  /**
   * On a server that reaches the wallet itself: what each session reserves against the wallet while it runs, so
   * sessions at once never spend the same credits (docs/adr/doug-0135-doug-wallet.md §6, §8.2). Absent: through the
   * relay, which reserves them itself.
   */
  charges?: WalletCharges | null;
}

/**
 * Gemini Live here (docs/adr/doug-0157-gemini-live-voice.md): a workspace's own Gemini key first, else the server's.
 * Its socket is opened by this server, like the house voice's, so no key reaches an app.
 */
export interface GeminiVoiceDeps {
  /** The server's key (`LIVE_VOICE_GEMINI_KEY`); null: only workspaces' own Gemini keys. */
  apiKey: string | null;
  /** The model (`GEMINI_LIVE_MODEL`); absent: `GEMINI_LIVE_MODEL`'s default. */
  model?: string | null;
  /** A socket to the Live API, with the key in its headers. */
  open: OpenHouseSocket;
  /**
   * With no key of the workspace's or the server's, on a server on DougBot's wallet relay: the relay's Gemini Live,
   * paid by the workspace's Doug Wallet (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-11). Absent: none.
   */
  relay?: {
    /** Whether the relay serves it now (`DougWallet.served("gemini-live")`). */
    served(): Promise<boolean>;
    /** Whether the workspace's wallet pays it now (`DougWallet.ready(orgId, "gemini-live")`). */
    ready(orgId: string): Promise<"ready" | "off" | "empty" | "unserved" | "unavailable">;
    /** The relay's socket for a session (`RelayVoiceClient.openGemini`). */
    open: OpenHouseSocket;
  } | null;
}

/**
 * GPT-Live on the house's OpenAI key, paid by the workspace's Doug Wallet (docs/adr/doug-0135-doug-wallet.md §8.3):
 * on a server that reaches the wallet itself, `apiKey` and the wallet's charges; on a relay server, `relay`.
 */
export interface GptLiveWalletDeps {
  wallet: Pick<DougWallet, "ready" | "balance" | "creditsFor" | "charges">;
  apiKey: string | null;
  relay: RelayVoiceClient | null;
}

export interface LiveVoiceDeps {
  db: Database;
  pubsub?: PubSub;
  keyWrapper: KeyWrapper;
  keyWrappers: KeyWrapper[];
  fetch?: typeof fetch;
  /** Null: no sideband (tests); the clock settles each session. */
  openSideband?: OpenSideband | null;
  /**
   * The house voice (docs/adr/doug-0036-house-voice.md): the server's Empirio key, the wallet that pays it and how a
   * socket to the model opens. Absent: calls use the workspace's GPT-Live key only.
   */
  house?: HouseVoiceDeps | null;
  /** Gemini Live (docs/adr/doug-0157-gemini-live-voice.md); absent: no Gemini Live on this server. */
  gemini?: GeminiVoiceDeps | null;
  /** GPT-Live paid by the wallet (docs/adr/doug-0135-doug-wallet.md §8.3); absent: only keys of the workspace's own. */
  gptLiveWallet?: GptLiveWalletDeps | null;
  /**
   * The OpenAI key the server's owner saved for voice messages (`SpeechSettings.openaiKey`): a workspace without its
   * own GPT-Live key calls on it, so one key does both. Absent or null: only the workspace's key.
   */
  sharedOpenAiKey?: () => Promise<{ key: string; hint: string } | null>;
  /** One structured call to the workspace's small model, through the Model Gateway (`kind: router`); absent: names alone decide turns. */
  pickWithSmallModel?: (orgId: string, system: string, prompt: string) => Promise<string | null>;
  /** Posts the room's notes as a person's message (`postPersonMessage`), with the files attached to it. */
  postMessage?: (
    userId: string,
    orgId: string,
    channelId: string,
    body: string,
    meta: Record<string, unknown>,
    attachments?: string[],
  ) => Promise<{ id: string }>;
  /** Where a long call's whole transcript is saved as a file. Absent: the message holds all it can. */
  artifacts?: ArtifactDeps;
  /** The server's log. */
  log?: {
    info(message: string, data?: Record<string, unknown>): void;
    warn(message: string, data?: Record<string, unknown>): void;
  };
  now?: () => Date;
}

const now = (deps: LiveVoiceDeps) => deps.now?.() ?? new Date();
const AAD = (orgId: string) => `live-voice-key|${orgId}`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How long each kind of session may run before the server closes it. */
export const LIVE_VOICE_MAX_SECONDS = { call: 60 * 60, agent: 60 * 60, listen: 6 * 60, sample: 30 } as const;
/** A call with one agent hangs up by itself after this long without anyone speaking. */
export const AGENT_CALL_IDLE_MS = 5 * 60_000;
/** How long the voice waits for the agent's answer before it says it will be in the chat. */
const AGENT_ANSWER_WAIT_MS = 4 * 60_000;
/** Sessions one person may have open at once: a room's agents. */
const MAX_OPEN_SESSIONS = 8;
/** Agents on one call. */
export const LIVE_ROOM_MAX_AGENTS = 5;
/** Without a ping for this long, a person left the room. */
const PERSON_GONE_MS = 60_000;
/**
 * The most lines a room keeps, hours past any real call. Beyond it the beginning (`ROOM_HEAD_LINES`) and the latest
 * lines stay, and the middle goes.
 */
export const LIVE_ROOM_MAX_LINES = 20_000;
const ROOM_HEAD_LINES = 5_000;
/** The longest line kept as one: longer speech is kept as several, whole. */
export const LIVE_LINE_CHARS = 2000;
/** Room in a realtime event for what goes around the lines it carries: the pub/sub refuses past `MAX_NOTIFY_BYTES`. */
const EVENT_AROUND_BYTES = 600;

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Lines in groups, in order, each small enough for one realtime event. */
function eventGroups(lines: LiveRoomLine[], max: number) {
  const groups: LiveRoomLine[][] = [];
  let size = 0;
  for (const line of lines) {
    const bytes = jsonBytes(line) + 1;
    if (!groups.length || size + bytes > max) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1)?.push(line);
    size += bytes;
  }
  return groups;
}

// ─── The key ─────────────────────────────────────────────────────────────────

export interface LiveVoiceView {
  /** `ok`: calls and "Ouvir" work. `off`: no voice (GPT-Live chosen, or no house voice here, and no key). */
  state: "off" | "ok";
  /** The voice calls use here now (docs/adr/doug-0036-house-voice.md). */
  engine: LiveVoiceEngine;
  /** What the workspace picked; null: the default (the house voice where this server has it). */
  chosenEngine: LiveVoiceEngine | null;
  /** GPT-Live has a key here: the workspace's own, or the voice messages' OpenAI key (`sharedKey`). */
  gptLiveKey: boolean;
  /** The key GPT-Live uses is the voice messages' OpenAI key, set in Settings › Voice messages, not one of its own. */
  sharedKey: boolean;
  /** The house voice, where this server has it: its price, the wallet, and the month against its limit. */
  house: HouseVoiceView | null;
  /** Who pays GPT-Live here (docs/adr/doug-0135-doug-wallet.md §8.3). */
  gptLive: GptLiveView;
  /** Gemini Live, where this server offers it (docs/adr/doug-0157-gemini-live-voice.md): whose key it calls on. */
  gemini: GeminiView | null;
  /** Its last 4 characters, for who configures the workspace. */
  hint: string | null;
  editable: boolean;
  /** How the agents behave on calls here, on top of the base rules (`CALL_STYLE`). */
  callNotes: string;
}

export async function liveVoiceView(deps: LiveVoiceDeps, userId: string, orgId: string): Promise<LiveVoiceView> {
  const membership = await getMembership(deps.db, userId, orgId);
  if (!membership) throw new ForbiddenError();
  const editable = can(membership, "configure");
  const [row] = await deps.db
    .select({ hint: liveVoiceKeys.keyHint })
    .from(liveVoiceKeys)
    .where(eq(liveVoiceKeys.orgId, orgId));
  const [settings] = await deps.db
    .select({ notes: schema.organizationSettings.liveCallNotes })
    .from(schema.organizationSettings)
    .where(eq(schema.organizationSettings.orgId, orgId));
  const engine = await liveVoiceEngineOf(deps, orgId);
  const shared = row ? null : await sharedKeyOf(deps);
  const house = await houseHere(deps);
  const gptLive = await gptLiveView(deps, orgId, Boolean(row || shared));
  const gemini = deps.gemini ? { paidBy: await geminiKeySource(deps, orgId) } : null;
  return {
    state: (engine === "house" ? true : engine === "gemini" ? gemini?.paidBy !== "none" : gptLive.paidBy !== "none")
      ? "ok"
      : "off",
    engine,
    chosenEngine: (await chosenEngineOf(deps, orgId)) ?? null,
    gptLiveKey: Boolean(row || shared),
    sharedKey: Boolean(shared),
    house: house ? await houseView(deps, orgId) : null,
    gptLive,
    gemini,
    hint: editable ? (row?.hint ?? shared?.hint ?? null) : null,
    editable,
    callNotes: settings?.notes ?? "",
  };
}

// ─── The house voice: engine, price, wallet (docs/adr/doug-0036-house-voice.md) ─────

export interface HouseVoiceView {
  /** Credits a minute, from the wallet's catalog. */
  perMinute: number;
  /** The wallet's credits now; null when the wallet didn't answer. */
  balance: number | null;
  /** The workspace's monthly limit in credits; null: none. */
  monthlyCredits: number | null;
  /** Credits the house voice took this month. */
  spentThisMonth: number;
}

export interface GptLiveView {
  /** `own`: a key of the workspace's (or the owner's speech key); `wallet`: the house key, paid in credits; `none`. */
  paidBy: "own" | "wallet" | "none";
  /** With the wallet: a minute in credits and the wallet's balance (null when it didn't answer). */
  perMinute: number | null;
  balance: number | null;
}

export interface GeminiView {
  /**
   * `own`: the workspace's Gemini key; `platform`: the server's (`LIVE_VOICE_GEMINI_KEY`); `wallet`: DougBot's wallet
   * relay, paid in credits (addendum 2026-12-11); `none`: no way.
   */
  paidBy: "own" | "platform" | "wallet" | "none";
}

// ─── Gemini Live: whose key (docs/adr/doug-0157-gemini-live-voice.md) ────────

/** The workspace's Gemini key as its calls take it (its default for the provider, else its newest), still sealed. */
async function geminiCredentialRow(deps: LiveVoiceDeps, orgId: string) {
  const [rows, defaults] = await Promise.all([
    deps.db
      .select({
        id: schema.providerCredentials.id,
        provider: schema.providerCredentials.provider,
        revokedAt: schema.providerCredentials.revokedAt,
      })
      .from(schema.providerCredentials)
      .where(and(eq(schema.providerCredentials.orgId, orgId), eq(schema.providerCredentials.provider, "gemini")))
      .orderBy(asc(schema.providerCredentials.createdAt)),
    defaultCredentials(deps.db, orgId),
  ]);
  return providerKeyOf(rows, defaults, "gemini");
}

/** Whose key Gemini Live calls on here, without opening it. */
async function geminiKeySource(deps: LiveVoiceDeps, orgId: string): Promise<GeminiView["paidBy"]> {
  if (!deps.gemini) return "none";
  if (await geminiCredentialRow(deps, orgId)) return "own";
  if (deps.gemini.apiKey) return "platform";
  const ready = deps.gemini.relay
    ? await deps.gemini.relay.ready(orgId).catch(() => "unavailable" as const)
    : ("unserved" as const);
  return ready === "unserved" || ready === "off" ? "none" : "wallet";
}

/**
 * Who pays a Gemini Live session, and its key (never leaves this server). Through the wallet relay the key is the
 * relay's own and `open` is its socket.
 */
export type GeminiPayer = { paidBy: "own" | "platform" | "wallet"; key: string; open?: OpenHouseSocket };

/**
 * Gemini Live's key: the workspace's own Gemini key, else the server's (`LIVE_VOICE_GEMINI_KEY`), else DougBot's wallet
 * relay while the workspace's wallet pays it (addendum 2026-12-11). Throws `live_voice.no_gemini_key` with none,
 * `live_voice.no_credits` with an empty wallet, `live_voice.unavailable` when the wallet didn't answer.
 */
export async function geminiKey(deps: LiveVoiceDeps, orgId: string): Promise<GeminiPayer> {
  const row = deps.gemini ? await geminiCredentialRow(deps, orgId) : null;
  const own = row ? await decryptCredential(deps.db, deps.keyWrappers, orgId, row.id).catch(() => null) : null;
  if (own?.apiKey) return { paidBy: "own", key: own.apiKey };
  if (deps.gemini?.apiKey) return { paidBy: "platform", key: deps.gemini.apiKey };
  const relay = deps.gemini?.relay;
  const ready = relay ? await relay.ready(orgId).catch(() => "unavailable" as const) : "unserved";
  if (relay && ready === "ready") return { paidBy: "wallet", key: "", open: relay.open };
  if (ready === "empty")
    throw new ValidationError(
      "Not enough credits in the Doug Wallet for a minute of Gemini Live",
      "live_voice.no_credits",
    );
  if (ready === "unavailable")
    throw new TooManyError("The credit wallet didn't answer. Try again.", "live_voice.unavailable");
  throw new ValidationError("This workspace has no Gemini key for Gemini Live", "live_voice.no_gemini_key");
}

const geminiModel = (deps: LiveVoiceDeps) => deps.gemini?.model || GEMINI_LIVE_MODEL;

/** The house voice when it is served here now; null otherwise. */
async function houseHere(deps: LiveVoiceDeps): Promise<HouseVoiceDeps | null> {
  const house = deps.house;
  if (!house) return null;
  if (house.served && !(await house.served().catch(() => false))) return null;
  return house;
}

/** GPT-Live's minute in credits on the wallet: its price plus the wallet's margin. */
async function gptLivePerMinute(w: GptLiveWalletDeps) {
  return Math.max(1, Math.ceil(await w.wallet.creditsFor(60 * LIVE_VOICE_NANO_USD_PER_SECOND)));
}

async function gptLiveView(deps: LiveVoiceDeps, orgId: string, own: boolean): Promise<GptLiveView> {
  if (own) return { paidBy: "own", perMinute: null, balance: null };
  const w = deps.gptLiveWallet;
  const ready = w ? await w.wallet.ready(orgId, "gpt-live").catch(() => "unavailable" as const) : "unserved";
  if (!w || ready === "unserved" || ready === "off") return { paidBy: "none", perMinute: null, balance: null };
  const [perMinute, balance] = await Promise.all([
    gptLivePerMinute(w).catch(() => null),
    w.wallet.balance(orgId).catch(() => null),
  ]);
  return { paidBy: "wallet", perMinute, balance };
}

/** Whether the workspace has a GPT-Live key of its own, or the owner's OpenAI speech key applies (the wallet's page). */
export async function gptLiveOwnKey(deps: LiveVoiceDeps, orgId: string): Promise<boolean> {
  const [row] = await deps.db
    .select({ orgId: liveVoiceKeys.orgId })
    .from(liveVoiceKeys)
    .where(eq(liveVoiceKeys.orgId, orgId));
  return Boolean(row || (await sharedKeyOf(deps)));
}

/** The price when the wallet's catalog doesn't say (Zim Mídia's own default for `qwen-live`). */
const HOUSE_DEFAULT_PER_MINUTE = 20;
let priceCache: { perMinute: number; at: number } | null = null;

async function housePerMinute(deps: LiveVoiceDeps): Promise<number> {
  if (priceCache && Date.now() - priceCache.at < 10 * 60_000) return priceCache.perMinute;
  const catalog = await deps.house?.media.catalog().catch(() => null);
  const listed = catalog?.calls?.[HOUSE_VOICE_ENGINE]?.creditsPerMinute;
  const perMinute = typeof listed === "number" && listed > 0 ? listed : HOUSE_DEFAULT_PER_MINUTE;
  if (catalog) priceCache = { perMinute, at: Date.now() };
  return perMinute;
}

async function chosenEngineOf(deps: LiveVoiceDeps, orgId: string): Promise<LiveVoiceEngine | null> {
  const [s] = await deps.db
    .select({ engine: schema.organizationSettings.liveVoiceEngine })
    .from(schema.organizationSettings)
    .where(eq(schema.organizationSettings.orgId, orgId));
  return s?.engine === "house" || s?.engine === "gpt-live" || s?.engine === "gemini" ? s.engine : null;
}

/**
 * The voice calls use here: the one picked; with none picked, GPT-Live where the workspace has a key of its own (it
 * pays nothing for it, and a key of one's own comes before the wallet: docs/adr/doug-0135-doug-wallet.md §1), else the
 * house voice where this server has it, else GPT-Live. A server that gains the house voice never moves a workspace
 * that brought its own key onto credits.
 */
export async function liveVoiceEngineOf(deps: LiveVoiceDeps, orgId: string): Promise<LiveVoiceEngine> {
  const chosen = await chosenEngineOf(deps, orgId);
  // Gemini Live is only ever picked, never the default; on a server that no longer offers it, the default applies.
  if (chosen === "gemini" && deps.gemini) return "gemini";
  if (chosen === "gpt-live" || !(await houseHere(deps))) return "gpt-live";
  if (chosen === "house") return "house";
  return (await gptLiveOwnKey(deps, orgId)) ? "gpt-live" : "house";
}

/** Credits the voices took from the wallet this month: the house voice and wallet-paid GPT-Live (their one limit). */
async function houseSpentThisMonth(deps: LiveVoiceDeps, orgId: string) {
  const [row] = await deps.db
    .select({ credits: sql<number>`coalesce(sum(${liveVoiceSessions.credits}), 0)::int` })
    .from(liveVoiceSessions)
    .where(
      and(
        eq(liveVoiceSessions.orgId, orgId),
        or(eq(liveVoiceSessions.engine, "house"), eq(liveVoiceSessions.paidBy, "wallet")),
        sql`${liveVoiceSessions.startedAt} >= ${monthStartUtc(now(deps)).toISOString()}::timestamptz`,
      ),
    );
  return Number(row?.credits ?? 0);
}

async function houseView(deps: LiveVoiceDeps, orgId: string): Promise<HouseVoiceView> {
  const [perMinute, wallet, spentThisMonth, settings] = await Promise.all([
    housePerMinute(deps),
    deps.house?.media.balance(orgId).catch(() => null),
    houseSpentThisMonth(deps, orgId),
    deps.db
      .select({ monthly: schema.organizationSettings.liveVoiceMonthlyCredits })
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.orgId, orgId)),
  ]);
  return {
    perMinute,
    balance: wallet?.balance ?? null,
    monthlyCredits: settings[0]?.monthly ?? null,
    spentThisMonth,
  };
}

/** Picks the voice of calls here (`configure`): the house voice, GPT-Live, Gemini Live, or null for the default. */
export async function setLiveVoiceEngine(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  engine: LiveVoiceEngine | null,
) {
  await requirePermission(deps.db, userId, orgId, "configure");
  if (engine === "house" && !(await houseHere(deps)))
    throw new ValidationError("This server has no house voice", "live_voice.no_house");
  if (engine === "gemini") {
    if (!deps.gemini) throw new ValidationError("This server has no Gemini Live", "live_voice.no_gemini");
    if ((await geminiKeySource(deps, orgId)) === "none")
      throw new ValidationError("This workspace has no Gemini key for Gemini Live", "live_voice.no_gemini_key");
  }
  await deps.db
    .insert(schema.organizationSettings)
    .values({ orgId, liveVoiceEngine: engine })
    .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { liveVoiceEngine: engine } });
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "live_voice.engine_changed",
    target: { type: "live_voice", id: orgId },
    details: { engine: engine ?? "default" },
  });
  return liveVoiceView(deps, userId, orgId);
}

/** The most credits the house voice may spend here in a month (`configure`); null: no limit but the wallet. */
export async function setLiveVoiceMonthlyCredits(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  credits: number | null,
) {
  await requirePermission(deps.db, userId, orgId, "configure");
  if (credits !== null && (!Number.isInteger(credits) || credits < 0 || credits > 10_000_000))
    throw new ValidationError("A monthly limit is a whole number of credits", "live_voice.bad_limit");
  await deps.db
    .insert(schema.organizationSettings)
    .values({ orgId, liveVoiceMonthlyCredits: credits })
    .onConflictDoUpdate({
      target: schema.organizationSettings.orgId,
      set: { liveVoiceMonthlyCredits: credits },
    });
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "live_voice.monthly_limit_changed",
    target: { type: "live_voice", id: orgId },
    details: { credits },
  });
  return liveVoiceView(deps, userId, orgId);
}

/** The workspace's notes on how its agents behave on calls (on top of the base rules); who configures sets them. */
export async function saveLiveCallNotes(deps: LiveVoiceDeps, userId: string, orgId: string, notes: string) {
  await requirePermission(deps.db, userId, orgId, "configure");
  const text = notes.trim().slice(0, 3000) || null;
  await deps.db
    .insert(schema.organizationSettings)
    .values({ orgId, liveCallNotes: text })
    .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { liveCallNotes: text } });
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "live_voice.call_notes_changed",
    target: { type: "live_voice", id: orgId },
  });
  return liveVoiceView(deps, userId, orgId);
}

/** What OpenAI says of a key: it opens GPT-Live, it is refused, or it has no access to the model. */
async function checkKey(deps: LiveVoiceDeps, apiKey: string) {
  const res = await (deps.fetch ?? fetch)(`${LIVE_VOICE_API}/models/${LIVE_VOICE_MODEL}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (res?.ok) return;
  if (res && (res.status === 401 || res.status === 403))
    throw new ValidationError("OpenAI refused this key", "live_voice.key_invalid");
  if (res?.status === 404)
    throw new ValidationError("This key's OpenAI project has no access to GPT-Live", "live_voice.no_access");
  throw new ValidationError("Couldn't check the key with OpenAI. Try again.", "live_voice.unchecked");
}

export async function saveLiveVoiceKey(deps: LiveVoiceDeps, userId: string, orgId: string, rawKey: string) {
  await requirePermission(deps.db, userId, orgId, "configure");
  const apiKey = rawKey.trim();
  if (!/^[\x21-\x7e]{20,300}$/.test(apiKey))
    throw new ValidationError("That isn't an OpenAI key", "live_voice.key_invalid");
  await checkKey(deps, apiKey);
  const sealed = await sealSecret(deps.keyWrapper, apiKey, AAD(orgId));
  const hint = apiKey.slice(-4);
  const values = { ...sealed, keyHint: hint, updatedBy: userId, updatedAt: now(deps) };
  await deps.db
    .insert(liveVoiceKeys)
    .values({ orgId, ...values })
    .onConflictDoUpdate({ target: liveVoiceKeys.orgId, set: values });
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "live_voice.key_saved",
    target: { type: "live_voice", id: orgId },
    details: { hint },
  });
  return liveVoiceView(deps, userId, orgId);
}

export async function removeLiveVoiceKey(deps: LiveVoiceDeps, userId: string, orgId: string) {
  await requirePermission(deps.db, userId, orgId, "configure");
  await deps.db.delete(liveVoiceKeys).where(eq(liveVoiceKeys.orgId, orgId));
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "live_voice.key_removed",
    target: { type: "live_voice", id: orgId },
  });
  return liveVoiceView(deps, userId, orgId);
}

/** The voice messages' OpenAI key, when the server's owner saved one; a failed read is no key. */
async function sharedKeyOf(deps: LiveVoiceDeps) {
  return deps.sharedOpenAiKey ? await deps.sharedOpenAiKey().catch(() => null) : null;
}

/** Who pays a GPT-Live session, and the key it opens with (none through the wallet relay, which holds it). */
export type GptLivePayer =
  | { paidBy: "own"; key: string }
  | { paidBy: "wallet"; key: string | null; wallet: GptLiveWalletDeps };

/**
 * GPT-Live's key and who pays (docs/adr/doug-0135-doug-wallet.md §1, §8.3): the workspace's own key, else the owner's
 * OpenAI speech key, else the house key paid by the workspace's Doug Wallet when it is ready. Throws `live_voice.off`
 * with none, `live_voice.no_credits` with an empty wallet.
 */
export async function openKey(deps: LiveVoiceDeps, orgId: string): Promise<GptLivePayer> {
  const [row] = await deps.db.select().from(liveVoiceKeys).where(eq(liveVoiceKeys.orgId, orgId));
  const own = row ? await openSecret(deps.keyWrappers, row, AAD(orgId)).catch(() => null) : null;
  const key = own ?? (await sharedKeyOf(deps))?.key ?? null;
  if (key) return { paidBy: "own", key };
  const w = deps.gptLiveWallet;
  const ready = w ? await w.wallet.ready(orgId, "gpt-live").catch(() => "unavailable" as const) : "unserved";
  if (w && ready === "ready") return { paidBy: "wallet", key: w.apiKey, wallet: w };
  if (ready === "empty")
    throw new ValidationError(
      "Not enough credits in the Doug Wallet for a minute of GPT-Live",
      "live_voice.no_credits",
    );
  if (ready === "unavailable")
    throw new TooManyError("The credit wallet didn't answer. Try again.", "live_voice.unavailable");
  throw new ValidationError("This workspace has no GPT-Live key", "live_voice.off");
}

/**
 * A wallet-paid voice session may start: credits for a minute and room under the month's limit. Answers the seconds the
 * wallet (and the limit) pays for, up to `cap`. With `hold` (a server that reaches the wallet itself), the session
 * reserves them as the wallet relay's do (docs/adr/doug-0135-doug-wallet.md §6): sized against what the wallet can still
 * spend beyond everything owed and held, one at a time per wallet under its lock, and its limit at its price held by
 * the session's own id until its charge is written (`releaseWalletHold`), so calls at once never take the same credits.
 */
async function walletSeconds(
  deps: LiveVoiceDeps,
  orgId: string,
  perMinute: number,
  balance: number | null,
  cap: number,
  hold?: { charges: WalletCharges; id: string },
) {
  const [spent, [settings]] = await Promise.all([
    houseSpentThisMonth(deps, orgId),
    deps.db
      .select({ monthly: schema.organizationSettings.liveVoiceMonthlyCredits })
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.orgId, orgId)),
  ]);
  const monthLeft = settings?.monthly == null ? Number.POSITIVE_INFINITY : settings.monthly - spent;
  const decide = (available: number) => {
    if (monthLeft < perMinute)
      throw new ValidationError("The voices reached this month's limit here", "live_voice.month_limit");
    if (available < perMinute)
      throw new ValidationError(
        `Not enough credits: a minute costs ${perMinute} and the workspace has ${Math.max(0, Math.floor(available))}`,
        "live_voice.no_credits",
      );
    return Math.min(cap, Math.floor((Math.min(available, monthLeft) / perMinute) * 60));
  };
  if (!hold) {
    if (balance === null)
      throw new TooManyError("The credit wallet didn't answer. Try again.", "live_voice.unavailable");
    return decide(balance);
  }
  const seconds = await hold.charges.reserve(orgId, async (available, tx) => {
    const paid = decide(available);
    await tx.insert(schema.walletRelayHolds).values({
      id: hold.id,
      wallet: orgId,
      credits: Math.ceil((paid * perMinute) / 60),
      // A little past its limit: a session that is never settled (a crash) holds nothing for good.
      expiresAt: new Date(now(deps).getTime() + (paid + WALLET_HOLD_SLACK_SECONDS) * 1000),
    });
    return paid;
  });
  if (seconds === null) throw new TooManyError("The credit wallet didn't answer. Try again.", "live_voice.unavailable");
  return seconds;
}

/** How long a wallet-paid session's hold outlives its limit, for its charge to be written. */
const WALLET_HOLD_SLACK_SECONDS = 10 * 60;

/** A wallet-paid session's hold is over: its charge is written, or there was nothing to charge. */
const releaseWalletHold = (charges: WalletCharges | null | undefined, id: string) =>
  charges?.release(id).catch(() => {});

/**
 * The seconds a wallet-paid GPT-Live session may run, up to `cap` (throws without a minute's credits or past the month's
 * limit). With `holdId` on a server that reaches the wallet itself, they are held by that id (`walletSeconds`).
 */
async function gptLiveWalletSeconds(
  deps: LiveVoiceDeps,
  orgId: string,
  w: GptLiveWalletDeps,
  cap: number,
  holdId?: string,
) {
  const perMinute = await gptLivePerMinute(w);
  const charges = !w.relay ? w.wallet.charges : null;
  if (holdId && charges) return walletSeconds(deps, orgId, perMinute, null, cap, { charges, id: holdId });
  return walletSeconds(deps, orgId, perMinute, await w.wallet.balance(orgId), cap);
}

// ─── Sessions ────────────────────────────────────────────────────────────────

interface Watch {
  socket: SidebandSocket | null;
  seconds: number | null;
  timers: ReturnType<typeof setTimeout>[];
  /** Runs once when the session ends (a call with one agent: its summary). */
  onEnd?: () => Promise<void>;
  /** Gemini Live: what the model reported it cost, and whether the session ever started. */
  gemini?: { costNanoUsd: number; reported: boolean; started: boolean };
}
/** This process's sessions in progress: their sideband and timers. */
const watching = new Map<string, Watch>();

/** A timer that doesn't keep the process up on its own. */
const unref = (t: ReturnType<typeof setTimeout>) => {
  (t as { unref?: () => void }).unref?.();
  return t;
};

const clockSeconds = (startedAt: Date, at: Date) =>
  Math.max(0, Math.round((at.getTime() - startedAt.getTime()) / 1000));

/** Ends a session once: its seconds, its cost, one usage row. Later calls do nothing. */
async function settle(deps: LiveVoiceDeps, id: string, reason: string, reported?: number | null) {
  const watch = watching.get(id);
  watching.delete(id);
  if (watch) {
    for (const t of watch.timers) {
      clearTimeout(t);
      clearInterval(t as unknown as ReturnType<typeof setInterval>);
    }
    try {
      watch.socket?.close();
    } catch {}
    void watch.onEnd?.().catch((error) =>
      deps.log?.warn("live voice: what follows a session's end failed", {
        sessionId: id,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
  const [row] = await deps.db.select().from(liveVoiceSessions).where(eq(liveVoiceSessions.id, id));
  if (!row || row.endedAt) return;
  const at = now(deps);
  const max = LIVE_VOICE_MAX_SECONDS[row.kind] + 60;
  const counted = reported ?? watch?.seconds ?? null;
  const seconds = Math.min(max, counted ?? clockSeconds(row.startedAt, at));
  if (row.engine === "house") return settleHouse(deps, row, seconds, reason, at);
  if (row.engine === "gemini") return settleGemini(deps, row, seconds, reason, at, watch?.gemini ?? null);
  if (row.paidBy === "wallet") return settleWalletGptLive(deps, row, seconds, reason, at);
  const billed = row.providerSessionId ? seconds : 0;
  const cost = row.providerSessionId ? liveVoiceCost(billed) : 0;
  const [ended] = await deps.db
    .update(liveVoiceSessions)
    .set({ endedAt: at, endReason: reason, seconds: billed, costNanoUsd: cost })
    .where(and(eq(liveVoiceSessions.id, id), isNull(liveVoiceSessions.endedAt)))
    .returning({ id: liveVoiceSessions.id });
  if (!ended || cost === 0) return;
  await recordLiveVoiceUsage(
    deps.db,
    { orgId: row.orgId, agentId: row.agentId, personId: row.userId, model: LIVE_VOICE_MODEL, costNanoUsd: cost },
    at,
  );
}

/**
 * A Gemini Live session ended (docs/adr/doug-0157-gemini-live-voice.md): what the model reported it cost, by the token,
 * becomes one usage row on the key that paid it; one that never reported (a socket that dropped, a session this process
 * lost) is estimated from its seconds. A session that never started costs nothing.
 */
async function settleGemini(
  deps: LiveVoiceDeps,
  row: typeof liveVoiceSessions.$inferSelect,
  seconds: number,
  reason: string,
  at: Date,
  reported: Watch["gemini"] | null,
) {
  const started = reported ? reported.started : seconds > 0;
  const billed = started ? seconds : 0;
  const cost = !started ? 0 : reported?.reported ? reported.costNanoUsd : geminiVoiceCostForSeconds(billed);
  const [ended] = await deps.db
    .update(liveVoiceSessions)
    .set({ endedAt: at, endReason: reason, seconds: billed, costNanoUsd: cost })
    .where(and(eq(liveVoiceSessions.id, row.id), isNull(liveVoiceSessions.endedAt)))
    .returning({ id: liveVoiceSessions.id });
  if (!ended || cost === 0) return;
  await recordLiveVoiceUsage(
    deps.db,
    {
      orgId: row.orgId,
      agentId: row.agentId,
      personId: row.userId,
      model: geminiModel(deps),
      costNanoUsd: cost,
      provider: "gemini",
      // Through DougBot's wallet relay the relay charged the wallet; the row says so (addendum 2026-12-11).
      ...(row.paidBy === "wallet" ? { billedTo: "wallet" as const } : {}),
    },
    at,
  );
}

/**
 * A house voice session ended: its seconds (the relay's count: a muted voice on a room costs nothing) charged once to
 * the wallet, by the session's id, and what the wallet took kept on the row and in the usage file, at a credit's worth.
 */
async function settleHouse(
  deps: LiveVoiceDeps,
  row: typeof liveVoiceSessions.$inferSelect,
  seconds: number,
  reason: string,
  at: Date,
) {
  const billed = row.providerSessionId ? seconds : 0;
  const [ended] = await deps.db
    .update(liveVoiceSessions)
    .set({ endedAt: at, endReason: reason, seconds: billed })
    .where(and(eq(liveVoiceSessions.id, row.id), isNull(liveVoiceSessions.endedAt)))
    .returning({ id: liveVoiceSessions.id });
  const house = deps.house;
  if (!ended) return;
  // Its hold (a server that reaches the wallet itself) goes once the wallet took its charge; a charge it never takes
  // leaves the hold to expire a little past the session's limit.
  if (billed === 0 || !house) return releaseWalletHold(house?.charges, row.id);
  const charge =
    house.charge ??
    (async (s: { orgId: string; id: string }, seconds: number) =>
      house.media.chargeCall(s.orgId, { idempotencyKey: s.id, engine: HOUSE_VOICE_ENGINE, seconds }));
  let credits: number | null = null;
  for (let attempt = 0; attempt < 3 && credits === null; attempt++) {
    if (attempt) await new Promise((done) => setTimeout(done, attempt * 2000));
    try {
      credits = (await charge({ orgId: row.orgId, id: row.id }, billed)).credits;
    } catch (error) {
      deps.log?.warn("live voice: the wallet didn't take a house voice session", {
        sessionId: row.id,
        attempt,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (credits === null) return;
  await house.charges?.takeHold(row.id, credits).catch(() => {}); // taken: counts against balances read before it (§6)
  if (!credits) return;
  const cost = credits * CREDIT_NANO_USD;
  await deps.db.update(liveVoiceSessions).set({ credits, costNanoUsd: cost }).where(eq(liveVoiceSessions.id, row.id));
  await recordLiveVoiceUsage(
    deps.db,
    {
      orgId: row.orgId,
      agentId: row.agentId,
      personId: row.userId,
      model: HOUSE_VOICE_MODEL,
      costNanoUsd: cost,
      provider: "empirio",
      billedTo: "wallet",
    },
    at,
  );
}

/**
 * A GPT-Live session the wallet paid for ended (docs/adr/doug-0135-doug-wallet.md §8.3): on a server that reaches the
 * wallet itself its cost is charged once, by its id, as a metered call; through the relay, what the relay charged is
 * read back (it metered the session itself). Either way the credits are kept on the row, for the month's limit, and the
 * usage row is the wallet's.
 */
async function settleWalletGptLive(
  deps: LiveVoiceDeps,
  row: typeof liveVoiceSessions.$inferSelect,
  seconds: number,
  reason: string,
  at: Date,
) {
  let billed = row.providerSessionId ? seconds : 0;
  const [ended] = await deps.db
    .update(liveVoiceSessions)
    .set({ endedAt: at, endReason: reason, seconds: billed })
    .where(and(eq(liveVoiceSessions.id, row.id), isNull(liveVoiceSessions.endedAt)))
    .returning({ id: liveVoiceSessions.id });
  const w = deps.gptLiveWallet;
  if (!ended) return;
  // What it held is over once its charge is written (below), or now when nothing opened at OpenAI.
  const holds = w && !w.relay ? w.wallet.charges : null;
  if (!row.providerSessionId || !w) return releaseWalletHold(holds, row.id);
  let credits: number | null = null;
  if (w.relay) {
    const relay = w.relay;
    for (let attempt = 0; attempt < 3 && credits === null; attempt++) {
      if (attempt) await new Promise((done) => setTimeout(done, attempt * 2000));
      try {
        const charged = await relay.charged(row.orgId, row.id);
        if (charged?.credits != null) {
          credits = charged.credits;
          billed = charged.seconds;
        }
      } catch (error) {
        deps.log?.warn("live voice: the wallet relay didn't say what a GPT-Live session cost", {
          sessionId: row.id,
          attempt,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } else if (w.wallet.charges) {
    const costNanoUsd = liveVoiceCost(billed);
    await w.wallet.charges.charge({ wallet: row.orgId, service: "gpt-live", costNanoUsd, key: row.id });
    // Its unsent charge counts against the wallet from now on, in place of the hold.
    await releaseWalletHold(holds, row.id);
    credits = Math.ceil(await w.wallet.creditsFor(costNanoUsd));
  }
  if (credits === null) return;
  const cost = credits * CREDIT_NANO_USD;
  await deps.db
    .update(liveVoiceSessions)
    .set({ credits, costNanoUsd: cost, seconds: billed })
    .where(eq(liveVoiceSessions.id, row.id));
  await recordLiveVoiceUsage(
    deps.db,
    {
      orgId: row.orgId,
      agentId: row.agentId,
      personId: row.userId,
      model: LIVE_VOICE_MODEL,
      costNanoUsd: cost,
      billedTo: "wallet",
    },
    at,
  );
}

/** Sessions this process lost track of (a restart): settled by the clock, up to their limit. */
export async function sweepLiveVoiceSessions(deps: LiveVoiceDeps, orgId?: string) {
  const old = new Date(now(deps).getTime() - (LIVE_VOICE_MAX_SECONDS.call + 300) * 1000);
  const rows = await deps.db
    .select({ id: liveVoiceSessions.id })
    .from(liveVoiceSessions)
    .where(
      and(
        isNull(liveVoiceSessions.endedAt),
        lt(liveVoiceSessions.startedAt, old),
        orgId ? eq(liveVoiceSessions.orgId, orgId) : undefined,
      ),
    )
    .limit(100);
  for (const r of rows) await settle(deps, r.id, "swept");
}

/** How a session's sideband opens: with a key at OpenAI, or through TALOS's wallet relay. */
type SidebandOpener = (on: { message(data: string): void; close(): void }) => SidebandSocket | null;

function sidebandFor(deps: LiveVoiceDeps, orgId: string, providerSessionId: string, payer: GptLivePayer) {
  const relay = payer.paidBy === "wallet" ? payer.wallet.relay : null;
  if (relay) return (on: Parameters<SidebandOpener>[0]) => relay.attachGptLive(orgId, providerSessionId, on);
  const key = payer.key;
  const open = deps.openSideband;
  if (!open || !key) return null;
  return (on: Parameters<SidebandOpener>[0]) =>
    open(`${LIVE_VOICE_API.replace(/^http/, "ws")}/live/sessions/${providerSessionId}/attach`, key, on);
}

function watchSession(
  deps: LiveVoiceDeps,
  id: string,
  openSideband: SidebandOpener | null,
  maxSeconds: number,
  brain: AgentBrain | null = null,
) {
  const watch: Watch = { socket: null, seconds: null, timers: [] };
  watching.set(id, watch);
  const call = brain ? agentCall(deps, id, brain, (event) => watch.socket?.send(JSON.stringify(event))) : null;
  if (call && brain) {
    const startedAt = Date.now();
    watch.onEnd = () => {
      logTimings(deps, id, "gpt-live", call.timings());
      return postCallSummary(deps, brain, id, call.lines(), startedAt);
    };
    watch.timers.push(
      unref(
        setTimeout(() => {
          if (call.untouched())
            watch.socket?.send(
              JSON.stringify({
                type: "session.instructions.append",
                delegation_id: null,
                content: "The call is on. Greet the person now in one short sentence.",
              }),
            );
        }, GREET_NUDGE_MS),
      ),
    );
    const idle = setInterval(() => {
      call.tellTime();
      if (call.idleFor() > AGENT_CALL_IDLE_MS) watch.socket?.send(JSON.stringify({ type: "session.close" }));
    }, 30_000);
    watch.timers.push(unref(idle as unknown as ReturnType<typeof setTimeout>));
  }
  const closeNow = () => watch.socket?.send(JSON.stringify({ type: "session.close" }));
  // At its limit OpenAI is asked to close it; if nothing answers, the clock settles it.
  watch.timers.push(unref(setTimeout(closeNow, maxSeconds * 1000)));
  watch.timers.push(unref(setTimeout(() => void settle(deps, id, "limit").catch(() => {}), (maxSeconds + 30) * 1000)));
  if (!openSideband) return;
  try {
    watch.socket = openSideband({
      message(data) {
        let event: { type?: string; usage?: { seconds?: number }; reason?: string };
        try {
          event = JSON.parse(data);
        } catch {
          return;
        }
        if (typeof event.usage?.seconds === "number") watch.seconds = event.usage.seconds;
        call?.event(event as LiveServerEvent);
        if (event.type === "session.closed")
          void settle(deps, id, event.reason ?? "closed", watch.seconds).catch(() => {});
      },
      close() {
        // The session may still run in the browser: what OpenAI counted so far, and the clock after it.
        watch.socket = null;
      },
    });
  } catch {
    watch.socket = null;
  }
}

/** A Bun WebSocket with the key in its headers (Bun's own option): the sideband. */
export const bunSideband: OpenSideband = (url, apiKey, on) => {
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${apiKey}` } } as unknown as string[]);
  ws.onopen = () => on.open?.();
  ws.onmessage = (e) =>
    on.message(typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data as ArrayBuffer));
  ws.onclose = () => on.close();
  ws.onerror = () => {};
  return {
    send: (data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    },
    close: () => ws.close(),
  };
};

/** A stable, anonymous id for the person, as OpenAI asks for abuse checks. */
async function safetyId(userId: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`agentes-live|${userId}`));
  return Buffer.from(digest).toString("hex").slice(0, 32);
}

/**
 * Opens a GPT-Live session for the app's offer: at OpenAI with the key that pays (the workspace's, or the house's on a
 * server that reaches the wallet itself), or at TALOS's wallet relay, which creates it with the house key and may
 * lower its limit to what the wallet pays for (`maxSeconds`).
 */
async function createAtOpenAI(
  deps: LiveVoiceDeps,
  payer: GptLivePayer,
  userId: string,
  input: { orgId: string; sessionId: string; maxSeconds: number; instructions: string; voice: string; sdp: string },
): Promise<{ sessionId: string; sdp: string; voice: string; maxSeconds: number }> {
  const sid = await safetyId(userId);
  const relay = payer.paidBy === "wallet" ? payer.wallet.relay : null;
  let maxSeconds = input.maxSeconds;
  const send = async (voice: string) => {
    const body = {
      session: {
        model: LIVE_VOICE_MODEL,
        instructions: input.instructions,
        audio: { output: { voice } },
        delegation: { type: "client" },
      },
      transport: { type: "webrtc", sdp: input.sdp },
    };
    if (relay) {
      const res = await relay
        .createGptLive(input.orgId, { key: input.sessionId, maxSeconds, safetyIdentifier: sid, ...body })
        .catch(() => null);
      const lowered = Number(res?.headers.get("x-talos-max-seconds"));
      if (res?.ok && Number.isInteger(lowered) && lowered > 0) maxSeconds = Math.min(maxSeconds, lowered);
      return res;
    }
    const res = await (deps.fetch ?? fetch)(`${LIVE_VOICE_API}/live/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${payer.key}`,
        "Content-Type": "application/json",
        "OpenAI-Safety-Identifier": sid,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    return res;
  };
  let voice = input.voice;
  let res = await send(voice);
  // A voice OpenAI doesn't know refuses the session: once more with the default one.
  if (res && res.status === 400 && voice !== DEFAULT_LIVE_VOICE) {
    const detail = await res
      .clone()
      .text()
      .catch(() => "");
    if (/voice/i.test(detail)) {
      voice = DEFAULT_LIVE_VOICE;
      res = await send(voice);
    }
  }
  if (!res) throw new TooManyError("OpenAI didn't answer. Try again.", "live_voice.unavailable");
  if (payer.paidBy === "wallet") {
    // The house key's refusals are never the workspace's fault; the wallet relay's own say what it was.
    if (res.status === 402)
      throw new ValidationError(
        "Not enough credits in the Doug Wallet for a minute of GPT-Live",
        "live_voice.no_credits",
      );
    if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 409 || res.status >= 500)
      throw new TooManyError("GPT-Live didn't answer. Try again.", "live_voice.unavailable");
  }
  if (res.status === 401 || res.status === 403)
    throw new ValidationError("OpenAI refused the workspace's GPT-Live key", "live_voice.key_invalid");
  if (res.status === 429) throw new TooManyError("OpenAI is busy or the key's quota ran out", "live_voice.busy");
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new ValidationError(`OpenAI refused the session: ${res.status} ${detail}`, "live_voice.refused");
  }
  const body = (await res.json()) as { session?: { id?: string }; transport?: { sdp?: string } };
  if (!body.session?.id || !body.transport?.sdp)
    throw new ValidationError("OpenAI's answer had no session", "live_voice.refused");
  return { sessionId: body.session.id, sdp: body.transport.sdp, voice, maxSeconds };
}

/** Whether an agent is made from a house template whose instructions this server doesn't have now. */
const houseTextAway = (template: string | null) => Boolean(template) && !houseInstructions(template);

const voiceAgent = (a: Agent): VoiceAgent => ({
  id: a.id,
  name: a.name,
  role: a.role,
  instructions: [agentInstructions(a), houseAwayText({ instructions: houseTextAway(a.houseTemplate), skills: [] })]
    .filter(Boolean)
    .join("\n\n"),
  house: Boolean(a.houseTemplate),
});

async function voiceSharedContext(
  db: Database,
  orgId: string,
  agent: Pick<Agent, "groupId" | "skipCommonInstructions">,
) {
  const [commonInstructions, groupInstructions, teamMemory] = await Promise.all([
    agent.skipCommonInstructions ? Promise.resolve("") : commonInstructionsForOrg(db, orgId).catch(() => ""),
    groupInstructionsForAgent(db, orgId, agent.groupId).catch(() => null),
    teamMemoryForPrompt(db, orgId).catch(() => ""),
  ]);
  return { commonInstructions, groupInstructions, teamMemory };
}

export async function orgOf(deps: LiveVoiceDeps, orgId: string) {
  const [org] = await deps.db
    .select({ name: organizations.name, context: organizations.context })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  if (!org) throw new NotFoundError();
  return org;
}

export async function personName(deps: LiveVoiceDeps, userId: string) {
  const [u] = await deps.db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  return u?.name || "the person";
}

/** Agents of the workspace this person may talk to, here: the others are left out. */
export async function talkableAgents(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  channelId: string,
  ids: string[],
) {
  if (!ids.length) return [];
  const rows = await deps.db
    .select()
    .from(agents)
    .where(
      and(
        eq(agents.orgId, orgId),
        inArray(agents.id, ids),
        isNull(agents.archivedAt),
        isNull(agents.deletedAt),
        audienceSql("agents", sql`${userId}::text`, { channelId: sql`${channelId}::uuid` }),
      ),
    );
  return ids.flatMap((id) => rows.filter((r) => r.id === id));
}

/** The conversation's latest top-level messages, oldest first, as lines with their author's name. */
async function recentLines(
  deps: LiveVoiceDeps,
  orgId: string,
  channelId: string,
  options: { before?: Date; threadId?: string | null; limit: number },
) {
  const rows = await deps.db
    .select({
      body: messages.body,
      meta: messages.meta,
      authorType: messages.authorType,
      userName: users.name,
      agentName: agents.name,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorUserId))
    .leftJoin(agents, eq(agents.id, messages.authorAgentId))
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, channelId),
        isNull(messages.deletedAt),
        options.threadId ? eq(messages.threadId, options.threadId) : isNull(messages.threadId),
        options.before ? lt(messages.createdAt, options.before) : undefined,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(options.limit);
  return rows
    .reverse()
    .map((r) => ({
      author: (r.authorType === "agent" ? r.agentName : r.userName) ?? "someone",
      text: readableBody(r.body, r.meta),
    }))
    .filter((l) => l.text.trim());
}

export interface StartLiveSession {
  kind: "call" | "agent" | "listen" | "sample";
  /** The app's WebRTC offer, for GPT-Live. Without one, a workspace on GPT-Live answers `{ transport: "offer" }`. */
  sdp?: string | null;
  /**
   * How the app can carry the audio: `webrtc` (GPT-Live) and `relay` (the house voice, through this server). Absent:
   * `webrtc` alone, as apps before the house voice.
   */
  transports?: ("webrtc" | "relay")[] | null;
  agentId?: string | null;
  roomId?: string | null;
  /** `agent`: the conversation with the agent (its DM), where what is asked by voice goes. */
  channelId?: string | null;
  messageId?: string | null;
  voice?: string | null;
  /** The app's language. */
  language?: string | null;
}

export async function startLiveSession(deps: LiveVoiceDeps, userId: string, orgId: string, input: StartLiveSession) {
  const membership = await getMembership(deps.db, userId, orgId);
  if (!membership) throw new ForbiddenError();
  // An agent voice call only runs for an active agent that belongs to that conversation, never for a person or an
  // agentless DM/channel (even before WebRTC offer negotiation).
  if (input.kind === "agent") {
    if (!input.channelId || !input.agentId) throw new ValidationError("A call needs its agent and conversation");
    if (!UUID_RE.test(input.agentId)) throw new NotFoundError("Agent not found");
    await requireChannelAccess(deps.db, userId, orgId, input.channelId);
    if (!(await channelIncludesAgent(deps.db, orgId, input.channelId, input.agentId)))
      throw new ValidationError("That agent is not in this conversation", "live_voice.no_agent");
  }
  void sweepLiveVoiceSessions(deps, orgId).catch(() => {});
  const engine = await liveVoiceEngineOf(deps, orgId);
  const relay = Boolean(input.transports?.includes("relay"));
  const relayed = engine !== "gpt-live" && relay ? engine : null;
  if (engine !== "gpt-live" && !relay) {
    // An app that only carries WebRTC (a phone build from before the house voice, or the phone on Gemini Live): GPT-Live
    // if the workspace has a key or the wallet pays for it.
    const ready = deps.gptLiveWallet
      ? await deps.gptLiveWallet.wallet.ready(orgId, "gpt-live").catch(() => null)
      : null;
    if (!(await gptLiveOwnKey(deps, orgId)) && ready !== "ready" && ready !== "empty")
      throw engine === "gemini"
        ? new ValidationError("This app can't call with Gemini Live", "live_voice.gemini_app")
        : new ValidationError("Update the app to call with the house voice", "live_voice.update_app");
  }
  // The model's socket opens while the rest is read: it takes a second to be ready. Only with the house key here: through
  // TALOS's wallet relay the relay bills from its socket's opening and needs the session's ids, known only later
  // (docs/adr/doug-0135-doug-wallet.md §8.2), so there it opens when the app comes, as before.
  const warm = relayed === "house" && deps.house?.apiKey ? warmModel(deps.house) : null;
  try {
    return await openLiveSession(deps, userId, orgId, input, relayed, warm);
  } catch (error) {
    warm?.close();
    throw error;
  }
}

async function openLiveSession(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  input: StartLiveSession,
  /** The voice the audio goes through this server for (the house voice or Gemini Live); null: GPT-Live over WebRTC. */
  relayed: "house" | "gemini" | null,
  warm: WarmModel | null,
) {
  if (!relayed && !input.sdp) return { transport: "offer" as const };
  // What every kind of session needs, read at once: the person waits for all of it before the call can open.
  const [payer, [{ open } = { open: 0 }], org, person, zone] = await Promise.all([
    relayed ? null : openKey(deps, orgId),
    deps.db
      .select({ open: sql<number>`count(*)::int` })
      .from(liveVoiceSessions)
      .where(and(eq(liveVoiceSessions.userId, userId), isNull(liveVoiceSessions.endedAt))),
    orgOf(deps, orgId),
    personName(deps, userId),
    zoneOf(deps.db, orgId, userId),
  ]);
  if (Number(open) >= MAX_OPEN_SESSIONS) throw new TooManyError("Too many voice sessions open", "live_voice.too_many");
  const clock = clockText(now(deps), zone);
  let agent: Agent | null = null;
  let instructions: string;
  let channelId: string | null = null;
  let messageId: string | null = null;
  let voice: string;
  let brain: AgentBrain | null = null;

  if (input.kind === "agent") {
    const cid = input.channelId as string;
    const aid = input.agentId as string;
    [agent = null] = await talkableAgents(deps, userId, orgId, cid, [aid]);
    if (!agent) throw new NotFoundError("Agent not found");
    const [recent, shared] = await Promise.all([
      recentLines(deps, orgId, cid, { limit: 15 }),
      voiceSharedContext(deps.db, orgId, agent),
      // Only an agent with no voice yet is given one, and read again.
      isLiveVoice(agent.voice) ? null : keepLiveVoices(deps, orgId, [agent.id]),
    ]);
    if (!isLiveVoice(agent.voice)) agent = (await getAgent(deps.db, orgId, agent.id)) ?? agent;
    channelId = cid;
    instructions = agentCallInstructions({
      agent: voiceAgent(agent),
      person,
      orgName: org.name,
      orgContext: org.context,
      recent,
      language: input.language ?? null,
      clock,
      ...shared,
    });
    voice = liveVoiceFor(agent.id, agent.voice);
    brain = { orgId, userId, channelId: cid, agentId: agent.id, zone };
  } else if (input.kind === "call") {
    const room = await liveRoom(deps, orgId, input.roomId ?? "");
    if (room.hostUserId !== userId)
      throw new ForbiddenError("Only the room's host runs its agents", "live_voice.not_host");
    if (!input.agentId || !room.agentIds.includes(input.agentId)) throw new NotFoundError("Agent not in this room");
    channelId = room.channelId;
    [agent = null] = await talkableAgents(deps, userId, orgId, room.channelId, [input.agentId]);
    if (!agent) throw new NotFoundError("Agent not found");
    const [all, people, channel, [settings], recent, callSoFar, shared] = await Promise.all([
      deps.db.select().from(agents).where(inArray(agents.id, room.agentIds)),
      namesOf(
        deps,
        presentPeople(room, now(deps)).map((p) => p.userId),
      ),
      channelName(deps, room.channelId),
      deps.db
        .select({ notes: schema.organizationSettings.liveCallNotes })
        .from(schema.organizationSettings)
        .where(eq(schema.organizationSettings.orgId, orgId)),
      recentLines(deps, orgId, room.channelId, { limit: 15 }),
      linesAsChat(deps, room.lines.slice(-40)),
      voiceSharedContext(deps.db, orgId, agent),
    ]);
    const leader = all.find((a) => a.id === room.agentIds[0]);
    instructions = callInstructions({
      agent: voiceAgent(agent),
      others: all.filter((a) => a.id !== agent?.id).map((a) => ({ name: a.name, role: a.role })),
      lead: room.agentIds.length > 1 && leader ? leader.name : null,
      isLead: room.agentIds.length > 1 && room.agentIds[0] === agent.id,
      people: people.length ? people : [person],
      host: room.agentIds[0] === agent.id && room.lines.length === 0,
      orgName: org.name,
      orgContext: org.context,
      channel,
      recent,
      callSoFar,
      language: input.language ?? null,
      clock,
      topic: room.topic,
      workspaceNotes: settings?.notes ?? null,
      agentNotes: all.find((a) => a.id === agent?.id)?.liveCallNotes ?? null,
      ...shared,
    });
    voice = liveVoiceFor(agent.id, agent.voice);
  } else if (input.kind === "listen") {
    const [message] = await deps.db
      .select()
      .from(messages)
      .where(and(eq(messages.id, input.messageId ?? sql`null`), eq(messages.orgId, orgId), isNull(messages.deletedAt)));
    if (!message) throw new NotFoundError("Message not found");
    await requireChannelAccess(deps.db, userId, orgId, message.channelId);
    channelId = message.channelId;
    messageId = message.id;
    const body = readableWords(message.body, message.meta);
    if (!body.trim()) throw new ValidationError("This message has no words to tell", "live_voice.no_words");
    // An agent's own message is told by that agent; a person's, by the workspace's narrator voice.
    agent = message.authorAgentId ? await getAgent(deps.db, orgId, message.authorAgentId) : null;
    const author = agent?.name ?? (message.authorUserId ? await personName(deps, message.authorUserId) : "someone");
    instructions = listenInstructions({
      agent: agent ? voiceAgent(agent) : null,
      ownMessage: Boolean(agent),
      author,
      person,
      orgName: org.name,
      orgContext: org.context,
      channel: await channelName(deps, message.channelId),
      body,
      reactions: await reactionLines(deps, orgId, message.id),
      before: await recentLines(deps, orgId, message.channelId, {
        before: message.createdAt,
        threadId: message.threadId,
        limit: 6,
      }),
      language: input.language ?? null,
      ...(agent ? await voiceSharedContext(deps.db, orgId, agent) : {}),
    });
    voice = agent ? liveVoiceFor(agent.id, agent.voice) : DEFAULT_LIVE_VOICE;
  } else {
    agent = input.agentId ? await getAgent(deps.db, orgId, input.agentId) : null;
    if (input.agentId && (!agent || agent.archivedAt)) throw new NotFoundError("Agent not found");
    instructions = sampleInstructions({
      agent: agent ? voiceAgent(agent) : null,
      language: input.language ?? null,
      orgName: org.name,
    });
    voice = isLiveVoice(input.voice) ? input.voice : agent ? liveVoiceFor(agent.id, agent.voice) : DEFAULT_LIVE_VOICE;
  }

  await assertLiveVoiceAllowed(deps.db, orgId, agent, userId);
  if (relayed === "gemini") {
    const geminiVoice =
      input.kind === "sample" && isGeminiVoice(input.voice)
        ? input.voice
        : agent
          ? geminiVoiceFor(agent.id, agent.geminiVoice, agent.voice)
          : DEFAULT_GEMINI_VOICE;
    return startGeminiSession(deps, userId, orgId, {
      kind: input.kind,
      agentId: agent?.id ?? null,
      channelId,
      messageId,
      callId: input.kind === "call" ? (input.roomId ?? null) : null,
      voice: geminiVoice,
      setup: {
        instructions,
        voice: geminiVoice,
        language: input.language ?? null,
        delegate: input.kind === "agent" || input.kind === "call",
        speakFirst: input.kind !== "call",
      },
      brain,
    });
  }
  if (relayed === "house") {
    const houseVoice =
      input.kind === "sample" && isHouseVoice(input.voice)
        ? input.voice
        : agent
          ? houseVoiceFor(agent.id, agent.houseVoice, agent.voice)
          : DEFAULT_HOUSE_VOICE;
    return startHouseSession(deps, userId, orgId, {
      kind: input.kind,
      agentId: agent?.id ?? null,
      channelId,
      messageId,
      callId: input.kind === "call" ? (input.roomId ?? null) : null,
      voice: houseVoice,
      setup: {
        instructions,
        voice: houseVoice,
        language: input.language ?? null,
        delegate: input.kind === "agent" || input.kind === "call",
        speakFirst: input.kind !== "call",
      },
      brain,
      warm,
    });
  }
  if (!payer) throw new Error("GPT-Live without a payer");
  // A wallet-paid session lasts what the wallet (and the month's limit) pays for, up to the kind's own limit.
  const kindMax = LIVE_VOICE_MAX_SECONDS[input.kind];
  const sessionId = Bun.randomUUIDv7();
  const askedMax =
    payer.paidBy === "wallet" ? await gptLiveWalletSeconds(deps, orgId, payer.wallet, kindMax, sessionId) : kindMax;
  const holds = payer.paidBy === "wallet" && !payer.wallet.relay ? payer.wallet.wallet.charges : null;
  const [row] = await deps.db
    .insert(liveVoiceSessions)
    .values({
      id: sessionId,
      orgId,
      userId,
      kind: input.kind,
      agentId: agent?.id ?? null,
      channelId,
      messageId,
      callId: input.kind === "call" ? (input.roomId ?? null) : null,
      voice,
      paidBy: payer.paidBy,
      startedAt: now(deps),
    })
    .returning()
    .catch(async (error) => {
      await releaseWalletHold(holds, sessionId);
      throw error;
    });
  if (!row) throw new Error("live voice session not stored");
  let made: Awaited<ReturnType<typeof createAtOpenAI>>;
  try {
    made = await createAtOpenAI(deps, payer, userId, {
      orgId,
      sessionId: row.id,
      maxSeconds: askedMax,
      instructions,
      voice,
      sdp: input.sdp ?? "",
    });
  } catch (error) {
    await settle(deps, row.id, "refused");
    throw error;
  }
  await deps.db
    .update(liveVoiceSessions)
    .set({ providerSessionId: made.sessionId, voice: made.voice })
    .where(eq(liveVoiceSessions.id, row.id));
  const maxSeconds = made.maxSeconds;
  watchSession(deps, row.id, sidebandFor(deps, orgId, made.sessionId, payer), maxSeconds, brain);
  return {
    transport: "webrtc" as const,
    id: row.id,
    sdp: made.sdp,
    voice: made.voice,
    maxSeconds,
    minSeconds: LIVE_VOICE_MIN_SECONDS,
  };
}

/** The app ended a session: OpenAI is asked to close it, and the server settles it once it says so (or soon after). */
export async function endLiveSession(deps: LiveVoiceDeps, userId: string, orgId: string, id: string) {
  const [row] = await deps.db
    .select()
    .from(liveVoiceSessions)
    .where(and(eq(liveVoiceSessions.id, id), eq(liveVoiceSessions.orgId, orgId)));
  if (!row || row.userId !== userId) throw new NotFoundError("Session not found");
  if (row.endedAt) return;
  const watch = watching.get(id);
  if (watch?.socket) {
    watch.socket.send(JSON.stringify({ type: "session.close" }));
    watch.timers.push(unref(setTimeout(() => void settle(deps, id, "ended").catch(() => {}), 15_000)));
    return;
  }
  await settle(deps, id, "ended");
}

async function channelName(deps: LiveVoiceDeps, channelId: string) {
  const [c] = await deps.db
    .select({ name: schema.channels.name, displayName: schema.channels.displayName, kind: schema.channels.kind })
    .from(schema.channels)
    .where(eq(schema.channels.id, channelId));
  return c && c.kind === "channel" ? (c.displayName ?? c.name) : null;
}

async function reactionLines(deps: LiveVoiceDeps, orgId: string, messageId: string) {
  const rows = await deps.db
    .select({ reaction: messageReactions.reaction, userName: users.name, agentName: agents.name })
    .from(messageReactions)
    .leftJoin(users, eq(users.id, messageReactions.userId))
    .leftJoin(agents, eq(agents.id, messageReactions.agentId))
    .where(and(eq(messageReactions.orgId, orgId), eq(messageReactions.messageId, messageId)))
    .orderBy(asc(messageReactions.createdAt));
  const by = new Map<string, string[]>();
  for (const r of rows) {
    const label = r.reaction === "+1" ? "👍" : r.reaction === "-1" ? "👎" : r.reaction;
    by.set(label, [...(by.get(label) ?? []), r.userName ?? r.agentName ?? "someone"]);
  }
  return [...by].map(([emoji, who]) => `${emoji} ${who.join(", ")}`);
}

async function namesOf(deps: LiveVoiceDeps, userIds: string[]) {
  if (!userIds.length) return [];
  const rows = await deps.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds));
  return userIds.flatMap((id) => rows.filter((r) => r.id === id).map((r) => r.name || "someone"));
}

export async function linesAsChat(deps: LiveVoiceDeps, lines: LiveRoomLine[]): Promise<ChatLine[]> {
  const names = await whoNames(deps, lines);
  return lines.map((l) => ({ author: names.get(l.who.id) ?? "someone", text: l.text }));
}

async function whoNames(deps: LiveVoiceDeps, lines: Pick<LiveRoomLine, "who">[]) {
  const people = [...new Set(lines.filter((l) => l.who.type === "person").map((l) => l.who.id))];
  const bots = [...new Set(lines.filter((l) => l.who.type === "agent").map((l) => l.who.id))];
  const [p, a] = await Promise.all([
    people.length
      ? deps.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, people))
      : [],
    bots.length
      ? deps.db.select({ id: agents.id, name: agents.name }).from(agents).where(inArray(agents.id, bots))
      : [],
  ]);
  return new Map<string, string>([
    ...p.map((r) => [r.id, r.name || "someone"] as const),
    ...a.map((r) => [r.id, r.name] as const),
  ]);
}

// ─── Rooms ───────────────────────────────────────────────────────────────────

export type Room = typeof liveVoiceRooms.$inferSelect;

export interface LiveRoomView {
  id: string;
  channelId: string;
  hostUserId: string | null;
  agentIds: string[];
  /** What the call opens on: the host agent brings it up first. */
  topic: string | null;
  /** Who is in now (`phone`: from the phone app). */
  people: { userId: string; joinedAt: string; phone?: boolean }[];
  status: "live" | "ended";
  startedAt: string;
  endedAt: string | null;
  /** The latest lines (captions for who joins late). */
  lines: LiveRoomLine[];
  reportMessageId: string | null;
}

export const presentPeople = (room: Room, at: Date) =>
  room.people.filter((p) => !p.leftAt && at.getTime() - new Date(p.seenAt).getTime() < PERSON_GONE_MS);

const roomView = (room: Room, at: Date): LiveRoomView => ({
  id: room.id,
  channelId: room.channelId,
  hostUserId: room.hostUserId,
  agentIds: room.agentIds,
  topic: room.topic,
  people:
    room.status === "live"
      ? presentPeople(room, at).map((p) => ({
          userId: p.userId,
          joinedAt: p.joinedAt,
          ...(p.phone ? { phone: true } : {}),
        }))
      : [],
  status: room.status,
  startedAt: room.startedAt.toISOString(),
  endedAt: room.endedAt?.toISOString() ?? null,
  lines: room.lines.slice(-30),
  reportMessageId: room.reportMessageId,
});

async function liveRoom(deps: LiveVoiceDeps, orgId: string, roomId: string) {
  const [room] = await deps.db
    .select()
    .from(liveVoiceRooms)
    .where(and(eq(liveVoiceRooms.id, roomId), eq(liveVoiceRooms.orgId, orgId), eq(liveVoiceRooms.status, "live")));
  if (!room) throw new NotFoundError("This call has ended", "live_room.ended");
  return room;
}

/** Tells everyone in the room, and who reads its conversation (its "Entrar" banner), how the room is now. */
async function announce(deps: LiveVoiceDeps, room: Room, alsoChannel = false) {
  const whole = roomView(room, now(deps));
  // As many of the latest lines as one event carries; the join and the ping answer with them all.
  const spare = MAX_NOTIFY_BYTES - EVENT_AROUND_BYTES - jsonBytes({ ...whole, lines: [] });
  const latest = eventGroups([...whole.lines].reverse(), spare)[0] ?? [];
  const view = { ...whole, lines: latest.reverse() };
  const to = new Set(view.people.map((p) => p.userId));
  if (alsoChannel) {
    const members = await deps.db
      .select({ userId: channelMembers.userId })
      .from(channelMembers)
      .where(and(eq(channelMembers.channelId, room.channelId), eq(channelMembers.orgId, room.orgId)));
    for (const m of members) if (m.userId) to.add(m.userId);
  }
  for (const ev of room.people) if (room.status === "ended") to.add(ev.userId);
  await Promise.all(
    [...to].map((u) => publishUserEvent(deps.pubsub, room.orgId, u, { type: "live.room", room: view })),
  );
}

/**
 * Who runs the agents' voices: the host while they are in, unless they are on the phone and someone on the web or the
 * desktop app is in (a phone can't pass the agents' voices on to the others); else the first one in on a computer,
 * else the first one in.
 */
export function pickLiveHost(present: Pick<LiveRoomPerson, "userId" | "phone">[], host: string | null) {
  const current = present.find((p) => p.userId === host);
  const computer = present.find((p) => !p.phone);
  if (current && (!current.phone || !computer)) return current.userId;
  return (computer ?? present[0])?.userId ?? null;
}

/** Hands the room to the next person in when its host is gone; ends it when nobody is left. */
async function tidyRoom(deps: LiveVoiceDeps, room: Room): Promise<{ room: Room; changed: boolean }> {
  const at = now(deps);
  const present = presentPeople(room, at);
  if (!present.length) {
    const ended = await endRoom(deps, null, room.orgId, room.id, "empty");
    return { room: ended ?? room, changed: true };
  }
  const host = pickLiveHost(present, room.hostUserId);
  if (host === room.hostUserId) return { room, changed: false };
  const [next] = await deps.db
    .update(liveVoiceRooms)
    .set({ hostUserId: host })
    .where(eq(liveVoiceRooms.id, room.id))
    .returning();
  return { room: next ?? room, changed: true };
}

/** The live room of a conversation, for its banner; null when none. */
export async function channelLiveRoom(deps: LiveVoiceDeps, userId: string, orgId: string, channelId: string) {
  await requireChannelAccess(deps.db, userId, orgId, channelId);
  const [room] = await deps.db
    .select()
    .from(liveVoiceRooms)
    .where(
      and(eq(liveVoiceRooms.orgId, orgId), eq(liveVoiceRooms.channelId, channelId), eq(liveVoiceRooms.status, "live")),
    );
  if (!room) return null;
  const tidy = await tidyRoom(deps, room);
  if (tidy.changed) await announce(deps, tidy.room, true);
  return tidy.room.status === "live" ? roomView(tidy.room, now(deps)) : null;
}

/**
 * Gives every agent here that has no voice picked one of its own and keeps it (`agents.voice`): no two agents of the
 * workspace share one while there are voices left, and nobody's voice changes from one call to the next, whoever else
 * is on it. An agent keeps the voice it had unless a colleague already has it.
 */
export async function keepLiveVoices(deps: LiveVoiceDeps, orgId: string, agentIds: string[]) {
  if (!agentIds.length) return;
  const rows = await deps.db
    .select({ id: agents.id, voice: agents.voice })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), isNull(agents.deletedAt)));
  const used = new Set<string>(rows.flatMap((r) => (isLiveVoice(r.voice) ? [r.voice] : [])));
  for (const id of agentIds) {
    const row = rows.find((r) => r.id === id);
    if (!row || isLiveVoice(row.voice)) continue;
    const voice = liveVoiceChoices(id).find((v) => !used.has(v)) ?? liveVoiceFor(id);
    used.add(voice);
    await deps.db
      .update(agents)
      .set({ voice })
      .where(and(eq(agents.id, id), row.voice === null ? isNull(agents.voice) : eq(agents.voice, row.voice)));
  }
}

/**
 * Checks that this workspace can open an agent voice now: on the house voice, credits for at least a minute and room
 * under the monthly limit; on GPT-Live and Gemini Live, a key.
 */
async function assertRoomVoiceReady(deps: LiveVoiceDeps, orgId: string) {
  const engine = await liveVoiceEngineOf(deps, orgId);
  if (engine === "gemini") {
    await geminiKey(deps, orgId);
    return;
  }
  if (engine === "house") {
    const house = await houseHere(deps);
    if (!house) throw new ValidationError("This server has no house voice", "live_voice.no_house");
    const [perMinute, wallet, spent, [settings]] = await Promise.all([
      housePerMinute(deps),
      house.media.balance(orgId).catch(() => null),
      houseSpentThisMonth(deps, orgId),
      deps.db
        .select({ monthly: schema.organizationSettings.liveVoiceMonthlyCredits })
        .from(schema.organizationSettings)
        .where(eq(schema.organizationSettings.orgId, orgId)),
    ]);
    if (!wallet) throw new TooManyError("The credit wallet didn't answer. Try again.", "live_voice.unavailable");
    const monthLeft = settings?.monthly == null ? Number.POSITIVE_INFINITY : settings.monthly - spent;
    if (monthLeft < perMinute)
      throw new ValidationError("The house voice reached this month's limit here", "live_voice.month_limit");
    if (wallet.balance < perMinute)
      throw new ValidationError(
        `Not enough credits: a minute costs ${perMinute} and the workspace has ${wallet.balance}`,
        "live_voice.no_credits",
      );
    return;
  }
  const payer = await openKey(deps, orgId);
  if (payer.paidBy === "wallet") await gptLiveWalletSeconds(deps, orgId, payer.wallet, Number.POSITIVE_INFINITY);
}

/** Starts the conversation's room, or joins it when one is live (its agents stay as they are). */
export async function joinLiveRoom(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  channelId: string,
  input: { agentIds: string[]; topic?: string | null; language?: string | null; phone?: boolean },
) {
  const { membership } = await requireChannelAccess(deps.db, userId, orgId, channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  // Person-to-person voice rooms (`agentIds: []`) are allowed in any conversation; adding AI agents to a call
  // requires an active agent in the conversation and valid agent IDs (never people).
  if (input.agentIds.length > 0) {
    if (input.agentIds.some((id) => !UUID_RE.test(id)))
      throw new ValidationError("Only agents can be added as AI participants on a call", "live_room.not_agent");
    if (!(await channelHasAgent(deps.db, orgId, channelId)))
      throw new ValidationError("This conversation has no agents to add to the call", "live_room.no_agents");
    const uniqueIds = [...new Set(input.agentIds)];
    const existingAgents = await deps.db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.orgId, orgId),
          inArray(agents.id, uniqueIds),
          isNull(agents.archivedAt),
          isNull(agents.deletedAt),
        ),
      );
    if (existingAgents.length !== uniqueIds.length)
      throw new ValidationError("Only agents can be added as AI participants on a call", "live_room.not_agent");
  }
  const at = now(deps);
  const iso = at.toISOString();
  const existing = await channelLiveRoom(deps, userId, orgId, channelId);
  let room: Room | undefined;
  let created = false;
  if (!existing) {
    // A call with agents is led by the team's right hand (ADR 0137): always on it, first (it opens and moderates).
    const lead = input.agentIds.length ? await rightHandId(deps.db, orgId).catch(() => null) : null;
    const wanted = [...new Set(lead ? [lead, ...input.agentIds] : input.agentIds)].slice(0, LIVE_ROOM_MAX_AGENTS);
    const talkable = (await talkableAgents(deps, userId, orgId, channelId, wanted)).sort(
      (a, b) => wanted.indexOf(a.id) - wanted.indexOf(b.id),
    );
    if (talkable.length) {
      await assertRoomVoiceReady(deps, orgId);
      for (const agent of talkable) await assertLiveVoiceAllowed(deps.db, orgId, agent, userId);
    }
    await keepLiveVoices(
      deps,
      orgId,
      talkable.map((a) => a.id),
    );
    [room] = await deps.db
      .insert(liveVoiceRooms)
      .values({
        orgId,
        channelId,
        hostUserId: userId,
        agentIds: talkable.map((a) => a.id),
        topic: input.topic?.trim().slice(0, 500) || null,
        people: [{ userId, joinedAt: iso, seenAt: iso, leftAt: null, ...(input.phone ? { phone: true } : {}) }],
        startedAt: at,
      })
      .onConflictDoNothing()
      .returning();
    created = Boolean(room);
  }
  if (!room) {
    const current = existing ?? (await channelLiveRoom(deps, userId, orgId, channelId));
    if (!current) throw new ConflictError("The call ended. Start it again.", "live_room.ended");
    room = (await tidyRoom(deps, await touchPerson(deps, current.id, userId, iso, true, input.phone))).room;
  }
  await announce(deps, room, true);
  // A call started in a DM between people rings the other person automatically (push + live.ring).
  if (created) {
    const [ch] = await deps.db
      .select({ kind: schema.channels.kind })
      .from(schema.channels)
      .where(and(eq(schema.channels.id, channelId), eq(schema.channels.orgId, orgId)));
    if (ch?.kind === "dm") {
      const dmPeers = await deps.db
        .select({ userId: channelMembers.userId })
        .from(channelMembers)
        .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.orgId, orgId)));
      const otherIds = dmPeers.flatMap((m) => (m.userId && m.userId !== userId ? [m.userId] : []));
      if (otherIds.length)
        await inviteToLiveRoom(deps, userId, orgId, room.id, {
          userIds: otherIds,
          language: input.language,
        }).catch(() => null);
    }
  }
  return roomView(room, at);
}

/**
 * Brings agents into an ongoing voice room (ADR doug-0006): only those the caller may talk to here (`canTalkTo` /
 * audience rules), up to `LIVE_ROOM_MAX_AGENTS`, with live voice enabled and billing/limits checked
 * (`assertLiveVoiceAllowed`). Announces the room so the elected host (`pickLiveHost`) opens their voices.
 */
export async function addAgentsToLiveRoom(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  roomId: string,
  input: { agentIds: string[] },
): Promise<LiveRoomView> {
  const room = await requireInRoom(deps, userId, orgId, roomId);
  const { membership } = await requireChannelAccess(deps.db, userId, orgId, room.channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  const requested = [...new Set(input.agentIds)];
  if (!requested.length) return roomView(room, now(deps));
  const fresh = requested.filter((id) => !room.agentIds.includes(id));
  if (!fresh.length) return roomView(room, now(deps));
  await assertRoomVoiceReady(deps, orgId);
  const talkable = (await talkableAgents(deps, userId, orgId, room.channelId, fresh)).sort(
    (a, b) => fresh.indexOf(a.id) - fresh.indexOf(b.id),
  );
  if (!talkable.length) throw new ForbiddenError("You can't talk to these agents here", "live_voice.agent_forbidden");
  if (room.agentIds.length + talkable.length > LIVE_ROOM_MAX_AGENTS)
    throw new ValidationError(`A call can have at most ${LIVE_ROOM_MAX_AGENTS} agents`, "live_room.too_many_agents");
  for (const agent of talkable) await assertLiveVoiceAllowed(deps.db, orgId, agent, userId);
  const addedIds = talkable.map((a) => a.id);
  await keepLiveVoices(deps, orgId, addedIds);
  const nextIds = [...room.agentIds, ...addedIds];
  const [updated] = await deps.db
    .update(liveVoiceRooms)
    .set({ agentIds: nextIds })
    .where(and(eq(liveVoiceRooms.id, room.id), eq(liveVoiceRooms.status, "live")))
    .returning();
  if (!updated) throw new NotFoundError("This call has ended", "live_room.ended");
  const tidy = await tidyRoom(deps, updated);
  await announce(deps, tidy.room, true);
  return roomView(tidy.room, now(deps));
}

/** Removes an agent from an ongoing voice room: the host closes its voice and everyone drops its tile. */
export async function removeAgentFromLiveRoom(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  roomId: string,
  agentId: string,
): Promise<LiveRoomView> {
  const room = await requireInRoom(deps, userId, orgId, roomId);
  const { membership } = await requireChannelAccess(deps.db, userId, orgId, room.channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  if (!room.agentIds.includes(agentId)) return roomView(room, now(deps));
  const nextIds = room.agentIds.filter((id) => id !== agentId);
  const [updated] = await deps.db
    .update(liveVoiceRooms)
    .set({ agentIds: nextIds })
    .where(and(eq(liveVoiceRooms.id, room.id), eq(liveVoiceRooms.status, "live")))
    .returning();
  if (!updated) throw new NotFoundError("This call has ended", "live_room.ended");
  const tidy = await tidyRoom(deps, updated);
  await announce(deps, tidy.room, true);
  return roomView(tidy.room, now(deps));
}

/** Marks a person in (`join`) or alive; returns the room as it is after. */
async function touchPerson(
  deps: LiveVoiceDeps,
  roomId: string,
  userId: string,
  iso: string,
  join: boolean,
  phone?: boolean,
) {
  const [room] = await deps.db.select().from(liveVoiceRooms).where(eq(liveVoiceRooms.id, roomId));
  if (room?.status !== "live") throw new NotFoundError("This call has ended", "live_room.ended");
  const mine = room.people.find((p) => p.userId === userId);
  if (!join && (!mine || mine.leftAt)) throw new NotFoundError("You're not in this call", "live_room.not_in");
  // Joining says where from again (the same person may come back on another device); a ping keeps it.
  const device = join ? (phone ? { phone: true } : { phone: undefined }) : {};
  const people: LiveRoomPerson[] = mine
    ? room.people.map((p) =>
        p.userId === userId ? { ...p, ...device, seenAt: iso, leftAt: null, joinedAt: p.leftAt ? iso : p.joinedAt } : p,
      )
    : [...room.people, { userId, joinedAt: iso, seenAt: iso, leftAt: null, ...(phone ? { phone: true } : {}) }];
  const [next] = await deps.db.update(liveVoiceRooms).set({ people }).where(eq(liveVoiceRooms.id, roomId)).returning();
  return next ?? room;
}

/** "I'm still here", every 20 seconds or so; it also hands the room over or ends it for who left without saying. */
export async function pingLiveRoom(deps: LiveVoiceDeps, userId: string, orgId: string, roomId: string) {
  const before = await liveRoom(deps, orgId, roomId);
  const at = now(deps);
  const beforeIds = presentPeople(before, at)
    .map((p) => p.userId)
    .sort()
    .join(",");
  const room = await touchPerson(deps, roomId, userId, at.toISOString(), false);
  const tidy = await tidyRoom(deps, room);
  const afterIds = presentPeople(tidy.room, at)
    .map((p) => p.userId)
    .sort()
    .join(",");
  if (tidy.changed || afterIds !== beforeIds) await announce(deps, tidy.room);
  return roomView(tidy.room, at);
}

/** People one call may ring at once. */
export const LIVE_ROOM_MAX_INVITES = 10;

/**
 * Someone on the call calls a person in: one who can't see the conversation is added to it (when the caller may add
 * people there), a message there mentions them (their inbox, phone and browsers, through the mention's notification),
 * and their open apps ring (`live.ring`) with a way in. Returns who was called and who couldn't be.
 */
export async function inviteToLiveRoom(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  roomId: string,
  input: { userIds: string[]; language?: string | null },
) {
  const room = await liveRoom(deps, orgId, roomId);
  if (room.status !== "live") throw new NotFoundError("This call has ended", "live_room.ended");
  await requireChannelAccess(deps.db, userId, orgId, room.channelId);
  const wanted = [...new Set(input.userIds)].filter((id) => id !== userId).slice(0, LIVE_ROOM_MAX_INVITES);
  if (!wanted.length) return { invited: [] as string[], refused: [] as string[] };
  const members = await deps.db
    .select({ userId: schema.organizationMembers.userId, handle: schema.organizationMembers.handle })
    .from(schema.organizationMembers)
    .where(and(eq(schema.organizationMembers.orgId, orgId), inArray(schema.organizationMembers.userId, wanted)));
  const invited: { userId: string; handle: string | null }[] = [];
  const refused: string[] = wanted.filter((id) => !members.some((m) => m.userId === id));
  for (const m of members) {
    const sees = await requireChannelAccess(deps.db, m.userId, orgId, room.channelId).then(
      () => true,
      () => false,
    );
    const added =
      sees ||
      (await addChannelMember(
        deps.db,
        userId,
        orgId,
        room.channelId,
        { userId: m.userId },
        { pubsub: deps.pubsub },
      ).then(
        () => true,
        () => false,
      ));
    if (added) invited.push(m);
    else refused.push(m.userId);
  }
  if (!invited.length) return { invited: [], refused };
  const pt = (input.language ?? "pt").toLowerCase().startsWith("pt");
  const tags = invited
    .map((m) => (m.handle ? `@${m.handle}` : null))
    .filter(Boolean)
    .join(" ");
  const [ch] = await deps.db
    .select({ kind: schema.channels.kind })
    .from(schema.channels)
    .where(and(eq(schema.channels.id, room.channelId), eq(schema.channels.orgId, orgId)));
  if ((tags || ch?.kind === "dm") && deps.postMessage) {
    const prefix = tags ? `${tags} ` : "";
    await deps
      .postMessage(
        userId,
        orgId,
        room.channelId,
        pt
          ? `${prefix}te chamei pra chamada de voz aqui. Toque em Entrar no topo da conversa.`
          : `${prefix}I'm calling you into the voice call here. Tap Join at the top of the conversation.`,
        { liveInvite: { roomId: room.id } },
      )
      .catch(() => null);
  }
  const by = await personName(deps, userId);
  const channel = await channelName(deps, room.channelId);
  for (const m of invited)
    await publishUserEvent(deps.pubsub, orgId, m.userId, {
      type: "live.ring",
      roomId: room.id,
      channelId: room.channelId,
      channelName: channel,
      byUserId: userId,
      byName: by,
    });
  return { invited: invited.map((m) => m.userId), refused };
}

export async function leaveLiveRoom(deps: LiveVoiceDeps, userId: string, orgId: string, roomId: string) {
  const room = await liveRoom(deps, orgId, roomId);
  const iso = now(deps).toISOString();
  const people = room.people.map((p) => (p.userId === userId ? { ...p, leftAt: iso } : p));
  const [left] = await deps.db.update(liveVoiceRooms).set({ people }).where(eq(liveVoiceRooms.id, roomId)).returning();
  if (!left) return;
  const tidy = await tidyRoom(deps, left);
  if (tidy.room.status === "live") await announce(deps, tidy.room, true);
}

export async function requireInRoom(deps: LiveVoiceDeps, userId: string, orgId: string, roomId: string) {
  const room = await liveRoom(deps, orgId, roomId);
  if (!presentPeople(room, now(deps)).some((p) => p.userId === userId))
    throw new ForbiddenError("You're not in this call", "live_room.not_in");
  return room;
}

/** WebRTC's offers, answers and candidates between two people in the room, passed on as they are. */
export async function relayLiveSignal(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  roomId: string,
  to: string,
  data: unknown,
) {
  const room = await requireInRoom(deps, userId, orgId, roomId);
  if (!presentPeople(room, now(deps)).some((p) => p.userId === to)) throw new NotFoundError("Not in this call");
  await publishUserEvent(deps.pubsub, orgId, to, { type: "live.signal", roomId, from: userId, data });
}

/**
 * Work asked for on a call (ADR doug-0006 §10): an agent on the room delegated ("já vejo"), and what was asked goes to
 * the conversation as the host's message mentioning it, marked as said on the call (`meta.via`), so the agent works on
 * it with its tools like on any message while the call goes on. Its answer, once it comes, goes to the host's app
 * (`live.answer`), which gives it the word at the next pause to tell it; everyone on the call sees it working
 * (`live.working`).
 */
export async function askFromLiveRoom(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  roomId: string,
  input: { agentId: string; ask: string; delegationId: string },
): Promise<{ askId: string }> {
  const room = await requireInRoom(deps, userId, orgId, roomId);
  if (room.hostUserId !== userId)
    throw new ForbiddenError("Only the room's host runs its agents", "live_voice.not_host");
  if (!room.agentIds.includes(input.agentId)) throw new NotFoundError("Agent not in this room");
  const [agent] = await talkableAgents(deps, userId, orgId, room.channelId, [input.agentId]);
  if (!agent) throw new NotFoundError("Agent not found");
  // Wired by the server (`postPersonMessage`); missing only in a misconfigured build.
  if (!deps.postMessage) throw new Error("live voice: postMessage is not wired");
  const since = new Date(Date.now() - 1000);
  const mention = `@${agent.handle} `;
  const body = `${mention}${askThatFits(input.ask.trim(), MAX_MESSAGE_LENGTH - mention.length)}`;
  const posted = await deps.postMessage(userId, orgId, room.channelId, body, { via: "call", liveRoomId: room.id });
  const tell = (event: { type: string; [key: string]: unknown }) =>
    Promise.all(
      presentPeople(room, now(deps)).map((p) =>
        publishUserEvent(deps.pubsub, orgId, p.userId, { roomId: room.id, agentId: agent.id, ...event }),
      ),
    ).catch(() => {});
  void tell({ type: "live.working", on: true });
  void (async () => {
    const answer = await agentAnswer(
      deps,
      { orgId, userId, channelId: room.channelId, agentId: agent.id },
      posted.id,
      since,
      () => {},
    ).catch(() => null);
    await tell({ type: "live.working", on: false });
    await publishUserEvent(deps.pubsub, orgId, room.hostUserId ?? userId, {
      type: "live.answer",
      roomId: room.id,
      agentId: agent.id,
      delegationId: input.delegationId,
      text: answer ? spokenDelegationReply(answer) : null,
    });
  })();
  return { askId: posted.id };
}

/** What was said: a person's own words, or (from the host) the agents'. Kept for the notes and shown to the others. */
export async function addLiveLines(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  roomId: string,
  input: { who: { type: "person" | "agent"; id: string }; text: string }[],
) {
  const room = await requireInRoom(deps, userId, orgId, roomId);
  const at = now(deps).toISOString();
  const lines: LiveRoomLine[] = input
    .filter((l) =>
      l.who.type === "person" ? l.who.id === userId : room.hostUserId === userId && room.agentIds.includes(l.who.id),
    )
    .flatMap((l) => splitSaid(l.text, LIVE_LINE_CHARS).map((text) => ({ at, who: l.who, text })));
  if (!lines.length) return;
  // Appended in the database, so two apps writing at once lose nothing. Past the cap, the oldest of the middle goes.
  const all = sql`(${liveVoiceRooms.lines} || ${JSON.stringify(lines)}::jsonb)`;
  const head = `$[0 to ${ROOM_HEAD_LINES - 1}]`;
  const latest = `$[last - ${LIVE_ROOM_MAX_LINES - ROOM_HEAD_LINES - 1} to last]`;
  await deps.db
    .update(liveVoiceRooms)
    .set({
      lines: sql`case when jsonb_array_length(${all}) > ${LIVE_ROOM_MAX_LINES}
        then jsonb_path_query_array(${all}, ${head}::jsonpath) || jsonb_path_query_array(${all}, ${latest}::jsonpath)
        else ${all} end`,
    })
    .where(eq(liveVoiceRooms.id, roomId));
  const others = presentPeople(room, now(deps)).filter((p) => p.userId !== userId);
  // Long speech goes in several events, one after the other, so they arrive in the order said.
  for (const group of eventGroups(lines, MAX_NOTIFY_BYTES - EVENT_AROUND_BYTES))
    await Promise.all(
      others.map((p) => publishUserEvent(deps.pubsub, orgId, p.userId, { type: "live.lines", roomId, lines: group })),
    );
}

/** Who has the word now (an agent, or null: the people). Anyone in may give it; the host's app applies it. */
export async function setLiveFloor(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  roomId: string,
  holder: string | null,
  reason: string,
) {
  const room = await requireInRoom(deps, userId, orgId, roomId);
  if (holder && !room.agentIds.includes(holder)) throw new NotFoundError("Agent not in this call");
  await Promise.all(
    presentPeople(room, now(deps)).map((p) =>
      publishUserEvent(deps.pubsub, orgId, p.userId, { type: "live.floor", roomId, holder, by: userId, reason }),
    ),
  );
}

/**
 * When the small model is asked who speaks: after a person spoke to nobody by name (`person`), after an agent finished
 * (`after`: does a colleague build on it?), or while an agent talks (`during`: does a colleague jump in now?).
 */
export interface LiveSpeakerAsk {
  moment?: "person" | "after" | "during";
  /** The agent talking now and its words so far (`during`), or the one that just finished (`after`). */
  speaking?: { agentId: string; text?: string } | null;
  /** Agents that may not take the word now (the room's limits, kept by the host's app). */
  skip?: string[];
}

/**
 * Who speaks next, and when: a judgment, so the workspace's small model makes it. After a person: with several people
 * it answers "none" unless they clearly wait for the AI side, which keeps agents from talking over a conversation
 * between people; with one person everything said is for the agents, so it only picks who fits best (the host's app
 * falls back to an agent when it can't say). Among agents it is a lively meeting: a colleague builds on what was said,
 * pushes back or adds their role's angle, now and then cutting in (`when: "now"`); "none" when nothing real would be
 * added. The host's app keeps the limits, so this never runs away.
 */
export async function pickLiveSpeaker(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  roomId: string,
  ask: LiveSpeakerAsk = {},
): Promise<{ agentId: string | null; when: "now" | "after" | null }> {
  const none = { agentId: null, when: null } as const;
  const room = await requireInRoom(deps, userId, orgId, roomId);
  if (room.hostUserId !== userId || !deps.pickWithSmallModel || !room.agentIds.length) return none;
  const moment = ask.moment ?? "person";
  const speaker = ask.speaking?.agentId ?? null;
  const roster = (
    await deps.db
      .select({ id: agents.id, name: agents.name, handle: agents.handle, role: agents.role })
      .from(agents)
      .where(inArray(agents.id, room.agentIds))
  ).filter((a) => moment === "person" || (a.id !== speaker && !ask.skip?.includes(a.id)));
  if (!roster.length) return none;
  const recent = await linesAsChat(deps, room.lines.slice(-14));
  const [speakerRow] = speaker
    ? await deps.db.select({ name: agents.name }).from(agents).where(eq(agents.id, speaker))
    : [];
  const now = moment === "during" && ask.speaking?.text?.trim() ? ask.speaking.text.trim().slice(-1200) : "";
  if (!recent.length && !now) return none;
  const lead = room.agentIds.length > 1 ? room.agentIds[0] : null;
  const roles = `Agents who may speak:\n${roster
    .map((a) => `- ${a.handle}: ${a.name}${a.role ? `, ${a.role}` : ""}${a.id === lead ? " (leads the meeting)" : ""}`)
    .join("\n")}`;
  const meeting =
    "It is a lively meeting, like a real one: colleagues build on each other's ideas, push back when they disagree and bring their own role's angle. Pick an agent only when they would add something real: never to agree, thank, repeat or summarize. Spread the word: prefer an agent who has said little.";
  const system = (
    moment === "during"
      ? [
          `You moderate a live voice call between people and AI agents. ${speakerRow?.name ?? "An agent"} is talking right now. Decide whether another agent should jump in.`,
          'Answer only JSON: {"speaker": "<handle>", "when": "now"} to cut in right away, {"speaker": "<handle>", "when": "after"} to speak as soon as they finish, or {"speaker": "none"}.',
          meeting,
          '"now" only for something that can\'t wait: a clear disagreement, a wrong fact, or an idea sparked by the very sentence just said. Cutting in is occasional; "after" is the usual way. When in doubt, "none".',
          roles,
        ]
      : moment === "after"
        ? [
            `You moderate a live voice call between people and AI agents. ${speakerRow?.name ?? "An agent"} just finished talking. Decide whether another agent should speak next, before the people answer.`,
            'Answer only JSON: {"speaker": "<handle>"} or {"speaker": "none"}.',
            meeting,
            "Everyone on the team takes part: usually one colleague who hasn't spoken on this yet should add their angle, push back or build on it. Prefer a colleague over the one who leads the meeting.",
            'Answer "none" only when the agent asked the people a direct question or handed the decision to them (they answer first), or when every colleague already spoke on it.',
            roles,
          ]
        : room.people.length <= 1
          ? [
              "You moderate a live voice call between one person and AI agents. Everything the person says is for the agents: pick the one agent that should answer now.",
              'Answer only JSON: {"speaker": "<handle>"}.',
              "Pick the agent whose role fits what was just said best; for a greeting, small talk or a general question, the agent that spoke last, or the one leading the team.",
              roles,
            ]
          : [
              "You moderate a live voice call between people and AI agents. Decide whether one agent should speak next, and which.",
              'Answer only JSON: {"speaker": "<handle>"} or {"speaker": "none"}.',
              "Pick an agent only when the last thing said is clearly waiting for an answer from the AI side: a question or request to the group that fits an agent's role, or a direct follow-up to what an agent just said.",
              'Answer "none" when people are talking to each other, thinking aloud, or when an agent just spoke and nobody asked it anything. When in doubt, "none".',
              roles,
            ]
  ).join("\n");
  const prompt = [
    recent.length ? `The call, latest last:\n${recent.map((l) => `${l.author}: ${l.text}`).join("\n")}` : "",
    now ? `${speakerRow?.name ?? "The agent"}, saying now: ${now}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const text = await deps.pickWithSmallModel(orgId, system, prompt).catch(() => null);
  const handle = text ? /"speaker"\s*:\s*"([^"]+)"/.exec(text)?.[1]?.replace(/^@/, "").toLowerCase() : null;
  const agentId = roster.find((a) => a.handle === handle)?.id ?? null;
  if (!agentId) return none;
  const when = moment === "during" && text && /"when"\s*:\s*"now"/.test(text) ? "now" : "after";
  return { agentId, when };
}

/** Ends the call for everyone and leaves its notes in the conversation, for the team's right hand to report on. */
export async function endRoom(
  deps: LiveVoiceDeps,
  userId: string | null,
  orgId: string,
  roomId: string,
  reason: "ended" | "empty",
): Promise<Room | null> {
  const at = now(deps);
  const [room] = await deps.db
    .update(liveVoiceRooms)
    .set({ status: "ended", endedAt: at })
    .where(and(eq(liveVoiceRooms.id, roomId), eq(liveVoiceRooms.orgId, orgId), eq(liveVoiceRooms.status, "live")))
    .returning();
  if (!room) return null;
  await announce(deps, room, true);
  const author = userId ?? room.hostUserId ?? room.people.at(-1)?.userId ?? null;
  if (!author || !deps.postMessage || room.lines.length < 2) return room;
  try {
    const notes = await notesMessage(deps, room, author, at);
    const posted = await deps.postMessage(
      author,
      orgId,
      room.channelId,
      notes.body,
      { liveRoom: { id: room.id, endedBy: reason } },
      notes.attachments,
    );
    const [done] = await deps.db
      .update(liveVoiceRooms)
      .set({ reportMessageId: posted.id })
      .where(eq(liveVoiceRooms.id, room.id))
      .returning();
    return done ?? room;
  } catch (error) {
    // The lines stay on the room's row.
    deps.log?.warn("live voice: a room's notes couldn't be posted", {
      roomId: room.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return room;
  }
}

export async function endLiveRoom(deps: LiveVoiceDeps, userId: string, orgId: string, roomId: string) {
  await requireInRoom(deps, userId, orgId, roomId);
  const room = await endRoom(deps, userId, orgId, roomId, "ended");
  return room ? roomView(room, now(deps)) : null;
}

/** A transcript file's moment, in its title (`2026-12-03 14:05 UTC`) and in its name. */
function stamp(at: Date) {
  const iso = at.toISOString();
  return {
    title: `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`,
    file: `${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`,
  };
}

/** The notes: who was on, how long, every line; asking the right hand for the report when the workspace has one. */
async function notesMessage(deps: LiveVoiceDeps, room: Room, author: string, at: Date) {
  const names = await whoNames(deps, [
    ...room.lines,
    ...room.people.map((p) => ({ who: { type: "person" as const, id: p.userId } })),
    ...room.agentIds.map((id) => ({ who: { type: "agent" as const, id } })),
  ]);
  const minutes = Math.max(1, Math.round((at.getTime() - room.startedAt.getTime()) / 60_000));
  const people = [...new Set(room.people.map((p) => names.get(p.userId) ?? "someone"))];
  const bots = room.agentIds.map((id) => names.get(id) ?? "agent");
  // The right hand writes the report; a workspace without one gets it from the call's first agent.
  const lead = (await rightHandId(deps.db, room.orgId).catch(() => null)) ?? room.agentIds[0] ?? null;
  const [boss] = lead ? await deps.db.select({ handle: agents.handle }).from(agents).where(eq(agents.id, lead)) : [];
  // Each line once, merged when the same voice goes on.
  const merged: { who: string | null; text: string }[] = [];
  // A room that reached its cap loses lines after its beginning: the notes say where.
  const gapAt = room.lines.length >= LIVE_ROOM_MAX_LINES ? ROOM_HEAD_LINES : -1;
  for (const [i, l] of room.lines.entries()) {
    if (i === gapAt)
      merged.push({
        who: null,
        text: "[… a reunião chegou ao máximo de falas guardadas: aqui pode faltar um trecho …]",
      });
    const who = names.get(l.who.id) ?? "someone";
    const last = merged.at(-1);
    if (last && last.who === who) last.text = `${last.text} ${l.text}`;
    else merged.push({ who, text: l.text });
  }
  const ask = boss
    ? `@${boss.handle} a reunião de voz terminou. Mande o resumo: o que falamos, o que foi decidido, os próximos passos daqui pra frente com responsável e prazo, e o que ficou em aberto.`
    : "Notas da reunião de voz.";
  const when = stamp(room.startedAt);
  return transcriptMessage(deps, {
    orgId: room.orgId,
    userId: author,
    channelId: room.channelId,
    ask,
    header: `**Reunião de voz** · ${minutes} min · ${[...people, ...bots].join(", ")}`,
    turns: merged.map((l) => (l.who === null ? l.text : `**${l.who}:** ${l.text}`)),
    readerAgentId: boss ? lead : null,
    title: `Transcrição da reunião de voz · ${when.title}`,
    fileName: `transcricao-reuniao-${when.file}`,
  });
}

// ─── A call with one agent ───────────────────────────────────────────────────

/** Whose call it is and where its asks go: the agent's conversation with the person. */
interface AgentBrain {
  orgId: string;
  userId: string;
  channelId: string;
  agentId: string;
  /** The person's zone, for the voice's clock. */
  zone?: string;
}

type LiveServerEvent = {
  type?: string;
  delta?: string;
  delegation?: { id?: string; target?: string; request?: string };
};

/**
 * The agent behind its voice (ADR doug-0006, live voice call): when GPT-Live delegates, what the person said
 * since the last ask becomes their message in the agent's conversation, marked as said on a call (`meta.via`), so the
 * agent works on it like any other, with its tools, and the chat shows it. Its answer goes back to the voice to be
 * told. All of it on the server's sideband: the app only carries the audio.
 */
function agentCall(deps: LiveVoiceDeps, sessionId: string, brain: AgentBrain, send: (event: object) => void) {
  // What the person said since the last ask, a piece per turn of theirs (`askOf` takes the latest).
  let heard: string[] = [];
  let saidSince = "";
  // The whole call, turn by turn, for its summary: nothing of it is dropped (a session lasts an hour at most).
  const said: CallLine[] = [];
  const add = (who: CallLine["who"], delta: string) => {
    const last = said.at(-1);
    if (last && last.who === who) last.text += delta;
    else said.push({ who, text: delta });
  };
  let lastActivity = Date.now();
  let lastHeardAt = 0;
  let clockAt = Date.now();
  let spoke = false;
  const pending = new Set<string>();
  // How long each step took, in numbers only (`timings`).
  const replyMs: number[] = [];
  const delegations: { ask: number; answer: number }[] = [];
  let waitingReply = false;

  const askAgent = async (delegationId: string, request: string) => {
    const began = Date.now();
    // GPT-Live's last words of the ask arrive just after the delegation: until they stop coming, 0.7 s at most. The
    // house voice says itself what was asked: nothing to wait for.
    if (!request)
      while (Date.now() - began < ASK_WAIT_MS && Date.now() - Math.max(lastHeardAt, began) < ASK_QUIET_MS)
        await new Promise((done) => setTimeout(done, 50));
    const ask = askOf(heard) || request;
    heard = [];
    saidSince = "";
    if (!ask) {
      send({
        type: "session.instructions.append",
        delegation_id: delegationId,
        content: "You didn't catch what to do. Ask the person to say it again.",
      });
      return;
    }
    if (!deps.postMessage) return;
    const since = new Date(Date.now() - 1000);
    const posted = await deps.postMessage(brain.userId, brain.orgId, brain.channelId, askThatFits(ask), {
      via: "call",
      liveSessionId: sessionId,
    });
    const asked = Date.now();
    const answer = await agentAnswer(deps, brain, posted.id, since, () =>
      send({ type: "session.thinking.append", delegation_id: delegationId, content: "Still working on it." }),
    );
    delegations.push({ ask: asked - began, answer: Date.now() - asked });
    send({
      type: "session.commentary.append",
      delegation_id: delegationId,
      content: answer
        ? spokenDelegationReply(answer)
        : "This is taking longer. It will be in our chat as soon as it's done.",
    });
  };

  return {
    idleFor: () => Date.now() - lastActivity,
    lines: () => said.map((l) => ({ ...l, text: l.text.trim() })).filter((l) => l.text),
    /** Nobody spoke yet: GPT-Live may wait for a sound before its first words. */
    untouched: () => !spoke && !lastHeardAt,
    /** Tells the voice the time, quietly, every few minutes. */
    tellTime() {
      if (!brain.zone || Date.now() - clockAt < CLOCK_EVERY_MS) return;
      clockAt = Date.now();
      send({
        type: "session.thinking.append",
        delegation_id: null,
        content: `The time now: ${clockText(now(deps), brain.zone)}.`,
      });
    },
    /** The call's steps, in numbers: the person's last word to the voice's first, and each delegation's. */
    timings: () => ({ replyMs: [...replyMs], delegations: [...delegations] }),
    event(e: LiveServerEvent) {
      if (e.type === "session.input_transcript.delta" && e.delta) {
        // A turn of its own after the voice really answered (a short "uhum" while they talk is not an answer).
        const last = heard.at(-1);
        if (last === undefined || (saidSince.trim() && (/[.?!…]\s*$/.test(last) || saidSince.trim().length >= 20)))
          heard = [...heard, e.delta].slice(-MAX_HEARD_TURNS);
        else heard[heard.length - 1] = last + e.delta;
        saidSince = "";
        add("person", e.delta);
        lastActivity = Date.now();
        lastHeardAt = Date.now();
        waitingReply = true;
      }
      if (e.type === "session.output_transcript.delta") {
        if (e.delta) {
          add("agent", e.delta);
          saidSince += e.delta;
          spoke = true;
          if (waitingReply) replyMs.push(Date.now() - lastHeardAt);
          waitingReply = false;
        }
        lastActivity = Date.now();
      }
      const id = e.delegation?.id;
      if (e.type !== "session.delegation.created" || !id || e.delegation?.target === "responses" || pending.has(id))
        return;
      pending.add(id);
      void askAgent(id, e.delegation?.request ?? "")
        .catch(() =>
          send({
            type: "session.commentary.append",
            delegation_id: id,
            content: "Something went wrong on my side. Say it again, please.",
          }),
        )
        .finally(() => pending.delete(id));
    },
  };
}

/** How long a delegation waits for the ask's last words: until they stop coming, up to the limit. */
const ASK_QUIET_MS = 300;
const ASK_WAIT_MS = 700;
/** The voice's clock: a quiet note this often. */
const CLOCK_EVERY_MS = 5 * 60_000;
/** A GPT-Live call that nobody opened by then: the agent is asked to greet (as on a room). */
const GREET_NUDGE_MS = 2500;
const MAX_HEARD_TURNS = 6;

/**
 * What to ask the agent: the person's latest turn, not the questions the voice already answered. A short one ("isso",
 * "e a de ontem?") goes with the turn before it, which says what it is about.
 */
export function askOf(turns: string[]): string {
  const said = turns.map((t) => t.trim()).filter(Boolean);
  const last = said.at(-1) ?? "";
  return last.length < 24 && said.length > 1 ? `${said.at(-2)} ${last}` : last;
}

/** A call's speed, in numbers only, for the server's log (never what was said). */
function logTimings(
  deps: LiveVoiceDeps,
  sessionId: string,
  engine: LiveVoiceEngine,
  t: { replyMs: number[]; delegations: { ask: number; answer: number }[] },
) {
  if (t.replyMs.length || t.delegations.length) deps.log?.info("live voice: call timings", { sessionId, engine, ...t });
}

interface CallLine {
  who: "person" | "agent";
  text: string;
}

/**
 * After a call with one agent, always: what was said goes to the conversation as the person's message, asking the agent
 * for the summary (what was talked about, what was decided, the next steps), so the agent writes it with what it knows
 * and the work it did during the call. Nothing when the call had no conversation.
 */
export async function postCallSummary(
  deps: LiveVoiceDeps,
  brain: AgentBrain,
  sessionId: string,
  lines: CallLine[],
  startedAt: number,
) {
  if (!deps.postMessage || !lines.some((l) => l.who === "person") || !lines.some((l) => l.who === "agent")) return;
  const [agent] = await deps.db
    .select({ name: agents.name, handle: agents.handle })
    .from(agents)
    .where(eq(agents.id, brain.agentId));
  if (!agent) return;
  const person = await personName(deps, brain.userId);
  const minutes = Math.max(1, Math.round((Date.now() - startedAt) / 60_000));
  const when = stamp(new Date(startedAt));
  const notes = await transcriptMessage(deps, {
    orgId: brain.orgId,
    userId: brain.userId,
    channelId: brain.channelId,
    ask: `@${agent.handle} a ligação terminou. Mande o resumo: o que falamos, o que decidimos e os próximos passos daqui pra frente (com responsável e prazo quando houver).`,
    header: `**Ligação** · ${minutes} min · ${person}, ${agent.name}`,
    turns: lines.map((l) => `**${l.who === "agent" ? agent.name : person}:** ${l.text}`),
    readerAgentId: brain.agentId,
    title: `Transcrição da ligação com ${agent.name} · ${when.title}`,
    fileName: `transcricao-ligacao-${when.file}`,
  });
  await deps.postMessage(
    brain.userId,
    brain.orgId,
    brain.channelId,
    notes.body,
    { via: "call", liveSessionId: sessionId, callSummary: true },
    notes.attachments,
  );
}

/**
 * The agent's answer to a message: its messages in the conversation after it, as soon as the run they come from ended
 * (a message that joined a run already going: once they stop coming for a moment). Null when none came in time. `waiting` runs now and then while it works.
 */
export async function agentAnswer(
  deps: LiveVoiceDeps,
  brain: AgentBrain,
  messageId: string,
  since: Date,
  waiting: () => void,
): Promise<AgentReplyMessage[] | null> {
  const started = Date.now();
  let lastCount = 0;
  let quietSince = Date.now();
  let nudged = Date.now();
  let endedAt = 0;
  while (Date.now() - started < AGENT_ANSWER_WAIT_MS) {
    // Looked at often while the answer is likely near, less on long work.
    await new Promise((done) => setTimeout(done, Date.now() - started < 60_000 ? 300 : 1000));
    // The run first: what it posted before it ended is then in the messages read after.
    const [run] = await deps.db
      .select({ status: agentRuns.status })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, brain.orgId),
          eq(agentRuns.triggerMessageId, messageId),
          eq(agentRuns.agentId, brain.agentId),
        ),
      )
      .limit(1);
    const rows = await deps.db
      .select({ body: messages.body, meta: messages.meta })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, brain.orgId),
          eq(messages.channelId, brain.channelId),
          eq(messages.authorAgentId, brain.agentId),
          isNull(messages.deletedAt),
          or(isNull(messages.threadId), eq(messages.threadId, messageId)),
          sql`${messages.createdAt} >= ${since.toISOString()}::timestamptz`,
          sql`${messages.id} <> ${messageId}::uuid`,
        ),
      )
      .orderBy(asc(messages.createdAt))
      .limit(30);
    const said = rows.filter(isAnswerMessage);
    // The run ended: its answer is all there, with nothing more to wait for.
    if (run && isTerminal(run.status)) {
      endedAt ||= Date.now();
      if (said.length) return said;
      if (run.status !== "canceled" && Date.now() - endedAt > RUN_SILENT_MS) return null;
    } else if (run) endedAt = 0;
    if (said.length && said.length === lastCount) {
      if (Date.now() - quietSince > 3000) return said;
    } else {
      lastCount = said.length;
      quietSince = Date.now();
    }
    if (!said.length && Date.now() - nudged > 20_000) {
      nudged = Date.now();
      waiting();
    }
  }
  return null;
}

/** A run that ended with nothing posted: a last look this long after, and no more waiting. */
const RUN_SILENT_MS = 2000;

// ─── The house voice's relay (docs/adr/doug-0036-house-voice.md) ─────────────

/** The path of the relay socket the app opens with its ticket. */
export const HOUSE_RELAY_PATH = "/api/live-voice/relay";
/** A ticket opens its socket within this long, once. */
const RELAY_TICKET_MS = 60_000;

interface PendingRelay {
  /** The voice it is for: the house voice, or Gemini Live with its key (docs/adr/doug-0157-gemini-live-voice.md). */
  engine: "house" | "gemini";
  gemini?: { key: string; model: string; open: OpenHouseSocket };
  sessionId: string;
  orgId: string;
  userId: string;
  kind: StartLiveSession["kind"];
  setup: HouseSessionSetup;
  brain: AgentBrain | null;
  maxSeconds: number;
  expires: number;
  /** The model's socket, opened with the session: ready by the time the app's comes. */
  warm: WarmModel | null;
}
/** Sessions started and waiting for the app's socket, by their ticket's hash (this process's: the socket comes here). */
const pendingRelays = new Map<string, PendingRelay>();

const ticketHash = (ticket: string) => new Bun.CryptoHasher("sha256").update(`live-relay|${ticket}`).digest("hex");

interface WarmModel {
  send(data: string): void;
  close(): void;
  /** Asks for the session, its first words included, as soon as the socket is open. */
  begin(setup: HouseSessionSetup): void;
  closed(): boolean;
  /** The app came: what the model said meanwhile, then what it says from now on. */
  attach(on: { open(): void; message(data: string): void; close(): void }): void;
}

/**
 * Opens the model's socket before the app's comes: its session takes about 1.5 s to be ready and its first words as
 * much again (measured on 2026-12-03), which now go by while the app connects. Nothing is heard or billed until the app
 * attaches. Only with the house key on this server: through TALOS's wallet relay the socket is the relay's, which bills
 * from its opening and is opened with the session's ids (docs/adr/doug-0135-doug-wallet.md §8.2), so it opens when the
 * app comes. Null when it can't open: the relay tries again.
 */
function warmModel(house: NonNullable<LiveVoiceDeps["house"]>): WarmModel | null {
  let on: Parameters<WarmModel["attach"]>[0] | null = null;
  let opened = false;
  let closed = false;
  let setup: HouseSessionSetup | null = null;
  const held: string[] = [];
  let socket: SidebandSocket;
  const ask = () => {
    if (opened && setup) for (const event of houseOpening(setup)) socket.send(JSON.stringify(event));
  };
  try {
    socket = house.open(HOUSE_VOICE_URL, house.apiKey, {
      open() {
        opened = true;
        ask();
      },
      message(data) {
        if (on) on.message(data);
        else held.push(data);
      },
      close() {
        closed = true;
        on?.close();
      },
    });
  } catch {
    return null;
  }
  return {
    send: (data) => socket.send(data),
    close: () => socket.close(),
    begin(s) {
      setup = s;
      ask();
    },
    closed: () => closed,
    attach(handlers) {
      on = handlers;
      for (const data of held.splice(0)) handlers.message(data);
      // It dropped before the app came: the relay hears it ended.
      if (closed) handlers.close();
    },
  };
}

async function startHouseSession(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  input: {
    kind: StartLiveSession["kind"];
    agentId: string | null;
    channelId: string | null;
    messageId: string | null;
    callId: string | null;
    voice: string;
    setup: HouseSessionSetup;
    brain: AgentBrain | null;
    warm: WarmModel | null;
  },
) {
  const house = await houseHere(deps);
  if (!house) throw new ValidationError("This server has no house voice", "live_voice.no_house");
  const perMinute = await housePerMinute(deps);
  // It lasts what the wallet (and the month's limit) pays for, up to the kind's own limit; on a server that reaches the
  // wallet itself it holds that limit until it is charged (`walletSeconds`), through the relay the relay holds it.
  const sessionId = Bun.randomUUIDv7();
  const kindMax = LIVE_VOICE_MAX_SECONDS[input.kind];
  const maxSeconds = house.charges
    ? await walletSeconds(deps, orgId, perMinute, null, kindMax, { charges: house.charges, id: sessionId })
    : await walletSeconds(
        deps,
        orgId,
        perMinute,
        (await house.media.balance(orgId).catch(() => null))?.balance ?? null,
        kindMax,
      );
  for (const [hash, p] of pendingRelays)
    if (p.expires < Date.now()) {
      pendingRelays.delete(hash);
      p.warm?.close();
    }
  const [row] = await deps.db
    .insert(liveVoiceSessions)
    .values({
      orgId,
      userId,
      kind: input.kind,
      agentId: input.agentId,
      channelId: input.channelId,
      messageId: input.messageId,
      callId: input.callId,
      id: sessionId,
      voice: input.voice,
      engine: "house",
      paidBy: "wallet",
      startedAt: now(deps),
    })
    .returning()
    .catch(async (error) => {
      await releaseWalletHold(house.charges, sessionId);
      throw error;
    });
  if (!row) throw new Error("live voice session not stored");
  const ticket = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
  pendingRelays.set(ticketHash(ticket), {
    engine: "house",
    sessionId: row.id,
    orgId,
    userId,
    kind: input.kind,
    setup: input.setup,
    brain: input.brain,
    maxSeconds,
    expires: Date.now() + RELAY_TICKET_MS,
    warm: input.warm,
  });
  input.warm?.begin(input.setup);
  // Never opened: settled with nothing to pay.
  unref(
    setTimeout(() => {
      const hash = ticketHash(ticket);
      if (pendingRelays.get(hash)?.sessionId !== row.id) return;
      pendingRelays.get(hash)?.warm?.close();
      pendingRelays.delete(hash);
      void settle(deps, row.id, "never_opened").catch(() => {});
    }, RELAY_TICKET_MS + 5000),
  );
  return {
    transport: "relay" as const,
    id: row.id,
    ticket,
    path: HOUSE_RELAY_PATH,
    engine: "house" as const,
    sampleRate: HOUSE_VOICE_SAMPLE_RATE,
    voice: input.voice,
    maxSeconds,
    minSeconds: 0,
  };
}

/**
 * A Gemini Live session (docs/adr/doug-0157-gemini-live-voice.md): its row and a ticket for the app's relay socket, as
 * the house voice's, on the workspace's Gemini key or the server's. The model's socket opens when the app's comes. It
 * lasts the kind's own limit; its cost is billed by the token when it ends.
 */
async function startGeminiSession(
  deps: LiveVoiceDeps,
  userId: string,
  orgId: string,
  input: {
    kind: StartLiveSession["kind"];
    agentId: string | null;
    channelId: string | null;
    messageId: string | null;
    callId: string | null;
    voice: string;
    setup: HouseSessionSetup;
    brain: AgentBrain | null;
  },
) {
  const gemini = deps.gemini;
  if (!gemini) throw new ValidationError("This server has no Gemini Live", "live_voice.no_gemini");
  const payer = await geminiKey(deps, orgId);
  const maxSeconds = LIVE_VOICE_MAX_SECONDS[input.kind];
  for (const [hash, p] of pendingRelays)
    if (p.expires < Date.now()) {
      pendingRelays.delete(hash);
      p.warm?.close();
    }
  const [row] = await deps.db
    .insert(liveVoiceSessions)
    .values({
      orgId,
      userId,
      kind: input.kind,
      agentId: input.agentId,
      channelId: input.channelId,
      messageId: input.messageId,
      callId: input.callId,
      voice: input.voice,
      engine: "gemini",
      paidBy: payer.paidBy,
      startedAt: now(deps),
    })
    .returning();
  if (!row) throw new Error("live voice session not stored");
  const ticket = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
  pendingRelays.set(ticketHash(ticket), {
    engine: "gemini",
    gemini: { key: payer.key, model: geminiModel(deps), open: payer.open ?? gemini.open },
    sessionId: row.id,
    orgId,
    userId,
    kind: input.kind,
    setup: input.setup,
    brain: input.brain,
    maxSeconds,
    expires: Date.now() + RELAY_TICKET_MS,
    warm: null,
  });
  // Never opened: settled with nothing to pay.
  unref(
    setTimeout(() => {
      const hash = ticketHash(ticket);
      if (pendingRelays.get(hash)?.sessionId !== row.id) return;
      pendingRelays.delete(hash);
      void settle(deps, row.id, "never_opened").catch(() => {});
    }, RELAY_TICKET_MS + 5000),
  );
  return {
    transport: "relay" as const,
    id: row.id,
    ticket,
    path: HOUSE_RELAY_PATH,
    engine: "gemini" as const,
    sampleRate: GEMINI_VOICE_OUTPUT_SAMPLE_RATE,
    inputSampleRate: GEMINI_VOICE_INPUT_SAMPLE_RATE,
    voice: input.voice,
    maxSeconds,
    minSeconds: 0,
  };
}

/** Whether a ticket waits for its socket (the upgrade's check; opening the relay spends it). */
export function houseRelayWaiting(ticket: string) {
  const p = pendingRelays.get(ticketHash(ticket));
  return Boolean(p && p.expires >= Date.now());
}

/** The app's side of a relay: what the server sends it. */
export interface RelayClient {
  /** A GPT-Live dialect event, as JSON. */
  text(data: string): void;
  /** The voice's audio, PCM16 at 24 kHz. */
  binary(pcm: Uint8Array): void;
  close(): void;
}

/**
 * The app opened its relay socket with a ticket: the model's socket opens with the server's key, and the session runs
 * here until either side closes. What the app sends: JSON commands (GPT-Live's dialect) and its microphone as binary
 * PCM16 frames. A call with one agent also runs its brain here (`agentCall`), as GPT-Live's does on its sideband.
 * Null: no such ticket (unknown, used or expired).
 */
export function openHouseRelay(
  deps: LiveVoiceDeps,
  ticket: string,
  client: RelayClient,
  /** An app that only listens some time after its socket opens (a page from before 2026-12-03) is answered later. */
  options: { holdMs?: number } = {},
) {
  const hash = ticketHash(ticket);
  const pending = pendingRelays.get(hash);
  pendingRelays.delete(hash);
  if (pending?.engine === "gemini") return pending.expires < Date.now() ? null : openGeminiRelay(deps, pending, client);
  const house = deps.house;
  if (!pending || pending.expires < Date.now() || !house) {
    pending?.warm?.close();
    return null;
  }
  const { sessionId: id, setup, brain, maxSeconds, kind, orgId } = pending;

  let upstream: SidebandSocket | null = null;
  let ended = false;
  // What is billed: every second it runs, except, on a room, the seconds its voice is muted (the model hears nothing).
  let activeMs = 0;
  let lastTick = Date.now();
  const watch: Watch = { socket: null, seconds: 0, timers: [] };
  watching.set(id, watch);

  // The model's socket opened with the session (`warmModel`); one that dropped meanwhile opens again.
  const warm = pending.warm && !pending.warm.closed() ? pending.warm : null;
  const call = brain ? agentCall(deps, id, brain, (event) => session.command(event as never)) : null;
  const session = houseSession(
    setup,
    {
      upstream: (event) => upstream?.send(JSON.stringify(event)),
      event: (event: LiveDialectEvent) => {
        if (!ended) client.text(JSON.stringify(event));
        call?.event(event);
        if (event.type === "session.closed") finish(event.reason ?? "closed");
      },
      audio: (pcm) => {
        if (!ended) client.binary(pcm);
      },
    },
    { begun: Boolean(warm) },
  );
  // Through TALOS's wallet relay (no key here), the relay bills a call's muted spans as this site does only when it
  // is told of them: the microphone's mute and unmute go to it too, never to the model (docs/adr/doug-0135-doug-wallet.md
  // §8.2).
  const relayed = !house.apiKey;
  const command = (c: { type?: unknown }) => {
    session.command(c as never);
    const told = relayMuteFrame(relayed, kind, c);
    if (told) upstream?.send(told);
  };
  // Ending (the app, a limit, the model's socket): the app hears it once, then everything is settled.
  watch.socket = {
    send: (data) => {
      try {
        command(JSON.parse(data));
      } catch {}
    },
    close: () => upstream?.close(),
  };

  const tick = () => {
    const at = Date.now();
    if (session.started() && !(kind === "call" && session.muted())) activeMs += at - lastTick;
    lastTick = at;
    watch.seconds = Math.round(activeMs / 1000);
  };
  const ticker = setInterval(tick, 1000);
  watch.timers.push(unref(ticker as unknown as ReturnType<typeof setTimeout>));
  watch.timers.push(unref(setTimeout(() => session.command({ type: "session.close" }), maxSeconds * 1000)));
  if (call && brain) {
    const startedAt = Date.now();
    watch.onEnd = () => {
      logTimings(deps, id, "house", call.timings());
      return postCallSummary(deps, brain, id, call.lines(), startedAt);
    };
    const idle = setInterval(() => {
      call.tellTime();
      if (call.idleFor() > AGENT_CALL_IDLE_MS) session.command({ type: "session.close" });
    }, 30_000);
    watch.timers.push(unref(idle as unknown as ReturnType<typeof setTimeout>));
  }

  function finish(reason: string) {
    if (ended) return;
    tick();
    ended = true;
    const seconds = watch.seconds;
    try {
      upstream?.close();
    } catch {}
    try {
      client.close();
    } catch {}
    void settle(deps, id, reason, seconds).catch(() => {});
  }

  try {
    const on: Parameters<OpenHouseSocket>[2] = {
      open: () => session.open(),
      message: (data) => {
        // The model's id for the session, once: a session that opened is billed.
        if (data.includes('"session.created"')) {
          try {
            const sid = (JSON.parse(data) as { session?: { id?: string } }).session?.id;
            if (sid)
              void deps.db
                .update(liveVoiceSessions)
                .set({ providerSessionId: sid })
                .where(eq(liveVoiceSessions.id, id))
                .catch(() => {});
          } catch {}
        }
        session.fromModel(data);
      },
      close: () => {
        upstream = null;
        if (!ended) {
          client.text(JSON.stringify({ type: "session.closed", reason: "connection_lost" }));
          finish("connection_lost");
        }
      },
    };
    if (warm) {
      upstream = warm;
      if (options.holdMs) watch.timers.push(setTimeout(() => warm.attach(on), options.holdMs));
      else warm.attach(on);
    } else upstream = house.open(HOUSE_VOICE_URL, house.apiKey, on, { orgId, sessionId: id, maxSeconds });
  } catch {
    finish("unavailable");
    return null;
  }

  return {
    /** From the app: a command, or its microphone. */
    message(data: string | Uint8Array) {
      if (ended) return;
      if (typeof data === "string") {
        try {
          command(JSON.parse(data));
        } catch {}
      } else session.audioIn(data);
    },
    /** The app's socket closed. */
    close() {
      finish("ended");
    },
  };
}

/** How many times one Gemini Live session's socket is opened again (its `goAway`, a drop) before the call ends. */
const GEMINI_MAX_RESUMES = 20;

/**
 * The app's relay socket for a Gemini Live session (docs/adr/doug-0157-gemini-live-voice.md): the model's socket opens
 * with the session's key, `geminiSession` translates both ways, and a call with one agent runs its brain here, as the
 * house voice's does. When the model asks to be reconnected (`goAway`) or its socket drops, a new one resumes the same
 * session by its latest handle while the app's socket stays open.
 */
function openGeminiRelay(deps: LiveVoiceDeps, pending: PendingRelay, client: RelayClient) {
  if (!pending.gemini) return null;
  const gemini: NonNullable<PendingRelay["gemini"]> = pending.gemini;
  const { sessionId: id, setup, brain, maxSeconds, kind, orgId } = pending;

  let upstream: SidebandSocket | null = null;
  /** Which socket is the current one: an old one's late messages and close are ignored. */
  let generation = 0;
  let resumes = 0;
  let ended = false;
  let activeMs = 0;
  let lastTick = Date.now();
  const watch: Watch = { socket: null, seconds: 0, timers: [] };
  watching.set(id, watch);

  const call = brain ? agentCall(deps, id, brain, (event) => session.command(event as never)) : null;
  const session = geminiSession(
    { ...setup, model: gemini.model },
    {
      upstream: (message) => upstream?.send(JSON.stringify(message)),
      event: (event: LiveDialectEvent) => {
        if (!ended) client.text(JSON.stringify(event));
        call?.event(event);
        if (event.type === "session.closed") finish(event.reason ?? "closed");
      },
      audio: (pcm) => {
        if (!ended) client.binary(pcm);
      },
      reconnect: () => {
        if (resumes < GEMINI_MAX_RESUMES) connect(true);
      },
    },
  );
  watch.socket = {
    send: (data) => {
      try {
        session.command(JSON.parse(data));
      } catch {}
    },
    close: () => upstream?.close(),
  };

  const tick = () => {
    const at = Date.now();
    if (session.started() && !(kind === "call" && session.muted())) activeMs += at - lastTick;
    lastTick = at;
    watch.seconds = Math.round(activeMs / 1000);
  };
  const ticker = setInterval(tick, 1000);
  watch.timers.push(unref(ticker as unknown as ReturnType<typeof setTimeout>));
  watch.timers.push(unref(setTimeout(() => session.command({ type: "session.close" }), maxSeconds * 1000)));
  if (call && brain) {
    const startedAt = Date.now();
    watch.onEnd = () => {
      logTimings(deps, id, "gemini", call.timings());
      return postCallSummary(deps, brain, id, call.lines(), startedAt);
    };
    const idle = setInterval(() => {
      call.tellTime();
      if (call.idleFor() > AGENT_CALL_IDLE_MS) session.command({ type: "session.close" });
    }, 30_000);
    watch.timers.push(unref(idle as unknown as ReturnType<typeof setTimeout>));
  }

  function finish(reason: string) {
    if (ended) return;
    tick();
    ended = true;
    generation++;
    const seconds = watch.seconds;
    const cost = session.cost();
    watch.gemini = { costNanoUsd: cost.costNanoUsd, reported: cost.reported, started: session.started() };
    try {
      upstream?.close();
    } catch {}
    try {
      client.close();
    } catch {}
    void settle(deps, id, reason, seconds).catch(() => {});
  }

  /** Opens the model's socket: the session's first, or a new one resuming it. */
  function connect(resuming: boolean) {
    const mine = ++generation;
    const old = upstream;
    upstream = null;
    try {
      old?.close();
    } catch {}
    if (resuming) resumes++;
    upstream = gemini.open(
      GEMINI_LIVE_URL,
      gemini.key,
      {
        open: () => {
          if (mine === generation) session.open();
        },
        message: (data) => {
          if (mine === generation) session.fromModel(data);
        },
        close: () => {
          if (mine !== generation || ended) return;
          upstream = null;
          if (resumes < GEMINI_MAX_RESUMES && session.suspend()) {
            connect(true);
            return;
          }
          client.text(JSON.stringify({ type: "session.closed", reason: "connection_lost" }));
          finish("connection_lost");
        },
      },
      { orgId, sessionId: id, maxSeconds },
    );
  }

  try {
    connect(false);
  } catch {
    finish("unavailable");
    return null;
  }

  return {
    /** From the app: a command, or its microphone (PCM16 at 16 kHz). */
    message(data: string | Uint8Array) {
      if (ended) return;
      if (typeof data === "string") {
        try {
          session.command(JSON.parse(data));
        } catch {}
      } else session.audioIn(data);
    },
    /** The app's socket closed. */
    close() {
      finish("ended");
    },
  };
}

/**
 * What a house voice session through TALOS's wallet relay tells the relay when the app mutes or unmutes a call's
 * microphone (docs/adr/doug-0135-doug-wallet.md §8.2): the relay bills a call's muted spans as this site does only when
 * it knows them. Null for anything else, a session with the house key here, or a kind whose muted time is billed.
 */
export function relayMuteFrame(relayed: boolean, kind: string, command: { type?: unknown }): string | null {
  if (!relayed || kind !== "call") return null;
  if (command.type === "session.input_audio.mute") return JSON.stringify({ type: RELAY_MUTE });
  if (command.type === "session.input_audio.unmute") return JSON.stringify({ type: RELAY_UNMUTE });
  return null;
}

/**
 * A Bun WebSocket to Gemini's Live API (docs/adr/doug-0157-gemini-live-voice.md), with the key in its `x-goog-api-key`
 * header, never in the address (which ends up in logs). Its messages may come as binary frames: read as text.
 */
export const bunGeminiSocket: OpenHouseSocket = (url, apiKey, on) => {
  const ws = new WebSocket(url, { headers: { "x-goog-api-key": apiKey } } as unknown as string[]);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => on.open();
  ws.onmessage = (e) =>
    on.message(typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data as ArrayBuffer));
  ws.onclose = () => on.close();
  ws.onerror = () => {};
  return {
    send: (data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    },
    close: () => ws.close(),
  };
};

/** A Bun WebSocket to the house voice's model, with the key in its headers (Bun's own option). */
export const bunHouseSocket: OpenHouseSocket = (url, apiKey, on) => {
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${apiKey}` } } as unknown as string[]);
  ws.onopen = () => on.open();
  ws.onmessage = (e) =>
    on.message(typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data as ArrayBuffer));
  ws.onclose = () => on.close();
  ws.onerror = () => {};
  return {
    send: (data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    },
    close: () => ws.close(),
  };
};
