import {
  type AgentMailAdapter,
  EmailError,
  type EmailSender,
  mailAttachmentFilename,
  mailAttachmentType,
  type PubSub,
  type RateLimiter,
  trimReferences,
} from "@talos/adapters";
import type { Database } from "@talos/db";
import {
  AGENT_MAIL_RELAY_LIMITS,
  AGENT_MAIL_RELAY_TOPIC,
  type AgentMailRelayInstallation,
  ackRelayInbox,
  agentMailRelayRequestAllowed,
  authenticateAgentMailRelay,
  ConflictError,
  claimRelayAddress,
  claimRelayWorkspace,
  ForbiddenError,
  getRelayInboxRaw,
  listRelayInbox,
  NotFoundError,
  reconcileRelayAddresses,
  registerAgentMailRelay,
  releaseRelayAddress,
  ValidationError,
  verifyRelaySendOwnership,
} from "@talos/engine";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requestLimitIp } from "../http/client-ip";
import { apiError } from "../http/errors";
import type { Logger } from "../logger";

/** Registrations in total per hour, beside the limit per address (`AGENT_MAIL_RELAY_LIMITS.registerPerIp`). */
const REGISTER_TOTAL = { limit: 1000, windowMs: 3600_000 };

export interface AgentMailRelayRouteDeps {
  db: Database;
  /** This server's own agent mailboxes (its domain, its Worker's secret, the blob store the queue's sources go in). */
  agentMail: AgentMailAdapter;
  /** This server's email sender: installations' replies go out through it, as their addresses. */
  email: EmailSender;
  pubsub: PubSub;
  rateLimiter: RateLimiter;
  trustedProxies?: readonly string[];
  log?: Logger;
}

type Vars = { Variables: { installation: AgentMailRelayInstallation } };

/** An address as a recipient: one `local@domain`, nothing a header could read as two. */
const Recipient = z
  .string()
  .trim()
  .min(3)
  .max(320)
  .regex(/^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/, "not an email address");

/** A header value: one line. */
const HeaderLine = z
  .string()
  .max(4000)
  .regex(/^[^\r\n]*$/, "one line");
/** What `References` may hold here, trimmed to it first (`normalizeSend`): a long thread's ids. */
const REFERENCES_MAX = 8192;
const ReferencesLine = z
  .string()
  .max(REFERENCES_MAX)
  .regex(/^[^\r\n]*$/, "one line");

