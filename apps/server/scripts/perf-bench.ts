// The server's performance benchmark (`bun run bench:perf`): eight numbers for one busy workspace, measured through
// the real code. The server runs in a process of its own, wired as `start.ts` wires it (the Hono app, Better Auth,
// the realtime sockets, the workers and their outbox pump, the per-process caches), on the built-in database (PGlite,
// in memory, taking the event loop's turns as the built-in database does: `takeTurns`), with a model provider that
// answers at once and the fake judge. The load comes from this process, over
// real HTTP and WebSocket on 127.0.0.1, so its own work never counts as the server's. Nothing leaves the machine: the
// server refuses any request to an address that isn't this machine's, and no real credential is read.
//
//   bun run bench:perf [--mode full|quick] [--runs 3] [--label before] [--out file.json] [--logs dir]
//   bun run bench:perf --compare before.json first-fix.json all-fixes.json
//
// The numbers:
// 1-3. Busy minute: the server's CPU (% of one core) and its event loop's delay (p95, max) while 20 people, each with
//      the app open on a socket, post (some to agents, which answer), mark conversations read, open them and read
//      their "Visto", at fixed rates whatever the answers take (`BUSY_RATES`).
// 4.   One provider turn, start to end: a person's @mention of the agent in the 20,000-message chat, from its POST
//      until the person's socket hears the run's `run.finished`, with the workers running as in production.
// 5.   Send message + drain check: a person's message, then the outbox run (`drainOutbox`) until no job is due.
// 6.   Mark read + sync to viewers: a DM with something unread marked read, until the other person's socket and the
//      reader's other device have `channel.read`.
// 7.   List conversation reads: a DM's "Visto" (`GET …/channels/{id}/reads`) right after the other person read it.
// 8.   Open a 20,000-message chat, latest page: the page the apps ask for (`?limit=100&include=cards`) right after a
//      new message arrived there.
// 4 to 8 are timed one at a time once the busy minute is over and its work has run, each after the work of the one
// before has run (`settle`); 5 with the workers stopped, so that its drain does the message's work alone.
//
// What the benchmark leaves out, on purpose:
// - The wait before a run's first model call (ADR 0112, docs/adr/doug-0037-conversation-pace.md: up to 500 ms for
//   what the person adds while they type, shorter when they don't) is the product's pace, not work: the server runs
//   without it (`routerQuietMs: 0`), as the test harness does, so the provider turn measures the server's own time.
// - The model's own time: the provider streams its answer at once, in a dozen pieces.
// - The router (`ROUTER_ENABLED=false`): without Jev or a real model, its choices would be whatever the stand-in model
//   says, not a load anyone defined. Agents answer their @mentions and their DMs.
import { cpus, freemem, loadavg, totalmem } from "node:os";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { PGlite, QueryOptions, Transaction } from "@electric-sql/pglite";
import type { ModelProvider, ModelRequest } from "@talos/providers";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";

type Mode = "full" | "quick";

/** How much of everything each mode does. `full` is the benchmark; `quick` is for trying a change. */
const PLANS = {
  full: { people: 20, history: 20_000, exchanges: 200, warmupS: 15, busyS: 60, opsWarmup: 5, ops: 30 },
  quick: { people: 20, history: 20_000, exchanges: 40, warmupS: 5, busyS: 20, opsWarmup: 2, ops: 10 },
} as const;
/** The hot chat's thread replies, reactions and agents' memories drawn from its messages. */
const HISTORY_EXTRAS = { threadReplies: 500, reactions: 200, memories: 50, plainTail: 40 };
type Plan = (typeof PLANS)[Mode];

/**
 * What the 20 people do each second of the busy minute, together. Fixed rates (an open load): a slow answer never
 * slows the next request down, as with people who don't wait for each other.
 */
const BUSY_RATES = {
  /** Messages that mention nobody, in channels and DMs between people. */
  post: 2,
  /** Messages to an agent: an @mention in a team's channel, or a DM with it. Each is one provider turn. */
  ask: 2,
  markRead: 10,
  dmReads: 8,
  openChat: 6,
};
type Kind = keyof typeof BUSY_RATES;
/** Requests of the busy minute still waiting past this many are not sent (counted as dropped). */
const MAX_IN_FLIGHT = 200;

// ---------------------------------------------------------------------------------------------------------------
// What both processes share.

interface Person {
  id: string;
  email: string;
  cookie: string;
}

interface Fixture {
  orgId: string;
  people: Person[];
  agents: { id: string; handle: string }[];
  general: string;
  history: string;
  teams: { channelId: string; agentId: string; agentHandle: string; members: number[] }[];
  /** DMs between two people: the indexes of both in `people`. */
  dms: { channelId: string; a: number; b: number }[];
  /** DMs between a person and an agent. */
  agentDms: { channelId: string; person: number; agentId: string }[];
  counts: Record<string, number>;
}

interface Stats {
  ms: number;
  cpuPct: number;
  lagP50Ms: number;
  lagP95Ms: number;
  lagMaxMs: number;
  rssMb: number;
  queries: number;
  routes: { route: string; count: number; p50Ms: number; p95Ms: number }[];
}

type ToServer =
  | { type: "stats-begin" }
  | { type: "stats-end" }
  | { type: "queries" }
  | { type: "settle" }
  | { type: "drain" }
  | { type: "stop-workers" }
  | { type: "outbox" }
  | { type: "stop" };

// ---------------------------------------------------------------------------------------------------------------
// The server's process.

/** No request leaves this machine: anything the server tries to fetch elsewhere fails, and is counted. */
function guardNetwork() {
  const real = globalThis.fetch;
  const blocked: string[] = [];
  const local = new Set(["127.0.0.1", "localhost", "[::1]"]);
  const guarded = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!local.has(url.hostname)) {
      blocked.push(url.host);
      return Promise.reject(new Error(`no network in the benchmark: ${url.host}`));
    }
    return real(input, init);
  }) as typeof fetch;
  globalThis.fetch = Object.assign(guarded, real);
  return blocked;
}

/**
 * The built-in database's turns (`FolderPGlite` in packages/db/src/pglite.ts, which `start.ts` opens): each query and
 * transaction starts a turn of the event loop after the one before it, and so does each query inside a transaction.
 * The tests' in-memory PGlite answers within the same turn, so a chain of queries would hold every timer and socket of
 * the server until its last one, which the built-in database never does. While PGlite starts, its own queries (its
 * types) and any made meanwhile run as they come, as the built-in database's do: queued, the first one would wait for
 * a start that waits for the queries behind it.
 */
