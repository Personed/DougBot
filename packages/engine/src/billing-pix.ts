import { and, type Database, eq, gt, isNull, lte, ne, schema } from "@talos/db";
import type { StandingDeps } from "./standing";
import { setBillingHold } from "./standing";

const { organizations, paymentOrders, subscriptions } = schema;

/** TALOS's first-party plans, in Brazilian cents (docs/adr/9015-mercadopago-pix-subscriptions.md). */
export const PLAN_CENTS = {
  monthly: 1500,
  quarterly: 3800,
  semi_annual: 6800,
  annual: 11800,
} as const satisfies Record<schema.SubscriptionPlan, number>;

export const PLAN_MONTHS = {
  monthly: 1,
  quarterly: 3,
  semi_annual: 6,
  annual: 12,
} as const satisfies Record<schema.SubscriptionPlan, number>;

export const LAUNCH_DISCOUNT_PERCENT = 30;

/** First-party Pix is the billing provider only when no external billing service is configured (ADR 0079/9015). */
export const pixBillingConfigured = (config: {
  BILLING_URL?: string | null;
  MERCADOPAGO_ACCESS_TOKEN?: string | null;
  MERCADOPAGO_WEBHOOK_SECRET?: string | null;
}) => Boolean(!config.BILLING_URL && config.MERCADOPAGO_ACCESS_TOKEN && config.MERCADOPAGO_WEBHOOK_SECRET);

export interface PlanPrice {
  planType: schema.SubscriptionPlan;
  months: number;
  amountCents: number;
  baseAmountCents: number;
  savingsCents: number;
  discounted: boolean;
  bestValue: boolean;
}

/** Price of one plan now; the launch discount ends at the operator-set instant, null when there is none. */
export function priceForPlan(planType: schema.SubscriptionPlan, now: Date, launchDiscountEndsAt?: string): PlanPrice {
  const baseAmountCents = PLAN_CENTS[planType];
  const endsAt = launchDiscountEndsAt ? Date.parse(launchDiscountEndsAt) : Number.NaN;
  const discounted = Number.isFinite(endsAt) && now.getTime() < endsAt;
  const amountCents = discounted
    ? Math.round((baseAmountCents * (100 - LAUNCH_DISCOUNT_PERCENT)) / 100)
    : baseAmountCents;
  return {
    planType,
    months: PLAN_MONTHS[planType],
    amountCents,
    baseAmountCents,
    savingsCents: baseAmountCents - amountCents,
    discounted,
    bestValue: planType === "annual",
  };
}

export const planPrices = (now: Date, launchDiscountEndsAt?: string) =>
  schema.SUBSCRIPTION_PLANS.map((plan) => priceForPlan(plan, now, launchDiscountEndsAt));

/** Whole calendar months added in UTC, so a subscription never depends on the server's zone. */
export function addSubscriptionMonths(from: Date, months: number): Date {
  const day = from.getUTCDate();
  const out = new Date(from.getTime());
  out.setUTCMonth(out.getUTCMonth() + months);
  // A month without this day ends it: 31 January + 1 month is 28/29 February, never March.
  if (out.getUTCDate() !== day) out.setUTCDate(0);
  return out;
}

/**
 * Marks one approved order and activates or extends its tenant's one current subscription. An active subscription
 * extends from its current end; a missing or expired one starts now. Safe to repeat: an already approved order is
 * returned unchanged.
 */
export async function activateApprovedOrder(db: Database, orderId: string, now = new Date()) {
  return await db.transaction(async (tx) => {
    const [order] = await tx.select().from(paymentOrders).where(eq(paymentOrders.id, orderId)).limit(1);
    if (!order) return null;
    const alreadyApproved = order.status === "approved";
    if (!alreadyApproved) {
      const [updated] = await tx
        .update(paymentOrders)
        .set({ status: "approved" })
        .where(and(eq(paymentOrders.id, order.id), ne(paymentOrders.status, "approved")))
        .returning();
      if (!updated) {
        const [current] = await tx.select().from(subscriptions).where(eq(subscriptions.orgId, order.orgId)).limit(1);
        return { order, subscription: current };
      }
      order.status = updated.status;
    }

    const [current] = await tx.select().from(subscriptions).where(eq(subscriptions.orgId, order.orgId)).limit(1);
    if (alreadyApproved) return { order, subscription: current };
    const extending = current?.status === "active" && current.expiresAt.getTime() > now.getTime() ? current : null;
    const startsAt = extending?.startsAt ?? now;
    const expiresAt = addSubscriptionMonths(extending?.expiresAt ?? now, PLAN_MONTHS[order.planType]);
    const values = {
      orgId: order.orgId,
      planType: order.planType,
      status: "active" as const,
      startsAt,
      expiresAt,
      updatedAt: now,
    };
    const [subscription] = await tx
      .insert(subscriptions)
      .values(values)
      .onConflictDoUpdate({ target: subscriptions.orgId, set: values })
      .returning();
    return { order, subscription };
  });
}

/** Marks a provider-final order rejected once; approved rows are never moved back. */
export async function rejectOrder(db: Database, orderId: string) {
  const [updated] = await db
    .update(paymentOrders)
    .set({ status: "rejected" })
    .where(and(eq(paymentOrders.id, orderId), eq(paymentOrders.status, "pending")))
    .returning();
  return updated ?? null;
}

/** Fills the provider id and Pix data of an order after Mercado Pago answers. */
export async function fillOrderFromProvider(
  db: Database,
  orderId: string,
  fill: { providerPaymentId: string; qrCodeText: string | null; qrCodeBase64: string | null },
) {
  const [updated] = await db.update(paymentOrders).set(fill).where(eq(paymentOrders.id, orderId)).returning();
  return updated ?? null;
}

/**
 * Workspaces opened before first-party Pix was configured have no subscription row yet: they join the same `payment`
 * hold a new workspace starts on. Only an active standing changes here; an operator or trust hold always wins.
 */
export async function holdMissingSubscriptions(deps: StandingDeps, now = new Date()): Promise<number> {
  const missing = await deps.db
    .select({ orgId: organizations.id })
    .from(organizations)
    .leftJoin(
      subscriptions,
      and(
        eq(subscriptions.orgId, organizations.id),
        eq(subscriptions.status, "active"),
        gt(subscriptions.expiresAt, now),
      ),
    )
    .where(and(eq(organizations.standing, "active"), isNull(organizations.deletionDueAt), isNull(subscriptions.id)));
  for (const row of missing) await setBillingHold(deps, row.orgId, "payment");
  return missing.length;
}

/**
 * Subscriptions whose end passed become expired and put their tenants on the `ended` billing hold, which the
 * standing gate enforces everywhere agent work starts. Returns how many changed.
 */
export async function expireDueSubscriptions(deps: StandingDeps, now = new Date()): Promise<number> {
  const due = await deps.db
    .update(subscriptions)
    .set({ status: "expired", updatedAt: now })
    .where(and(eq(subscriptions.status, "active"), lte(subscriptions.expiresAt, now)))
    .returning({ orgId: subscriptions.orgId });
  for (const row of due) await setBillingHold(deps, row.orgId, "ended");
  return due.length;
}
