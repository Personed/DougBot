import { createPublicKey, timingSafeEqual, verify } from "node:crypto";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  AGENT_MAIL_MAX_BYTES,
  AgentMailSignatureError,
  ComposioSignatureError,
  type ComposioWebhookEvent,
  WhatsAppGatewayError,
  whatsmeowWebhookAuthorization,
} from "@talos/adapters";
import { agentMailRelayServing, connectorOAuthApps } from "@talos/config";
import { portalTasksNow } from "@talos/engine/approval-portal-tasks";
import { forwardRelayEvent } from "@talos/engine/composio-relay";
import { handleMetaCallback, handleTelegramWebhook } from "@talos/engine/connectors/native/index";
import { openConnectorMedia } from "@talos/engine/connectors/native/media";
import { ConflictError, ForbiddenError, NotFoundError, TooManyError, ValidationError } from "@talos/engine/errors";
import { receiveAgentMail } from "@talos/engine/mail/agent-mailbox";
import { handleComposioWebhook, pollGoogleMailboxByAddress } from "@talos/engine/mail/inbound";
import {
  handlePhoneCallEvent,
  handlePhoneCallReport,
  handlePhoneVerifyReport,
  type PhoneCallEventPayload,
  type PhoneCallReport,
} from "@talos/engine/phone-calls";
import { HOOK_LIMIT_PER_IP, receiveRoutineHook } from "@talos/engine/routine-hooks";
import {
  addGitHubRepoHook,
  createWebhookEndpoint,
  ensureWebhookEndpoint,
  ForbiddenSignatureError,
  handleWebhook,
  setWebhookSecret,
  WEBHOOK_PROVIDERS,
  type WebhookProvider,
  webhookSetup,
} from "@talos/engine/webhooks";
import { whatsappStickerFile } from "@talos/engine/whatsapp/conversations";
import {
  handleMetaWhatsAppWebhook,
  handleTrustedWhatsAppEvent,
  verifyMetaWhatsAppWebhook,
  whatsappHookKnown,
} from "@talos/engine/whatsapp/inbound";
import {
  PORTAL_NOTICE_KEY_MAX,
  PORTAL_NOTICE_PHONE,
  PORTAL_NOTICE_TEXT_MAX,
  portalNoticeRecipients,
  sendPortalWhatsApp,
} from "@talos/engine/whatsapp/portal-notice";
import { requestLimitIp } from "../http/client-ip";
import { apiError } from "../http/errors";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  OrgParams,
  requireSession,
  routineConnectorDeps,
  routineHookDeps,
  security,
  whatsappDeps,
} from "./app/context";
import { WHATSAPP_NEW_CHATS_PER_NUMBER } from "./app/whatsapp";

/** A call's transcript: up to 400 lines of 2,000 characters, with room for the JSON around them. */
const PHONE_REPORT_MAX = 1024 * 1024;
const PHONE_EVENT_MAX = 256 * 1024;
const PHONE_VERIFY_MAX = 16 * 1024;

import { enqueueRelayedAgentMail } from "@talos/engine";
import { githubAccess } from "./github-app";
import { readWebhookBytes, readWebhookText } from "./webhook-body";

/**
 * The largest event the WhatsApp gateway may post. Files never ride on events (`WEBHOOK_FILES=false` at the gateway,
 * and the parser drops an inline copy anyway): the large ones are pieces of a number's history, thousands of
 * messages with their small previews. Read only for an address a number listens at.
 */
const WHATSAPP_EVENT_MAX = 64 * 1024 * 1024;

/** The largest event Meta posts: files never ride on it. */
const META_EVENT_MAX = 4 * 1024 * 1024;

/** The largest notice the approval portal may post: a number, a short text and a key. */
const PORTAL_NOTICE_BODY_MAX = 16 * 1024;
/** `{ to, text, key? }`: the recipient's digits (E.164 without the plus), the words and an idempotency key. */
const PortalNotice = z.object({
  to: z.string().regex(PORTAL_NOTICE_PHONE),
  text: z.string().min(1).max(PORTAL_NOTICE_TEXT_MAX),
  key: z.string().min(1).max(PORTAL_NOTICE_KEY_MAX).nullish(),
});

