import type { EmailMessage, EmailSender } from "./email";
import { mailAttachmentFilename, mailAttachmentType, trimReferences } from "./imap-parse";
import { MailError } from "./mail";

/**
 * Agents' own mailboxes through DougBot's mail relay (docs/adr/doug-0134-agent-mailbox.md, addendum 2026-12-11). A
 * server without a mail domain of its own (`AGENT_MAIL_DOMAIN`, `AGENT_MAIL_SECRET`) gives its agents addresses at the
 * relay's domain: it registers there on first use (no account, as the connector relay, doug-0072), holds its workspace
 * parts and addresses there, takes the mail that arrived for them from the relay's queue and sends its agents' replies
 * through the relay. Every call goes out from this server, so it works behind NAT or on `127.0.0.1`. Here: the HTTP
 * client only; the engine keeps the identity, stores what arrives and decides what to claim.
 */

/** What an installation keeps from the mail relay (the engine stores it sealed). */
export interface AgentMailRelayIdentity {
  instanceId: string;
  secret: string;
}

/** What the relay says of itself: the domain its addresses are at, and whether it sends mail. */
export interface AgentMailRelayInfo {
  domain: string;
  sends: boolean;
}

export interface AgentMailRelayCredentials {
  /** The identity and the last info the relay gave, or null with none (another relay's included). */
  get(): Promise<(AgentMailRelayIdentity & { info: AgentMailRelayInfo | null }) | null>;
  save(identity: AgentMailRelayIdentity): Promise<void>;
  saveInfo(info: AgentMailRelayInfo): Promise<void>;
  clear(): Promise<void>;
}

/** The relay gave no answer (down, or this server can't get out to it): said as such, never a 500. */
export class AgentMailRelayUnreachableError extends MailError {
  readonly code = "agent_mail.relay_unreachable";
  constructor(cause: unknown) {
    super(`could not reach DougBot's mail relay: ${String(cause)}`, true);
    this.name = "AgentMailRelayUnreachableError";
  }
}

/** The relay refused: its `status` and `code` (`address_taken`, `blocked`, `rate_limited`, `limit`…). */
export class AgentMailRelayError extends MailError {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly params: Record<string, unknown> = {},
  ) {
    super(message, status === 429 || status >= 500);
    this.name = "AgentMailRelayError";
  }
}

/** A message waiting at the relay for one of this installation's addresses. */
export interface AgentMailRelayInboxItem {
  id: string;
  address: string;
  deliveryId: string;
  from: string | null;
  size: number;
  receivedAt: string;
}

/** What `reconcile` did: addresses let go (not listed), taken again, and listed ones another holds. */
export interface AgentMailRelayReconcile {
  released: string[];
  claimed: string[];
  conflicts: string[];
}

/** One message to send as one of the installation's addresses. */
export interface AgentMailRelaySend {
  fromAddress: string;
  fromName?: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
  idempotencyKey: string;
  attachments?: { filename: string; contentType: string; content: Uint8Array }[];
}

export interface AgentMailRelayClient {
  /** `GET /info`, registering first when this server has no identity yet; the answer is saved. */
  info(): Promise<AgentMailRelayInfo>;
  /** The last info the relay gave, read from the store once (null: never reached it). */
  cachedInfo(): Promise<AgentMailRelayInfo | null>;
  claimWorkspace(input: {
    orgId: string;
    name: string;
    preferred?: string | null;
    make: boolean;
  }): Promise<{ workspacePart: string; reserved: boolean }>;
  /** `created`: this request took it; false when the workspace held it already (taking it again is a no-op). */
  claimAddress(input: { orgId: string; address: string }): Promise<{ address: string; created: boolean }>;
  releaseAddress(address: string): Promise<void>;
  reconcile(addresses: { orgId: string; address: string }[]): Promise<AgentMailRelayReconcile>;
  inbox(input?: { limit?: number; waitSeconds?: number }): Promise<AgentMailRelayInboxItem[]>;
  raw(id: string): Promise<Uint8Array | null>;
  ack(ids: string[]): Promise<number>;
  send(message: AgentMailRelaySend): Promise<{ id: string }>;
}

