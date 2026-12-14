import { ZimMediaError, type ZimMediaTransport, zimMediaRefusal } from "./zim-media";

/**
 * Doug Wallet through TALOS's wallet relay (docs/adr/doug-0135-doug-wallet.md §2, §5, §7), the installation's side.
 * A server without the wallet service's address and secret reaches the credit wallet and the house services through
 * the relay on talos.app. It registers there on first use (no account, nothing to configure), as with the connector
 * relay (docs/adr/doug-0072-connectors-via-talos.md), and keeps what the relay gave it. Every call names the workspace
 * that pays (`x-talos-org`); the relay builds the wallet's key from it and this installation's id, so nothing here can
 * name another's wallet.
 *
 * That id is what the workspaces' paid credits hang on, so it is never replaced by accident (§5, "Identity"): it
 * registers only while nothing is stored, a 401 is reported and read as the relay being unavailable (never a reason to
 * register again), a stored identity it can't use (another relay, a key it can't open) is an error, never "none".
 *
 * A relay that never answered isn't there (§7): `available()` reads false until it has answered once, asked behind the
 * scenes, and a relay that stopped answering is remembered for a minute (`AWAY_MS`), so nothing waits on it more than
 * once a minute.
 */

export interface WalletRelayIdentity {
  instanceId: string;
  secret: string;
}

/** What an installation keeps from the wallet relay (the engine stores it sealed in `instance_wallet_relay`). */
export interface WalletRelayCredentials {
  /**
   * The stored identity; null only when none is stored. Throws `WalletRelayIdentityError` when one is stored that
   * this server can't use (for another relay, or sealed with a key it no longer has): never read as none.
   */
  get(): Promise<WalletRelayIdentity | null>;
  /**
   * Stores a first identity unless one is stored already (another replica registered first), and returns the one
   * stored: every replica ends with the same identity.
   */
  save(credentials: WalletRelayIdentity): Promise<WalletRelayIdentity>;
}

/**
 * The relay's address in a normal form, for comparing a stored identity's relay with this server's: the scheme and
 * host in lower case, the default port dropped, the trailing slashes, query and fragment dropped.
 */
export function walletRelayUrlForm(raw: string): string {
  try {
    const url = new URL(raw.trim());
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return raw.trim().replace(/\/+$/, "");
  }
}

/** What the relay serves now and the hints a screen needs (`GET services`, §5). */
export interface WalletRelayServices {
  pricing: { creditsPerUsd: number; marginBps: number } | null;
  services: { id: string; costNanoUsd?: number; unit?: string; model?: string; models?: string[] }[];
  /**
   * What the relay serves free beside the wallet's services (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-11):
   * `gifs`, GIF search for installations without a GIPHY key of their own.
   */
  capabilities?: { gifs?: boolean };
  /**
   * An older installation at this one's address was used at the relay: the workspaces' earlier credits are under that
   * identity (docs/adr/doug-0135-doug-wallet.md §5). Said in the log at every boot while it is so.
   */
  known?: boolean;
}

/** A refusal from the relay, read from its answer: `no_credit` (402, with `balance`), `service_off`, `blocked`… */
export class WalletRelayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly balance?: number,
  ) {
    super(message);
    this.name = "WalletRelayError";
  }

  /** The error an answer carries (`{ error: { code, message, params } }`, or the wallet service's own shape). */
  static async from(response: Response): Promise<WalletRelayError> {
    const body = (await response.json().catch(() => ({}))) as {
      error?: string | { code?: string; message?: string; params?: { balance?: unknown } };
      code?: string;
      balance?: unknown;
    };
    const error = body.error;
    const nested = error && typeof error === "object" ? error : null;
    const code = nested?.code ?? body.code ?? `http_${response.status}`;
    const message =
      nested?.message ?? (typeof error === "string" ? error : `TALOS's wallet relay answered ${response.status}`);
    const balance = nested?.params?.balance ?? body.balance;
    return new WalletRelayError(message, response.status, code, typeof balance === "number" ? balance : undefined);
  }
}

