import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "@hono/zod-openapi";
import { eq, schema } from "@talos/db";
import {
  activateApprovedOrder,
  fillOrderFromProvider,
  LAUNCH_DISCOUNT_PERCENT,
  pixBillingConfigured,
  planPrices,
  priceForPlan,
  rejectOrder,
} from "@talos/engine/billing-pix";
import { requirePermission } from "@talos/engine/organizations";
import { setBillingHold } from "@talos/engine/standing";
import { apiError } from "../http/errors";
import { type AppDeps, createAppRouter, requireSession } from "./app/context";

const { paymentOrders, subscriptions } = schema;
const MP_API = "https://api.mercadopago.com";
const FINAL_REJECTED = new Set(["rejected", "cancelled", "refunded", "charged_back"]);

export class MercadoPagoError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function mpRequest(fetcher: typeof fetch, token: string, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  if (init.body) headers.set("content-type", "application/json");
  const res = await fetcher(`${MP_API}${path}`, { ...init, headers });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) throw new MercadoPagoError(res.status, `Mercado Pago answered ${res.status}`);
  return body;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const paymentIdOf = (body: unknown) => {
  const id = record(body)?.id;
  return typeof id === "number" || typeof id === "string" ? String(id) : null;
};
const pixOf = (body: unknown) => {
  const transaction = record(record(record(body)?.point_of_interaction)?.transaction_data);
  return { qrCodeText: text(transaction?.qr_code), qrCodeBase64: text(transaction?.qr_code_base64) };
};

/** The webhook signature Mercado Pago documents: HMAC-SHA256 of `id:<data.id>;request-id:<id>;ts:<ts>;`. */
export function validMercadoPagoSignature(input: {
  secret: string;
  paymentId: string;
  requestId: string | null;
  signature: string | null;
}): boolean {
  if (!input.requestId || !input.signature) return false;
  const parts = new Map(
    input.signature
      .split(",")
      .map((part) => part.trim().split("=", 2) as [string, string])
      .filter(([key, value]) => key && value),
  );
  const ts = parts.get("ts");
  const v1 = parts.get("v1");
  if (!ts || !v1 || !/^[a-f0-9]{64}$/i.test(v1)) return false;
  const manifest = `id:${input.paymentId};request-id:${input.requestId};ts:${ts};`;
  const expected = createHmac("sha256", input.secret).update(manifest).digest();
  const given = Buffer.from(v1, "hex");
  return expected.length === given.length && timingSafeEqual(expected, given);
}

const PlanType = z.enum(schema.SUBSCRIPTION_PLANS);
const planAnswer = (price: ReturnType<typeof priceForPlan>) => ({
  ...price,
  currency: "BRL" as const,
  launchDiscountPercent: price.discounted ? LAUNCH_DISCOUNT_PERCENT : 0,
});
const orderAnswer = (order: typeof paymentOrders.$inferSelect) => ({
  orderId: order.id,
  orgId: order.orgId,
  planType: order.planType,
  amountCents: order.amountCents,
  currency: order.currency,
  status: order.status,
  qrCodeText: order.qrCodeText,
  qrCodeBase64: order.qrCodeBase64,
  createdAt: order.createdAt.toISOString(),
});
const subscriptionAnswer = (subscription: typeof subscriptions.$inferSelect | undefined) =>
  subscription
    ? {
        planType: subscription.planType,
        status: subscription.status,
        startsAt: subscription.startsAt.toISOString(),
        expiresAt: subscription.expiresAt.toISOString(),
      }
    : null;

