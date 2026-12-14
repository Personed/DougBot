import { describe, expect, test } from "bun:test";
import {
  array,
  bool,
  forAll,
  type Gen,
  gen,
  int,
  map,
  oneOf,
  pick,
  record,
  string,
  tuple,
} from "@talos/ui/testing/property";
import { dehydrate, type Query, QueryClient } from "@tanstack/react-query";
import { ME_HASH } from "../src/api/keys";
import { MISSIONS_WAITING_COUNT } from "../src/api/mission-keys";
import {
  createSnapshot,
  pickSnapshotQueries,
  readSnapshot,
  SNAPSHOT_CHATS,
  SNAPSHOT_MAX_AGE_MS,
  SNAPSHOT_VERSION,
  type SnapshotStorage,
  trimMessages,
} from "../src/api/snapshot";
import type { ActiveRun, AgentGroup, DmRead, Message, OrgSummary, ReactionCount, SidebarView } from "../src/api/types";
import { webmailOf } from "../src/lib/auth-text";
import { channelOptions, splitChannelRefs } from "../src/lib/channel-refs";
import { formatClock, formatTime, formatUsd, shortTarget, uses12h } from "../src/lib/format";
import { GROUP_FACES, groupFaces } from "../src/lib/group-faces";
import { landingFor, safeRedirect, settingUp, webUrl } from "../src/lib/guards";
import { byTime, upsertMessage } from "../src/lib/message-order";
import { setMyReaction } from "../src/lib/reactions";
import { seenMessageId } from "../src/lib/seen";
import {
  dayOnePins,
  type PinKind,
  repinAgent,
  SIDEBAR_PIN_LIMIT,
  SIDEBAR_VIEW_DEFAULT,
  splitPinned,
  togglePin,
  unpinAgents,
} from "../src/lib/sidebar-view";
import { holdsText } from "../src/lib/text";
import { lastPostedId, withLocalCopies } from "../src/lib/timeline";
import { titledWithUnread } from "../src/lib/unread";
import { type LiveDraft, type LiveRun, nextDraft, reconcileRuns, type StreamsState } from "../src/realtime/streams";

// Past fixes of the chat, boot, sidebar and directory logic, each turned into the property its bug broke. Every
// property runs RUNS inputs from the kit's default seed (`PROPERTY_SEED` replays a failure) and is named after the
// commit that fixed it.

const RUNS = 200;
const holds = <T>(g: Gen<T>, prop: (value: T) => unknown) => expect(forAll(g, prop, { runs: RUNS })).toBe(RUNS);

const word = (min = 1, max = 8, alphabet = "abcdefgh") => string({ min, max, alphabet });
const iso = (minute: number) => new Date(Date.UTC(2026, 10, 1) + minute * 60_000).toISOString();
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** Some of `pool`, each at most once, in a random order (shrinks by dropping one). */
const someOf = (pool: readonly string[], max = pool.length): Gen<string[]> =>
  gen(
    (rand) => {
      const out = pool.filter(() => rand() < 0.5);
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const t = out[i] as string;
        out[i] = out[j] as string;
        out[j] = t;
      }
      return out.slice(0, max);
    },
    function* (list) {
      for (let i = 0; i < list.length; i++) yield [...list.slice(0, i), ...list.slice(i + 1)];
    },
  );

const msg = (id: string, over: Partial<Message> = {}): Message => ({
  id,
  channelId: "c1",
  threadId: null,
  author: { type: "person", id: "u1" },
  body: id,
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {},
  createdAt: iso(0),
  ...over,
});

const user = { id: "me", name: "Eu", email: "eu@example.com", image: null };

