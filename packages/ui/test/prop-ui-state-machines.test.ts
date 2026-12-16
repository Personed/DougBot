import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, renderHook } from "@testing-library/react";
import { agentMotion, nextOccurrences, type RecurrenceRule, WEEKDAYS, type Weekday } from "../src";
import type { AgentMotion } from "../src/agent/live";
import { lensSize } from "../src/brand/liquid-glass";
import type { EstadoDoKit } from "../src/brand/talos-avatares";
import { botVivoPaused } from "../src/components/BotVivo";
import { useHeldStep } from "../src/components/held-step";
import { lastInputAt, type Sight, sight, WINDOW_VISIBILITY_EVENT, watchSight } from "../src/sight";
import {
  array,
  bool,
  type Command,
  commands,
  elements,
  float,
  forAll,
  forAllAsync,
  int,
  map,
  oneOf,
  record,
  runCommands,
  tuple,
} from "../testing/prop";

/*
 * The app pauses what nobody looks at (ADR 0228): bots, agents' faces and glass stop when the page is hidden, the
 * window is hidden (the desktop app minimized), another window holds focus with the pointer away, or nobody touched
 * anything for a while. Bugs here were bots that kept animating in a hidden window, a second monitor (pointer over an
 * unfocused window) read as away, and a step bar that jumped back while it saved. As properties, over any sequence
 * of focus, blur, pointer over and out, input, idle time, page and window visibility:
 *
 * - `sight()` and `<html data-sight>` always equal a small model of who is looking;
 * - `hidden` and `away` always pause every bot (`botVivoPaused`) and still every agent (`agentMotion`), and an agent
 *   never moves more when fewer people look;
 * - `lensSize` always snaps to the 4 px grid, at least 8, within 2 px of the size, idempotent and monotonic;
 * - a recurrence's next runs are in order, at or after "from", within its count and its end;
 * - a step bar holds the level it saves until its last save ends, whatever order the saves end in.
 */

afterEach(() => cleanup());

// ---------------------------------------------------------------------------------------------------------------
// sight: a fake clock, events, and a model

const IDLE = 1_000;
const ESTADOS: EstadoDoKit[] = ["ok", "pensando", "trabalhando", "pedindo", "terminou", "dormindo"];
const STATES = ["idle", "thinking", "writing", "waiting", "sleeping"] as const;
const RANK: Record<AgentMotion, number> = { still: 0, rest: 1, full: 2 };

interface Model {
  focused: boolean;
  docHidden: boolean;
  winHidden: boolean;
  pointerIn: boolean;
  last: number;
  now: number;
}

interface Clock {
  now: number;
  timers: Map<number, { at: number; fn: () => void }>;
  nextId: number;
  advance(ms: number): void;
}

const expected = (m: Model): Sight =>
  m.docHidden || m.winHidden
    ? "hidden"
    : !m.pointerIn && !m.focused
      ? "away"
      : m.now - m.last >= IDLE
        ? "idle"
        : "present";

function assertLooks(m: Model) {
  const want = expected(m);
  expect(sight()).toBe(want);
  expect(document.documentElement.dataset.sight).toBe(want === "present" ? undefined : want);
  expect(lastInputAt()).toBe(m.last);
  for (const estado of ESTADOS) {
    const paused = botVivoPaused(estado, want);
    if (want === "hidden" || want === "away") expect(paused).toBe(true);
    if (want === "present") expect(paused).toBe(false);
    if (want === "idle") expect(paused).toBe(estado !== "pensando" && estado !== "trabalhando");
  }
  for (const state of STATES)
    for (const reacting of [false, true]) {
      const motion = agentMotion(state, { sight: want, reduced: false, reacting, gazing: false, hovered: true });
      if (want === "hidden" || want === "away") expect(motion).toBe("still");
    }
}

const dispatch = (target: EventTarget, type: string, relatedTarget?: EventTarget | null) => {
  const e = new Event(type);
  if (relatedTarget !== undefined) Object.defineProperty(e, "relatedTarget", { value: relatedTarget });
  target.dispatchEvent(e);
};

