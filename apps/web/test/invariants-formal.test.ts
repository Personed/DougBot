import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Agent, ApiClient, FormerAgent, Me, Member, OrgRoles } from "@talos/client";
import { keys } from "@talos/client";
import { allAgentsQuery, formerAgentsQuery, membersQuery, rolesQuery } from "@talos/client/core-queries";
import { parseMarkdown } from "@talos/client/lib/markdown";
import { ptBR } from "@talos/i18n/pt-BR";
import { createBotBudget } from "@talos/ui/brand/bot-budget";
import { tamanhoInicial } from "@talos/ui/brand/talos-avatares";
import { array, exhaust, forAll, int, map, oneOf, pick, product, record, tuple } from "@talos/ui/testing/property";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup } from "@testing-library/react";
import type { TFunction } from "i18next";
import { requireUserIn } from "@/app/guards";
import { buildDirectory, createDirectoryStore, type Directory, type DirectoryInput } from "@/hooks/useDirectory";
import {
  clearMarkdownCache,
  MARKDOWN_CACHE_CHARS,
  MARKDOWN_CACHE_LONGEST,
  MARKDOWN_CACHE_MAX,
  markdownCacheStats,
  parseMarkdownCached,
} from "@/lib/markdown-cache";
import { CRITICAL_FAMILIES, isCriticalClass, isCriticalSelector } from "../vite-split-css";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedDm, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

// Formal invariants of the web app's first screen and conversation switch. A finite space is checked whole
// (`exhaust`); the rest over at least 200 generated inputs (`forAll`, fixed seed, shrinking counterexamples).

const WEB = join(import.meta.dir, "..");
const SRC = join(WEB, "src");
const UI_SRC = join(WEB, "../../packages/ui/src");
const t = ((key: string) => key) as unknown as TFunction;

// I3: the route guard decides the same from a cached person as from one asked for.

const user = { id: "u1", name: "Walter", email: "w@example.com", image: null };
const ORGS = {
  none: [],
  ready: [{ id: "o1", name: "Acme", role: "owner" }],
  settingUp: [{ id: "o1", name: "Acme", role: "owner", onboarding: { step: "ai", generalChannelId: "c1" } }],
  other: [{ id: "o2", name: "Beta", role: "member" }],
} as const;
type MeState = keyof typeof ORGS | "signedOut";
const meOf = (s: MeState): Me | null =>
  s === "signedOut" ? null : ({ user, organizations: ORGS[s] } as unknown as Me);
type Answer = MeState | "offline";

async function outcome(cached: boolean, first: MeState, later: Answer, orgId: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const answers: Answer[] = cached ? [later] : [first, later];
  const api = {
    account: {
      me: async () => {
        const a = answers.length > 1 ? answers.shift() : answers[0];
        if (a === "offline") throw new Error("offline");
        return meOf(a as MeState);
      },
    },
  } as unknown as ApiClient;
  if (cached) queryClient.setQueryData(keys.me, meOf(first));
  // Synchronous: an answer that is no promise, or a redirect thrown before any promise exists.
  let sync = true;
  try {
    const got = requireUserIn({ queryClient, api } as never, `/org/${orgId}`, orgId);
    sync = !(got instanceof Promise);
    const me = await got;
    return { sync, ok: me.organizations.map((o) => `${o.id}:${o.onboarding ? "setup" : "ready"}`).join(",") };
  } catch (error) {
    const r = error as { options?: { to?: string }; to?: string; message?: string };
    return { sync, redirect: r.options?.to ?? r.to ?? r.message };
  }
}

describe("I3: cached and cold guards are equivalent", () => {
  test("PROVED over every person × server answer × workspace: same decision, and synchronous when cached and in it", async () => {
    const states: MeState[] = ["signedOut", "none", "ready", "settingUp", "other"];
    const answers: Answer[] = [...states, "offline"];
    const space = [...product<[MeState, Answer, string]>(states, answers, ["o1", "o2"])];
    let checked = 0;
    for (const [first, later, orgId] of space) {
      // The cold path's first answer is the person the cached path holds; its later answers are the same server's.
      const cold = await outcome(false, first, later, orgId);
      const warm = await outcome(true, first, later, orgId);
      const { sync: _c, ...coldDecision } = cold;
      const { sync, ...warmDecision } = warm;
      expect({ first, later, orgId, ...warmDecision }).toEqual({ first, later, orgId, ...coldDecision });
      const inIt = meOf(first)?.organizations.some((o) => o.id === orgId && !o.onboarding) ?? false;
      if (inIt || first === "signedOut") expect({ first, orgId, sync }).toEqual({ first, orgId, sync: true });
      checked++;
    }
    expect(checked).toBeGreaterThan(40);
  });
});

