import { createServer, type Server, type Socket } from "node:net";
import type { EgressUpstream } from "./machine-protocol";
import {
  type MediaActor,
  type MediaCharge,
  type MediaGeneration,
  type MediaLedgerRow,
  type MediaModel,
  type MediaPack,
  type MediaProxy,
  type MediaRequest,
  type MediaTopup,
  type ZimMedia,
  ZimMediaError,
  type ZimMediaProxy,
  type ZimMediaTransport,
} from "./zim-media";

/**
 * The Zim Mídia service's fixed IP in memory, for tests (docs/adr/doug-0075-ip-fixo.md): each workspace's wallet has
 * `credits` (default 1000), the first month costs `monthlyCredits`, and `addresses` are the proxies it hands out in
 * turn (none left: 409 `none_available`).
 */
export function createFakeZimMediaProxy(
  options: {
    credits?: number;
    monthlyCredits?: number;
    addresses?: { protocol: "http" | "socks5"; host: string; port: number; username: string; password: string }[];
  } = {},
): ZimMediaProxy & {
  /** Every call, in order (`op orgId`). */
  calls: string[];
  credits: Map<string, number>;
  /** The service's next answer fails with this status, once. */
  failNext(status: number, code?: string): void;
} {
  const monthlyCredits = options.monthlyCredits ?? 500;
  const addresses = [
    ...(options.addresses ?? [
      { protocol: "http" as const, host: "br1.proxy.test", port: 8000, username: "zim-1", password: "secret-1" },
      { protocol: "socks5" as const, host: "br2.proxy.test", port: 1080, username: "zim-2", password: "secret-2" },
    ]),
  ];
  const state = new Map<string, { address: number; renewsAt: string }>();
  const credits = new Map<string, number>();
  const calls: string[] = [];
  let failure: { status: number; code?: string } | null = null;
  const used = () => new Set([...state.values()].map((s) => s.address));
  const free = () => addresses.findIndex((_, i) => !used().has(i));
  const view = (orgId: string, status?: MediaProxy["status"]): MediaProxy => {
    const s = state.get(orgId);
    const a = s ? addresses[s.address] : undefined;
    if (!s || !a) return { status: status ?? "off", monthlyCredits };
    return { status: "on", proxy: { ...a, country: "BR" }, monthlyCredits, renewsAt: s.renewsAt };
  };
  const step = (op: string, orgId: string) => {
    calls.push(`${op} ${orgId}`);
    const f = failure;
    failure = null;
    if (f) throw new ZimMediaError("fake failure", f.status, f.code);
  };
  return {
    calls,
    credits,
    failNext(status, code) {
      failure = { status, ...(code ? { code } : {}) };
    },
    async get(orgId) {
      step("get", orgId);
      return view(orgId);
    },
    async on(orgId) {
      step("on", orgId);
      if (state.has(orgId)) return view(orgId);
      const balance = credits.get(orgId) ?? options.credits ?? 1000;
      if (balance < monthlyCredits) throw new ZimMediaError("Sem créditos", 402, "no_credit", monthlyCredits, balance);
      const address = free();
      if (address < 0) throw new ZimMediaError("Sem IPs disponíveis", 409, "none_available");
      credits.set(orgId, balance - monthlyCredits);
      state.set(orgId, { address, renewsAt: new Date(Date.now() + 30 * 24 * 3600_000).toISOString() });
      return view(orgId);
    },
    async off(orgId) {
      step("off", orgId);
      state.delete(orgId);
      return view(orgId);
    },
    async replace(orgId, reason) {
      step(`replace${reason ? `:${reason}` : ""}`, orgId);
      const s = state.get(orgId);
      if (!s) return view(orgId);
      const address = free();
      if (address < 0) throw new ZimMediaError("Sem IPs disponíveis", 409, "none_available");
      state.set(orgId, { ...s, address });
      return view(orgId);
    },
  };
}

