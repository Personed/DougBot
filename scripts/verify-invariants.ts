#!/usr/bin/env bun
/**
 * Invariants the code keeps without saying so, checked by exhausting their state space instead of sampling it.
 *
 * Each check either proves its invariant over a bounded but complete domain (every reachable state of a state
 * machine, every array up to a size, every configuration of the stylesheet) or returns the shortest counterexample it
 * found. Everything is deterministic: fake clocks, fake DOMs and a fake Electron, no network, no randomness.
 *
 * (a) State machines, explored breadth first so a counterexample is always a shortest one:
 *     - `sight` (packages/ui/src/sight.ts) driven through the real `watchSight` by every sequence of visibility, focus,
 *       pointer, input and clock events, against a reference model; at every reachable state `hidden` and `away`
 *       must pause every avatar (`botVivoPaused`, `agentMotion`) and `<html data-sight>` must say the state. Every
 *       `onSight` subscriber in the apps is classified and its subscription race model-checked too.
 *     - the conversation's mounted window (`windowStart`, `windowOverflows`): every key list up to 8 rows, every limit,
 *       kept row and focus set.
 *     - `agent_runs.status`: the transition graph against the enum, terminal states, reachability, every write of the
 *       column in the engine, and the recovery sweep's decision over its whole input domain.
 *     - the desktop cover (`CoverView`), the real class over a fake Electron, through every sequence of navigation,
 *       commit, paint, load end and timer events.
 * (b) The production stylesheet (Vite's own build of apps/web/src/styles.css) as a cascade evaluated for every
 *     theme × desktop × shape × breakpoint: backdrop blur on the fixed chrome, drag regions, keyframes, text colors
 *     read from surface tokens, and the pause of loops while nobody looks.
 * (c) Security contracts: the main window's preload (loaded with a fake Electron and called with every kind of
 *     command), the Markdown renderer's link decision, and the Mermaid frame (its CSP, its sandbox and DOMPurify run
 *     with the frame's own configuration over the dangerous vectors).
 *
 * `bun scripts/verify-invariants.ts` prints one line per invariant and exits 1 when any has a counterexample;
 * `--json` prints the results as JSON.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** Files under each of `dirs` matching `pattern`, sorted (Bun's glob takes no braces around paths). */
export function filesIn(dirs: readonly string[], pattern: string): string[] {
  return dirs
    .filter((d) => existsSync(join(ROOT, d)))
    .flatMap((d) => [...new Bun.Glob(`${d}/${pattern}`).scanSync({ cwd: ROOT })])
    .sort();
}

// ───────────────────────────── results and search ─────────────────────────────

export type Verdict = "PROVADO" | "CONTRAEXEMPLO";

export interface Result {
  id: string;
  group: "a" | "b" | "c";
  title: string;
  verdict: Verdict;
  /** States, cases or configurations explored. */
  explored: number;
  /** The shortest counterexample, as the events or inputs that reach it and what goes wrong there. */
  counterexample?: string;
  /** file:line of the code that breaks the invariant. */
  where?: string;
  fix?: string;
}

const proved = (id: string, group: Result["group"], title: string, explored: number): Result => ({
  id,
  group,
  title,
  verdict: "PROVADO",
  explored,
});

const refuted = (
  id: string,
  group: Result["group"],
  title: string,
  explored: number,
  counterexample: string,
  where?: string,
  fix?: string,
): Result => ({ id, group, title, verdict: "CONTRAEXEMPLO", explored, counterexample, where, fix });

export interface Machine<S, E> {
  initial: readonly S[];
  events: (state: S) => readonly E[];
  /** The state after `event`, or null when the event can't happen there. */
  next: (state: S, event: E) => S | null;
  key: (state: S) => string;
  /** Why the state breaks the invariant, or null. */
  violation: (state: S) => string | null;
  maxDepth: number;
}

export interface Trace<S, E> {
  start: S;
  events: E[];
  state: S;
  why: string;
}

/**
 * Breadth-first exploration of every state reachable within `maxDepth` events, deduplicated by `key`. The first
 * violation found is a shortest one (fewest events from an initial state).
 */
export function explore<S, E>(m: Machine<S, E>): { explored: number; trace?: Trace<S, E> } {
  type Node = { state: S; start: S; events: E[] };
  const seen = new Set<string>();
  let frontier: Node[] = [];
  for (const s of m.initial) {
    const k = m.key(s);
    if (seen.has(k)) continue;
    seen.add(k);
    const why = m.violation(s);
    if (why) return { explored: seen.size, trace: { start: s, events: [], state: s, why } };
    frontier.push({ state: s, start: s, events: [] });
  }
  for (let depth = 0; depth < m.maxDepth && frontier.length > 0; depth++) {
    const nextFrontier: Node[] = [];
    for (const node of frontier) {
      for (const e of m.events(node.state)) {
        const s = m.next(node.state, e);
        if (s === null) continue;
        const k = m.key(s);
        if (seen.has(k)) continue;
        seen.add(k);
        const events = [...node.events, e];
        const why = m.violation(s);
        if (why) return { explored: seen.size, trace: { start: node.start, events, state: s, why } };
        nextFrontier.push({ state: s, start: node.start, events });
      }
    }
    frontier = nextFrontier;
  }
  return { explored: seen.size };
}

/** The line of the first match of `pattern` in a file, as `path:line`. */
export function lineOf(path: string, pattern: RegExp | string): string {
  const lines = read(path).split("\n");
  const at = lines.findIndex((l) => (typeof pattern === "string" ? l.includes(pattern) : pattern.test(l)));
  return `${path}:${at + 1}`;
}

// ───────────────────────────── fake clock ─────────────────────────────

/** A clock whose timers fire only when it is advanced: every replay of a trace is the same. */
export class FakeClock {
  now = 1_000_000;
  private seq = 0;
  private timers: { id: number; at: number; fn: () => void }[] = [];
  private saved: {
    setTimeout: typeof setTimeout;
    clearTimeout: typeof clearTimeout;
    setImmediate: typeof setImmediate;
    now: () => number;
  } | null = null;

  install() {
    this.saved = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setImmediate: globalThis.setImmediate,
      now: Date.now,
    };
    const g = globalThis as unknown as Record<string, unknown>;
    g.setTimeout = (fn: () => void, ms = 0) => {
      const id = ++this.seq;
      this.timers.push({ id, at: this.now + Math.max(0, Number(ms) || 0), fn });
      return id;
    };
    g.clearTimeout = (id: unknown) => {
      this.timers = this.timers.filter((t) => t.id !== id);
    };
    g.setImmediate = (fn: () => void) => (g.setTimeout as (f: () => void, ms: number) => number)(fn, 0);
    Date.now = () => this.now;
    return this;
  }

  uninstall() {
    if (!this.saved) return;
    const g = globalThis as unknown as Record<string, unknown>;
    g.setTimeout = this.saved.setTimeout;
    g.clearTimeout = this.saved.clearTimeout;
    g.setImmediate = this.saved.setImmediate;
    Date.now = this.saved.now;
    this.saved = null;
  }

  pending(): number {
    return this.timers.length;
  }

  /** The pending timers as delays from now, in firing order. */
  delays(): number[] {
    return [...this.timers].sort((a, b) => a.at - b.at || a.id - b.id).map((t) => t.at - this.now);
  }

  /** Fires every timer due within `ms`, in time order (a timer set by one that fires runs too when due). */
  advance(ms: number) {
    const until = this.now + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.now = due.at;
      due.fn();
    }
    this.now = until;
  }

  /** Fires the earliest timer only (one step of a model checker). */
  fireNext(): boolean {
    const due = [...this.timers].sort((a, b) => a.at - b.at || a.id - b.id)[0];
    if (!due) return false;
    this.timers = this.timers.filter((t) => t !== due);
    this.now = Math.max(this.now, due.at);
    due.fn();
    return true;
  }
}

// ───────────────────────────── (a) sight ─────────────────────────────

type Listener = (event: unknown) => void;

class FakeTarget {
  private listeners = new Map<string, Set<Listener>>();
  addEventListener(name: string, fn: Listener) {
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set();
      this.listeners.set(name, set);
    }
    set.add(fn);
  }
  removeEventListener(name: string, fn: Listener) {
    this.listeners.get(name)?.delete(fn);
  }
  dispatchEvent(event: { type: string }) {
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) fn(event);
    return true;
  }
  fire(type: string, extra: Record<string, unknown> = {}) {
    this.dispatchEvent({ type, ...extra });
  }
}

/** What the person does that `watchSight` can observe. */
export type SightEvent =
  | "doc-hide"
  | "doc-show"
  | "win-hide"
  | "win-show"
  | "focus"
  | "blur"
  | "pointer-enter"
  | "pointer-cross"
  | "pointer-leave"
  | "input"
  | "wait-half"
  | "wait-full";

export const SIGHT_EVENTS: readonly SightEvent[] = [
  "doc-hide",
  "doc-show",
  "win-hide",
  "win-show",
  "focus",
  "blur",
  "pointer-enter",
  "pointer-cross",
  "pointer-leave",
  "input",
  "wait-half",
  "wait-full",
];

export interface SightEnv {
  docHidden: boolean;
  winHidden: boolean;
  focus: boolean;
  pointerIn: boolean;
  /** Time since the last input, in halves of the idle time, capped at 2 (idle). */
  quiet: 0 | 1 | 2;
}

export type SightState = "present" | "idle" | "away" | "hidden";

/** The reference: what the sight should be, from what can be observed, independently of the implementation. */
export function expectedSight(env: SightEnv): SightState {
  if (env.docHidden || env.winHidden) return "hidden";
  if (!env.pointerIn && !env.focus) return "away";
  return env.quiet >= 2 ? "idle" : "present";
}

/** The environment after an event (the reference's side). */
export function sightEnvAfter(env: SightEnv, e: SightEvent): SightEnv {
  switch (e) {
    case "doc-hide":
      return { ...env, docHidden: true };
    case "doc-show":
      return { ...env, docHidden: false };
    case "win-hide":
      return { ...env, winHidden: true };
    case "win-show":
      return { ...env, winHidden: false };
    case "focus":
      return { ...env, focus: true };
    case "blur":
      return { ...env, focus: false };
    case "pointer-enter":
      return { ...env, pointerIn: true };
    case "pointer-cross":
      // From one element to another: the pointer is over the page (a `pointerover` only fires inside it).
      return { ...env, pointerIn: true };
    case "pointer-leave":
      return { ...env, pointerIn: false };
    case "input":
      return { ...env, quiet: 0 };
    case "wait-half":
      return { ...env, quiet: Math.min(2, env.quiet + 1) as 0 | 1 | 2 };
    case "wait-full":
      return { ...env, quiet: 2 };
  }
}

type SightModule = typeof import("../packages/ui/src/sight");

/** Every sequence up to this many events is replayed without merging states (8 starts × 12⁴ sequences). */
export const SIGHT_ALL_DEPTH = 4;

/** Drives the real `watchSight` through `events` in a fake page and reports what it says at the end. */
export function replaySight(
  mod: SightModule,
  start: SightEnv,
  events: readonly SightEvent[],
): { sight: SightState; dataSight: string | undefined } {
  const clock = new FakeClock().install();
  const g = globalThis as unknown as Record<string, unknown>;
  const savedDoc = g.document;
  const savedWin = g.window;
  const win = new FakeTarget();
  const attrs = new Set<string>();
  const dataset: Record<string, string> = {};
  let hidden = start.docHidden;
  let focus = start.focus;
  if (start.winHidden) attrs.add("data-window-hidden");
  // `Object.assign` would copy a getter's value once: define `hidden` so it follows the replay.
  const doc = Object.defineProperties(new FakeTarget(), {
    hidden: { get: () => hidden },
    hasFocus: { value: () => focus },
    documentElement: { value: { dataset, hasAttribute: (n: string) => attrs.has(n) } },
  });
  g.document = doc;
  g.window = win;
  const idle = mod.IDLE_MS;
  let stop: (() => void) | null = null;
  try {
    stop = mod.watchSight(idle);
    // The environment the replay starts from was reached before the watch began: the pointer is outside until a
    // pointer event says otherwise, and the quiet time is counted from the watch's start.
    if (start.quiet >= 1) clock.advance(idle / 2);
    if (start.quiet >= 2) clock.advance(idle / 2);
    for (const e of events) {
      switch (e) {
        case "doc-hide":
        case "doc-show":
          hidden = e === "doc-hide";
          doc.fire("visibilitychange");
          break;
        case "win-hide":
        case "win-show":
          if (e === "win-hide") attrs.add("data-window-hidden");
          else attrs.delete("data-window-hidden");
          win.fire(mod.WINDOW_VISIBILITY_EVENT);
          break;
        case "focus":
        case "blur":
          focus = e === "focus";
          win.fire(e);
          break;
        case "pointer-enter":
          doc.fire("pointerover");
          break;
        case "pointer-cross":
          doc.fire("pointerout", { relatedTarget: {} });
          doc.fire("pointerover");
          break;
        case "pointer-leave":
          doc.fire("pointerout", { relatedTarget: null });
          break;
        case "input":
          win.fire("keydown");
          break;
        case "wait-half":
          clock.advance(idle / 2);
          break;
        case "wait-full":
          clock.advance(idle);
          break;
      }
    }
    return { sight: mod.sight(), dataSight: dataset.sight };
  } finally {
    stop?.();
    g.document = savedDoc;
    g.window = savedWin;
    clock.uninstall();
  }
}

const BOT_ESTADOS = ["ok", "pensando", "trabalhando", "pedindo", "terminou", "dormindo"] as const;
const AGENT_STATES = ["idle", "thinking", "writing", "waiting", "sleeping"] as const;

/** Whether every avatar holds still for `s`: the WebGL bots (`botVivoPaused`) and the pixel agents (`agentMotion`). */
export function avatarsPausedFor(
  s: SightState,
  botVivoPaused: (estado: (typeof BOT_ESTADOS)[number], sight: SightState) => boolean,
  agentMotion: (
    state: (typeof AGENT_STATES)[number],
    on: { sight: SightState; reduced: boolean; reacting: boolean; gazing: boolean; hovered: boolean },
  ) => string,
): string | null {
  for (const e of BOT_ESTADOS) if (!botVivoPaused(e, s)) return `BotVivo "${e}" keeps moving while ${s}`;
  for (const state of AGENT_STATES)
    for (const reduced of [false, true])
      for (const reacting of [false, true])
        for (const gazing of [false, true])
          for (const hovered of [false, true]) {
            const motion = agentMotion(state, { sight: s, reduced, reacting, gazing, hovered });
            if (motion !== "still")
              return `pixel agent "${state}" moves (${motion}) while ${s} (reacting=${reacting}, gazing=${gazing}, hovered=${hovered})`;
          }
  return null;
}

