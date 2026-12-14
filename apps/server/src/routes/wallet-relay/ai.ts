import { chargeRelayHouseAi, HOUSE_AI_MODEL } from "@talos/engine/house-ai";
import { isUuid, relayWalletKey } from "@talos/engine/wallet/relay";
import {
  contextWindowOf,
  costNanoUsd,
  isKnownModel,
  OPENROUTER_API,
  PROVIDERS,
  type ProviderInfo,
  usdToNanoUsd,
} from "@talos/providers";
import type { Context, MiddlewareHandler } from "hono";
import { relayError, type WalletRelayDeps, type WalletRelayEnv, type WalletRelayHints, walletRelayRouter } from "./kit";

/**
 * The reserve AI and the navigator at the wallet relay (docs/adr/doug-0135-doug-wallet.md §8.5): `POST ai/house/…` and
 * `POST ai/navigator/…`. An installation's Model Gateway sends here what the provider's own adapter sends (DeepSeek's
 * Anthropic-style messages, OpenRouter's chat completions), with the relay as the adapter's address and the
 * installation's credentials as its API key. An adapter can't add a header, so the workspace that pays rides in the
 * path (`ai/house/<orgId>/v1/messages`). The relay takes streamed calls only, checks the request's shape, pins its
 * model and caps its size, holds the most the call can cost against the wallet (`charges.hold`: its prompt and its
 * `max_tokens`), and calls the provider with the house key on a call of its own, never tied to the installation's
 * connection and with its own deadline: it reads the provider's answer to its end whatever the installation does
 * (passing it on while the installation is there and keeps up) and charges it when the provider is done: the
 * provider's final count, else (an answer the provider broke off, or the relay's deadline) what OpenRouter recorded
 * for the generation, else an estimate that never favours the sender (`estimatedTokens`). An installation that hangs
 * up therefore pays for the answer it asked for. The reserve AI at its list price (`chargeRelayHouseAi`), the
 * navigator at what OpenRouter said, else the price above every navigator model's (`charges.charge`). Nothing of a
 * request or an answer is logged or stored.
 */
export interface WalletRelayAiDeps {
  /** The reserve AI's DeepSeek key (`HOUSE_AI_DEEPSEEK_KEY`); absent: `ai/house` serves nothing. */
  houseKey?: string | null;
  /** DeepSeek's Anthropic-style base; default the catalog's. */
  houseBaseUrl?: string;
  /** The navigator's OpenRouter key (`NAVIGATOR_OPENROUTER_KEY`); absent with no Inception key: no navigator. */
  navigatorKey?: string | null;
  /**
   * The server's Inception key (`INCEPTION_API_KEY`): Mercury (`mercury-3`) on Inception's own API, for installations on
   * the relay as for this server's workspaces (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-11).
   */
  navigatorInceptionKey?: string | null;
  /** Inception's base; default the catalog's. */
  inceptionBaseUrl?: string;
  /** The models the navigator may run (Mercury, then `NAVIGATOR_MODELS`): any other is refused. */
  navigatorModels?: readonly string[];
  /** OpenRouter's base; default its API. */
  navigatorBaseUrl?: string;
  /**
   * How long after a navigator answer that ended without its usage OpenRouter is asked what that generation cost (it
   * keeps the cost by the generation's id a moment after the call), one try per wait; default 2 s, 6 s and 15 s.
   */
  generationLookupMs?: readonly number[];
}

/** What one installation may send here: sizes, output tokens and calls a minute, per service. */
export const WALLET_RELAY_AI_LIMITS = {
  house: { bodyBytes: 4 * 1024 * 1024, maxTokens: 64_000, perMinute: { limit: 120, windowMs: 60_000 } },
  navigator: { bodyBytes: 1024 * 1024, maxTokens: 8_000, perMinute: { limit: 240, windowMs: 60_000 } },
} as const;

/**
 * A navigator call whose cost OpenRouter didn't report and whose model this server can't price: charged at this
 * per-million-token price (US$ 2 in, US$ 8 out), above the navigator's fast models, so a call is never free.
 */
const UNPRICED_NAVIGATOR_NANO_PER_TOKEN = { input: 2_000, output: 8_000 } as const;

