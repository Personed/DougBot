import { randomUUID } from "node:crypto";
import type { Config } from "@dougbot/config";
import { ValidationError } from "@dougbot/engine/errors";
import { callJev, type JevKey, JevOffError, type JevState } from "@dougbot/engine/jev-key";
import { JEV_RELAY_LIMITS, jevRelayRequest } from "@dougbot/engine/jev-relay";
import { jevCostNanoUsd, jevCostOf } from "@dougbot/engine/router-jev";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  relayError,
  requireOrg,
  type WalletRelayDeps,
  type WalletRelayEnv,
  type WalletRelayHints,
  walletRelayRouter,
  walletUnknown,
} from "./kit";

/**
 * Jev at the wallet relay (docs/adr/doug-0135-doug-wallet.md §8.4): `POST jev/systemone`, TypeSafe's request as written
 * (checked by `jevRelayRequest`, as the courtesy week's relay does, docs/adr/doug-0105-jev-courtesy-relay.md), for the
 * workspace `x-dougbot-org` names. Before Jev is called, the most the request can cost by its own content
 * (`jevRequestMostTokens` at Jev's price) is held against the workspace's wallet under its lock (§6), so a burst of
 * large requests on a small wallet is refused once their holds reach what it can spend (402 `no_credit`); the call is
 * made with this server's own Jev key, and what it cost (`jevCostOf`) is charged to the workspace's wallet beside the
 * answer, which goes back as TypeSafe gave it, and only then is the hold released. A request Jev refused as malformed is the installation's (400 `jev_rejected`, nothing
 * charged); our own key's trouble is 503 `jev_unavailable`. Served only while this server's key is one of its own
 * (`JevKey.own`), never a courtesy week's or the wallet's. Nothing of a request or an answer is stored or logged.
 *
 * One installation never turns Jev off for the others (§8.4): a relayed call reports into this server's own key memory
 * only that the key answered (`ok`), never an outage: a request one installation found TypeSafe answers 5xx to would
 * otherwise skip Jev for every DougBot workspace, and the server's own calls find a real outage by themselves. The
 * relay's calls together stay under `WALLET_RELAY_JEV_LIMITS.relayPerMinute`, so DougBot's own workspaces keep their
 * share of the key's own rate limit whatever the installations send. A refusal of one installation's
 * request (401, 403, credit words in an error) or a limit its burst hit (429) is that installation's alone, remembered
 * here per installation (`held`), and answered to it without calling until it passes. Only the models DougBot's own
 * features send are relayed (`walletRelayJevModels`).
 */
export interface WalletRelayJevDeps {
  /** This server's own Jev key, which every relayed call is made with. */
  jevKey: Pick<JevKey, "key" | "report" | "usable" | "own">;
  /** Tests: TypeSafe answered by a fake. */
  fetch?: typeof fetch;
}

/** TypeSafe's own header for images Jev looks at: the only one passed on. */
const PASSED_HEADERS = ["typesafe-danger-zone-images"];

/**
 * Calls per installation, every workspace together: the courtesy relay's limits, a busy server's peaks. And every
 * installation together (`relayPerMinute`, per relay process): TypeSafe limits the key, not the caller, and this code
 * doesn't know the key's own limit, so a constant: two and a half busy installations' peaks, well below what a key
 * that serves DougBot's own workspaces takes, so their calls never meet the key's limit for an installation's burst.
 */
export const WALLET_RELAY_JEV_LIMITS = {
  perMinute: JEV_RELAY_LIMITS.perMinute,
  perDay: JEV_RELAY_LIMITS.perDay,
  relayPerMinute: { limit: 600, windowMs: 60_000 },
} as const;

/**
 * A relayed request's body at most. The largest DougBot's own features send is a screen judgment: a screenshot (JPEG at
 * quality 70; the busiest page measured at 4K is about 250 KB, a third more as base64) with a page of state. 2 MiB is
 * six times that; the courtesy relay's 8 MiB is never needed here.
 */
export const WALLET_RELAY_JEV_BODY_BYTES = 2 * 1024 * 1024;

/**
 * How the most a request can cost is counted (§8.4). Text: one token per UTF-8 byte of the request as JSON, images'
 * data left out. No tokenizer makes a token of less than a byte, so this errs high for every language (Chinese and
 * Japanese run near a token a character, three bytes each; dense symbols near a token a byte). Images: each at most
 * one token per 14×14 pixels (the smallest patch vision encoders use, no merging), its dimensions read from its own
 * header, at most `JEV_IMAGE_MAX_SIDE` a side and `JEV_IMAGES_MAX` of them. The answer costs nothing: Jev's output
 * tokens are free (`JEV_NANO_USD_PER_INPUT_TOKEN`).
 */
export const JEV_HOLD_RULES = {
  bytesPerToken: 1,
  pixelsPerImageToken: 14 * 14,
  imageMaxSide: 8192,
  imagesMax: 4,
} as const;

/** How long a call's hold lasts when nothing releases it (the process died mid-call): past the call's own deadline. */
const JEV_HOLD_MS = 5 * 60_000;