describe("sidebar pins", () => {
  const agentRow = record({ mine: bool, grouped: bool, active: int(-1, 3) });
  const dayOne = (rows: { mine: boolean; grouped: boolean; active: number }[]) => {
    const agents = rows.map((r, i) => ({ id: `a${i}`, name: `A${i}`, ownerUserId: r.mine ? "me" : "you" }));
    const groups: AgentGroup[] = [
      { id: "g1", name: "Setor", agentIds: rows.flatMap((r, i) => (r.grouped ? [`a${i}`] : [])) },
    ];
    const lastActive = new Map<string, string>(
      rows.flatMap((r, i): [string, string][] => (r.active >= 0 ? [[`a${i}`, iso(r.active)]] : [])),
    );
    return dayOnePins(agents, "me", lastActive, groups);
  };

  test("d233d0619f: day-one pins took an agent out of its group (only my ungrouped agents, at most the limit)", () => {
    // Before the fix a grouped agent of mine was pinned on top, leaving its group whenever its agents talked.
    holds(array(agentRow, { max: 12 }), (rows) => {
      const pins = dayOne(rows);
      const eligible = rows.flatMap((r, i) => (r.mine && !r.grouped ? [`a${i}`] : []));
      expect(pins.every((id) => eligible.includes(id))).toBe(true);
      expect(pins).toHaveLength(Math.min(SIDEBAR_PIN_LIMIT, eligible.length));
      expect(new Set(pins).size).toBe(pins.length);
    });
  });

  test("865b07a0ae: day-one pins broke ties out of the workspace's order", () => {
    // Before the fix agents never talked to (or talked to at the same time) came in another order than the list's.
    holds(array(agentRow, { max: 12 }), (rows) => {
      const expected = rows
        .map((r, i) => ({ ...r, i }))
        .filter((r) => r.mine && !r.grouped)
        .sort((a, b) => b.active - a.active || a.i - b.i)
        .slice(0, SIDEBAR_PIN_LIMIT)
        .map((r) => `a${r.i}`);
      expect(dayOne(rows)).toEqual(expected);
    });
  });

  const POOL = ["p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7"];
  const KINDS = ["agents", "channels", "people"] as const satisfies readonly PinKind[];
  const pinsGen = map(tuple(someOf(POOL, 5), someOf(POOL, 5), someOf(POOL, 5)), ([agents, channels, people]) => ({
    agents,
    channels,
    people,
  }));

  test("f14b6245ea: pinning didn't work (a new pin goes first, a second press takes it back, the limit holds)", () => {
    // Before the fix a pin landed out of place or not at all, and pressing again didn't give back the same pins.
    holds(tuple(pinsGen, pick(KINDS), pick(POOL)), ([pins, kind, id]) => {
      const list = pins[kind];
      const next = togglePin(pins, kind, id);
      if (!list.includes(id) && list.length >= SIDEBAR_PIN_LIMIT) {
        expect(next).toBeNull();
        return;
      }
      if (!next) throw new Error("a pin under the limit was refused");
      expect(next[kind]).toEqual(list.includes(id) ? list.filter((x) => x !== id) : [id, ...list]);
      expect(next[kind].length).toBeLessThanOrEqual(SIDEBAR_PIN_LIMIT);
      for (const other of KINDS) if (other !== kind) expect(next[other]).toBe(pins[other]);
      const back = togglePin(next, kind, id);
      expect(back?.[kind]).toEqual(list.includes(id) ? [id, ...list.filter((x) => x !== id)] : list);
    });
  });

  test("f14b6245ea: a setor lost its pinned agents (pinned rows and the rest are a partition, pins in their order)", () => {
    // Before the fix a pinned agent was taken out of its setor's rows: here no row is lost nor shown twice.
    holds(tuple(someOf(POOL), someOf(POOL, 5)), ([itemIds, pins]) => {
      const items = itemIds.map((id) => ({ id }));
      const { top, rest } = splitPinned(items, pins, (i) => i.id);
      for (const item of items) expect([...top, ...rest].filter((x) => x === item)).toHaveLength(1);
      expect(top.length + rest.length).toBe(items.length);
      expect(top.map((i) => i.id)).toEqual(pins.filter((id) => itemIds.includes(id)));
      expect(rest.map((i) => i.id)).toEqual(itemIds.filter((id) => !pins.includes(id)));
    });
  });

  test("16a4f8bfff: an agent dragged into a setor stayed pinned on top (unpin, then undo, gives back the pins)", () => {
    // Before the fix the move kept the pin, so the agent showed on top instead of in the setor it was put in.
    holds(tuple(someOf(POOL, 5), int(0, 4)), ([agents, n]) => {
      const view: SidebarView = { ...SIDEBAR_VIEW_DEFAULT, pins: { agents, channels: [], people: [] } };
      if (agents.length === 0) {
        expect(unpinAgents(view, ["p0"])).toBeNull();
        return;
      }
      const at = n % agents.length;
      const id = agents[at] as string;
      const unpinned = unpinAgents(view, [id]);
      if (!unpinned) throw new Error("a pinned agent wasn't unpinned");
      expect(unpinned.pins?.agents.includes(id)).toBe(false);
      expect(unpinAgents(unpinned, [id])).toBeNull();
      expect(repinAgent(unpinned, id, at).pins?.agents).toEqual(agents);
    });
  });
});