/**
 * How long the relay waits for the provider's whole answer (its own deadline, whatever the installation does); past it
 * the call is cut and charged by its estimate. Shorter than the hold's life, so a call is always charged before its
 * hold could expire.
 */
const PROVIDER_DEADLINE_MS = 20 * 60_000;
/** How long an AI call's hold lasts at most: the provider's deadline, plus the time to charge it. */
const HOLD_MS = 30 * 60_000;
/**
 * What the relay keeps for an installation that reads slower than the provider answers: past this much waiting to be
 * read, the installation's side is closed and the relay goes on reading the provider's answer for its charge alone.
 */
export const SLOW_READER_BYTES = 1024 * 1024;
/**
 * A reserve AI call whose charge the wallet service didn't take keeps its hold, at what it cost, until it is taken
 * (`settleRelayHouseAiCharges` tries for 30 days).
 */
const OWED_HOLD_MS = 30 * 24 * 3600_000;
/**
 * The reserve AI's list price where the wallet's catalog can't be read, in credits per million tokens: above the wallet
 * service's own on every count (600 in, 12 cached, 2,400 out), so a hold made without the catalog never comes short.
 */
const HOUSE_AI_FALLBACK_PRICE = { input: 1000, cachedInput: 1000, output: 3000 } as const;
/**
 * Tokens estimated from text, where an estimate is a hold or a charge (docs/adr/doug-0135-doug-wallet.md §6): one
 * token per UTF-8 byte. The providers' tokenizers are byte-level (byte-pair encoding over bytes, or byte fallback),
 * so no text, in any script or of any density, makes more tokens than it has bytes: Chinese or Japanese runs about one
 * token per character (three bytes), base64 and random symbols up to one per byte. A request's JSON has at least a byte
 * for every token of the prompt the provider builds from it (its punctuation outweighs the template's few tokens per
 * message). The prompt's part is capped at the model's context window: a longer prompt is refused and costs nothing.
 */
export const estimatedTokens = (text: string, cap = Number.POSITIVE_INFINITY) =>
  Math.min(cap, Buffer.byteLength(text, "utf8"));
const DEFAULT_GENERATION_LOOKUP_MS = [2_000, 6_000, 15_000] as const;

/** What OpenRouter answers with that the navigator never needs and could spend more: refused. */
const NAVIGATOR_REFUSED_FIELDS = ["models", "plugins", "web_search_options", "route", "preset"] as const;

const DEEPSEEK_BASE =
  (PROVIDERS as Record<string, ProviderInfo>).deepseek?.baseURL ?? "https://api.deepseek.com/anthropic";
const INCEPTION_BASE =
  (PROVIDERS as Record<string, ProviderInfo>).inception?.baseURL ?? "https://api.inceptionlabs.ai/v1";
/** Mercury on Inception's API (`MERCURY_NAVIGATOR`). */
const MERCURY = "mercury-3";
/** OpenRouter's own fields, which Inception's Chat Completions doesn't take. */
const OPENROUTER_ONLY_FIELDS = ["usage", "provider", "transforms", "reasoning"] as const;

/** The charges in flight after answers that ended (tests wait for them). */
const charging = new Set<Promise<unknown>>();
export const walletRelayAiSettled = () => Promise.all([...charging]).then(() => undefined);

const track = (p: Promise<unknown>) => {
  const quiet = p.catch(() => undefined);
  charging.add(quiet);
  void quiet.finally(() => charging.delete(quiet));
};

/** What `GET services` says of the reserve AI and the navigator: both priced by the token. */
export function walletRelayAiHints(deps: WalletRelayDeps): WalletRelayHints {
  const ai = deps.services?.ai;
  return {
    ...(ai?.houseKey ? { "house-ai": { model: HOUSE_AI_MODEL, unit: "token" } } : {}),
    ...(ai?.navigatorKey || ai?.navigatorInceptionKey
      ? { navigator: { unit: "token", models: [...(ai.navigatorModels ?? [])] } }
      : {}),
  };
}