// I4: the shared directory answers exactly as one built from scratch on the cache as it is.

/** An api whose reads never answer: the observers stay on their way, the test writes the cache itself. */
const silentApi = new Proxy({}, { get: () => new Proxy(() => new Promise(() => {}), { get: (f) => f }) }) as ApiClient;

const pool = {
  agents: [
    undefined,
    [{ id: "a1", name: "Ada", handle: "ada", role: "Dev", listed: true }],
    [
      { id: "a1", name: "Ada", handle: "ada", role: "Dev", listed: true },
      { id: "a2", name: "Atlas", handle: "atlas", role: "Ops", listed: false },
    ],
  ] as (Agent[] | undefined)[],
  members: [
    undefined,
    [{ userId: "u1", name: "Walter", handle: "walter", role: "owner" }],
    [
      { userId: "u1", name: "Walter", handle: "walter", role: "owner", avatarUrl: "https://x.test/w.png" },
      { userId: "u2", name: "João", handle: "joao", role: "member" },
    ],
  ] as (Member[] | undefined)[],
  former: [undefined, [{ id: "a9", name: "Antiga" }]] as (FormerAgent[] | undefined)[],
  roles: [undefined, { roles: [{ id: "r1", name: "Suporte", color: "green" }] }] as unknown as (OrgRoles | undefined)[],
};

function sameAnswers(a: Directory, b: Directory) {
  expect(a.agents.map((x) => x.id)).toEqual(b.agents.map((x) => x.id));
  expect(a.members.map((m) => [m.userId, m.image])).toEqual(b.members.map((m) => [m.userId, m.image]));
  expect(a.loading).toBe(b.loading);
  for (const id of ["a1", "a2", "a9", "zz"]) {
    expect(a.anyAgent(id)?.id).toBe(b.anyAgent(id)?.id);
    expect(a.agentInitials(id)).toBe(b.agentInitials(id));
    expect(a.authorName({ type: "agent", id })).toBe(b.authorName({ type: "agent", id }));
  }
  for (const id of ["u1", "u2", "zz"])
    expect(a.authorName({ type: "person", id })).toBe(b.authorName({ type: "person", id }));
  for (const h of ["ada", "atlas", "walter", "joao", "nobody"]) {
    expect(a.mentionName(h)).toBe(b.mentionName(h));
    expect(a.mentionWho(h)?.id).toBe(b.mentionWho(h)?.id);
  }
  expect(a.roleName("r1")).toBe(b.roleName("r1"));
}

describe("I4: DirectoryProvider's store equals naive recomputation", () => {
  const step = record({
    list: pick(["agents", "members", "former", "roles", "read", "subscribe", "unsubscribe"] as const),
    which: int(0, 2),
  });
  test("PROVED (≥200 runs): after any sequence of cache writes and (un)subscriptions, every read answers as `buildDirectory`", () => {
    forAll(array(step, { min: 1, max: 25 }), (steps) => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Number.POSITIVE_INFINITY } } });
      const store = createDirectoryStore(qc, silentApi, "o1", t);
      const stops: (() => void)[] = [];
      const naive = (): Directory => {
        const input: DirectoryInput = {
          agents: qc.getQueryData(allAgentsQuery(silentApi, "o1").queryKey),
          former: qc.getQueryData(formerAgentsQuery(silentApi, "o1").queryKey),
          members: qc.getQueryData(membersQuery(silentApi, "o1").queryKey),
          roles: qc.getQueryData(rolesQuery(silentApi, "o1").queryKey),
          agentsPending: qc.getQueryData(allAgentsQuery(silentApi, "o1").queryKey) === undefined,
          membersPending: qc.getQueryData(membersQuery(silentApi, "o1").queryKey) === undefined,
        };
        return buildDirectory(input, t);
      };
      let previous: { directory: Directory; input: unknown[] } | null = null;
      for (const s of steps) {
        if (s.list === "subscribe") stops.push(store.subscribe(() => {}));
        else if (s.list === "unsubscribe") stops.pop()?.();
        else if (s.list !== "read") {
          const value = (pool[s.list] as unknown[])[s.which % (pool[s.list] as unknown[]).length];
          if (value !== undefined) {
            const key =
              s.list === "agents"
                ? allAgentsQuery(silentApi, "o1").queryKey
                : s.list === "members"
                  ? membersQuery(silentApi, "o1").queryKey
                  : s.list === "former"
                    ? formerAgentsQuery(silentApi, "o1").queryKey
                    : rolesQuery(silentApi, "o1").queryKey;
            qc.setQueryData(key as readonly unknown[], value);
          }
        }
        const got = store.getSnapshot();
        sameAnswers(got, naive());
        // Stable: nothing changed since the last read, the very same directory (`useSyncExternalStore` needs it).
        const input = ["agents", "members", "former", "roles"].map((l) =>
          qc.getQueryData(
            (l === "agents"
              ? allAgentsQuery
              : l === "members"
                ? membersQuery
                : l === "former"
                  ? formerAgentsQuery
                  : rolesQuery)(silentApi, "o1").queryKey,
          ),
        );
        if (previous?.input.every((v, i) => v === input[i])) expect(got).toBe(previous.directory);
        expect(store.getSnapshot()).toBe(got);
        previous = { directory: got, input };
      }
      for (const stop of stops) stop();
    });
  });
});