const SendBody = z
  .object({
    fromAddress: z.string().min(3).max(320),
    fromName: z
      .string()
      .max(120)
      .regex(/^[^\r\n"\\<>]*$/, "a plain name")
      .optional(),
    to: z.array(Recipient).min(1).max(AGENT_MAIL_RELAY_LIMITS.recipients),
    cc: z.array(Recipient).max(AGENT_MAIL_RELAY_LIMITS.recipients).optional(),
    bcc: z.array(Recipient).max(AGENT_MAIL_RELAY_LIMITS.recipients).optional(),
    subject: HeaderLine.max(998),
    text: z.string().max(AGENT_MAIL_RELAY_LIMITS.sendBytes),
    html: z.string().max(AGENT_MAIL_RELAY_LIMITS.sendBytes).optional(),
    // Only a reply's thread: nothing that changes who it is from or where it goes.
    headers: z
      .object({ "In-Reply-To": HeaderLine.optional(), References: ReferencesLine.optional() })
      .strict()
      .optional(),
    idempotencyKey: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[\w:.-]+$/, "letters, digits, colons, dots, hyphens and underscores"),
    attachments: z
      .array(
        z
          .object({
            filename: z
              .string()
              .min(1)
              .max(255)
              .regex(/^[^\r\n"\\/]+$/, "a plain file name"),
            contentType: z
              .string()
              .max(200)
              .regex(/^[\w.+-]+\/[\w.+-]+$/, "a media type"),
            content: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, "base64"),
          })
          .strict(),
      )
      .max(20)
      .optional(),
  })
  .strict();

/**
 * A send's body made what the schema takes before it is checked, so legitimate mail isn't refused for its shape: each
 * attachment's file name with quotes, slashes and control characters as `_`, its media type without parameters
 * (`; charset=utf-8`), and `References` on one line, trimmed per RFC 5322 to its first and latest ids. Anything else
 * is left for the schema to judge.
 */
function normalizeSend(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const body = { ...(raw as Record<string, unknown>) };
  if (Array.isArray(body.attachments))
    body.attachments = body.attachments.map((a: unknown) => {
      if (!a || typeof a !== "object" || Array.isArray(a)) return a;
      const file = { ...(a as Record<string, unknown>) };
      if (typeof file.filename === "string") file.filename = mailAttachmentFilename(file.filename);
      if (typeof file.contentType === "string") file.contentType = mailAttachmentType(file.contentType);
      return file;
    });
  const headers = body.headers;
  if (headers && typeof headers === "object" && !Array.isArray(headers)) {
    const next = { ...(headers as Record<string, unknown>) };
    if (typeof next.References === "string") {
      const trimmed = trimReferences(next.References, REFERENCES_MAX);
      if (trimmed) next.References = trimmed;
      else delete next.References;
    }
    body.headers = next;
  }
  return body;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

/**
 * DougBot's mail relay (docs/adr/doug-0134-agent-mailbox.md, addendum 2026-12-11), mounted at
 * `/api/agent-mail-relay/v1` on a server with its own agent mail domain and Worker that serves it
 * (`AGENT_MAIL_RELAY_SERVE`). Server to server, JSON only, no session or CSRF: installations register on their own and
 * then call with `Authorization: Bearer <instanceId>.<secret>`. They claim workspace parts and addresses at this
 * server's domain, take the mail the Worker handed over for them (`GET inbox`, which waits up to 25 s for some) and
 * send their agents' replies as their own addresses only. Messages and their text are never logged.
 */
export function agentMailRelayRoutes(deps: AgentMailRelayRouteDeps) {
  const app = new Hono<Vars>();
  const { db, agentMail, email, pubsub, rateLimiter, trustedProxies, log } = deps;
  const domain = agentMail.domain;
  const files = { db, blobs: agentMail.blobs };

  const tooLarge = (c: Context) => apiError(c, 413, "too_large", "The request is too large");
  const sendLimit = bodyLimit({ maxSize: AGENT_MAIL_RELAY_LIMITS.sendRequestBytes, onError: tooLarge });
  const otherLimit = bodyLimit({ maxSize: AGENT_MAIL_RELAY_LIMITS.requestBytes, onError: tooLarge });
  app.use("*", (c, next) => (c.req.path.endsWith("/send") ? sendLimit : otherLimit)(c, next));

  app.post("/instances", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, trustedProxies);
    const perIp = await rateLimiter.consume(`agent-mail-relay:register:${ip}`, AGENT_MAIL_RELAY_LIMITS.registerPerIp);
    if (!perIp.allowed) return limited(c, perIp.resetAt);
    const total = await rateLimiter.consume("agent-mail-relay:register", REGISTER_TOTAL);
    if (!total.allowed) return limited(c, total.resetAt);
    const body = (await readJson(c)) ?? {};
    const created = await registerAgentMailRelay(db, { publicUrl: body.publicUrl, version: body.version });
    log?.info("mail relay: installation registered", { instanceId: created.instanceId });
    return c.json(created, 201);
  });

  app.use("*", async (c, next) => {
    const who = await authenticateAgentMailRelay(
      db,
      c.req.header("authorization"),
      c.req.header("x-dougbot-public-url"),
    );
    if (who === "unauthorized") return apiError(c, 401, "unauthorized", "Unknown installation or wrong secret");
    if (who === "blocked") return apiError(c, 403, "blocked", "This installation is cut off from DougBot's mail relay");
    const allowed = await agentMailRelayRequestAllowed(rateLimiter, who.id);
    if (!allowed.allowed) return limited(c, allowed.resetAt);
    c.set("installation", who);
    await next();
  });

  app.get("/info", (c) => c.json({ domain, sends: email.delivers }));

  const json = (
    method: "post" | "delete",
    path: string,
    run: (installation: AgentMailRelayInstallation, body: Record<string, unknown>) => Promise<unknown>,
  ) =>
    app[method](path, async (c) => {
      const body = await readJson(c);
      if (!body) return apiError(c, 400, "invalid_request", "The body must be a JSON object");
      try {
        return c.json((await run(c.get("installation"), body)) ?? {}, 200);
      } catch (error) {
        return refusal(c, error);
      }
    });

  json("post", "/workspaces/claim", (i, body) => claimRelayWorkspace(db, i, body));
  json("post", "/addresses/claim", (i, body) => claimRelayAddress(db, i, body, domain));
  json("delete", "/addresses", async (i, body) => ({ released: await releaseRelayAddress(files, i, body.address) }));
  json("post", "/addresses/reconcile", (i, body) => reconcileRelayAddresses(files, i, body, domain));
  json("post", "/inbox/ack", async (i, body) => ({ acked: await ackRelayInbox(files, i, body.ids) }));

  app.get("/inbox", async (c) => {
    const installation = c.get("installation");
    c.header("cache-control", "no-store");
    const limit = Number(c.req.query("limit") ?? 20);
    const wait = Math.min(Math.max(Math.floor(Number(c.req.query("waitSeconds") ?? 0)) || 0, 0), 25);
    const list = () => listRelayInbox(db, installation, { limit: Number.isFinite(limit) ? limit : 20 });
    if (wait === 0) return c.json({ messages: await list() });
    // Listening before the first look, so mail that lands between the two isn't missed.
    const arrived = waitForMail(pubsub, installation.id, wait * 1000, c.req.raw.signal);
    const first = await list();
    if (first.length > 0) {
      arrived.cancel();
      return c.json({ messages: first });
    }
    await arrived.done;
    return c.json({ messages: await list() });
  });

  app.get("/inbox/:id/raw", async (c) => {
    const raw = await getRelayInboxRaw(files, c.get("installation"), c.req.param("id"));
    if (!raw) return apiError(c, 404, "not_found", "No such message waiting");
    return c.body(raw as Uint8Array<ArrayBuffer>, 200, {
      "content-type": "message/rfc822",
      "cache-control": "no-store",
    });
  });

  app.post("/send", async (c) => {
    const installation = c.get("installation");
    const parsed = SendBody.safeParse(normalizeSend(await c.req.json().catch(() => null)));
    if (!parsed.success)
      return apiError(c, 400, "invalid_request", parsed.error.issues[0]?.message ?? "Not a message to send", {
        path: parsed.error.issues[0]?.path.join(".") ?? "",
      });
    const message = parsed.data;
    const recipients = message.to.length + (message.cc?.length ?? 0) + (message.bcc?.length ?? 0);
    if (recipients > AGENT_MAIL_RELAY_LIMITS.recipients)
      return apiError(c, 400, "too_many_recipients", `At most ${AGENT_MAIL_RELAY_LIMITS.recipients} recipients`);
    const attachments = (message.attachments ?? []).map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      content: new Uint8Array(Buffer.from(a.content, "base64")),
    }));
    const bytes =
      Buffer.byteLength(message.text) +
      Buffer.byteLength(message.html ?? "") +
      attachments.reduce((n, a) => n + a.content.byteLength, 0);
    if (bytes > AGENT_MAIL_RELAY_LIMITS.sendBytes)
      return apiError(c, 413, "too_large", `At most ${AGENT_MAIL_RELAY_LIMITS.sendBytes} bytes in one email`);
    // Only as an address this installation holds now, written exactly as it holds it.
    if (!(await verifyRelaySendOwnership(db, installation, message.fromAddress)))
      return apiError(c, 403, "not_your_address", "This installation doesn't hold that address");
    if (!email.delivers) return apiError(c, 503, "not_sending", "DougBot's mail relay doesn't send email right now");
    for (const [key, rule] of [
      [`agent-mail-relay:send:m:${installation.id}`, AGENT_MAIL_RELAY_LIMITS.sendPerMinute],
      [`agent-mail-relay:send:d:${installation.id}`, AGENT_MAIL_RELAY_LIMITS.sendPerDay],
      [`agent-mail-relay:send:a:${message.fromAddress}`, AGENT_MAIL_RELAY_LIMITS.sendPerAddressPerDay],
    ] as const) {
      const r = await rateLimiter.consume(key, rule);
      if (!r.allowed) return limited(c, r.resetAt);
    }
    const headers = Object.fromEntries(
      Object.entries(message.headers ?? {}).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1]),
    );
    try {
      const sent = await email.send({
        from: message.fromName ? `"${message.fromName}" <${message.fromAddress}>` : message.fromAddress,
        to: message.to,
        ...(message.cc?.length ? { cc: message.cc } : {}),
        ...(message.bcc?.length ? { bcc: message.bcc } : {}),
        subject: message.subject,
        text: message.text,
        html:
          message.html ??
          `<div style="white-space:pre-wrap;font-family:system-ui,sans-serif">${escapeHtml(message.text)}</div>`,
        // One send per installation and key, however many times the installation asks.
        idempotencyKey: `agent-mail-relay:${installation.id}:${message.idempotencyKey}`,
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(attachments.length ? { attachments } : {}),
      });
      log?.info("mail relay: email sent", { instanceId: installation.id, recipients });
      return c.json({ id: sent.id });
    } catch (error) {
      if (error instanceof EmailError) {
        log?.warn("mail relay: send failed", { instanceId: installation.id, status: error.status ?? null });
        return apiError(c, error.retryable ? 503 : 422, "send_failed", "The email couldn't be sent", {
          retryable: error.retryable,
        });
      }
      throw error;
    }
  });

  app.notFound((c) => apiError(c, 404, "not_found", "Route not found"));
  app.onError((error, c) => {
    log?.error("mail relay: unhandled error", { path: c.req.path, error: String(error) });
    return apiError(c, 500, "internal_error", "Something went wrong on our side", { retryable: true });
  });
  return app;
}