/** The workspace that pays, from the path (`ai/<service>/<orgId>/…`): 400 `invalid_org` without a uuid there. */
const orgFromPath: MiddlewareHandler<WalletRelayEnv> = async (c, next) => {
  const orgId = /\/ai\/(?:house|navigator)\/([^/]*)/.exec(c.req.path)?.[1] ?? "";
  if (!isUuid(orgId)) return relayError(c, 400, "invalid_org", "The path must name the workspace's uuid");
  c.set("orgId", orgId);
  c.set("wallet", relayWalletKey(c.get("installation").id, orgId));
  await next();
};

export function walletRelayAiRoutes(deps: WalletRelayDeps) {
  const app = walletRelayRouter();
  const http = deps.fetch ?? fetch;
  app.use("/ai/house/*", orgFromPath);
  app.use("/ai/navigator/*", orgFromPath);

  app.post("/ai/house/:orgId/v1/messages", async (c) => {
    const slot = deps.services?.ai;
    if (!slot?.houseKey) return relayError(c, 404, "service_off", "This relay has no reserve AI");
    const limits = WALLET_RELAY_AI_LIMITS.house;
    const refused = await refusal(c, "house", limits);
    if (refused) return refused;
    const body = await jsonBody(c, limits.bodyBytes);
    if (body instanceof Response) return body;
    if (body.model !== HOUSE_AI_MODEL) return relayError(c, 400, "model", `Only ${HOUSE_AI_MODEL} answers here`);
    if (!Array.isArray(body.messages)) return relayError(c, 400, "invalid_request", "messages is required");
    if (body.stream !== true) return streamRequired(c);
    capTokens(body, "max_tokens", limits.maxTokens);
    const wallet = c.get("wallet");
    const id = crypto.randomUUID();
    const maxOut = body.max_tokens as number;
    // The request's bytes bound its prompt, up to the model's window (`estimatedTokens`).
    const promptEstimate = estimatedTokens(JSON.stringify(body), contextWindowOf(HOUSE_AI_MODEL));
    const price = await houseAiPrice(deps);
    const creditsOf = (t: { input: number; cached: number; output: number }) =>
      (t.input * price.input + t.cached * price.cachedInput + t.output * price.output) / 1_000_000;
    // The most this call can cost, held while it runs, so calls at once never spend the same credits (§6).
    const held = await deps.charges.hold({
      id,
      wallet,
      credits: creditsOf({ input: promptEstimate, cached: 0, output: maxOut }),
      ttlMs: HOLD_MS,
    });
    if (held === "unknown")
      return relayError(c, 503, "house_ai_unavailable", "The wallet didn't answer. Try again later", {
        retryable: true,
      });
    if (held === "short") return noCredit(c, deps);
    // From here the call lives on its own: whatever the installation does, it ends charged or released.
    const life = lifetime();

    const tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    let inputReported = false;
    // The provider's final count (`message_delta`, or a whole answer's usage) arrived.
    let final = false;
    let text = 0;
    const read = (u: unknown) => {
      if (!u || typeof u !== "object") return false;
      const usage = u as Record<string, unknown>;
      const n = (k: string) =>
        typeof usage[k] === "number" && Number.isFinite(usage[k]) ? (usage[k] as number) : null;
      const input = n("input_tokens");
      if (input !== null) inputReported = true;
      tokens.input = input ?? tokens.input;
      tokens.cacheRead = n("cache_read_input_tokens") ?? tokens.cacheRead;
      tokens.cacheWrite = n("cache_creation_input_tokens") ?? tokens.cacheWrite;
      const output = n("output_tokens");
      tokens.output = output ?? tokens.output;
      return output !== null;
    };
    // Set from the provider's answer below: the estimate reads a whole JSON answer's bytes too.
    let streamed = true;
    // A cache write is priced as input, as DeepSeek bills it (`chargeHouseAi`).
    const settle = async (bytes: number) => {
      // Without the final count: the prompt as reported (or from the request), the output as the larger of what was
      // reported and what crossed, never past what was allowed (docs/adr/doug-0135-doug-wallet.md §8.5).
      const crossed = streamed ? text : Math.max(text, bytes);
      const output = final ? tokens.output : Math.min(maxOut, Math.max(tokens.output, crossed));
      const input = final || inputReported ? tokens.input + tokens.cacheWrite : Math.max(tokens.input, promptEstimate);
      const call = { input, cached: tokens.cacheRead, output };
      if (!call.input && !call.cached && !call.output) return deps.charges.release(id);
      const asked = Date.now();
      const charged = await chargeRelayHouseAi(
        deps.db,
        deps.media,
        { id, wallet, inputTokens: call.input, cachedInputTokens: call.cached, outputTokens: call.output },
        deps.log,
      );
      if (charged === "owed") {
        // Its row is written but the wallet didn't take it now: held at what it cost until it is taken or parked
        // (`settleRelayHouseAiCharges` releases it either way).
        return deps.charges.setHold(id, creditsOf(call), OWED_HOLD_MS);
      }
      // Taken (its balance noted, with this charge in it), or not even written: nothing will take it, so nothing holds.
      if (charged) deps.charges.noteBalance(wallet, charged.balance, { asked, includes: [id] });
      return deps.charges.release(id);
    };
    const query = new URL(c.req.url).searchParams.get("beta") === "true" ? "?beta=true" : "";
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream",
      "x-api-key": slot.houseKey,
      "anthropic-version": c.req.header("anthropic-version") ?? "2023-06-01",
    };
    const beta = c.req.header("anthropic-beta");
    if (beta) headers["anthropic-beta"] = beta;
    const upstream = await reach(
      http,
      `${(slot.houseBaseUrl ?? DEEPSEEK_BASE).replace(/\/+$/, "")}/v1/messages${query}`,
      headers,
      body,
    );
    // Past the relay's deadline before any header: the provider had the prompt, so it is charged as sent.
    if (upstream === "timeout") {
      life.end(settle(0));
      return relayError(c, 503, "house_ai_unavailable", "The reserve AI can't answer now", { retryable: true });
    }
    if (!upstream?.body || unavailable(upstream.status)) {
      // Not reached, or the house key can't answer: the provider took nothing to bill.
      await upstream?.body?.cancel().catch(() => undefined);
      life.end(deps.charges.release(id));
      return relayError(c, 503, "house_ai_unavailable", "The reserve AI can't answer now", { retryable: true });
    }
    if (!upstream.ok) {
      life.end(deps.charges.release(id));
      return passOn(upstream, upstream.body);
    }
    streamed = isStream(upstream);
    return passOn(
      upstream,
      relayAnswer(
        upstream.body,
        streamed,
        (event) => {
          const e = event as {
            type?: string;
            message?: { usage?: unknown; content?: unknown };
            usage?: unknown;
            delta?: Record<string, unknown>;
            content?: unknown;
          };
          if (e.type === "message_start") read(e.message?.usage);
          else if (e.type === "content_block_delta") text += textLength(e.delta);
          else if (e.type === "message_delta") final = read(e.usage) || final;
          else if (!streamed) {
            text += contentLength(e.content);
            final = read(e.usage) || final;
          }
        },
        (bytes) => life.end(settle(bytes)),
      ),
    );
  });

  app.post("/ai/navigator/:orgId/chat/completions", async (c) => {
    const slot = deps.services?.ai;
    if (!slot?.navigatorKey && !slot?.navigatorInceptionKey)
      return relayError(c, 404, "service_off", "This relay has no navigator");
    const limits = WALLET_RELAY_AI_LIMITS.navigator;
    const refused = await refusal(c, "navigator", limits);
    if (refused) return refused;
    const body = await jsonBody(c, limits.bodyBytes);
    if (body instanceof Response) return body;
    const model = typeof body.model === "string" ? body.model : "";
    // Mercury goes to Inception on its key; every other model to OpenRouter on its own.
    const mercury = model === MERCURY;
    const providerKey = mercury ? slot.navigatorInceptionKey : slot.navigatorKey;
    if (!(slot.navigatorModels ?? []).includes(model) || !providerKey)
      return relayError(c, 400, "model", "Only the navigator's models answer here", {
        models: slot.navigatorModels ?? [],
      });
    if (!Array.isArray(body.messages)) return relayError(c, 400, "invalid_request", "messages is required");
    if (NAVIGATOR_REFUSED_FIELDS.some((f) => f in body))
      return relayError(c, 400, "invalid_request", "The navigator's calls take no routing or plugins");
    if (body.stream !== true) return streamRequired(c);
    capTokens(body, "max_tokens", limits.maxTokens);
    delete body.max_completion_tokens;
    if (mercury) {
      // Inception takes plain Chat Completions: OpenRouter's fields go, and its usage comes in the stream's last chunk.
      for (const field of OPENROUTER_ONLY_FIELDS) delete body[field];
      body.stream_options = { include_usage: true };
    } else {
      // OpenRouter says what the call cost in its usage, which the charge reads.
      body.usage = { include: true };
    }
    const wallet = c.get("wallet");
    const id = crypto.randomUUID();
    const maxOut = body.max_tokens as number;
    // A model this server knows is capped at its window; any other only by the request's own size limit.
    const promptEstimate = estimatedTokens(
      JSON.stringify(body),
      isKnownModel(model) ? contextWindowOf(model) : Number.POSITIVE_INFINITY,
    );
    // The most it can cost, at the price above every navigator model's, held while it runs (§6).
    const held = await deps.charges.hold({
      id,
      wallet,
      credits: await deps.charges.creditsFor(ceilingCost(promptEstimate, maxOut)),
      ttlMs: HOLD_MS,
    });
    if (held === "unknown")
      return relayError(c, 503, "navigator_unavailable", "The wallet didn't answer. Try again later", {
        retryable: true,
      });
    if (held === "short") return noCredit(c, deps);
    const life = lifetime();

    const base = (
      mercury ? (slot.inceptionBaseUrl ?? INCEPTION_BASE) : (slot.navigatorBaseUrl ?? OPENROUTER_API)
    ).replace(/\/+$/, "");
    let usage: Record<string, unknown> | null = null;
    let answeredBy = model;
    let generation: string | null = null;
    let text = 0;
    let streamed = true;
    const settle = async (bytes: number) => {
      // Mercury is priced by its tokens at the catalog's price (Inception reports no cost); OpenRouter by what it said.
      let cost = usage ? (mercury ? mercuryCost(usage) : navigatorCost(answeredBy, model, usage)) : null;
      if (cost === null && generation && !mercury)
        cost = await generationCost(http, base, providerKey, generation, slot.generationLookupMs);
      if (cost === null) {
        // Ended without its usage and OpenRouter didn't say: the estimate at the ceiling price, never zero.
        const crossed = streamed ? text : Math.max(text, bytes);
        cost = ceilingCost(promptEstimate, Math.min(maxOut, crossed));
      }
      if (cost > 0) await deps.charges.charge({ wallet, service: "navigator", costNanoUsd: cost, key: id });
      await deps.charges.release(id);
    };
    const upstream = await reach(
      http,
      `${base}/chat/completions`,
      {
        "content-type": "application/json",
        accept: "text/event-stream",
        authorization: `Bearer ${providerKey}`,
        ...(mercury ? {} : { "HTTP-Referer": "https://talos.app", "X-OpenRouter-Title": "TALOS" }),
      },
      body,
    );
    if (upstream === "timeout") {
      life.end(settle(0));
      return relayError(c, 503, "navigator_unavailable", "The navigator can't answer now", { retryable: true });
    }
    if (!upstream?.body || unavailable(upstream.status)) {
      await upstream?.body?.cancel().catch(() => undefined);
      life.end(deps.charges.release(id));
      return relayError(c, 503, "navigator_unavailable", "The navigator can't answer now", { retryable: true });
    }
    if (!upstream.ok) {
      life.end(deps.charges.release(id));
      return passOn(upstream, upstream.body);
    }
    streamed = isStream(upstream);
    return passOn(
      upstream,
      relayAnswer(
        upstream.body,
        streamed,
        (event) => {
          const e = event as { id?: unknown; usage?: unknown; model?: unknown; choices?: unknown };
          if (typeof e.model === "string" && e.model) answeredBy = e.model;
          if (typeof e.id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(e.id)) generation = e.id;
          if (e.usage && typeof e.usage === "object") usage = e.usage as Record<string, unknown>;
          if (Array.isArray(e.choices))
            for (const choice of e.choices as { delta?: Record<string, unknown>; message?: Record<string, unknown> }[])
              text += chatLength(choice?.delta) + chatLength(choice?.message);
        },
        (bytes) => life.end(settle(bytes)),
      ),
    );
  });

  return app;
}