type SightCommand = Command<Model, Clock>;
const cmd = (label: string, run: (m: Model, c: Clock) => void): SightCommand => ({
  label,
  run(m, c) {
    run(m, c);
    assertLooks(m);
  },
});

const sightCommands = [
  map(bool, (on) =>
    cmd(on ? "focus" : "blur", (m) => {
      m.focused = on;
      dispatch(window, on ? "focus" : "blur");
    }),
  ),
  map(elements(["enter", "leave", "moveWithin"] as const), (how) =>
    cmd(`pointer ${how}`, (m) => {
      if (how === "enter") {
        m.pointerIn = true;
        dispatch(document, "pointerover");
      } else if (how === "leave") {
        m.pointerIn = false;
        dispatch(document, "pointerout", null);
      } else dispatch(document, "pointerout", document.body);
    }),
  ),
  map(elements(["pointerdown", "pointermove", "keydown", "wheel", "touchstart"]), (type) =>
    cmd(`input ${type}`, (m, c) => {
      m.last = c.now;
      dispatch(window, type);
    }),
  ),
  map(int(0, 2_600), (ms) =>
    cmd(`wait ${ms}ms`, (m, c) => {
      c.advance(ms);
      m.now = c.now;
    }),
  ),
  map(bool, (hide) =>
    cmd(hide ? "page hidden" : "page shown", (m) => {
      m.docHidden = hide;
      Object.defineProperty(document, "hidden", { value: hide, configurable: true });
      dispatch(document, "visibilitychange");
    }),
  ),
  map(bool, (hide) =>
    cmd(hide ? "window hidden" : "window shown", (m) => {
      m.winHidden = hide;
      if (hide) document.documentElement.setAttribute("data-window-hidden", "");
      else document.documentElement.removeAttribute("data-window-hidden");
      dispatch(window, WINDOW_VISIBILITY_EVENT);
    }),
  ),
];

function sightSetup() {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realNow = Date.now;
  const realHasFocus = document.hasFocus;
  const clock: Clock = {
    now: 1_000_000,
    timers: new Map(),
    nextId: 1,
    advance(ms) {
      const until = this.now + ms;
      while (true) {
        let due: [number, { at: number; fn: () => void }] | null = null;
        for (const entry of this.timers) if (entry[1].at <= until && (!due || entry[1].at < due[1].at)) due = entry;
        if (!due) break;
        this.timers.delete(due[0]);
        this.now = due[1].at;
        due[1].fn();
      }
      this.now = until;
    },
  };
  const model: Model = {
    focused: true,
    docHidden: false,
    winHidden: false,
    pointerIn: false,
    last: clock.now,
    now: clock.now,
  };
  globalThis.setTimeout = ((fn: () => void, ms = 0) => {
    const id = clock.nextId++;
    clock.timers.set(id, { at: clock.now + Math.max(0, ms), fn });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id?: number) => {
    if (id !== undefined) clock.timers.delete(id);
  }) as unknown as typeof clearTimeout;
  Date.now = () => clock.now;
  Object.defineProperty(document, "hidden", { value: false, configurable: true });
  document.documentElement.removeAttribute("data-window-hidden");
  document.hasFocus = () => model.focused;
  const stop = watchSight(IDLE);
  assertLooks(model);
  return {
    model,
    real: clock,
    teardown() {
      stop();
      // Stopping hands the page back as looked at, with no mark left on <html>.
      expect(sight()).toBe("present");
      expect(document.documentElement.dataset.sight).toBeUndefined();
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      Date.now = realNow;
      document.hasFocus = realHasFocus;
      Object.defineProperty(document, "hidden", { value: false, configurable: true });
      document.documentElement.removeAttribute("data-window-hidden");
    },
  };
}

describe("sight: any sequence of focus, pointer, input, idle time and visibility", () => {
  test("sight() and <html data-sight> match the model; hidden and away pause every bot and agent", () => {
    forAll(commands<Model, Clock>(sightCommands, { min: 1, max: 40 }), (steps) => runCommands(steps, sightSetup), {
      runs: 400,
    });
  });
});