describe("unread and seen", () => {
  /** The tab's title through page changes and new totals, as the app's title watcher applies `titledWithUnread`. */
  const titleSteps = (ownCounts: Gen<number>) =>
    array(
      oneOf<{ kind: "count"; total: number } | { kind: "page"; title: string }>(
        map(oneOf(int(0, 4), int(95, 150)), (total) => ({ kind: "count" as const, total })),
        map(word(1, 6), (w) => ({ kind: "page" as const, title: w })),
        map(ownCounts, (n) => ({ kind: "page" as const, title: `(${n}) Notificações` })),
      ),
      { min: 1, max: 12 },
    );
  const titleKeepsItsCount = (steps: ({ kind: "count"; total: number } | { kind: "page"; title: string })[]) => {
    let page = "TALOS";
    let shown = page;
    let mine = "";
    let written: string | undefined;
    let total = 0;
    for (const s of steps) {
      if (s.kind === "page") {
        page = s.title;
        shown = s.title;
      } else total = s.total;
      const next = titledWithUnread(shown, total, mine, written);
      shown = next.title;
      mine = next.prefix;
      written = next.title;
      expect(/^\(\d+\+?\) \(\d+\+?\) /.test(shown)).toBe(false);
      const own = /^\(\d+\+?\) /.test(page);
      expect(shown).toBe(own || total === 0 ? page : `(${total > 99 ? "99+" : total}) ${page}`);
    }
  };

  test("2a3d8cabd0: the tab title took a page's own count off and stacked counts", () => {
    // Before the fix any "(n) " came off the title, so the Notifications page lost its own count to ours.
    // Its own counts here are never ours (5 to 9 against 0 to 4 and 95+): the case where they match is below.
    holds(titleSteps(int(5, 9)), titleKeepsItsCount);
  });

  // Found latent by this property, then fixed: a page whose own count equals the prefix written last lost it to ours.
  // Shrunk counterexample (seed 0x5eed, run 75): [{count 4}, {page "(4) Notificações"}, {count 135}] gave
  // "(99+) Notificações" for "(4) Notificações". `titledWithUnread` now takes the whole title written last.
  test("2a3d8cabd0 (found latent, fixed): a page's own count equal to our last prefix stays the page's", () => {
    holds(titleSteps(int(1, 4)), titleKeepsItsCount);
  });

  test("5794052cff: my own read showed Seen in a DM", () => {
    // Before the fix a read of mine (folded in by the live events) counted as the other person's.
    const message = record({ mine: bool, at: int(0, 50), local: bool });
    const read = record({ who: pick(["me", "bia", "ana"] as const), at: int(0, 60) });
    holds(tuple(array(message, { max: 6 }), array(read, { max: 5 })), ([rows, readRows]) => {
      const messages = [...rows]
        .sort((a, b) => a.at - b.at)
        .map((r, i) => ({
          id: `m${i}`,
          createdAt: iso(r.at),
          author: { type: "person", id: r.mine ? "me" : "bia" },
          ...(r.local ? { local: "pending" } : {}),
        }));
      const reads: DmRead[] = readRows.map((r) => ({ userId: r.who, lastReadAt: iso(r.at) }));
      const others = reads.filter((r) => r.userId !== "me");
      expect(seenMessageId(messages, "me", reads)).toBe(seenMessageId(messages, "me", others));
      if (others.length === 0) expect(seenMessageId(messages, "me", reads)).toBeNull();
    });
  });

  test("920333e55f: a reaction didn't show at once nor go back when refused (the last press wins, counts add up)", () => {
    // Before the fix an optimistic reaction and its undo left the list off from what the server would answer.
    const REACTIONS = ["👍", "🎉", "❤️", "👀"];
    const entry = record({ on: bool, users: someOf(["u1", "u2", "me"]), agents: someOf(["a1", "a2"]) });
    const listGen = map(array(entry, { min: 4, max: 4 }), (rows) =>
      rows.flatMap((r, i): ReactionCount[] =>
        r.on && r.users.length + r.agents.length > 0
          ? [
              {
                reaction: REACTIONS[i] as string,
                count: r.users.length + r.agents.length,
                userIds: r.users,
                agentIds: r.agents,
              },
            ]
          : [],
      ),
    );
    const normal = (list: ReactionCount[]) =>
      list
        .map((e) => ({
          reaction: e.reaction,
          count: e.count,
          users: [...e.userIds].sort(),
          agents: [...(e.agentIds ?? [])].sort(),
        }))
        .sort((a, b) => (a.reaction < b.reaction ? -1 : 1));
    holds(tuple(listGen, pick(REACTIONS), array(bool, { min: 1, max: 6 })), ([list, reaction, presses]) => {
      let now = list;
      for (const on of presses) {
        now = setMyReaction(now, reaction, "me", on);
        for (const e of now) {
          expect(e.count).toBe(e.userIds.length + (e.agentIds?.length ?? 0));
          expect(e.count).toBeGreaterThan(0);
        }
      }
      const last = presses.at(-1) as boolean;
      expect(normal(now)).toEqual(normal(setMyReaction(list, reaction, "me", last)));
      expect(Boolean(now.find((e) => e.reaction === reaction)?.userIds.includes("me"))).toBe(last);
    });
  });
});

