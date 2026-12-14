import { ZimMediaError, type ZimMediaTransport, zimMediaHmacTransport } from "@talos/adapters";
import {
  authenticateWalletRelay,
  isUuid,
  registerWalletRelay,
  relayPassthrough,
  WALLET_RELAY_LIMITS,
  walletRelayRequestAllowed,
} from "@talos/engine/wallet/relay";
import { WALLET_SERVICES } from "@talos/engine/wallet/services";
import type { Context } from "hono";
import { requestLimitIp } from "../../http/client-ip";
import { walletRelayAiHints, walletRelayAiRoutes } from "./ai";
import { walletRelayAudioBankRoutes } from "./audio-bank";
import { walletRelayCraftRoutes } from "./craft";
import { walletRelayGifsRoutes, walletRelayGifsServed } from "./gifs";
import { walletRelayJevHints, walletRelayJevRoutes } from "./jev";
import { relayError, type WalletRelayDeps, type WalletRelayEnv, walletRelayRouter } from "./kit";
import { walletRelayPhoneHookRoutes, walletRelayPhoneRoutes } from "./phone";
import { walletRelaySpeechHints, walletRelaySpeechRoutes } from "./speech";
import { walletRelayVoiceHints, walletRelayVoiceRoutes } from "./voice";
import { walletRelayWebHints, walletRelayWebRoutes } from "./web";

export type { WalletRelayDeps } from "./kit";

/** How long the wallet service may take: a generation answers within the call, a reference video crosses twice. */
const SLOW_MS = 300_000;

/**
 * TALOS's wallet relay (docs/adr/doug-0135-doug-wallet.md §5), mounted at `/api/wallet-relay/v1` only with
 * `WALLET_RELAY_SERVE=on` on a server that reaches the wallet service itself. Server to server, no session or CSRF:
 * installations register on their own and then call with `Authorization: Bearer <id>.<secret>`; where a workspace pays,
 * `x-talos-org` names it. `wallet/v1/…` is the wallet service's own routes through an allowlist, with the
 * workspace's relayed key in place of its id; the metered services are one router each (`jev.ts`, `voice.ts`, `ai.ts`,
 * `speech.ts`, `web.ts`), and the house craft's unlock is `craft.ts`. Nothing of a request or an answer is logged or
 * stored.
 */