function takeTurns(pg: PGlite) {
  const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
  let last: Promise<unknown> = Promise.resolve();
  let started = false;
  pg.waitReady.then(
    () => {
      started = true;
    },
    () => undefined,
  );
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    if (!started) return work();
    const run = last.then(nextTurn).then(work);
    last = run.catch(() => undefined);
    return run;
  };
  const query = pg.query.bind(pg);
  const exec = pg.exec.bind(pg);
  const transaction = pg.transaction.bind(pg);
  Object.assign(pg, {
    query: <T>(q: string, p?: unknown[], o?: QueryOptions) => inTurn(() => query<T>(q, p, o)),
    exec: (q: string, o?: QueryOptions) => inTurn(() => exec(q, o)),
    transaction: <T>(callback: (tx: Transaction) => Promise<T>) =>
      inTurn(() =>
        transaction((tx) =>
          callback(
            Object.create(tx, {
              query: {
                value: <R>(q: string, p?: unknown[], o?: QueryOptions) => nextTurn().then(() => tx.query<R>(q, p, o)),
              },
              exec: { value: (q: string, o?: QueryOptions) => nextTurn().then(() => tx.exec(q, o)) },
            }) as Transaction,
          ),
        ),
      ),
  });
}

const REPLY = "Certo, vou olhar isso agora e já te digo o que encontrei no relatório de ontem, com os números.";

/**
 * The model: it answers every call at once, in a dozen pieces, each after the event loop's other work as a stream's
 * pieces arrive. Unlike the tests' fake it keeps nothing of the calls.
 */
function instantProvider(): ModelProvider {
  const words = REPLY.split(" ");
  const pieces: string[] = [];
  for (let i = 0; i < words.length; i += 2) pieces.push(`${words.slice(i, i + 2).join(" ")} `);
  return {
    id: "anthropic",
    async stream(request: ModelRequest, { onDelta, onOutput }) {
      for (const piece of pieces) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (request.signal?.aborted) break;
        onOutput?.();
        onDelta(piece);
      }
      const text = pieces.join("").trim();
      return {
        text,
        content: [{ type: "text", text }],
        model: request.model,
        stopReason: "end_turn",
        usage: { inputTokens: 3000, outputTokens: Math.ceil(text.length / 4), cacheReadTokens: 0, cacheWriteTokens: 0 },
      };
    },
  };
}