describe("streamed words", () => {
  test("cea9264af2: holdsText found a short lead inside a longer word", () => {
    // Before the fix "Ok" was held by "Okay" (a plain `includes`), so a new sentence passed for the one shown.
    holds(tuple(word(1, 12), word(1, 8), word(0, 5, "klmnop")), ([lead, more, other]) => {
      expect(holdsText(`${lead}${more}`, lead)).toBe(false);
      expect(holdsText(`${other} ${lead}${more}.`, lead)).toBe(false);
      expect(holdsText(`${other} ${lead} ${more}`, lead)).toBe(true);
    });
  });

  test("261d4a2bf6: a long piece cut mid-word wasn't found in the reply it came from", () => {
    // Before the fix only whole words matched, and a stream's cuts fall mid-word: the reply started over mid-word.
    holds(
      tuple(array(word(4, 8), { min: 10, max: 16 }), int(0, 200), int(40, 70), bool),
      ([words, start, length, broken]) => {
        const whole = words.join(" ");
        if (whole.length < length + 1) return;
        const at = start % (whole.length - length);
        const piece = whole.slice(at, at + length + 1);
        if (piece.trim().replace(/\s+/g, " ").length < 40) return;
        expect(holdsText(broken ? whole.replace(/ /g, "\n  ") : whole, piece)).toBe(true);
      },
    );
  });

  test("b8496005a3 + ed2bd66af0: a stream that missed a piece glued text or dropped the words already read", () => {
    // Before the fixes a missed delta glued the next piece at the wrong place, or reset what was shown to nothing.
    const chunk = record({ text: string({ min: 1, max: 6, alphabet: "ab c." }), dropped: bool, newKey: bool });
    holds(array(chunk, { min: 1, max: 20 }), (chunks) => {
      let draft: LiveDraft | undefined;
      let key = "k0";
      let truth = "";
      let keys = 0;
      for (const c of chunks) {
        if (c.newKey) {
          key = `k${++keys}`;
          truth = "";
        }
        const event = { key, at: truth.length, text: c.text };
        truth += c.text;
        if (c.dropped) continue;
        const held = draft?.key === key ? draft.text : "";
        draft = nextDraft(draft, event);
        if (draft?.key !== key) throw new Error("a new stretch kept the old one's draft");
        expect(truth.startsWith(draft.text)).toBe(true);
        expect(draft.text.length).toBeGreaterThanOrEqual(held.length);
      }
    });
  });
});