/** Waits until mail for `installationId` lands (on any replica), `ms` pass or the caller goes away. */
function waitForMail(pubsub: PubSub, installationId: string, ms: number, signal: AbortSignal) {
  let finish: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    let over = false;
    const timer = setTimeout(() => finish(), ms);
    const unsubscribe = pubsub.subscribe(AGENT_MAIL_RELAY_TOPIC, (event) => {
      if (event.installationId === installationId) finish();
    });
    finish = () => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener("abort", finish);
      resolve();
    };
    signal.addEventListener("abort", finish);
  });
  return { done, cancel: () => finish() };
}

/** An engine refusal in the API's error shape, whose `code` the installation's client reads. */
function refusal(c: Context, error: unknown) {
  if (error instanceof ValidationError) return apiError(c, 400, error.code, error.message);
  if (error instanceof ConflictError) return apiError(c, 409, error.code, error.message, error.params);
  if (error instanceof NotFoundError) return apiError(c, 404, error.code, error.message);
  if (error instanceof ForbiddenError) return apiError(c, 403, error.code, error.message);
  throw error;
}

function limited(c: Context, resetAt: Date) {
  c.header("retry-after", String(Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))));
  return apiError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
}

async function readJson(c: Context): Promise<Record<string, unknown> | null> {
  const parsed = (await c.req.json().catch(() => null)) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
}