async function serve(mode: Mode) {
  const plan = PLANS[mode];
  const blocked = guardNetwork();
  // Imported after the guard, so a module that keeps `fetch` when it loads keeps the guarded one.
  const adaptersPkg = await import("@talos/adapters");
  const { loadConfig } = await import("@talos/config");
  const { ensureMessagePartitions, queryTotals } = await import("@talos/db");
  const { createTestDatabase } = await import("@talos/db/testing");
  const enginePkg = await import("@talos/engine");
  const { PROVIDER_IDS } = await import("@talos/providers");
  const { createApp } = await import("../src/app");
  const { createAuth } = await import("../src/auth");
  const { buildEngine } = await import("../src/engine");
  const { createRouteTimings } = await import("../src/http/route-timings");
  const { createLogger } = await import("../src/logger");
  const { createLiveSockets } = await import("../src/realtime/live");
  const { createMachineSockets } = await import("../src/realtime/machines");
  const { createStreamSockets } = await import("../src/realtime/streams");
  const { createRealtime } = await import("../src/realtime/ws");
  const { applyBootSwitches } = await import("../src/start");
  const { startWorkers } = await import("../src/workers");

  const { db, close, pglite } = await createTestDatabase();
  if (pglite) takeTurns(pglite);
  await ensureMessagePartitions(db);
  const config = loadConfig({
    NODE_ENV: "production",
    DATABASE_URL: "pglite:///bench",
    TALOS_SECRET: "bench-secret-".padEnd(48, "x"),
    PUBLIC_URL: ORIGIN,
    ROUTER_ENABLED: "false",
    FEEDBACK_RELAY: "false",
    WALLET_RELAY_URL: "off",
    COMPOSIO_RELAY_URL: "off",
    PUSH_SENDER: "off",
    TELEMETRY: "off",
    SERVER_UPDATE_CHECK: "off",
    SERVER_BROWSER: "off",
    LOG_LEVEL: "error",
  });
  const log = createLogger("error");
  const keyWrapper = enginePkg.createLocalKeyWrapper(config.AGENTES_SECRET);
  const platformBlobs = adaptersPkg.createMemoryBlobStore();
  const adapters = {
    search: adaptersPkg.createPostgresSearchResolver(db),
    pubsub: adaptersPkg.createMemoryPubSub(),
    presence: adaptersPkg.createMemoryPresence(),
    rateLimiter: adaptersPkg.createMemoryRateLimiter(),
    keyWrapper,
    legacyKeyWrappers: [],
    platformCredentials: adaptersPkg.noPlatformCredentials,
    email: adaptersPkg.createFakeEmailSender(),
    platformBlobs,
    push: adaptersPkg.createFakePushSender(),
    webPush: adaptersPkg.createFakeWebPushSender(),
    liveActivities: null,
    databases: null,
    humanCheck: null,
    gifs: null,
    whatsapp: null,
    meeting: null,
    // The installation's own approval portal, as `start.ts` makes it with no bridge.
    approvalPortal: enginePkg.createEmbeddedApprovalPortal({
      db,
      blobs: platformBlobs,
      publicUrl: config.PUBLIC_URL,
      secret: config.AGENTES_SECRET,
    }),
    approvalPortalEmbedded: true,
    zimMedia: null,
    walletRelay: null,
  };
  const provider = instantProvider();
  const judge = enginePkg.createFakeJudge();
  const engine = buildEngine({
    db,
    config,
    adapters,
    modelProviders: Object.fromEntries(PROVIDER_IDS.map((id) => [id, provider])),
    judge,
    schedules: enginePkg.createFakeScheduleReader({}),
    routerQuietMs: 0,
    log,
  });
  await engine.jevKey.ready();
  await engine.githubApp.ready();
  await engine.speech.ready();
  // As `start.ts` sets them before anything serves.
  enginePkg.allowPrivateOutbound(enginePkg.allowsPrivateEndpoints(config));
  enginePkg.setServerLending(config.MACHINE_PROVISIONING !== "external");
  enginePkg.enableCaches();
  enginePkg.enableAccountStandIns(config.AI_ACCOUNT_STAND_IN);
  enginePkg.shareCacheInvalidations(adapters.pubsub);
  applyBootSwitches(config);
  enginePkg.enableAccountContacts(config.PUBLIC_URL, adapters.email);
  // The fakes keep what they were asked and sent, for tests to read: here nobody reads it.
  const forget = setInterval(() => {
    judge.calls.length = 0;
    adapters.email.sent.length = 0;
  }, 1000);
  let workers = startWorkers({
    db,
    house: engine.house,
    walletCharges: engine.walletCharges,
    walletRelayVoice: null,
    walletRelayServe: false,
    handlers: engine.handlers,
    pubsub: adapters.pubsub,
    context: engine.context,
    artifacts: engine.artifacts,
    feedbackFiles: { db, blobs: adapters.platformBlobs },
    voice: engine.voice,
    approvalDigest: { publicUrl: config.PUBLIC_URL, afterHours: config.APPROVAL_REMINDER_HOURS },
    approvalPortal: adapters.approvalPortal,
    approvalPortalEmbedded: true,
    connectors: engine.connectorDeps,
    browserLive: engine.browserLive,
    desktops: engine.desktops,
    machines: engine.machineHub,
    outbox: { maxInFlight: config.OUTBOX_MAX_IN_FLIGHT, quickSlots: config.OUTBOX_QUICK_SLOTS },
    builtInDatabase: true,
    companyRequestsRetentionDays: config.COMPANY_REQUESTS_RETENTION_DAYS,
    liveActivities: null,
    log,
  });
  const auth = createAuth({
    db,
    config,
    log,
    emailDelivers: adapters.email.delivers,
    rateLimiter: adapters.rateLimiter,
    humanCheck: adapters.humanCheck,
    pubsub: adapters.pubsub,
  });
  const routeTimings = createRouteTimings();
  const app = createApp({
    routeTimings,
    edition: "selfhost",
    version: "bench",
    modules: [],
    client: null,
    draining: () => false,
    pingDatabase: async () => {},
    services: {
      db,
      auth,
      config,
      adapters,
      wakeWorkers: () => workers.wakeAll(),
      firecrawlLocal: null,
      extras: {
        embed: engine.gateway.embed,
        storage: engine.storage,
        artifacts: engine.artifacts,
        context: engine.context,
        sandbox: engine.sandbox,
        browserLive: engine.browserLive,
        streams: engine.streams,
        router: engine.router,
        jevKey: engine.jevKey,
        githubApp: engine.githubApp,
        speech: engine.speech,
        voice: engine.voice,
        liveVoice: engine.liveVoice,
        house: engine.house,
        wallet: engine.wallet,
        walletRelayServices: engine.walletRelayServices,
        fixedIp: engine.fixedIp,
        phone: engine.phone,
        meetings: engine.meetings,
        meetingsHub: engine.meetingsHub,
        videoReviews: engine.videoReviews,
        whatsappAgent: engine.whatsappAgent,
        gitProxy: engine.gitProxy,
        live: engine.live,
        liveDeps: engine.liveDeps,
      },
    },
    log,
  });
  const live = createLiveSockets({
    db,
    auth,
    config,
    pubsub: adapters.pubsub,
    rateLimiter: adapters.rateLimiter,
    docs: engine.live,
    artifacts: engine.artifacts,
    log,
  });
  const realtime = createRealtime({
    db,
    auth,
    config,
    log,
    ...adapters,
    machines: createMachineSockets(engine.machineHub),
    browserLive: engine.browserLive,
    liveVoice: engine.liveVoice,
    streams: createStreamSockets({ db, auth, config, broker: engine.streams }),
    live,
    typing: (where) => void engine.cliPrewarm.typing(where).catch(() => undefined),
  });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    fetch: (req, srv) => realtime.fetch(req, srv, (r) => app.fetch(r)),
    websocket: realtime.websocket,
  });

  const settled = async (timeoutMs = 120_000) => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const [row] = await busyJobs(db);
      if (!row?.n) return;
      if (Date.now() > until) throw new Error(`outbox still busy after ${timeoutMs} ms (${row.n} jobs)`);
      await Bun.sleep(10);
    }
  };
  // Better Auth limits sign-ups per client address, and requests made in this process have none: one shared bucket
  // of 10 per 15 minutes. The people sign up through its API instead, which no limit guards (the sign-up policy's
  // hooks run all the same).
  const signUpEmail = (body: { email: string; password: string; name: string }) =>
    auth.api.signUpEmail({ body, headers: new Headers({ origin: ORIGIN }), asResponse: true });
  const fixture = await seed(db, (req) => app.fetch(req), signUpEmail, plan, settled);
  await settled();
  routeTimings.take();

  const histogram = monitorEventLoopDelay({ resolution: 10 });
  let window = { at: performance.now(), cpu: process.cpuUsage(), queries: queryTotals.count };
  const answer = async (message: ToServer): Promise<unknown> => {
    switch (message.type) {
      case "stats-begin":
        routeTimings.take();
        histogram.reset();
        histogram.enable();
        window = { at: performance.now(), cpu: process.cpuUsage(), queries: queryTotals.count };
        return {};
      case "stats-end": {
        const ms = performance.now() - window.at;
        const cpu = process.cpuUsage(window.cpu);
        histogram.disable();
        const stats: Stats = {
          ms,
          cpuPct: ((cpu.user + cpu.system) / 1000 / ms) * 100,
          lagP50Ms: histogram.percentile(50) / 1e6,
          lagP95Ms: histogram.percentile(95) / 1e6,
          lagMaxMs: histogram.max / 1e6,
          rssMb: process.memoryUsage().rss / 2 ** 20,
          queries: queryTotals.count - window.queries,
          routes: routeTimings
            .take()
            .slice(0, 25)
            .map((r) => ({ route: `${r.method} ${r.route}`, count: r.count, p50Ms: r.p50Ms, p95Ms: r.p95Ms })),
        };
        return stats;
      }
      case "queries":
        return queryTotals.count;
      case "settle":
        await settled();
        return {};
      case "drain":
        return { jobs: await enginePkg.drainOutbox(db, engine.handlers) };
      case "stop-workers":
        workers.stop();
        await workers.drain(Bun.sleep(60_000));
        workers = { ...workers, wakeAll: () => {} };
        return {};
      case "outbox":
        return outboxCounts(db);
      case "stop":
        clearInterval(forget);
        workers.stop();
        server.stop(true);
        await engine.machineHub.stop();
        engine.streams.stop();
        live.stop();
        await engine.live.stop();
        await close();
        return { blocked: [...new Set(blocked)] };
    }
  };
  process.on("message", (message: ToServer & { id: number }) => {
    void answer(message).then(
      (result) => {
        process.send?.({ id: message.id, result });
        if (message.type === "stop") setTimeout(() => process.exit(0), 50);
      },
      (error: unknown) => process.send?.({ id: message.id, error: String((error as Error)?.stack ?? error) }),
    );
  });
  process.send?.({ type: "ready", port: server.port, fixture });
}

type Db = Awaited<ReturnType<typeof import("@talos/db/testing").createTestDatabase>>["db"];

/** Jobs due now or running. */
async function busyJobs(db: Db) {
  const { rowsOf, sql } = await import("@talos/db");
  return rowsOf<{ n: number }>(
    await db.execute(sql`select count(*)::int as n from outbox
      where (status = 'pending' and next_attempt_at <= now()) or status = 'processing'`),
  );
}

/** Jobs by status, and the ones due now. */
async function outboxCounts(db: Db) {
  const { rowsOf, sql } = await import("@talos/db");
  const rows = rowsOf<{ status: string; n: number; due: number }>(
    await db.execute(sql`select status, count(*)::int as n,
      count(*) filter (where next_attempt_at <= now())::int as due from outbox group by status`),
  );
  return Object.fromEntries(rows.map((r) => [r.status, { n: r.n, due: r.due }]));
}

// ---------------------------------------------------------------------------------------------------------------
// The workspace: people, agents, channels and history, made through the app's own routes, but for the old part of
// the history.

