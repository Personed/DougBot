import { type ComposioExecution, parseComposioEvent } from "./composio";
import { putComposioFile } from "./composio-upload";
import {
  ComposioActionError,
  type ComposioClient,
  ComposioKeyError,
  ComposioLimitError,
  ComposioSignatureError,
  FileTooLargeError,
  MailAuthError,
  MailError,
} from "./mail";
import { readCapped } from "./read-capped";
import { verifyStandardWebhook } from "./standard-webhooks";

/**
 * Composio through TALOS's connector relay (docs/adr/doug-0072-connectors-via-talos.md). A server without a
 * Composio key of its own (`COMPOSIO_API_KEY`) asks the relay on talos.app for everything it would ask Composio:
 * Connect Links, connected accounts, tool lists, tool runs and mail triggers. It registers there on first use (no
 * account, nothing to configure), as with the push relay (ADR 0152), and keeps what the relay gave it. The relay holds
 * the Composio key and the accounts' tokens; this server never sees either. The relay forwards Composio's events
 * for this installation's accounts to `{publicUrl}/api/webhooks/composio`, signed with the webhook secret it gave at
 * registration (Standard Webhooks, like Composio's own).
 */

/** What an installation keeps from the connector relay (the engine stores it sealed in the database). */
export interface ComposioRelayIdentity {
  instanceId: string;
  secret: string;
  /** Signs the Composio events the relay forwards here (`whsec_…`). */
  webhookSecret: string;
}

export interface ComposioRelayCredentials {
  get(): Promise<ComposioRelayIdentity | null>;
  save(credentials: ComposioRelayIdentity): Promise<void>;
  clear(): Promise<void>;
}

/** The relay refused this installation (its operator cut it off): nothing is wrong with the person's account. */
export class ComposioRelayRefusedError extends ComposioKeyError {
  readonly code = "composio.relay_blocked";
  constructor(message: string) {
    super(message);
    this.name = "ComposioRelayRefusedError";
  }
}

type RelayErrorBody = { error?: { code?: string; message?: string; params?: Record<string, unknown> } };

export interface ComposioRelayClientOptions {
  /** The relay's base, e.g. `https://talos.app/api/composio-relay/v1`. */
  url: string;
  credentials: ComposioRelayCredentials;
  /** This server's address (`PUBLIC_URL`): where the relay forwards its Composio events. */
  publicUrl: string;
  version?: string;
  fetch?: typeof fetch;
  /** Runs before every billed call, as the direct client's (the workspace's monthly cap, ADR 0107 §7). */
  beforeToolCall?: (call: { slug: string; userId: string }) => Promise<void>;
  /** After every tool run the relay answered, as the direct client's (usage per workspace, ADR 0103). */
  onExecute?: (execution: ComposioExecution) => void;
  timeoutMs?: number;
  now?: () => number;
}

/** TALOS's connector relay gave no answer (down, or this server can't get out to it): said as such, never a 500. */
export class ComposioRelayUnreachableError extends MailError {
  constructor(cause: unknown) {
    super(`could not reach TALOS's connector relay: ${String(cause)}`, true);
    this.name = "ComposioRelayUnreachableError";
  }
}

/**
 * A `ComposioClient` that goes through the relay. Registers lazily (`POST {url}/instances`). A 401 means the relay no
 * longer knows this installation: it registers again once and retries once. A refusal reads as the error the direct
 * client would throw, so the engine handles both alike.
 */