/** TALOS's wallet relay gave no answer (down, or this server can't get out to it), or was away a moment ago. */
export class WalletRelayUnreachableError extends Error {
  constructor(cause: unknown) {
    super(`could not reach TALOS's wallet relay: ${String(cause)}`);
    this.name = "WalletRelayUnreachableError";
  }
}

/**
 * This installation's identity at the relay can't be used as it is (stored for another relay, sealed with a key this
 * server doesn't have, or refused by the relay): the wallet reads as unavailable, as when the relay is away, until
 * someone acts. Nothing registers over it: the workspaces' credits are tied to it.
 */
export class WalletRelayIdentityError extends WalletRelayUnreachableError {
  constructor(readonly reason: string) {
    super(reason);
    this.message = reason;
    this.name = "WalletRelayIdentityError";
  }
}

export interface WalletRelayRequest {
  method?: string;
  /** The workspace that pays: its uuid. */
  org?: string;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  contentType?: string;
  timeoutMs?: number;
  /**
   * Dials even while the relay is remembered as away, for a caller that paces its own tries (the house craft's
   * unlock). A wait the relay itself asked for (`retry-after`) still holds.
   */
  evenIfAway?: boolean;
}

export interface WalletRelayClient {
  /** The relay's base, e.g. `https://talos.app/api/wallet-relay/v1`. */
  readonly url: string;
  /**
   * Registers lazily, only while no identity is stored. Returns the relay's answer whatever its status; throws
   * `WalletRelayUnreachableError` when the relay can't be reached or was away less than a minute ago, and
   * `WalletRelayIdentityError` (one of those) when the stored identity can't be used.
   */
  request(path: string, init?: WalletRelayRequest): Promise<Response>;
  /** Where a WebSocket to the relay opens and the headers it needs (Bun's `new WebSocket(url, { headers })`). */
  socket(
    path: string,
    o: { org: string; query?: Record<string, string> },
  ): Promise<{ url: string; headers: Record<string, string> }>;
  /** `GET services`, kept five minutes; null while the relay can't be reached. */
  services(): Promise<WalletRelayServices | null>;
  /** The wallet service's own routes through the relay's passthrough, for `createZimMediaOver`. */
  transport(): ZimMediaTransport;
  /**
   * Whether the relay has answered and answers now, from memory, never waiting: false until it has answered once and
   * for a minute after it stopped. While false it asks the relay behind the scenes (at most once a minute).
   */
  available(): boolean;
  /**
   * Whether this installation has an identity at the relay, from memory, never waiting: one it registered now or in an
   * earlier life (stored, even one it can't use at the moment). False on a server that never reached a relay, which
   * therefore has no wallet to show anyone (§7); true keeps the wallet's page there while the relay is merely away.
   */
  registered(): boolean;
}

/** How long `services()` keeps the relay's answer. */
const SERVICES_TTL_MS = 5 * 60_000;
/** How long a relay that didn't answer (or a registration that failed, or an identity refused) is remembered. */
export const WALLET_RELAY_AWAY_MS = 60_000;

/** Where the client says what happened to its identity: the server's log. */
export interface WalletRelayLog {
  warn(message: string, detail?: Record<string, unknown>): void;
  error(message: string, detail?: Record<string, unknown>): void;
}