// I6: a quick A→B→C never leaves another conversation on screen. (The intro is no part of it: a conversation's greeting
// shows while its messages load and only what would leave waits for them, a rule `right-hand.test.tsx` holds.)

const DESIGN_ID = "00000000-0000-4000-8000-0000000000c3";

describe("I6: conversation switch race freedom", () => {
  test("PROVED over every 3-step switch among three channels, unawaited: the last one asked is what shows, alone", async () => {
    const state = seedState();
    state.channels.push({
      id: DESIGN_ID,
      name: "design",
      topic: "",
      visibility: "public",
      isMember: true,
      createdAt: state.channels[0]?.createdAt,
    } as (typeof state.channels)[number]);
    (state.channelMembers as Record<string, unknown>)[DESIGN_ID] = [{ type: "person", id: "u-walter" }];
    const base = state.messages[0] as (typeof state.messages)[number];
    const said: Record<string, string> = {
      [ENG_ID]: "só-no-eng",
      [GENERAL_ID]: "só-no-general",
      [DESIGN_ID]: "só-no-design",
    };
    for (const [channelId, body] of Object.entries(said))
      state.messages.push({ ...base, id: `m-only-${body}`, channelId, threadId: null, body, clientId: null } as never);
    const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const names: Record<string, string> = { [ENG_ID]: "eng", [GENERAL_ID]: "general", [DESIGN_ID]: "design" };
    const ids = [ENG_ID, GENERAL_ID, DESIGN_ID];
    let checked = 0;
    for (const path of product<[string, string, string]>(ids, ids, ids)) {
      await act(async () => {
        for (const channelId of path)
          void app.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } });
      });
      await settle(6);
      const last = path[2] as string;
      expect(screen().getByRole("heading", { level: 1, name: names[last] })).toBeTruthy();
      const log = document.querySelector(".channel__messages")?.textContent ?? "";
      for (const id of ids)
        expect({ path, shows: id, on: log.includes(said[id] as string) }).toEqual({ path, shows: id, on: id === last });
      checked++;
    }
    expect(checked).toBe(27);
  }, 120_000);

  test("PROVED: a non-Doug setup intro never flashes while a DM's messages are still loading", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.setup = { role: "dev", done: [] };
    seedDm(state, { type: "agent", id: ADA_ID }, { body: "conversa já existente com a Ada" });
    const api = createFakeApi(state);
    const read = api.chat.messages;
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.chat.messages = async (...args) => {
      await pending;
      return read(...args);
    };
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
    await settle(6);
    expect(document.body.querySelector(".setup-cl")).toBeNull();
    await act(async () => release());
    await settle(8);
    expect(document.body.textContent).toContain("conversa já existente com a Ada");
    expect(document.body.querySelector(".setup-cl")).toBeTruthy();
  });
});

// I7: an avatar starts at a positive size whenever its box has one, and the page's faces stay within their budget.