/** How long one installation's refused request (401, 403, a credit refusal) keeps its calls from Jev here. */
export const WALLET_RELAY_JEV_REFUSED_HOLD_MS = 5 * 60_000;
/** One installation's 429 without `retry-after`: TypeSafe's errors page says only "retry after a short delay". */
const RATE_LIMITED_HOLD_MS = 10_000;

/**
 * The Jev models DougBot's own features send, the only ones relayed: the judge and the router ask `jev-latest`, the
 * screen judgments `JEV_VISION_MODEL` (`jev-preview` unless this server sets another).
 */
export function walletRelayJevModels(config: Pick<Config, "JEV_VISION_MODEL">): ReadonlySet<string> {
  return new Set(["jev-latest", "jev-preview", config.JEV_VISION_MODEL]);
}

/** What `GET services` says of Jev: its price per input token (output tokens are free). */
export function walletRelayJevHints(deps: WalletRelayDeps): WalletRelayHints {
  const jev = deps.services?.jev;
  if (!jev?.jevKey.own()) return {};
  return { jev: { costNanoUsd: jevCostOf({ input_tokens: 1 }), unit: "input_token", model: "jev-latest" } };
}

export function walletRelayJevRoutes(deps: WalletRelayDeps) {
  const app = walletRelayRouter();
  const models = walletRelayJevModels(deps.config);
  /** Per installation: until when its calls aren't made, and whether for a limit (429) or a refusal (503). */
  const held = new Map<string, { until: number; why: "rate_limited" | "refused" }>();
  app.use("/jev/*", requireOrg);
  app.use(
    "/jev/*",
    bodyLimit({
      maxSize: WALLET_RELAY_JEV_BODY_BYTES,
      onError: (c) =>
        relayError(c, 413, "too_large", `The request is too large (max ${WALLET_RELAY_JEV_BODY_BYTES} bytes)`),
    }),
  );

  app.post("/jev/systemone", async (c) => {
    const jev = deps.services?.jev;
    if (!jev?.jevKey.own()) return relayError(c, 404, "service_off", "This relay doesn't serve Jev");
    const installation = c.get("installation").id;
    for (const [kind, rule] of [
      ["m", WALLET_RELAY_JEV_LIMITS.perMinute],
      ["d", WALLET_RELAY_JEV_LIMITS.perDay],
    ] as const) {
      const taken = await deps.rateLimiter.consume(`wallet-relay:jev:${kind}:${installation}`, rule);
      if (!taken.allowed) return limited(c, taken.resetAt);
    }
    let request: ReturnType<typeof jevRelayRequest>;
    let tokens: number;
    try {
      request = jevRelayRequest(await c.req.json().catch(() => null));
      tokens = jevRequestMostTokens(request);
    } catch (error) {
      if (error instanceof ValidationError) return relayError(c, 400, error.code, error.message);
      throw error;
    }
    if (!models.has(request.model)) {
      return relayError(c, 400, "invalid_request", "model must be one DougBot's features use");
    }
    const hold = held.get(installation);
    if (hold && hold.until > Date.now()) {
      if (hold.why === "rate_limited") return limited(c, new Date(hold.until));
      return relayError(c, 503, "jev_unavailable", "Jev isn't answering through DougBot right now", {
        retryable: true,
      });
    }
    if (hold) held.delete(installation);
    // Every installation together, after its own: DougBot's own workspaces keep their share of the key's limit.
    const relayWide = await deps.rateLimiter.consume("wallet-relay:jev:all", WALLET_RELAY_JEV_LIMITS.relayPerMinute);
    if (!relayWide.allowed) return limited(c, relayWide.resetAt);
    // The most this request can cost, held under the wallet's lock before Jev hears it (§6).
    const wallet = c.get("wallet");
    const holdId = randomUUID();
    const taken = await deps.charges.hold({
      id: holdId,
      wallet,
      credits: Math.max(1, Math.ceil(await deps.charges.creditsFor(jevCostNanoUsd(tokens)))),
      ttlMs: JEV_HOLD_MS,
    });
    if (taken === "unknown") return walletUnknown(c);
    if (taken === "short") {
      const left = await deps.charges.available(wallet);
      return relayError(c, 402, "no_credit", "The workspace's Doug Wallet has no credits for this", {
        balance: Math.max(0, Math.floor(left ?? 0)),
      });
    }
    try {
      return await served(c, jev, request, installation, wallet);
    } finally {
      // Its charge is written (or there was nothing to charge): the unsent charge now counts against the wallet.
      await deps.charges.release(holdId).catch(() => {});
    }
  });

  /** The call itself, its hold taken: Jev's answer and its charge, or the refusal to give. */
  async function served(
    c: Context<WalletRelayEnv>,
    jev: WalletRelayJevDeps,
    request: ReturnType<typeof jevRelayRequest>,
    installation: string,
    wallet: string,
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    for (const name of PASSED_HEADERS) {
      const value = c.req.header(name);
      if (value) headers[name] = value.slice(0, 200);
    }
    let answer: { usage?: { input_tokens?: number; cost?: unknown } } & Record<string, unknown>;
    const outcome: { state?: JevState; retryAfterMs?: number } = {};
    // What a relayed call says about this server's key: only that it answered. Never an outage, which the server's own
    // calls find by themselves: a request one installation found TypeSafe fails on must not skip Jev for everyone.
    const source = {
      key: () => jev.jevKey.key(),
      usable: () => jev.jevKey.usable(),
      report: (state: JevState, retryAfterMs?: number, key?: string) => {
        outcome.state = state;
        outcome.retryAfterMs = retryAfterMs;
        if (state === "ok") jev.jevKey.report(state, retryAfterMs, key);
      },
    };
    try {
      answer = await callJev(source, {
        body: request,
        headers,
        timeoutMs: JEV_RELAY_LIMITS.timeoutMs,
        ...(jev.fetch ? { fetch: jev.fetch } : {}),
      });
    } catch (error) {
      // This installation's own: remembered for it alone, never in the key's memory every workspace reads.
      const said = outcome.state;
      if (said === "invalid" || said === "no_credit") {
        held.set(installation, { until: Date.now() + WALLET_RELAY_JEV_REFUSED_HOLD_MS, why: "refused" });
      }
      // The request's own fault (an image of the wrong size, a malformed question) is the installation's: nothing is
      // charged, and it never reads as an outage there.
      const status = Number(/answered (\d{3})$/.exec(error instanceof Error ? error.message : "")?.[1]);
      if ([400, 413, 415, 422].includes(status)) {
        return relayError(c, 400, "jev_rejected", `Jev refused the request (${status})`);
      }
      if (said === "rate_limited") {
        const until = Date.now() + (outcome.retryAfterMs ?? RATE_LIMITED_HOLD_MS);
        held.set(installation, { until, why: "rate_limited" });
        return limited(c, new Date(until));
      }
      // Our own key's trouble, or this installation's refusal held: it reads as an outage and its next step decides.
      const off = error instanceof JevOffError;
      deps.log?.warn("wallet relay: Jev didn't answer", { off, error: off ? undefined : String(error) });
      return relayError(c, 503, "jev_unavailable", "Jev isn't answering through DougBot right now", {
        retryable: true,
      });
    }
    // Charged once, by the call's own key, beside the answer (§6): the batch goes on the workers' tick.
    await deps.charges.charge({ wallet, service: "jev", costNanoUsd: jevCostOf(answer.usage), key: randomUUID() });
    return c.json(answer, 200);
  }

  return app;
}