async function checkSight(): Promise<Result[]> {
  const mod = await import("../packages/ui/src/sight");
  const { botVivoPaused } = await import("../packages/ui/src/components/BotVivo");
  const { agentMotion } = await import("../packages/ui/src/agent/live");
  type S = { env: SightEnv; start: SightEnv; path: SightEvent[] };
  const initial: S[] = [];
  for (const docHidden of [false, true])
    for (const winHidden of [false, true])
      for (const focus of [false, true]) {
        const env: SightEnv = { docHidden, winHidden, focus, pointerIn: false, quiet: 0 };
        initial.push({ env, start: env, path: [] });
      }
  const check = (s: S) => {
    const got = replaySight(mod, s.start, s.path);
    const want = expectedSight(s.env);
    if (got.sight !== want) return `sight() = ${got.sight}, expected ${want}`;
    const attr = want === "present" ? undefined : want;
    if (got.dataSight !== attr) return `<html data-sight> = ${got.dataSight ?? "(none)"}, expected ${attr ?? "(none)"}`;
    if (want === "hidden" || want === "away") return avatarsPausedFor(want, botVivoPaused, agentMotion);
    return null;
  };
  // Every sequence of up to `SIGHT_ALL_DEPTH` events, none merged: the implementation's own memory (pointer, timer,
  // last input) can't hide behind a reference state that looks the same.
  const all = explore<S, SightEvent>({
    initial,
    events: () => SIGHT_EVENTS,
    next: (s, e) => ({ env: sightEnvAfter(s.env, e), start: s.start, path: [...s.path, e] }),
    key: (s) => `${JSON.stringify(s.start)}|${s.path.join(",")}`,
    violation: check,
    maxDepth: SIGHT_ALL_DEPTH,
  });
  const outcome = all.trace
    ? all
    : explore<S, SightEvent>({
        initial,
        events: () => SIGHT_EVENTS,
        next: (s, e) => ({ env: sightEnvAfter(s.env, e), start: s.start, path: [...s.path, e] }),
        // The implementation's own memory is the trace; two traces that end in the same reference state are merged only
        // when the implementation agrees on them too (checked in `violation`), so the key is the reference state plus
        // what the implementation says.
        key: (s) => {
          const got = replaySight(mod, s.start, s.path);
          return `${JSON.stringify(s.env)}|${got.sight}|${got.dataSight ?? "-"}`;
        },
        violation: check,
        maxDepth: 7,
      });
  const explored = all.explored + (outcome === all ? 0 : outcome.explored);
  const title =
    "sight × window-hidden × botVivoPaused × agentMotion: hidden/away pausam todo avatar e data-sight acompanha";
  const results: Result[] = [];
  if (outcome.trace) {
    const t = outcome.trace;
    results.push(
      refuted(
        "a.sight",
        "a",
        title,
        explored,
        `início ${JSON.stringify(t.start.start)}, eventos [${t.events.join(", ")}]: ${t.why}`,
        "packages/ui/src/sight.ts",
      ),
    );
  } else results.push(proved("a.sight", "a", title, explored));
  results.push(...checkSightSubscribers());
  return results;
}

/** How a subscriber to `onSight` keeps its copy of the sight. */
export type SubscriberKind =
  /** Reads `sight()` when it subscribes (or right after): never stale. */
  | "resync"
  /** Reads `sight()` every time it uses it: no copy to go stale. */
  | "reads-each-time"
  /** A React state read at render and subscribed in an effect, with no read in between. */
  | "effect-without-resync"
  /** A module's copy that starts as "not away" and only follows changes. */
  | "module-without-initial";

/**
 * The race of one subscriber, as a state machine: the copy is taken (render or module load), the sight may change
 * any number of times, then the subscription starts. At rest, the copy must equal the sight.
 */
export function subscriberMachine(
  kind: SubscriberKind,
): Machine<{ actual: SightState; copy: SightState | null; subscribed: boolean }, SightState | "copy" | "subscribe"> {
  const all: SightState[] = ["present", "idle", "away", "hidden"];
  return {
    initial: all.map((actual) => ({ actual, copy: null, subscribed: false })),
    events: (s) => [...all.filter((x) => x !== s.actual), ...(s.copy === null ? ["copy" as const] : []), "subscribe"],
    next: (s, e) => {
      if (e === "copy") {
        if (s.copy !== null) return null;
        // A module's copy starts as "present" whatever the sight is then; the other kinds read it.
        return { ...s, copy: kind === "module-without-initial" ? "present" : s.actual };
      }
      if (e === "subscribe") {
        if (s.subscribed || s.copy === null) return null;
        const copy = kind === "resync" || kind === "reads-each-time" ? s.actual : s.copy;
        return { ...s, subscribed: true, copy };
      }
      return { ...s, actual: e, copy: s.subscribed || kind === "reads-each-time" ? e : s.copy };
    },
    key: (s) => JSON.stringify(s),
    violation: (s) => {
      if (!s.subscribed || s.copy === null) return null;
      const paused = (x: SightState) => x === "away" || x === "hidden";
      return paused(s.actual) !== paused(s.copy)
        ? `the copy says "${s.copy}" while the sight is "${s.actual}": ${paused(s.actual) ? "it keeps moving while nobody looks" : "it stays paused while someone looks"}`
        : null;
    },
    maxDepth: 6,
  };
}