/** A residential proxy for tests: HTTP CONNECT or SOCKS5 with a password, tunnels to an echo that names the target. */
export function createFakeUpstreamProxy(protocol: "http" | "socks5", creds = { username: "zim", password: "s3cret" }) {
  const seen: { host: string; port: number }[] = [];
  let refuse = false;
  const clients = new Set<Socket>();
  const server: Server = createServer((client: Socket) => {
    clients.add(client);
    client.on("close", () => clients.delete(client));
    let buf = Buffer.alloc(0);
    let stage = 0;
    const tunnel = (host: string, port: number, reply: Buffer, rest: Buffer) => {
      seen.push({ host, port });
      client.write(reply);
      client.removeAllListeners("data");
      // The "site": answers what it was asked, so the test reads its bytes back.
      client.on("data", (d: Buffer) => client.write(`${host}:${port} got ${d.toString()}`));
      if (rest.length) client.write(`${host}:${port} got ${rest.toString()}`);
    };
    client.on("error", () => undefined);
    client.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (refuse) return client.destroy();
      if (protocol === "http") {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const head = buf.toString("latin1", 0, end);
        const m = /^CONNECT ([^\s:]+):(\d+) HTTP\/1\.1/.exec(head);
        const auth = /proxy-authorization: basic (\S+)/i.exec(head)?.[1];
        const ok = auth && Buffer.from(auth, "base64").toString() === `${creds.username}:${creds.password}`;
        if (!m || !ok) return void client.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
        return tunnel(m[1] as string, Number(m[2]), Buffer.from("HTTP/1.1 200 OK\r\n\r\n"), buf.subarray(end + 4));
      }
      if (stage === 0 && buf.length >= 3) {
        if (!buf.subarray(2, 2 + (buf[1] as number)).includes(2)) return void client.end(Buffer.from([5, 0xff]));
        buf = buf.subarray(2 + (buf[1] as number));
        stage = 1;
        client.write(Buffer.from([5, 2]));
      }
      if (stage === 1 && buf.length >= 2) {
        const ul = buf[1] as number;
        if (buf.length < 3 + ul) return;
        const pl = buf[2 + ul] as number;
        if (buf.length < 3 + ul + pl) return;
        const user = buf.subarray(2, 2 + ul).toString();
        const pass = buf.subarray(3 + ul, 3 + ul + pl).toString();
        buf = buf.subarray(3 + ul + pl);
        if (user !== creds.username || pass !== creds.password) return void client.end(Buffer.from([1, 1]));
        client.write(Buffer.from([1, 0]));
        stage = 2;
      }
      if (stage === 2 && buf.length >= 5) {
        const n = buf[4] as number;
        if (buf.length < 7 + n) return;
        const host = buf.subarray(5, 5 + n).toString();
        const port = buf.readUInt16BE(5 + n);
        stage = 3;
        tunnel(host, port, Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]), buf.subarray(7 + n));
      }
    });
  });
  const ready = new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)),
  );
  return {
    seen,
    ready,
    refuse(on = true) {
      refuse = on;
    },
    async upstream(): Promise<EgressUpstream> {
      return { protocol, host: "127.0.0.1", port: await ready, ...creds };
    },
    close: () =>
      new Promise<void>((done) => {
        for (const c of clients) c.destroy();
        server.close(() => done());
      }),
  };
}

/** The fake service's models: one image at 10 credits, one video at 20 a second. */
export const FAKE_MEDIA_MODELS: MediaModel[] = [
  {
    id: "fake-image",
    kind: "image",
    label: "Fake image",
    description: "An image for tests",
    qualities: ["1K"],
    defaultQuality: "1K",
    aspects: ["1:1"],
    maxRefs: 2,
    prices: { "1K": 10 },
  },
  {
    id: "fake-video",
    kind: "video",
    label: "Fake video",
    description: "A video for tests",
    qualities: ["720p"],
    defaultQuality: "720p",
    aspects: ["16:9"],
    durations: { min: 1, max: 10, default: 5 },
    audio: "none",
    prices: { "720p": { perSecond: true, credits: 20, silentCredits: 20 } },
  },
];

export const FAKE_MEDIA_PACKS: MediaPack[] = [
  { id: "pack_10", brl: 10, credits: 1000 },
  { id: "pack_50", brl: 50, credits: 5500, highlight: true },
];

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]);
/** One credit in the meter's units: nano-USD × credits per USD × (10,000 + margin in basis points). */
const UNITS_PER_CREDIT = 1_000_000_000n * 10_000n;