/**
 * Both routes take streamed calls only (every call TALOS's own adapters send them streams): a whole answer has no
 * headers until the provider is done, and a stream's bytes are what lets the relay read the provider's answer to its
 * end on its own.
 */
const streamRequired = (c: Context<WalletRelayEnv>) =>
  relayError(c, 400, "stream_required", "Only streamed calls (stream: true) answer here");

/**
 * A call's life after its hold: tracked from the moment it holds credits until it was charged or released, so nothing
 * ends it but the provider (tests wait for it with `walletRelayAiSettled`).
 */
function lifetime() {
  let done: () => void = () => {};
  track(
    new Promise<void>((resolve) => {
      done = resolve;
    }),
  );
  return {
    end(p: Promise<unknown>) {
      track(p);
      void p.catch(() => undefined).finally(done);
    },
  };
}

/** 402 `no_credit`, with what the wallet can still spend. */
async function noCredit(c: Context<WalletRelayEnv>, deps: WalletRelayDeps) {
  const left = (await deps.charges.available(c.get("wallet"))) ?? 0;
  return relayError(c, 402, "no_credit", "The workspace's Doug Wallet has no credits for this", {
    balance: Math.max(0, Math.floor(left)),
  });
}

let housePrice: { value: { input: number; cachedInput: number; output: number }; at: number } | null = null;

