/**
 * A property-based testing engine for every package's tests, with no dependency: a seeded generator (sfc32, seeded
 * by splitmix32), value generators whose shrinking is part of what they make (each value comes with the smaller
 * values worth trying, so a `map`, a `filter` or a `record` shrinks without knowing how its parts were made), command
 * sequences for state machines, and `forAll`, which runs a property on hundreds of inputs and, on a failure, shrinks
 * the input to the smallest that still fails and says the seed that replays it.
 *
 * Replaying: `PROP_SEED=<seed> bun test <file>` makes every property of the run draw the same inputs again;
 * `PROP_RUNS=<n>` changes how many inputs each property tries (more on a night run, fewer while debugging).
 *
 * Kept apart from `property.ts` (a value-shrinking kit the older suites use) because its shrinking is integrated:
 * a generator built with `map` shrinks through the value it was made from.
 */

// ---------------------------------------------------------------------------------------------------------------
// Random numbers

/** A generator of uniform 32-bit integers, the same sequence for the same seed. */
export interface Rng {
  /** A uniform unsigned 32-bit integer. */
  u32(): number;
  /** A uniform float in [0, 1). */
  float(): number;
  /** A uniform integer in [min, max] (both included). */
  range(min: number, max: number): number;
}

/** splitmix32: spreads a small or patterned seed over sfc32's whole state. */
function splitmix32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
}