export function walletRelayRoutes(deps: WalletRelayDeps) {
  const app = walletRelayRouter();
  const { db, rateLimiter, log } = deps;
  const transport =
    deps.transport ??
    (deps.config.ZIM_MEDIA_URL && deps.config.ZIM_MEDIA_SECRET
      ? zimMediaHmacTransport({
          url: deps.config.ZIM_MEDIA_URL,
          secret: deps.config.ZIM_MEDIA_SECRET,
          ...(deps.fetch ? { fetch: deps.fetch } : {}),
        })
      : null);

  app.post("/instances", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, deps.trustedProxies);
    const perIp = await rateLimiter.consume(`wallet-relay:register:${ip}`, WALLET_RELAY_LIMITS.registerPerIp);
    if (!perIp.allowed) return limited(c, perIp.resetAt);
    const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const created = await registerWalletRelay(db, { publicUrl: body.publicUrl, version: body.version });
    // Whether its address had a used installation goes to the operator's log only, never to the caller (§5).
    log?.info("wallet relay: installation registered", {
      instanceId: created.id,
      usedBefore: Boolean(created.usedBefore),
    });
    return c.json({ id: created.id, secret: created.secret, known: false }, 201);
  });

  // The calling service's reports, at one-use addresses whose secret is their credential: before the bearer check.
  app.route("/", walletRelayPhoneHookRoutes(deps));

  app.use("*", async (c, next) => {
    const who = await authenticateWalletRelay(
      db,
      c.req.header("authorization") ?? c.req.header("x-api-key"),
      c.req.header("x-talos-public-url"),
      new Date(),
      // Only a call for one of its workspaces makes a registration used (addendum 2026-12-05).
      isUuid(c.req.header("x-talos-org")),
    );
    if (who === "unauthorized") return relayError(c, 401, "unauthorized", "Unknown installation or wrong secret");
    if (who === "blocked")
      return relayError(c, 403, "blocked", "This installation is cut off from TALOS's wallet relay");
    const allowed = await walletRelayRequestAllowed(rateLimiter, who.id);
    if (!allowed.allowed) return limited(c, allowed.resetAt);
    c.set("installation", who);
    c.set("deps", deps);
    await next();
  });

  app.get("/services", async (c) => {
    // What this server offers its own workspaces, less what the relay keeps from other installations: the house voice
    // only where the relay's voices serve it (`WALLET_RELAY_HOUSE_VOICE`, §8.2); Gemini Live and the house phone line
    // only where their routers have what they need (addendum 2026-12-11).
    const relayServes = (id: (typeof WALLET_SERVICES)[number]) =>
      id === "house-voice"
        ? Boolean(deps.services?.voice?.houseServed())
        : id === "gemini-live"
          ? Boolean(deps.services?.voice?.geminiServed())
          : id === "phone-call"
            ? Boolean(deps.services?.phone)
            : true;
    const served = await Promise.all(
      WALLET_SERVICES.map(async (id) => (relayServes(id) && (await deps.wallet.served(id)) ? id : null)),
    );
    // Each router says its own services' hints (their cost per unit, their model).
    const hints = {
      ...walletRelayJevHints(deps),
      ...walletRelayVoiceHints(deps),
      ...walletRelayAiHints(deps),
      ...walletRelaySpeechHints(deps),
      ...walletRelayWebHints(deps),
    };
    // Never whether an older installation had this one's address (addendum 2026-12-05): the address is the caller's
    // to say, so the answer would tell anyone about any address.
    return c.json(
      {
        pricing: await deps.wallet.pricing(),
        services: served.filter((id) => id !== null).map((id) => ({ id, ...hints[id] })),
        // What the relay serves free beside the wallet (addendum 2026-12-11): an id list keeps every
        // `WalletServiceId` reader as it was.
        capabilities: { gifs: walletRelayGifsServed(deps) },
      },
      200,
    );
  });

  app.all("/wallet/*", async (c) => {
    if (!transport) return relayError(c, 404, "service_off", "This relay has no wallet service");
    const path = c.req.path;
    const at = path.indexOf("/wallet/v1/");
    const url = new URL(c.req.url);
    const asked = at < 0 ? path : `${path.slice(at + "/wallet".length)}${url.search}`;
    const installation = c.get("installation");
    const pass = relayPassthrough(c.req.method, asked, installation.id);
    if (!pass.ok) return relayError(c, pass.status, pass.code, pass.message);
    if (pass.needsCredit && pass.wallet) {
      const left = await deps.charges.available(pass.wallet);
      if (left === null)
        return relayError(c, 503, "media_unavailable", "The wallet didn't answer. Try again later", {
          retryable: true,
        });
      if (left < 1)
        return relayError(c, 402, "no_credit", "The workspace's Doug Wallet has no credits", {
          balance: Math.max(0, Math.floor(left)),
        });
    }
    const hasBody = c.req.method !== "GET" && c.req.method !== "HEAD";
    const body = hasBody ? new Uint8Array(await c.req.arrayBuffer()) : undefined;
    if (pass.topup && !returnsHome(body, installation.publicUrl)) {
      return relayError(c, 400, "return_url", "A top-up returns to the installation's own address");
    }
    // A write that spends: priced here and held under the wallet's lock before the wallet service sees it, so it can
    // never take credits the relay holds for a call that is running (§5).
    let hold: { id: string; wallet: string; credits: number } | null = null;
    if (pass.spends && pass.wallet) {
      const priced = await spendingPrice(transport, pass.spends, pass.wallet, body);
      if (priced instanceof ZimMediaError) return walletRefusal(c, priced);
      if (priced === "unavailable")
        return relayError(c, 503, "media_unavailable", "The wallet didn't answer. Try again later", {
          retryable: true,
        });
      if (priced > 0) {
        const id = crypto.randomUUID();
        const held = await deps.charges.hold({ id, wallet: pass.wallet, credits: priced, ttlMs: SLOW_MS + 60_000 });
        if (held === "unknown")
          return relayError(c, 503, "media_unavailable", "The wallet didn't answer. Try again later", {
            retryable: true,
          });
        if (held === "short") {
          const left = (await deps.charges.available(pass.wallet)) ?? 0;
          return relayError(c, 402, "no_credit", "The workspace's Doug Wallet has no credits for this", {
            needed: priced,
            balance: Math.max(0, Math.floor(left)),
          });
        }
        hold = { id, wallet: pass.wallet, credits: priced };
      }
    }
    const slow =
      pass.needsCredit || (pass.method === "POST" && /\/generations$/.test(pass.path)) || /\/file$/.test(pass.path);
    const sentAt = Date.now();
    let res: Response;
    try {
      res = await transport(
        pass.method,
        pass.path,
        body && body.byteLength > 0 ? body : undefined,
        c.req.header("content-type") ?? undefined,
        slow ? SLOW_MS : 60_000,
      );
    } catch (error) {
      if (hold) {
        // Refused by the wallet service: nothing was spent, the hold goes at once. No answer (or a failure of its
        // own): it may have spent, so the hold stays as taken until no balance from before it can stand in.
        if (error instanceof ZimMediaError && error.status >= 400 && error.status < 500)
          await deps.charges.release(hold.id);
        else await deps.charges.takeHold(hold.id, hold.credits);
      }
      if (!(error instanceof ZimMediaError)) throw error;
      return walletRefusal(c, error);
    }
    const headers = new Headers();
    const type = res.headers.get("content-type");
    if (type) headers.set("content-type", type);
    if (!hold) {
      // A write may have changed the balance at the wallet service: the relay's next check reads it again (§6).
      if (pass.wallet && pass.method !== "GET") deps.charges.forgetBalance(pass.wallet);
      const length = res.headers.get("content-length");
      if (length) headers.set("content-length", length);
      return new Response(res.body, { status: res.status, headers });
    }
    // Spent: the hold stays, taken, against every balance read before now; the balance after the write (its answer's,
    // else read now) is noted as holding it, so the relay never goes on believing the balance from before the debit.
    await deps.charges.takeHold(hold.id, hold.credits);
    const answer = await res.arrayBuffer();
    const said = balanceIn(answer);
    if (said !== null) deps.charges.noteBalance(hold.wallet, said, { asked: sentAt, includes: [hold.id] });
    else {
      const after = Date.now();
      const read = await deps.media.balance(hold.wallet).catch(() => null);
      if (read) deps.charges.noteBalance(hold.wallet, read.balance, { asked: after, includes: [hold.id] });
      else deps.charges.forgetBalance(hold.wallet);
    }
    return new Response(answer, { status: res.status, headers });
  });

  app.route("/", walletRelayJevRoutes(deps));
  app.route("/", walletRelayVoiceRoutes(deps));
  app.route("/", walletRelayAiRoutes(deps));
  app.route("/", walletRelaySpeechRoutes(deps));
  app.route("/", walletRelayWebRoutes(deps));
  app.route("/", walletRelayCraftRoutes(deps));
  app.route("/", walletRelayAudioBankRoutes(deps));
  app.route("/", walletRelayGifsRoutes(deps));
  app.route("/", walletRelayPhoneRoutes(deps));

  app.notFound((c) => relayError(c, 404, "not_found", "Route not found"));
  app.onError((error, c) => {
    log?.error("wallet relay: unhandled error", { path: c.req.routePath, error: String(error) });
    return relayError(c, 500, "internal_error", "Something went wrong on our side", { retryable: true });
  });
  return app;
}