describe("formats and links", () => {
  test("a2c7354a88: a step's target lost a host written without its scheme, and cut words like a/b", () => {
    // Before the fix any text with a slash became its last part: "acme.com/x" read "x", "10/31" read "31".
    holds(
      tuple(word(1, 6), word(1, 6), word(2, 6), pick(["com", "io", "dev", "com.br"]), array(word(1, 5), { max: 3 })),
      ([a, b, label, tld, path]) => {
        expect(shortTarget(`${a}/${b}`)).toBe(`${a}/${b}`);
        const host = `${label}.${tld}`;
        expect(shortTarget(path.length ? [host, ...path].join("/") : `${host}/`)).toBe(host);
        expect(shortTarget(`/${[...path, `${b}.ts`].join("/")}`)).toBe(`${b}.ts`);
      },
    );
  });

  test("2c8e53a91a: a tiny spend read as zero dollars", () => {
    // Before the fix 0.00003 formatted with two decimals as "$0.00".
    holds(
      tuple(pick(["en-US", "pt-BR", "de-DE", "fr-FR", "ja-JP", "es-ES", "it-IT"]), int(1, 9999), int(4, 12)),
      ([locale, m, e]) => {
        expect(/[1-9]/.test(formatUsd(locale, m * 10 ** -e))).toBe(true);
      },
    );
  });

  const CLOCK_LOCALES = ["en-US", "ko-KR", "hi-IN", "es-MX", "ar-EG", "en-AU", "zh-TW", "pt-BR", "ja-JP", "fr-CA"];

  test("92e6f527cc: the gutter's clock carried its day period (8:39 PM broke the line)", () => {
    // Before the fix the gutter showed the whole time, day period included, which wrapped in a narrow column.
    holds(tuple(pick(CLOCK_LOCALES), int(0, 365 * 24 * 60)), ([locale, minute]) => {
      const at = iso(minute);
      const clock = formatClock(locale, at);
      const periods = new Intl.DateTimeFormat(locale, { hour: "numeric", hour12: true })
        .formatToParts(new Date(at))
        .filter((p) => p.type === "dayPeriod")
        .map((p) => p.value.trim())
        .filter(Boolean);
      for (const p of periods) expect(clock.includes(p)).toBe(false);
      expect(formatTime(locale, at).includes(clock)).toBe(true);
      expect(clock).toBe(clock.trim());
    });
  });

  test("2e0f7f93a2: 12-hour times had a leading zero (08:39 PM)", () => {
    // Before the fix every locale got the 2-digit hour.
    holds(
      tuple(pick(["en-US", "hi-IN", "es-MX", "en-AU", "ko-KR", "pt-BR", "de-DE", "en-GB", "ja-JP"]), int(0, 1439)),
      ([locale, minute]) => {
        const hour = formatTime(locale, iso(minute)).match(/\d+/)?.[0] ?? "";
        if (uses12h(locale)) expect(hour.startsWith("0")).toBe(false);
        else expect(hour).toHaveLength(2);
      },
    );
  });

  test("557ae98deb: @hotmail.com.br and @outlook.com.br didn't open Outlook", () => {
    // Before the fix only the .com domains were known, so a Brazilian Microsoft address had no webmail button.
    const DOMAINS = ["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.com.br", "hotmail.com.br"];
    holds(
      tuple(word(1, 8), pick(DOMAINS), array(bool, { min: 16, max: 16 }), pick(["", " ", "  ", "\t"])),
      ([name, domain, upper, pad]) => {
        const cased = [...`${name}@${domain}`].map((c, i) => (upper[i % 16] ? c.toUpperCase() : c)).join("");
        expect(webmailOf(`${pad}${cased}${pad}`)?.name).toBe("Outlook");
      },
    );
  });

  test("f51cbfdd89: #123 (an issue number) linked a channel named with digits", () => {
    // Before the fix any `#name` was a channel reference, digits only included, so "PR #123" linked a channel.
    holds(string({ max: 40, alphabet: "ab Z09#-_&/.\n" }), (text) => {
      const parts = splitChannelRefs(text);
      expect(parts.map((p) => p.text).join("")).toBe(text);
      for (const p of parts) {
        if (p.name === undefined) continue;
        expect(/[a-z]/.test(p.name)).toBe(true);
        expect(p.text.toLowerCase()).toBe(`#${p.name}`);
      }
    });
    holds(tuple(int(0, 99_999), pick(["PR ", "agentes.chat", "issue ", "(", ""])), ([n, lead]) => {
      expect(splitChannelRefs(`${lead}#${n}`).some((p) => p.name !== undefined)).toBe(false);
    });
    const name = oneOf(
      map(int(0, 9999), String),
      word(1, 6, "abc"),
      map(tuple(word(1, 3, "abc"), int(0, 99)), ([w, n]) => `${w}${n}`),
    );
    holds(tuple(array(name, { max: 12 }), pick(["", "1", "2", "a", "b", "12"])), ([names, query]) => {
      const channels = names.map((n, i) => ({ name: n, isMember: i % 2 === 0 }));
      for (const c of channelOptions(query, channels)) expect(/[a-z]/.test(c.name)).toBe(true);
    });
  });

  test("bb72244c84: a redirect left the site (a tab or newline the browser drops made //evil.com)", () => {
    // Before the fix `/\t/evil.com` passed as a path, and the browser, dropping the tab, went to evil.com.
    holds(string({ max: 24, alphabet: "/\\\t\n\r%25fCx.:?#@e" }), (raw) => {
      for (const value of [raw, `/${raw}`]) {
        const out = safeRedirect(value);
        if (out === undefined) continue;
        const read = out.replace(/[\t\n\r]/g, "");
        expect(new URL(read, "https://x.invalid").origin).toBe("https://x.invalid");
        expect(read.startsWith("/")).toBe(true);
        expect(read.startsWith("//")).toBe(false);
        expect(read.includes("\\")).toBe(false);
      }
    });
    const scheme = pick(["http:", "https:", "HTTPS:", "javascript:", "data:", "mailto:", "ftp:", "file:", "vbscript:"]);
    holds(tuple(scheme, pick(["//", "", "///"]), string({ max: 12, alphabet: "abc.:/@%0" })), ([s, slashes, rest]) => {
      const value = `${s}${slashes}${rest}`;
      const out = webUrl(value);
      if (out !== undefined) expect(["http:", "https:"]).toContain(new URL(out).protocol);
      if (/^(javascript|data|vbscript|file):/i.test(value)) expect(out).toBeUndefined();
    });
  });
});

