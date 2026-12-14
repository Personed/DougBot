import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  activateApprovedOrder,
  addSubscriptionMonths,
  expireDueSubscriptions,
  holdMissingSubscriptions,
  pixBillingConfigured,
  priceForPlan,
  rejectOrder,
} from "../src/billing-pix";
import { orgStanding, setBillingHold, setOrgStanding } from "../src/standing";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
beforeEach(async () => {
  f = await setup();
});
afterEach(() => f.close());

const NOW = new Date("2026-12-15T12:00:00Z");

describe("billing pix", () => {
  test("prices apply the 30% launch discount only until its end", () => {
    const launchEnd = "2026-12-22T02:59:59Z";
    expect(priceForPlan("monthly", NOW, launchEnd)).toMatchObject({
      amountCents: 1050,
      baseAmountCents: 1500,
      savingsCents: 450,
      discounted: true,
    });
    expect(priceForPlan("quarterly", NOW, launchEnd).amountCents).toBe(2660);
    expect(priceForPlan("semi_annual", NOW, launchEnd).amountCents).toBe(4760);
    expect(priceForPlan("annual", NOW, launchEnd).amountCents).toBe(8260);
    expect(priceForPlan("monthly", new Date("2026-12-23T00:00:00Z"), launchEnd)).toMatchObject({
      amountCents: 1500,
      discounted: false,
    });
  });

  test("an external billing service takes precedence over first-party Pix", () => {
    const pix = { MERCADOPAGO_ACCESS_TOKEN: "token", MERCADOPAGO_WEBHOOK_SECRET: "secret" };
    expect(pixBillingConfigured(pix)).toBe(true);
    expect(pixBillingConfigured({ ...pix, BILLING_URL: "https://billing.example.com" })).toBe(false);
    expect(pixBillingConfigured({ MERCADOPAGO_ACCESS_TOKEN: "token" })).toBe(false);
  });

  test("calendar months clamp at a shorter month's end", () => {
    expect(addSubscriptionMonths(new Date("2027-01-31T12:00:00Z"), 1)).toEqual(new Date("2027-02-28T12:00:00Z"));
    expect(addSubscriptionMonths(new Date("2027-03-31T12:00:00Z"), 1)).toEqual(new Date("2027-04-30T12:00:00Z"));
  });

  test("approval activates, then extends, a tenant's one subscription", async () => {
    const [order] = await f.db
      .insert(schema.paymentOrders)
      .values({ orgId: f.org.id, planType: "monthly", amountCents: 1050 })
      .returning();
    if (!order) throw new Error("no order");
    await setBillingHold({ db: f.db }, f.org.id, "payment");

    const first = await activateApprovedOrder(f.db, order.id, NOW);
    expect(first?.order.status).toBe("approved");
    expect(first?.subscription).toMatchObject({
      orgId: f.org.id,
      planType: "monthly",
      status: "active",
      startsAt: NOW,
      expiresAt: new Date("2027-01-15T12:00:00Z"),
    });
    await setBillingHold({ db: f.db }, f.org.id, null);

    const [second] = await f.db
      .insert(schema.paymentOrders)
      .values({ orgId: f.org.id, planType: "quarterly", amountCents: 2660 })
      .returning();
    if (!second) throw new Error("no second order");
    const extended = await activateApprovedOrder(f.db, second.id, new Date("2026-01-01T00:00:00Z"));
    expect(extended?.subscription).toMatchObject({
      planType: "quarterly",
      startsAt: NOW,
      expiresAt: new Date("2027-04-15T12:00:00Z"),
    });
  });

  test("a workspace with no current subscription joins the payment hold without overriding an operator hold", async () => {
    expect(await holdMissingSubscriptions({ db: f.db, pubsub: f.pubsub }, NOW)).toBe(1);
    expect((await orgStanding(f.db, f.org.id)).reason).toBe("payment");

    await setBillingHold({ db: f.db }, f.org.id, null);
    await setOrgStanding({ db: f.db }, f.org.id, { state: "hold", reason: "operator.review", notice: "shown" });
    expect(await holdMissingSubscriptions({ db: f.db, pubsub: f.pubsub }, NOW)).toBe(0);
    expect((await orgStanding(f.db, f.org.id)).reason).toBe("operator.review");
    await setOrgStanding({ db: f.db }, f.org.id, { state: "active", reason: null, notice: "shown" });

    await f.db.insert(schema.subscriptions).values({
      orgId: f.org.id,
      planType: "monthly",
      status: "active",
      startsAt: NOW,
      expiresAt: new Date("2027-01-15T12:00:00Z"),
    });
    expect(await holdMissingSubscriptions({ db: f.db, pubsub: f.pubsub }, NOW)).toBe(0);
    expect((await orgStanding(f.db, f.org.id)).state).toBe("active");
  });

  test("rejection is final only while pending, and expiry puts the workspace on the ended hold", async () => {
    const [order] = await f.db
      .insert(schema.paymentOrders)
      .values({ orgId: f.org.id, planType: "monthly", amountCents: 1050 })
      .returning();
    if (!order) throw new Error("no order");
    expect((await rejectOrder(f.db, order.id))?.status).toBe("rejected");
    const activated = await activateApprovedOrder(f.db, order.id, NOW);
    expect(activated?.order.status).toBe("approved");
    expect(await rejectOrder(f.db, order.id)).toBeNull();

    const expiry = new Date("2027-01-15T12:00:01Z");
    expect(await expireDueSubscriptions({ db: f.db, pubsub: f.pubsub }, expiry)).toBe(1);
    expect((await orgStanding(f.db, f.org.id)).reason).toBe("ended");
    const subscriptionId = activated?.subscription?.id;
    if (!subscriptionId) throw new Error("no subscription");
    const [subscription] = await f.db
      .select()
      .from(schema.subscriptions)
      .where(eq(schema.subscriptions.id, subscriptionId));
    expect(subscription?.status).toBe("expired");
  });
});