describe("pausing rules", () => {
  const sights: Sight[] = ["present", "idle", "away", "hidden"];
  test("hidden and away always pause bots and still agents; present never pauses a bot", () => {
    forAll(
      record({
        estado: elements(ESTADOS),
        state: elements(STATES),
        sight: elements(sights),
        reduced: bool,
        reacting: bool,
        gazing: bool,
        hovered: bool,
      }),
      ({ estado, state, sight: s, ...on }) => {
        const motion = agentMotion(state, { sight: s, ...on });
        if (s === "hidden" || s === "away") {
          expect(botVivoPaused(estado, s)).toBe(true);
          expect(motion).toBe("still");
        }
        if (s === "present") expect(botVivoPaused(estado, s)).toBe(false);
        if (on.reduced) expect(motion).toBe("still");
        // Fewer eyes never mean more motion: present ≥ idle ≥ away = hidden.
        const at = (v: Sight) => RANK[agentMotion(state, { ...on, sight: v })];
        expect(at("present")).toBeGreaterThanOrEqual(at("idle"));
        expect(at("idle")).toBeGreaterThanOrEqual(at("away"));
        expect(at("away")).toBe(at("hidden"));
        // A bot keeps moving while idle only when it thinks or works, and then an agent at work moves too.
        if (s === "idle" && !botVivoPaused(estado, s)) expect(["pensando", "trabalhando"]).toContain(estado);
      },
      { runs: 600 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// lensSize

describe("lensSize", () => {
  const size = oneOf(
    float(-50, 3000),
    map(int(-50, 3000), (n) => n),
    map(int(0, 600), (n) => n + 0.5),
  );
  test("snaps to the 4 px grid, at least 8, within 2 px, idempotent and monotonic", () => {
    forAll(
      tuple(size, size, size),
      ([w, h, other]) => {
        const s = lensSize(w, h);
        for (const [got, from] of [
          [s.width, w],
          [s.height, h],
        ] as const) {
          expect(got % 4).toBe(0);
          expect(got).toBeGreaterThanOrEqual(8);
          if (from >= 6) expect(Math.abs(got - from)).toBeLessThanOrEqual(2);
        }
        expect(lensSize(s.width, s.height)).toEqual(s);
        const [lo, hi] = w <= other ? [w, other] : [other, w];
        expect(lensSize(lo, h).width).toBeLessThanOrEqual(lensSize(hi, h).width);
      },
      { runs: 800 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// recurrence

const ymd = map(tuple(int(2024, 2028), int(1, 12), int(1, 28)), ([y, m, d]) =>
  [y, String(m).padStart(2, "0"), String(d).padStart(2, "0")].join("-"),
);
const hm = map(
  tuple(int(0, 23), elements([0, 15, 30, 45])),
  ([h, m]) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
);
const rule = map(
  record({
    freq: elements(["once", "hourly", "daily", "weekly", "monthly", "yearly"] as const),
    interval: int(1, 4),
    byWeekday: array(elements(WEEKDAYS as unknown as Weekday[]), { max: 3 }),
    byMonthDay: array(elements([1, 15, 28, 31, -1]), { max: 2 }),
    bySetPos: elements([0, 1, 2, -1]),
    times: array(hm, { min: 1, max: 3 }),
    timezone: elements(["UTC", "America/Sao_Paulo", "Asia/Tokyo"]),
    start: ymd,
    until: oneOf(elements([null]), ymd),
    count: elements([null, 1, 2, 5]),
  }),
  (r): RecurrenceRule => ({
    ...r,
    byWeekday: r.byWeekday.length ? [...new Set(r.byWeekday)] : undefined,
    byMonthDay: r.byMonthDay.length ? r.byMonthDay : undefined,
    bySetPos: r.bySetPos || undefined,
  }),
);

describe("recurrence", () => {
  test("the next runs are in order, from 'from' on, within n, the count and the end", () => {
    forAll(
      record({ rule, fromDays: int(-30, 400), n: int(1, 6) }),
      ({ rule: r, fromDays, n }) => {
        const from = new Date(Date.parse(`${r.start}T00:00:00Z`) + fromDays * 86_400_000);
        const next = nextOccurrences(r, from, n);
        expect(next.length).toBeLessThanOrEqual(n);
        if (r.count) expect(next.length).toBeLessThanOrEqual(r.count);
        if (r.freq === "once") expect(next.length).toBeLessThanOrEqual(r.times.length);
        for (let i = 0; i < next.length; i++) {
          const at = next[i] as Date;
          expect(Number.isNaN(at.getTime())).toBe(false);
          expect(at.getTime()).toBeGreaterThanOrEqual(from.getTime());
          if (i > 0) expect(at.getTime()).toBeGreaterThanOrEqual((next[i - 1] as Date).getTime());
          // Never past the end's day in the rule's zone (a day and a half of slack covers any zone's offset).
          if (r.until) expect(at.getTime()).toBeLessThan(Date.parse(`${r.until}T00:00:00Z`) + 1.5 * 86_400_000);
        }
        expect(nextOccurrences(r, from, n)).toEqual(next);
      },
      { runs: 300 },
    );
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------------------------
// useHeldStep: a step bar's level while it saves

const STEPS = [{ value: "a" }, { value: "b" }, { value: "c" }, { value: "d" }] as const;
type Level = (typeof STEPS)[number]["value"];
type HeldOp = { kind: "choose"; index: number; sync: boolean } | { kind: "settle"; pick: number; ok: boolean };

const heldOp = oneOf<HeldOp>(
  map(tuple(int(-2, 5), elements([false, false, false, true])), ([index, sync]) => ({ kind: "choose", index, sync })),
  map(tuple(int(0, 9), bool), ([pick, ok]) => ({ kind: "settle", pick, ok })),
);

describe("useHeldStep", () => {
  test("holds the chosen level until its last save ends, whatever order saves end in", async () => {
    await forAllAsync(
      record({ value: elements<Level | null>(["b", null, "a"]), ops: array(heldOp, { min: 1, max: 16 }) }),
      async ({ value, ops }) => {
        const pending: { id: number; resolve: () => void; reject: () => void; done: Promise<unknown> }[] = [];
        const calls: Level[] = [];
        let made = 0;
        let mode: "sync" | "async" = "async";
        const save = (v: Level) => {
          calls.push(v);
          if (mode === "sync") return undefined;
          let resolve = () => {};
          let reject = () => {};
          const promise = new Promise<void>((res, rej) => {
            resolve = res;
            reject = () => rej(new Error("refused"));
          });
          pending.push({ id: ++made, resolve, reject, done: promise.catch(() => {}) });
          return promise;
        };
        const { result, unmount } = renderHook(() => useHeldStep<Level>(value, STEPS, save));
        let held: number | null = null;
        let latest = 0;
        try {
          for (const op of ops) {
            if (op.kind === "choose") {
              mode = op.sync ? "sync" : "async";
              const at = Math.min(STEPS.length - 1, Math.max(0, op.index));
              const shown = held === null ? value : STEPS[held]?.value;
              const before = calls.length;
              act(() => result.current.choose(op.index));
              if (STEPS[at]?.value === shown) expect(calls.length).toBe(before);
              else {
                expect(calls.slice(before)).toEqual([STEPS[at]?.value as Level]);
                if (!op.sync) {
                  latest = made;
                  held = at;
                }
              }
            } else if (pending.length) {
              const [p] = pending.splice(op.pick % pending.length, 1);
              if (!p) continue;
              await act(async () => {
                if (op.ok) p.resolve();
                else p.reject();
                await p.done;
              });
              // Only the last save lets go; an earlier one landing moves nothing.
              if (p.id === latest) held = null;
            }
            expect(result.current.held).toBe(held);
          }
        } finally {
          unmount();
          for (const p of pending) p.resolve();
        }
      },
      { runs: 250 },
    );
  });
});
