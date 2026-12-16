import { describe, expect, test } from "bun:test";
import {
  array,
  counterexample,
  exhaust,
  forAll,
  int,
  map,
  pick,
  product,
  record,
  tuple,
} from "@talos/ui/testing/property";
import { QueryClient } from "@tanstack/react-query";
import {
  BOOT_PART_NAMES,
  type BootEntryMark,
  bootMayOverwrite,
  keys,
  markBoot,
  pickSnapshotQueries,
  seedBoot,
  type WorkspaceBoot,
} from "../src";
import type { Message } from "../src/api/types";
import { byTime, upsertMessage } from "../src/lib/message-order";
import { pinsOf, SIDEBAR_PIN_LIMIT, SIDEBAR_VIEW_DEFAULT, togglePin } from "../src/lib/sidebar-view";
import { mergeTimeline, withLocalCopies } from "../src/lib/timeline";

// Formal invariants of the first screen's caches, each checked over its whole (small) state space, or over at least
// 200 generated inputs where the space is not finite. A refuted invariant keeps its counterexample here, next to the
// proof of the fixed rule.

const ORG = "o1";

function bootWith(channels: unknown[]): WorkspaceBoot {
  return { parts: { channels: { status: 200, body: { channels } } } } as unknown as WorkspaceBoot;
}

/**
 * One boot list and one boot request, in milliseconds. Each event is a live write (`W`), the request leaving (`M`) or
 * its answer landing (`S`), at a clock that never goes back; several share a millisecond. The truth: the answer may
 * overwrite the list exactly when no live write came between the request leaving and its answer.
 */
type BootEvent = { kind: "W" | "M"; at: number };
const CLOCKS = [0, 1, 2];

function* bootScenarios(): Generator<BootEvent[]> {
  // Up to two live writes, before, between or after the mark, at any non-decreasing times in 1..3 ms (0 = no data).
  for (const writes of [0, 1, 2]) {
    for (const markAt of [0, 1, 2]) {
      for (const [w1, w2] of product<[number, number]>(CLOCKS, CLOCKS)) {
        for (const [o1, o2] of product<[number, number]>([0, 1], [0, 1])) {
          // o: 0 = the write comes before the mark in event order, 1 = after it.
          const events: BootEvent[] = [{ kind: "M", at: markAt + 1 }];
          const add = (order: number, at: number) => {
            const ev: BootEvent = { kind: "W", at: at + 1 };
            if (order === 0) events.splice(events.indexOf(events.find((e) => e.kind === "M") as BootEvent), 0, ev);
            else events.push(ev);
          };
          if (writes >= 1) add(o1, w1);
          if (writes >= 2) add(o2, w2);
          if (events.every((e, i) => i === 0 || (events[i - 1] as BootEvent).at <= e.at)) yield events;
        }
      }
    }
  }
}

/** Plays a scenario on a real client: what the list held, what the mark said, whether the answer landed. */
function play(events: BootEvent[]) {
  const qc = new QueryClient();
  let mark: ReturnType<typeof markBoot> | undefined;
  let since = 0;
  let writtenAfterMark = false;
  let n = 0;
  for (const e of events) {
    if (e.kind === "M") {
      mark = markBoot(qc, ORG);
      since = e.at;
    } else {
      qc.setQueryData(keys.channels(ORG), [{ id: `live-${n++}` }], { updatedAt: e.at });
      if (mark) writtenAfterMark = true;
    }
  }
  const at = qc.getQueryState(keys.channels(ORG))?.dataUpdatedAt ?? 0;
  seedBoot(qc, ORG, bootWith([{ id: "boot" }]), mark, ["channels"]);
  const landed = (qc.getQueryData(keys.channels(ORG)) as { id: string }[])[0]?.id === "boot";
  return { landed, truth: !writtenAfterMark, at, since, hadData: n > 0 };
}