export function createWalletRelayClient(o: {
  url: string;
  credentials: WalletRelayCredentials;
  publicUrl: string;
  version: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: WalletRelayLog;
}): WalletRelayClient {
  const http = o.fetch ?? fetch;
  const base = o.url.replace(/\/+$/, "");
  const now = o.now ?? Date.now;
  const userAgent = `talos/${o.version}`;
  let registering: Promise<WalletRelayIdentity> | null = null;
  /** Whether the relay answered the last time it was asked; false until it has once. */
  let answered = false;
  /** Until when nothing dials: the relay didn't answer, a registration failed or the identity was refused. */
  let awayUntil = 0;
  /** Until when nothing dials at all: the wait the relay asked for. */
  let heldUntil = 0;
  /** Whether an identity at the relay is known to exist for this installation (stored or just made). */
  let identified = false;
  let probing = false;
  let services: { at: number; value: WalletRelayServices } | null = null;
  /** Whether this process already said its identity is a newer one at an address with earlier credits. */
  let toldKnown = false;
  /** Said once a process (each boot), at registration and whenever the relay says so. */
  const sayKnown = (instanceId?: string) => {
    if (toldKnown) return;
    toldKnown = true;
    o.log?.warn("Doug Wallet: this address had another installation at TALOS's wallet relay before this identity", {
      ...(instanceId ? { instanceId } : {}),
      publicUrl: o.publicUrl,
      note: "Credits this server's workspaces bought before (a restore from a backup older than the first registration, for one) are under that other identity. To get them back, ask TALOS's operator to attach this server to it again: they check it is yours, then give <id>.<secret>, stored here with `main.ts wallet-relay-attach <id>.<secret>` (docs/adr/doug-0135-doug-wallet.md §5).",
    });
  };
  /** A refusal's `retry-after`, in ms: how long to wait before asking again (at most two hours). */
  const retryAfterMs = (res: Response) => {
    const seconds = Number(res.headers.get("retry-after"));
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 2 * 3600_000) : 0;
  };

  const away = (why: string) => {
    answered = false;
    awayUntil = now() + WALLET_RELAY_AWAY_MS;
    return new WalletRelayUnreachableError(why);
  };
  /**
   * A relay that answered is there, whatever the status: a refusal in its own shape (JSON) included, a service's 503
   * too. No answer, or a 5xx that isn't the relay's (a proxy in front of it), is a relay away.
   */
  const saw = (res: Response) => {
    const theirs = (res.headers.get("content-type") ?? "").includes("json");
    if (res.status >= 500 && !theirs) {
      away(`answered ${res.status}`);
      return;
    }
    answered = true;
    awayUntil = 0;
  };
  /** Refuses at once while the relay was away less than a minute ago: nothing waits on it more than once a minute. */
  const guard = (evenIfAway = false) => {
    if (now() < (evenIfAway ? heldUntil : awayUntil))
      throw new WalletRelayUnreachableError("away less than a minute ago");
  };
  /** A stored identity this server can't use: said in the log, the wallet unavailable for a minute, then read again. */
  const identityTrouble = (error: WalletRelayIdentityError) => {
    away(error.reason);
    o.log?.error("Doug Wallet: this installation's identity at TALOS's wallet relay can't be used", {
      reason: error.reason,
      relay: base,
      // What the owner must know: nothing was registered over it, and why it matters.
      note: "The credits this server's workspaces bought are tied to that identity. Nothing was registered in its place; the wallet stays unavailable until it is fixed (docs/adr/doug-0135-doug-wallet.md §5).",
    });
    return error;
  };

  function register(): Promise<WalletRelayIdentity> {
    if (registering) return registering;
    const pending = (async () => {
      let res: Response;
      try {
        res = await http(`${base}/instances`, {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json", "user-agent": userAgent },
          body: JSON.stringify({ publicUrl: o.publicUrl, version: o.version }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        throw away(String(error));
      }
      saw(res);
      if (!res.ok) {
        const refused = await WalletRelayError.from(res);
        // A failed registration is kept a minute, as an answer that never came, or as long as the relay asks.
        away(`registration refused (${res.status} ${refused.code})`);
        heldUntil = now() + retryAfterMs(res);
        awayUntil = Math.max(awayUntil, heldUntil);
        throw refused;
      }
      const body = (await res.json().catch(() => ({}))) as Partial<{ id: string; secret: string; known: boolean }>;
      if (typeof body.id !== "string" || typeof body.secret !== "string") {
        away("registration answered without credentials");
        throw new WalletRelayError(
          "TALOS's wallet relay answered the registration without credentials",
          502,
          "bad_answer",
        );
      }
      // Another replica may have registered first: the identity stored is the one every replica uses.
      const stored = await o.credentials.save({ instanceId: body.id, secret: body.secret });
      identified = true;
      o.log?.warn("Doug Wallet: this installation registered at TALOS's wallet relay", {
        instanceId: stored.instanceId,
        note: "Back up the instance_wallet_relay row and the key that seals it: the workspaces' credits are tied to this identity.",
      });
      if (body.known === true && stored.instanceId === body.id) sayKnown(stored.instanceId);
      return stored;
    })().finally(() => {
      registering = null;
    });
    registering = pending;
    return pending;
  }

  async function current(evenIfAway = false): Promise<WalletRelayIdentity> {
    guard(evenIfAway);
    let stored: WalletRelayIdentity | null;
    try {
      stored = await o.credentials.get();
    } catch (error) {
      // An identity is stored, though this server can't use it now: the workspaces' credits are tied to it.
      if (error instanceof WalletRelayIdentityError) {
        identified = true;
        throw identityTrouble(error);
      }
      throw error;
    }
    if (stored) identified = true;
    return stored ?? (await register());
  }

  const authHeaders = (who: WalletRelayIdentity, org?: string): Record<string, string> => ({
    authorization: `Bearer ${who.instanceId}.${who.secret}`,
    // Kept by the relay as this installation's address (authenticated calls only): a top-up returns there.
    "x-talos-public-url": o.publicUrl,
    "user-agent": userAgent,
    ...(org ? { "x-talos-org": org } : {}),
  });

  async function request(path: string, init: WalletRelayRequest = {}): Promise<Response> {
    const who = await current(init.evenIfAway);
    let res: Response;
    try {
      res = await http(`${base}/${path.replace(/^\/+/, "")}`, {
        method: init.method ?? "GET",
        headers: {
          accept: "application/json",
          ...authHeaders(who, init.org),
          ...(init.body !== undefined ? { "content-type": init.contentType ?? "application/json" } : {}),
          ...init.headers,
        },
        ...(init.body !== undefined ? { body: init.body } : {}),
        signal: AbortSignal.timeout(init.timeoutMs ?? 60_000),
      });
    } catch (error) {
      throw away(String(error));
    }
    saw(res);
    if (res.status === 401) {
      // Never registered over: a new id would strand every credit the workspaces bought. Reported, and the wallet
      // reads as unavailable; the identity is tried again a minute later (the operator may have attached it again).
      identityTrouble(
        new WalletRelayIdentityError(`the relay doesn't know installation ${who.instanceId} or its secret (401)`),
      );
    }
    return res;
  }

  async function readServices(): Promise<WalletRelayServices | null> {
    if (services && now() - services.at < SERVICES_TTL_MS) return services.value;
    try {
      const res = await request("services");
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return services?.value ?? null;
      }
      const body = (await res.json()) as Partial<WalletRelayServices>;
      const value: WalletRelayServices = {
        pricing: body.pricing ?? null,
        services: Array.isArray(body.services) ? body.services.filter((s) => typeof s?.id === "string") : [],
        ...(body.known === true ? { known: true } : {}),
        ...(body.capabilities && typeof body.capabilities === "object"
          ? { capabilities: { gifs: body.capabilities.gifs === true } }
          : {}),
      };
      if (value.known) sayKnown();
      services = { at: now(), value };
      return value;
    } catch {
      return null;
    }
  }

  /** Asks the relay behind the scenes, once at a time and at most once a minute while it is away. */
  const probe = () => {
    if (probing || now() < awayUntil) return;
    probing = true;
    void readServices().finally(() => {
      probing = false;
    });
  };

  return {
    url: base,
    request,
    available: () => {
      if (answered) return true;
      probe();
      return false;
    },
    registered: () => {
      if (!identified) probe();
      return identified;
    },

    async socket(path, { org, query }) {
      const who = await current();
      const url = new URL(`${base}/${path.replace(/^\/+/, "")}`);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
      return { url: url.toString(), headers: authHeaders(who, org) };
    },

    services: readServices,

    transport(): ZimMediaTransport {
      return async (method, path, body, contentType, timeoutMs = 30_000) => {
        let res: Response;
        try {
          res = await request(`wallet${path.startsWith("/") ? path : `/${path}`}`, {
            method,
            ...(body !== undefined ? { body, contentType: contentType ?? "application/json" } : {}),
            timeoutMs,
          });
        } catch (error) {
          if (error instanceof WalletRelayError) throw new ZimMediaError(error.message, error.status, error.code);
          throw new ZimMediaError("O serviço de mídia não respondeu.", 502);
        }
        if (!res.ok) throw await zimMediaRefusal(res);
        return res;
      };
    },
  };
}