describe("boot and the device snapshot", () => {
  const onboarding = { step: "ai", generalChannelId: "c1" } as unknown as OrgSummary["onboarding"];

  test("f51aa25d3c: / opened a workspace still being set up instead of its onboarding", () => {
    // Before the fix the landing took the last workspace whatever its state, skipping the mandatory onboarding.
    const orgRow = record({ role: pick(["owner", "member"] as const), settingUp: bool });
    holds(tuple(array(orgRow, { max: 5 }), int(-1, 5)), ([rows, last]) => {
      const organizations: OrgSummary[] = rows.map((r, i) => ({
        id: `o${i}`,
        name: `Org ${i}`,
        role: r.role,
        ...(r.settingUp ? { onboarding } : {}),
      }));
      const lastId = last >= 0 ? `o${last}` : null;
      const landing = landingFor({ user, organizations }, lastId);
      const ready = organizations.filter((o) => !settingUp(o));
      if ("to" in landing) {
        expect(ready).toHaveLength(0);
        return;
      }
      expect(ready.some((o) => o.id === landing.orgId)).toBe(true);
      if (ready.some((o) => o.id === lastId)) expect(landing.orgId).toBe(lastId as string);
    });
  });

  test("036efaf816 + 6b59e5611a: the snapshot of an account waiting for deletion opened the app", () => {
    // Before the fixes the saved copy showed the workspace to an account that had to stay on its waiting screen.
    const now = Date.UTC(2026, 11, 7);
    holds(
      record({
        deletion: bool,
        age: int(0, 2 * SNAPSHOT_MAX_AGE_MS),
        version: pick([SNAPSHOT_VERSION, SNAPSHOT_VERSION + 1]),
      }),
      (r) => {
        const me = {
          user: { ...user, ...(r.deletion ? { deletion: { dueAt: null, requestedAt: iso(0) } } : {}) },
          organizations: [],
        };
        const raw = JSON.stringify({
          v: r.version,
          savedAt: now - r.age,
          owner: "me",
          state: {
            mutations: [],
            queries: [{ queryKey: ["me"], queryHash: ME_HASH, state: { data: me, status: "success" } }],
          },
        });
        const opens = !r.deletion && r.version === SNAPSHOT_VERSION && r.age <= SNAPSHOT_MAX_AGE_MS;
        expect(readSnapshot(raw, now) !== null).toBe(opens);
      },
    );
  });

  const memory = (): SnapshotStorage => ({
    read: async () => null,
    write: async () => {},
    remove: async () => {},
  });

  test("bc7cf538e5: a reload showed the snapshot without asking the server again", () => {
    // Before the fix restored queries kept their saved ages, so a fresh-looking copy sat behind `staleTime`.
    const KEYS: unknown[][] = [
      ["me"],
      ["org", "o1", "channels"],
      ["org", "o1", "agents"],
      ["org", "o1", "channel", "c1", "messages"],
      ["org", "o1", "overview"],
      ["org", "o1", "dms"],
    ];
    holds(array(tuple(int(0, KEYS.length - 1), int(0, 1000)), { min: 1, max: 6 }), (entries) => {
      const source = new QueryClient();
      const target = new QueryClient();
      try {
        for (const [k, n] of entries) source.setQueryData(KEYS[k] as unknown[], { n });
        createSnapshot(target, memory()).restoreSaved({
          v: SNAPSHOT_VERSION,
          savedAt: Date.now(),
          owner: "me",
          state: dehydrate(source),
        });
        const restored = target.getQueryCache().getAll();
        expect(restored).toHaveLength(source.getQueryCache().getAll().length);
        for (const q of restored) {
          expect(q.state.isInvalidated).toBe(true);
          expect(q.state.data).toEqual(source.getQueryData(q.queryKey));
        }
      } finally {
        source.clear();
        target.clear();
      }
    });
  });

  test("bf67f9b2ee: the snapshot left out the counts that list a tool (Aprovações jumped in on load)", () => {
    // Before the fix the overview and the waiting count weren't kept, so the rail changed once the server answered.
    const query = (queryKey: unknown[], dataUpdatedAt = 1, data: unknown = { ok: true }, status = "success") =>
      ({ queryKey, queryHash: JSON.stringify(queryKey), state: { status, data, dataUpdatedAt } }) as unknown as Query;
    const chat = record({
      chat: int(0, 14),
      at: int(0, 10_000),
      part: pick(["messages", "roster", "members"] as const),
    });
    holds(array(chat, { max: 30 }), (chats) => {
      const overview = query(["org", "o1", "overview"]);
      const waiting = query(["org", "o1", "missions", "list", JSON.stringify(MISSIONS_WAITING_COUNT)]);
      const otherMissions = query(["org", "o1", "missions", "list", JSON.stringify({ status: "open" })]);
      const unlisted = query(["org", "o1", "issues"]);
      const failed = query(["org", "o1", "overview"], 1, null, "error");
      const parts = chats.map((c) =>
        query(["org", "o1", "channel", `c${c.chat}`, c.part], c.at, c.part === "messages" ? [] : { ok: true }),
      );
      const kept = new Set(pickSnapshotQueries([overview, waiting, otherMissions, unlisted, failed, ...parts]));
      expect(kept.has(overview)).toBe(true);
      expect(kept.has(waiting)).toBe(true);
      expect(kept.has(otherMissions)).toBe(false);
      expect(kept.has(unlisted)).toBe(false);
      expect(kept.has(failed)).toBe(false);
      const keptChats = new Set([...kept].flatMap((q) => (q.queryKey[2] === "channel" ? [q.queryKey[3]] : [])));
      expect(keptChats.size).toBeLessThanOrEqual(SNAPSHOT_CHATS);
      const read = chats.filter((c) => c.part === "messages");
      const newest = Math.max(...read.map((c) => c.at));
      if (read.length) expect(read.some((c) => c.at === newest && keptChats.has(`c${c.chat}`))).toBe(true);
    });
  });
});

