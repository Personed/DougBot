import { boolean, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "../sqlite-core";
import { agents } from "./agents";
import { users } from "./auth";
import { organizations } from "./tenancy";

/**
 * A person's phone line (docs/adr/doug-0035-phone-calls.md): the address of the calling service that dials a number and
 * carries the call to a voice, and its token, sealed like provider keys (ADR 0007), never returned, shown by its last 4
 * characters. A workspace owner's own, one per person, not per workspace: the Doug of every workspace they own calls
 * through it. Created by the SQLite baseline (`packages/db/src/client.ts`), not by a numbered migration.
 */
export const phoneLines = pgTable("phone_lines", {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  url: text().notNull(),
  /** The number calls come from, as the service says it (E.164), only to show. */
  fromNumber: text().notNull().default(""),
  ciphertext: text().notNull(),
  wrappedDataKey: text().notNull(),
  kekId: text().notNull(),
  tokenHint: text().notNull(),
  /** The voices the service can call with, as it says (`gpt-live`, `qwen`). */
  engines: jsonb().$type<string[]>().notNull().default(["gpt-live"]),
  /** Capabilities reported by the calling service (`live`, `end`, `takeover_relay`, `takeover_phone`, `recording`, `caller_id`). */
  capabilities: jsonb().$type<string[]>().notNull().default([]),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export interface PhoneCallLine {
  who: "agent" | "person" | "owner";
  text: string;
  at?: string;
}

/**
 * One call an agent made (`phone_call`, approved by a person): where it was asked, so what was said comes back there
 * when it ends. `hook_hash` is the SHA-256 of the one-use secret in the address the service reports to.
 */
export const phoneCalls = pgTable(
  "phone_calls",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    runId: uuid(),
    channelId: uuid().notNull(),
    threadId: uuid(),
    triggerMessageId: uuid(),
    requestedBy: text().references(() => users.id, { onDelete: "set null" }),
    /** Whose line it went out on; null when the server's built-in line placed the call. */
    lineUserId: text(),
    /** Outbound caller ID displayed for this call (E.164), when known. */
    fromNumber: text(),
    /** Name of the person or business being called, if given. */
    name: text(),
    to: text().notNull(),
    brief: text().notNull(),
    /** `calling`, `live`, `taken_over`, `wrapping_up`, `ended`, or `failed`. */
    status: text().notNull().default("calling"),
    hookHash: text().notNull(),
    providerCallId: text(),
    /** The voice it went out with (`gpt-live`, `qwen`). */
    engine: text().notNull().default("gpt-live"),
    seconds: integer(),
    /** Credits charged for it (a house voice only); null until charged. */
    credits: integer(),
    lines: jsonb().$type<PhoneCallLine[]>().notNull().default([]),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    answeredAt: timestamp({ withTimezone: true }),
    takenOverBy: text().references(() => users.id, { onDelete: "set null" }),
    takenOverAt: timestamp({ withTimezone: true }),
    recordingBlobKey: text(),
    recordingStorageConfigId: uuid(),
    recordingMime: text(),
    endedAt: timestamp({ withTimezone: true }),
    /**
     * A call on the house line through DougBot's wallet relay (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-11):
     * the last of the relay's events this server has applied, so a restart never applies one twice. Null on every
     * other call.
     */
    relayEventSeq: integer(),
  },
  (t) => [index().on(t.orgId, t.createdAt)],
);

/**
 * A person's own phone number (docs/adr/doug-0055-redesign-vidro.md, "Me ligue"): asked once, the first time they ask the
 * Doug to call them, and kept on their account for every workspace, so the next "Me ligue" just calls. E.164. Theirs
 * alone: only they read or change it, and a call to it still goes through the workspace's phone rules. Created by
 * the SQLite baseline.
 */
export const personPhones = pgTable("person_phones", {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  number: text().notNull(),
  verifiedAt: timestamp({ withTimezone: true }),
  verifyLineUrl: text(),
  useAsCallerId: boolean().notNull().default(true),
  verifyNumber: text(),
  verifyCode: text(),
  verifyHookHash: text(),
  verifyExpiresAt: timestamp({ withTimezone: true }),
  /**
   * A check of the number on the house line through DougBot's wallet relay (docs/adr/doug-0135-doug-wallet.md, addendum
   * 2026-12-11): the relay's id for it and the workspace it was asked in, so the workers read its outcome there.
   */
  verifyRelayId: uuid(),
  verifyRelayOrg: uuid(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * DougBot's wallet relay placing calls on its house line for other installations (docs/adr/doug-0135-doug-wallet.md,
 * addendum 2026-12-11). One row per call: whose installation and workspace asked (`remote_org_id`, never a workspace of
 * this server), the wallet that pays, what the calling service reports to (`hook_hash`, the SHA-256 of the one-use
 * secret in the relay's own hook address) and what was held and charged. Created by `EXTRA_COLUMNS`.
 */
export const walletRelayPhoneCalls = pgTable(
  "wallet_relay_phone_calls",
  {
    id: uuid().primaryKey(),
    installationId: uuid().notNull(),
    remoteOrgId: text().notNull(),
    /** The wallet service's key: `relayWalletKey(installation, workspace)`. */
    wallet: text().notNull(),
    /** The calling service's own id for the call (`sid`). */
    providerCallId: text(),
    /** `qwen` or `gpt-live`. */
    engine: text().notNull(),
    hookHash: text().notNull(),
    /** The most the call may run: what the wallet holds for it. */
    maxSeconds: integer().notNull(),
    heldCredits: integer().notNull().default(0),
    /** `calling`, `live`, `taken_over`, `wrapping_up`, `ended` or `failed`. */
    status: text().notNull().default("calling"),
    /** Where the service keeps the recording, as its report said it (a path on its own origin). */
    recordingPath: text(),
    billedSeconds: integer(),
    credits: integer(),
    chargedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index("wallet_relay_phone_calls_installation_index").on(t.installationId, t.createdAt)],
);

/** What the calling service reported on a relayed call, in order: read by the installation that placed it. */
export const walletRelayPhoneEvents = pgTable(
  "wallet_relay_phone_events",
  {
    id: uuid().primaryKey(),
    seq: integer().notNull(),
    callId: uuid()
      .notNull()
      .references(() => walletRelayPhoneCalls.id, { onDelete: "cascade" }),
    /** `event` (live) or `report` (the end). */
    kind: text().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("wallet_relay_phone_events_call_seq").on(t.callId, t.seq)],
);

/** A check of a person's number on the relay's house line, asked by an installation: what the service said of it. */
export const walletRelayPhoneVerifications = pgTable(
  "wallet_relay_phone_verifications",
  {
    id: uuid().primaryKey(),
    installationId: uuid().notNull(),
    remoteOrgId: text().notNull(),
    number: text().notNull(),
    hookHash: text().notNull(),
    /** `pending`, `verified` or `failed`. */
    status: text().notNull().default("pending"),
    payload: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  // A call's verified number is looked up per installation and workspace: a number one workspace verified is its own.
  (t) => [index("wallet_relay_phone_verifications_lookup").on(t.installationId, t.remoteOrgId, t.number, t.status)],
);
