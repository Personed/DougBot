/**
 * Before/after micro-benchmark of what a conversation switch costs the web app: `bun scripts/bench-chat-switch.ts`
 * (from apps/web; `--json` prints the numbers alone). Every input is made here from a fixed seed, so two runs measure
 * the same work; each case runs `ROUNDS` times after a warm-up and reports the median.
 *
 * "Before" is the old path rebuilt from the same code it ran: each `useDirectory` reader building its own directory and
 * holding four query observers of its own, every message's Markdown parsed again on each mount, a boot answer judged by
 * the clock. "After" is the code as it is now (`DirectoryProvider`'s store, `parseMarkdownCached`, `markBoot`).
 * The waits that were fixed timers (the avatars, the stylesheet, the socket) are not CPU: they are reported as the
 * schedule each path follows, at 60 frames a second, with the numbers taken from the code.
 */
import type { Agent, ApiClient, FormerAgent, Member, OrgRoles, WorkspaceBoot } from "@talos/client";
import { keys, markBoot, seedBoot } from "@talos/client/boot";
import { allAgentsQuery, formerAgentsQuery, membersQuery, rolesQuery } from "@talos/client/core-queries";
import { parseMarkdown } from "@talos/client/lib/markdown";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { buildDirectory, createDirectoryStore, type DirectoryInput } from "../src/hooks/useDirectory";
import { AFTER_BOOT_IDLE_MS } from "../src/lib/after-boot";
import { clearMarkdownCache, parseMarkdownCached } from "../src/lib/markdown-cache";

const ROUNDS = 15;
/** `useDirectory` readers mounted by one conversation switch (rows, names, mentions, avatars, headers, composer). */
const READERS = 376;
/** Messages drawn by one switch (the page the conversation opens with). */
const MESSAGES = 100;
const ORG = "org-bench";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261207);
const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)] as T;
const NAMES = ["Ada", "Atlas", "Bia", "Caio", "Doug", "Elis", "Fábio", "Gil", "Hana", "Iris", "João", "Lia", "Rosa"];

const agents = Array.from({ length: 40 }, (_, i) => ({
  id: `a${i}`,
  name: `${pick(NAMES)} ${i}`,
  handle: `agent${i}`,
  role: i % 3 === 0 ? "Suporte" : "Vendas",
  builtin: i === 0 ? "right-hand" : undefined,
  listed: i % 9 !== 0,
})) as unknown as Agent[];
const former = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, name: `Antigo ${i}` })) as unknown as FormerAgent[];
const members = Array.from({ length: 60 }, (_, i) => ({
  userId: `u${i}`,
  name: `${pick(NAMES)} Pessoa ${i}`,
  handle: `pessoa${i}`,
  role: i === 0 ? "owner" : "member",
  avatarUrl: i % 4 === 0 ? `https://example.test/${i}.png` : undefined,
})) as unknown as Member[];
const roles = { roles: Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, name: `Cargo ${i}`, color: "green" })) };
const t = ((key: string) => key) as unknown as TFunction;

const LINES = [
  "Oi **@pessoa3**, o relatório de *vendas* ficou pronto: [abrir](https://example.test/r).",
  "- item um\n- item dois com `código`\n- item três",
  "```ts\nconst total = rows.reduce((a, r) => a + r.value, 0);\n```",
  "> Citação do cliente\n\nResposta com **negrito** e _itálico_ e um link https://example.test/x",
  "| coluna | valor |\n| --- | --- |\n| a | 1 |\n| b | 2 |",
  "Texto simples, curto, sem nada de especial.",
];
const sources = Array.from({ length: MESSAGES }, (_, i) => `${pick(LINES)}\n\nMensagem ${i}.`);
/** An agent's replies: a few paragraphs, a list, a table and code each (about 1–2 KB). */
const replies = Array.from({ length: MESSAGES }, (_, i) =>
  Array.from({ length: 8 + (i % 5) }, () => pick(LINES)).join("\n\n"),
);

function api(): ApiClient {
  return {} as ApiClient;
}