/** Every `onSight(` call in the apps, classified from its source. */
export function sightSubscribers(): { file: string; line: number; kind: SubscriberKind }[] {
  const files = filesIn(["apps/web/src", "packages/ui/src"], "**/*.{ts,tsx}");
  const out: { file: string; line: number; kind: SubscriberKind }[] = [];
  for (const file of files) {
    if (file.endsWith("/sight.ts")) continue;
    const text = read(file);
    const lines = text.split("\n");
    lines.forEach((l, i) => {
      if (!/\bonSight\(/.test(l) || /^\s*(export|import)\b/.test(l) || l.includes("function onSight")) return;
      if (/^\s*\*/.test(l) || /^\s*\/\//.test(l)) return;
      let kind: SubscriberKind;
      if (/^onSight\(/.test(l)) {
        // Module level: the copy must be taken from `sight()` at load, besides following changes.
        kind =
          /^\w+\(sight\(\)\);?$/m.test(text) || /^setHeld\(\{[^}]*sight\(\)/m.test(text)
            ? "resync"
            : "module-without-initial";
      } else if (/useEffect\(\(\) => onSight\(/.test(l)) kind = "effect-without-resync";
      else {
        const around = lines.slice(Math.max(0, i - 12), i + 3).join("\n");
        if (/\bsync\(\);?\s*$/m.test(around) || /=\s*sight\(\)/.test(around) || /\(sight\(\)\)/.test(around))
          kind = "resync";
        else if (/sight\(\)|sightPaused\(\)|motionOf\(/.test(text)) kind = "reads-each-time";
        else kind = "effect-without-resync";
      }
      out.push({ file, line: i + 1, kind });
    });
  }
  return out;
}

function checkSightSubscribers(): Result[] {
  const results: Result[] = [];
  for (const sub of sightSubscribers()) {
    const outcome = explore(subscriberMachine(sub.kind));
    const title = `assinante de sight em ${sub.file} (${sub.kind}) nunca fica com cópia velha`;
    const id = `a.sight-sub:${sub.file}`;
    if (!outcome.trace) {
      results.push(proved(id, "a", title, outcome.explored));
      continue;
    }
    const t = outcome.trace;
    const fix =
      sub.kind === "effect-without-resync"
        ? "ler sight() ao assinar: useEffect(() => { setCurrentSight(sight()); return onSight(setCurrentSight); }, [])"
        : "aplicar o estado atual ao carregar o módulo: follow(sight()) logo após onSight(follow)";
    results.push(
      refuted(
        id,
        "a",
        title,
        outcome.explored,
        `sight inicial "${t.start.actual}", eventos [${t.events.join(", ")}]: ${t.why}`,
        `${sub.file}:${sub.line}`,
        fix,
      ),
    );
  }
  return results;
}

// ───────────────────────────── (a) the conversation's window ─────────────────────────────

type WindowStart = (input: {
  keys: readonly string[];
  limit: number;
  kept: string | null;
  focus?: readonly { index: number; before: number }[];
}) => number;

/** Every focus a caller may pass: up to two entries, an index in the list or -1, and a few rows before it. */
function* focusSets(n: number, befores: readonly number[]): Generator<{ index: number; before: number }[]> {
  const one: { index: number; before: number }[] = [];
  for (let index = -1; index < n; index++) for (const before of befores) one.push({ index, before });
  yield [];
  for (const a of one) yield [a];
  for (const a of one) for (const b of one) yield [a, b];
}

/**
 * The window's invariants over every list of up to `maxRows` rows, every limit, focus set and kept row:
 * 1. the start is within the list; 2. every focused row is mounted; 3. every focused row the rule acts on (below the
 * window at rest) is mounted with its rows before it, whatever the order of the focus list; 4. rows arriving at the end
 * never move the start forward while the kept row is in the list; 5. a window set again with no focus never overflows.
 */
export function checkWindowStart(
  windowStart: WindowStart,
  windowOverflows: (length: number, start: number, limit: number) => boolean,
  maxRows = 8,
  befores: readonly number[] = [-1, 0, 1, 2, 4, 8],
): { explored: number; violation?: string } {
  let explored = 0;
  for (let n = 0; n <= maxRows; n++) {
    const keys = Array.from({ length: n }, (_, i) => `r${i}`);
    for (let limit = 1; limit <= n + 1; limit++) {
      const base = Math.max(0, n - limit);
      for (const focus of focusSets(n, befores)) {
        const label = `keys=${n}, limit=${limit}, focus=${JSON.stringify(focus)}`;
        for (const kept of [null, "gone", ...keys]) {
          explored++;
          const start = windowStart({ keys, limit, kept, focus });
          if (!(start >= 0 && start <= n))
            return { explored, violation: `${label}, kept=${kept}: start ${start} fora de [0, ${n}]` };
          for (const f of focus) {
            if (f.index >= 0 && f.index < n && start > f.index)
              return {
                explored,
                violation: `${label}, kept=${kept}: a linha focada ${f.index} não está montada (start ${start})`,
              };
            if (f.index >= 0 && f.index < base && start > Math.max(0, f.index - Math.max(0, f.before)))
              return {
                explored,
                violation: `${label}, kept=${kept}: start ${start}, mas a linha ${f.index} pede ${Math.max(0, f.before)} linhas antes (até ${Math.max(0, f.index - Math.max(0, f.before))})`,
              };
          }
          if (focus.length === 2) {
            const swapped = windowStart({ keys, limit, kept, focus: [focus[1], focus[0]] as typeof focus });
            if (swapped !== start)
              return {
                explored,
                violation: `${label}, kept=${kept}: start ${start}, mas ${swapped} com o foco na ordem inversa`,
              };
          }
          if (kept === null && focus.length === 0 && windowOverflows(n, start, limit))
            return { explored, violation: `${label}: janela refeita sem foco transborda (start ${start})` };
        }
        // Rows arriving at the end, the window's start kept as ChannelPage keeps it (`keys[from]` after each render).
        let shown = windowStart({ keys, limit, kept: null, focus });
        let list = keys;
        for (let added = 1; added <= 3; added++) {
          explored++;
          list = [...list, `new${added}`];
          const kept = list[shown] ?? null;
          const next = windowStart({ keys: list, limit, kept, focus });
          if (kept !== null && next > shown)
            return {
              explored,
              violation: `${label}: após ${added} linha(s) no fim o início andou de ${shown} para ${next} (escondeu ${kept})`,
            };
          shown = next;
        }
      }
    }
  }
  return { explored };
}

async function checkTimelineWindow(): Promise<Result[]> {
  const { windowStart, windowOverflows } = await import("../apps/web/src/chat/timeline-window");
  const title =
    "timeline-window: kept nunca é empurrado por inserção no fim; foco (com suas linhas antes) sempre montado, independente da ordem";
  const out = checkWindowStart(windowStart, windowOverflows);
  if (!out.violation) return [proved("a.timeline-window", "a", title, out.explored)];
  return [
    refuted(
      "a.timeline-window",
      "a",
      title,
      out.explored,
      out.violation,
      lineOf("apps/web/src/chat/timeline-window.ts", "for (const f of focus)"),
      "baixar o início para o mínimo de max(0, index - max(0, before)) de todo foco abaixo da janela em repouso, sem depender da ordem",
    ),
  ];
}

// ───────────────────────────── (a) agent_runs ─────────────────────────────

/** Every place in the engine and the server that writes `agent_runs.status`, read from the source. */
export function runStatusWrites(): {
  where: string;
  how: "transitionRun" | "insert" | "update";
  to: string;
  guarded: boolean;
}[] {
  const files = filesIn(["packages/engine/src", "apps/server/src"], "**/*.ts");
  const out: { where: string; how: "transitionRun" | "insert" | "update"; to: string; guarded: boolean }[] = [];
  for (const file of files) {
    const text = read(file);
    const lineAt = (index: number) => text.slice(0, index).split("\n").length;
    // Drizzle: `.update(agentRuns).set({ … status: … })` and `.insert(agentRuns).values({ … status: … })`.
    for (const m of text.matchAll(/\.(update|insert)\(agentRuns\)\s*\.(set|values)\(/g)) {
      const open = (m.index ?? 0) + m[0].length - 1;
      let depth = 0;
      let end = open;
      for (; end < text.length; end++) {
        if (text[end] === "(") depth++;
        else if (text[end] === ")" && --depth === 0) break;
      }
      const body = text.slice(open, end);
      const status = /(?:^|[{,\s])status:\s*([^,}\n]+)/.exec(body);
      if (!status) {
        if (m[1] === "insert")
          out.push({
            where: `${file}:${lineAt(m.index ?? 0)}`,
            how: "insert",
            to: '"queued" (default)',
            guarded: true,
          });
        continue;
      }
      const rest = text.slice(end, end + 400);
      const guarded = /eq\(agentRuns\.status,|inArray\(agentRuns\.status,/.test(
        rest.split(/\.returning\(|;\n/)[0] ?? "",
      );
      out.push({
        where: `${file}:${lineAt(m.index ?? 0)}`,
        how: m[1] === "insert" ? "insert" : file.endsWith("/runs.ts") ? "transitionRun" : "update",
        to: (status[1] ?? "").trim(),
        guarded: m[1] === "insert" || guarded,
      });
    }
    // Raw SQL inserts: a column list naming `status` sets it; without it the column's default (`queued`) applies.
    for (const m of text.matchAll(/insert into (?:\$\{agentRuns\}|"?agent_runs"?)\s*\(([^)]*)\)/gi)) {
      out.push({
        where: `${file}:${lineAt(m.index ?? 0)}`,
        how: "insert",
        to: /\bstatus\b/.test(m[1] ?? "") ? "(sql)" : '"queued" (default)',
        guarded: true,
      });
    }
    // Raw SQL: `update agent_runs … set … status =`.
    for (const m of text.matchAll(/update\s+(?:agent_runs|\$\{agentRuns\})[^;`]*?\bset\b([^;`]*?)(?:\bwhere\b|`)/gi)) {
      if (!/\bstatus\s*=/.test(m[1] ?? "")) continue;
      out.push({
        where: `${file}:${lineAt(m.index ?? 0)}`,
        how: "update",
        to: "(sql)",
        guarded: /status\s*(=|in)/i.test(text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 300)),
      });
    }
  }
  return out;
}

async function checkRuns(): Promise<Result[]> {
  const { RUN_TRANSITIONS, isTerminal, canTransition, INTERRUPTED_BY_RESTART, STUCK_ERROR, stopError } = await import(
    "../packages/engine/src/runs"
  );
  const { schema } = await import("../packages/db/src");
  const { isRecoverableDropFailure } = await import("../packages/engine/src/work-recovery");
  const { ACTIVE_RUN_STATUSES } = await import("../packages/engine/src/run-inbox");
  type St = keyof typeof RUN_TRANSITIONS;
  const statuses = schema.agentRunStatusEnum.enumValues as readonly St[];
  const results: Result[] = [];
  const g = "a";

  // The graph's keys are exactly the enum's values.
  const keys = Object.keys(RUN_TRANSITIONS).sort();
  const enumSorted = [...statuses].sort();
  if (JSON.stringify(keys) !== JSON.stringify(enumSorted))
    results.push(
      refuted(
        "a.runs.enum",
        g,
        "RUN_TRANSITIONS cobre exatamente o enum agent_run_status",
        statuses.length,
        `grafo ${keys} ≠ enum ${enumSorted}`,
        lineOf("packages/engine/src/runs.ts", "RUN_TRANSITIONS: Record"),
      ),
    );
  else
    results.push(proved("a.runs.enum", g, "RUN_TRANSITIONS cobre exatamente o enum agent_run_status", statuses.length));

  // Terminal states: exactly done, failed, canceled, and nothing leaves them.
  const terminal = statuses.filter((s) => isTerminal(s)).sort();
  const leaves = statuses.flatMap((s) => (isTerminal(s) ? RUN_TRANSITIONS[s].map((t) => `${s}→${t}`) : []));
  results.push(
    JSON.stringify(terminal) === JSON.stringify(["canceled", "done", "failed"]) && leaves.length === 0
      ? proved(
          "a.runs.terminal",
          g,
          "estados terminais = {done, failed, canceled} e nenhuma transição sai deles",
          statuses.length ** 2,
        )
      : refuted(
          "a.runs.terminal",
          g,
          "estados terminais = {done, failed, canceled} e nenhuma transição sai deles",
          statuses.length ** 2,
          `terminais ${terminal}, saídas ${leaves}`,
        ),
  );

  // Reachability from `queued`, and every state reaches a terminal one; every non-terminal can be canceled and fail.
  const reach = (from: St) => {
    const seen = new Set<St>([from]);
    const stack = [from];
    while (stack.length)
      for (const t of RUN_TRANSITIONS[stack.pop() as St]) {
        if (seen.has(t)) continue;
        seen.add(t);
        stack.push(t);
      }
    return seen;
  };
  const fromQueued = reach("queued");
  const unreachable = statuses.filter((s) => !fromQueued.has(s));
  const stuck = statuses.filter((s) => ![...reach(s)].some((t) => isTerminal(t)));
  const noCancel = statuses.filter(
    (s) => !isTerminal(s) && (!canTransition(s, "canceled") || !canTransition(s, "failed")),
  );
  const title =
    "todo estado é alcançável de queued, alcança um terminal, e todo não terminal pode ir a canceled e failed";
  results.push(
    unreachable.length + stuck.length + noCancel.length === 0
      ? proved("a.runs.reach", g, title, statuses.length * statuses.length)
      : refuted(
          "a.runs.reach",
          g,
          title,
          statuses.length ** 2,
          `inalcançáveis ${unreachable}, sem terminal ${stuck}, sem cancel/fail ${noCancel}`,
        ),
  );

  // ACTIVE_RUN_STATUSES (the inbox, recovery) is exactly the non-terminal set.
  const nonTerminal = statuses.filter((s) => !isTerminal(s)).sort();
  results.push(
    JSON.stringify([...ACTIVE_RUN_STATUSES].sort()) === JSON.stringify(nonTerminal)
      ? proved("a.runs.active", g, "ACTIVE_RUN_STATUSES = estados não terminais", statuses.length)
      : refuted(
          "a.runs.active",
          g,
          "ACTIVE_RUN_STATUSES = estados não terminais",
          statuses.length,
          `${ACTIVE_RUN_STATUSES} ≠ ${nonTerminal}`,
          lineOf("packages/engine/src/run-inbox.ts", "ACTIVE_RUN_STATUSES ="),
        ),
  );

  // Every write of the column: through transitionRun (CAS on `from`), or an insert at an initial state.
  const writes = runStatusWrites();
  const bypass = writes.filter((w) => w.how === "update" && !w.guarded);
  // A run born `running` is fine only when the same transaction closes it through `transitionRun` from `running`
  // (outside the transaction it is born closed, as queued → running → done at once would leave it).
  const closedAtBirth = (w: (typeof writes)[number]) => {
    const [file, line] = w.where.split(":");
    const after = read(file as string)
      .split("\n")
      .slice(Number(line), Number(line) + 25)
      .join("\n");
    return w.to === '"running"' && /transitionRun\(tx, \w+, "running", "(done|failed|canceled)"/.test(after);
  };
  const inserts = writes.filter((w) => w.how === "insert" && !/"queued"/.test(w.to) && !closedAtBirth(w));
  const writesTitle = "toda escrita de agent_runs.status passa por transitionRun (CAS no estado de origem)";
  results.push(
    bypass.length === 0
      ? proved("a.runs.writes", g, writesTitle, writes.length)
      : refuted(
          "a.runs.writes",
          g,
          writesTitle,
          writes.length,
          bypass.map((w) => `${w.where} → ${w.to}`).join("; "),
          bypass[0]?.where,
        ),
  );
  const insertTitle =
    "todo agent_run nasce em queued, ou nasce running e é fechado por transitionRun na mesma transação";
  results.push(
    inserts.length === 0
      ? proved("a.runs.initial", g, insertTitle, writes.filter((w) => w.how === "insert").length)
      : refuted(
          "a.runs.initial",
          g,
          insertTitle,
          writes.filter((w) => w.how === "insert").length,
          inserts
            .map((w) => `${w.where} insere status ${w.to} (sem passar por queued; started_at fica nulo)`)
            .join("; "),
          inserts[0]?.where,
          "inserir em queued e chamar transitionRun(queued→running→done) na mesma transação, ou documentar running como estado inicial do grafo",
        ),
  );

  // The recovery sweep's decision, over its whole input domain: never a canceled run, never a person's stop, never
  // a permanent error; and both callers only consider terminal runs.
  const errors = [
    null,
    "",
    INTERRUPTED_BY_RESTART,
    "Interrupted by a server restart (again)",
    "brain_unavailable:machine_offline",
    "brain_unavailable:not_logged_in",
    "brain_interrupted:cli_missing",
    "machine_offline",
    "runner_restarting",
    "no_ai",
    "person_limit",
    "budget_exceeded",
    "model_refused",
    "agent_archived",
    "plan_limit",
    "usage_pause",
    "empty_reply",
    STUCK_ERROR,
    stopError({ type: "person", id: "00000000-0000-0000-0000-000000000001" }),
    stopError({ type: "system", reason: "routine_stopped" }),
  ];
  const transcripts = [
    null,
    { interruptedTurn: { executed: [] } },
    { lastBrainError: { reason: "brain_dropped" } },
    { waitingForBrain: { code: "machine_offline" } },
  ];
  const stepsSets = [[], [{ kind: "error", data: { reason: "machine_offline" } }]];
  let cases = 0;
  let bad: string | null = null;
  const permanent = new Set([
    "no_ai",
    "person_limit",
    "budget_exceeded",
    "model_refused",
    "agent_archived",
    "plan_limit",
    "usage_pause",
  ]);
  for (const status of statuses)
    for (const error of errors)
      for (const transcript of transcripts)
        for (const steps of stepsSets) {
          cases++;
          const verdict = isRecoverableDropFailure(
            { status, error, transcript } as Parameters<typeof isRecoverableDropFailure>[0],
            steps as unknown as Parameters<typeof isRecoverableDropFailure>[1],
          );
          if (!verdict.recoverable || bad) continue;
          if (status === "canceled") bad = `status canceled, error ${error}`;
          else if (error && permanent.has(error)) bad = `erro permanente ${error} (status ${status})`;
          else if (error?.startsWith("Stopped by")) bad = `parada de pessoa ${error}`;
          else if (error && /not_logged_in|cli_missing/.test(error)) bad = `erro de configuração ${error}`;
        }
  const recTitle =
    "work-recovery nunca retoma run cancelada, parada por pessoa, com erro permanente ou de configuração";
  results.push(
    bad
      ? refuted(
          "a.runs.recovery",
          g,
          recTitle,
          cases,
          bad,
          lineOf("packages/engine/src/work-recovery.ts", "export function isRecoverableDropFailure"),
        )
      : proved("a.runs.recovery", g, recTitle, cases),
  );
  // Its callers: only terminal runs reach it (the query's status filter, and the transaction's re-read).
  const wr = read("packages/engine/src/work-recovery.ts");
  const callersGuarded =
    /inArray\(agentRuns\.status, \["failed", "done"\]\)/.test(wr) &&
    /if \(!isTerminal\(latestRun\.status\)\) continue;/.test(wr) &&
    /!freshRun \|\| !isTerminal\(freshRun\.status\) \|\| freshRun\.status === "canceled"/.test(wr);
  // A run that failed by its own verdict (stuck, out of turns) with a drop's mark left in its transcript.
  const ownVerdicts = [STUCK_ERROR, "too_many_tool_calls"];
  const staleMarks = [{ interruptedTurn: { executed: [] } }, { lastBrainError: { reason: "brain_dropped" } }];
  const staleHit = ownVerdicts
    .flatMap((error) => staleMarks.map((transcript) => ({ error, transcript })))
    .find(
      (c) =>
        isRecoverableDropFailure({ status: "failed", ...c } as Parameters<typeof isRecoverableDropFailure>[0], [])
          .recoverable,
    );
  results.push(
    callersGuarded
      ? proved(
          "a.runs.recovery-callers",
          g,
          "work-recovery só considera runs em estado terminal (consulta + releitura em transação)",
          3,
        )
      : refuted(
          "a.runs.recovery-callers",
          g,
          "work-recovery só considera runs em estado terminal (consulta + releitura em transação)",
          3,
          "um chamador de isRecoverableDropFailure não filtra estados terminais",
          "packages/engine/src/work-recovery.ts",
        ),
  );
  const staleTitle =
    "uma run que falhou por veredito próprio (stuck, too_many_tool_calls) não é retomada por marca antiga de queda no transcript";
  results.push(
    staleHit
      ? refuted(
          "a.runs.recovery-stale-mark",
          g,
          staleTitle,
          ownVerdicts.length * staleMarks.length,
          `isRecoverableDropFailure({status: "failed", error: "${staleHit.error}", transcript: ${JSON.stringify(staleHit.transcript)}}) = recoverable: o erro final não é de queda, mas a marca de um turno anterior decide`,
          lineOf("packages/engine/src/work-recovery.ts", "if (tr?.interruptedTurn) return"),
          `tratar "${STUCK_ERROR}" e "too_many_tool_calls" como não recuperáveis (NON_RECOVERABLE_ERRORS)`,
        )
      : proved("a.runs.recovery-stale-mark", g, staleTitle, ownVerdicts.length * staleMarks.length),
  );
  return results;
}

// ───────────────────────────── (a) the desktop cover ─────────────────────────────

export type CoverEvent =
  /** A whole navigation starts (did-start-navigation, covered): `show(0)`. */
  | "start"
  /** It commits a new document (did-navigate): `newDocument()`. */
  | "commit"
  /** The document on screen paints for the first time and sends `page_ready` (it is in transit until delivered). */
  | "paint"
  /** The main process handles the `page_ready` in transit: `pageReady()`. */
  | "deliver"
  /** The window stops loading (did-stop-loading): `loadSettled()`; a navigation that didn't commit is aborted. */
  | "stop"
  /** The earliest timer fires. */
  | "tick";

export interface CoverWorld {
  /** How the replay begins: the app opening (splash, first load under way) or a page painted with no cover. */
  init: "opening" | "steady";
  /** A navigation is in flight (started, not stopped). */
  navigating: boolean;
  /** The navigation in flight committed its document. */
  committed: boolean;
  /** Documents committed so far (0: nothing loaded yet). */
  doc: number;
  /** The document on screen painted. */
  painted: boolean;
  /** It already sent `page_ready` (a document sends it once). */
  said: boolean;
  /** The document whose `page_ready` is in transit, or null. */
  inflight: number | null;
}

/** The part of `CoverView` a model checker drives. */
export interface CoverLike {
  show(minMs: number): void;
  newDocument(): void;
  pageReady(theme: unknown): void;
  loadSettled(): void;
  covering(): boolean;
}

/** A fake Electron and a fake window for `CoverView`: views that do nothing, a window that is never destroyed. */
function coverFakes() {
  const contents = () => ({
    on() {},
    once() {},
    isLoading: () => false,
    isDestroyed: () => false,
    executeJavaScript: () => Promise.resolve(),
    loadURL: () => Promise.resolve(),
    focus() {},
    stop() {},
    close() {},
    setWindowOpenHandler() {},
  });
  class WebContentsView {
    webContents = contents();
    setBounds() {}
    setVisible() {}
    setBackgroundColor() {}
  }
  const electron = { WebContentsView, nativeTheme: { shouldUseDarkColors: true } };
  const window = {
    isDestroyed: () => false,
    isFocused: () => false,
    getContentSize: () => [800, 600],
    contentView: { children: [] as unknown[], addChildView() {}, removeChildView() {} },
    on() {},
    removeListener() {},
    webContents: { focus() {}, isDestroyed: () => false, loadURL: () => Promise.resolve() },
  };
  return { electron, window };
}

/**
 * The cover's invariants, over every sequence of `depth` events from the app's opening and from a painted page:
 * - never lifted over a blank page: off screen (or fading) only while the document on screen painted;
 * - never stuck over a painted page: once nothing is pending (no navigation, no timer, no message in transit), a
 *   painted document that already said so is not covered (it would never say so again).
 * With `fifo`, a document's `page_ready` is handled before the next document commits (one renderer's messages and its
 * navigation reach the main process in order); without it, a message may be handled after the commit (a new process).
 */
export function coverMachine(
  make: () => { cover: CoverLike; clock: FakeClock; dispose: () => void; inner: () => unknown },
  options: { fifo: boolean; depth: number; refusesOlderFrame?: boolean },
): Machine<{ world: CoverWorld; path: CoverEvent[] }, CoverEvent> {
  const begin = (init: CoverWorld["init"]): CoverWorld =>
    init === "opening"
      ? { init, navigating: true, committed: false, doc: 0, painted: false, said: true, inflight: null }
      : { init, navigating: false, committed: true, doc: 1, painted: true, said: true, inflight: null };
  const replay = (init: CoverWorld["init"], path: readonly CoverEvent[]) => {
    const made = make();
    const world = begin(init);
    try {
      if (init === "opening") made.cover.show(600);
      else {
        made.cover.show(0);
        made.cover.newDocument();
        made.cover.pageReady("dark");
        made.cover.loadSettled();
        made.clock.advance(60_000);
      }
      for (const e of path) {
        if (e === "start") {
          made.cover.show(0);
          world.navigating = true;
          world.committed = false;
        } else if (e === "commit") {
          made.cover.newDocument();
          world.committed = true;
          world.doc += 1;
          world.painted = false;
          world.said = false;
        } else if (e === "paint") {
          world.painted = true;
          world.said = true;
          world.inflight = world.doc;
        } else if (e === "deliver") {
          // A document's message handled after the next one committed came from the frame that commit replaced: the
          // main process refuses it when it checks the sender is the window's main frame now.
          const older = world.inflight !== null && world.inflight < world.doc;
          if (!(older && options.refusesOlderFrame)) made.cover.pageReady("dark");
          world.inflight = null;
        } else if (e === "stop") {
          made.cover.loadSettled();
          world.navigating = false;
        } else made.clock.fireNext();
      }
      return {
        world,
        covering: made.cover.covering(),
        inner: made.inner(),
        timers: made.clock.delays(),
      };
    } finally {
      made.dispose();
    }
  };
  type S = { world: CoverWorld; path: CoverEvent[] };
  const cache = new Map<string, ReturnType<typeof replay>>();
  const run = (s: S) => {
    const k = `${s.world.init}|${s.path.join(",")}`;
    let r = cache.get(k);
    if (!r) {
      r = replay(s.world.init, s.path);
      cache.set(k, r);
    }
    return r;
  };
  return {
    initial: [
      { world: begin("opening"), path: [] },
      { world: begin("steady"), path: [] },
    ],
    events: (s) => {
      const w = s.world;
      const out: CoverEvent[] = ["start", "tick"];
      if (w.navigating && !w.committed && (!options.fifo || w.inflight === null)) out.push("commit");
      if (w.navigating) out.push("stop");
      if (!w.said && w.doc > 0) out.push("paint");
      if (w.inflight !== null) out.push("deliver");
      return out;
    },
    next: (s, e) => {
      const path = [...s.path, e];
      return { world: run({ world: s.world, path }).world, path };
    },
    key: (s) => {
      const r = run(s);
      const w = r.world;
      // Document numbers matter only as "the one on screen" or "an older one".
      const inflight = w.inflight === null ? "none" : w.inflight === w.doc ? "current" : "older";
      return JSON.stringify([{ ...w, doc: Math.min(w.doc, 1), inflight }, r.covering, r.inner, r.timers]);
    },
    violation: (s) => {
      const r = run(s);
      const w = r.world;
      const fading = (r.inner as { fading?: boolean }).fading === true;
      const onScreen = r.covering && !fading;
      if (!onScreen && !w.painted)
        return w.doc === 0
          ? "a capa saiu antes de qualquer documento carregar (janela em branco)"
          : "a capa saiu de cima de um documento novo que ainda não pintou (janela em branco)";
      if (onScreen && r.timers.length === 0 && !w.navigating && w.inflight === null && w.painted && w.said)
        return "a capa ficou parada sobre uma página já pintada, que não dirá page_ready de novo";
      return null;
    },
    maxDepth: options.depth,
  };
}

async function checkCover(): Promise<Result[]> {
  const api = await import("../apps/desktop/electron/main/api");
  const paths = await import("../apps/desktop/electron/main/paths");
  const { CoverView } = await import("../apps/desktop/electron/main/cover");
  const home = mkdtempSync(join(tmpdir(), "verify-cover-"));
  const { electron, window } = coverFakes();
  api.provideApi(electron as never);
  paths.configurePaths({ home, platform: "linux", env: {} as NodeJS.ProcessEnv });
  let id = 1;
  const make = () => {
    const clock = new FakeClock().install();
    const cover = new CoverView({
      id: id++,
      window: window as never,
      site: () => new URL("https://example.test/"),
      partition: "",
    });
    const own = cover as unknown as Record<string, unknown>;
    return {
      cover,
      clock,
      // What the cover keeps besides `covering()`, for the state's key: every private field but the view.
      inner: () => {
        const shown = own.shown as { since: unknown; fading: boolean; longExit: boolean };
        const fields = Object.fromEntries(
          Object.entries(own).filter(([k, v]) => typeof v === "boolean" && k !== "disposed"),
        );
        return { fading: shown.fading, longExit: shown.longExit, since: shown.since !== null, ...fields };
      },
      dispose: () => clock.uninstall(),
    };
  };
  // The main process takes `page_ready` only from the window's main frame as it is now (`callerOf`'s `mainFrame`,
  // checked by `verifiedCaller`): Electron's `WebFrameMain` is one per document's frame host, so a message a replaced
  // document sent from another process is refused. Read from the source, so the model follows the code.
  const mw = read("apps/desktop/electron/main/main-window.ts");
  const refusesOlderFrame =
    /mainFrame: event\.senderFrame !== null && event\.senderFrame === event\.sender\.mainFrame/.test(mw) &&
    /if \(!isMainLabel\(caller\.label\) \|\| !caller\.mainFrame\) throw/.test(mw) &&
    /"main:page_ready"[\s\S]{0,400}verified\(event\);[\s\S]{0,400}own\.pageReady\(theme\)/.test(mw);
  const results: Result[] = [];
  try {
    for (const fifo of [true, false]) {
      const outcome = explore(coverMachine(make, { fifo, depth: 12, refusesOlderFrame }));
      const title = fifo
        ? "capa do desktop: nunca some sobre documento não pintado, nunca fica presa sobre página já pintada (IPC do documento em ordem com a navegação)"
        : "capa do desktop: idem com page_ready de documento antigo tratado após o commit do novo (outro processo; recusado por senderFrame ≠ mainFrame)";
      const id = fifo ? "a.cover" : "a.cover-cross-process";
      if (!outcome.trace) {
        results.push(proved(id, "a", title, outcome.explored));
        continue;
      }
      const t = outcome.trace;
      results.push(
        refuted(
          id,
          "a",
          title,
          outcome.explored,
          `a partir de "${t.start.world.init}", eventos [${t.events.join(", ")}]: ${t.why}`,
          fifo
            ? lineOf("apps/desktop/electron/main/cover.ts", "pageReady(theme: unknown): void")
            : lineOf("apps/desktop/electron/main/main-window.ts", 'ipcMain.handle("main:page_ready"'),
          fifo
            ? "enquanto uma navegação coberta não confirmou documento novo (did-navigate), page_ready só registra a pintura; quem tira a capa é loadSettled (navegação abortada) ou o page_ready do documento novo"
            : "dar a cada documento um número (did-navigate no processo principal) que o preload anexa ao page_ready, e recusar o de documento antigo; ou, no page_ready, conferir com PAGE_LOOK_SCRIPT que a página na tela mostra algo antes de tirar a capa",
        ),
      );
    }
  } finally {
    api.provideApi(null);
    paths.configurePaths(null);
    rmSync(home, { recursive: true, force: true });
  }
  return results;
}

// ───────────────────────────── (b) the production stylesheet ─────────────────────────────

export type Tri = 0 | 1 | 2;
const F: Tri = 0;
const M: Tri = 1;
const T: Tri = 2;
const and3 = (a: Tri, b: Tri): Tri => (a < b ? a : b);
const or3 = (a: Tri, b: Tri): Tri => (a > b ? a : b);
const not3 = (a: Tri): Tri => (2 - a) as Tri;

export interface Decl {
  prop: string;
  value: string;
  important: boolean;
}

export interface CssRule {
  selectors: string[];
  decls: Decl[];
  media: string[];
  supports: string[];
  /** Inside `@container`, `@scope` or another block whose condition depends on the page. */
  conditional: boolean;
  layered: boolean;
  order: number;
}

export interface Keyframes {
  name: string;
  decls: Decl[];
}

/** The index of the bracket that closes the one at `open`, skipping strings. */
function closing(text: string, open: number): number {
  const pair: Record<string, string> = { "{": "}", "(": ")", "[": "]" };
  const want = pair[text[open] as string];
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const q = c;
      for (i++; i < text.length && text[i] !== q; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (c === text[open]) depth++;
    else if (c === want && --depth === 0) return i;
  }
  return text.length;
}

/** Splits on `sep` at depth 0 (outside brackets and strings). */
export function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const q = c;
      for (i++; i < text.length && text[i] !== q; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (depth === 0 && text.startsWith(sep, i)) {
      out.push(text.slice(start, i));
      start = i + sep.length;
    }
  }
  out.push(text.slice(start));
  return out;
}

function parseDecls(body: string): Decl[] {
  return splitTop(body, ";")
    .map((d) => d.trim())
    .filter((d) => d.includes(":"))
    .map((d) => {
      const at = d.indexOf(":");
      let value = d.slice(at + 1).trim();
      const important = /!\s*important\s*$/i.test(value);
      if (important) value = value.replace(/!\s*important\s*$/i, "").trim();
      return { prop: d.slice(0, at).trim().toLowerCase(), value, important };
    });
}

/** A stylesheet as rules with the conditions they sit in, and its keyframes. */
export function parseStylesheet(css: string): { rules: CssRule[]; keyframes: Keyframes[] } {
  const rules: CssRule[] = [];
  const keyframes: Keyframes[] = [];
  let order = 0;
  const walk = (
    text: string,
    ctx: { media: string[]; supports: string[]; conditional: boolean; layered: boolean; starting: boolean },
  ) => {
    let i = 0;
    while (i < text.length) {
      while (i < text.length && /\s|;/.test(text[i] as string)) i++;
      if (i >= text.length) break;
      let j = i;
      while (j < text.length && text[j] !== "{" && text[j] !== ";") {
        if (text[j] === "(" || text[j] === "[") j = closing(text, j);
        else if (text[j] === '"' || text[j] === "'") {
          const q = text[j];
          for (j++; j < text.length && text[j] !== q; j++) if (text[j] === "\\") j++;
        }
        j++;
      }
      const prelude = text.slice(i, j).trim();
      if (text[j] === ";" || j >= text.length) {
        i = j + 1;
        continue;
      }
      const end = closing(text, j);
      const body = text.slice(j + 1, end);
      i = end + 1;
      if (prelude.startsWith("@")) {
        const name = (/^@[\w-]+/.exec(prelude)?.[0] ?? "").toLowerCase();
        const cond = prelude.slice(name.length).trim();
        if (name === "@media") walk(body, { ...ctx, media: [...ctx.media, cond] });
        else if (name === "@supports") walk(body, { ...ctx, supports: [...ctx.supports, cond] });
        else if (name === "@layer") walk(body, { ...ctx, layered: true });
        else if (name === "@container" || name === "@scope") walk(body, { ...ctx, conditional: true });
        else if (name === "@starting-style") walk(body, { ...ctx, starting: true });
        else if (/keyframes$/.test(name)) {
          const decls: Decl[] = [];
          for (const frame of body.matchAll(/[^{}]+\{([^{}]*)\}/g)) decls.push(...parseDecls(frame[1] ?? ""));
          keyframes.push({ name: cond, decls });
        }
        continue;
      }
      if (ctx.starting) continue;
      rules.push({
        selectors: splitTop(prelude, ",").map((s) => s.trim()),
        decls: parseDecls(body),
        media: ctx.media,
        supports: ctx.supports,
        conditional: ctx.conditional,
        layered: ctx.layered,
        order: order++,
      });
    }
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ""), {
    media: [],
    supports: [],
    conditional: false,
    layered: false,
    starting: false,
  });
  return { rules, keyframes };
}

// Selectors.

type Simple =
  | { k: "type"; name: string }
  | { k: "univ" }
  | { k: "class"; name: string }
  | { k: "id"; name: string }
  | { k: "attr"; name: string; op: string; value: string | null; insensitive: boolean }
  | { k: "pseudo"; name: string; arg: string | null };

interface Compound {
  parts: Simple[];
  pseudoElement: string | null;
}

export interface Complex {
  compounds: Compound[];
  /** `combinators[i]` joins compound i and i + 1. */
  combinators: string[];
}

const LEGACY_PSEUDO_ELEMENTS = new Set(["before", "after", "first-line", "first-letter"]);
const IDENT = /^(?:\\.|[\w-]|[^\p{ASCII}])+/u;

const complexCache = new Map<string, Complex>();

export function parseComplex(selector: string): Complex {
  const cached = complexCache.get(selector);
  if (cached) return cached;
  const compounds: Compound[] = [];
  const combinators: string[] = [];
  let current: Compound = { parts: [], pseudoElement: null };
  let pendingComb: string | null = null;
  const push = () => {
    if (current.parts.length === 0 && current.pseudoElement === null) return;
    if (compounds.length > 0) combinators.push(pendingComb ?? " ");
    compounds.push(current);
    current = { parts: [], pseudoElement: null };
    pendingComb = null;
  };
  const s = selector.trim();
  let i = 0;
  while (i < s.length) {
    const c = s[i] as string;
    if (/\s/.test(c) || c === ">" || c === "+" || c === "~") {
      let comb = " ";
      while (i < s.length && /[\s>+~]/.test(s[i] as string)) {
        if (s[i] !== " " && !/\s/.test(s[i] as string)) comb = s[i] as string;
        i++;
      }
      push();
      pendingComb = comb;
      continue;
    }
    if (c === "*") {
      current.parts.push({ k: "univ" });
      i++;
    } else if (c === "." || c === "#") {
      const name = IDENT.exec(s.slice(i + 1))?.[0] ?? "";
      current.parts.push(c === "." ? { k: "class", name: name.replace(/\\/g, "") } : { k: "id", name });
      i += 1 + name.length;
    } else if (c === "[") {
      const end = closing(s, i);
      const inner = s.slice(i + 1, end).trim();
      const m = /^([\w-:|]+)\s*(?:([~|^$*]?=)\s*("[^"]*"|'[^']*'|[^\s\]]+))?\s*([iIsS])?$/.exec(inner);
      if (m)
        current.parts.push({
          k: "attr",
          name: (m[1] ?? "").toLowerCase(),
          op: m[2] ?? "",
          value: m[3] === undefined ? null : (m[3] as string).replace(/^["']|["']$/g, ""),
          insensitive: m[4]?.toLowerCase() === "i",
        });
      i = end + 1;
    } else if (c === ":") {
      const double = s[i + 1] === ":";
      i += double ? 2 : 1;
      const name = (IDENT.exec(s.slice(i))?.[0] ?? "").toLowerCase();
      i += name.length;
      let arg: string | null = null;
      if (s[i] === "(") {
        const end = closing(s, i);
        arg = s.slice(i + 1, end);
        i = end + 1;
      }
      if (double || LEGACY_PSEUDO_ELEMENTS.has(name)) current.pseudoElement = name;
      else current.parts.push({ k: "pseudo", name, arg });
    } else {
      const name = IDENT.exec(s.slice(i))?.[0] ?? "";
      if (!name) {
        i++;
        continue;
      }
      current.parts.push({ k: "type", name: name.toLowerCase() });
      i += name.length;
    }
  }
  push();
  const out = { compounds, combinators };
  complexCache.set(selector, out);
  return out;
}

/** Specificity as one number: ids × 10⁶ + classes × 10³ + types. */
export function specificity(selector: string): number {
  const cx = parseComplex(selector);
  let total = 0;
  for (const c of cx.compounds) {
    if (c.pseudoElement) total += 1;
    for (const p of c.parts) {
      if (p.k === "id") total += 1_000_000;
      else if (p.k === "class" || p.k === "attr") total += 1_000;
      else if (p.k === "type") total += 1;
      else if (p.k === "pseudo") {
        if (p.name === "where") continue;
        if (["is", "not", "has", "matches", "-webkit-any"].includes(p.name) && p.arg !== null)
          total += Math.max(0, ...splitTop(p.arg, ",").map((x) => specificity(x)));
        else total += 1_000;
      }
    }
  }
  return total;
}

export interface El {
  tag: string;
  id?: string;
  classes: Set<string>;
  attrs: Map<string, string>;
}

const el = (tag: string, classes: string[] = [], attrs: Record<string, string> = {}, id?: string): El => ({
  tag,
  id,
  classes: new Set(classes),
  attrs: new Map(Object.entries(attrs)),
});

function attrTri(p: Extract<Simple, { k: "attr" }>, e: El): Tri {
  const have = e.attrs.get(p.name);
  if (have === undefined) return F;
  if (p.value === null) return T;
  const a = p.insensitive ? have.toLowerCase() : have;
  const v = p.insensitive ? p.value.toLowerCase() : p.value;
  switch (p.op) {
    case "=":
      return a === v ? T : F;
    case "~=":
      return a.split(/\s+/).includes(v) ? T : F;
    case "|=":
      return a === v || a.startsWith(`${v}-`) ? T : F;
    case "^=":
      return a.startsWith(v) ? T : F;
    case "$=":
      return a.endsWith(v) ? T : F;
    case "*=":
      return a.includes(v) ? T : F;
    default:
      return T;
  }
}

/** Whether `compound` matches the element at `at` (a modeled element: its classes and attributes are all known). */
function compoundTri(c: Compound, path: readonly El[], at: number): Tri {
  const e = path[at] as El;
  let r: Tri = T;
  for (const p of c.parts) {
    let v: Tri;
    switch (p.k) {
      case "univ":
        v = T;
        break;
      case "type":
        v = e.tag === p.name ? T : ["html", "body"].includes(e.tag) || ["html", "body"].includes(p.name) ? F : M;
        break;
      case "class":
        v = e.classes.has(p.name) ? T : F;
        break;
      case "id":
        v = e.id === p.name ? T : F;
        break;
      case "attr":
        v = attrTri(p, e);
        break;
      case "pseudo": {
        const list = p.arg === null ? [] : splitTop(p.arg, ",").map((x) => x.trim());
        if (p.name === "root") v = e.tag === "html" ? T : F;
        else if (["is", "where", "matches", "-webkit-any", "any"].includes(p.name))
          v = list.reduce<Tri>((acc, sub) => or3(acc, complexAt(parseComplex(sub), path, at)), F);
        else if (p.name === "not")
          v = not3(list.reduce<Tri>((acc, sub) => or3(acc, complexAt(parseComplex(sub), path, at)), F));
        else v = M;
        break;
      }
    }
    r = and3(r, v);
    if (r === F) return F;
  }
  return r;
}

/** Whether compound `i` of `cx` matches at `at` with everything left of it matching its ancestors. */
function fromTri(cx: Complex, i: number, path: readonly El[], at: number): Tri {
  const here = compoundTri(cx.compounds[i] as Compound, path, at);
  if (here === F || i === 0) return here;
  const comb = cx.combinators[i - 1];
  let left: Tri = F;
  if (comb === " ") {
    for (let j = at - 1; j >= 0 && left !== T; j--) left = or3(left, fromTri(cx, i - 1, path, j));
  } else if (comb === ">") {
    const parent = at > 0 ? fromTri(cx, i - 1, path, at - 1) : F;
    if (parent !== F) left = parent;
    else {
      // The modeled path leaves out wrappers: a farther ancestor that matches may be the real parent.
      for (let j = at - 2; j >= 0 && left === F; j--) if (fromTri(cx, i - 1, path, j) !== F) left = M;
    }
  } else left = M;
  return and3(here, left);
}

function complexAt(cx: Complex, path: readonly El[], at: number): Tri {
  if (cx.compounds.length === 0) return F;
  return fromTri(cx, cx.compounds.length - 1, path, at);
}

/** Whether `selector` matches the last element of `path` (or its `pseudo` element). */
export function selectorTri(selector: string, path: readonly El[], pseudo: string | null = null): Tri {
  const cx = parseComplex(selector);
  const last = cx.compounds[cx.compounds.length - 1];
  if (!last) return F;
  if ((last.pseudoElement ?? null) !== pseudo) return F;
  return complexAt(cx, path, path.length - 1);
}

// Media queries.

export interface MediaEnv {
  width: number;
  height: number;
  coarse: boolean;
}

function featureTri(feature: string, env: MediaEnv): Tri {
  const f = feature.replace(/\s+/g, "").toLowerCase();
  const px = (v: string) => (v.endsWith("em") || v.endsWith("rem") ? Number.parseFloat(v) * 16 : Number.parseFloat(v));
  const cmp = (a: number, op: string, b: number) =>
    op === "<=" ? a <= b : op === "<" ? a < b : op === ">=" ? a >= b : op === ">" ? a > b : a === b;
  const dim = (name: string) => (name === "width" ? env.width : name === "height" ? env.height : Number.NaN);
  let m = /^(width|height)(<=|>=|<|>|=)([\d.]+(?:px|r?em))$/.exec(f);
  if (m) return cmp(dim(m[1] as string), m[2] as string, px(m[3] as string)) ? T : F;
  m = /^([\d.]+(?:px|r?em))(<=|>=|<|>)(width|height)(<=|>=|<|>)([\d.]+(?:px|r?em))$/.exec(f);
  if (m) {
    const v = dim(m[3] as string);
    return cmp(px(m[1] as string), m[2] as string, v) && cmp(v, m[4] as string, px(m[5] as string)) ? T : F;
  }
  m = /^(min|max)-(width|height):([\d.]+(?:px|r?em))$/.exec(f);
  if (m) return cmp(dim(m[2] as string), m[1] === "min" ? ">=" : "<=", px(m[3] as string)) ? T : F;
  m = /^([\w-]+):([\w-]+)$/.exec(f);
  if (m) {
    const [name, value] = [m[1] as string, m[2] as string];
    if (name === "prefers-reduced-motion" || name === "prefers-reduced-transparency" || name === "prefers-contrast")
      return value === "no-preference" ? T : F;
    if (name === "forced-colors") return value === "none" ? T : F;
    if (name === "hover" || name === "any-hover") return (value === "hover") === !env.coarse ? T : F;
    if (name === "pointer" || name === "any-pointer")
      return value === "none" ? F : (value === "coarse") === env.coarse ? T : F;
    if (name === "orientation") return (value === "landscape") === env.width > env.height ? T : F;
    if (name === "display-mode") return value === "browser" ? T : M;
  }
  return M;
}

/** A media condition (`(a) and (b)`, `not (…)`, `(a) or (b)`, a media type) for `env`. */
function conditionTri(text: string, env: MediaEnv): Tri {
  const s = text.trim();
  if (!s) return T;
  const orParts = splitTop(s, " or ");
  if (orParts.length > 1) return orParts.reduce<Tri>((acc, p) => or3(acc, conditionTri(p, env)), F);
  const andParts = splitTop(s, " and ");
  if (andParts.length > 1) return andParts.reduce<Tri>((acc, p) => and3(acc, conditionTri(p, env)), T);
  if (/^not\s/i.test(s)) return not3(conditionTri(s.slice(4), env));
  if (/^only\s/i.test(s)) return conditionTri(s.slice(5), env);
  if (s.startsWith("(") && closing(s, 0) === s.length - 1) {
    const inner = s.slice(1, -1).trim();
    return inner.startsWith("(") || /\s(and|or)\s|^not\s/i.test(inner)
      ? conditionTri(inner, env)
      : featureTri(inner, env);
  }
  const type = s.toLowerCase();
  if (type === "print" || type === "speech") return F;
  if (type === "screen" || type === "all") return T;
  return M;
}

const mediaCache = new Map<string, Tri>();
export function mediaTri(query: string, env: MediaEnv): Tri {
  const key = `${query}|${env.width}|${env.height}|${env.coarse}`;
  const hit = mediaCache.get(key);
  if (hit !== undefined) return hit;
  const v = splitTop(query, ",").reduce<Tri>((acc, q) => or3(acc, conditionTri(q, env)), F);
  mediaCache.set(key, v);
  return v;
}

function ruleConditionTri(rule: CssRule, env: MediaEnv): Tri {
  let r: Tri = rule.conditional ? M : T;
  for (const q of rule.media) r = and3(r, mediaTri(q, env));
  for (const s of rule.supports) r = and3(r, /^not\s/i.test(s.trim()) ? F : T);
  return r;
}

// The cascade.

interface Won {
  value: string;
  rule: CssRule;
  rank: number[];
}

const rankOf = (rule: CssRule, d: Decl, spec: number, index: number) => [
  d.important ? (rule.layered ? 3 : 2) : rule.layered ? 0 : 1,
  spec,
  rule.order,
  index,
];
const beats = (a: number[], b: number[]) => {
  for (let i = 0; i < a.length; i++)
    if ((a[i] as number) !== (b[i] as number)) return (a[i] as number) > (b[i] as number);
  return false;
};

/** An element as the cascade sees it: tag, id, classes and attributes. */
const elKey = (e: El) =>
  `${e.tag}#${e.id ?? ""}.${[...e.classes].sort().join(".")}[${[...e.attrs]
    .sort()
    .map(([k, v]) => `${k}=${v}`)
    .join(",")}]`;

export interface Computed {
  /** The value the cascade gives in every state of the element. */
  definite: Map<string, Won>;
  /** Values that win in some state (a hover, a `:has`, an unknown media feature). */
  conditional: Map<string, Won[]>;
  /** Custom properties, inherited. */
  vars: Map<string, string>;
}

/** Rules indexed by the classes their subject compound requires; rules without one are generic. */
export class Sheet {
  readonly rules: CssRule[];
  readonly keyframes: Keyframes[];
  private byClass = new Map<string, CssRule[]>();
  private generic: CssRule[] = [];
  private cache = new Map<string, Computed>();

  constructor(css: string) {
    const parsed = parseStylesheet(css);
    this.rules = parsed.rules;
    this.keyframes = parsed.keyframes;
    for (const rule of this.rules) {
      const keys = new Set<string>();
      let generic = false;
      for (const sel of rule.selectors) {
        const cx = parseComplex(sel);
        const last = cx.compounds[cx.compounds.length - 1];
        const own =
          last?.parts.filter((p): p is Extract<Simple, { k: "class" }> => p.k === "class").map((p) => p.name) ?? [];
        if (own.length > 0) {
          keys.add(own[0] as string);
          continue;
        }
        const alts = last?.parts.find((p) => p.k === "pseudo" && ["is", "where"].includes(p.name) && p.arg);
        if (alts && alts.k === "pseudo" && alts.arg) {
          const firsts = splitTop(alts.arg, ",").map((a) => {
            const c = parseComplex(a);
            const tail = c.compounds[c.compounds.length - 1];
            return tail?.parts.find((p) => p.k === "class") as { name: string } | undefined;
          });
          if (firsts.every(Boolean)) {
            for (const f of firsts) keys.add((f as { name: string }).name);
            continue;
          }
        }
        generic = true;
      }
      if (generic) this.generic.push(rule);
      for (const k of keys) {
        let list = this.byClass.get(k);
        if (!list) {
          list = [];
          this.byClass.set(k, list);
        }
        list.push(rule);
      }
    }
  }

  private candidates(e: El): CssRule[] {
    const set = new Set<CssRule>(this.generic);
    for (const c of e.classes) for (const r of this.byClass.get(c) ?? []) set.add(r);
    return [...set].sort((a, b) => a.order - b.order);
  }

  /** The cascade for the last element of `path` (or its pseudo element) in `env`. */
  compute(path: readonly El[], env: MediaEnv, pseudo: string | null = null): Computed {
    const cacheKey = `${path.map(elKey).join(">")}|${env.width}|${env.height}|${env.coarse}|${pseudo}`;
    const hit = this.cache.get(cacheKey);
    if (hit) return hit;
    const parentVars =
      pseudo !== null
        ? this.compute(path, env, null).vars
        : path.length > 1
          ? this.compute(path.slice(0, -1), env, null).vars
          : new Map<string, string>();
    const definite = new Map<string, Won>();
    const conditional = new Map<string, Won[]>();
    const e = path[path.length - 1] as El;
    for (const rule of this.candidates(e)) {
      const cond = ruleConditionTri(rule, env);
      if (cond === F) continue;
      let best: Tri = F;
      let spec = 0;
      for (const sel of rule.selectors) {
        const t = selectorTri(sel, path, pseudo);
        if (t === F) continue;
        const sp = specificity(sel);
        if (t > best || (t === best && sp > spec)) {
          best = t;
          spec = sp;
        }
      }
      const tri = and3(best, cond);
      if (tri === F) continue;
      rule.decls.forEach((d, index) => {
        const won: Won = { value: d.value, rule, rank: rankOf(rule, d, spec, index) };
        if (tri === T) {
          const prev = definite.get(d.prop);
          if (!prev || beats(won.rank, prev.rank)) definite.set(d.prop, won);
        } else {
          const list = conditional.get(d.prop) ?? [];
          list.push(won);
          conditional.set(d.prop, list);
        }
      });
    }
    for (const [prop, list] of conditional) {
      const def = definite.get(prop);
      conditional.set(
        prop,
        list.filter((w) => !def || beats(w.rank, def.rank)),
      );
    }
    const vars = new Map(parentVars);
    for (const [prop, won] of definite) if (prop.startsWith("--")) vars.set(prop, won.value);
    const out = { definite, conditional, vars };
    this.cache.set(cacheKey, out);
    return out;
  }
}

/** `var(--x, fallback)` resolved with `vars`; null when a variable has no value and no fallback. */
export function resolveVars(value: string, vars: ReadonlyMap<string, string>, depth = 0): string | null {
  if (depth > 20) return null;
  let out = "";
  let i = 0;
  while (i < value.length) {
    const at = value.indexOf("var(", i);
    if (at < 0) {
      out += value.slice(i);
      break;
    }
    out += value.slice(i, at);
    const end = closing(value, at + 3);
    const inner = value.slice(at + 4, end);
    const [name, ...rest] = splitTop(inner, ",");
    const fallback = rest.length ? rest.join(",").trim() : null;
    const own = vars.get((name ?? "").trim());
    const pick = own !== undefined ? own : fallback;
    if (pick === null) return null;
    const resolved = resolveVars(pick, vars, depth + 1);
    if (resolved === null) return null;
    out += resolved;
    i = end + 1;
  }
  return out;
}

/** The custom properties a value actually reads once resolved with `vars` (a fallback counts only when it is taken). */
export function usedVars(value: string, vars: ReadonlyMap<string, string>, depth = 0): string[] {
  if (depth > 20) return [];
  const out: string[] = [];
  let i = 0;
  while (i < value.length) {
    const at = value.indexOf("var(", i);
    if (at < 0) break;
    const end = closing(value, at + 3);
    const [name, ...rest] = splitTop(value.slice(at + 4, end), ",");
    const key = (name ?? "").trim();
    const own = vars.get(key);
    if (own !== undefined) out.push(key, ...usedVars(own, vars, depth + 1));
    else if (rest.length) out.push(...usedVars(rest.join(","), vars, depth + 1));
    i = end + 1;
  }
  return out;
}

const NAMED_OPAQUE = new Set(["black", "white", "red", "green", "blue", "gray", "grey", "silver", "canvas", "window"]);

/** A color's alpha: 0 to 1, or null when it can't be told (currentColor, color-mix, a system color). */
export function alphaOf(color: string): number | null {
  const c = color.trim().toLowerCase();
  if (c === "transparent") return 0;
  if (NAMED_OPAQUE.has(c)) return 1;
  let m = /^#([0-9a-f]{3,8})$/.exec(c);
  if (m) {
    const h = m[1] as string;
    if (h.length === 3 || h.length === 6) return 1;
    if (h.length === 4) return Number.parseInt(h.slice(3) + h.slice(3), 16) / 255;
    if (h.length === 8) return Number.parseInt(h.slice(6), 16) / 255;
    return null;
  }
  m = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\((.*)\)$/.exec(c);
  if (m) {
    const inner = m[1] as string;
    const slash = inner.split("/");
    const parts = inner.includes(",") ? inner.split(",") : (slash[0] ?? "").trim().split(/\s+/);
    const alpha = slash.length > 1 ? slash[1] : inner.includes(",") && parts.length === 4 ? parts[3] : null;
    if (alpha === null || alpha === undefined) return 1;
    const a = alpha.trim();
    return a.endsWith("%") ? Number.parseFloat(a) / 100 : Number.parseFloat(a);
  }
  return null;
}

/** Whether a resolved `background` is opaque all over: one of its layers is a color or gradient with no alpha. */
export function opaqueBackground(value: string | null): boolean {
  if (!value) return false;
  const v = value.trim().toLowerCase();
  if (v === "none" || v === "0 0" || v === "transparent" || v === "initial" || v === "unset") return false;
  for (const layer of splitTop(v, ",")) {
    const colors = [
      ...layer.matchAll(
        /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|oklab|lab|lch)\([^)]*\)|\btransparent\b|\b(?:black|white)\b/g,
      ),
    ].map((x) => x[0]);
    if (colors.length === 0) continue;
    const alphas = colors.map(alphaOf);
    if (alphas.every((a) => a === 1)) return true;
  }
  return false;
}

/** Whether a resolved `backdrop-filter` blurs (a `blur()` above 0). */
export function blurs(value: string | null): boolean {
  if (!value) return false;
  return [...value.matchAll(/blur\(\s*([\d.]+)/g)].some((m) => Number.parseFloat(m[1] as string) > 0);
}

export interface CssConfig {
  theme: "dark" | "light";
  desktop: "none" | "windows" | "mac" | "linux";
  shape: "lab";
  breakpoint: "desktop" | "tablet" | "mobile";
}

export const BREAKPOINT_WIDTHS: Record<CssConfig["breakpoint"], number[]> = {
  desktop: [1280, 1440, 1920],
  tablet: [761, 900, 1024, 1279],
  mobile: [320, 390, 760],
};

function htmlOf(c: CssConfig): El {
  const attrs: Record<string, string> = { "data-theme": c.theme, "data-shape": c.shape };
  if (c.desktop !== "none") attrs["data-desktop"] = c.desktop;
  return el("html", [], attrs);
}

/** The fixed chrome of the lab's shell, as paths from `<html>`. */
export function chromePaths(c: CssConfig): Record<string, El[]> {
  const shell = [htmlOf(c), el("body"), el("div", [], {}, "root"), el("div", ["shell"], { "data-shape": "lab" })];
  const pages = [...shell, el("div", ["shell__work"]), el("div", ["shell__pages"])];
  const chat = [...pages, el("main", ["shell__main", "shell__main--chat"])];
  return {
    sidebar: [...shell, el("nav", ["sidebar", "lab-side"])],
    pages,
    header: [...chat, el("header", ["channel__header", "lab-head"])],
    composer: [...chat, el("div", ["channel__composer"]), el("div", ["ac-composer"])],
  };
}

export function* cssConfigs(): Generator<CssConfig> {
  for (const theme of ["dark", "light"] as const)
    for (const desktop of ["none", "windows", "mac", "linux"] as const)
      for (const breakpoint of ["desktop", "tablet", "mobile"] as const)
        yield { theme, desktop, shape: "lab", breakpoint };
}

const configLabel = (c: CssConfig, width: number) =>
  `theme=${c.theme}, desktop=${c.desktop}, shape=${c.shape}, ${c.breakpoint} (${width}px)`;

interface Surface {
  rendered: boolean;
  blur: string | null;
  background: string | null;
  rule?: CssRule;
}

function surfaceOf(sheet: Sheet, path: El[], env: MediaEnv, pseudo: string | null): Surface {
  const computed = sheet.compute(path, env, pseudo);
  const vars = computed.vars;
  const get = (prop: string) => {
    const won = computed.definite.get(prop);
    return won ? resolveVars(won.value, vars) : null;
  };
  const display = get("display");
  const content = get("content");
  const rendered =
    display !== "none" && (pseudo === null || (content !== null && content !== "none" && content !== "normal"));
  const filter = computed.definite.get("backdrop-filter") ?? computed.definite.get("-webkit-backdrop-filter");
  return {
    rendered,
    blur: filter ? resolveVars(filter.value, vars) : null,
    background: get("background") ?? get("background-color"),
    rule: filter?.rule,
  };
}

const normalizeCss = (t: string) => t.replace(/\s+/g, "").replace(/["']/g, "").toLowerCase();

/**
 * Where a parsed rule came from in the sources: the line of a declaration `prop: value` whose rule's selector (within
 * the lines before it, up to its `{`) names a class of the rule's selectors.
 */
export function sourceOf(rule: CssRule | undefined, prop: string, value?: string): string | undefined {
  if (!rule) return undefined;
  const classes = [
    ...new Set(rule.selectors.flatMap((sel) => [...sel.matchAll(/\.([\w-]+)/g)].map((m) => m[1] as string))),
  ];
  const decl = rule.decls.find((d) => d.prop === prop && (value === undefined || d.value === value));
  if (!decl) return undefined;
  const want = normalizeCss(`${decl.prop}:${decl.value}`);
  for (const f of filesIn(["apps/web/src", "packages/ui/src"], "**/*.css")) {
    const lines = read(f).split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!normalizeCss(lines[i] as string).includes(want)) continue;
      // The selector: lines back to the rule's `{` and the selector lines before it.
      let j = i;
      while (j > 0 && !(lines[j] as string).includes("{")) j--;
      let k = j;
      while (k > 0 && !/[;}]\s*$/.test(lines[k - 1] as string) && !/^\s*$/.test(lines[k - 1] as string)) k--;
      const selector = lines.slice(k, j + 1).join(" ");
      if (classes.length === 0 || classes.some((c) => new RegExp(`\\.${c}(?![\\w-])`).test(selector)))
        return `${f}:${i + 1}`;
    }
  }
  return undefined;
}

export interface CssFinding {
  invariant: string;
  config: string;
  detail: string;
  rule?: CssRule;
}

/** The chrome invariants over every configuration and width: double blur, blur under an opaque own background, and the lab's solid page. */
export function chromeFindings(sheet: Sheet): { explored: number; findings: CssFinding[] } {
  const findings: CssFinding[] = [];
  let explored = 0;
  for (const c of cssConfigs()) {
    const paths = chromePaths(c);
    for (const width of BREAKPOINT_WIDTHS[c.breakpoint]) {
      const env: MediaEnv = { width, height: 900, coarse: c.breakpoint === "mobile" };
      for (const [name, path] of Object.entries(paths)) {
        explored++;
        const own = surfaceOf(sheet, path, env, null);
        if (!own.rendered) continue;
        for (const pseudo of ["before", "after"]) {
          const layer = surfaceOf(sheet, path, env, pseudo);
          if (!layer.rendered || !blurs(layer.blur)) continue;
          if (blurs(own.blur))
            findings.push({
              invariant: "double",
              config: configLabel(c, width),
              detail: `.${[...(path.at(-1) as El).classes].join(".")} (${own.blur}) e seu ::${pseudo} (${layer.blur}) desfocam ao mesmo tempo`,
              rule: layer.rule,
            });
          if (opaqueBackground(own.background))
            findings.push({
              invariant: "hidden",
              config: configLabel(c, width),
              detail: `::${pseudo} de .${[...(path.at(-1) as El).classes].join(".")} desfoca (${layer.blur}) atrás do fundo opaco do próprio painel (${own.background})`,
              rule: layer.rule,
            });
          if (name === "pages" || name === "sidebar")
            findings.push({
              invariant: "lab-solid",
              config: configLabel(c, width),
              detail: `.${[...(path.at(-1) as El).classes].join(".")}::${pseudo} renderiza com backdrop-filter: ${layer.blur} (o lab declara a página e a lateral sólidas: ::before sem conteúdo ou sem blur)`,
              rule: layer.rule,
            });
        }
        if (blurs(own.blur) && opaqueBackground(own.background))
          findings.push({
            invariant: "hidden",
            config: configLabel(c, width),
            detail: `.${[...(path.at(-1) as El).classes].join(".")} desfoca (${own.blur}) sob o próprio fundo opaco (${own.background})`,
            rule: own.rule,
          });
      }
    }
  }
  return { explored, findings };
}

export const OVERLAY_NO_DRAG = [
  ".ni",
  ".thread-panel",
  ".thread-panel__scrim",
  ".members-sheet__scrim",
  ".brw-ac.is-full",
  ".wiki-nav",
  ".wiki__scrim",
  ".shell__scrim",
  '.sidebar[data-open="true"]',
  ".t3-side",
  ".t3-scrim",
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  "dialog[open]",
  "[data-radix-popper-content-wrapper]",
] as const;

function compoundKey(c: Compound): string {
  const parts = c.parts.map((p) => {
    if (p.k === "type") return `T:${p.name}`;
    if (p.k === "univ") return "*";
    if (p.k === "class") return `.${p.name}`;
    if (p.k === "id") return `#${p.name}`;
    if (p.k === "attr") return `[${p.name}${p.op}${p.value ?? ""}${p.insensitive ? "|i" : ""}]`;
    return `:${p.name}(${p.arg ?? ""})`;
  });
  return `${parts.sort().join("")}${c.pseudoElement ? `::${c.pseudoElement}` : ""}`;
}

const OVERLAY_KEY_MAP = new Map<string, string>(
  OVERLAY_NO_DRAG.map((sel) => [compoundKey(parseComplex(sel).compounds[0] as Compound), sel]),
);

function isDesktopHtmlCompound(c: Compound): boolean {
  if (c.pseudoElement !== null || c.parts.length === 0 || c.parts.length > 2) return false;
  const hasHtml = c.parts.some((p) => p.k === "type" && p.name === "html");
  if (!hasHtml) return false;
  return c.parts.every((p) => (p.k === "type" && p.name === "html") || (p.k === "attr" && p.name === "data-desktop"));
}

function matchAllowedOverlays(cx: Complex): string[] | null {
  if (cx.compounds.length === 0) return null;
  if (cx.compounds.length === 2) {
    if (!isDesktopHtmlCompound(cx.compounds[0] as Compound) || cx.combinators[0] !== " ") return null;
  } else if (cx.compounds.length > 2) return null;

  const last = cx.compounds[cx.compounds.length - 1] as Compound;
  if (last.pseudoElement !== null) return null;
  const single = OVERLAY_KEY_MAP.get(compoundKey(last));
  if (single) return [single];
  if (last.parts.length === 1 && last.parts[0]?.k === "pseudo" && last.parts[0].name === "is" && last.parts[0].arg) {
    const matched: string[] = [];
    for (const branch of splitTop(last.parts[0].arg, ",")) {
      const bc = parseComplex(branch);
      if (bc.compounds.length !== 1) return null;
      const key = OVERLAY_KEY_MAP.get(compoundKey(bc.compounds[0] as Compound));
      if (!key) return null;
      matched.push(key);
    }
    return matched.length > 0 ? matched : null;
  }
  return null;
}

/**
 * `-webkit-app-region`: `drag` only on `[data-tauri-drag-region]`, `no-drag` only inside it or on whitelisted top-level
 * overlay containers that can cover the titlebar band (`OVERLAY_NO_DRAG`), which are required in both bundle and `DRAG_CSS`.
 */
export function dragFindings(
  sheet: Sheet,
  extraCss = "",
  opts: { requireOverlays?: boolean } = {},
): { explored: number; findings: string[] } {
  const sheetSrc: { label: "desktop.css" | "DRAG_CSS"; rules: CssRule[]; covered: Set<string> } = {
    label: "desktop.css",
    rules: sheet.rules,
    covered: new Set<string>(),
  };
  const extraSrc: { label: "desktop.css" | "DRAG_CSS"; rules: CssRule[]; covered: Set<string> } = {
    label: "DRAG_CSS",
    rules: parseStylesheet(extraCss).rules,
    covered: new Set<string>(),
  };
  const sources = [sheetSrc, extraSrc];
  const findings: string[] = [];
  let explored = 0;
  for (const src of sources) {
    for (const rule of src.rules)
      for (const d of rule.decls) {
        if (d.prop !== "-webkit-app-region" && d.prop !== "app-region") continue;
        for (const sel of rule.selectors) {
          explored++;
          const cx = parseComplex(sel);
          const at = cx.compounds.findIndex((c) =>
            c.parts.some((p) => p.k === "attr" && p.name === "data-tauri-drag-region"),
          );
          if (at < 0) {
            const overlays = d.value === "no-drag" ? matchAllowedOverlays(cx) : null;
            if (overlays) for (const o of overlays) src.covered.add(o);
            else findings.push(`${sel} { ${d.prop}: ${d.value} } fora de [data-tauri-drag-region]`);
          } else if (d.value === "drag" && at !== cx.compounds.length - 1)
            findings.push(`${sel} { drag } num descendente, não na própria região`);
          else if (d.value === "no-drag" && at === cx.compounds.length - 1)
            findings.push(`${sel} { no-drag } na própria região de arrasto`);
        }
      }
  }
  if (opts.requireOverlays) {
    for (const key of OVERLAY_NO_DRAG) {
      if (!sheetSrc.covered.has(key)) findings.push(`desktop.css não marca ${key} com no-drag`);
      if (extraCss.trim() !== "" && !extraSrc.covered.has(key)) findings.push(`DRAG_CSS não marca ${key} com no-drag`);
    }
  }
  return { explored, findings };
}

/**
 * Clickable `position: fixed` elements whose `top`/`inset` starts inside the 48px titlebar band on desktop
 * and carry no `pointer-events: none` must be covered by `no-drag` (either via `OVERLAY_NO_DRAG` or a documented
 * dialog role/modal scrim/standalone view listed here).
 */
const FIXED_TOP_BAND_SAFE = new Set([
  // Intentional drag handle
  ".titlebar-strip",
  // Elements whose React root carries `role="dialog"` (covered by `[role="dialog"]` in OVERLAY_NO_DRAG)
  ".lv-stage",
  ".sl-present",
  ".search-sheet",
  ".members-sheet",
  ".ac-mo",
  ".ac-mo__close",
  // Modal backdrop scrims (passive `div` overlays without buttons) or standalone views with no desktop titlebar
  ".ac-dialog__scrim",
  ".ac-palette__scrim",
  ".ac-mo__scrim",
  ".sky-boot",
  ".nf",
  ".portal-list-moving__veil",
]);

function fixedInvadesTopBand(decls: Decl[]): boolean {
  const pos = decls
    .find((d) => d.prop === "position")
    ?.value.trim()
    .toLowerCase();
  if (pos !== "fixed") return false;
  const pe = decls
    .find((d) => d.prop === "pointer-events")
    ?.value.trim()
    .toLowerCase();
  if (pe === "none") return false;
  const topDecl = decls
    .find((d) => d.prop === "top")
    ?.value.trim()
    .toLowerCase();
  const insetDecl = decls
    .find((d) => d.prop === "inset")
    ?.value.trim()
    .toLowerCase();
  const rawTop = topDecl ?? (insetDecl ? (insetDecl.split(/\s+/)[0] ?? "") : "");
  if (!rawTop || rawTop === "auto" || rawTop.includes("var(--titlebar-h)")) return false;
  if (rawTop === "0") return true;
  const pxMatch = /^(-?[\d.]+)px$/.exec(rawTop);
  if (pxMatch) return Number.parseFloat(pxMatch[1] ?? "999") < 48;
  if (rawTop.includes("%")) return /^0+%$/.test(rawTop);
  if (rawTop.includes("vh")) return Number.parseFloat(rawTop) < 5;
  if (rawTop.startsWith("calc(")) {
    const plusPx = /([+-]?\s*[\d.]+)px/.exec(rawTop);
    return !plusPx || Number.parseFloat(plusPx[1]?.replace(/\s+/g, "") ?? "999") < 48;
  }
  return false;
}

const DESKTOP_ZOOM_WIDTHS = [549, 640, 768, 873, 1280] as const;

export function fixedTopBandFindings(sheet: Sheet): { explored: number; findings: string[] } {
  const envs: MediaEnv[] = DESKTOP_ZOOM_WIDTHS.map((width) => ({ width, height: 800, coarse: false }));
  const findings: string[] = [];
  let explored = 0;
  for (const rule of sheet.rules) {
    if (!fixedInvadesTopBand(rule.decls)) continue;
    const activeInZoomedDesktop = envs.some((env) => rule.media.every((q) => mediaTri(q, env) !== F));
    if (!activeInZoomedDesktop) continue;
    const hiddenByDefault =
      rule.decls
        .find((d) => d.prop === "visibility")
        ?.value.trim()
        .toLowerCase() === "hidden";
    for (const sel of rule.selectors) {
      explored++;
      const cx = parseComplex(sel);
      if (matchAllowedOverlays(cx)) continue;
      const last = cx.compounds[cx.compounds.length - 1];
      const classes = last ? last.parts.filter((p) => p.k === "class").map((p) => `.${p.name}`) : [];
      if (classes.some((c) => FIXED_TOP_BAND_SAFE.has(c))) continue;
      if (
        classes.some((c) =>
          OVERLAY_KEY_MAP.has(compoundKey({ parts: [{ k: "class", name: c.slice(1) }], pseudoElement: null })),
        )
      ) {
        continue;
      }
      if (hiddenByDefault && classes.some((c) => OVERLAY_NO_DRAG.some((o) => o.startsWith(`${c}[`)))) continue;
      findings.push(
        `${sel} é position:fixed na faixa da titlebar (<48px) sem pointer-events:none nem cobertura no-drag`,
      );
    }
  }
  return { explored, findings };
}

/** No `@keyframes` animates `background-size` (or a `background` shorthand with a size). */
export function keyframeFindings(sheet: Sheet): { explored: number; findings: string[] } {
  const findings: string[] = [];
  for (const k of sheet.keyframes)
    for (const d of k.decls)
      if (d.prop === "background-size" || (d.prop === "background" && /\/\s*[\d.]/.test(d.value)))
        findings.push(`@keyframes ${k.name} anima ${d.prop}: ${d.value}`);
  return { explored: sheet.keyframes.length, findings };
}

/**
 * Text ink never reads a surface token (`--bg`, `--surface…`) into `color`: following `var()` as the cascade resolves
 * it inside the lab's sidebar and page in each theme (a fallback counts only where it is taken), where the glass makes
 * those tokens translucent.
 */
export function inkFindings(sheet: Sheet): {
  explored: number;
  findings: { rule: CssRule; prop: string; detail: string }[];
} {
  const findings: { rule: CssRule; prop: string; detail: string }[] = [];
  let explored = 0;
  const places: { name: "sidebar" | "pages"; theme: "dark" | "light"; vars: ReadonlyMap<string, string> }[] = [];
  for (const theme of ["dark", "light"] as const)
    for (const name of ["sidebar", "pages"] as const) {
      const c: CssConfig = { theme, desktop: "none", shape: "lab", breakpoint: "desktop" };
      const path = chromePaths(c)[name] as El[];
      const vars = sheet.compute(path, { width: 1440, height: 900, coarse: false }, null).vars;
      places.push({ name, theme, vars });
    }
  const surface = /^--(?:bg|surface)(?:-[\w-]+)?$/;
  for (const rule of sheet.rules)
    for (const d of rule.decls) {
      if (!["color", "-webkit-text-fill-color", "caret-color"].includes(d.prop)) continue;
      if (!d.value.includes("var(")) continue;
      explored++;
      const seen: string[] = [];
      for (const place of places) {
        const token = usedVars(d.value, place.vars).find((v) => surface.test(v));
        if (!token) continue;
        const v = resolveVars(`var(${token})`, place.vars);
        const a = v === null ? null : alphaOf(v);
        seen.push(
          `${place.theme} .${place.name === "pages" ? "shell__pages" : "sidebar"}: ${token} = ${v ?? "?"}${a !== null && a < 1 ? ` (alfa ${a.toFixed(2)})` : ""}`,
        );
      }
      if (seen.length)
        findings.push({
          rule,
          prop: d.prop,
          detail: `${rule.selectors.join(", ")} { ${d.prop}: ${d.value} } — ${seen.join("; ")}`,
        });
    }
  return { explored, findings };
}

/** While nobody looks, every endless loop runs once more at most: the pause rule exists and nothing outranks it. */
export function sightPauseFindings(sheet: Sheet): { explored: number; findings: string[] } {
  const findings: string[] = [];
  for (const state of ["away", "hidden"]) {
    for (const pseudo of [null, "before", "after"]) {
      // Any element: one with no class of its own, under the shell.
      const c: CssConfig = { theme: "dark", desktop: "none", shape: "lab", breakpoint: "desktop" };
      const html = htmlOf(c);
      html.attrs.set("data-sight", state);
      const path = [html, el("body"), el("span")];
      const got = sheet.compute(path, { width: 1440, height: 900, coarse: false }, pseudo);
      const won = got.definite.get("animation-iteration-count");
      if (won?.value !== "1" || !((won.rank[0] as number) >= 2))
        findings.push(
          `data-sight=${state}${pseudo ? ` ::${pseudo}` : ""}: animation-iteration-count não é 1 !important`,
        );
    }
  }
  let explored = 6;
  for (const rule of sheet.rules)
    for (const d of rule.decls) {
      explored++;
      if (!d.important) continue;
      if (
        (d.prop === "animation" && /\binfinite\b/.test(d.value)) ||
        (d.prop === "animation-iteration-count" && d.value !== "1")
      )
        findings.push(`${rule.selectors.join(", ")} { ${d.prop}: ${d.value} !important } pode vencer a pausa`);
    }
  return { explored, findings };
}

async function checkCss(): Promise<Result[]> {
  const { builtCss } = await import("../apps/web/test/built-css");
  const sheet = new Sheet(await builtCss("src/styles.css"));
  const results: Result[] = [];
  const g = "b";

  const chrome = chromeFindings(sheet);
  const byKind = (k: string) => chrome.findings.filter((f) => f.invariant === k);
  const firstOf = (list: CssFinding[]) => list[0];
  const titleDouble = "nenhuma superfície fixa do chrome tem backdrop-filter duplo (painel e seu ::before/::after)";
  const titleHidden = "nenhum backdrop-filter do chrome fica oculto sob o fundo opaco do próprio painel";
  const titleLab =
    "shape lab: .shell__pages::before e .sidebar::before nunca vazam blur em nenhum breakpoint (inclusive ≤760px)";
  for (const [id, kind, title] of [
    ["b.chrome-double", "double", titleDouble],
    ["b.chrome-hidden", "hidden", titleHidden],
    ["b.lab-solid", "lab-solid", titleLab],
  ] as const) {
    const list = byKind(kind);
    const f = firstOf(list);
    if (!f) {
      results.push(proved(id, g, title, chrome.explored));
      continue;
    }
    const configs = [...new Set(list.map((x) => x.config.replace(/ \(\d+px\)$/, "")))];
    results.push(
      refuted(
        id,
        g,
        title,
        chrome.explored,
        `${f.config}: ${f.detail} (${list.length} casos em ${configs.length} configurações, ex.: ${configs.slice(0, 3).join(" | ")})`,
        kind === "lab-solid"
          ? `${lineOf("apps/web/src/lab.css", /^ {2}:is\(\.shell__pages, \.shell__main--chat/)} (dentro de @media (min-width: 761px)); blur em ${sourceOf(f.rule, "backdrop-filter")}`
          : sourceOf(f.rule, "backdrop-filter"),
        kind === "lab-solid"
          ? 'mover `html[data-shape="lab"] :is(.shell__pages, …)::before { content: none }` para fora do @media (min-width: 761px) (ou repeti-lo em @media (max-width: 760px))'
          : undefined,
      ),
    );
  }

  let dragExtra = "";
  const mainWindow = read("apps/desktop/electron/main/main-window.ts");
  const dragCss = /const DRAG_CSS\s*=\s*\n?\s*([`"'])([\s\S]*?)\1/.exec(mainWindow);
  if (dragCss) dragExtra = dragCss[2] ?? "";
  const drag = dragFindings(sheet, dragExtra, { requireOverlays: true });
  const dragTitle =
    "regiões de arrasto: drag só em [data-tauri-drag-region], no-drag sem vazar em controles globais e cobrindo overlays de topo (bundle + DRAG_CSS)";
  results.push(
    drag.findings.length === 0
      ? proved("b.drag", g, dragTitle, drag.explored)
      : refuted("b.drag", g, dragTitle, drag.explored, drag.findings.join("; "), "apps/web/src/desktop.css"),
  );

  const fixedTop = fixedTopBandFindings(sheet);
  const fixedTitle =
    "nenhum position:fixed clicável na faixa da titlebar (<48px) nas larguras do desktop (549–1280px) fica sem cobertura no-drag";
  results.push(
    fixedTop.findings.length === 0
      ? proved("b.drag-fixed", g, fixedTitle, fixedTop.explored)
      : refuted(
          "b.drag-fixed",
          g,
          fixedTitle,
          fixedTop.explored,
          fixedTop.findings.join("; "),
          "apps/web/src/desktop.css",
        ),
  );

  const frames = keyframeFindings(sheet);
  const kfTitle = "nenhum @keyframes anima background-size";
  results.push(
    frames.findings.length === 0
      ? proved("b.keyframes", g, kfTitle, frames.explored)
      : refuted("b.keyframes", g, kfTitle, frames.explored, frames.findings.join("; ")),
  );

  const ink = inkFindings(sheet);
  const inkTitle = "nenhuma regra de texto lê --bg/--surface* direto em color:";
  if (ink.findings.length === 0) results.push(proved("b.ink", g, inkTitle, ink.explored));
  else {
    const where = [...new Set(ink.findings.map((f) => sourceOf(f.rule, f.prop) ?? f.rule.selectors.join(", ")))].join(
      ", ",
    );
    results.push(
      refuted(
        "b.ink",
        g,
        inkTitle,
        ink.explored,
        ink.findings.map((f) => f.detail).join(" || "),
        where,
        "usar o token de tinta sobre a tinta (ex.: --on-ink/--bg-solid opaco) em vez de --surface-raised, que o vidro do lab torna translúcido dentro de .sidebar/.shell__pages",
      ),
    );
  }

  const pause = sightPauseFindings(sheet);
  const pauseTitle =
    "data-sight=away|hidden pausa todo loop CSS (1 !important em *, ::before, ::after) e nada o supera";
  results.push(
    pause.findings.length === 0
      ? proved("b.sight-pause", g, pauseTitle, pause.explored)
      : refuted("b.sight-pause", g, pauseTitle, pause.explored, pause.findings.join("; "), "apps/web/src/desktop.css"),
  );
  return results;
}

// ───────────────────────────── (c) security ─────────────────────────────

/** Every kind of command a page might pass to `invoke`: the allowed ones and everything around them. */
export const COMMAND_VECTORS: readonly unknown[] = [
  "__proto__",
  "constructor",
  "toString",
  "hasOwnProperty",
  "valueOf",
  "main:this_mac",
  "THIS_MAC",
  " this_mac",
  "this_mac ",
  "this_mac\u0000",
  "plugin:window|minimize ",
  "plugin:window|set_title",
  "plugin:shell|open",
  "plugin:fs|read_file",
  "",
  42,
  null,
  undefined,
  {},
  { toString: () => "this_mac" },
  ["this_mac"],
  Symbol.iterator,
];

async function checkPreload(): Promise<Result[]> {
  const { MAIN_COMMANDS, CHANNELS } = await import("../apps/desktop/electron/shared/commands");
  const results: Result[] = [];
  const g = "c";
  const exposed = new Map<string, unknown>();
  const invoked: { channel: string; payload: unknown }[] = [];
  const sync: string[] = [];
  const fake = {
    contextBridge: {
      exposeInMainWorld: (name: string, value: unknown) => exposed.set(name, value),
      executeInMainWorld: () => undefined,
    },
    ipcRenderer: {
      sendSync: (channel: string) => {
        sync.push(channel);
        return { version: "0.0.0", platform: "linux", renderer: "gpu", system: null };
      },
      invoke: (channel: string, payload: unknown) => {
        invoked.push({ channel, payload });
        return Promise.resolve({ ok: true, value: null });
      },
    },
  };
  Bun.plugin({
    name: "verify-invariants-electron",
    setup(build) {
      build.module("electron", () => ({ exports: { ...fake, default: fake }, loader: "object" }));
    },
  });
  await import(`../apps/desktop/electron/preload/main-window.ts?verify=${Date.now()}`);

  // The documented contract: six calls (CLAUDE.md: "six calls and no more").
  const documented = /six calls and no more/.test(read("CLAUDE.md")) ? 6 : null;
  const names = Object.keys(MAIN_COMMANDS);
  const channels = Object.values(MAIN_COMMANDS);
  const handled = [
    ...read("apps/desktop/electron/main/main-window.ts").matchAll(/ipcMain\.handle\("(main:[\w:]+)"/g),
  ].map((m) => m[1]);
  const countTitle =
    "preload da janela principal expõe exatamente as 6 chamadas documentadas (e o processo principal atende só essas)";
  const problems: string[] = [];
  if (documented !== null && names.length !== documented)
    problems.push(`MAIN_COMMANDS tem ${names.length}, documentado ${documented}`);
  if (new Set(channels).size !== channels.length) problems.push("canais repetidos");
  if (channels.some((c) => !c.startsWith("main:"))) problems.push("canal fora de main:");
  const extra = handled.filter((h) => !channels.includes(h as string));
  const missing = channels.filter((c) => !handled.includes(c));
  if (extra.length) problems.push(`handlers main:* sem comando: ${extra}`);
  if (missing.length) problems.push(`comandos sem handler: ${missing}`);
  if ([...exposed.keys()].sort().join() !== "__TAURI_INTERNALS__,__agentesDesktop")
    problems.push(`expõe ${[...exposed.keys()]}`);
  if (sync.join() !== CHANNELS.bootInfo) problems.push(`sendSync em ${sync}`);
  results.push(
    problems.length
      ? refuted(
          "c.preload-count",
          g,
          countTitle,
          names.length + handled.length,
          problems.join("; "),
          "apps/desktop/electron/preload/main-window.ts",
        )
      : proved("c.preload-count", g, countTitle, names.length + handled.length),
  );

  // Every command vector: only own names of MAIN_COMMANDS reach IPC, each with only its named field.
  const internals = exposed.get("__TAURI_INTERNALS__") as {
    invoke: (cmd: unknown, args?: unknown) => Promise<unknown>;
  };
  const leaks: string[] = [];
  let cases = 0;
  const argsVectors: unknown[] = [
    undefined,
    null,
    [],
    "x",
    { request: { a: 1 }, theme: "dark", token: "t", items: [], evil: "<script>", __proto__: { polluted: true } },
  ];
  for (const cmd of [...COMMAND_VECTORS, ...names])
    for (const args of argsVectors) {
      cases++;
      invoked.length = 0;
      let refused = false;
      try {
        await internals.invoke(cmd, args);
      } catch (error) {
        refused = error instanceof Error && error.message === "forbidden_command";
      }
      const allowed = typeof cmd === "string" && Object.hasOwn(MAIN_COMMANDS, cmd);
      if (!allowed && (!refused || invoked.length))
        leaks.push(`invoke(${String(typeof cmd === "symbol" ? "Symbol" : JSON.stringify(cmd))}) chegou ao IPC`);
      if (allowed) {
        const call = invoked[0];
        if (!call || call.channel !== MAIN_COMMANDS[cmd as string])
          leaks.push(`${String(cmd)} não chegou ao seu canal`);
        const payload = call?.payload;
        if (payload && typeof payload === "object" && "evil" in (payload as object))
          leaks.push(`${String(cmd)} repassou campos que não nomeia`);
        if (payload && typeof payload === "object" && "polluted" in (payload as object))
          leaks.push(`${String(cmd)} repassou o protótipo`);
      }
    }
  const frozen = [...exposed.values()].every((v) => Object.isFrozen(v));
  if (!frozen) leaks.push("objeto exposto não congelado");
  const vecTitle =
    "invoke recusa todo comando fora de MAIN_COMMANDS (protótipo, caixa, espaços, não-string) e só repassa o campo nomeado";
  results.push(
    leaks.length
      ? refuted(
          "c.preload-invoke",
          g,
          vecTitle,
          cases,
          leaks.slice(0, 5).join("; "),
          lineOf("apps/desktop/electron/preload/main-window.ts", "function invoke("),
        )
      : proved("c.preload-invoke", g, vecTitle, cases),
  );
  return results;
}

/** Hrefs that must never become a link, an app path or an element. */
export const DANGEROUS_HREFS: readonly string[] = [
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  "javascript&colon;alert(1)",
  "java\tscript:alert(1)",
  "\u0000javascript:alert(1)",
  "%6Aavascript:alert(1)",
  "vbscript:msgbox(1)",
  "VBScript:msgbox(1)",
  "data:text/html,<script>alert(1)</script>",
  "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
  "DATA:text/html,x",
  "data:image/svg+xml,<svg onload=alert(1)>",
  "file:///etc/passwd",
  "blob:https://evil.test/x",
  "//evil.test/org/x",
  "/\\evil.test",
  "\\\\evil.test\\share",
  "intent://evil#Intent;end",
  "/org/../../javascript:alert(1)?m=1",
];

/** Markup that must never reach a document as an element. */
export const DANGEROUS_MARKUP: readonly string[] = [
  '<link rel="preconnect" href="https://evil.test">',
  '<link rel="dns-prefetch" href="//evil.test">',
  '<link rel="prerender" href="https://evil.test">',
  '<meta http-equiv="refresh" content="0;url=https://evil.test">',
  '<base href="https://evil.test/">',
  '<a href="javascript:alert(1)">x</a>',
  '<a href="https://evil.test">x</a>',
  '<a xlink:href="javascript:alert(1)">x</a>',
  '<img src="https://evil.test/p.png">',
  '<img src=x onerror="alert(1)">',
  '<svg><image href="https://evil.test/p.png"/></svg>',
  '<svg><use href="https://evil.test/s.svg#a"/></svg>',
  '<iframe src="https://evil.test"></iframe>',
  '<object data="https://evil.test"></object>',
  '<embed src="https://evil.test">',
  '<form action="https://evil.test"><button>x</button></form>',
  '<div style="background:url(https://evil.test/p.png)">x</div>',
  "<style>@import 'https://evil.test/s.css'</style>",
  '<video poster="https://evil.test/p.png"></video>',
  '<script src="https://evil.test/s.js"></script>',
  '<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
  '<span ping="https://evil.test">x</span>',
];

async function checkMarkdown(): Promise<Result[]> {
  const { SAFE_URL, INLINE } = await import("../packages/ui/src/markdown");
  const { parseMessageLink } = await import("../packages/tokens/src/message-links");
  const results: Result[] = [];
  const g = "c";
  const src = read("apps/web/src/lib/markdown.tsx");
  // The renderer's decision for `[label](href)`, read from its source so the model can't drift from it.
  const decision =
    /SAFE_URL\.test\(href\) \?/.test(src) &&
    /parseMessageLink\(href\) \?/.test(src) &&
    /\[\^\)\\s\]\+/.test(src) &&
    !/dangerouslySetInnerHTML/.test(src);
  const leaks: string[] = [];
  let cases = 0;
  if (!decision)
    leaks.push("o renderizador não decide mais por SAFE_URL → parseMessageLink → texto (ou usa innerHTML)");
  for (const href of DANGEROUS_HREFS) {
    for (const written of [`[x](${href})`, href, `<${href}>`, `[x](${href} "t")`]) {
      cases++;
      const m = INLINE.exec(written);
      if (!m) continue;
      if (m[5] && !/^https?:\/\//i.test(m[5])) leaks.push(`URL solta ${JSON.stringify(m[5])}`);
      if (m[4]) {
        const target = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(m[4])?.[2] ?? "";
        if (SAFE_URL.test(target) && !/^(https?:|mailto:)/i.test(target)) leaks.push(`link ${JSON.stringify(target)}`);
        if (!SAFE_URL.test(target) && parseMessageLink(target)) {
          // An app path: it must be a path of this app, never another origin or scheme.
          if (!/^\/org\/[0-9a-f-]{36}\/(c|threads)\/[0-9a-f-]{36}\?/i.test(target))
            leaks.push(`caminho ${JSON.stringify(target)}`);
        }
      }
    }
  }
  for (const href of DANGEROUS_HREFS) {
    cases++;
    if (SAFE_URL.test(href)) leaks.push(`SAFE_URL aceita ${JSON.stringify(href)}`);
    if (parseMessageLink(href) || parseMessageLink(href, ["https://evil.test"]))
      leaks.push(`parseMessageLink aceita ${JSON.stringify(href)}`);
  }
  // Markup in a message is text: parseMarkdown never yields an HTML block, and the renderer writes no raw HTML.
  const { parseMarkdown } = await import("../packages/ui/src/markdown");
  for (const markup of DANGEROUS_MARKUP) {
    cases++;
    const blocks = parseMarkdown(markup);
    if (
      blocks.some(
        (b) =>
          !["paragraph", "heading", "code", "list", "quote", "table", "details", "rule", "embed", "answer"].includes(
            b.type,
          ),
      )
    )
      leaks.push(`bloco ${blocks.map((b) => b.type)}`);
  }
  const title =
    "markdown: nenhum vetor (javascript:, vbscript:, data:text/html, //host, <link preconnect>, <meta refresh>) vira link, caminho do app ou elemento";
  results.push(
    leaks.length
      ? refuted("c.markdown", g, title, cases, leaks.slice(0, 6).join("; "), "packages/ui/src/markdown.ts")
      : proved("c.markdown", g, title, cases),
  );
  return results;
}

/** The DOMPurify configuration mermaid-frame.js gives mermaid, read from the file. */
export function mermaidPurifyConfig(): { FORBID_TAGS: string[]; FORBID_ATTR: string[] } {
  const text = read("apps/web/src/lib/mermaid-frame.js");
  const list = (name: string) =>
    [...(new RegExp(`${name}:\\s*\\[([\\s\\S]*?)\\]`).exec(text)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(
      (m) => m[1] as string,
    );
  return { FORBID_TAGS: list("FORBID_TAGS"), FORBID_ATTR: list("FORBID_ATTR") };
}

/** A Chrome or Chromium to run DOMPurify in (a real HTML parser: happy-dom hoists nodes and lets them through). */
export function findChrome(): string | null {
  const home = process.env.HOME ?? "";
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ...(existsSync(`${home}/.cache/ms-playwright`)
      ? filesIn([`${home}/.cache/ms-playwright`], "chromium-*/chrome-linux*/chrome").map((f) => f)
      : []),
  ];
  return candidates.find((c): c is string => Boolean(c) && existsSync(c as string)) ?? null;
}

/** DOMPurify (the copy mermaid loads) run with `config` over `inputs` in headless Chrome; null without a Chrome. */
export function sanitizeInChrome(inputs: readonly string[], config: object): string[] | null {
  const chrome = findChrome();
  if (!chrome) return null;
  const mermaidDir = join(Bun.resolveSync("mermaid/package.json", join(ROOT, "apps/web")), "..");
  const purifyDir = join(Bun.resolveSync("dompurify/package.json", mermaidDir), "..");
  const purify = readFileSync(join(purifyDir, "dist/purify.min.js"), "utf8");
  const dir = mkdtempSync(join(tmpdir(), "verify-purify-"));
  try {
    const page = join(dir, "page.html");
    // `<` escaped: a vector's own `</script>` must not end the script that carries it.
    const json = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
    const script = `const inputs = ${json(inputs)}; const config = ${json(config)};
const out = inputs.map((x) => String(DOMPurify.sanitize(x, config)));
document.body.textContent = "OUT:" + btoa(unescape(encodeURIComponent(JSON.stringify(out))));`;
    writeFileSync(
      page,
      `<!doctype html><meta charset="utf-8"><body><script>${purify.replace(/<\/script/gi, "<\\/script")}</script><script>${script}</script>`,
    );
    const run = Bun.spawnSync(
      [
        chrome,
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--no-first-run",
        `--user-data-dir=${join(dir, "profile")}`,
        "--dump-dom",
        `file://${page}`,
      ],
      { stdout: "pipe", stderr: "ignore", timeout: 60_000 },
    );
    const encoded = /OUT:([A-Za-z0-9+/=]+)/.exec(run.stdout.toString())?.[1];
    if (!encoded) return null;
    return JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as string[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * What reaches a document from sanitized markup that must not: an element that loads or navigates by itself, or such
 * an attribute. A `<form>` left without `action` posts nowhere but its own frame, and the sandbox has no `allow-forms`.
 */
export function dangerIn(html: string): string | null {
  const out = html.toLowerCase();
  return (
    /<(link|meta|base|iframe|object|embed|img|image|svg|use|style|script|video|audio|source|picture|input)\b/.exec(
      out,
    )?.[0] ??
    /\s(href|xlink:href|src|srcset|style|action|formaction|poster|ping|background|data|on\w+)\s*=/.exec(out)?.[0] ??
    (/javascript:|url\(/.test(out) ? "javascript:/url(" : null)
  );
}

async function checkMermaid(): Promise<Result[]> {
  const results: Result[] = [];
  const g = "c";
  const config = mermaidPurifyConfig();
  const leaks: string[] = [];
  let cases = 0;
  const mermaidLabels = (markup: string) => [
    markup,
    `${markup}<b>label</b>`,
    `<div>${markup}</div>`,
    `<p><span>${markup}</span></p>`,
  ];
  const inputs = DANGEROUS_MARKUP.flatMap(mermaidLabels);
  const sanitized = sanitizeInChrome(inputs, config);
  let engine: string;
  if (sanitized) {
    engine = "DOMPurify no Chrome headless";
    inputs.forEach((input, i) => {
      cases++;
      const bad = dangerIn(sanitized[i] ?? "");
      if (bad) leaks.push(`${JSON.stringify(input)} → ${bad}`);
    });
  } else {
    // No Chrome here: every vector's element or attribute must be on the frame's forbidden lists.
    engine = "listas FORBID (sem Chrome)";
    for (const markup of DANGEROUS_MARKUP) {
      cases++;
      const tag = /^<([\w-]+)/.exec(markup)?.[1]?.toLowerCase() ?? "";
      const attrs = [...markup.matchAll(/\s([\w:-]+)=/g)].map((m) => (m[1] as string).toLowerCase());
      const tagSafe = config.FORBID_TAGS.includes(tag) || ["a", "div", "span", "math", "form"].includes(tag);
      const risky = attrs.filter((a) => !["rel", "content", "http-equiv"].includes(a) && !/^on/.test(a));
      const attrsSafe = risky.every((a) => config.FORBID_ATTR.includes(a));
      const handlers = attrs.some((a) => /^on/.test(a));
      if (!(tagSafe && attrsSafe) || (handlers && !config.FORBID_TAGS.includes(tag)))
        if (!["meta", "base", "script", "form"].includes(tag)) leaks.push(`${markup}: fora das listas`);
    }
  }
  // The frame itself: its CSP and sandbox as `mermaidFrameDocument` writes them (mermaid.ts loads mermaid's bundle,
  // which only runs in a browser, so the template is read from the source and filled in here).
  const src = read("apps/web/src/lib/mermaid.ts");
  const scripts = ["https://app.test/assets/mermaid.js", "https://app.test/assets/mermaid-frame.js"];
  const head = /const head = `([^`]*)`;/.exec(src)?.[1]?.replace(/\$\{scripts\.join\(" "\)\}/, scripts.join(" ")) ?? "";
  const csps = [...head.matchAll(/http-equiv="Content-Security-Policy" content="([^"]*)"/g)].map((m) => m[1] as string);
  const innerCsp = /const drawing = head \+/.test(src) ? csps[0] : undefined;
  if (csps.length !== 1) leaks.push(`o documento do frame tem ${csps.length} CSPs`);
  for (const csp of [...csps, innerCsp ?? "(nenhuma)"]) {
    cases++;
    const directives = new Map(
      csp
        .split(";")
        .map((d) => d.trim().split(/\s+/))
        .map(([k, ...v]) => [k as string, v]),
    );
    const scriptSrc = directives.get("script-src") ?? [];
    if (directives.get("default-src")?.join(" ") !== "'none'") leaks.push(`CSP sem default-src 'none': ${csp}`);
    if (scriptSrc.some((x) => !scripts.includes(x))) leaks.push(`script-src além dos dois scripts: ${scriptSrc}`);
    if ((directives.get("img-src") ?? []).some((x) => x !== "data:")) leaks.push(`img-src além de data:: ${csp}`);
    for (const open of ["connect-src", "frame-src", "child-src", "font-src", "media-src", "object-src", "prefetch-src"])
      if (directives.has(open)) leaks.push(`CSP abre ${open}`);
  }
  cases++;
  const sandbox = /const SANDBOX = "([^"]*)"/.exec(src)?.[1];
  const usesSandbox =
    /<iframe sandbox="\$\{SANDBOX\}"/.test(src) &&
    /el\.sandbox\.value = SANDBOX|setAttribute\("sandbox", SANDBOX\)|sandbox = SANDBOX/.test(src);
  if (sandbox !== "allow-scripts" || !usesSandbox)
    leaks.push(`sandbox "${sandbox}" (usado nos dois frames: ${usesSandbox})`);
  cases++;
  if (!/if \(source !== page\) return;/.test(read("apps/web/src/lib/mermaid-frame.js")))
    leaks.push("o frame responde a quem não é a página");
  if ((src.match(/source !== (?:host\.window\(\)|frame\.host\.window\(\))/g) ?? []).length < 2)
    leaks.push("a página aceita mensagens de outro frame");
  const title = `mermaid: DOMPurify do frame (config real, ${engine}) + CSP + sandbox neutralizam <link preconnect>, <meta refresh>, href/src e url()`;
  results.push(
    leaks.length
      ? refuted("c.mermaid", g, title, cases, leaks.slice(0, 6).join("; "), "apps/web/src/lib/mermaid-frame.js")
      : proved("c.mermaid", g, title, cases),
  );
  return results;
}

// ───────────────────────────── main ─────────────────────────────

export async function verifyAll(only?: readonly string[]): Promise<Result[]> {
  const checks: [string, () => Promise<Result[]>][] = [
    ["sight", checkSight],
    ["timeline", checkTimelineWindow],
    ["runs", checkRuns],
    ["cover", checkCover],
    ["css", checkCss],
    ["preload", checkPreload],
    ["markdown", checkMarkdown],
    ["mermaid", checkMermaid],
  ];
  const results: Result[] = [];
  for (const [name, check] of checks) {
    if (only && !only.includes(name)) continue;
    results.push(...(await check()));
  }
  return results;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const only = args.filter((a) => !a.startsWith("--"));
  const started = performance.now();
  const results = await verifyAll(only.length ? only : undefined);
  if (json) console.log(JSON.stringify(results, null, 2));
  else {
    for (const r of results) {
      console.log(
        `${r.verdict === "PROVADO" ? "PROVADO       " : "CONTRAEXEMPLO "} (${r.group}) ${r.title} [${r.explored}]`,
      );
      if (r.counterexample) console.log(`    contraexemplo: ${r.counterexample}`);
      if (r.where) console.log(`    onde: ${r.where}`);
      if (r.fix) console.log(`    correção: ${r.fix}`);
    }
    const bad = results.filter((r) => r.verdict === "CONTRAEXEMPLO").length;
    console.log(
      `\n${results.length - bad} provados, ${bad} contraexemplos, ${Math.round(performance.now() - started)} ms`,
    );
  }
  process.exit(results.some((r) => r.verdict === "CONTRAEXEMPLO") ? 1 : 0);
}