export interface AgentMailRelayClientOptions {
  /** The relay's base, e.g. `https://dougbot.app/api/agent-mail-relay/v1`. */
  url: string;
  credentials: AgentMailRelayCredentials;
  /** This server's address (`PUBLIC_URL`), told to the relay for its operator. */
  publicUrl: string;
  version?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

type RelayErrorBody = { error?: { code?: string; message?: string; params?: Record<string, unknown> } };

function failure(status: number, body: RelayErrorBody): AgentMailRelayError {
  return new AgentMailRelayError(
    status,
    body.error?.code ?? `http_${status}`,
    body.error?.message ?? `DougBot's mail relay answered ${status}`,
    body.error?.params ?? {},
  );
}

const toBase64 = (bytes: Uint8Array) =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");

/**
 * The relay's client. Registers lazily (`POST {url}/instances`); a 401 means the relay no longer knows this
 * installation: it registers again once and retries once (the engine reconciles its addresses after).
 */
export function createAgentMailRelayClient(options: AgentMailRelayClientOptions): AgentMailRelayClient {
  const http = options.fetch ?? fetch;
  const base = options.url.replace(/\/+$/, "");
  const userAgent = `dougbot/${options.version ?? "dev"}`;
  const timeoutMs = options.timeoutMs ?? 20_000;
  let registering: Promise<AgentMailRelayIdentity> | null = null;
  let known: AgentMailRelayIdentity | null = null;
  let loaded = false;
  let lastInfo: AgentMailRelayInfo | null = null;

  async function load() {
    if (loaded) return;
    const stored = await options.credentials.get();
    if (stored) {
      known = { instanceId: stored.instanceId, secret: stored.secret };
      lastInfo = stored.info;
    }
    loaded = true;
  }

  function register(): Promise<AgentMailRelayIdentity> {
    if (registering) return registering;
    const pending = (async () => {
      let res: Response;
      try {
        res = await http(`${base}/instances`, {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json", "user-agent": userAgent },
          body: JSON.stringify({
            publicUrl: options.publicUrl,
            ...(options.version ? { version: options.version } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new AgentMailRelayUnreachableError(error);
      }
      const payload = (await res.json().catch(() => ({}))) as RelayErrorBody & Partial<AgentMailRelayIdentity>;
      if (!res.ok) throw failure(res.status, payload);
      if (typeof payload.instanceId !== "string" || typeof payload.secret !== "string")
        throw new MailError("DougBot's mail relay answered the registration without credentials", true);
      const identity = { instanceId: payload.instanceId, secret: payload.secret };
      await options.credentials.save(identity);
      known = identity;
      return identity;
    })().finally(() => {
      registering = null;
    });
    registering = pending;
    return pending;
  }

  async function current(): Promise<AgentMailRelayIdentity> {
    await load();
    return known ?? (await register());
  }

  async function request(method: string, path: string, body?: unknown, waitMs = timeoutMs): Promise<Response> {
    let who = await current();
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await http(`${base}${path}`, {
          method,
          headers: {
            accept: "application/json",
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
            "user-agent": userAgent,
            authorization: `Bearer ${who.instanceId}.${who.secret}`,
            "x-dougbot-public-url": options.publicUrl,
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(waitMs),
        });
      } catch (error) {
        throw new AgentMailRelayUnreachableError(error);
      }
      if (res.status === 401 && attempt === 0) {
        await options.credentials.clear();
        known = null;
        lastInfo = null;
        who = await register();
        continue;
      }
      return res;
    }
  }

  async function json<T>(method: string, path: string, body?: unknown, waitMs?: number): Promise<T> {
    const res = await request(method, path, body, waitMs);
    const payload = (await res.json().catch(() => ({}))) as RelayErrorBody & T;
    if (!res.ok) throw failure(res.status, payload);
    return payload;
  }

  return {
    async info() {
      const answer = await json<Partial<AgentMailRelayInfo>>("GET", "/info");
      if (typeof answer.domain !== "string" || !answer.domain)
        throw new MailError("DougBot's mail relay answered without its domain", true);
      const info = { domain: answer.domain, sends: answer.sends === true };
      if (!lastInfo || lastInfo.domain !== info.domain || lastInfo.sends !== info.sends)
        await options.credentials.saveInfo(info);
      lastInfo = info;
      return info;
    },
    async cachedInfo() {
      await load();
      return lastInfo;
    },
    async claimWorkspace(input) {
      const out = await json<{ workspacePart?: string; reserved?: boolean }>("POST", "/workspaces/claim", input);
      if (typeof out.workspacePart !== "string")
        throw new MailError("DougBot's mail relay gave no workspace part", true);
      return { workspacePart: out.workspacePart, reserved: out.reserved === true };
    },
    async claimAddress(input) {
      const out = await json<{ address?: string; created?: boolean }>("POST", "/addresses/claim", input);
      // A relay from before `created` took it fresh or held it already: read as held, so it's never let go for it.
      return { address: out.address ?? input.address, created: out.created === true };
    },
    async releaseAddress(address) {
      await json("DELETE", "/addresses", { address });
    },
    async reconcile(addresses) {
      const out = await json<Partial<AgentMailRelayReconcile>>("POST", "/addresses/reconcile", { addresses });
      return { released: out.released ?? [], claimed: out.claimed ?? [], conflicts: out.conflicts ?? [] };
    },
    async inbox(input = {}) {
      const query = new URLSearchParams();
      if (input.limit) query.set("limit", String(input.limit));
      if (input.waitSeconds) query.set("waitSeconds", String(input.waitSeconds));
      const qs = query.size ? `?${query}` : "";
      // A long poll waits at the relay: the request may take that long and a little more.
      const waitMs = input.waitSeconds ? Math.max(timeoutMs, (input.waitSeconds + 10) * 1000) : undefined;
      const out = await json<{ messages?: AgentMailRelayInboxItem[] }>("GET", `/inbox${qs}`, undefined, waitMs);
      return Array.isArray(out.messages) ? out.messages : [];
    },
    async raw(id) {
      const res = await request("GET", `/inbox/${encodeURIComponent(id)}/raw`);
      if (res.status === 404) return null;
      if (!res.ok) throw failure(res.status, (await res.json().catch(() => ({}))) as RelayErrorBody);
      return new Uint8Array(await res.arrayBuffer());
    },
    async ack(ids) {
      if (ids.length === 0) return 0;
      const out = await json<{ acked?: number }>("POST", "/inbox/ack", { ids });
      return out.acked ?? 0;
    },
    async send(message) {
      // A long thread's References trimmed, and files' names and types as the relay takes them.
      const headers = message.headers
        ? Object.fromEntries(
            Object.entries(message.headers)
              .map(([k, v]) => [k, k.toLowerCase() === "references" ? trimReferences(v) : v] as const)
              .filter(([, v]) => v),
          )
        : undefined;
      const out = await json<{ id?: string }>("POST", "/send", {
        ...message,
        ...(headers ? { headers } : {}),
        ...(message.attachments?.length
          ? {
              attachments: message.attachments.map((a) => ({
                filename: mailAttachmentFilename(a.filename),
                contentType: mailAttachmentType(a.contentType),
                content: toBase64(a.content),
              })),
            }
          : {}),
      });
      return { id: out.id ?? message.idempotencyKey };
    },
  };
}

/** `"Name" <a@b>` or `a@b`: the address and the name, as the agent's mailbox writes `from`. */
export function splitFromLine(from: string): { address: string; name?: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+)>\s*$/.exec(from);
  if (!m) return { address: from.trim().toLowerCase() };
  const name = (m[1] ?? "").trim();
  return { address: (m[2] ?? "").toLowerCase(), ...(name ? { name } : {}) };
}

/**
 * The server's `EmailSender` for agents' mailboxes on the relay: each message goes out as its `from` address through
 * the relay, which checks the address is this installation's. A refusal is a `MailError` the mail tools say as such
 * (403 not this installation's address, 429 too many for now, 400 a message the relay won't send).
 */
export function createAgentMailRelaySender(client: AgentMailRelayClient, delivers: () => boolean): EmailSender {
  return {
    id: "agent-mail-relay",
    get delivers() {
      return delivers();
    },
    async send(message: EmailMessage) {
      if (!message.from) throw new MailError("A message through the mail relay needs its mailbox's address", false);
      const from = splitFromLine(message.from);
      try {
        return await client.send({
          fromAddress: from.address,
          ...(from.name ? { fromName: from.name } : {}),
          to: message.to,
          ...(message.cc?.length ? { cc: message.cc } : {}),
          ...(message.bcc?.length ? { bcc: message.bcc } : {}),
          subject: message.subject,
          text: message.text,
          html: message.html,
          ...(message.headers ? { headers: message.headers } : {}),
          idempotencyKey: message.idempotencyKey,
          ...(message.attachments?.length ? { attachments: message.attachments } : {}),
        });
      } catch (error) {
        if (!(error instanceof AgentMailRelayError)) throw error;
        if (error.status === 403)
          throw new MailError("DougBot's mail relay refused: this address isn't this server's", false);
        if (error.status === 429)
          throw new MailError("Too many emails through DougBot's mail relay for now: try again later", true);
        if (error.status === 400 || error.status === 413)
          throw new MailError(`DougBot's mail relay won't send this email: ${error.message}`, false);
        throw error;
      }
    },
  };
}
