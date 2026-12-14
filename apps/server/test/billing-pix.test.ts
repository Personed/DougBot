import { afterEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { eq, schema } from "@talos/db";
import { setBillingHold } from "@talos/engine/standing";
import { browser, createTestServer, joinByInvitation, signUp, type TestServer } from "./harness";

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const SECRET = "mp-webhook-secret";
const ENV = {
  MERCADOPAGO_ACCESS_TOKEN: "TEST-mp-token",
  MERCADOPAGO_WEBHOOK_SECRET: SECRET,
  BILLING_LAUNCH_DISCOUNT_ENDS_AT: "2026-12-22T02:59:59Z",
};

function signature(paymentId: string, requestId = "req-1", ts = "1797228000") {
  const manifest = `id:${paymentId};request-id:${requestId};ts:${ts};`;
  const v1 = createHmac("sha256", SECRET).update(manifest).digest("hex");
  return { ts, v1, header: `ts=${ts},v1=${v1}` };
}

function mercadoPagoMock() {
  const calls: { url: string; method: string; body?: unknown; idempotency?: string | null }[] = [];
  let externalReference = "";
  const payment = {
    id: 123456789,
    status: "approved",
    external_reference: "",
    transaction_amount: 10.5,
    currency_id: "BRL",
    payment_method_id: "pix",
  };
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body, idempotency: new Headers(init?.headers).get("x-idempotency-key") });
    if (url === "https://api.mercadopago.com/v1/payments" && method === "POST") {
      externalReference = String(body?.external_reference ?? "");
      payment.external_reference = externalReference;
      return Response.json({
        id: 123456789,
        status: "pending",
        external_reference: externalReference,
        point_of_interaction: {
          transaction_data: {
            qr_code: "000201pix-copy-paste",
            qr_code_base64: "cGl4LWltYWdl",
          },
        },
      });
    }
    if (url === "https://api.mercadopago.com/v1/payments/123456789" && method === "GET") {
      return Response.json(payment);
    }
    return Response.json({ message: "unexpected" }, { status: 404 });
  }) as typeof fetch;
  return { calls, fetcher, payment };
}

async function ownerWithOrg(server: TestServer) {
  const owner = browser(server);
  await signUp(owner, "owner@example.com");
  const res = await owner("/api/app/organizations", { json: { name: "Acme" } });
  const { organization } = (await res.json()) as { organization: { id: string } };
  return { owner, orgId: organization.id };
}

