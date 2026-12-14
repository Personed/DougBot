import { pgTable, timestamp, uuid } from "../sqlite-core";
import { organizations } from "./tenancy";

/**
 * Whether a workspace's people already heard that its Doug Wallet runs low or ran out (docs/adr/doug-0135-doug-wallet.md,
 * addendum 2026-12-06): one row per workspace, each notice once per crossing; both cleared when a top-up lifts the
 * balance over the line again. Created by the SQLite baseline (`packages/db/src/client.ts`), not by a numbered migration.
 */
export const walletAlerts = pgTable("wallet_alerts", {
  orgId: uuid()
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  /** When "running low" was told; null: not since the balance was last over the line. */
  lowAt: timestamp({ withTimezone: true }),
  /** When "ran out" was told; null: not since the balance was last over the line. */
  emptyAt: timestamp({ withTimezone: true }),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