/** A deterministic pseudo-random sequence (mulberry32), so every run seeds and loads alike. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = (
  "o cliente pediu ajuste na proposta de amanhã e o time ainda não fechou o orçamento da campanha nova " +
  "vamos revisar os números do mês passado antes da reunião com a diretoria e mandar o resumo no canal " +
  "a entrega do site atrasou porque faltaram as fotos do produto mas o texto já está aprovado pelo cliente " +
  "preciso do relatório de vendas por região com os gráficos e a comparação com o trimestre anterior"
).split(" ");

function pick<T>(next: () => number, list: readonly T[]): T {
  return list[Math.floor(next() * list.length)] as T;
}

function sentence(next: () => number, min = 8, max = 30) {
  const n = min + Math.floor(next() * (max - min));
  const words: string[] = [];
  for (let i = 0; i < n; i++) words.push(WORDS[Math.floor(next() * WORDS.length)] ?? "ok");
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

type Fetch = (req: Request) => Response | Promise<Response>;
type Call = (path: string, init?: { method?: string; json?: unknown }) => Promise<Record<string, unknown>>;

type SignUp = (body: { email: string; password: string; name: string }) => Promise<Response>;

/** A person's browser on the app, in the server's process: their cookie, our origin, the headers the web app sends. */
function browserOn(fetchApp: Fetch) {
  let cookie = "";
  /** Keeps the cookies an answer sets. */
  const take = (res: Response) => {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(";");
      if (!pair) continue;
      const [name] = pair.split("=");
      const rest = cookie
        .split("; ")
        .filter((p) => p && !p.startsWith(`${name}=`))
        .join("; ");
      cookie = [rest, pair].filter(Boolean).join("; ");
    }
  };
  const call = async (path: string, init: { method?: string; json?: unknown } = {}) => {
    const headers = new Headers({ origin: ORIGIN, "accept-language": "pt-BR" });
    if (cookie) headers.set("cookie", cookie);
    if (init.json !== undefined) headers.set("content-type", "application/json");
    const method = init.method ?? (init.json !== undefined ? "POST" : "GET");
    for (let attempt = 0; ; attempt++) {
      const res = await fetchApp(
        new Request(`${ORIGIN}${path}`, {
          method,
          headers,
          body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
        }),
      );
      take(res);
      // A person's posts are limited to 30 in 10 s: the seed, faster than anyone, waits as they would.
      if (res.status === 429 && attempt < 30) {
        await Bun.sleep(500);
        continue;
      }
      if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
      return (res.status === 204 ? {} : await res.json()) as Record<string, unknown>;
    }
  };
  return Object.assign(call, { cookie: () => cookie, take });
}