describe("I7: avatar dimensions and the bots' budget", () => {
  test("PROVED (≥200 runs): the kit's first size is the box's width when positive and finite, else 0, never negative", () => {
    const width = oneOf(
      int(1, 400),
      pick([0, -1, -36, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]),
      map(int(1, 4000), (n) => n / 7),
    );
    forAll(width, (w) => {
      const size = tamanhoInicial({ clientWidth: w });
      expect(size).toBeGreaterThanOrEqual(0);
      expect(size).toBe(Number.isFinite(w) && w > 0 ? w : 0);
    });
  });

  test("PROVED (≥200 runs): glass and alive never exceed their caps, and a higher priority never ranks below a lower", () => {
    const op = record({
      kind: pick(["join", "show", "hide", "priority", "stop"] as const),
      who: int(0, 30),
      p: int(0, 6),
    });
    forAll(tuple(int(0, 6), int(0, 12), array(op, { min: 1, max: 60 })), ([glass, extra, ops]) => {
      const glassLimit = glass;
      const aliveLimit = glass + extra;
      const budget = createBotBudget(() => ({ glassLimit, aliveLimit }));
      const faces = new Map<number, { h: ReturnType<typeof budget.join>; p: number; visible: boolean }>();
      for (const o of ops) {
        const face = faces.get(o.who);
        if (o.kind === "join" && !face)
          faces.set(o.who, {
            h: budget.join(o.who, { priority: o.p, visible: true, onTier: () => {} }),
            p: o.p,
            visible: true,
          });
        else if (face && o.kind === "show") {
          face.h.setVisible(true);
          face.visible = true;
        } else if (face && o.kind === "hide") {
          face.h.setVisible(false);
          face.visible = false;
        } else if (face && o.kind === "priority") {
          face.h.setPriority(o.p);
          face.p = o.p;
        } else if (face && o.kind === "stop") {
          face.h.stop();
          faces.delete(o.who);
        }
        budget.assign();
        const counts = budget.counts();
        expect(counts.vidro).toBeLessThanOrEqual(glassLimit);
        expect(counts.vidro + counts.chapado).toBeLessThanOrEqual(aliveLimit);
        const rank = { vidro: 2, chapado: 1, parado: 0 } as const;
        const shown = [...faces.values()].filter((f) => f.visible);
        for (const a of shown)
          for (const b of shown) if (a.p > b.p) expect(rank[a.h.tier]).toBeGreaterThanOrEqual(rank[b.h.tier]);
      }
    });
  });
});

// I8: the Markdown cache is pure, equivalent to parsing, and bounded.

describe("I8: markdown cache purity, equivalence and bounds", () => {
  test("PROVED (≥200 runs): equal to `parseMarkdown`, the same blocks for a repeated read, within its bounds", () => {
    const sources = [
      "**a**",
      "- x\n- y",
      "`c`",
      "> q",
      "plain",
      "| a |\n| - |\n| 1 |",
      "a".repeat(MARKDOWN_CACHE_LONGEST + 1),
    ];
    const opGen = record({ s: int(0, sources.length - 1), n: int(0, 40), flags: int(0, 7) });
    forAll(array(opGen, { min: 1, max: 60 }), (ops) => {
      clearMarkdownCache();
      const seen = new Map<string, unknown>();
      for (const o of ops) {
        const source = `${sources[o.s]}${o.s === sources.length - 1 ? "" : ` ${o.n}`}`;
        const options = { breaks: Boolean(o.flags & 1), details: Boolean(o.flags & 2), answers: Boolean(o.flags & 4) };
        const got = parseMarkdownCached(source, options);
        expect(got).toEqual(parseMarkdown(source, options));
        const key = `${o.flags}|${source}`;
        if (source.length <= MARKDOWN_CACHE_LONGEST && seen.has(key)) expect(got).toBe(seen.get(key) as never);
        if (source.length <= MARKDOWN_CACHE_LONGEST) seen.set(key, got);
        const stats = markdownCacheStats();
        expect(stats.size).toBeLessThanOrEqual(MARKDOWN_CACHE_MAX);
        expect(stats.chars).toBeLessThanOrEqual(MARKDOWN_CACHE_CHARS);
      }
    });
  });

  test("PROVED: past its limit the least recently read leaves first, and the size never passes the limit", () => {
    clearMarkdownCache();
    const first = parseMarkdownCached("kept-first", {});
    for (let i = 0; i < MARKDOWN_CACHE_MAX - 1; i++) parseMarkdownCached(`fill ${i}`, {});
    expect(markdownCacheStats().size).toBe(MARKDOWN_CACHE_MAX);
    // Read again: the newest now; the next one in leaves `fill 0` out, never it.
    expect(parseMarkdownCached("kept-first", {})).toBe(first);
    parseMarkdownCached("one more", {});
    expect(markdownCacheStats().size).toBe(MARKDOWN_CACHE_MAX);
    expect(parseMarkdownCached("kept-first", {})).toBe(first);
    const before = markdownCacheStats().size;
    const again = parseMarkdownCached("fill 0", {});
    expect(markdownCacheStats().size).toBe(before);
    expect(again).toEqual(parseMarkdown("fill 0", {}));
    clearMarkdownCache();
  });
});

// I9: the first screen's classes are in the critical stylesheet, and no conversation fades in from black.

function filesUnder(dir: string, ext: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path, ext));
    else if (path.endsWith(ext)) out.push(path);
  }
  return out;
}