function seeded(): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } } });
  const a = api();
  qc.setQueryData(allAgentsQuery(a, ORG).queryKey, agents);
  qc.setQueryData(formerAgentsQuery(a, ORG).queryKey, former);
  qc.setQueryData(membersQuery(a, ORG).queryKey, members);
  qc.setQueryData(rolesQuery(a, ORG).queryKey, roles as unknown as OrgRoles);
  return qc;
}

function median(values: number[]) {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)] as number;
}

function measure(run: () => void, setup: () => void = () => {}) {
  setup();
  run();
  const times: number[] = [];
  for (let i = 0; i < ROUNDS; i++) {
    setup();
    const start = performance.now();
    run();
    times.push(performance.now() - start);
  }
  return median(times);
}

interface Case {
  name: string;
  beforeMs: number;
  afterMs: number;
  /** How "after" was measured or modeled. */
  note: string;
}

const results: Case[] = [];

/** One reader before: as its `useQuery`s did on its first render, its own observer and result per list, then its own directory. */
function ownDirectory(qc: QueryClient, a: ApiClient) {
  const ag = new QueryObserver(qc, allAgentsQuery(a, ORG));
  const fo = new QueryObserver(qc, formerAgentsQuery(a, ORG));
  const me = new QueryObserver(qc, membersQuery(a, ORG));
  const ro = new QueryObserver(qc, rolesQuery(a, ORG));
  const agents = ag.getOptimisticResult(qc.defaultQueryOptions(ag.options));
  const members = me.getOptimisticResult(qc.defaultQueryOptions(me.options));
  const input: DirectoryInput = {
    agents: agents.data,
    former: fo.getOptimisticResult(qc.defaultQueryOptions(fo.options)).data,
    members: members.data,
    roles: ro.getOptimisticResult(qc.defaultQueryOptions(ro.options)).data,
    agentsPending: agents.isPending,
    membersPending: members.isPending,
  };
  return buildDirectory(input, t);
}

// 1. Directory: every reader of a switch, before each with its own directory and observers, after one shared store.
{
  const qc = seeded();
  const a = api();
  const readersBefore = () => {
    for (let i = 0; i < READERS; i++) {
      ownDirectory(qc, a).agentById.get("a3");
    }
  };
  const store = createDirectoryStore(qc, a, ORG, t);
  const stop = store.subscribe(() => {});
  store.getSnapshot();
  const readersAfter = () => {
    for (let i = 0; i < READERS; i++) store.getSnapshot().agentById.get("a3");
  };
  results.push({
    name: `directory: ${READERS} readers mount (one switch)`,
    beforeMs: measure(readersBefore),
    afterMs: measure(readersAfter),
    note: "measured: shared store snapshot vs per-reader observers + build",
  });
  stop();
}

// 2. Markdown of a conversation drawn again (a switch back to it).
results.push({
  name: `markdown: ${MESSAGES} messages drawn again`,
  beforeMs: measure(() => {
    for (const s of sources) parseMarkdown(s, { breaks: true, details: true, answers: true });
  }),
  afterMs: measure(
    () => {
      for (const s of sources) parseMarkdownCached(s, { breaks: true, details: true, answers: true });
    },
    () => {
      for (const s of sources) parseMarkdownCached(s, { breaks: true, details: true, answers: true });
    },
  ),
  note: "measured: LRU hit vs full parse",
});

// 2b. The same for an agent's conversation, whose replies are long.
{
  const parseAll = () => {
    for (const s of replies) parseMarkdown(s, { breaks: true, details: true, answers: true });
  };
  const hitAll = () => {
    for (const s of replies) parseMarkdownCached(s, { breaks: true, details: true, answers: true });
  };
  results.push({
    name: `markdown: ${MESSAGES} long agent replies drawn again`,
    beforeMs: measure(parseAll),
    afterMs: measure(hitAll, hitAll),
    note: "measured: LRU hit vs full parse (1–2 KB each)",
  });
}