describe("the timeline", () => {
  test("3ca3d134e0: the snapshot kept messages still sending, and a read lost one that came live meanwhile", () => {
    // Before the fix a pending copy was saved (it stayed "enviando…" for good) and a read made before a live
    // message was written replaced the list without it.
    const local = pick([null, "pending", "failed"] as const);
    holds(tuple(array(local, { max: 40 }), int(1, 30)), ([locals, max]) => {
      const list = locals.map((l, i) => msg(`m${String(i).padStart(3, "0")}`, l ? { local: l } : {}));
      const server = list.filter((m) => !m.local);
      expect(trimMessages(list, max)).toEqual(server.slice(Math.max(0, server.length - max)));
    });
    holds(
      record({
        start: int(0, 5),
        live: int(0, 4),
        readHas: array(bool, { min: 4, max: 4 }),
        pending: int(0, 3),
        written: array(bool, { min: 3, max: 3 }),
      }),
      (r) => {
        const start = range(r.start).map((i) => msg(`s${i}`, { createdAt: iso(i) }));
        const live = range(r.live).map((i) => msg(`l${i}`, { createdAt: iso(10 + i) }));
        const pending = range(r.pending).map((i) =>
          msg(`local-${i}`, { clientId: `k${i}`, local: "pending", createdAt: iso(20 + i) }),
        );
        const read = [
          ...start,
          ...live.filter((_, i) => r.readHas[i]),
          ...pending
            .filter((_, i) => r.written[i])
            .map((p) => msg(`srv-${p.clientId}`, { clientId: p.clientId ?? null, createdAt: p.createdAt })),
        ];
        const out = withLocalCopies(read, [...start, ...live, ...pending], () => false, start);
        const ids = out.map((m) => m.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const m of live) expect(ids).toContain(m.id);
        pending.forEach((p, i) => {
          expect(ids.includes(p.id)).toBe(!r.written[i]);
        });
      },
    );
  });

  test("4483beeb60: my message moved after a send (pending sorts after the server's, upsert is idempotent)", () => {
    // Before the fix a message on its way sorted by its own clock, above one the server had, and jumped when it landed.
    holds(array(record({ at: int(0, 20), pending: bool }), { max: 12 }), (rows) => {
      const list = rows.map((r, i) =>
        msg(`m${String(i).padStart(2, "0")}`, { createdAt: iso(r.at), ...(r.pending ? { local: "pending" } : {}) }),
      );
      const sorted = [...list].sort(byTime);
      const first = sorted.findIndex((m) => m.local === "pending");
      if (first >= 0) expect(sorted.slice(first).every((m) => m.local === "pending")).toBe(true);
      for (const m of list) expect(upsertMessage(upsertMessage(list, m), m)).toEqual(upsertMessage(list, m));
    });
  });

  test("aa649b3386: reading marked a conversation read up to the message placed last, not the one posted last", () => {
    // Before the fix the last message of the list was taken, which is not the newest when one was placed earlier.
    const id = oneOf(
      map(int(0, 0xffffff), (n) => n.toString(16).padStart(8, "0")),
      map(int(0, 99), (n) => `local-${n}`),
    );
    holds(tuple(array(id, { max: 12 }), int(0, 11)), ([ids, k]) => {
      const list = ids.map((i) => ({ id: i }));
      const posted = ids.filter((i) => !i.startsWith("local-"));
      const last = lastPostedId(list);
      if (posted.length === 0) {
        expect(last).toBeUndefined();
        return;
      }
      expect(last).toBe([...posted].sort().at(-1) as string);
      const turn = k % list.length;
      expect(lastPostedId([...list].reverse())).toBe(last as string);
      expect(lastPostedId([...list.slice(turn), ...list.slice(0, turn)])).toBe(last as string);
    });
  });
});

