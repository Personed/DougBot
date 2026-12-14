import { describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, Me, Message } from "@talos/client";
import { keys } from "@talos/client";
import { settingUp } from "@talos/client/lib/guards";
import type { TimelineItem } from "@talos/client/lib/timeline";
import { array, bool, forAll, type Gen, int, mulberry32, pick, record, tuple } from "@talos/ui/testing/property";
import { QueryClient } from "@tanstack/react-query";
import { createElement, isValidElement, type ReactNode } from "react";
import { requireUserIn } from "@/app/guards";
import { anchorShift, type RowResize } from "@/chat/anchor";
import { blockRowByRun, nextSlots, type RunSlot, type SlotRun } from "@/chat/run-slots";
import { earlierKey, landedKey } from "@/chat/unseen";
import { renderInline } from "@/lib/markdown";

// Past fixes of the web chat (its scroll, live blocks, unread marks, inline Markdown and route guard), each turned
// into the property its bug broke. Every property runs RUNS inputs from the kit's default seed (`PROPERTY_SEED`
// replays a failure) and is named after the commit that fixed it.

const RUNS = 200;
const holds = <T>(g: Gen<T>, prop: (value: T) => unknown) => expect(forAll(g, prop, { runs: RUNS })).toBe(RUNS);

/** `forAll` for an async property (the kit's runs synchronously): same seed, sizes and shrinking by the generator. */
async function holdsAsync<T>(g: Gen<T>, prop: (value: T) => Promise<unknown>): Promise<void> {
  const seed = Number(Bun.env.PROPERTY_SEED) || 0x5eed;
  const rand = mulberry32(seed);
  const fails = async (value: T) => {
    try {
      return (await prop(value)) === false ? new Error("the property returned false") : null;
    } catch (error) {
      return error;
    }
  };
  for (let run = 0; run < RUNS; run++) {
    const value = g.make(rand, Math.max(1, Math.round((30 * (run + 1)) / RUNS)));
    let error = await fails(value);
    if (!error) continue;
    let smallest = value;
    let progress = true;
    let budget = 500;
    while (progress && budget > 0) {
      progress = false;
      for (const candidate of g.shrink(smallest)) {
        if (--budget <= 0) break;
        const again = await fails(candidate);
        if (again) {
          smallest = candidate;
          error = again;
          progress = true;
          break;
        }
      }
    }
    throw new Error(
      `Property failed (seed ${seed}, run ${run}).\nShrunk counterexample: ${JSON.stringify(smallest)}\n${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/** A permutation of `0..n-1` from a seed. */
const order = (n: number, seed: number) => {
  const rand = mulberry32(seed);
  const out = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = out[i] as number;
    out[i] = out[j] as number;
    out[j] = t;
  }
  return out;
};

const message = (key: string, over: Partial<Message> = {}): TimelineItem => ({
  kind: "message",
  key,
  grouped: false,
  message: {
    id: key,
    channelId: "c1",
    threadId: null,
    author: { type: "agent", id: "ada" },
    body: key,
    mentionedAgentIds: [],
    agentRunId: null,
    meta: {},
    createdAt: "2026-11-01T10:00:00.000Z",
    ...over,
  },
});

describe("scroll anchoring by hand", () => {
  /**
   * The list as laid out: consecutive rows, some of them redrawn at another height, scrolled to `permille` of its old
   * height. The shift that keeps what is on screen in place is the growth of every row that ended at or above the top
   * edge before it changed; a row crossing the edge, or below it, grows in place (the contract in `anchor.ts`).
   */
  const layout = (rows: { h: number; delta: number; changed: boolean }[], permille: number, seed: number) => {
    const scrollTop = Math.floor((rows.reduce((sum, r) => sum + r.h, 0) * permille) / 1000);
    let oldTop = 0;
    let newTop = 0;
    let expected = 0;
    const resized: RowResize[] = [];
    for (const r of rows) {
      const after = r.changed ? Math.max(0, r.h + r.delta) : r.h;
      if (r.changed) {
        resized.push({ top: newTop, before: r.h, after });
        if (oldTop + r.h <= scrollTop) expected += after - r.h;
      }
      oldTop += r.h;
      newTop += after;
    }
    // Any order, but rows at the same top (one folded to nothing) in the list's order, as the page gives them.
    const shuffled = order(resized.length, seed)
      .map((i) => ({ row: resized[i] as RowResize, i }))
      .sort((a, b) => a.row.top - b.row.top || a.i - b.i);
    const given = order(shuffled.length, seed + 1).map((i) => shuffled[i] as { row: RowResize; i: number });
    const ties = new Map<number, RowResize[]>();
    for (const x of shuffled) ties.set(x.row.top, [...(ties.get(x.row.top) ?? []), x.row]);
    const asGiven = given.map((x) => (ties.get(x.row.top) as RowResize[]).shift() as RowResize);
    return { shift: anchorShift(asGiven, scrollTop), expected, scrollTop };
  };
  const rows = (delta: Gen<number>) =>
    tuple(array(record({ h: int(1, 60), delta, changed: bool }), { min: 1, max: 12 }), int(0, 1000), int(0, 1e6));

  test("fe35d3a2b9: without scroll anchoring (Safari) the timeline jumped when rows above it were redrawn", () => {
    // Before the fix nothing moved the list by hand: a row above the edge that grew pushed what was read down.
    holds(rows(int(0, 40)), ([list, permille, seed]) => {
      const { shift, expected } = layout(list, permille, seed);
      expect(shift).toBe(expected);
    });
  });

  // Found latent by this property, then fixed: `anchorShift` placed a row's old end with only the growth of the rows it
  // counted, so a row crossing the edge that shrank made the rows below it look as if they had ended above the edge.
  // Shrunk counterexample (seed 0x5eed, run 9): rows [{h:2, delta:-2}, {h:1, delta:-1}] at scrollTop 1 gave a shift
  // of -1 for 0. Each row's old end now takes the growth of every changed row above it, counted or not.
  test("fe35d3a2b9 (found latent, fixed): a row crossing the edge that shrinks moves no row below it above", () => {
    holds(rows(int(-60, 40)), ([list, permille, seed]) => {
      const { shift, expected } = layout(list, permille, seed);
      expect(shift).toBe(expected);
    });
  });
});

describe("unread marks and the reply's place", () => {
  const timeline = record({
    rows: array(record({ run: int(-1, 3) }), { max: 12 }),
    runs: array(bool, { min: 4, max: 4 }),
    before: array(bool, { min: 12, max: 12 }),
  });

  test("aa649b3386 + 7f14c632ab: the reply that landed was looked for among rows already there", () => {
    // Before the fixes a reply placed above later rows (where its words first showed) was missed, or a row already
    // read was taken for the news.
    holds(timeline, ({ rows, runs, before }) => {
      const items = rows.map((r, i) => message(`k${i}`, { agentRunId: r.run >= 0 ? `run${r.run}` : null }));
      const lastByRun = new Map<string, string>();
      rows.forEach((r, i) => {
        if (r.run >= 0) lastByRun.set(`run${r.run}`, `k${i}`);
      });
      const runIds = new Set(runs.flatMap((on, i) => (on ? [`run${i}`] : [])));
      const had = new Set(items.flatMap((item, i) => (before[i] ? [item.key] : [])));
      const wanted = new Set([...runIds].flatMap((id) => lastByRun.get(id) ?? []));
      const first = items.find((i) => wanted.has(i.key) && !had.has(i.key))?.key ?? null;
      const landed = landedKey(items, lastByRun, runIds, had);
      expect(landed).toBe(first);
      if (landed !== null) expect(had.has(landed)).toBe(false);
    });
  });

  test("7f14c632ab: of two rows, the one higher up was not always the one picked", () => {
    // Before the fix the divider went to the row that came last in time, below one that landed higher up.
    const ref = pick(["k0", "k1", "k2", "k3", "k4", "k5", "gone", null] as const);
    holds(tuple(int(0, 6), ref, ref), ([n, a, b]) => {
      const items = Array.from({ length: n }, (_, i) => message(`k${i}`));
      const at = (k: string | null) => (k === null ? -1 : items.findIndex((i) => i.key === k));
      const picked = earlierKey(items, a, b);
      expect<(string | null)[]>([a, b]).toContain(picked);
      if (a !== null && b !== null && at(a) >= 0 && at(b) >= 0) expect(at(picked)).toBe(Math.min(at(a), at(b)));
      if (at(a) >= 0 || at(b) >= 0) expect(earlierKey(items, b, a)).toBe(picked);
    });
  });
});

describe("one block per run", () => {
  const RUN_POOL: SlotRun[] = [
    { runId: "r0", agentId: "ada" },
    { runId: "r1", agentId: "bia" },
    { runId: "r2", agentId: "ada" },
    { runId: "r3", agentId: "bia" },
    { runId: "pending:ada:t1", agentId: "ada", provisional: true },
    { runId: "pending:bia:t1", agentId: "bia", provisional: true },
  ];
  const step = record({
    live: array(bool, { min: 6, max: 6 }),
    landed: array(bool, { min: 6, max: 6 }),
    expected: array(bool, { min: 6, max: 6 }),
    dt: int(0, 3000),
  });

  /**
   * Live blocks through `steps`: each live run has exactly one block, keys are unique, and a run keeps its key while it
   * stays live. `freshGuesses`: a "pensando…" that shows again is a guess for a new message (its own thread), the
   * way the store names one after a run of that agent ended in the same thread more than a moment ago.
   */
  const blocksHold = (
    steps: { live: boolean[]; landed: boolean[]; expected: boolean[]; dt: number }[],
    freshGuesses: boolean,
  ) => {
    let slots: RunSlot[] = [];
    let now = 1000;
    let lastLive = new Map<string, string>();
    let wasLive: boolean[] = [];
    let thread = 0;
    const names = RUN_POOL.map((r) => r.runId);
    // As the page does: every key handed out stays taken (a landed message is drawn under its block's key).
    const handed = new Set<string>();
    const rowKeys = new Map<string, string>();
    for (const s of steps) {
      now += s.dt;
      if (freshGuesses)
        RUN_POOL.forEach((r, i) => {
          if (r.provisional && s.live[i] && !wasLive[i]) names[i] = `pending:${r.agentId}:t${++thread}`;
        });
      wasLive = s.live;
      const live = RUN_POOL.flatMap((r, i) => (s.live[i] ? [{ ...r, runId: names[i] as string }] : []));
      const landed = new Set(names.filter((_, i) => s.landed[i]));
      const expected = new Set(names.filter((_, i) => s.expected[i]));
      const before = slots;
      slots = nextSlots(slots, live, {
        landed: (id) => landed.has(id),
        expected: (id) => expected.has(id),
        now,
        taken: (key) => handed.has(key),
      });
      for (const x of before)
        if (!slots.some((y) => y.key === x.key) && landed.has(x.runId)) rowKeys.set(x.key, x.runId);
      for (const x of slots) handed.add(x.key);
      const keys = slots.map((x) => x.key);
      expect(new Set(keys).size).toBe(keys.length);
      // No block takes the key a landed message is drawn under.
      for (const key of keys) expect(rowKeys.has(key)).toBe(false);
      for (const r of live) expect(slots.filter((x) => x.runId === r.runId)).toHaveLength(1);
      const keyOf = new Map(slots.filter((x) => live.some((r) => r.runId === x.runId)).map((x) => [x.runId, x.key]));
      for (const [runId, key] of keyOf) if (lastLive.has(runId)) expect(key).toBe(lastLive.get(runId) as string);
      lastLive = keyOf;
    }
  };

  test("44e6f44611 + 7f14c632ab: a live run lost its block, shared a key, or changed key while it worked", () => {
    // Before the fixes a run whose first message landed (text before an approval) lost its block when it resumed,
    // two blocks could share one key, and a block's key changed under it (a remount and a flash).
    holds(array(step, { min: 1, max: 10 }), (steps) => blocksHold(steps, true));
  });

  // Found latent by this property, then fixed: a new "pensando…" got the key `run:<its id>`, and a guess's id is
  // `pending:<agent>:<thread>`, the same each time, while the run that took over the last guess kept that key (also
  // while held for its message, and on its landed message after). Shrunk counterexample (seed 0x5eed, run 26): live
  // [pending:ada:t1], then [r2 (ada)], then [r2, pending:ada:t1]: two blocks keyed `run:pending:ada:t1`. Reachable:
  // Ada answers in thread t1 and is asked again there within 4 s. A new block now takes a key nothing else holds.
  test("44e6f44611 (found latent, fixed): a new guess in the same thread never takes a key another block or row holds", () => {
    holds(array(step, { min: 1, max: 10 }), (steps) => blocksHold(steps, false));
  });

  test("44e6f44611: a run's messages took its block's key while it still worked, or a key twice", () => {
    // Before the fix every message of a run took the block's key: a live run's text and its later reply collided.
    const row = record({ run: int(-1, 3), media: bool });
    holds(tuple(array(row, { max: 12 }), array(bool, { min: 4, max: 4 })), ([rows, liveFlags]) => {
      const items = rows.map((r, i) =>
        message(`k${i}`, { agentRunId: r.run >= 0 ? `r${r.run}` : null, meta: r.media ? { mediaAfter: "m" } : {} }),
      );
      const liveRuns = new Set(liveFlags.flatMap((on, i) => (on ? [`r${i}`] : [])));
      const byRun = blockRowByRun(items, liveRuns);
      for (const runId of liveRuns) expect(byRun.has(runId)).toBe(false);
      for (let run = 0; run < 4; run++) {
        const id = `r${run}`;
        const own = rows.flatMap((r, i) => (r.run === run && !r.media ? [`k${i}`] : []));
        expect(byRun.get(id)).toBe(liveRuns.has(id) ? undefined : own.at(-1));
      }
      const values = [...byRun.values()];
      expect(new Set(values).size).toBe(values.length);
    });
  });
});

describe("inline Markdown while it streams", () => {
  const PLAIN = ["oi ", "@ada ", "@bia", " ", "texto", ", ", "0123456789abcdef0123456789abcdef01", "\n"];
  const TOKENS = ["`x`", "**forte**", "_it_", "~~não~~", "[link](https://example.com)", "#geral "];
  const mention = (handle: string, key: string) => createElement("b", { key }, handle);
  const channel = (name: string, text: string, key: string) => createElement("i", { key, title: name }, text);
  const render = (text: string) => renderInline(text, "i", mention, undefined, undefined, channel);

  /** Every keyed sibling, at every level, has a key of its own. */
  const uniqueKeys = (nodes: ReactNode[]) => {
    const keys = nodes.flatMap((n) => (isValidElement(n) && n.key !== null ? [n.key] : []));
    expect(new Set(keys).size).toBe(keys.length);
    for (const n of nodes) {
      if (!isValidElement(n)) continue;
      const children = (n.props as { children?: ReactNode }).children;
      if (Array.isArray(children)) uniqueKeys(children);
    }
  };
  const keysOf = (nodes: ReactNode[]) => nodes.flatMap((n) => (isValidElement(n) && n.key !== null ? [n.key] : []));

  test("86f9bb2d02: words before inline code stayed behind while an answer streamed (two pieces, one key)", () => {
    // Before the fix the text before token n took the key of the text after it, so siblings shared a key and React
    // left the old words in the DOM.
    holds(array(pick([...PLAIN, ...TOKENS]), { max: 14 }), (parts) => {
      uniqueKeys(render(parts.join("")));
    });
  });

  test("86f9bb2d02: the words before a token changed keys the moment the token arrived", () => {
    // Before the fix the trailing words were "-t0" until a token came, then "-t1": every word span was redrawn.
    holds(
      tuple(array(pick(PLAIN), { max: 10 }), pick(TOKENS), array(pick([...PLAIN, ...TOKENS]), { max: 4 })),
      ([words, token, tail]) => {
        const before = words.join("");
        const was = keysOf(render(before));
        const now = keysOf(render(before + token + tail.join("")));
        expect(now.slice(0, was.length)).toEqual(was);
      },
    );
  });
});

describe("opening a workspace", () => {
  test("19c1b7b6fa: a workspace just created or joined said 'you're not a member' (the cached list predated it)", async () => {
    // Before the fix the guard read only the cached person: a workspace missing from it was refused without asking.
    const org = record({ id: int(0, 3), owner: bool, settingUp: bool });
    const onboarding = { step: "ai", generalChannelId: "c1" } as unknown as Me["organizations"][number]["onboarding"];
    const user = { id: "u1", name: "Walter", email: "w@example.com", image: null };
    const toOrg = (o: { id: number; owner: boolean; settingUp: boolean }) => ({
      id: `o${o.id}`,
      name: `Org ${o.id}`,
      role: o.owner ? ("owner" as const) : ("member" as const),
      ...(o.settingUp ? { onboarding } : {}),
    });
    const space = record({
      cached: array(org, { max: 4 }),
      target: int(0, 3),
      serverHas: bool,
      serverSettingUp: bool,
    });
    await holdsAsync(space, async (r) => {
      const target = `o${r.target}`;
      const cachedOrgs = [...new Map(r.cached.map((o) => [o.id, toOrg(o)])).values()];
      const cached: Me = { user, organizations: cachedOrgs };
      const fresh: Me = {
        user,
        organizations: [
          ...cachedOrgs.filter((o) => o.id !== target),
          ...(r.serverHas ? [toOrg({ id: r.target, owner: true, settingUp: r.serverSettingUp })] : []),
        ],
      };
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      let calls = 0;
      const api = {
        account: {
          me: async () => {
            calls++;
            return fresh;
          },
        },
      } as unknown as ApiClient;
      try {
        queryClient.setQueryData<Me>(keys.me, cached);
        const me = await requireUserIn({ queryClient, api }, `/org/${target}`, target);
        const inCache = cachedOrgs.find((o) => o.id === target);
        if (inCache && !settingUp(inCache)) {
          expect(calls).toBe(0);
          expect(me).toBe(cached);
        } else {
          expect(calls).toBe(1);
          expect(me.organizations.some((o) => o.id === target)).toBe(r.serverHas);
        }
      } finally {
        queryClient.clear();
      }
    });
  });
});