/** sfc32 (Small Fast Counting), seeded from `seed` through splitmix32. */
export function rng(seed: number): Rng {
  const mix = splitmix32(seed);
  let a = mix();
  let b = mix();
  let c = mix();
  let d = mix();
  const u32 = () => {
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = ((c << 21) | (c >>> 11)) >>> 0;
    c = (c + t) >>> 0;
    return t >>> 0;
  };
  // Warm up: the first outputs of a counting generator still echo the seed.
  for (let i = 0; i < 12; i++) u32();
  const float = () => u32() / 4294967296;
  return {
    u32,
    float,
    range(min, max) {
      if (max < min) throw new Error(`rng.range: empty range [${min}, ${max}]`);
      const span = max - min + 1;
      if (span <= 4294967296) return min + Math.floor(float() * span);
      // A range wider than 32 bits: two draws.
      return min + Math.floor((u32() * 4294967296 + u32()) % span);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Shrink trees

/** A value with the smaller values worth trying when it fails a property, each with its own smaller ones. */
export interface Shrinkable<T> {
  readonly value: T;
  shrinks(): Iterable<Shrinkable<T>>;
}

const leaf = <T>(value: T): Shrinkable<T> => ({ value, shrinks: () => [] });

function mapTree<T, U>(tree: Shrinkable<T>, f: (value: T) => U): Shrinkable<U> {
  return {
    value: f(tree.value),
    *shrinks() {
      for (const s of tree.shrinks()) yield mapTree(s, f);
    },
  };
}

function filterTrees<T>(trees: Iterable<Shrinkable<T>>, keep: (value: T) => boolean): Iterable<Shrinkable<T>> {
  return {
    *[Symbol.iterator]() {
      for (const t of trees) if (keep(t.value)) yield { value: t.value, shrinks: () => filterTrees(t.shrinks(), keep) };
    },
  };
}

/** A generator: makes a value of up to `size` (lists' lengths, numbers' reach) with its shrink tree. */
export interface Arb<T> {
  generate(random: Rng, size: number): Shrinkable<T>;
}

export function arb<T>(generate: (random: Rng, size: number) => Shrinkable<T>): Arb<T> {
  return { generate };
}

/** The same value every time; nothing to shrink. */
export const constant = <T>(value: T): Arb<T> => arb(() => leaf(value));

/** A value made from another generator's, shrinking through the value it was made from. */
export const map = <T, U>(from: Arb<T>, f: (value: T) => U): Arb<U> =>
  arb((random, size) => mapTree(from.generate(random, size), f));

/** Only the values `keep` accepts (drawn again up to 100 times), shrinking only to accepted values. */
export function filter<T>(from: Arb<T>, keep: (value: T) => boolean): Arb<T> {
  return arb((random, size) => {
    for (let i = 0; i < 100; i++) {
      const t = from.generate(random, size);
      if (keep(t.value)) return { value: t.value, shrinks: () => filterTrees(t.shrinks(), keep) };
    }
    throw new Error("filter: no accepted value in 100 draws; loosen the generator");
  });
}

/** A generator chosen by another generator's value (the chosen one shrinks; the choice stays). */
export const chain = <T, U>(from: Arb<T>, next: (value: T) => Arb<U>): Arb<U> =>
  arb((random, size) => next(from.generate(random, size).value).generate(random, size));

// ---------------------------------------------------------------------------------------------------------------
// Numbers and booleans

/** Candidates from `value` toward `target`: the target first, then halfway, then ever closer. */
function* towards(value: number, target: number): Iterable<number> {
  if (value === target) return;
  yield target;
  let gap = Math.trunc((value - target) / 2);
  while (gap !== 0) {
    yield value - gap;
    gap = Math.trunc(gap / 2);
  }
}

function intTree(value: number, target: number): Shrinkable<number> {
  return {
    value,
    *shrinks() {
      for (const v of towards(value, target)) yield intTree(v, target);
    },
  };
}

/** An integer in [min, max], shrinking toward 0 when it is in range, else toward the bound nearest to 0. */
export function int(min: number, max: number): Arb<number> {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || max < min)
    throw new Error(`int: bad range [${min}, ${max}]`);
  const target = min > 0 ? min : max < 0 ? max : 0;
  return arb((random) => intTree(random.range(min, max), target));
}

/** A natural number in [0, max]; without `max`, up to the run's size (small inputs first). */
export function nat(max?: number): Arb<number> {
  if (max !== undefined) return int(0, max);
  return arb((random, size) => intTree(random.range(0, Math.max(0, size)), 0));
}

/** A finite double in [min, max], shrinking toward the integer nearest to 0 in range, then toward whole numbers. */
export function float(min: number, max: number): Arb<number> {
  const target = min > 0 ? Math.ceil(min) : max < 0 ? Math.floor(max) : 0;
  const tree = (value: number): Shrinkable<number> => ({
    value,
    *shrinks() {
      if (value === target) return;
      yield tree(target);
      const whole = Math.trunc(value);
      if (whole !== value && whole >= min && whole <= max) yield tree(whole);
      const half = target + (value - target) / 2;
      if (Math.abs(half - value) > 1e-9 && half >= min && half <= max) yield tree(half);
    },
  });
  return arb((random) => tree(min + random.float() * (max - min)));
}

export const bool: Arb<boolean> = arb((random) => {
  const v = random.float() < 0.5;
  return { value: v, shrinks: () => (v ? [leaf(false)] : []) };
});

/** One of `values`, shrinking toward the first. */
export function elements<T>(values: readonly T[]): Arb<T> {
  if (values.length === 0) throw new Error("elements: no values");
  const tree = (i: number): Shrinkable<T> => ({
    value: values[i] as T,
    *shrinks() {
      for (const j of towards(i, 0)) yield tree(j);
    },
  });
  return arb((random) => tree(random.range(0, values.length - 1)));
}

/** A value of one of the generators, drawn evenly; it shrinks within the generator that made it. */
export function oneOf<T>(...arbs: Arb<T>[]): Arb<T> {
  if (arbs.length === 0) throw new Error("oneOf: no generators");
  return arb((random, size) => (arbs[random.range(0, arbs.length - 1)] as Arb<T>).generate(random, size));
}

/** A value of one of the generators, drawn by weight. */
export function frequency<T>(...weighted: [weight: number, from: Arb<T>][]): Arb<T> {
  const total = weighted.reduce((n, [w]) => n + w, 0);
  if (!(total > 0)) throw new Error("frequency: no weight");
  return arb((random, size) => {
    let roll = random.float() * total;
    for (const [w, from] of weighted) {
      roll -= w;
      if (roll < 0) return from.generate(random, size);
    }
    const [, last] = weighted[weighted.length - 1] as [number, Arb<T>];
    return last.generate(random, size);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Lists, records, tuples

/** The smaller lists of a list of trees: shorter first (halves, then one item out), then each item shrunk. */
function listTree<T>(items: Shrinkable<T>[], min: number): Shrinkable<T[]> {
  return {
    value: items.map((t) => t.value),
    *shrinks() {
      const n = items.length;
      // Chunks out, biggest first: a long failing sequence loses its irrelevant half in one step.
      for (let chunk = n - min; chunk >= 1; chunk = Math.floor(chunk / 2)) {
        for (let start = 0; start + chunk <= n; start += chunk) {
          if (n - chunk < min) break;
          yield listTree([...items.slice(0, start), ...items.slice(start + chunk)], min);
        }
        if (chunk === 1) break;
      }
      for (let i = 0; i < n; i++)
        for (const s of (items[i] as Shrinkable<T>).shrinks())
          yield listTree([...items.slice(0, i), s, ...items.slice(i + 1)], min);
    },
  };
}

/** A list of `min` to `max` items (never longer than the run's size allows past `min`). */
export function array<T>(item: Arb<T>, { min = 0, max = 30 }: { min?: number; max?: number } = {}): Arb<T[]> {
  return arb((random, size) => {
    const top = Math.max(min, Math.min(max, min + size));
    const n = random.range(min, top);
    const items: Shrinkable<T>[] = [];
    for (let i = 0; i < n; i++) items.push(item.generate(random, size));
    return listTree(items, min);
  });
}

/** A list without two items of the same key, shrinking only to lists that stay so. */
export const uniqueArray = <T>(item: Arb<T>, key: (value: T) => unknown, opts: { min?: number; max?: number } = {}) =>
  filter(
    map(array(item, opts), (list) => {
      const seen = new Set<unknown>();
      return list.filter((v) => {
        const k = key(v);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }),
    (list) => list.length >= (opts.min ?? 0),
  );

function recordTree<T>(fields: [string, Shrinkable<unknown>][]): Shrinkable<T> {
  return {
    value: Object.fromEntries(fields.map(([k, t]) => [k, t.value])) as T,
    *shrinks() {
      for (let i = 0; i < fields.length; i++) {
        const [k, t] = fields[i] as [string, Shrinkable<unknown>];
        for (const s of t.shrinks()) yield recordTree<T>([...fields.slice(0, i), [k, s], ...fields.slice(i + 1)]);
      }
    },
  };
}

/** An object whose fields come from their generators, shrinking one field at a time. */
export function record<T extends Record<string, unknown>>(fields: { [K in keyof T]: Arb<T[K]> }): Arb<T> {
  const names = Object.keys(fields) as (keyof T & string)[];
  return arb((random, size) =>
    recordTree<T>(
      names.map((k) => [k, (fields[k] as Arb<unknown>).generate(random, size)] as [string, Shrinkable<unknown>]),
    ),
  );
}

/** A tuple of generators, shrinking one place at a time. */
export function tuple<T extends unknown[]>(...arbs: { [K in keyof T]: Arb<T[K]> }): Arb<T> {
  const asRecord = record(Object.fromEntries(arbs.map((a, i) => [String(i), a])) as Record<string, Arb<unknown>>);
  return map(asRecord, (r) => arbs.map((_, i) => r[String(i)]) as T);
}

// ---------------------------------------------------------------------------------------------------------------
// Characters and strings

/** Letters, digits, spaces and the punctuation Markdown, mentions, links and crons give meaning to. */
export const ASCII_ALPHABET =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 \n\t!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";

/** One character of `alphabet` (by code point), shrinking toward its first. */
export const char = (alphabet: string = ASCII_ALPHABET): Arb<string> => elements([...alphabet]);

/** A string of `alphabet`'s characters, shrinking shorter, then toward the alphabet's first characters. */
export const string = ({
  min = 0,
  max = 30,
  alphabet = ASCII_ALPHABET,
}: {
  min?: number;
  max?: number;
  alphabet?: string;
} = {}): Arb<string> => map(array(char(alphabet), { min, max }), (cs) => cs.join(""));

/**
 * Characters that broke text handling before: astral emoji (surrogate pairs), joiners and variation selectors,
 * combining marks, right-to-left text and bidirectional controls, zero-width and other format characters, full-width
 * and ideographic dots that browsers read as dots, Cyrillic look-alikes, line and paragraph separators, NUL.
 */
const TRICKY = [
  "\u{1f600}",
  "\u{1f469}\u200d\u{1f4bb}",
  "\u{1f1e7}\u{1f1f7}",
  "\u2764\ufe0f",
  "\u00e9",
  "e\u0301",
  "\u00f1",
  "ß",
  "İ",
  "ـ",
  "שלום",
  "مرحبا",
  "‮",
  "‭",
  "⁦",
  "​",
  "‍",
  "‎",
  "﻿",
  "­",
  "．",
  "。",
  "｡",
  "а",
  "о",
  " ",
  " ",
  "\u0000",
  "全員",
  "漢字",
  "𝔘",
  "\ud800",
];

/**
 * A string mixing ASCII with the tricky characters above and random code points of every plane (a lone surrogate
 * among them now and then): what people paste and agents write.
 */
export function unicodeString({ min = 0, max = 30 }: { min?: number; max?: number } = {}): Arb<string> {
  const piece = frequency<string>(
    [6, char()],
    [3, elements(TRICKY)],
    [1, map(int(0x80, 0x10ffff), (cp) => (cp >= 0xd800 && cp <= 0xdfff ? "�" : String.fromCodePoint(cp)))],
  );
  return map(array(piece, { min, max }), (ps) => ps.join(""));
}

/** A lower-case hexadecimal UUID. */
export const uuid: Arb<string> = map(array(int(0, 15), { min: 32, max: 32 }), (ds) => {
  const h = ds.map((d) => d.toString(16)).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
});

// ---------------------------------------------------------------------------------------------------------------
// Command sequences (state machines)

/** A command for a model-based test: drawn by `commands`, applied to the real system and to its model. */
export interface Command<Model, Real> {
  /** Shown in a counterexample. */
  readonly label: string;
  /** Whether the command may run in this model state (a skipped one is left out of the run). */
  check?(model: Readonly<Model>): boolean;
  /** Applies the command to both and asserts what must hold after it (throws, or returns false, on a failure). */
  run(model: Model, real: Real): unknown;
}

/**
 * A sequence of `min` to `max` commands from the generators, shrinking by dropping chunks and single commands (a
 * shorter sequence that still fails is a clearer story), then by shrinking each command's arguments.
 */
export const commands = <Model, Real>(
  arbs: Arb<Command<Model, Real>>[],
  { min = 0, max = 40 }: { min?: number; max?: number } = {},
): Arb<Command<Model, Real>[]> => array(oneOf(...arbs), { min, max });

/** Runs a command sequence from a fresh model and system; throws at the first command whose checks fail. */
export function runCommands<Model, Real>(
  list: readonly Command<Model, Real>[],
  setup: () => { model: Model; real: Real; teardown?: () => void },
): void {
  const { model, real, teardown } = setup();
  const ran: string[] = [];
  try {
    for (const cmd of list) {
      if (cmd.check && !cmd.check(model)) continue;
      ran.push(cmd.label);
      let ok: unknown;
      try {
        ok = cmd.run(model, real);
      } catch (error) {
        throw new Error(`after [${ran.join(", ")}]: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (ok === false) throw new Error(`after [${ran.join(", ")}]: the command's check returned false`);
    }
  } finally {
    teardown?.();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Running properties

export interface ForAllOptions {
  /** How many inputs (200 by default; `PROP_RUNS` overrides every property's count). */
  runs?: number;
  /** The seed (`PROP_SEED` in the environment wins, so a failure replays). */
  seed?: number;
  /** The largest size asked of a generator; sizes grow from 1 to it across the run. */
  maxSize?: number;
  /** At most this many shrink attempts. */
  maxShrinks?: number;
}

/** What a property's failure says: how to replay it and the smallest input found that still fails. */
export class PropFailure extends Error {
  constructor(
    readonly seed: number,
    readonly run: number,
    readonly shrinkSteps: number,
    readonly original: unknown,
    readonly counterexample: unknown,
    override readonly cause: unknown,
  ) {
    super(
      [
        `Property failed after ${run + 1} run(s) (seed ${seed}; replay with PROP_SEED=${seed}).`,
        `Minimal counterexample (${shrinkSteps} shrink step(s)): ${show(counterexample)}`,
        `Original input: ${show(original)}`,
        `Failure: ${cause instanceof Error ? cause.message : String(cause)}`,
      ].join("\n"),
    );
    this.name = "PropFailure";
  }
}

/** A value as one readable line: strings with their escapes, functions and commands by name. */
export function show(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    return (
      JSON.stringify(value, (_k, v) => {
        if (typeof v === "function") return `[function ${v.name || "anonymous"}]`;
        if (typeof v === "bigint") return `${v}n`;
        if (typeof v === "number" && !Number.isFinite(v)) return String(v);
        if (v instanceof Map) return { map: [...v] };
        if (v instanceof Set) return { set: [...v] };
        if (typeof v === "object" && v !== null) {
          if (seen.has(v)) return "[circular]";
          seen.add(v);
          if ("label" in v && "run" in v && typeof (v as { run: unknown }).run === "function")
            return (v as { label: string }).label;
        }
        return v;
      }) ?? String(value)
    );
  } catch {
    return String(value);
  }
}

type Env = { process?: { env?: Record<string, string | undefined> } };
const envNumber = (name: string): number | undefined => {
  const raw = (globalThis as Env).process?.env?.[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
};

/** The seed every property of this run uses unless it names one: `PROP_SEED`, else a fixed one (CI repeats). */
export const DEFAULT_SEED = 0x0dd5eed;
export const propSeed = (): number => (envNumber("PROP_SEED") ?? DEFAULT_SEED) >>> 0;

function failsOn<T>(property: (value: T) => unknown, value: T): { failed: false } | { failed: true; error: unknown } {
  try {
    const out = property(value);
    if (out === false) return { failed: true, error: new Error("the property returned false") };
    if (out instanceof Promise) throw new Error("forAll: the property returned a Promise; properties are synchronous");
    return { failed: false };
  } catch (error) {
    return { failed: true, error };
  }
}

/** What a passed property reports. */
export interface PropResult {
  seed: number;
  runs: number;
}

/**
 * Runs `property` on inputs made by `from`: it fails by throwing (an `expect`) or returning false. On a failure the
 * input is shrunk (greedily, down its shrink tree) and a `PropFailure` thrown with the seed and the smallest input.
 */
export function forAll<T>(from: Arb<T>, property: (value: T) => unknown, options: ForAllOptions = {}): PropResult {
  const runs = Math.max(1, Math.floor(envNumber("PROP_RUNS") ?? options.runs ?? 200));
  const seed = (envNumber("PROP_SEED") ?? options.seed ?? DEFAULT_SEED) >>> 0;
  const maxSize = options.maxSize ?? 40;
  const random = rng(seed);
  for (let run = 0; run < runs; run++) {
    const size = Math.max(1, Math.round((maxSize * (run + 1)) / runs));
    const tree = from.generate(random, size);
    const first = failsOn(property, tree.value);
    if (!first.failed) continue;
    let smallest = tree;
    let error = first.error;
    let steps = 0;
    let budget = options.maxShrinks ?? 5_000;
    descend: while (budget > 0) {
      for (const candidate of smallest.shrinks()) {
        if (--budget <= 0) break descend;
        const again = failsOn(property, candidate.value);
        if (again.failed) {
          smallest = candidate;
          error = again.error;
          steps++;
          continue descend;
        }
      }
      break;
    }
    throw new PropFailure(seed, run, steps, tree.value, smallest.value, error);
  }
  return { seed, runs };
}

async function failsOnAsync<T>(
  property: (value: T) => unknown,
  value: T,
): Promise<{ failed: false } | { failed: true; error: unknown }> {
  try {
    const out = await property(value);
    if (out === false) return { failed: true, error: new Error("the property returned false") };
    return { failed: false };
  } catch (error) {
    return { failed: true, error };
  }
}

/** `forAll` for a property that awaits (a hook's promises, a render's effects): one input at a time, in order. */
export async function forAllAsync<T>(
  from: Arb<T>,
  property: (value: T) => unknown,
  options: ForAllOptions = {},
): Promise<PropResult> {
  const runs = Math.max(1, Math.floor(envNumber("PROP_RUNS") ?? options.runs ?? 200));
  const seed = (envNumber("PROP_SEED") ?? options.seed ?? DEFAULT_SEED) >>> 0;
  const maxSize = options.maxSize ?? 40;
  const random = rng(seed);
  for (let run = 0; run < runs; run++) {
    const size = Math.max(1, Math.round((maxSize * (run + 1)) / runs));
    const tree = from.generate(random, size);
    const first = await failsOnAsync(property, tree.value);
    if (!first.failed) continue;
    let smallest = tree;
    let error = first.error;
    let steps = 0;
    let budget = options.maxShrinks ?? 2_000;
    descend: while (budget > 0) {
      for (const candidate of smallest.shrinks()) {
        if (--budget <= 0) break descend;
        const again = await failsOnAsync(property, candidate.value);
        if (again.failed) {
          smallest = candidate;
          error = again.error;
          steps++;
          continue descend;
        }
      }
      break;
    }
    throw new PropFailure(seed, run, steps, tree.value, smallest.value, error);
  }
  return { seed, runs };
}

/** A sample of what a generator makes, for looking at it while writing a test. */
export function sample<T>(from: Arb<T>, count = 10, seed = propSeed(), size = 20): T[] {
  const random = rng(seed);
  return Array.from({ length: count }, () => from.generate(random, size).value);
}

/** Every shrink candidate one step down from a value made with `seed`: for the engine's own tests. */
export function shrinksOf<T>(from: Arb<T>, seed: number, size = 20): { value: T; shrinks: T[] } {
  const tree = from.generate(rng(seed), size);
  return { value: tree.value, shrinks: [...tree.shrinks()].map((s) => s.value) };
}