describe("first-party Pix billing", () => {
  test("checkout creates a discounted Pix order and a signed webhook activates the tenant once", async () => {
    const mp = mercadoPagoMock();
    t = await createTestServer({ env: ENV, http: mp.fetcher });
    const { owner, orgId } = await ownerWithOrg(t);

    const before = (await (await owner("/api/app/me")).json()) as {
      organizations: { id: string; standing: { state: string; reason: string | null } }[];
    };
    expect(before.organizations.find((org) => org.id === orgId)?.standing).toMatchObject({
      state: "hold",
      reason: "payment",
    });

    const authConfig = (await (await owner("/api/app/auth-config")).json()) as { billingProvider?: string | null };
    expect(authConfig.billingProvider).toBe("mercadopago");
    const publicPlans = await t.app.request("/api/billing/plans");
    expect(publicPlans.status).toBe(200);
    const plans = (await (await owner("/api/billing/plans")).json()) as {
      enabled: boolean;
      launchDiscountPercent: number;
      plans: { planType: string; amountCents: number; baseAmountCents: number; bestValue?: boolean }[];
    };
    expect(plans).toMatchObject({ enabled: true, launchDiscountPercent: 30 });
    expect(plans.plans).toEqual([
      expect.objectContaining({ planType: "monthly", amountCents: 1050, baseAmountCents: 1500 }),
      expect.objectContaining({ planType: "quarterly", amountCents: 2660, baseAmountCents: 3800 }),
      expect.objectContaining({ planType: "semi_annual", amountCents: 4760, baseAmountCents: 6800 }),
      expect.objectContaining({ planType: "annual", amountCents: 8260, baseAmountCents: 11800, bestValue: true }),
    ]);

    const bad = await owner("/api/billing/checkout", { json: { orgId, planType: "monthly" }, origin: null });
    expect(bad.status).toBe(403);
    const checkout = await owner("/api/billing/checkout", { json: { orgId, plan_type: "monthly" } });
    expect(checkout.status).toBe(200);
    const order = (await checkout.json()) as {
      orderId: string;
      amountCents: number;
      qrCodeText: string;
      qrCodeBase64: string;
    };
    expect(order).toMatchObject({
      amountCents: 1050,
      qrCodeText: "000201pix-copy-paste",
      qrCodeBase64: "cGl4LWltYWdl",
    });
    const post = mp.calls.find((call) => call.method === "POST");
    expect(post?.idempotency).toBe(order.orderId);
    expect(post?.body).toMatchObject({
      transaction_amount: 10.5,
      payment_method_id: "pix",
      payer: { email: "owner@example.com" },
      external_reference: order.orderId,
    });

    const sig = signature("123456789");
    const denied = await t.app.request("/api/webhooks/mercadopago", {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": "req-1", "x-signature": "ts=1,v1=bad" },
      body: JSON.stringify({ type: "payment", data: { id: "123456789" } }),
    });
    expect(denied.status).toBe(401);
    expect(mp.calls.filter((call) => call.url.includes("/v1/payments/123456789"))).toHaveLength(0);

    const webhook = await t.app.request("/api/webhooks/mercadopago", {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": "req-1", "x-signature": sig.header },
      body: JSON.stringify({ type: "payment", data: { id: "123456789" } }),
    });
    expect(webhook.status).toBe(200);
    const [storedOrder] = await t.db
      .select()
      .from(schema.paymentOrders)
      .where(eq(schema.paymentOrders.id, order.orderId));
    expect(storedOrder?.status).toBe("approved");
    const [subscription] = await t.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.orgId, orgId));
    expect(subscription).toMatchObject({ planType: "monthly", status: "active" });
    const me = (await (await owner("/api/app/me")).json()) as {
      organizations: { id: string; standing: { state: string; reason: string | null } }[];
    };
    expect(me.organizations.find((org) => org.id === orgId)?.standing).toMatchObject({ state: "active", reason: null });

    const firstExpires = subscription?.expiresAt;
    const again = await t.app.request("/api/webhooks/mercadopago", {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": "req-1", "x-signature": sig.header },
      body: JSON.stringify({ type: "payment", data: { id: "123456789" } }),
    });
    expect(again.status).toBe(200);
    const [unchanged] = await t.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.orgId, orgId));
    expect(unchanged?.expiresAt).toEqual(firstExpires);

    const polled = await owner(`/api/billing/orders/${order.orderId}`);
    expect(polled.status).toBe(200);
    expect(await polled.json()).toMatchObject({
      order: { orderId: order.orderId, status: "approved" },
      subscription: { status: "active", planType: "monthly" },
    });
  });

  test("a signed webhook whose payment does not match the Pix order never activates it", async () => {
    const mp = mercadoPagoMock();
    t = await createTestServer({ env: ENV, http: mp.fetcher });
    const { owner, orgId } = await ownerWithOrg(t);
    const checkout = await owner("/api/billing/checkout", { json: { orgId, planType: "monthly" } });
    const order = (await checkout.json()) as { orderId: string };
    mp.payment.transaction_amount = 1;

    const sig = signature("123456789");
    const webhook = await t.app.request("/api/webhooks/mercadopago", {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": "req-1", "x-signature": sig.header },
      body: JSON.stringify({ type: "payment", data: { id: "123456789" } }),
    });
    expect(webhook.status).toBe(400);
    const [storedOrder] = await t.db
      .select()
      .from(schema.paymentOrders)
      .where(eq(schema.paymentOrders.id, order.orderId));
    expect(storedOrder?.status).toBe("pending");
    expect((await owner("/api/app/me")).status).toBe(200);
    const [subscription] = await t.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.orgId, orgId));
    expect(subscription).toBeUndefined();
  });

  test("members without billing permission cannot checkout or read another tenant's order", async () => {
    const mp = mercadoPagoMock();
    t = await createTestServer({ env: ENV, http: mp.fetcher });
    const { owner, orgId } = await ownerWithOrg(t);
    await setBillingHold({ db: t.db }, orgId, null);
    const member = await joinByInvitation(t, owner, orgId, "member@example.com");
    expect((await member("/api/billing/checkout", { json: { orgId, planType: "annual" } })).status).toBe(403);
    const checkout = await owner("/api/billing/checkout", { json: { orgId, planType: "annual" } });
    const order = (await checkout.json()) as { orderId: string };
    expect((await member(`/api/billing/orders/${order.orderId}`)).status).toBe(403);
    expect((await member(`/api/billing/subscriptions/${orgId}`)).status).toBe(403);
  });
});