// 3. The cached switch's whole pipeline: the readers and the messages together.
{
  const qc = seeded();
  const a = api();
  const store = createDirectoryStore(qc, a, ORG, t);
  const stop = store.subscribe(() => {});
  const before = () => {
    for (let i = 0; i < READERS; i++) {
      ownDirectory(qc, a);
    }
    for (const s of replies) parseMarkdown(s, { breaks: true, details: true, answers: true });
  };
  const after = () => {
    for (let i = 0; i < READERS; i++) store.getSnapshot();
    for (const s of replies) parseMarkdownCached(s, { breaks: true, details: true, answers: true });
  };
  results.push({
    name: "cached chat switch: directory + agent replies",
    beforeMs: measure(before),
    afterMs: measure(after, after),
    note: "measured: both hot paths of one switch back to a conversation",
  });
  stop();
}

// 4. Boot answer merged into a warm cache (the snapshot restored, then `GET …/boot` lands).
{
  const boot = {
    parts: {
      channels: { status: 200, body: { channels: [{ id: "c1", name: "geral" }] } },
      dms: { status: 200, body: { dms: [] } },
      agents: { status: 200, body: { agents } },
      members: { status: 200, body: { members } },
      roles: { status: 200, body: roles },
    },
  } as unknown as WorkspaceBoot;
  let qc = seeded();
  const fresh = () => {
    qc = seeded();
  };
  const beforeSeed = () => {
    // The old rule: a list kept unless written after the ask by the clock (`dataUpdatedAt > since`).
    const since = Date.now();
    for (const key of [keys.channels(ORG), keys.dms(ORG)]) {
      if ((qc.getQueryState(key)?.dataUpdatedAt ?? 0) > since) continue;
      qc.setQueryData(key, []);
    }
    seedBoot(qc, ORG, boot);
  };
  const afterSeed = () => {
    seedBoot(qc, ORG, boot, markBoot(qc, ORG));
  };
  results.push({
    name: "boot answer merged into a restored cache",
    beforeMs: measure(beforeSeed, fresh),
    afterMs: measure(afterSeed, fresh),
    note: "measured: correctness change (exact write marks), cost about equal",
  });
}

// 5. Fixed waits, as the schedule each path follows (not CPU).
const FRAME = 1000 / 60;
const schedules: Case[] = [
  {
    name: "resting avatar alive after a cached switch",
    // Avatar's 1500 ms, BotVivo's 450 ms stagger, a frame for the ResizeObserver's size, a frame to draw.
    beforeMs: 1500 + 450 + FRAME + FRAME,
    // Warm: alive at once, mounted on the next frame, sized and drawn before that frame's paint.
    afterMs: FRAME,
    note: "schedule from the code: fixed timers vs next frame",
  },
  {
    name: "rest of the stylesheet after the boot cover",
    beforeMs: 5000 + 1500,
    afterMs: AFTER_BOOT_IDLE_MS,
    note: "schedule: 5 s + idle (≤1.5 s) vs first quiet moment (≤600 ms)",
  },
  {
    name: "live events (socket) after the boot cover",
    beforeMs: 5000 + 1500,
    afterMs: AFTER_BOOT_IDLE_MS,
    note: "schedule: same as the stylesheet",
  },
  {
    name: "conversation's session, wiki and threads after its messages",
    beforeMs: 1500,
    afterMs: AFTER_BOOT_IDLE_MS,
    note: "schedule: fixed 1.5 s vs first quiet moment (≤600 ms, usually one frame)",
  },
];
results.push(...schedules);

clearMarkdownCache();

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(results, null, 2));
} else {
  const fmt = (ms: number) => (ms < 1 ? `${(ms * 1000).toFixed(1)} µs` : `${ms.toFixed(2)} ms`);
  console.log(`chat switch bench (median of ${ROUNDS}, bun ${Bun.version})\n`);
  for (const r of results) {
    const ratio = r.afterMs > 0 ? r.beforeMs / r.afterMs : Number.POSITIVE_INFINITY;
    console.log(
      `${r.name.padEnd(58)} before ${fmt(r.beforeMs).padStart(11)}  after ${fmt(r.afterMs).padStart(11)}  ${ratio
        .toFixed(1)
        .padStart(8)}x  (${r.note})`,
    );
  }
}