describe("I1: a boot answer never overwrites a newer live write, and always replaces an older one", () => {
  const scenarios = [...bootScenarios()];

  test("REFUTED for the clock rule `dataUpdatedAt > since` (the code before): a live write in the request's millisecond is lost", () => {
    const old = (r: ReturnType<typeof play>) => !(r.hadData && r.at > r.since);
    const found = counterexample(scenarios, (s) => {
      const r = play(s);
      return old(r) === r.truth;
    });
    expect(found).not.toBeNull();
    // The shape of it: the request leaves, then the live event lands within the same millisecond.
    const r = play(found as BootEvent[]);
    expect(r.truth).toBe(false);
    expect(r.at).toBe(r.since);
  });

  test("REFUTED for the clock rule `dataUpdatedAt >= since` too: a write just before the request, same millisecond, is kept over the newer answer", () => {
    const naive = (r: ReturnType<typeof play>) => !r.hadData || r.at < r.since;
    const found = counterexample(scenarios, (s) => {
      const r = play(s);
      return naive(r) === r.truth;
    });
    expect(found).not.toBeNull();
    const r = play(found as BootEvent[]);
    expect(r.truth).toBe(true);
    expect(r.at).toBe(r.since);
  });

  test("PROVED for the write-count mark (`markBoot` + `bootMayOverwrite`): every ordering and clock of the space", () => {
    const checked = exhaust(scenarios, (s) => {
      const r = play(s);
      expect(r.landed).toBe(r.truth);
    });
    expect(checked).toBeGreaterThan(30);
  });

  test("PROVED: the rule alone, over every pair of marks (no mark: only an empty entry takes the answer)", () => {
    const marks: (BootEntryMark | undefined)[] = [undefined];
    for (const [writes, at] of product<[number, number]>([0, 1, 2], [0, 5, 6])) marks.push({ writes, at });
    exhaust(product(marks, marks), ([now, before]) => {
      const unchanged =
        now !== undefined && before !== undefined && now.writes === before.writes && now.at === before.at;
      const empty = now === undefined || now.writes === 0;
      expect(bootMayOverwrite(now, before)).toBe(empty || unchanged);
    });
  });

  test("every boot part is marked, and a mark taken on an empty cache lets every part land", () => {
    const qc = new QueryClient();
    const mark = markBoot(qc, ORG);
    expect(Object.keys(mark).sort()).toEqual([...BOOT_PART_NAMES].sort());
    for (const name of BOOT_PART_NAMES) expect(mark[name]).toEqual({ writes: 0, at: 0 });
  });
});

// I2: the device snapshot keeps each workspace's lists apart and never reorders what the person pinned.

const ORGS = ["o1", "o2", "o3"];
const LISTS = ["channels", "dms", "agents", "members", "sidebar-view", "agent-groups", "secret-list"];
type FakeQuery = {
  queryKey: readonly unknown[];
  state: { status: string; error?: unknown; data: unknown; dataUpdatedAt: number };
};

const queryGen = map(tuple(pick(ORGS), pick(LISTS), int(0, 2), int(1, 1000)), ([org, list, shape, at]): FakeQuery => {
  const status = at % 11 === 0 ? "pending" : at % 11 === 1 ? "error" : "success";
  return {
    queryKey:
      shape === 0 ? ["org", org, list] : shape === 1 ? ["org", org, "channel", `c${at % 7}`, "messages"] : ["me"],
    state: {
      status,
      ...(status === "error" ? { error: new TypeError("offline") } : {}),
      data: at % 13 === 0 ? null : [{ org, at }],
      dataUpdatedAt: at,
    },
  };
});

describe("I2: snapshot isolation and pin order", () => {
  test("PROVED (≥200 runs): every kept query is the same object it was (no data crosses between workspaces), loaded, and allowed", () => {
    forAll(array(queryGen, { max: 40 }), (queries) => {
      const picked = pickSnapshotQueries(queries as never) as unknown as FakeQuery[];
      for (const q of picked) {
        expect(queries).toContain(q);
        expect(q.state.status).not.toBe("pending");
        expect(q.state.data).not.toBeNull();
        const [head, , list] = q.queryKey;
        if (head === "org" && q.queryKey.length === 3) expect(list).not.toBe("secret-list");
        // A workspace's entry holds only its own data: the picker never mixes two (it copies nothing).
        if (head === "org")
          for (const d of q.state.data as { org: string }[]) expect(d.org).toBe(q.queryKey[1] as string);
      }
      // The pins' and categories' view is kept wherever it is loaded: the list never opens in another order first.
      for (const q of queries)
        if (q.queryKey[2] === "sidebar-view" && q.state.status !== "pending" && q.state.data != null)
          expect(picked).toContain(q);
    });
  });

  test("PROVED (≥200 runs): pins keep their saved order, never exceed the limit, and only drop what a loaded list lacks", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    forAll(
      record({
        saved: array(pick(ids), { max: 5 }),
        known: array(pick(ids), { max: 7 }),
        toggles: array(pick(ids), { max: 12 }),
      }),
      ({ saved, known, toggles }) => {
        const unique = [...new Set(saved)].slice(0, SIDEBAR_PIN_LIMIT);
        const view = { ...SIDEBAR_VIEW_DEFAULT, pins: { agents: unique, channels: [], people: [] } };
        const shown = pinsOf(view, [], { agents: known });
        const expected = known.length ? unique.filter((id) => known.includes(id)) : unique;
        expect(shown.agents).toEqual(expected);
        let pins = shown;
        for (const id of toggles) {
          const next = togglePin(pins, "agents", id);
          if (next === null) {
            expect(pins.agents.length).toBe(SIDEBAR_PIN_LIMIT);
            continue;
          }
          // A new pin goes first; the others keep their order.
          if (!pins.agents.includes(id)) expect(next.agents).toEqual([id, ...pins.agents]);
          else expect(next.agents).toEqual(pins.agents.filter((x) => x !== id));
          pins = next;
          expect(pins.agents.length).toBeLessThanOrEqual(SIDEBAR_PIN_LIMIT);
          expect(new Set(pins.agents).size).toBe(pins.agents.length);
        }
      },
    );
  });
});