/** A whole wallet service in memory (docs/adr/doug-0135-doug-wallet.md), with the handles a test needs. */
export interface FakeZimMedia extends ZimMedia {
  proxy: ReturnType<typeof createFakeZimMediaProxy>;
  /** What was asked, in order: `op orgId` (`balance org-1`, `usage org-1 jev`…). */
  calls: string[];
  /** The meter's settings, as the service's catalog says them. */
  pricing: { creditsPerUsd: number; marginBps: number };
  /** Adds credits to a wallet (a negative number takes them), as an `adjust` row. */
  credit(orgId: string, credits: number): void;
  balanceOf(orgId: string): number;
  /** The ledger, newest first. */
  ledgerOf(orgId: string): MediaLedgerRow[];
  /** The service's next answer fails with this status, once. */
  failNext(status: number, code?: string): void;
  /** A service without the meter of §4: `POST …/usage` and `GET …/usage` answer 404, the catalog has no `usage`. */
  without(endpoint: "usage"): FakeZimMedia;
  /** Mercado Pago says yes to a top-up: its credits enter the wallet. */
  approveTopup(orgId: string, id: string): void;
  /** Ends a running generation. */
  finish(orgId: string, id: string, status?: "succeeded" | "failed"): void;
  /** The service's own routes over HTTP, for a client that signs or relays its calls (`createZimMediaOver`). */
  transport(): ZimMediaTransport;
}

/**
 * The Zim Mídia service in memory, for every package's tests: catalog, wallets and their ledger, top-ups, references,
 * generations (an image finishes at once, a video when the test says), the house voices' and the house AI's charges,
 * the generic meter with its margin and carried fraction (docs/adr/doug-0135-doug-wallet.md §3, §4) and the fixed IP.
 */