export function createComposioRelayClient(options: ComposioRelayClientOptions): ComposioClient {
  const http = options.fetch ?? fetch;
  const base = options.url.replace(/\/+$/, "");
  const userAgent = `talos/${options.version ?? "dev"}`;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const now = options.now ?? Date.now;
  let registering: Promise<ComposioRelayIdentity> | null = null;
  // Kept in memory once read, so a webhook's signature is checked without a database read.
  let known: ComposioRelayIdentity | null = null;

  function register(): Promise<ComposioRelayIdentity> {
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
        throw new ComposioRelayUnreachableError(error);
      }
      const payload = (await res.json().catch(() => ({}))) as RelayErrorBody & Partial<ComposioRelayIdentity>;
      if (!res.ok) throw failure(res.status, payload);
      if (
        typeof payload.instanceId !== "string" ||
        typeof payload.secret !== "string" ||
        typeof payload.webhookSecret !== "string"
      ) {
        throw new MailError("TALOS's connector relay answered the registration without credentials", true);
      }
      const credentials = {
        instanceId: payload.instanceId,
        secret: payload.secret,
        webhookSecret: payload.webhookSecret,
      };
      await options.credentials.save(credentials);
      known = credentials;
      return credentials;
    })().finally(() => {
      registering = null;
    });
    registering = pending;
    return pending;
  }

  async function current(): Promise<ComposioRelayIdentity> {
    known = (await options.credentials.get()) ?? known;
    return known ?? (await register());
  }

  async function call<T>(path: string, body: unknown): Promise<T> {
    let who = await current();
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await http(`${base}${path}`, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "user-agent": userAgent,
            authorization: `Bearer ${who.instanceId}.${who.secret}`,
            "x-talos-public-url": options.publicUrl,
          },
          body: JSON.stringify(body ?? {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw new ComposioRelayUnreachableError(error);
      }
      const payload = (await res.json().catch(() => ({}))) as RelayErrorBody & T;
      if (res.ok) return payload;
      if (res.status === 401 && attempt === 0) {
        await options.credentials.clear();
        known = null;
        who = await register();
        continue;
      }
      throw failure(res.status, payload);
    }
  }

  function executed(slug: string, userId: string, toolkit: string, ok: boolean) {
    try {
      options.onExecute?.({ userId, toolkit, slug, ok });
    } catch {}
  }

  async function executeTool(
    slug: string,
    account: Parameters<ComposioClient["executeTool"]>[1],
    args: Record<string, unknown>,
    version?: string,
  ): Promise<unknown> {
    await options.beforeToolCall?.({ slug, userId: account.userId });
    try {
      const out = await call<{ data?: unknown }>("/tools/execute", {
        slug,
        account,
        args: Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined)),
        ...(version ? { version } : {}),
      });
      executed(slug, account.userId, account.toolkit, true);
      return out.data ?? {};
    } catch (error) {
      // Only what reached Composio counts: the action's own failure.
      if (error instanceof ComposioActionError) executed(slug, account.userId, account.toolkit, false);
      throw error;
    }
  }

  const createUpload: ComposioClient["createUpload"] = async (input) => {
    const out = await call<{ key?: string; url?: string | null }>("/files/upload", input);
    if (!out.key) throw new MailError("TALOS's connector relay did not return a place for the file", false);
    return { key: out.key, url: out.url ?? null };
  };

  return {
    executeTool,
    createUpload,
    // The bytes go straight to where they are kept, never through the relay.
    uploadFile: (input, data) => putComposioFile(http, createUpload, input, data),

    async listTools(toolkit, version) {
      return (
        (
          await call<{ tools?: Awaited<ReturnType<ComposioClient["listTools"]>> }>("/tools/list", {
            toolkit,
            version,
          })
        ).tools ?? []
      );
    },

    async createConnectLink(input) {
      const out = await call<{ connectedAccountId?: string; redirectUrl?: string }>("/connect-links", input);
      if (!out.connectedAccountId || !out.redirectUrl) {
        throw new MailError("TALOS's connector relay did not return a connect link", false);
      }
      return { connectedAccountId: out.connectedAccountId, redirectUrl: out.redirectUrl };
    },

    async getConnectedAccount(id, userId, opts) {
      // Reading the address is a profile tool call, which counts like any other.
      if (opts?.readAddress !== false) await options.beforeToolCall?.({ slug: "GET_PROFILE", userId });
      return call("/accounts/get", { id, userId, readAddress: opts?.readAddress !== false });
    },

    async deleteConnectedAccount(id, opts) {
      await call("/accounts/delete", { id, revoke: opts?.revoke !== false });
    },

    async fetchFile(url, maxBytes = Number.POSITIVE_INFINITY) {
      // A presigned link a tool returned: read here, straight from where it is, never through the relay.
      if (!/^https:\/\//i.test(url)) throw new MailError("Composio returned a file URL that is not https", false);
      let res: Response;
      try {
        res = await http(url, { redirect: "error" });
      } catch (error) {
        throw new MailError(`could not download the file: ${String(error)}`, true);
      }
      if (!res.ok) throw new MailError(`could not download the file (${res.status})`, res.status >= 500);
      const data = await readCapped(res, maxBytes);
      if (!data) throw new FileTooLargeError(maxBytes);
      return data;
    },

    async createMailTrigger(input) {
      const out = await call<{ triggerId?: string }>("/triggers/mail", input);
      if (!out.triggerId) throw new MailError("TALOS's connector relay did not return a trigger id", false);
      return { triggerId: out.triggerId };
    },

    async deleteTrigger(triggerId) {
      await call("/triggers/delete", { triggerId });
    },

    async verifyWebhook(headers, rawBody) {
      const secret = (known ?? (await options.credentials.get().catch(() => null)))?.webhookSecret;
      if (!secret || !verifyStandardWebhook(secret, headers, rawBody, now())) throw new ComposioSignatureError();
      let payload: unknown;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return { type: "other" };
      }
      return parseComposioEvent(payload);
    },
  };
}

/** The relay's refusal as the error the direct client would throw for the same thing. */
function failure(status: number, payload: RelayErrorBody): Error {
  const code = payload.error?.code ?? "";
  const message = `TALOS's connector relay: ${payload.error?.message ?? `HTTP ${status}`}`;
  const retryable = payload.error?.params?.retryable === true;
  switch (code) {
    case "blocked":
      return new ComposioRelayRefusedError(message);
    case "auth_broken":
      return new MailAuthError(payload.error?.message ?? message);
    case "action_failed":
      return new ComposioActionError(payload.error?.message ?? message, retryable);
    case "monthly_limit":
      return new ComposioLimitError(payload.error?.message ?? message);
    default:
      return new MailError(message, retryable || status === 429 || status >= 500);
  }
}
