import { afterEach, expect, test } from "bun:test";
import { ZimMediaError } from "@dougbot/adapters";
import { schema, sql } from "@dougbot/db";
import { HOUSE_AI_MODEL, relayWalletKey, settleRelayHouseAiCharges, walletRelayModelAccess } from "@dougbot/engine";
import { createAnthropicProvider, PROVIDERS, type ProviderInfo } from "@dougbot/providers";
import { estimatedTokens, SLOW_READER_BYTES, walletRelayAiSettled } from "../src/routes/wallet-relay/ai";
import { createWalletRelayPair, RELAY_URL, type WalletRelayPair } from "./wallet-relay-harness";

/*
 * docs/adr/doug-0135-doug-wallet.md §8.5: the wallet relay serves the reserve AI (DeepSeek's Anthropic-style messages)
 * and the navigator (OpenRouter's chat completions) with its house keys, only in the shapes DougBot's own adapters
 * send, and charges the installation's workspace's wallet once the answer ended: the reserve AI at its list price, the
 * navigator what OpenRouter said it cost.
 */

let pair: WalletRelayPair | undefined;
afterEach(async () => {
  await walletRelayAiSettled();
  await pair?.close();
  pair = undefined;
});

const ORG = "0193eeee-0000-4000-8000-00000000a1a1";
const NAVIGATOR = "inception/mercury-2.5";

/** One provider answer, recorded. */
type Upstream = { url: string; headers: Headers; body: Record<string, unknown> };