/** What a routine's address answers when it refuses a call (English: the caller is a program). */
const HOOK_REFUSALS = {
  invalid_order: "Send a JSON order with orderId, sku and quantity",
  not_found: "No routine is listening at this address",
  invalid_signature: "The signature doesn't match the routine's signing secret",
  too_large: "The body is larger than 256 KB",
  rate_limited: "Too many calls. Try again in a minute.",
  usage_cap: "Usage cap reached. Retry after the cap resets.",
  guardrail_paused: "Paused by the workspace's administrators.",
} as const;

const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_JWKS_TTL_MS = 5 * 60_000;
const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

type GoogleJwk = Record<string, unknown> & { kid?: string };
let cachedGoogleJwks: { url: string; fetchedAt: number; keys: GoogleJwk[] } | null = null;

/** Clears cached Google JWKS entries (intended for tests). */
export function resetGoogleJwksCache() {
  cachedGoogleJwks = null;
}

async function fetchGoogleJwks(http: typeof fetch, force = false): Promise<GoogleJwk[]> {
  if (!force && cachedGoogleJwks && Date.now() - cachedGoogleJwks.fetchedAt < GOOGLE_JWKS_TTL_MS) {
    return cachedGoogleJwks.keys;
  }
  const res = await http(GOOGLE_JWKS_URL, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Google JWKS HTTP ${res.status}`);
  const data = (await res.json()) as { keys?: GoogleJwk[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  cachedGoogleJwks = { url: GOOGLE_JWKS_URL, fetchedAt: Date.now(), keys };
  return keys;
}

/** Verifies Google Cloud Pub/Sub push OIDC RS256 bearer JWT (`Authorization: Bearer ...`). */
export async function verifyGooglePubSubJwt(
  authHeader: string | undefined,
  options: { audience?: string; http?: typeof fetch; now?: () => Date } = {},
): Promise<{ email?: string; aud?: string } | null> {
  const token = authHeader?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  let header: { alg?: string; kid?: string };
  let payload: { iss?: string; aud?: string; exp?: number; nbf?: number; email?: string };
  try {
    header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (header.alg !== "RS256" || !header.kid) return null;
  if (!payload.iss || !GOOGLE_ISSUERS.has(payload.iss)) return null;
  const nowSec = Math.floor((options.now?.() ?? new Date()).getTime() / 1000);
  if (typeof payload.exp !== "number" || payload.exp < nowSec - 30) return null;
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + 30) return null;
  if (options.audience && payload.aud !== options.audience) return null;

  const http = options.http ?? fetch;
  let keys = await fetchGoogleJwks(http).catch(() => [] as GoogleJwk[]);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchGoogleJwks(http, true).catch(() => [] as GoogleJwk[]);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) return null;
  try {
    const key = createPublicKey({ key: jwk as never, format: "jwk" });
    const ok = verify("RSA-SHA256", Buffer.from(`${headerB64}.${payloadB64}`), key, Buffer.from(sigB64, "base64url"));
    return ok ? payload : null;
  } catch {
    return null;
  }
}

/**
 * Incoming webhooks: `POST /api/webhooks/{provider}/{endpointId}` (public,
 * signature-checked; no session), and the admin endpoint that creates one.
 */
export function registerWebhookReceiver(api: OpenAPIHono, deps: AppDeps) {
  const oauthApps = connectorOAuthApps(deps.config);
  const webhookDeps = {
    db: deps.db,
    keyWrappers: [deps.adapters.keyWrapper, ...deps.adapters.legacyKeyWrappers],
    // A Frame.io event's comment or file is read through the workspace's Frame.io connection before routines run.
    connectors: routineConnectorDeps(deps),
  };
  api.post("/webhooks/google/gmail", async (c) => {
    if (!deps.config.CONNECTOR_GOOGLE_PUBSUB_TOPIC) return c.json({ error: "not found" }, 404);
    const verified = await verifyGooglePubSubJwt(c.req.header("authorization"), {
      audience: deps.config.CONNECTOR_GOOGLE_WEBHOOK_AUDIENCE,
      http: deps.extras?.http,
    });
    if (!verified) return c.json({ error: "unauthorized" }, 401);
    const raw = await readWebhookText(c.req.raw, 256 * 1024);
    if (raw === null) return c.json({ error: "too large" }, 413);
    let bodyJson: { message?: { data?: string } };
    try {
      bodyJson = JSON.parse(raw) as { message?: { data?: string } };
    } catch {
      return c.json({ error: "invalid body" }, 400);
    }
    const encoded = bodyJson.message?.data;
    if (typeof encoded !== "string" || !encoded) return c.json({ ok: true, checked: 0, fired: 0 }, 202);
    let notice: { emailAddress?: string; historyId?: string | number };
    try {
      notice = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
    } catch {
      return c.json({ error: "invalid data" }, 400);
    }
    if (!notice.emailAddress) return c.json({ ok: true, checked: 0, fired: 0 }, 202);
    const result = await pollGoogleMailboxByAddress(
      {
        db: deps.db,
        keyWrappers: [deps.adapters.keyWrapper, ...deps.adapters.legacyKeyWrappers],
        mail: deps.adapters.mail,
        oauthApps,
        publicUrl: deps.config.PUBLIC_URL,
        http: deps.extras?.http,
        resolveHost: deps.extras?.resolveHost,
      },
      notice.emailAddress,
    );
    if (result.fired > 0) deps.wakeWorkers?.();
    return c.json({ ok: true, checked: result.checked, fired: result.fired }, 202);
  });
  // The approval portal's bridge saying something changed there (ADR 9001 §12): its cards and their tasks are put in
  // step now instead of at the worker's next tick. It carries nothing: the bearer token is the one this server calls
  // the bridge with, and what changed is read from the bridge.
  api.post("/webhooks/approval-portal", (c) => {
    const portal = deps.adapters.approvalPortal;
    const token = deps.config.APPROVAL_PORTAL_TOKEN;
    if (!portal || !token) return c.json({ error: "not found" }, 404);
    const given = Buffer.from(c.req.header("authorization") ?? "");
    const wanted = Buffer.from(`Bearer ${token}`);
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    portalTasksNow({ db: deps.db, pubsub: deps.adapters.pubsub, log: deps.log }, portal, () => deps.wakeWorkers?.());
    return c.json({ ok: true }, 202);
  });
  // Agents' own mailboxes (docs/adr/doug-0134-agent-mailbox.md): one message from the Cloudflare Email Worker, signed
  // with AGENT_MAIL_SECRET. 404 says the address doesn't exist (the Worker bounces it); 503 that mailboxes are off here
  // or the installation it is for has as much waiting as it may (the Worker keeps the message and tries again). On a
  // server that runs DougBot's mail relay, an address none of its mailboxes has may be another installation's: the
  // message waits for it in the relay's queue (addendum 2026-12-11). A server whose own mailboxes are on the relay
  // takes no Worker's message.
  api.post("/webhooks/agent-mail", async (c) => {
    const agentMail = deps.adapters.mail?.agentMail;
    if (!agentMail || agentMail.mode === "relay") return c.json({ error: "agent mailboxes are off" }, 503);
    const raw = await readWebhookBytes(c.req.raw, AGENT_MAIL_MAX_BYTES);
    if (raw === null) return c.json({ error: "too large" }, 413);
    try {
      const r = await receiveAgentMail({ db: deps.db, mail: deps.adapters.mail }, c.req.raw.headers, raw);
      if (r.outcome === "unknown") {
        if (!agentMailRelayServing(deps.config)) return c.json({ error: "unknown address" }, 404);
        const relayed = await enqueueRelayedAgentMail(
          { db: deps.db, mail: deps.adapters.mail, pubsub: deps.adapters.pubsub },
          c.req.raw.headers,
          raw,
        );
        if (relayed.outcome === "unknown") return c.json({ error: "unknown address" }, 404);
        if (relayed.outcome === "full") return c.json({ error: "the installation's queue is full" }, 503);
        return c.json({ ok: true, outcome: relayed.outcome, id: relayed.id }, 200);
      }
      if (r.fired > 0) deps.wakeWorkers?.();
      return c.json({ ok: true, outcome: r.outcome, id: r.messageId }, 200);
    } catch (error) {
      if (error instanceof AgentMailSignatureError) return c.json({ error: "invalid signature" }, 401);
      throw error;
    }
  });
  // Composio (ADR 0038): new mail for routines, expired accounts. One endpoint for the whole server,
  // signed with the subscription's secret (checked by the Composio client). Before the generic route.
  api.post("/webhooks/composio", async (c) => {
    const raw = await readWebhookText(c.req.raw, 1_000_000);
    if (raw === null) return c.json({ error: "too large" }, 413);
    try {
      // On TALOS's connector relay, another installation's event is handed on to it
      // (docs/adr/doug-0072-connectors-via-talos.md).
      const forward =
        deps.config.COMPOSIO_RELAY_SERVE === "on" && deps.config.COMPOSIO_API_KEY
          ? (event: ComposioWebhookEvent, body: string) => forwardRelayEvent(deps.db, event, body)
          : undefined;
      const result = await handleComposioWebhook(
        { db: deps.db, mail: deps.adapters.mail },
        c.req.raw.headers,
        raw,
        forward,
      );
      if (forward && result.fired === 0) deps.wakeWorkers?.();
      if (result.fired > 0) deps.wakeWorkers?.();
      return c.json({ ok: true, type: result.type, fired: result.fired }, 202);
    } catch (error) {
      if (error instanceof ComposioSignatureError) return c.json({ error: "invalid signature" }, 401);
      if (error instanceof NotFoundError) return c.json({ error: "not found" }, 404);
      if (error instanceof SyntaxError) return c.json({ error: "invalid body" }, 400);
      throw error;
    }
  });
  // A sticker's picture, fetched by the gateway when it is asked to send one: no session, only the signature
  // `sendWhatsAppSticker` put in the address, good for two minutes.
  api.get("/webhooks/whatsapp-sticker/:messageId", async (c) => {
    try {
      const file = await whatsappStickerFile(
        whatsappDeps(deps),
        c.req.param("messageId"),
        Number(c.req.query("e")),
        c.req.query("s") ?? "",
      );
      return new Response(file.bytes, {
        headers: {
          "Content-Type": "image/webp",
          "Content-Length": String(file.bytes.byteLength),
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    } catch {
      // Whatever went wrong, the address says nothing about it.
      return c.json({ error: "not found" }, 404);
    }
  });
  // The whatsmeow gateway's events. The fixed path carries no credential: edge request analytics can show paths.
  // A webhook credential derived from the admin key in Authorization keeps large bodies out; the envelope's instance token then scopes
  // the event to its number.
  api.post("/webhooks/whatsapp", async (c) => {
    const token = deps.config.WHATSAPP_GATEWAY_KEY;
    if (!token) return c.json({ error: "not found" }, 404);
    const given = Buffer.from(c.req.header("authorization") ?? "");
    const wanted = Buffer.from(whatsmeowWebhookAuthorization(token));
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const raw = await readWebhookText(c.req.raw, WHATSAPP_EVENT_MAX);
    if (raw === null) return c.json({ error: "too large" }, 413);
    try {
      const result = await handleTrustedWhatsAppEvent(whatsappDeps(deps), JSON.parse(raw));
      return c.json({ ok: true, kind: result.kind }, 200);
    } catch (error) {
      if (error instanceof NotFoundError) return c.json({ error: "not found" }, 404);
      if (error instanceof SyntaxError) return c.json({ error: "invalid body" }, 400);
      throw error;
    }
  });
  // A number of Meta's Cloud API (docs/adr/doug-0001-whatsapp-numbers.md): Meta asks first whether the address is the
  // number's (its verify token), then posts events there, signed with the app secret where the number keeps one.
  api.get("/webhooks/whatsapp-meta/:secret", async (c) => {
    try {
      const challenge = await verifyMetaWhatsAppWebhook(whatsappDeps(deps), c.req.param("secret"), {
        mode: c.req.query("hub.mode"),
        verifyToken: c.req.query("hub.verify_token"),
        challenge: c.req.query("hub.challenge"),
      });
      return c.text(challenge, 200, { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
    } catch (error) {
      if (error instanceof NotFoundError) return c.json({ error: "not found" }, 404);
      if (error instanceof ForbiddenError) return c.json({ error: "forbidden" }, 403);
      throw error;
    }
  });
  api.post("/webhooks/whatsapp-meta/:secret", async (c) => {
    const secret = c.req.param("secret");
    // Nobody who doesn't hold a number's secret makes the server read a body.
    if (!(await whatsappHookKnown(whatsappDeps(deps), secret, "meta"))) return c.json({ error: "not found" }, 404);
    const raw = await readWebhookBytes(c.req.raw, META_EVENT_MAX);
    if (raw === null) return c.json({ error: "too large" }, 413);
    try {
      const result = await handleMetaWhatsAppWebhook(
        whatsappDeps(deps),
        secret,
        raw,
        c.req.header("x-hub-signature-256"),
      );
      deps.wakeWorkers?.();
      return c.json({ ok: true, events: result.events }, 200);
    } catch (error) {
      if (error instanceof NotFoundError) return c.json({ error: "not found" }, 404);
      if (error instanceof ForbiddenError) {
        deps.log?.warn("Meta WhatsApp webhook refused", { reason: "signature" });
        return c.json({ error: "invalid signature" }, 403);
      }
      if (error instanceof SyntaxError || error instanceof ValidationError) {
        return c.json({ error: "invalid body" }, 400);
      }
      deps.log?.error("Meta WhatsApp webhook failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  });
  // A phone call's end, reported by the calling service to the one-use address the call went out with
  // (docs/adr/doug-0035-phone-calls.md): what was said goes back to the agent, in the conversation that asked for it.
  api.post("/webhooks/phone-call/:callId/:secret", async (c) => {
    const phone = deps.extras?.phone;
    const callId = c.req.param("callId");
    if (!phone || !/^[0-9a-f-]{36}$/i.test(callId)) return c.json({ error: "not found" }, 404);
    const raw = await readWebhookText(c.req.raw, PHONE_REPORT_MAX);
    if (raw === null) return c.json({ error: "too large" }, 413);
    let report: unknown;
    try {
      report = JSON.parse(raw);
    } catch {
      return c.json({ error: "invalid body" }, 400);
    }
    if (!report || typeof report !== "object") return c.json({ error: "invalid body" }, 400);
    const ok = await handlePhoneCallReport(phone, callId, c.req.param("secret"), report as PhoneCallReport);
    return ok ? c.json({ ok: true }, 200) : c.json({ error: "not found" }, 404);
  });
  // Incremental live events during a phone call (answered, spoken line, taken_over, wrapping_up).
  api.post("/webhooks/phone-call/:callId/:secret/event", async (c) => {
    const phone = deps.extras?.phone;
    const callId = c.req.param("callId");
    if (!phone || !/^[0-9a-f-]{36}$/i.test(callId)) return c.json({ error: "not found" }, 404);
    const raw = await readWebhookText(c.req.raw, PHONE_EVENT_MAX);
    if (raw === null) return c.json({ error: "too large" }, 413);
    let event: unknown;
    try {
      event = JSON.parse(raw);
    } catch {
      return c.json({ error: "invalid body" }, 400);
    }
    if (!event || typeof event !== "object") return c.json({ error: "invalid body" }, 400);
    const ok = await handlePhoneCallEvent(phone, callId, c.req.param("secret"), event as PhoneCallEventPayload);
    return ok ? c.json({ ok: true }, 200) : c.json({ error: "not found" }, 404);
  });
  // Verification outcome for a person's Verified Caller ID check.
  api.post("/webhooks/phone-verify/:userId/:secret", async (c) => {
    const phone = deps.extras?.phone;
    const userId = c.req.param("userId");
    if (!phone || !userId || userId.length > 128) return c.json({ error: "not found" }, 404);
    const raw = await readWebhookText(c.req.raw, PHONE_VERIFY_MAX);
    if (raw === null) return c.json({ error: "too large" }, 413);
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return c.json({ error: "invalid body" }, 400);
    }
    if (!payload || typeof payload !== "object") return c.json({ error: "invalid body" }, 400);
    const ok = await handlePhoneVerifyReport(phone, userId, c.req.param("secret"), payload as { status?: unknown });
    return ok ? c.json({ ok: true }, 200) : c.json({ error: "not found" }, 404);
  });
  // The approval portal's notices on WhatsApp (docs/adr/doug-0001-whatsapp-numbers.md, addendum 2026-11-16): the
  // portal runs on another server and asks this one to send a short text from a connected number, to one of the few
  // numbers allowed. Off (404) without its three settings. Before the generic route, which its two segments match.
  api.post("/webhooks/approval-portal/whatsapp", async (c) => {
    const token = deps.config.PORTAL_WHATSAPP_TOKEN;
    const from = deps.config.PORTAL_WHATSAPP_FROM;
    const allowed = portalNoticeRecipients(deps.config.PORTAL_WHATSAPP_TO);
    if (!token || !from || allowed.length === 0) return c.json({ error: "not found" }, 404);
    const given = Buffer.from(c.req.header("authorization") ?? "");
    const wanted = Buffer.from(`Bearer ${token}`);
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const raw = await readWebhookText(c.req.raw, PORTAL_NOTICE_BODY_MAX);
    if (raw === null) return c.json({ error: "too large" }, 413);
    let notice: z.infer<typeof PortalNotice>;
    try {
      const parsed = PortalNotice.safeParse(JSON.parse(raw));
      if (!parsed.success) return c.json({ error: "invalid body" }, 400);
      notice = parsed.data;
    } catch {
      return c.json({ error: "invalid body" }, 400);
    }
    if (!allowed.includes(notice.to)) return c.json({ error: "recipient not allowed" }, 403);
    try {
      const sent = await sendPortalWhatsApp(whatsappDeps(deps), {
        from,
        to: notice.to,
        text: notice.text,
        key: notice.key ?? null,
        // The same count the app's own "new conversation" spends for this number (`whatsapp.new_chats_limit`).
        mayStartChat: async (account) =>
          (await deps.adapters.rateLimiter.consume(`whatsapp-new:${account.id}`, WHATSAPP_NEW_CHATS_PER_NUMBER))
            .allowed,
      });
      return c.json({ ok: true, messageId: sent.messageId }, 200);
    } catch (error) {
      if (error instanceof WhatsAppGatewayError) {
        deps.log?.warn("WhatsApp gateway refused a portal notice", { status: error.status, error: error.message });
        return c.json({ error: "gateway", code: "whatsapp.unavailable" }, 502);
      }
      if (error instanceof NotFoundError) return c.json({ error: "not found" }, 404);
      if (error instanceof ConflictError) return c.json({ error: "number not connected", code: error.code }, 409);
      if (error instanceof TooManyError) return c.json({ error: "too many new conversations", code: error.code }, 429);
      if (error instanceof ValidationError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });
  // A person removed this server's Threads or Meta Ads app on Meta's side (ADR 0170 §8): a form with `signed_request`.
  for (const kind of ["deauthorize", "data-deletion"] as const) {
    api.post(`/webhooks/meta/${kind}`, async (c) => {
      const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
      if (!(await deps.adapters.rateLimiter.consume(`meta-hook-ip:${ip}`, HOOK_LIMIT_PER_IP)).allowed) {
        return c.json({ error: "rate limited" }, 429);
      }
      const raw = await readWebhookText(c.req.raw, 64_000);
      if (raw === null) return c.json({ error: "too large" }, 413);
      const signed = new URLSearchParams(raw).get("signed_request") ?? "";
      try {
        const done = await handleMetaCallback({ db: deps.db, oauthApps: connectorOAuthApps(deps.config) }, signed);
        if (kind === "deauthorize") return c.json({ ok: true });
        return c.json({
          url: `${deps.config.PUBLIC_URL.replace(/\/$/, "")}/privacy`,
          confirmation_code: done.confirmationCode,
        });
      } catch (error) {
        if (error instanceof NotFoundError) return c.json({ error: "invalid signed_request" }, 400);
        throw error;
      }
    });
  }
  // A Drive file a vendor fetches for a post (Threads, TikTok): signed by this server for an hour (ADR 0170 §4).
  api.get("/connector-media/:token", async (c) => {
    const files = deps.extras?.artifacts;
    if (!files) return c.json({ error: "not found" }, 404);
    const file = await openConnectorMedia({ ...files, secret: deps.config.AGENTES_SECRET }, c.req.param("token"));
    if (!file) return c.json({ error: "not found" }, 404);
    return new Response(file.bytes, {
      headers: {
        "content-type": file.contentType,
        "content-length": String(file.bytes.byteLength),
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
      },
    });
  });
  // A workspace's Telegram bot (ADR 0170 §5): its updates, checked by the secret `setWebhook` gave Telegram.
  api.post("/webhooks/telegram/:connectionId", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    if (!(await deps.adapters.rateLimiter.consume(`telegram-hook-ip:${ip}`, HOOK_LIMIT_PER_IP)).allowed) {
      c.header("retry-after", "60");
      return c.json({ error: "rate limited" }, 429);
    }
    const raw = await readWebhookText(c.req.raw, 1_000_000);
    if (raw === null) return c.json({ error: "too large" }, 413);
    try {
      const result = await handleTelegramWebhook(
        webhookDeps,
        c.req.param("connectionId"),
        c.req.header("x-telegram-bot-api-secret-token") ?? null,
        raw,
      );
      if (result.fired > 0) deps.wakeWorkers?.();
      return c.json({ ok: true }, 200);
    } catch (error) {
      if (error instanceof NotFoundError) return c.json({ error: "not found" }, 404);
      if (error instanceof SyntaxError) return c.json({ error: "invalid body" }, 400);
      throw error;
    }
  });
  api.post("/webhooks/:provider/:endpointId", async (c) => {
    const provider = c.req.param("provider") as WebhookProvider;
    if (!WEBHOOK_PROVIDERS.includes(provider)) return c.json({ error: "unknown provider" }, 404);
    const raw = await readWebhookText(c.req.raw, 1_000_000);
    if (raw === null) return c.json({ error: "too large" }, 413);
    try {
      const result = await handleWebhook(webhookDeps, provider, c.req.param("endpointId"), c.req.raw.headers, raw);
      if (result.fired > 0) deps.wakeWorkers?.();
      return c.json({ ok: true, event: result.event, fired: result.fired }, 202);
    } catch (error) {
      if (error instanceof ForbiddenSignatureError) return c.json({ error: "invalid signature" }, 401);
      if (error instanceof NotFoundError) return c.json({ error: "not found" }, 404);
      if (error instanceof ValidationError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });
}

/**
 * A routine's own address (ADR 0106): `/api/hooks/{token}`, no session, the token is the credential. It answers the
 * methods its managers chose (POST by default; GET's query string is the call's data). Every call counts against its
 * client's address first, before anything is looked up.
 */
export function registerRoutineHooks(api: OpenAPIHono, deps: AppDeps) {
  const hookDeps = routineHookDeps(deps);
  api.on(["GET", "POST", "PUT", "PATCH", "DELETE"], "/hooks/:token", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
    if (!(await deps.adapters.rateLimiter.consume(`routine-hook-ip:${ip}`, HOOK_LIMIT_PER_IP)).allowed) {
      c.header("retry-after", "60");
      return apiError(c, 429, "rate_limited", HOOK_REFUSALS.rate_limited);
    }
    const answer = await receiveRoutineHook(hookDeps, {
      token: c.req.param("token"),
      headers: c.req.raw.headers,
      read: (max) => readWebhookBytes(c.req.raw, max),
      method: c.req.method,
      query: c.req.query(),
      rawQuery: new URL(c.req.url).search.slice(1),
    });
    if (answer.status === 405) {
      c.header("allow", answer.allow.join(", "));
      return apiError(c, 405, "method_not_allowed", `Call this address with ${answer.allow.join(" or ")}`);
    }
    if (answer.status !== 202) {
      if (answer.status === 429) {
        c.header("retry-after", String(answer.code === "usage_cap" ? answer.retryAfterSeconds : 60));
      }
      return apiError(
        c,
        answer.status,
        answer.code,
        HOOK_REFUSALS[answer.code],
        answer.code === "usage_cap" ? { resetsAt: answer.resetsAt } : undefined,
      );
    }
    if (!answer.duplicate) deps.wakeWorkers?.();
    return c.json({ ok: true as const, runId: answer.runId, ...(answer.duplicate ? { duplicate: true } : {}) }, 202);
  });
}

const Provider = z.enum(["github", "sentry", "frameio"]);

const Setup = z
  .object({
    provider: Provider,
    id: z.string().nullable().openapi({ description: "Null: the workspace has none yet." }),
    url: z.string().nullable().openapi({ description: "Where the service sends its events (who sets webhooks up)." }),
    secret: z
      .string()
      .nullable()
      .openapi({ description: "GitHub's secret to paste there (who sets webhooks up). Sentry's is its own." }),
    receivedAt: z.string().nullable().openapi({ description: "The last call with a valid signature: it works." }),
    refusedAt: z.string().nullable().openapi({ description: "The last call whose signature didn't match." }),
    secretSet: z.boolean().openapi({ description: "Sentry: its integration's Client Secret was pasted here." }),
    canManage: z.boolean(),
    oneClick: z.boolean().openapi({
      description: "GitHub: the server may add the webhook to a repository itself (`…/github/repository`).",
    }),
  })
  .openapi("WebhookSetup");

export function webhookAdminRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const webhookDeps = {
    db: deps.db,
    keyWrappers: [deps.adapters.keyWrapper, ...deps.adapters.legacyKeyWrappers],
    github: githubAccess(deps),
  };
  const publicUrl = deps.config.PUBLIC_URL;
  const ProviderParams = OrgParams.extend({ provider: Provider });
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/webhooks/{provider}",
      tags: ["Routines"],
      security,
      summary: "A service's webhook for this workspace: whether it works; where and with what to set it up",
      request: { params: ProviderParams },
      responses: { 200: json(Setup), ...errors },
    }),
    async (c) => {
      const { orgId, provider } = c.req.valid("param");
      return c.json(await webhookSetup(webhookDeps, c.get("user").id, orgId, provider, publicUrl), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/webhooks/{provider}",
      tags: ["Routines"],
      security,
      summary: "Make the service's webhook when the workspace has none (who sets webhooks up)",
      request: { params: ProviderParams },
      responses: { 200: json(Setup), ...errors },
    }),
    async (c) => {
      const { orgId, provider } = c.req.valid("param");
      return c.json(await ensureWebhookEndpoint(webhookDeps, c.get("user").id, orgId, provider, publicUrl), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/webhooks/{provider}/secret",
      tags: ["Routines"],
      security,
      summary: "The secret the service signs with, pasted from it (Sentry's Client Secret)",
      request: { params: ProviderParams, body: body(z.object({ secret: z.string().max(500) })) },
      responses: { 200: json(Setup), ...errors },
    }),
    async (c) => {
      const { orgId, provider } = c.req.valid("param");
      const { secret } = c.req.valid("json");
      return c.json(await setWebhookSecret(webhookDeps, c.get("user").id, orgId, provider, secret, publicUrl), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/webhooks/github/repository",
      tags: ["Routines"],
      security,
      summary: "Add the workspace's GitHub webhook to a repository with the workspace's GitHub access",
      request: {
        params: OrgParams,
        body: body(z.object({ repo: z.string().max(200).openapi({ description: "`owner/name`." }) })),
      },
      responses: { 200: json(Setup), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { repo } = c.req.valid("json");
      return c.json(await addGitHubRepoHook(webhookDeps, c.get("user").id, orgId, repo, publicUrl), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/webhooks",
      tags: ["Routines"],
      security,
      summary: "Create an incoming webhook (GitHub, Sentry, Frame.io); the secret is shown once",
      request: { params: OrgParams, body: body(z.object({ provider: z.enum(["github", "sentry", "frameio"]) })) },
      responses: {
        201: json(z.object({ id: z.uuid(), provider: z.string(), url: z.string(), secret: z.string() }), "Created"),
        ...errors,
      },
    }),
    async (c) => {
      const created = await createWebhookEndpoint(
        webhookDeps,
        c.get("user").id,
        c.req.valid("param").orgId,
        c.req.valid("json").provider,
        publicUrl,
      );
      return c.json(created, 201);
    },
  );
  return app;
}