/** The reserve AI's list price in credits per million tokens, from the wallet's catalog (cached ten minutes). */
async function houseAiPrice(deps: WalletRelayDeps) {
  if (housePrice && Date.now() - housePrice.at < 10 * 60_000) return housePrice.value;
  const listed = await deps.media
    .catalog()
    .then((c) => c.ai?.[HOUSE_AI_MODEL]?.creditsPerMillionTokens ?? null)
    .catch(() => null);
  if (listed) housePrice = { value: listed, at: Date.now() };
  return listed ?? housePrice?.value ?? HOUSE_AI_FALLBACK_PRICE;
}

/** A navigator call's cost at the price above every navigator model's. */
const ceilingCost = (input: number, output: number) =>
  input * UNPRICED_NAVIGATOR_NANO_PER_TOKEN.input + output * UNPRICED_NAVIGATOR_NANO_PER_TOKEN.output;

/** A text's tokens as `estimatedTokens` counts them: its UTF-8 bytes. */
const strLength = (v: unknown) => (typeof v === "string" ? estimatedTokens(v) : 0);

/** Tokens (estimated) of an Anthropic-style delta: text, thinking or a tool's input. */
const textLength = (delta: Record<string, unknown> | undefined) =>
  strLength(delta?.text) + strLength(delta?.thinking) + strLength(delta?.partial_json);