describe("I9: critical CSS and no black-out fades", () => {
  const css = [...filesUnder(SRC, ".css"), ...filesUnder(UI_SRC, ".css")].map((f) => readFileSync(f, "utf8"));

  test("PROVED over every class of the lab's DM, cards, stamps, faces and wallet in the stylesheets: critical", () => {
    const families = ["lab-head", "dm-who", "vd-callcard", "ac-msg__stamp", "vd-voice", "lab-rail-wallet", "ac-bot"];
    for (const f of families) expect(CRITICAL_FAMILIES).toContain(f);
    const classes = new Set<string>();
    for (const text of css)
      for (const m of text.matchAll(
        /\.((?:lab-head|dm-who|vd-callcard|ac-msg__stamp|vd-voice|lab-rail-wallet|ac-bot)[A-Za-z0-9_-]*)/g,
      ))
        classes.add(m[1] as string);
    expect(classes.size).toBeGreaterThan(20);
    exhaust(classes, (cls) => {
      expect({ cls, critical: isCriticalClass(cls) }).toEqual({ cls, critical: true });
      expect(isCriticalSelector(`.${cls}`)).toBe(true);
    });
    // A family never takes in a class that only starts with its letters.
    expect(isCriticalClass("ac-botanic")).toBe(false);
    expect(isCriticalClass("lab-headline")).toBe(false);
    expect(isCriticalSelector(".video-review-modal")).toBe(false);
  });

  test("PROVED over every rule that runs the page's entrance: none applies to a conversation, and no messages fade", () => {
    let entrances = 0;
    for (const text of css)
      for (const m of text.matchAll(/([^{}]+)\{[^{}]*animation:\s*(?:vd-)?page-in\b[^{}]*\}/g)) {
        const selector = (m[1] as string).trim();
        if (!selector.includes(".shell__main")) continue;
        entrances++;
        expect({ selector, spares: /:not\([^)]*\.shell__main--chat/.test(selector) }).toEqual({
          selector,
          spares: true,
        });
      }
    expect(entrances).toBeGreaterThanOrEqual(2);
    for (const text of css) expect(text).not.toMatch(/\.channel__messages\[data-fresh\]/);
  });
});

// I10: nothing points at what was removed, and every import of the app resolves.

describe("I10: no broken imports, missing words or dead route states", () => {
  const sources = filesUnder(SRC, ".ts").concat(filesUnder(SRC, ".tsx"));

  test("PROVED over every file of the app: no name of a removed module or state", () => {
    const gone =
      /ChannelFastView|LabHomeFastView|useFastMessages|channelPageState|labHomeState|"channel-fast"|"home-fast"/;
    const files = [...sources, join(WEB, "vite.config.ts"), ...filesUnder(join(WEB, "test"), ".tsx")];
    for (const f of files) expect({ f, mentions: gone.test(readFileSync(f, "utf8")) }).toEqual({ f, mentions: false });
  });

  test("PROVED over every relative and `@/` import of the app: the file exists", () => {
    const exists = (base: string) =>
      ["", ".ts", ".tsx", ".js", "/index.ts", "/index.tsx"].some((ext) => {
        try {
          return statSync(base + ext).isFile();
        } catch {
          return false;
        }
      });
    let checked = 0;
    for (const f of sources) {
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*"((?:\.{1,2}|@)\/[^"?]+)(?:\?[^"]*)?"/g)) {
        const spec = m[1] as string;
        if (/\.(css|svg|png|webp|woff2|json|html|wasm|txt)$/.test(spec)) continue;
        const base = spec.startsWith("@/") ? join(SRC, spec.slice(2)) : resolve(dirname(f), spec);
        expect({ f, spec, resolves: exists(base) }).toEqual({ f, spec, resolves: true });
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("PROVED over every literal key the changed screens say: present in pt-BR", () => {
    const changed = [
      "components/lab/LabShell.tsx",
      "pages/ChannelPage.tsx",
      "routes/org.$orgId.c.$channelId.tsx",
      "routes/org.$orgId.home.tsx",
      "routes/org.$orgId.tsx",
      "components/PhoneNotices.tsx",
      "components/PlacesTabBar.tsx",
    ];
    const lookup = (key: string) =>
      key
        .split(".")
        .reduce<unknown>(
          (node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined),
          ptBR,
        );
    let checked = 0;
    for (const file of changed) {
      const text = readFileSync(join(SRC, file), "utf8");
      for (const m of text.matchAll(/\bt\("([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)"/g)) {
        const key = m[1] as string;
        const value = lookup(key) ?? lookup(`${key}_one`) ?? lookup(`${key}_other`);
        expect({ file, key, found: value !== undefined }).toEqual({ file, key, found: true });
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });
});