async function seed(
  db: Db,
  fetchApp: Fetch,
  signUpEmail: SignUp,
  plan: Plan,
  settled: () => Promise<void>,
): Promise<Fixture> {
  const { rowsOf, schema, sql } = await import("@talos/db");
  const next = random(7);
  const began = performance.now();
  const phase = (name: string) => console.error(`seed: ${name} at ${Math.round(performance.now() - began)} ms`);
  const browsers: ReturnType<typeof browserOn>[] = [];
  const people: Person[] = [];
  const signUp = async (i: number) => {
    const b = browserOn(fetchApp);
    const email = `pessoa${i}@bench.example`;
    const res = await signUpEmail({ email, password: PASSWORD, name: `Pessoa ${i}` });
    if (res.status !== 200) throw new Error(`sign-up of ${email}: ${res.status} ${await res.text()}`);
    b.take(res);
    const made = (await res.json()) as { user: { id: string } };
    browsers[i] = b;
    people[i] = { id: made.user.id, email, cookie: "" };
    return b;
  };
  // The installation's first account, the workspace's owner; everyone else joins by invitation (ADR 0068).
  const owner = await signUp(0);
  const created = (await owner("/api/app/organizations", {
    json: { name: "Acme", context: "A Acme faz campanhas e sites para clientes do varejo." },
  })) as { organization: { id: string }; generalChannelId: string };
  const orgId = created.organization.id;
  const api =
    (b: ReturnType<typeof browserOn>): Call =>
    (path, init) =>
      b(`/api/app/organizations/${orgId}${path}`, init);
  const as = (i: number) => api(browsers[i] as ReturnType<typeof browserOn>);
  const ownerApi = api(owner);
  const credential = (await ownerApi("/credentials", {
    json: { provider: "anthropic", label: "main", apiKey: "sk-ant-bench-0000000000" },
  })) as { id: string };
  const agents: { id: string; handle: string }[] = [];
  for (const [name, handle] of [
    ["Dev", "dev"],
    ["Ops", "ops"],
    ["Ana", "ana"],
    ["Bia", "bia"],
  ] as const) {
    const agent = (await ownerApi("/agents", {
      json: { name, handle, model: "claude-sonnet-5-5", credentialId: credential.id, monthlyBudgetUsd: 100_000 },
    })) as { id: string };
    agents.push({ id: agent.id, handle });
  }
  for (let i = 1; i < plan.people; i++) {
    const email = `pessoa${i}@bench.example`;
    const invited = (await ownerApi("/invitations", { json: { email, roleIds: [] } })) as { url: string };
    const token = invited.url.split("/invite/")[1] ?? "";
    const b = await signUp(i);
    await b(`/api/app/invitations/${token}/accept`, { json: {} });
  }
  const [dev] = agents;
  if (!dev) throw new Error("no agents");
  const general = created.generalChannelId;
  for (const agent of agents.slice(0, 2))
    await ownerApi(`/channels/${general}/members`, { json: { agentId: agent.id } });
  const newChannel = async (name: string, members: number[], agentIds: string[]) => {
    const channel = (await ownerApi("/channels", { json: { name } })) as { id: string };
    for (const i of members) {
      if (i !== 0) await ownerApi(`/channels/${channel.id}/members`, { json: { userId: people[i]?.id } });
    }
    for (const agentId of agentIds) await ownerApi(`/channels/${channel.id}/members`, { json: { agentId } });
    return channel.id;
  };
  const everyone = people.map((_, i) => i);
  const history = await newChannel("historico", everyone, [dev.id]);
  const teams: Fixture["teams"] = [];
  for (let t = 0; t < 4; t++) {
    const members = [0, ...everyone.filter((i) => i % 4 === t && i !== 0)];
    const agent = agents[t] ?? dev;
    const channelId = await newChannel(`time-${t + 1}`, members, [agent.id]);
    teams.push({ channelId, agentId: agent.id, agentHandle: agent.handle, members });
  }
  // Two DMs for each person: with the next one and with the one three ahead.
  const dms: Fixture["dms"] = [];
  for (let a = 0; a < plan.people; a += 2) {
    for (const b of [(a + 1) % plan.people, (a + 3) % plan.people]) {
      const opened = (await as(a)("/dms", { json: { userId: people[b]?.id } })) as { channelId: string };
      dms.push({ channelId: opened.channelId, a, b });
    }
  }
  const agentDms: Fixture["agentDms"] = [];
  for (let p = 0; p < plan.people; p += 4) {
    const agent = agents[(p / 4) % agents.length] ?? dev;
    const opened = (await as(p)("/dms", { json: { agentId: agent.id } })) as { channelId: string };
    agentDms.push({ channelId: opened.channelId, person: p, agentId: agent.id });
  }

  phase("people, agents and conversations");
  // The hot chat's old part, before today's: written as rows, as an import would, with ids that are UUIDv7 at each
  // message's time, as the app makes them. The rest of its 20,000 top-level messages come through the routes below.
  const authors = [
    ...people.map((p) => ({ type: "person" as const, id: p.id })),
    ...agents.map((a) => ({ type: "agent" as const, id: a.id })),
  ];
  const old = plan.history - plan.exchanges * 2 - HISTORY_EXTRAS.plainTail;
  const start = Date.now() - 3600_000 - old * 6_000;
  const oldPeopleIds: string[] = [];
  for (let from = 0; from < old; from += 1000) {
    const rows: (typeof schema.messages.$inferInsert)[] = [];
    for (let i = from; i < Math.min(old, from + 1000); i++) {
      const at = new Date(start + i * 6_000);
      const author = authors[Math.floor(next() * authors.length)] ?? authors[0];
      if (!author) continue;
      const id = Bun.randomUUIDv7("hex", at);
      if (author.type === "person") oldPeopleIds.push(id);
      rows.push({
        id,
        createdAt: at,
        orgId,
        channelId: history,
        authorType: author.type,
        authorUserId: author.type === "person" ? author.id : null,
        authorAgentId: author.type === "agent" ? author.id : null,
        body: sentence(next),
        origin: author.type === "person" ? "app" : "agent",
      });
    }
    await db.insert(schema.messages).values(rows);
  }

  phase("old history");
  // The recent part through the routes, as people and agents make it: questions to the agent, each a provider turn
  // with its run, steps and notifications (one at a time, so each is a run of its own), then thread replies, plain
  // messages and reactions.
  const questions: string[] = [];
  for (let i = 0; i < plan.exchanges; i++) {
    const posted = (await as(i % plan.people)(`/channels/${history}/messages`, {
      json: { body: `@dev ${sentence(next, 6, 18)}?` },
    })) as { id: string };
    questions.push(posted.id);
    await settled();
  }
  phase("agent turns");
  const roots = questions.slice(-50);
  for (let i = 0; i < HISTORY_EXTRAS.threadReplies; i++) {
    await as((i * 7 + 1) % plan.people)(`/channels/${history}/messages`, {
      json: { body: sentence(next, 4, 20), threadId: roots[i % roots.length] },
    });
  }
  await settled();
  phase("thread replies");
  const tail: string[] = [];
  for (let i = 0; i < HISTORY_EXTRAS.plainTail; i++) {
    const posted = (await as((i * 3 + 2) % plan.people)(`/channels/${history}/messages`, {
      json: { body: sentence(next) },
    })) as { id: string };
    tail.push(posted.id);
  }
  const reacted = [...questions.slice(-30), ...tail];
  for (let i = 0; i < HISTORY_EXTRAS.reactions; i++) {
    const messageId = reacted[i % reacted.length] as string;
    await as((i * 11 + 5) % plan.people)(`/messages/${messageId}/reactions`, {
      json: { reaction: ["👍", "🎉", "👀", "✅", "🙏"][Math.floor(i / reacted.length) % 5] },
    });
  }
  await settled();
  phase("tail and reactions");
  // What the agents learned from people's messages there (memories with their sources), some of them on its latest
  // page: the page shows each one as a mark on its message.
  const kinds = ["fact", "preference", "decision", "note", "lesson"] as const;
  const sourcesOf = (i: number) =>
    i % 2 === 0 ? [pick(next, [...questions, ...tail])] : [pick(next, oldPeopleIds), pick(next, oldPeopleIds)];
  await db.insert(schema.contextItems).values(
    Array.from({ length: HISTORY_EXTRAS.memories }, (_, i) => ({
      orgId,
      kind: kinds[i % kinds.length] as (typeof kinds)[number],
      scopeType: "org",
      agentId: agents[i % agents.length]?.id ?? dev.id,
      title: sentence(next, 2, 5),
      content: sentence(next, 10, 30),
      sourceIds: sourcesOf(i),
      channelIds: [history],
      createdByKind: "job",
    })),
  );

  phase("memories");
  // Some talk everywhere else, so every conversation has a past and its people something unread.
  for (const team of teams) {
    for (let i = 0; i < 12; i++) {
      const ask = i % 4 === 0 ? `@${team.agentHandle} ` : "";
      const p = team.members[i % team.members.length] ?? 0;
      await as(p)(`/channels/${team.channelId}/messages`, { json: { body: `${ask}${sentence(next)}` } });
    }
    await settled();
  }
  for (const dm of dms) {
    for (let i = 0; i < 6; i++) {
      await as(i % 2 === 0 ? dm.a : dm.b)(`/channels/${dm.channelId}/messages`, {
        json: { body: sentence(next, 3, 14) },
      });
    }
  }
  for (const dm of agentDms) {
    await as(dm.person)(`/channels/${dm.channelId}/messages`, { json: { body: sentence(next, 4, 14) } });
    await settled();
  }
  await settled();
  phase("other conversations");
  for (const [i, b] of browsers.entries()) {
    const person = people[i];
    if (person) person.cookie = b.cookie();
  }

  const counts: Record<string, number> = {};
  const tables = ["messages", "agent_runs", "agent_run_steps", "notifications", "context_items", "outbox"];
  for (const table of [...tables, "usage_records", "channel_reads", "message_reactions"]) {
    const [row] = rowsOf<{ n: number }>(await db.execute(sql.raw(`select count(*)::int as n from ${table}`)));
    counts[table] = row?.n ?? 0;
  }
  const [hot] = rowsOf<Record<string, number>>(
    await db.execute(sql`select
      (select count(*)::int from messages where channel_id = ${history} and thread_id is null) as "historyTopLevel",
      (select count(*)::int from messages where channel_id = ${history} and thread_id is not null) as "historyReplies",
      (select count(*)::int from agent_runs where channel_id = ${history}) as "historyRuns",
      (select coalesce(round(avg(octet_length(transcript::text)) / 1024), 0)::int from agent_runs
        where channel_id = ${history}) as "historyRunTranscriptKb",
      (select count(*)::int from notifications where done_at is null) as "openNotifications"`),
  );
  Object.assign(counts, hot);
  return { orgId, people, agents, general, history, teams, dms, agentDms, counts };
}

// ---------------------------------------------------------------------------------------------------------------
// The load, from this process.

type Reply = { id?: number; type?: string; result?: unknown; error?: string; port?: number; fixture?: Fixture };