/** The wallet service's refusal, in its own shape and status. */
function walletRefusal(c: Context<WalletRelayEnv>, error: ZimMediaError) {
  return c.json(
    {
      error: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(error.needed !== undefined ? { needed: error.needed } : {}),
      ...(error.balance !== undefined ? { balance: error.balance } : {}),
    },
    error.status as 400,
  );
}

/**
 * What a spending write through the passthrough costs, in credits, priced by the relay itself and never from a price
 * the installation sends (§5): a generation by the wallet service's own quote of its request (`POST /v1/quote`, the same
 * body the generation will be priced by), turning the fixed IP on by its month's price in the wallet's own fixed IP
 * status, whatever state it says the IP is in: a `DELETE` the installation lands between this read and the forwarded
 * `PUT` would otherwise let the `PUT` spend a month nothing held. When the IP was on already the wallet service
 * charges nothing, and the balance read after the write, noted as including this hold, counts nothing for it. A quote the
 * wallet service refuses is its refusal, passed on (a request it would refuse anyway); one it can't give is
 * `unavailable`, never a free pass.
 */
async function spendingPrice(
  transport: ZimMediaTransport,
  spends: "generation" | "fixed-ip",
  wallet: string,
  body: Uint8Array | undefined,
): Promise<number | ZimMediaError | "unavailable"> {
  try {
    if (spends === "generation") {
      let request: unknown;
      try {
        request = (JSON.parse(new TextDecoder().decode(body ?? new Uint8Array())) as { request?: unknown })?.request;
      } catch {
        request = undefined;
      }
      if (!request || typeof request !== "object") return new ZimMediaError("Pedido inválido.", 400);
      const quote = (await (await transport("POST", "/v1/quote", JSON.stringify(request))).json()) as {
        credits?: unknown;
      };
      return typeof quote.credits === "number" && Number.isFinite(quote.credits) && quote.credits >= 0
        ? Math.ceil(quote.credits)
        : "unavailable";
    }
    const status = (await (await transport("GET", `/v1/wallets/${wallet}/proxy`)).json()) as {
      status?: unknown;
      monthlyCredits?: unknown;
    };
    return typeof status.monthlyCredits === "number" && Number.isFinite(status.monthlyCredits)
      ? Math.max(0, Math.ceil(status.monthlyCredits))
      : "unavailable";
  } catch (error) {
    if (error instanceof ZimMediaError && error.status >= 400 && error.status < 500 && error.status !== 404)
      return error;
    return "unavailable";
  }
}

/** The balance a wallet service's answer carries (a generation's answer does); null when it carries none. */
function balanceIn(answer: ArrayBuffer): number | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(answer)) as { balance?: unknown };
    return typeof parsed?.balance === "number" && Number.isFinite(parsed.balance) ? parsed.balance : null;
  } catch {
    return null;
  }
}

/**
 * A top-up's checkout comes back to the installation's own address (§5, §8.1): the one it registered with, moved
 * only by its own authenticated calls (`x-talos-public-url`, kept by `authenticateWalletRelay`). This protects the
 * buyer from a mistyped return address, not the relay from the installation, which chooses its own address and may
 * send its buyers wherever it likes.
 */
function returnsHome(body: Uint8Array | undefined, publicUrl: string | null): boolean {
  if (!publicUrl || !body) return false;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body)) as { returnUrl?: unknown };
    return typeof parsed.returnUrl === "string" && new URL(parsed.returnUrl).origin === publicUrl;
  } catch {
    return false;
  }
}

function limited(c: Context<WalletRelayEnv>, resetAt: Date) {
  c.header("retry-after", String(Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))));
  return relayError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
}