export function createFakeZimMedia(
  options: {
    /** Credits a wallet starts with (default 0). */
    credits?: number;
    creditsPerUsd?: number;
    marginBps?: number;
    models?: MediaModel[];
    packs?: MediaPack[];
  } = {},
): FakeZimMedia {
  const pricing = { creditsPerUsd: options.creditsPerUsd ?? 1000, marginBps: options.marginBps ?? 1500 };
  const models = options.models ?? FAKE_MEDIA_MODELS;
  const packs = options.packs ?? FAKE_MEDIA_PACKS;
  const proxy = createFakeZimMediaProxy({ credits: options.credits ?? 0 });
  // The proxy's wallet is the service's wallet: one balance per workspace.
  const balances = proxy.credits;
  const ledgers = new Map<string, MediaLedgerRow[]>();
  const carried = new Map<string, bigint>();
  const charges = new Map<string, MediaCharge & { service?: string; calls?: number }>();
  const generations = new Map<string, { orgId: string; generation: MediaGeneration }>();
  const generationKeys = new Map<string, string>();
  const topupRows = new Map<string, { orgId: string; topup: MediaTopup }>();
  const calls: string[] = [];
  const missing = new Set<string>();
  let failure: { status: number; code?: string } | null = null;
  let ledgerId = 0;
  let refs = 0;

  const balanceOf = (orgId: string) => balances.get(orgId) ?? options.credits ?? 0;
  const write = (orgId: string, row: Omit<MediaLedgerRow, "id" | "balance_after" | "created_at">) => {
    const balance = balanceOf(orgId) + row.credits;
    balances.set(orgId, balance);
    const full: MediaLedgerRow = {
      id: ++ledgerId,
      balance_after: balance,
      created_at: new Date().toISOString(),
      ...row,
    };
    ledgers.set(orgId, [full, ...(ledgers.get(orgId) ?? [])]);
    return balance;
  };
  const step = (op: string, orgId = "") => {
    calls.push(orgId ? `${op} ${orgId}` : op);
    const f = failure;
    failure = null;
    if (f) throw new ZimMediaError("fake failure", f.status, f.code);
  };
  const notThere = () => new ZimMediaError("Not found", 404, "not_found");
  const price = (request: MediaRequest) => {
    const model = models.find((m) => m.id === request.model);
    if (!model) throw new ZimMediaError("Modelo desconhecido.", 400, "unknown_model");
    const quality = request.quality ?? model.defaultQuality;
    const p = model.prices[quality];
    if (p === undefined) throw new ZimMediaError("Qualidade desconhecida.", 400, "unknown_quality");
    const seconds = request.seconds ?? model.durations?.default ?? 0;
    const credits = typeof p === "number" ? p : p.perSecond ? p.credits * seconds : p.credits;
    return { model, quality, seconds, credits };
  };
  /** Takes what a charge costs, never below zero; returns what it took and what was left unpaid. */
  const take = (
    orgId: string,
    credits: number,
    row: Omit<MediaLedgerRow, "id" | "balance_after" | "created_at" | "credits">,
  ) => {
    const paid = Math.min(credits, Math.max(0, balanceOf(orgId)));
    const balance = paid > 0 ? write(orgId, { ...row, credits: -paid }) : balanceOf(orgId);
    return { credits: paid, unpaid: credits - paid, balance };
  };
  const once = (
    orgId: string,
    key: string,
    charge: () => MediaCharge & { service?: string; calls?: number },
  ): MediaCharge => {
    const seen = charges.get(key);
    const made = seen ?? charge();
    if (!seen) charges.set(key, made);
    return { credits: made.credits, unpaid: made.unpaid, balance: balanceOf(orgId), repeated: Boolean(seen) };
  };
  const none = { generation_id: null, topup_id: null, note: null } as const;

  const media: FakeZimMedia = {
    mode: "direct",
    proxy,
    calls,
    pricing,
    credit(orgId, credits) {
      write(orgId, { kind: "adjust", credits, ...none });
    },
    balanceOf,
    ledgerOf: (orgId) => ledgers.get(orgId) ?? [],
    failNext(status, code) {
      failure = { status, ...(code ? { code } : {}) };
    },
    without(endpoint) {
      missing.add(endpoint);
      return media;
    },
    approveTopup(orgId, id) {
      const row = topupRows.get(id);
      if (!row || row.orgId !== orgId || row.topup.status !== "pending") return;
      row.topup = { ...row.topup, status: "approved", approvedAt: new Date().toISOString() };
      write(orgId, { kind: "topup", credits: row.topup.credits, generation_id: null, topup_id: id, note: null });
    },
    finish(orgId, id, status = "succeeded") {
      const row = generations.get(id);
      if (!row || row.orgId !== orgId || row.generation.status !== "running") return;
      row.generation = {
        ...row.generation,
        status,
        outputType: status === "succeeded" ? "video/mp4" : null,
        finishedAt: new Date().toISOString(),
        ...(status === "failed" ? { error: { code: "failed", message: "Falhou." } } : {}),
      };
      if (status === "failed") {
        write(orgId, {
          kind: "release",
          credits: row.generation.credits,
          generation_id: id,
          topup_id: null,
          note: null,
        });
      }
    },
    transport: () => fakeTransport(media, missing),

    async catalog() {
      step("catalog");
      return {
        models,
        packs,
        calls: { qwen: { creditsPerMinute: 30 }, "qwen-live": { creditsPerMinute: 20 } },
        ai: { "deepseek-flash": { creditsPerMillionTokens: { input: 400, cachedInput: 100, output: 800 } } },
        ...(missing.has("usage") ? {} : { usage: pricing }),
      };
    },
    async quote(request) {
      step("quote");
      const { model, quality, seconds, credits } = price(request);
      return {
        model: model.id,
        kind: model.kind,
        quality,
        aspect: request.aspect ?? model.aspects[0] ?? "1:1",
        seconds,
        audio: false,
        credits,
      };
    },
    async balance(orgId, withLedger) {
      step("balance", orgId);
      return { balance: balanceOf(orgId), ...(withLedger ? { ledger: ledgers.get(orgId) ?? [] } : {}) };
    },
    async uploadRef(orgId, _bytes, contentType) {
      step("refs", orgId);
      const kind = contentType.startsWith("video/") ? "video" : contentType.startsWith("audio/") ? "audio" : "image";
      const ref = `ref_${(++refs).toString(16).padStart(48, "0")}`;
      return { ref, kind, ...(kind === "image" ? {} : { seconds: 6 }) };
    },
    async generate(orgId, input) {
      step("generate", orgId);
      const known = generationKeys.get(`${orgId}:${input.idempotencyKey}`);
      const seen = known ? generations.get(known) : undefined;
      if (seen) return { generation: seen.generation, balance: balanceOf(orgId) };
      const { model, quality, seconds, credits } = price(input.request);
      const balance = balanceOf(orgId);
      if (credits > balance)
        throw new ZimMediaError("Saldo insuficiente.", 402, "insufficient_credits", credits, balance);
      const generation: MediaGeneration = {
        id: crypto.randomUUID(),
        kind: model.kind,
        model: model.id,
        options: { quality, aspect: input.request.aspect ?? model.aspects[0] ?? "1:1", seconds, audio: false },
        prompt: input.request.prompt,
        credits,
        actor: input.actor as MediaActor,
        status: model.kind === "image" ? "succeeded" : "running",
        outputType: model.kind === "image" ? "image/png" : null,
        error: null,
        createdAt: new Date().toISOString(),
        finishedAt: model.kind === "image" ? new Date().toISOString() : null,
      };
      generations.set(generation.id, { orgId, generation });
      generationKeys.set(`${orgId}:${input.idempotencyKey}`, generation.id);
      const after = write(orgId, {
        kind: "reserve",
        credits: -credits,
        generation_id: generation.id,
        topup_id: null,
        note: null,
      });
      return { generation, balance: after };
    },
    async generation(orgId, id) {
      step("generation", orgId);
      const row = generations.get(id);
      if (!row || row.orgId !== orgId) throw notThere();
      return row.generation;
    },
    async generations(orgId, opts = {}) {
      step("generations", orgId);
      return [...generations.values()]
        .filter((g) => g.orgId === orgId && (!opts.actorId || g.generation.actor.id === opts.actorId))
        .map((g) => g.generation)
        .reverse()
        .slice(0, opts.limit ?? 50);
    },
    async file(orgId, id) {
      step("file", orgId);
      const row = generations.get(id);
      if (!row || row.orgId !== orgId || row.generation.status !== "succeeded") throw notThere();
      return row.generation.kind === "image"
        ? { bytes: PNG, contentType: "image/png" }
        : { bytes: MP4, contentType: "video/mp4" };
    },
    async topup(orgId, input) {
      step("topup", orgId);
      const pack = packs.find((p) => p.id === input.pack);
      if (!pack) throw new ZimMediaError("Pacote desconhecido.", 400, "unknown_pack");
      const id = `tp_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const topup: MediaTopup = {
        id,
        pack: pack.id,
        amountBrl: pack.brl,
        credits: pack.credits,
        status: "pending",
        createdAt: new Date().toISOString(),
        approvedAt: null,
      };
      topupRows.set(id, { orgId, topup });
      return { topup, checkoutUrl: `https://checkout.test/${id}?back=${encodeURIComponent(input.returnUrl)}` };
    },
    async topupStatus(orgId, id) {
      step("topupStatus", orgId);
      const row = topupRows.get(id);
      if (!row || row.orgId !== orgId) throw notThere();
      return { topup: row.topup, balance: balanceOf(orgId) };
    },
    async topups(orgId) {
      step("topups", orgId);
      return [...topupRows.values()].filter((t) => t.orgId === orgId).map((t) => t.topup);
    },
    async chargeCall(orgId, input) {
      step(`call ${input.engine}`, orgId);
      return once(orgId, `${orgId}:call:${input.idempotencyKey}`, () => {
        const perMinute = input.engine === "qwen" ? 30 : 20;
        return {
          ...take(orgId, Math.ceil((input.seconds / 60) * perMinute), { kind: "call", ...none }),
          repeated: false,
        };
      });
    },
    async chargeAi(orgId, input) {
      step("ai", orgId);
      return once(orgId, `${orgId}:ai:${input.idempotencyKey}`, () => {
        const tokens = input.inputTokens * 400 + input.cachedInputTokens * 100 + input.outputTokens * 800;
        return { ...take(orgId, Math.floor(tokens / 1_000_000), { kind: "ai", ...none }), repeated: false };
      });
    },
    async chargeUsage(orgId, input) {
      step(`usage ${input.service}`, orgId);
      if (missing.has("usage")) throw notThere();
      if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(input.service)) {
        throw new ZimMediaError("service is not an id", 400, "invalid_request");
      }
      return once(orgId, `${orgId}:usage:${input.idempotencyKey}`, () => {
        const units =
          (carried.get(orgId) ?? 0n) +
          BigInt(Math.max(0, Math.round(input.costNanoUsd))) *
            BigInt(pricing.creditsPerUsd) *
            BigInt(10_000 + pricing.marginBps);
        const credits = Number(units / UNITS_PER_CREDIT);
        carried.set(orgId, units % UNITS_PER_CREDIT);
        const taken = take(orgId, credits, {
          kind: "usage",
          service: input.service,
          ...none,
          note: input.note ?? null,
        });
        return { ...taken, repeated: false, service: input.service, calls: input.calls ?? 1 };
      });
    },
    async usage(orgId, since) {
      step("usage", orgId);
      const from = since ?? new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
      if (missing.has("usage")) return { since: from.toISOString(), credits: 0, services: [] };
      const byService = new Map<string, { credits: number; calls: number }>();
      for (const [key, charge] of charges) {
        if (!key.startsWith(`${orgId}:usage:`) || !charge.service) continue;
        const s = byService.get(charge.service) ?? { credits: 0, calls: 0 };
        s.credits += charge.credits + charge.unpaid;
        s.calls += charge.calls ?? 1;
        byService.set(charge.service, s);
      }
      const services = [...byService].map(([service, s]) => ({ service, ...s }));
      return { since: from.toISOString(), credits: services.reduce((n, s) => n + s.credits, 0), services };
    },
  };
  return media;
}