/** First-party Pix billing at the exact `/api/billing/*` paths (docs/adr/9015-mercadopago-pix-subscriptions.md). */
export function billingPixRoutes(deps: AppDeps) {
  const { db, config } = deps;
  const app = createAppRouter(deps);
  const session = requireSession(deps.auth);
  const fetcher = deps.extras?.http ?? fetch;

  app.get("/plans", (c) => {
    const now = new Date();
    return c.json({
      enabled: pixBillingConfigured(config),
      launchDiscountPercent: LAUNCH_DISCOUNT_PERCENT,
      launchDiscountEndsAt: config.BILLING_LAUNCH_DISCOUNT_ENDS_AT ?? null,
      plans: planPrices(now, config.BILLING_LAUNCH_DISCOUNT_ENDS_AT).map(planAnswer),
    });
  });

  app.post("/checkout", session, async (c) => {
    const accessToken = config.MERCADOPAGO_ACCESS_TOKEN;
    if (!pixBillingConfigured(config) || !accessToken) return apiError(c, 404, "billing.off", "Pix billing is off");
    const parsed = z
      .object({ orgId: z.uuid(), planType: PlanType.optional(), plan_type: PlanType.optional() })
      .safeParse(await c.req.json().catch(() => null));
    const orgId = parsed.success ? parsed.data.orgId : null;
    const planType = parsed.success ? (parsed.data.planType ?? parsed.data.plan_type) : null;
    if (!orgId || !planType) return apiError(c, 400, "invalid_body", "Send orgId and planType");
    const user = c.get("user");
    await requirePermission(db, user.id, orgId, "manage_billing");
    const price = priceForPlan(planType, new Date(), config.BILLING_LAUNCH_DISCOUNT_ENDS_AT);
    const [order] = await db
      .insert(paymentOrders)
      .values({ orgId, planType, amountCents: price.amountCents, currency: "BRL" })
      .returning();
    if (!order) return apiError(c, 500, "billing.failed", "Could not create the payment order");

    let payment: unknown;
    try {
      payment = await mpRequest(fetcher, accessToken, "/v1/payments", {
        method: "POST",
        headers: { "x-idempotency-key": order.id },
        body: JSON.stringify({
          transaction_amount: price.amountCents / 100,
          description: `TALOS ${planType} subscription`,
          payment_method_id: "pix",
          payer: { email: user.email },
          external_reference: order.id,
          notification_url: `${config.PUBLIC_URL.replace(/\/+$/, "")}/api/webhooks/mercadopago`,
          metadata: { order_id: order.id, org_id: orgId, plan_type: planType },
        }),
      });
    } catch (error) {
      deps.log?.warn("mercado pago checkout failed", { error: String(error), orgId });
      return apiError(c, 502, "billing.provider", "Mercado Pago did not create the Pix payment");
    }
    const providerPaymentId = paymentIdOf(payment);
    const pix = pixOf(payment);
    if (!providerPaymentId || !pix.qrCodeText || !pix.qrCodeBase64) {
      deps.log?.warn("mercado pago checkout missed pix data", { orgId, hasPaymentId: Boolean(providerPaymentId) });
      return apiError(c, 502, "billing.provider", "Mercado Pago did not return the Pix code");
    }
    const updated = await fillOrderFromProvider(db, order.id, { providerPaymentId, ...pix });
    return c.json(orderAnswer(updated ?? { ...order, providerPaymentId, ...pix }), 200);
  });

  app.get("/orders/:orderId", session, async (c) => {
    const [order] = await db
      .select()
      .from(paymentOrders)
      .where(eq(paymentOrders.id, c.req.param("orderId")))
      .limit(1);
    if (!order) return apiError(c, 404, "billing.order_missing", "No such payment order");
    await requirePermission(db, c.get("user").id, order.orgId, "manage_billing");
    const [subscription] = await db.select().from(subscriptions).where(eq(subscriptions.orgId, order.orgId)).limit(1);
    return c.json({ order: orderAnswer(order), subscription: subscriptionAnswer(subscription) }, 200);
  });

  app.get("/subscriptions/:orgId", session, async (c) => {
    const orgId = c.req.param("orgId");
    await requirePermission(db, c.get("user").id, orgId, "manage_billing");
    const [subscription] = await db.select().from(subscriptions).where(eq(subscriptions.orgId, orgId)).limit(1);
    return c.json({ subscription: subscriptionAnswer(subscription) }, 200);
  });

  return app;
}