/** Tokens (estimated) of an Anthropic-style whole answer's content blocks. */
function contentLength(content: unknown) {
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const block of content as Record<string, unknown>[]) {
    n += strLength(block?.text) + strLength(block?.thinking);
    if (block?.input !== undefined) n += estimatedTokens(JSON.stringify(block.input));
  }
  return n;
}

/** Tokens (estimated) of a chat completion's delta or message: its content, reasoning and tools' arguments. */
function chatLength(part: Record<string, unknown> | undefined) {
  if (!part) return 0;
  let n = strLength(part.content) + strLength(part.reasoning) + strLength(part.reasoning_content);
  if (Array.isArray(part.tool_calls))
    for (const call of part.tool_calls as { function?: { arguments?: unknown } }[])
      n += strLength(call?.function?.arguments);
  return n;
}

/**
 * What OpenRouter says a generation cost, asked by its id after the call (`GET /generation?id=`, `total_cost` in US$):
 * the real number for an answer that ended before its usage. Null when it didn't say after every wait.
 */
async function generationCost(
  http: typeof fetch,
  base: string,
  key: string,
  id: string,
  waits: readonly number[] = DEFAULT_GENERATION_LOOKUP_MS,
): Promise<number | null> {
  for (const wait of waits) {
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    try {
      const res = await http(`${base}/generation?id=${encodeURIComponent(id)}`, {
        headers: { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        continue;
      }
      const cost = ((await res.json()) as { data?: { total_cost?: unknown } })?.data?.total_cost;
      if (typeof cost === "number" && Number.isFinite(cost) && cost > 0) return usdToNanoUsd(cost);
    } catch {
      // Asked again after the next wait.
    }
  }
  return null;
}

/** The service's own limit per installation (§5 "Limits"); null when the call may go on. */
async function refusal(
  c: Context<WalletRelayEnv>,
  service: "house" | "navigator",
  limits: { bodyBytes: number; perMinute: { limit: number; windowMs: number } },
): Promise<Response | null> {
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > limits.bodyBytes) return relayError(c, 413, "too_large", "This request is too large");
  const { rateLimiter } = c.get("deps");
  const allowed = await rateLimiter.consume(`wallet-relay:ai-${service}:${c.get("installation").id}`, limits.perMinute);
  if (allowed.allowed) return null;
  c.header("retry-after", String(Math.max(1, Math.ceil((allowed.resetAt.getTime() - Date.now()) / 1000))));
  return relayError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
}

/** The request's JSON object, read to at most `cap` bytes; else the refusal to return. */
async function jsonBody(c: Context<WalletRelayEnv>, cap: number): Promise<Record<string, unknown> | Response> {
  const bytes = await readCapped(c.req.raw.body, cap);
  if (bytes === null) return relayError(c, 413, "too_large", "This request is too large");
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Said below.
  }
  return relayError(c, 400, "invalid_request", "The body must be a JSON object");
}