describe("live runs", () => {
  const live = (runId: string, over: Partial<LiveRun> = {}): LiveRun => ({
    runId,
    agentId: "ada",
    channelId: "c1",
    threadId: "t1",
    status: "running",
    ...over,
  });
  const active = (runId: string, over: Partial<ActiveRun> = {}): ActiveRun => ({
    runId,
    agentId: "ada",
    channelId: "c1",
    threadId: "t1",
    status: "running",
    ...over,
  });
  const STATUSES = ["queued", "running", "waiting_approval", "done", "failed"] as const;

  test("3ab838be8c: a late active-runs list brought a failed or canceled row back to life", () => {
    // Before the fix a list asked before the stop revived the run, and a failed row was replaced by "pensando…".
    const row = record({
      failed: bool,
      listed: bool,
      listedStatus: pick(STATUSES),
      stoppedLate: int(0, 2000),
      lastEvent: int(0, 2000),
    });
    holds(tuple(array(row, { max: 5 }), int(1000, 2000), int(0, 500)), ([rows, askedAt, wait]) => {
      const now = askedAt + wait;
      const failed = rows.flatMap((r, i) => (r.failed ? [`r${i}`] : []));
      const stopped = rows.flatMap((r, i) => (r.failed ? [] : [`r${i}`]));
      const state: StreamsState = {
        runs: Object.fromEntries(
          rows.flatMap((r, i) =>
            r.failed ? [[`r${i}`, live(`r${i}`, { status: "failed", lastEventAt: r.lastEvent })]] : [],
          ),
        ),
        // Heard to stop at or after the moment the list was asked for.
        finished: Object.fromEntries(rows.flatMap((r, i) => (r.failed ? [] : [[`r${i}`, askedAt + r.stoppedLate]]))),
      };
      const list = rows.flatMap((r, i) => (r.listed ? [active(`r${i}`, { status: r.listedStatus })] : []));
      const next = reconcileRuns(state, "c1", list, now, askedAt);
      for (const id of failed) expect(next.runs[id]?.status).toBe("failed");
      for (const id of stopped) {
        expect(next.runs[id]).toBeUndefined();
        expect(next.finished[id]).toBe(state.finished[id] as number);
      }
    });
  });

  test("f13a958345 + ca18384f02: coming back to a conversation moved 'thinking for …' back to the run's first start", () => {
    // Before the fixes the server's start replaced the row's own count (it jumped to minutes), and a row that heard
    // from its run since the server's moment lost its count too.
    holds(
      record({
        mine: int(0, 100_000),
        lastEvent: int(0, 300_000),
        workingMs: int(0, 300_000),
        askedAt: int(100_000, 300_000),
        wait: int(0, 5000),
        started: int(0, 300_000),
      }),
      (r) => {
        const now = r.askedAt + r.wait;
        const state: StreamsState = {
          runs: { r1: live("r1", { workingSince: r.mine, startedAt: r.mine, lastEventAt: r.lastEvent }) },
          finished: {},
        };
        const next = reconcileRuns(
          state,
          "c1",
          [active("r1", { workingMs: r.workingMs, startedAt: new Date(r.started).toISOString() })],
          now,
          r.askedAt,
        );
        const since = next.runs.r1?.workingSince;
        if (since === undefined) throw new Error("the row lost its count");
        expect(since).toBeGreaterThanOrEqual(r.mine);
        const served = Math.round((r.askedAt + now) / 2) - r.workingMs;
        if (r.lastEvent >= served) expect(since).toBe(r.mine);
      },
    );
  });
});

describe("group faces", () => {
  test("58e3542809: a group showed one face alone, or a person's initial", () => {
    // Before the fix a group with one agent (or none) showed that face or a person's letter, read as a 1:1 chat.
    type Member = { id: string; doug: boolean; type?: "agent" | "person" };
    const memberRow = record({ type: pick(["agent", "person", "none"] as const), doug: bool });
    holds(tuple(array(memberRow, { max: 8 }), bool, bool), ([rows, photo, withDoug]) => {
      const members: Member[] = rows.map((r, i) => ({
        id: `m${i}`,
        doug: r.doug,
        ...(r.type === "none" ? {} : { type: r.type }),
      }));
      const faces = groupFaces(members, { photo, ...(withDoug ? { isDoug: (m: Member) => m.doug } : {}) });
      const agents = members.filter((m) => m.type === undefined || m.type === "agent");
      expect(faces).toHaveLength(!photo && agents.length >= GROUP_FACES ? GROUP_FACES : 0);
      for (const f of faces) expect(f.type).not.toBe("person");
      if (withDoug && agents.filter((a) => !a.doug).length >= GROUP_FACES)
        expect(faces.some((f) => f.doug)).toBe(false);
    });
  });
});