/** The server in its own process, and how to ask it things. */
async function startServer(mode: Mode, logFile: string | null) {
  let nextId = 0;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let ready: (value: { port: number; fixture: Fixture }) => void = () => {};
  const readyP = new Promise<{ port: number; fixture: Fixture }>((resolve) => {
    ready = resolve;
  });
  const child = Bun.spawn({
    cmd: [process.execPath, import.meta.path, "--role", "server", "--mode", mode],
    cwd: process.cwd(),
    env: { ...process.env, TEST_MAX_OPEN_DBS: "2" },
    stdout: logFile ? Bun.file(logFile) : "ignore",
    stderr: logFile ? Bun.file(`${logFile}.err`) : "inherit",
    serialization: "json",
    ipc(message: Reply) {
      if (message.type === "ready" && message.port && message.fixture) {
        ready({ port: message.port, fixture: message.fixture });
        return;
      }
      const w = message.id !== undefined ? waiting.get(message.id) : undefined;
      if (!w || message.id === undefined) return;
      waiting.delete(message.id);
      if (message.error) w.reject(new Error(message.error));
      else w.resolve(message.result);
    },
  });
  const exited = child.exited.then((code) => {
    for (const w of waiting.values()) w.reject(new Error(`server exited (${code})`));
    throw new Error(`server exited (${code}) before it was ready`);
  });
  const { port, fixture } = await Promise.race([readyP, exited]);
  exited.catch(() => undefined);
  const ask = <T>(message: ToServer): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const id = ++nextId;
      waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      child.send({ ...message, id });
    });
  return { child, port, fixture, ask };
}

type Frame = { type?: string; channelId?: string; scope?: string; code?: string; event?: Record<string, unknown> };

/** One person's app on a socket: it subscribes to their conversations, and anyone may wait for what it hears. */
interface Viewer {
  ws: WebSocket;
  heard: number;
  until(match: (frame: Frame) => boolean, timeoutMs?: number): Promise<number>;
}

async function connectViewer(port: number, orgId: string, person: Person, label: string, channels: string[]) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/ws?orgId=${orgId}`, {
    headers: { cookie: person.cookie, origin: ORIGIN },
  } as unknown as string[]);
  const waiters = new Set<{ match: (f: Frame) => boolean; done: (at: number) => void }>();
  const viewer: Viewer = {
    ws,
    heard: 0,
    until(match, timeoutMs = 30_000) {
      return new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`${label}: nothing matched in ${timeoutMs} ms`));
        }, timeoutMs);
        const waiter = {
          match,
          done: (at: number) => {
            clearTimeout(timer);
            waiters.delete(waiter);
            resolve(at);
          },
        };
        waiters.add(waiter);
      });
    },
  };
  const subscribed = new Set<string>();
  const { promise: allSubscribed, resolve: subscribedAll, reject: failed } = Promise.withResolvers<void>();
  ws.onmessage = (message) => {
    const at = performance.now();
    viewer.heard++;
    const frame = JSON.parse(String(message.data)) as Frame;
    if (frame.type === "ready") {
      for (const channelId of channels) ws.send(JSON.stringify({ type: "subscribe", channelId }));
    } else if (frame.type === "subscribed" && frame.channelId) {
      subscribed.add(frame.channelId);
      if (subscribed.size === channels.length) subscribedAll();
    } else if (frame.type === "error" && !subscribed.size) {
      failed(new Error(`${label}: ${frame.code}`));
    }
    for (const w of [...waiters]) if (w.match(frame)) w.done(at);
  };
  ws.onclose = (event) => failed(new Error(`${label}: socket closed (${event.code} ${event.reason})`));
  const timeout = setTimeout(() => failed(new Error(`${label}: didn't subscribe in 20 s`)), 20_000);
  await allSubscribed.finally(() => clearTimeout(timeout));
  return viewer;
}

/** Each person's conversations: the channels they are in and their DMs. */
function conversationsOf(f: Fixture, p: number) {
  const channels = [f.general, f.history, ...f.teams.filter((t) => t.members.includes(p)).map((t) => t.channelId)];
  const dms = f.dms.filter((d) => d.a === p || d.b === p).map((d) => d.channelId);
  const agentDms = f.agentDms.filter((d) => d.person === p).map((d) => d.channelId);
  return { channels, dms, agentDms, all: [...channels, ...dms, ...agentDms] };
}