async function readCapped(body: ReadableStream<Uint8Array> | null, cap: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** An output cap above the relay's is brought down to it; a missing one is set to it. */
function capTokens(body: Record<string, unknown>, field: string, cap: number) {
  const asked = body[field];
  body[field] =
    typeof asked === "number" && Number.isFinite(asked) && asked > 0 ? Math.min(Math.floor(asked), cap) : cap;
}

/**
 * The provider called with the house key, on the relay's own deadline and never on the installation's connection: an
 * installation that hangs up doesn't stop a call the provider already bills. Null when it couldn't be reached;
 * `timeout` when the relay's deadline passed before the provider's headers (it had the prompt: charged as sent).
 */
async function reach(
  http: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
): Promise<Response | "timeout" | null> {
  try {
    return await http(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PROVIDER_DEADLINE_MS),
    });
  } catch (error) {
    return error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : null;
  }
}

/**
 * The house key can't answer: the provider failed, refused the key, or is past its limit. Never the installation's
 * fault, so it reads as an outage (503) and the installation's next step decides; a request the provider found wrong
 * (another 4xx) is passed on as it said.
 */
const unavailable = (status: number) => status >= 500 || status === 401 || status === 403 || status === 429;

const isStream = (res: Response) => (res.headers.get("content-type") ?? "").includes("text/event-stream");

function passOn(upstream: Response, body: ReadableStream<Uint8Array>): Response {
  const headers = new Headers();
  const type = upstream.headers.get("content-type");
  if (type) headers.set("content-type", type);
  if (type?.includes("text/event-stream")) headers.set("cache-control", "no-cache");
  return new Response(body, { status: upstream.status, headers });
}

/** Longest line of an answer the relay reads for its usage; a longer one is passed on unread. */
const MAX_LINE = 1024 * 1024;

/**
 * The provider's answer, read by the relay to its end on its own (docs/adr/doug-0135-doug-wallet.md §8.5): each event
 * of a stream (`data:` lines) or a whole JSON body goes to `onEvent`, and `onEnd` runs once when the provider is done
 * (finished, broke off, or past the relay's deadline), with the bytes it sent, so the call is charged from the
 * provider's own count, or estimated when it ended before it. The installation gets the bytes as they come, while it
 * is there: one that hangs up, or lets more than `SLOW_READER_BYTES` wait unread, has its side closed, and the relay
 * goes on reading for the charge alone.
 */