function fakeProviders(answer: (call: Upstream) => Response) {
  const calls: Upstream[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = {
      url: String(input instanceof Request ? input.url : input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    };
    calls.push(call);
    return answer(call);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const sse = (events: Record<string, unknown>[], tail = "") =>
  new Response(
    `${events.map((e) => `event: ${String(e.type ?? "message")}\ndata: ${JSON.stringify(e)}\n\n`).join("")}${tail}`,
    { headers: { "content-type": "text/event-stream" } },
  );

/** DeepSeek's streamed answer: 1M prompt tokens (100 of them a cache write) and 1,250 out. */
const DEEPSEEK_EVENTS = [
  {
    type: "message_start",
    message: {
      id: "m1",
      type: "message",
      role: "assistant",
      model: HOUSE_AI_MODEL,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 999_900, cache_creation_input_tokens: 100, cache_read_input_tokens: 0, output_tokens: 1 },
    },
  },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Olá, " } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "tudo certo." } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1250 } },
  { type: "message_stop" },
];

async function relayPair(answer: (call: Upstream) => Response, credits = 1000, lookups: number[] = []) {
  const providers = fakeProviders(answer);
  pair = await createWalletRelayPair({
    credits,
    fetch: providers.fetch,
    served: { "house-ai": () => true, navigator: () => true },
    services: {
      ai: {
        houseKey: "ds-house-key",
        navigatorKey: "sk-or-house",
        navigatorModels: [NAVIGATOR],
        generationLookupMs: lookups,
      },
    },
  });
  const access = walletRelayModelAccess(pair.installation.client);
  const key = await access.key();
  const wallet = relayWalletKey(key.split(".")[0] as string, ORG);
  return { pair, providers, key, wallet, access };
}

const house = (p: WalletRelayPair, key: string, body: unknown, path = `/ai/house/${ORG}/v1/messages?beta=true`) =>
  p.relay.app.request(path, {
    method: "POST",
    headers: { "x-api-key": key, "content-type": "application/json", "anthropic-version": "2023-06-01" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const navigator = (p: WalletRelayPair, key: string, body: unknown) =>
  p.relay.app.request(`/ai/navigator/${ORG}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const ask = { model: HOUSE_AI_MODEL, max_tokens: 500, stream: true, messages: [{ role: "user", content: "oi" }] };

test("the reserve AI: only its model, its path and its sizes, else nothing is called", async () => {
  const { pair: p, providers, key } = await relayPair(() => sse(DEEPSEEK_EVENTS));
  expect((await house(p, key, { ...ask, model: "deepseek-v4-pro" })).status).toBe(400);
  expect((await house(p, key, ask, `/ai/house/${ORG}/v1/complete`)).status).toBe(404);
  expect((await house(p, key, ask, "/ai/house/not-a-workspace/v1/messages")).status).toBe(400);
  const big = JSON.stringify({ ...ask, messages: [{ role: "user", content: "x".repeat(5 * 1024 * 1024) }] });
  expect((await house(p, key, big)).status).toBe(413);
  expect((await house(p, key, "not json")).status).toBe(400);
  // Another installation's credentials, or none.
  expect((await house(p, "0193eeee-0000-4000-8000-000000000000.nope", ask)).status).toBe(401);
  expect(providers.calls).toHaveLength(0);

  // Asked for more output than the relay allows: brought down to it.
  await (await house(p, key, { ...ask, max_tokens: 1_000_000 })).text();
  expect(providers.calls[0]?.body.max_tokens).toBe(64_000);
});

test("a streamed answer is passed on intact, and its tokens charged once to the installation's wallet", async () => {
  const { pair: p, providers, key, wallet } = await relayPair(() => sse(DEEPSEEK_EVENTS));
  const res = await house(p, key, ask);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  expect(await res.text()).toBe(await sse(DEEPSEEK_EVENTS).text());
  await walletRelayAiSettled();

  const [call] = providers.calls;
  expect(call?.url).toBe(`${(PROVIDERS as Record<string, ProviderInfo>).deepseek?.baseURL}/v1/messages?beta=true`);
  expect(call?.headers.get("x-api-key")).toBe("ds-house-key");
  expect(call?.body.model).toBe(HOUSE_AI_MODEL);
  // 1M prompt tokens at 400 a million plus 1,250 out at 800: 401 credits, from this wallet alone.
  const [row] = await p.relay.db.select().from(schema.walletRelayAiCharges);
  expect(row).toMatchObject({ wallet, inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 1250, credits: 401 });
  expect(row?.chargedAt).not.toBeNull();
  expect(p.relay.media.balanceOf(wallet)).toBe(599);
  expect(p.relay.media.ledgerOf(wallet).filter((l) => l.kind === "ai")).toHaveLength(1);
  // Never sent again.
  expect(await settleRelayHouseAiCharges(p.relay.db, p.relay.media, new Date(Date.now() + 3600_000))).toBe(0);
});

test("an answer that broke off is charged at least what crossed before it", async () => {
  const head = DEEPSEEK_EVENTS.slice(0, 3);
  const { pair: p, wallet } = await relayPair(() => {
    const encoder = new TextEncoder();
    let sent = false;
    const text = head.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
    return new Response(
      new ReadableStream({
        // The head first, then the connection breaks (an error drops what is still queued).
        pull(controller) {
          if (sent) return controller.error(new Error("connection reset"));
          sent = true;
          controller.enqueue(encoder.encode(text));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const key = await walletRelayModelAccess(p.installation.client).key();
  const res = await house(p, key, ask);
  await res.text().catch(() => "");
  await walletRelayAiSettled();
  const [row] = await p.relay.db.select().from(schema.walletRelayAiCharges);
  // What `message_start` said: 1M prompt tokens. The output used to be the one token reported so far, which let an
  // answer cut off before `message_delta` go unpaid; now it is the larger of that and what crossed, counted a token per
  // UTF-8 byte since no tokenizer makes more ("Olá, ": 6 bytes; it was 2, a third of its characters).
  expect(row).toMatchObject({ wallet, inputTokens: 1_000_000, outputTokens: 6 });
});

test("an empty wallet is 402 and an outage 503, and neither is charged", async () => {
  const empty = await relayPair(() => sse(DEEPSEEK_EVENTS), 0);
  const broke = await house(empty.pair, empty.key, ask);
  expect(broke.status).toBe(402);
  expect(((await broke.json()) as { error: { code: string } }).error.code).toBe("no_credit");
  expect(empty.providers.calls).toHaveLength(0);
  await empty.pair.close();

  const down = await relayPair(() => new Response("upstream down", { status: 502 }));
  const res = await house(down.pair, down.key, ask);
  expect(res.status).toBe(503);
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe("house_ai_unavailable");
  await walletRelayAiSettled();
  expect(down.providers.calls).toHaveLength(1);
  expect(await down.pair.relay.db.select().from(schema.walletRelayAiCharges)).toHaveLength(0);
  expect(down.pair.relay.media.ledgerOf(down.wallet).filter((l) => l.kind === "ai")).toHaveLength(0);
  expect(down.pair.relay.media.balanceOf(down.wallet)).toBe(1000);
});

test("a charge the wallet service didn't take is sent again later with the same key", async () => {
  const { pair: p, key, wallet } = await relayPair(() => sse(DEEPSEEK_EVENTS));
  // The wallet service is down when the answer ends.
  const chargeAi = p.relay.media.chargeAi;
  p.relay.media.chargeAi = async () => {
    throw new ZimMediaError("down", 503);
  };
  await (await house(p, key, ask)).text();
  await walletRelayAiSettled();
  p.relay.media.chargeAi = chargeAi;
  const [owed] = await p.relay.db.select().from(schema.walletRelayAiCharges);
  expect(owed?.chargedAt).toBeNull();
  expect(p.relay.media.balanceOf(wallet)).toBe(1000);

  // Not before its own wait, then once.
  expect(await settleRelayHouseAiCharges(p.relay.db, p.relay.media)).toBe(0);
  const later = new Date(Date.now() + 10 * 60_000);
  expect(await settleRelayHouseAiCharges(p.relay.db, p.relay.media, later)).toBe(1);
  expect(await settleRelayHouseAiCharges(p.relay.db, p.relay.media, later)).toBe(0);
  expect(p.relay.media.balanceOf(wallet)).toBe(599);
  const [paid] = await p.relay.db.select().from(schema.walletRelayAiCharges);
  expect(paid).toMatchObject({ id: owed?.id, credits: 401 });
});

test("the navigator: only the relay's models, charged what OpenRouter said it cost", async () => {
  const chunks: Record<string, unknown>[] = [
    { id: "c1", model: NAVIGATOR, choices: [{ index: 0, delta: { content: '{"done":' } }] },
    { id: "c1", model: NAVIGATOR, choices: [{ index: 0, delta: { content: '"ok"}' }, finish_reason: "stop" }] },
    { id: "c1", model: NAVIGATOR, choices: [], usage: { prompt_tokens: 900, completion_tokens: 40, cost: 0.00042 } },
  ];
  const stream = () =>
    new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  const { pair: p, providers, key, wallet } = await relayPair(stream);
  const body = { model: NAVIGATOR, max_tokens: 2000, stream: true, messages: [{ role: "user", content: "page" }] };
  expect((await navigator(p, key, { ...body, model: "anthropic/claude-opus-5.5" })).status).toBe(400);
  expect((await navigator(p, key, { ...body, plugins: [{ id: "web" }] })).status).toBe(400);
  expect(providers.calls).toHaveLength(0);

  const res = await navigator(p, key, body);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(await stream().text());
  await walletRelayAiSettled();
  const [call] = providers.calls;
  expect(call?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
  expect(call?.headers.get("authorization")).toBe("Bearer sk-or-house");
  expect(call?.body.usage).toEqual({ include: true });
  const rows = await p.relay.db.select().from(schema.walletCharges);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ wallet, service: "navigator", costNanoUsd: 420_000 });

  // A cost OpenRouter didn't report: priced by the tokens (a model this server can't price, at the relay's ceiling).
  chunks[2] = { id: "c2", model: NAVIGATOR, choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100 } };
  await (await navigator(p, key, body)).text();
  await walletRelayAiSettled();
  const costs = (await p.relay.db.select().from(schema.walletCharges)).map((r) => r.costNanoUsd).sort((a, b) => a - b);
  expect(costs).toEqual([420_000, 2_800_000]);
});

test("end to end: an installation's reserve AI call reaches DeepSeek through the relay, paid by its wallet", async () => {
  const { pair: p, providers, wallet, access } = await relayPair(() => sse(DEEPSEEK_EVENTS));
  const base = new URL(RELAY_URL).pathname;
  const toRelay = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return p.relay.app.request(`${url.pathname.slice(base.length)}${url.search}`, init);
  }) as typeof fetch;
  const deepseek = (PROVIDERS as Record<string, ProviderInfo>).deepseek;
  const adapter = createAnthropicProvider({
    id: "deepseek",
    baseURL: deepseek?.baseURL,
    compat: deepseek?.compat,
    fetch: toRelay,
    maxRetries: 0,
  });
  let said = "";
  const result = await adapter.stream(
    { model: HOUSE_AI_MODEL, system: "s", messages: [{ role: "user", content: "oi" }], maxTokens: 300 },
    {
      apiKey: await access.key(),
      endpoint: { style: "anthropic", baseURL: access.baseURL("house", ORG) },
      onDelta: (text) => {
        said += text;
      },
    },
  );
  await walletRelayAiSettled();
  expect(said).toBe("Olá, tudo certo.");
  expect(result.usage).toMatchObject({ outputTokens: 1250 });
  expect(providers.calls).toHaveLength(1);
  expect(providers.calls[0]?.headers.get("x-api-key")).toBe("ds-house-key");
  expect(p.relay.media.balanceOf(wallet)).toBe(599);
  // Workspaces are kept apart: another of this installation's workspaces paid nothing.
  expect(
    p.relay.media.balanceOf(relayWalletKey((await access.key()).split(".")[0] as string, crypto.randomUUID())),
  ).toBe(1000);
});

// ─── An answer cut off before its usage, many calls at once, a wallet that doesn't answer (§6, §8.5) ─────────────

const encoder = new TextEncoder();

/** A provider that streams `first`, then (a moment later, as a separate network chunk) `rest`. */
function twoChunks(first: string, rest: string) {
  let step = 0;
  return new Response(
    new ReadableStream({
      async pull(controller) {
        if (step === 0) controller.enqueue(encoder.encode(first));
        else if (step === 1) {
          await new Promise((done) => setTimeout(done, 50));
          controller.enqueue(encoder.encode(rest));
        } else controller.close();
        step++;
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** Reads the first chunk of the answer (the whole content) and hangs up, as a modified installation would. */
async function readFirstChunkAndLeave(res: Response) {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const first = await reader.read();
  await reader.cancel();
  return new TextDecoder().decode(first.value);
}

const data = (o: object) => `data: ${JSON.stringify(o)}\n\n`;
const NAVIGATOR_CONTENT = [
  data({ id: "gen-1", model: NAVIGATOR, choices: [{ index: 0, delta: { content: "x".repeat(20_000) } }] }),
  data({ id: "gen-1", model: NAVIGATOR, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
].join("");
const NAVIGATOR_USAGE = `${data({ id: "gen-1", model: NAVIGATOR, choices: [], usage: { prompt_tokens: 200_000, completion_tokens: 8000, cost: 0.5 } })}data: [DONE]\n\n`;
const navigate = { model: NAVIGATOR, stream: true, messages: [{ role: "user", content: "hi" }] };

/** A provider that streams `first`, then breaks off (the connection resets before its usage). */
function breaksOff(first: string) {
  let sent = false;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (sent) return controller.error(new Error("connection reset"));
        sent = true;
        controller.enqueue(encoder.encode(first));
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

test("navigator: content read, then the installation leaves: charged OpenRouter's own count, read to its end", async () => {
  // Was: the relay stopped reading when the installation left and asked OpenRouter afterwards. Now it reads the
  // provider's answer to its end on its own, so the usage in the stream is the charge and nothing is asked after.
  const { pair: p, providers, key, wallet } = await relayPair(() => twoChunks(NAVIGATOR_CONTENT, NAVIGATOR_USAGE));
  const res = await navigator(p, key, navigate);
  expect(await readFirstChunkAndLeave(res)).toContain('"finish_reason":"stop"');
  await walletRelayAiSettled();
  expect(providers.calls).toHaveLength(1);
  const rows = await p.relay.db.select().from(schema.walletCharges);
  expect(rows).toEqual([expect.objectContaining({ wallet, service: "navigator", costNanoUsd: 500_000_000 })]);
  // The call's hold ended with its charge.
  expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
});

test("navigator: OpenRouter broke off before its usage: charged what it recorded for the generation", async () => {
  const {
    pair: p,
    providers,
    key,
    wallet,
  } = await relayPair(
    (call) =>
      call.url.includes("/generation?id=gen-1")
        ? Response.json({ data: { id: "gen-1", total_cost: 0.5 } })
        : breaksOff(NAVIGATOR_CONTENT),
    1000,
    [0],
  );
  await (await navigator(p, key, navigate)).text().catch(() => "");
  await walletRelayAiSettled();
  expect(providers.calls.at(-1)?.headers.get("authorization")).toBe("Bearer sk-or-house");
  const rows = await p.relay.db.select().from(schema.walletCharges);
  expect(rows).toEqual([expect.objectContaining({ wallet, service: "navigator", costNanoUsd: 500_000_000 })]);
  expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
});

test("navigator: broke off and OpenRouter can't say: the estimate at the ceiling price, never zero", async () => {
  const { pair: p, key } = await relayPair(() => breaksOff(NAVIGATOR_CONTENT), 1000, []);
  await (await navigator(p, key, navigate)).text().catch(() => "");
  await walletRelayAiSettled();
  const [row] = await p.relay.db.select().from(schema.walletCharges);
  // 20,000 bytes crossed, a token each: past the 8,000 the call allowed, so all of them at US$ 8 a million (a third of
  // the characters, as before, came to 6,667), plus the prompt.
  expect(row?.costNanoUsd).toBeGreaterThan(8000 * 8000);
});

test("reserve AI: content read, gone before message_delta: charged DeepSeek's own count", async () => {
  // Was (the review's proof): one output token charged for an answer DeepSeek billed 64,000. The relay now reads the
  // answer to its end whatever the installation does, so it is DeepSeek's `message_delta` that is charged.
  const ev = (o: { type: string } & Record<string, unknown>) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
  const content = [
    ev({
      type: "message_start",
      message: {
        id: "m1",
        type: "message",
        role: "assistant",
        model: HOUSE_AI_MODEL,
        content: [],
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    }),
    ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "y".repeat(200_000) } }),
    ev({ type: "content_block_stop", index: 0 }),
  ].join("");
  const tail = `${ev({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 64_000 } })}${ev({ type: "message_stop" })}`;
  const { pair: p, key } = await relayPair(() => twoChunks(content, tail));
  const res = await house(p, key, { ...ask, max_tokens: 64_000 });
  expect(await readFirstChunkAndLeave(res)).toContain("content_block_stop");
  await new Promise((done) => setTimeout(done, 200));
  await walletRelayAiSettled();
  const [row] = await p.relay.db.select().from(schema.walletRelayAiCharges);
  expect(row?.outputTokens).toBe(64_000);
  expect(row?.inputTokens).toBe(10);
  expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
});

test("a burst of calls on a small wallet is refused once their holds reach the balance", async () => {
  // Each call holds its most (64,000 output tokens at 800 a million: 52 credits) while it runs.
  let release: () => void = () => {};
  const gate = new Promise<void>((done) => {
    release = done;
  });
  const {
    pair: p,
    providers,
    key,
    wallet,
  } = await relayPair(() => {
    // The answers stay open until the burst was decided.
    let sent = false;
    return new Response(
      new ReadableStream({
        async pull(controller) {
          if (sent) return controller.close();
          await gate;
          sent = true;
          controller.enqueue(
            encoder.encode(DEEPSEEK_EVENTS.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("")),
          );
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  }, 200);
  const answers = await Promise.all(Array.from({ length: 8 }, () => house(p, key, { ...ask, max_tokens: 64_000 })));
  const statuses = answers.map((a) => a.status);
  expect(statuses.filter((s) => s === 200)).toHaveLength(3);
  expect(statuses.filter((s) => s === 402)).toHaveLength(5);
  expect(providers.calls).toHaveLength(3);
  expect(await p.relay.charges.available(wallet)).toBeLessThan(52);
  release();
  await Promise.all(answers.map((a) => a.text()));
  await walletRelayAiSettled();
  expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
});

test("a relay whose wallet service is down serves nothing to a wallet it never read", async () => {
  const { pair: p, providers, key } = await relayPair(() => sse(DEEPSEEK_EVENTS));
  p.relay.media.balance = async () => {
    throw new ZimMediaError("down", 503);
  };
  const res = await house(p, key, ask);
  expect(res.status).toBe(503);
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe("house_ai_unavailable");
  const nav = await navigator(p, key, navigate);
  expect(nav.status).toBe(503);
  expect(((await nav.json()) as { error: { code: string } }).error.code).toBe("navigator_unavailable");
  expect(providers.calls).toHaveLength(0);
});

// ─── The second review: whatever the installation sends and whenever it hangs up (§6, §8.5) ───────────────────────────

test("both routes take streamed calls only: a non-streamed one is refused before anything is held or called", async () => {
  const { pair: p, providers, key } = await relayPair(() => sse(DEEPSEEK_EVENTS));
  for (const res of [
    await house(p, key, { ...ask, stream: false }),
    await house(p, key, { model: HOUSE_AI_MODEL, max_tokens: 10, messages: [{ role: "user", content: "x" }] }),
    await navigator(p, key, { ...navigate, stream: false }),
  ]) {
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("stream_required");
  }
  expect(providers.calls).toHaveLength(0);
  expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
});

test("an installation that hangs up before the provider's headers pays for the answer the provider gave", async () => {
  // Was (the second review's proof): the relay's call to the provider was tied to the installation's connection, so
  // hanging up before the headers aborted it, released the hold and charged nothing for a prompt the provider billed.
  let aborted = null as boolean | null;
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    await new Promise((done) => setTimeout(done, 300));
    aborted = init?.signal?.aborted ?? false;
    return sse(DEEPSEEK_EVENTS);
  }) as typeof globalThis.fetch;
  pair = await createWalletRelayPair({
    credits: 1000,
    fetch,
    served: { "house-ai": () => true },
    services: { ai: { houseKey: "ds" } },
  });
  const p = pair;
  const key = await walletRelayModelAccess(p.installation.client).key();
  const wallet = relayWalletKey(key.split(".")[0] as string, ORG);
  const gone = new AbortController();
  const asked = Promise.resolve(
    p.relay.app.request(`/ai/house/${ORG}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": key, "content-type": "application/json" },
      body: JSON.stringify(ask),
      signal: gone.signal,
    }),
  ).catch(() => null);
  await new Promise((done) => setTimeout(done, 100));
  gone.abort();
  await asked;
  await walletRelayAiSettled();
  // The provider's call was never aborted, and DeepSeek's count was charged: 401 credits.
  expect(aborted).toBe(false);
  const [row] = await p.relay.db.select().from(schema.walletRelayAiCharges);
  expect(row).toMatchObject({ wallet, outputTokens: 1250, credits: 401 });
  expect(p.relay.media.balanceOf(wallet)).toBe(599);
  expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
});