/** A person's app calling the server over HTTP, as a browser does (cookie, origin, compression). */
function client(port: number, fixture: Fixture) {
  const base = `http://127.0.0.1:${port}/api/app/organizations/${fixture.orgId}`;
  return async (person: Person, path: string, init: { json?: unknown } = {}) => {
    const method = init.json !== undefined ? "POST" : "GET";
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        cookie: person.cookie,
        origin: ORIGIN,
        "accept-language": "pt-BR",
        "accept-encoding": "gzip, deflate, br, zstd",
        ...(init.json !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
    });
    const body = await res.text();
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${body.slice(0, 300)}`);
    return body;
  };
}

const quantile = (values: number[], q: number) => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return (sorted[lo] ?? 0) + ((sorted[hi] ?? 0) - (sorted[lo] ?? 0)) * (at - lo);
};
const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;
/** The median of the runs, rounded. */
const middle = (list: number[], digits = 2) => round(quantile(list, 0.5), digits);

interface OpResult {
  median: number;
  p95: number;
  samples: number[];
  queriesPerOp: number;
}

/** One run: a fresh server, seeded, its busy minute and its operations. */
async function runOnce(mode: Mode, runIndex: number, logFile: string | null) {
  const plan = PLANS[mode];
  const startedAt = performance.now();
  const server = await startServer(mode, logFile);
  const seedMs = performance.now() - startedAt;
  const f = server.fixture;
  const call = client(server.port, f);
  const next = random(1000 + runIndex);
  const person = (p: number) => f.people[p] as Person;
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T;
  const viewers: Viewer[] = [];
  for (const [i, p] of f.people.entries()) {
    viewers.push(await connectViewer(server.port, f.orgId, p, `person ${i}`, conversationsOf(f, i).all));
  }
  const viewerOf = (p: number) => viewers[p] as Viewer;

  // The busy minute: each kind of request at its rate, spread evenly, whatever the answers take.
  const load = {
    sent: 0,
    failed: 0,
    dropped: 0,
    inFlight: 0,
    errors: [] as string[],
    latency: {} as Record<string, number[]>,
  };
  const actions: Record<Kind, () => Promise<unknown>> = {
    post: () => {
      const p = Math.floor(next() * f.people.length);
      const mine = conversationsOf(f, p);
      return call(person(p), `/channels/${pick([...mine.channels, ...mine.dms])}/messages`, {
        json: { body: sentence(next) },
      });
    },
    ask: () => {
      if (next() < 1 / 3) {
        const dm = pick(f.agentDms);
        return call(person(dm.person), `/channels/${dm.channelId}/messages`, { json: { body: sentence(next, 4, 16) } });
      }
      const team = pick(f.teams);
      return call(person(pick(team.members)), `/channels/${team.channelId}/messages`, {
        json: { body: `@${team.agentHandle} ${sentence(next, 4, 16)}?` },
      });
    },
    markRead: () => {
      const p = Math.floor(next() * f.people.length);
      return call(person(p), `/channels/${pick(conversationsOf(f, p).all)}/read`, { json: {} });
    },
    dmReads: () => {
      const dm = pick(f.dms);
      return call(person(next() < 0.5 ? dm.a : dm.b), `/channels/${dm.channelId}/reads`);
    },
    openChat: () => {
      const p = Math.floor(next() * f.people.length);
      const channelId = next() < 0.5 ? f.history : pick(conversationsOf(f, p).all);
      return call(person(p), `/channels/${channelId}/messages?limit=100&include=cards`);
    },
  };
  const drive = async (seconds: number, recording: boolean) => {
    const started = performance.now();
    const kinds = Object.keys(BUSY_RATES) as Kind[];
    const due = Object.fromEntries(kinds.map((k) => [k, started + next() * 100])) as Record<Kind, number>;
    const pending: Promise<unknown>[] = [];
    while (performance.now() - started < seconds * 1000) {
      const now = performance.now();
      for (const kind of kinds) {
        while (due[kind] <= now) {
          due[kind] += 1000 / BUSY_RATES[kind];
          if (load.inFlight >= MAX_IN_FLIGHT) {
            if (recording) load.dropped++;
            continue;
          }
          load.inFlight++;
          if (recording) load.sent++;
          const t0 = performance.now();
          pending.push(
            actions[kind]()
              .then(() => {
                if (!recording) return;
                const took = performance.now() - t0;
                const seen = load.latency[kind];
                if (seen) seen.push(took);
                else load.latency[kind] = [took];
              })
              .catch((error: unknown) => {
                if (!recording) return;
                load.failed++;
                if (load.errors.length < 10) load.errors.push(String(error).slice(0, 300));
              })
              .finally(() => {
                load.inFlight--;
              }),
          );
        }
      }
      await Bun.sleep(5);
    }
    await Promise.all(pending);
  };

  await drive(plan.warmupS, false);
  await server.ask({ type: "stats-begin" });
  await drive(plan.busyS, true);
  const busy = await server.ask<Stats>({ type: "stats-end" });
  // The work the minute queued runs to its end before anything is timed alone.
  await server.ask({ type: "settle" });
  process.stderr.write(
    `  busy: cpu ${round(busy.cpuPct, 1)}%, lag p95 ${round(busy.lagP95Ms, 1)} ms, max ${round(busy.lagMaxMs, 1)} ms, ${load.sent} sent, ${load.failed} failed, ${load.dropped} dropped\n`,
  );

  /**
   * `samples` timed one at a time after `warmup` untimed ones, each after the last one's work has run. Each sample
   * wraps its timed part in `span`, which also counts the server's queries in it (with whatever the workers did then).
   */
  const timed = async (
    label: string,
    between: "settle" | "drain",
    one: (i: number, span: (part: () => Promise<number>) => Promise<number>) => Promise<number>,
  ) => {
    let counting = false;
    let queries = 0;
    const span = async (part: () => Promise<number>) => {
      const before = counting ? await server.ask<number>({ type: "queries" }) : 0;
      const ms = await part();
      if (counting) queries += (await server.ask<number>({ type: "queries" })) - before;
      return ms;
    };
    for (let i = 0; i < plan.opsWarmup; i++) {
      await one(i, span);
      await server.ask({ type: between });
    }
    counting = true;
    const samples: number[] = [];
    for (let i = plan.opsWarmup; i < plan.opsWarmup + plan.ops; i++) {
      samples.push(await one(i, span));
      await server.ask({ type: between });
    }
    const result: OpResult = {
      median: round(quantile(samples, 0.5)),
      p95: round(quantile(samples, 0.95)),
      samples: samples.map((s) => round(s)),
      queriesPerOp: round(queries / samples.length, 1),
    };
    process.stderr.write(
      `  ${label}: median ${result.median} ms, p95 ${result.p95} ms, ${result.queriesPerOp} queries\n`,
    );
    return result;
  };

  // 4. A person's @mention of the agent in the 20,000-message chat, to the run's end, heard on the person's socket.
  const dev = f.agents[0];
  if (!dev) throw new Error("no agent");
  const providerTurn = await timed("provider turn", "settle", async (i, span) => {
    const asker = i % f.people.length;
    const finished = viewerOf(asker).until(
      (fr) => fr.channelId === f.history && fr.event?.type === "run.finished" && fr.event.agentId === dev.id,
    );
    return span(async () => {
      const t0 = performance.now();
      await call(person(asker), `/channels/${f.history}/messages`, {
        json: { body: `@${dev.handle} ${sentence(next, 4, 12)}?` },
      });
      const at = await finished;
      return at - t0;
    });
  });

  // 6. A DM read: the other person and the reader's other device hear it. The readers' second devices first.
  const readers = [...new Set(f.dms.map((d) => d.a))];
  const otherDevices = new Map<number, Viewer>();
  for (const r of readers) {
    const label = `person ${r}, 2nd device`;
    otherDevices.set(r, await connectViewer(server.port, f.orgId, person(r), label, conversationsOf(f, r).all));
  }
  const markRead = await timed("mark read + sync", "settle", async (i, span) => {
    const dm = f.dms[i % f.dms.length];
    if (!dm) throw new Error("no dm");
    const reader = person(dm.a);
    // Something unread first: the other person writes, and its work runs.
    await call(person(dm.b), `/channels/${dm.channelId}/messages`, { json: { body: sentence(next, 3, 10) } });
    await server.ask({ type: "settle" });
    const isRead = (fr: Frame) =>
      fr.event?.type === "channel.read" && fr.event.channelId === dm.channelId && fr.event.userId === reader.id;
    const peer = viewerOf(dm.b).until(isRead);
    const mine = (otherDevices.get(dm.a) as Viewer).until(isRead);
    return span(async () => {
      const t0 = performance.now();
      await call(reader, `/channels/${dm.channelId}/read`, { json: {} });
      const [a, b] = await Promise.all([peer, mine]);
      return Math.max(a, b) - t0;
    });
  });

  // 7. "Visto": the other person read the DM just now, then the reader's app asks.
  const dmReads = await timed("conversation reads", "settle", async (i, span) => {
    const dm = f.dms[i % f.dms.length];
    if (!dm) throw new Error("no dm");
    await call(person(dm.b), `/channels/${dm.channelId}/read`, { json: {} });
    await server.ask({ type: "settle" });
    return span(async () => {
      const t0 = performance.now();
      await call(person(dm.a), `/channels/${dm.channelId}/reads`);
      return performance.now() - t0;
    });
  });

  // 8. The history's latest page, with something new on it.
  const openChat = await timed("open 20k chat", "settle", async (i, span) => {
    const author = person(3 + (i % (f.people.length - 3)));
    await call(author, `/channels/${f.history}/messages`, { json: { body: sentence(next) } });
    await server.ask({ type: "settle" });
    let page = "";
    const took = await span(async () => {
      const t0 = performance.now();
      page = await call(person(2), `/channels/${f.history}/messages?limit=100&include=cards`);
      return performance.now() - t0;
    });
    if ((JSON.parse(page) as { messages?: unknown[] }).messages?.length !== 100) throw new Error("not a full page");
    return took;
  });

  // Not metrics: what any request and any socket frame take on this machine, under every operation above.
  const healthUrl = `http://127.0.0.1:${server.port}/api/health`;
  const floorHttp = await timed("floor: GET /api/health", "settle", async (_i, span) =>
    span(async () => {
      const t0 = performance.now();
      await (await fetch(healthUrl)).text();
      return performance.now() - t0;
    }),
  );
  const floorWs = await timed("floor: socket ping", "settle", async (_i, span) => {
    const pong = viewerOf(0).until((fr) => fr.type === "pong");
    return span(async () => {
      const t0 = performance.now();
      viewerOf(0).ws.send(JSON.stringify({ type: "ping" }));
      return (await pong) - t0;
    });
  });

  // 5. A message, then the outbox until nothing is due: with the workers stopped, the drain does all of its work.
  await server.ask({ type: "stop-workers" });
  await server.ask({ type: "drain" });
  const sendAndDrain = await timed("send + drain", "drain", async (i, span) => {
    const p = i % f.people.length;
    const channelId = pick(conversationsOf(f, p).channels);
    return span(async () => {
      const t0 = performance.now();
      await call(person(p), `/channels/${channelId}/messages`, { json: { body: sentence(next) } });
      await server.ask({ type: "drain" });
      return performance.now() - t0;
    });
  });

  const outbox = await server.ask<Record<string, unknown>>({ type: "outbox" });
  const sockets = [...viewers, ...otherDevices.values()];
  const heard = sockets.reduce((n, v) => n + v.heard, 0);
  for (const v of sockets) {
    v.ws.onclose = null;
    v.ws.close();
  }
  const stopped = await server.ask<{ blocked: string[] }>({ type: "stop" });
  await server.child.exited;
  const latency = Object.fromEntries(
    Object.entries(load.latency).map(([k, v]) => [
      k,
      { n: v.length, median: round(quantile(v, 0.5)), p95: round(quantile(v, 0.95)) },
    ]),
  );
  return {
    seedMs: round(seedMs, 0),
    fixture: f.counts,
    busy: {
      ...busy,
      load: { sent: load.sent, failed: load.failed, dropped: load.dropped, errors: load.errors, latency },
    },
    framesHeard: heard,
    floors: { httpMs: floorHttp, socketMs: floorWs },
    outboxAfter: outbox,
    blockedHosts: stopped.blocked,
    metrics: {
      busyCpuPct: round(busy.cpuPct, 1),
      busyLagP95Ms: round(busy.lagP95Ms, 1),
      busyLagMaxMs: round(busy.lagMaxMs, 1),
      providerTurnMs: providerTurn,
      sendAndDrainMs: sendAndDrain,
      markReadSyncMs: markRead,
      conversationReadsMs: dmReads,
      openBigChatMs: openChat,
    },
  };
}