/** Mercado Pago payment notices, public but HMAC-checked before the provider is asked for the payment itself. */
export async function handleMercadoPagoWebhook(deps: AppDeps, request: Request): Promise<Response> {
  const { config, db } = deps;
  const secret = config.MERCADOPAGO_WEBHOOK_SECRET;
  const token = config.MERCADOPAGO_ACCESS_TOKEN;
  if (!secret || !token || !pixBillingConfigured(config)) return Response.json({ error: "not found" }, { status: 404 });
  const url = new URL(request.url);
  const body = record(await request.json().catch(() => null));
  const topic = url.searchParams.get("type") ?? url.searchParams.get("topic") ?? text(body?.type) ?? text(body?.topic);
  if (topic !== "payment") return Response.json({ ok: true, ignored: true }, { status: 202 });
  const data = record(body?.data);
  const paymentId = url.searchParams.get("data.id") ?? url.searchParams.get("id") ?? text(data?.id) ?? text(body?.id);
  if (!paymentId) return Response.json({ error: "missing payment id" }, { status: 400 });
  const valid = validMercadoPagoSignature({
    secret,
    paymentId,
    requestId: request.headers.get("x-request-id"),
    signature: request.headers.get("x-signature"),
  });
  if (!valid) return Response.json({ error: "bad signature" }, { status: 401 });

  const fetcher = deps.extras?.http ?? fetch;
  let payment: unknown;
  try {
    payment = await mpRequest(fetcher, token, `/v1/payments/${encodeURIComponent(paymentId)}`);
  } catch (error) {
    deps.log?.warn("mercado pago webhook lookup failed", { error: String(error) });
    return Response.json({ error: "provider unavailable" }, { status: 502 });
  }
  const paymentObject = record(payment);
  const externalReference = text(paymentObject?.external_reference);
  const providerPaymentId = paymentIdOf(payment);
  if (!providerPaymentId || providerPaymentId !== paymentId)
    return Response.json({ error: "payment mismatch" }, { status: 400 });

  const rows = externalReference
    ? await db.select().from(paymentOrders).where(eq(paymentOrders.id, externalReference)).limit(1)
    : await db.select().from(paymentOrders).where(eq(paymentOrders.providerPaymentId, providerPaymentId)).limit(1);
  const [order] = rows;
  if (!order) return Response.json({ error: "unknown order" }, { status: 404 });
  if (order.providerPaymentId && order.providerPaymentId !== providerPaymentId)
    return Response.json({ error: "payment mismatch" }, { status: 400 });
  if (!order.providerPaymentId) {
    await db.update(paymentOrders).set({ providerPaymentId }).where(eq(paymentOrders.id, order.id));
  }

  const status = text(paymentObject?.status);
  if (status === "approved") {
    const amount = paymentObject?.transaction_amount;
    const amountCents = typeof amount === "number" && Number.isFinite(amount) ? Math.round(amount * 100) : null;
    const currency = text(paymentObject?.currency_id);
    const method = text(paymentObject?.payment_method_id);
    if (amountCents !== order.amountCents || currency !== order.currency || method !== "pix") {
      deps.log?.warn("mercado pago payment does not match the order", { orgId: order.orgId, orderId: order.id });
      return Response.json({ error: "payment mismatch" }, { status: 400 });
    }
    const activated = await activateApprovedOrder(db, order.id);
    if (activated) await setBillingHold({ db, pubsub: deps.adapters.pubsub }, order.orgId, null);
  } else if (status && FINAL_REJECTED.has(status)) {
    await rejectOrder(db, order.id);
  }
  return Response.json({ ok: true, status: status ?? "unknown" }, { status: 200 });
}