test("a reader that stalls is cut off past what the relay keeps for it, and the call is charged the provider's count", async () => {
  // A 2 MiB answer the installation never reads: the relay keeps at most SLOW_READER_BYTES for it, then reads on alone.
  const chunk = "z".repeat(64 * 1024);
  const events = [
    DEEPSEEK_EVENTS[0] as Record<string, unknown>,
    ...Array.from({ length: 32 }, () => ({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: chunk },
    })),
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3000 } },
    { type: "message_stop" },
  ];
  const { pair: p, wallet } = await relayPair(() => {
    let i = 0;
    return new Response(
      new ReadableStream({
        pull(controller) {
          const e = events[i++];
          if (!e) return controller.close();
          controller.enqueue(encoder.encode(`event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const key = await walletRelayModelAccess(p.installation.client).key();
  const res = await house(p, key, { ...ask, max_tokens: 64_000 });
  // Nobody reads the answer: the relay still reaches DeepSeek's final count and charges it.
  await walletRelayAiSettled();
  const [row] = await p.relay.db.select().from(schema.walletRelayAiCharges);
  expect(row).toMatchObject({ wallet, outputTokens: 3000, credits: 402 });
  expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  // What it kept for the installation is bounded: reading now ends in an error, short of the whole answer.
  const read = await res.text().then(
    (text) => text.length,
    () => -1,
  );
  expect(read).toBeLessThan(2 * SLOW_READER_BYTES);
});

test("estimates never come under a tokenizer's count: one token per UTF-8 byte, the prompt capped at the window", () => {
  // Chinese runs about one token per character on DeepSeek's and OpenAI's tokenizers (a rare character up to its three
  // bytes); the estimate is three per character. The old one, a third of the characters, came short by 3 to 9 times.
  const chinese = "我们今天在会议上讨论了新的项目计划和预算安排".repeat(100);
  expect(estimatedTokens(chinese)).toBe(chinese.length * 3);
  expect(estimatedTokens(chinese)).toBeGreaterThanOrEqual(chinese.length);
  // Dense text (random symbols, base64) runs up to one token per character, each a byte: never under that.
  const dense = "q#8@Z!k$2^P&x*9(L)w_m+3=V{r}5[c]7|j;";
  const base64 = Buffer.from(crypto.getRandomValues(new Uint8Array(3000))).toString("base64");
  expect(estimatedTokens(dense)).toBe(dense.length);
  expect(estimatedTokens(base64)).toBe(base64.length);
  // A prompt past the model's window is refused by the provider: its part of a hold stops there.
  expect(estimatedTokens("x".repeat(2_000_000), 1_000_000)).toBe(1_000_000);
});

test("an answer in Chinese the provider broke off is charged at least a token per character", async () => {
  const text = "这是一个很长的回答，模型在这里停了下来。".repeat(500);
  const head = [
    DEEPSEEK_EVENTS[0] as Record<string, unknown>,
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
  ]
    .map((e) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`)
    .join("");
  const { pair: p } = await relayPair(() => breaksOff(head));
  const key = await walletRelayModelAccess(p.installation.client).key();
  await (await house(p, key, { ...ask, max_tokens: 64_000 })).text().catch(() => "");
  await walletRelayAiSettled();
  const [row] = await p.relay.db.select().from(schema.walletRelayAiCharges);
  expect(row?.outputTokens).toBe(Buffer.byteLength(text));
  expect(row?.outputTokens).toBeGreaterThanOrEqual(text.length);
});

test("a reserve AI charge the wallet service refuses for good is parked and leaves no hold", async () => {
  // Was (the second review's proof): parked, but its hold of 401 credits stayed for 30 days.
  const { pair: p, key, wallet } = await relayPair(() => sse(DEEPSEEK_EVENTS));
  const chargeAi = p.relay.media.chargeAi;
  p.relay.media.chargeAi = async () => {
    throw new ZimMediaError("refused", 400, "invalid_request");
  };
  await (await house(p, key, ask)).text();
  await walletRelayAiSettled();
  // Not taken now: held at what it cost while it may still be taken.
  const [owing] = await p.relay.db.select().from(schema.walletRelayHolds);
  expect(owing?.credits).toBe(401);
  await settleRelayHouseAiCharges(p.relay.db, p.relay.media, new Date(Date.now() + 10 * 60_000));
  p.relay.media.chargeAi = chargeAi;
  const [row] = await p.relay.db.select().from(schema.walletRelayAiCharges);
  expect(row?.failedAt).not.toBeNull();
  expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  expect(await p.relay.charges.available(wallet)).toBe(1000);
});

test("a reserve AI charge whose row can't be written leaves no hold behind it", async () => {
  // Was: a 30-day hold was set for a row that didn't exist, which nothing would ever settle.
  const { pair: p, key, wallet } = await relayPair(() => sse(DEEPSEEK_EVENTS));
  // Every new row refused (the rows there stay readable): the call's charge can't be written.
  await p.relay.db.execute(
    sql`create trigger refuse_all before insert on wallet_relay_ai_charges begin select raise(abort, 'refused'); end`,
  );
  const res = await house(p, key, ask);
  expect(res.status).toBe(200);
  await res.text();
  await walletRelayAiSettled();
  expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  expect(p.relay.media.balanceOf(wallet)).toBe(1000);
});

test("a generation through the passthrough never spends what a running call holds", async () => {
  // Was (the second review's proof): the wallet service, which knows nothing of the relay's holds, took the whole
  // balance for a video while a navigator call held 74 credits of it; the call then ended unpaid.
  let answer: (r: Response) => void = () => {};
  const {
    pair: p,
    key,
    wallet,
  } = await relayPair(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            answer = (r) => {
              void r.arrayBuffer().then((bytes) => {
                controller.enqueue(new Uint8Array(bytes));
                controller.close();
              });
            };
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    100,
  );
  const call = navigator(p, key, navigate);
  await new Promise((done) => setTimeout(done, 200));
  const [hold] = await p.relay.db.select().from(schema.walletRelayHolds);
  expect(hold?.credits).toBe(74);
  const video = { model: "fake-video", prompt: "a cat", seconds: 5 };
  const refused = (await p.installation.media
    .generate(ORG, { idempotencyKey: "v1", actor: { type: "user", id: "u1" }, request: video })
    .catch((e: unknown) => e)) as ZimMediaError;
  // 100 credits of video against the 26 the wallet can still spend: refused by the relay, the wallet untouched.
  expect([refused.status, refused.code, refused.needed, refused.balance]).toEqual([402, "no_credit", 100, 26]);
  expect(p.relay.media.balanceOf(wallet)).toBe(100);

  // A picture that fits is made, and its price taken off what the relay believes at once.
  const made = await p.installation.media.generate(ORG, {
    idempotencyKey: "i1",
    actor: { type: "user", id: "u1" },
    request: { model: "fake-image", prompt: "a cat" },
  });
  expect(made.balance).toBe(90);
  expect(await p.relay.charges.available(wallet)).toBe(16);

  // The call ends and is paid in full: 0.06 US$ is 69 credits, none of them unpaid.
  answer(
    new Response(
      `${data({ id: "g1", model: NAVIGATOR, choices: [{ index: 0, delta: { content: "ok" } }] })}${data({ id: "g1", model: NAVIGATOR, choices: [], usage: { prompt_tokens: 100, completion_tokens: 8000, cost: 0.06 } })}data: [DONE]\n\n`,
    ),
  );
  await (await call).text();
  await walletRelayAiSettled();
  await p.relay.charges.settle();
  const [charge] = await p.relay.db.select().from(schema.walletCharges);
  expect(charge?.credits).toBe(69);
  expect(p.relay.media.balanceOf(wallet)).toBe(21);
});