const METRICS = [
  ["busyCpuPct", "Busy minute: CPU", "% of one core"],
  ["busyLagP95Ms", "Busy minute: event loop lag p95", "ms"],
  ["busyLagMaxMs", "Busy minute: event loop lag max", "ms"],
  ["providerTurnMs", "One provider turn, start to end", "ms"],
  ["sendAndDrainMs", "Send message + drain check", "ms"],
  ["markReadSyncMs", "Mark read + sync to viewers", "ms"],
  ["conversationReadsMs", "List conversation reads", "ms"],
  ["openBigChatMs", "Open a 20,000-message chat, latest page", "ms"],
] as const;

type RunResult = Awaited<ReturnType<typeof runOnce>>;

interface MetricSummary {
  title: string;
  unit: string;
  median: number;
  p95?: number;
  queriesPerOp?: number;
  runs: unknown[];
}

/** Per metric, the median of the runs: of the busy minute's numbers, and of each run's median and p95 of an operation. */
function aggregate(runs: RunResult[]): Record<string, MetricSummary> {
  return Object.fromEntries(
    METRICS.map(([key, title, unit]) => {
      const values = runs.map((r) => r.metrics[key]);
      if (values.every((v) => typeof v === "number")) {
        return [key, { title, unit, median: round(quantile(values, 0.5)), runs: values }];
      }
      const ops = values as OpResult[];
      return [
        key,
        {
          title,
          unit,
          median: middle(ops.map((o) => o.median)),
          p95: middle(ops.map((o) => o.p95)),
          queriesPerOp: middle(
            ops.map((o) => o.queriesPerOp),
            1,
          ),
          runs: ops.map((o) => ({ median: o.median, p95: o.p95, queriesPerOp: o.queriesPerOp })),
        },
      ];
    }),
  );
}

async function compare(files: string[]) {
  const reports: { label: string; metrics: Record<string, { median: number }> }[] = [];
  for (const file of files) reports.push(await Bun.file(file).json());
  const first = reports[0];
  const last = reports.at(-1);
  const lines = [
    `| Metric | ${reports.map((r) => r.label).join(" | ")} | Change |`,
    `|---|${reports.map(() => "---:|").join("")}---:|`,
  ];
  for (const [key, title, unit] of METRICS) {
    const cells = reports.map((r) => String(r.metrics[key]?.median ?? "–"));
    const a = first?.metrics[key]?.median;
    const b = last?.metrics[key]?.median;
    const change = a && b !== undefined ? `${Math.round(((b - a) / a) * 100)}%` : "–";
    lines.push(`| ${title} (${unit}) | ${cells.join(" | ")} | ${change} |`);
  }
  console.log(lines.join("\n"));
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const mode = (flag("mode") ?? "full") as Mode;
  if (!(mode in PLANS)) throw new Error(`--mode is full or quick, not ${mode}`);
  if (flag("role") === "server") return serve(mode);
  const compareAt = args.indexOf("--compare");
  if (compareAt >= 0) return compare(args.slice(compareAt + 1));

  if (args.includes("--seed-only")) {
    const server = await startServer(mode, flag("logs") ? `${flag("logs")}/server-seed.log` : null);
    console.log(JSON.stringify(server.fixture.counts, null, 2));
    await server.ask({ type: "stop" });
    await server.child.exited;
    return;
  }
  const runs = Number(flag("runs") ?? 3);
  const label = flag("label") ?? "run";
  const out = flag("out");
  const logDir = flag("logs");
  const commit = Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim();
  const machine = () => ({
    cpus: cpus().length,
    model: cpus()[0]?.model ?? "",
    totalMemGb: round(totalmem() / 2 ** 30, 1),
    freeMemGb: round(freemem() / 2 ** 30, 1),
    loadavg: loadavg().map((n) => round(n, 1)),
    bun: Bun.version,
    platform: `${process.platform}-${process.arch}`,
  });
  const before = machine();
  const results: RunResult[] = [];
  for (let i = 0; i < runs; i++) {
    process.stderr.write(`run ${i + 1}/${runs} (${mode}, ${label})\n`);
    results.push(await runOnce(mode, i, logDir ? `${logDir}/server-${label}-${i + 1}.log` : null));
  }
  const report = {
    label,
    commit,
    mode,
    db: "pglite (in memory, in the server's process)",
    at: new Date().toISOString(),
    machine: { ...before, loadavgAfter: loadavg().map((n) => round(n, 1)) },
    plan: PLANS[mode],
    busyRates: BUSY_RATES,
    metrics: aggregate(results),
    runs: results,
  };
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (out) await Bun.write(out, text);
  else console.log(text);
  for (const m of Object.values(report.metrics)) process.stderr.write(`${m.title}: ${m.median} ${m.unit}\n`);
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
