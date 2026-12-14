import { index, integer, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { organizations } from "./tenancy";

/**
 * Purchases agents declared before paying (docs/adr/doug-0080-instinct-mode.md, the owner's purchase rule): each one
 * approved by a person on its card or by the owner's rule (the same item a person already approved, at a price no
 * higher, under the workspace's limit). An approved row not yet used lets one payment through the browser of the run
 * that asked for it (`usedAt`). Created by the SQLite baseline (`packages/db/src/client.ts`), not by a numbered migration.
 */
export const instinctPurchases = pgTable(
  "instinct_purchases",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** No foreign keys: history. */
    agentId: uuid(),
    runId: uuid(),
    /** What the rule compares: the product's page without its query, else the item's words with the store. */
    itemKey: text().notNull(),
    item: text().notNull(),
    store: text().notNull().default(""),
    url: text(),
    /** One unit's price, in the currency's cents. */
    unitCents: integer().notNull(),
    quantity: integer().notNull().default(1),
    currency: text().notNull().default("BRL"),
    /** `person`: approved on its card; `rule`: the owner's rule let it through. */
    decided: text().$type<"person" | "rule">().notNull(),
    decidedByUserId: text(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.itemKey, t.createdAt), index().on(t.orgId, t.runId)],
);