const jsonAnswer = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

/** The fake service's routes as the real one's (`/v1/catalog`, `/v1/wallets/:org/…`), for a transport. */
function fakeTransport(media: FakeZimMedia, missing: ReadonlySet<string>): ZimMediaTransport {
  return async (method, path, body, contentType) => {
    const url = new URL(path, "http://wallet.test");
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const read = () =>
      typeof body === "string" ? JSON.parse(body || "{}") : JSON.parse(new TextDecoder().decode(body));
    const m = method.toUpperCase();
    if (parts[0] !== "v1") throw new ZimMediaError("Not found", 404, "not_found");
    if (parts[1] === "catalog" && m === "GET") return jsonAnswer(await media.catalog());
    if (parts[1] === "quote" && m === "POST") return jsonAnswer(await media.quote(read()));
    if (parts[1] !== "wallets" || !parts[2]) throw new ZimMediaError("Not found", 404, "not_found");
    const org = parts[2];
    const [what, id, sub] = parts.slice(3);
    const key = `${m} ${what ?? ""}${id ? "/:id" : ""}${sub ? `/${sub}` : ""}`;
    switch (key) {
      case "GET balance":
        return jsonAnswer(await media.balance(org, url.searchParams.get("ledger") === "1"));
      case "GET usage": {
        // A service without the meter answers 404 here, as the real one did before it.
        if (missing.has("usage")) throw new ZimMediaError("Not found", 404, "not_found");
        const since = url.searchParams.get("since");
        return jsonAnswer(await media.usage(org, since ? new Date(since) : undefined));
      }
      case "POST usage":
        return jsonAnswer(await media.chargeUsage(org, read()));
      case "POST refs":
        return jsonAnswer(
          await media.uploadRef(
            org,
            typeof body === "string" ? new TextEncoder().encode(body) : (body ?? new Uint8Array()),
            contentType ?? "image/png",
          ),
        );
      case "POST generations":
        return jsonAnswer(await media.generate(org, read()));
      case "GET generations":
        return jsonAnswer({
          generations: await media.generations(org, {
            limit: Number(url.searchParams.get("limit") ?? 50),
            ...(url.searchParams.get("actor") ? { actorId: url.searchParams.get("actor") as string } : {}),
          }),
        });
      case "GET generations/:id":
        return jsonAnswer({ generation: await media.generation(org, id as string) });
      case "GET generations/:id/file": {
        const file = await media.file(org, id as string);
        return new Response(file.bytes, { headers: { "content-type": file.contentType } });
      }
      case "POST topups":
        return jsonAnswer(await media.topup(org, read()));
      case "GET topups":
        return jsonAnswer({ topups: await media.topups(org) });
      case "GET topups/:id":
        return jsonAnswer(await media.topupStatus(org, id as string));
      case "POST calls":
        return jsonAnswer(await media.chargeCall(org, read()));
      case "POST ai":
        return jsonAnswer(await media.chargeAi(org, read()));
      case "GET proxy":
        return jsonAnswer(await media.proxy.get(org));
      case "PUT proxy":
        return jsonAnswer(await media.proxy.on(org));
      case "DELETE proxy":
        return jsonAnswer(await media.proxy.off(org));
    }
    if (m === "POST" && what === "proxy" && id === "replace") {
      return jsonAnswer(await media.proxy.replace(org, read().reason));
    }
    throw new ZimMediaError("Not found", 404, "not_found");
  };
}
