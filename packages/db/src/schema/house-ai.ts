import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { organizations } from "./tenancy";

/**
 * Each call of the house AI (docs/adr/doug-0047-house-ai.md): the usage row it was recorded as, and what the Zim Mídia
 * wallet took for it (`credits`, set once the wallet answered; `chargedAt` null while it hasn't). The month's sum is
 * checked against the workspace's limit; a call the wallet didn't take is charged by `settleHouseAiCharges`. Created by the SQLite baseline (`packages/db/src/client.ts`), not by a numbered
 * migration.
 */
export const houseAiUses = pgTable(
  "house_ai_uses",
  {
    /** The `usage_records` row of the call: also the wallet's idempotency key. */
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** No foreign key: history. */
    agentId: uuid(),
    model: text().notNull(),
    /** The call's tokens as the wallet prices them (a cache write as input), for a charge made later. */
    inputTokens: integer().notNull().default(0),
    cachedInputTokens: integer().notNull().default(0),
    outputTokens: integer().notNull().default(0),
    credits: integer().notNull().default(0),
    chargedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.createdAt)],
);

/**
 * The reserve AI's calls DougBot's wallet relay served for other installations (docs/adr/doug-0135-doug-wallet.md
 * §8.5), on the relay: each call's tokens, charged to the installation's workspace's wallet at the reserve AI's list
 * price by its own key (`id`), so a call the wallet service didn't take is charged later and never twice. Not a
 * tenant's (the wallet is a relayed key, `relayWalletKey`), so no `org_id`; nothing of the call but its tokens. Created
 * by the SQLite baseline.
 */
export const walletRelayAiCharges = pgTable(
  "wallet_relay_ai_charges",
  {
    /** The wallet's idempotency key. */
    id: uuid().primaryKey(),
    wallet: text().notNull(),
    model: text().notNull(),
    inputTokens: integer().notNull().default(0),
    cachedInputTokens: integer().notNull().default(0),
    outputTokens: integer().notNull().default(0),
    credits: integer(),
    chargedAt: timestamp({ withTimezone: true }),
    /** The wallet service refused it for good: parked, never sent again (docs/adr/doug-0135-doug-wallet.md §6). */
    failedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("wallet_relay_ai_charges_owed_index").on(t.createdAt).where(sql`${t.chargedAt} IS NULL`),
    // What a wallet was charged after a balance was read (docs/adr/doug-0135-doug-wallet.md §6).
    index("wallet_relay_ai_charges_charged_index").on(t.wallet, t.chargedAt),
  ],
);
