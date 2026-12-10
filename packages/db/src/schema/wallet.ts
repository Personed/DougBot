import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgTable, text, timestamp, unique, uuid } from "../sqlite-core";

/**
 * Doug Wallet (docs/adr/doug-0135-doug-wallet.md §5, §6). On the server that runs the wallet relay
 * (`WALLET_RELAY_SERVE`, dougbot.app): the installations that reach the wallet through it. On every other server: what
 * this installation got from the relay. On a server that reaches the wallet service itself: the metered calls not yet
 * sent to it. None of these is a tenant's (a charge names its wallet, which is a workspace's id or a relayed key), so
 * no `org_id`. Created by the SQLite baseline (`packages/db/src/client.ts`), not by a numbered migration.
 */

/** An installation registered at the wallet relay: an id and a secret, of which only the SHA-256 is kept. */
export const walletRelayInstallations = pgTable("wallet_relay_installations", {
  id: uuid()
    .primaryKey()
    .$defaultFn(() => Bun.randomUUIDv7()),
  /** SHA-256 (hex) of the installation's secret. */
  secretHash: text().notNull().unique(),
  /** Its `PUBLIC_URL`, as it last said. */
  publicUrl: text(),
  version: text(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /** Last time it called the relay (moved at most once a minute). */
  lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /** Set by the relay's operator: its requests are refused (`blocked`) from then on. */
  blockedAt: timestamp({ withTimezone: true }),
  /**
   * Its first authenticated call that named one of its workspaces; null: never used, forgotten once a day old and a
   * month quiet (§5, addendum 2026-12-05).
   */
  usedAt: timestamp({ withTimezone: true }),
  /** How many times it was handed the house craft's key, and the last time (addendum 2026-12-05). */
  craftUnlocks: integer().notNull().default(0),
  craftUnlockedAt: timestamp({ withTimezone: true }),
});

/** This installation's identity at the wallet relay it uses (`WALLET_RELAY_URL`): one row, made on first use. */
export const instanceWalletRelay = pgTable(
  "instance_wallet_relay",
  {
    id: integer().primaryKey().default(1),
    /** The relay these credentials are for: another one means registering again. */
    relayUrl: text().notNull(),
    instanceId: text().notNull(),
    /** Its secret at the relay, sealed with the installation's key. */
    secret: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("instance_wallet_relay_one_row", sql`${t.id} = 1`)],
);

/**
 * One metered call to charge (§6): written beside the call's answer, summed per wallet and service by the workers'
 * tick into one charge whose idempotency key is `batch_id`, written on its rows before it is sent.
 */
export const walletCharges = pgTable(
  "wallet_charges",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    /** The wallet service's key: a workspace's uuid, or `relayWalletKey(…)` for an installation's workspace. */
    wallet: text().notNull(),
    /** A `WALLET_SERVICES` id. */
    service: text().notNull(),
    /** What the provider charged for it, in nano-USD. */
    costNanoUsd: bigint({ mode: "number" }).notNull(),
    calls: integer().notNull().default(1),
    /** The call's own key: a retry never charges twice. */
    key: text().notNull().unique(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** The batch it was sent in (the charge's idempotency key); set before the charge is sent. */
    batchId: uuid(),
    sentAt: timestamp({ withTimezone: true }),
    /** What its batch took, in credits (the batch's whole, on every row of it). */
    credits: integer(),
    /**
     * When the wallet service refused its batch for good (a 4xx other than 404, 408 or 429): the batch is parked, never
     * sent again and never counted as owed.
     */
    failedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index("wallet_charges_unsent_index").on(t.wallet, t.service).where(sql`${t.sentAt} IS NULL`),
    // What a wallet was charged after a balance was read (§6).
    index("wallet_charges_sent_index").on(t.wallet, t.sentAt),
  ],
);

/**
 * A voice session the wallet relay carries for an installation (docs/adr/doug-0135-doug-wallet.md §8.2, §8.3): the
 * house voice's socket or a GPT-Live session on the house key. Its seconds are the relay's own count, written as they
 * grow so a restart loses nothing, and it is charged once when it ends; the workers' sweep ends the ones a restart lost
 * and charges again the ones the wallet service didn't take. Nothing of what was said is kept.
 */
export const walletRelaySessions = pgTable(
  "wallet_relay_sessions",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    installationId: uuid().notNull(),
    /** The wallet service's key: `relayWalletKey(installation, workspace)`. */
    wallet: text().notNull(),
    /** The installation's own id for the session: what it reads the charge back by. */
    key: text().notNull(),
    /** `house-voice` or `gpt-live`. */
    service: text().notNull(),
    /** GPT-Live's id for the session (`sess_…`); null for the house voice. */
    providerSessionId: text(),
    /** The most it may run, in seconds: what the wallet pays for, under the kind's own limit. */
    maxSeconds: integer().notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }),
    /** Seconds billed: for the house voice, those in which audio crossed; for GPT-Live, OpenAI's count. */
    seconds: integer().notNull().default(0),
    /** What it cost the house, in nano-USD (GPT-Live), for the record. */
    costNanoUsd: bigint({ mode: "number" }).notNull().default(0),
    /** Credits charged (for GPT-Live, the meter's estimate) and what the wallet couldn't pay. */
    credits: integer(),
    unpaid: integer().notNull().default(0),
    /** When the charge was taken: null while it is still to be sent. */
    chargedAt: timestamp({ withTimezone: true }),
    /**
     * Credits held against the wallet until the charge is taken (§6): `maxSeconds` at the price while it runs, its
     * seconds at the price once it ended, so sessions open at once never share the same credits.
     */
    heldCredits: integer().notNull().default(0),
    /**
     * The process watching it renews this while the session runs (§8.2, §8.3): a row nobody renewed for a minute was
     * lost by a restart, and the sweep picks it up at its next tick, not at its limit.
     */
    watchedAt: timestamp({ withTimezone: true }).defaultNow(),
    /** The wallet service refused its charge for good: parked, never tried again, holding nothing (§6). */
    failedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    unique("wallet_relay_sessions_installation_key").on(t.installationId, t.key),
    index("wallet_relay_sessions_open_index").on(t.startedAt).where(sql`${t.chargedAt} IS NULL`),
  ],
);

/**
 * Credits the wallet relay holds against a wallet while an AI call it serves runs (docs/adr/doug-0135-doug-wallet.md §6):
 * the most the call can cost, from before the provider is called until its charge is written (then the charge's own row
 * counts). A reserve AI call whose charge the wallet service didn't take keeps its hold, at what it cost, until it is
 * taken (`settleRelayHouseAiCharges`). A spending write through the passthrough holds its price while it runs and, once
 * the wallet service took it, is marked `taken_at`: from then it counts only against balances read before it. Expires
 * on its own, so a crash never holds credits for good.
 */
export const walletRelayHolds = pgTable(
  "wallet_relay_holds",
  {
    /** The call's own id (the reserve AI's is its charge's key). */
    id: uuid().primaryKey(),
    wallet: text().notNull(),
    credits: integer().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    /** When the wallet service took what it holds (a passthrough write); null while the call runs. */
    takenAt: timestamp({ withTimezone: true }),
  },
  (t) => [index("wallet_relay_holds_wallet_index").on(t.wallet)],
);