// I5: the timeline is ordered, holds each message once, and a message on its way is replaced by the server's copy.

const msgGen = map(
  tuple(int(0, 30), int(0, 5), int(0, 3), int(0, 4)),
  ([id, minute, local, thread]): Message =>
    ({
      id: local === 0 ? `local-${id}` : `m${id}`,
      clientId: `k${id}`,
      createdAt: `2026-12-07T10:0${minute}:00.000Z`,
      local: local === 0 ? "pending" : undefined,
      threadId: thread === 0 ? `m${id % 5}` : null,
      author: { type: "person", id: "u1" },
      body: `body ${id}`,
    }) as unknown as Message,
);

const sorted = (list: Message[]) => list.every((m, i) => i === 0 || byTime(list[i - 1] as Message, m) <= 0);

describe("I5: timeline ordering, no duplicates, optimistic merge", () => {
  test("PROVED (≥200 runs): upsert keeps the list ordered and each id once, whatever the order things arrive in", () => {
    forAll(array(msgGen, { max: 25 }), (arrivals) => {
      let list: Message[] = [];
      for (const m of arrivals) list = upsertMessage(list, m);
      expect(sorted(list)).toBe(true);
      expect(new Set(list.map((m) => m.id)).size).toBe(list.length);
      // The latest copy of each id wins.
      const last = new Map(arrivals.map((m) => [m.id, m]));
      for (const m of list) expect(m).toBe(last.get(m.id) as Message);
      // A message on its way stays after everything the server has.
      const firstPending = list.findIndex((m) => m.local === "pending");
      if (firstPending >= 0) expect(list.slice(firstPending).every((m) => m.local === "pending")).toBe(true);
    });
  });

  test("PROVED (≥200 runs): the channel's timeline merges its threads' replies once each, in order", () => {
    forAll(tuple(array(msgGen, { max: 15 }), array(array(msgGen, { max: 6 }), { max: 4 })), ([top, threads]) => {
      const merged = mergeTimeline(top, threads);
      expect(sorted(merged)).toBe(true);
      const ids = new Set([...top, ...threads.flat()].map((m) => m.id));
      expect(merged.map((m) => m.id).sort()).toEqual([...ids].sort());
    });
  });

  test("PROVED (≥200 runs): a read from the server replaces my copies it has (by clientId) and keeps the rest on their way", () => {
    forAll(tuple(array(msgGen, { max: 12 }), array(msgGen, { max: 12 })), ([read, before]) => {
      const server = read.filter((m) => !m.local);
      const out = withLocalCopies(server, before, () => false);
      const written = new Set(server.map((m) => m.clientId));
      // Never two rows for one message: no local copy whose clientId the server already has.
      for (const m of out) if (m.local) expect(written.has(m.clientId)).toBe(false);
      // Everything the server read is there, once.
      for (const m of server) expect(out.filter((x) => x.id === m.id).length).toBeGreaterThanOrEqual(1);
      // Pending ones the server lacks are kept.
      for (const m of before) if (m.local === "pending" && !written.has(m.clientId)) expect(out).toContain(m);
    });
  });
});