/**
 * The most input tokens a relayed request can be billed for, by its own content (`JEV_HOLD_RULES`). A 400
 * `ValidationError` for what DougBot's features never send: an asset other than a JPEG or PNG in `data_base64`, an
 * image whose size can't be read or is past the side limit, more images than the limit.
 */
export function jevRequestMostTokens(request: Record<string, unknown>): number {
  const { assets, ...rest } = request;
  let tokens = Buffer.byteLength(JSON.stringify(rest), "utf8") / JEV_HOLD_RULES.bytesPerToken;
  if (assets === undefined) return Math.ceil(tokens);
  const bad = (message: string) => new ValidationError(message, "invalid_request");
  if (!assets || typeof assets !== "object" || Array.isArray(assets)) throw bad("assets: an object of images");
  const entries = Object.entries(assets as Record<string, unknown>);
  if (entries.length > JEV_HOLD_RULES.imagesMax) throw bad(`assets: at most ${JEV_HOLD_RULES.imagesMax} images`);
  for (const [name, asset] of entries) {
    const { data_base64: data, format, ...other } = (asset ?? {}) as Record<string, unknown>;
    if (typeof data !== "string" || (format !== "jpeg" && format !== "png") || Object.keys(other).length > 0) {
      throw bad("assets: each one { data_base64, format: jpeg | png }");
    }
    const size = imageSizeOf(Buffer.from(data, "base64"), format);
    if (!size || size.width > JEV_HOLD_RULES.imageMaxSide || size.height > JEV_HOLD_RULES.imageMaxSide) {
      throw bad(`assets: an image of at most ${JEV_HOLD_RULES.imageMaxSide} pixels a side`);
    }
    tokens += Buffer.byteLength(name, "utf8") + (size.width * size.height) / JEV_HOLD_RULES.pixelsPerImageToken;
  }
  return Math.ceil(tokens);
}

/** An image's dimensions from its own header (PNG's IHDR, a JPEG's start of frame); null when it has none. */
export function imageSizeOf(bytes: Uint8Array, format: "jpeg" | "png"): { width: number; height: number } | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format === "png") {
    if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString("latin1", 12, 16) !== "IHDR") return null;
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1] as number;
    // Fill bytes, and markers without a length.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    const length = b.readUInt16BE(at + 2);
    // Every start of frame but DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > b.length) return null;
      return { height: b.readUInt16BE(at + 5), width: b.readUInt16BE(at + 7) };
    }
    if (marker === 0xda || marker === 0xd9) return null;
    at += 2 + length;
  }
  return null;
}

function limited(c: Context<WalletRelayEnv>, resetAt: Date) {
  c.header("retry-after", String(Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))));
  return relayError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
}