function relayAnswer(
  body: ReadableStream<Uint8Array>,
  streamed: boolean,
  onEvent: (event: unknown) => void,
  onEnd: (bytes: number) => void,
): ReadableStream<Uint8Array> {
  let gone = false;
  let out = null as ReadableStreamDefaultController<Uint8Array> | null;
  const leave = (error?: Error) => {
    if (gone) return;
    gone = true;
    try {
      if (error) out?.error(error);
      else out?.close();
    } catch {
      // Already closed by the installation.
    }
  };
  const decoder = new TextDecoder();
  let pending = "";
  let whole = "";
  const parse = (text: string) => {
    try {
      onEvent(JSON.parse(text));
    } catch {
      // Not JSON (`[DONE]`, a comment): nothing to read.
    }
  };
  const take = (text: string) => {
    if (!streamed) {
      if (whole.length + text.length <= 4 * MAX_LINE) whole += text;
      return;
    }
    pending += text;
    let nl = pending.indexOf("\n");
    while (nl >= 0) {
      const line = pending.slice(0, nl).trim();
      pending = pending.slice(nl + 1);
      if (line.startsWith("data:")) parse(line.slice(5).trim());
      nl = pending.indexOf("\n");
    }
    if (pending.length > MAX_LINE) pending = "";
  };
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        out = controller;
      },
      cancel() {
        // The installation hung up: its side is over, the provider's answer is still read for the charge.
        gone = true;
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: SLOW_READER_BYTES }),
  );
  void (async () => {
    const reader = body.getReader();
    let bytes = 0;
    let broken: Error | undefined;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        take(decoder.decode(value, { stream: true }));
        if (gone || !out) continue;
        out.enqueue(value);
        if ((out.desiredSize ?? 0) < 0) leave(new Error("The installation read the answer too slowly"));
      }
    } catch (error) {
      broken = error instanceof Error ? error : new Error(String(error));
    }
    take(decoder.decode());
    if (streamed && pending.trim().startsWith("data:")) parse(pending.trim().slice(5).trim());
    if (!streamed) parse(whole);
    leave(broken);
    onEnd(bytes);
  })();
  return stream;
}

/** What a Mercury call cost: its tokens at the catalog's price for `mercury-3`, else the ceiling price. */
function mercuryCost(usage: Record<string, unknown>): number {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
  const prompt = num(usage.prompt_tokens);
  const cached = num((usage.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens);
  const output = num(usage.completion_tokens);
  try {
    return costNanoUsd(MERCURY, {
      inputTokens: Math.max(0, prompt - cached),
      outputTokens: output,
      cacheReadTokens: cached,
      cacheWriteTokens: 0,
    });
  } catch {
    return prompt * UNPRICED_NAVIGATOR_NANO_PER_TOKEN.input + output * UNPRICED_NAVIGATOR_NANO_PER_TOKEN.output;
  }
}

/**
 * What a navigator call cost: what OpenRouter said it charged (`usage.cost`, in US$), else the catalog's price for its
 * tokens, else a price above every navigator model's.
 */
function navigatorCost(answeredBy: string, asked: string, usage: Record<string, unknown>): number {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
  if (typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0) return usdToNanoUsd(usage.cost);
  const prompt = num(usage.prompt_tokens);
  const cached = num((usage.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens);
  const output = num(usage.completion_tokens);
  const tokens = {
    inputTokens: Math.max(0, prompt - cached),
    outputTokens: output,
    cacheReadTokens: cached,
    cacheWriteTokens: 0,
  };
  const model = isKnownModel(answeredBy) ? answeredBy : isKnownModel(asked) ? asked : null;
  if (model) {
    try {
      return costNanoUsd(model, tokens);
    } catch {
      // Priced below.
    }
  }
  return prompt * UNPRICED_NAVIGATOR_NANO_PER_TOKEN.input + output * UNPRICED_NAVIGATOR_NANO_PER_TOKEN.output;
}
