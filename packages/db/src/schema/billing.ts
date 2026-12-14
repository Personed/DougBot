import { index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "../sqlite-core";
import { organizations } from "./tenancy";

/** TALOS's first-party subscription plans (docs/adr/9015-mercadopago-pix-subscriptions.md). */
export const SUBSCRIPTION_PLANS = ["monthly", "quarterly", "semi_annual", "annual"] as const;
export type SubscriptionPlan = (typeof SUBSCRIPTION_PLANS)[number];

/** The current subscription of one tenant. Payment orders are this table's history. */
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    planType: text().$type<SubscriptionPlan>().notNull(),
    status: text().$type<"pending" | "active" | "expired">().notNull().default("pending"),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("subscriptions_org_unique").on(t.orgId),
    index("subscriptions_status_expires_idx").on(t.status, t.expiresAt),
  ],
);

/** A Pix payment order created for one tenant, mirrored from Mercado Pago by id. */
export const paymentOrders = pgTable(
  "payment_orders",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    provider: text().notNull().default("mercadopago"),
    providerPaymentId: text(),
    planType: text().$type<SubscriptionPlan>().notNull(),
    amountCents: integer().notNull(),
    currency: text().notNull().default("BRL"),
    status: text().$type<"pending" | "approved" | "rejected">().notNull().default("pending"),
    qrCodeText: text(),
    qrCodeBase64: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("payment_orders_org_created_idx").on(t.orgId, t.createdAt),
    uniqueIndex("payment_orders_provider_payment_unique").on(t.provider, t.providerPaymentId),
  ],
);
