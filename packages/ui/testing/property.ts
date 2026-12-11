/**
 * A small property-testing kit for the tests of every package: a seeded generator (mulberry32), value generators
 * that know how to shrink what they made, `forAll` that runs a property many times and, when one fails, shrinks the
 * input to the smallest that still fails and says the seed to replay it, and `exhaust` for a finite domain checked
 * whole. No dependency: the tests run where the rest run (no network, no package to install).
 */

/** A generator of numbers in [0, 1), the same sequence for the same seed. */
export type Random = () => number;

export function mulberry32(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How a generator makes a value, and the smaller values worth trying when that one fails a property. */
export interface Gen<T> {
  make(rand: Random, size: number): T;
  shrink(value: T): Iterable<T>;
}

const none = function* <T>(_: T): Iterable<T> {};

export function gen<T>(make: (rand: Random, size: number) => T, shrink: (value: T) => Iterable<T> = none): Gen<T> {
  return { make, shrink };
}

/** An integer in [min, max], shrinking toward `min` (or toward 0 when it is in range). */
export function int(min: number, max: number): Gen<number> {
  const target = min <= 0 && max >= 0 ? 0 : min;
  return gen(
    (rand) => min + Math.floor(rand() * (max - min + 1)),
    function* (v) {
      if (v === target) return;
      yield target;
      let gap = Math.trunc((v - target) / 2);
      while (gap !== 0) {
        yield v - gap;
        gap = Math.trunc(gap / 2);
      }
    },
  );
}

export const bool: Gen<boolean> = gen(
  (rand) => rand() < 0.5,
  function* (v) {
    if (v) yield false;
  },
);

export function constant<T>(value: T): Gen<T> {
  return gen(() => value);
}

/** One of `values`, shrinking toward the first. */
export function pick<T>(values: readonly T[]): Gen<T> {
  if (values.length === 0) throw new Error("pick: no values");
  return gen(
    (rand) => values[Math.floor(rand() * values.length)] as T,
    function* (v) {
      const i = values.indexOf(v);
      for (let j = 0; j < i; j++) yield values[j] as T;
    },
  );
}

/** A value of one of the generators; shrinks within the one that made it. */
export function oneOf<T>(...gens: Gen<T>[]): Gen<T> {
  const made = new WeakMap<object, Gen<T>>();
  return gen(
    (rand, size) => {
      const g = gens[Math.floor(rand() * gens.length)] as Gen<T>;
      const v = g.make(rand, size);
      if (typeof v === "object" && v !== null) made.set(v as object, g);
      return v;
    },
    function* (v) {
      const g = typeof v === "object" && v !== null ? made.get(v as object) : undefined;
      if (g) yield* g.shrink(v);
    },
  );
}

export function map<T, U>(g: Gen<T>, f: (value: T) => U): Gen<U> {
  const from = new WeakMap<object, T>();
  return gen(
    (rand, size) => {
      const t = g.make(rand, size);
      const u = f(t);
      if (typeof u === "object" && u !== null) from.set(u as object, t);
      return u;
    },
    function* (u) {
      const t = typeof u === "object" && u !== null ? from.get(u as object) : undefined;
      if (t === undefined) return;
      for (const s of g.shrink(t)) yield remember(f(s), s);
    },
  );
  function remember(u: U, t: T): U {
    if (typeof u === "object" && u !== null) from.set(u as object, t);
    return u;
  }
}

/** A list up to `max` long (and up to the run's size), shrinking by dropping items, then by shrinking each. */
export function array<T>(item: Gen<T>, { min = 0, max = 20 }: { min?: number; max?: number } = {}): Gen<T[]> {
  return gen(
    (rand, size) => {
      const top = Math.max(min, Math.min(max, size));
      const n = min + Math.floor(rand() * (top - min + 1));
      return Array.from({ length: n }, () => item.make(rand, size));
    },
    function* (list) {
      if (list.length > min) {
        yield list.slice(0, min);
        for (let i = 0; i < list.length; i++) yield [...list.slice(0, i), ...list.slice(i + 1)];
      }
      for (let i = 0; i < list.length; i++)
        for (const s of item.shrink(list[i] as T)) yield [...list.slice(0, i), s, ...list.slice(i + 1)];
    },
  );
}

const ALPHABET = "abcdefghijklmnopqrstuvwxyz ABCXYZ0129-_*#`>[]()!@\n";

/** A string of `alphabet`'s characters, shrinking shorter. */
export function string({
  min = 0,
  max = 24,
  alphabet = ALPHABET,
}: {
  min?: number;
  max?: number;
  alphabet?: string;
} = {}): Gen<string> {
  const chars = [...alphabet];
  return map(array(pick(chars), { min, max }), (cs) => cs.join(""));
}

/** An object whose fields come from their generators, shrinking one field at a time. */
export function record<T extends Record<string, unknown>>(fields: { [K in keyof T]: Gen<T[K]> }): Gen<T> {
  const names = Object.keys(fields) as (keyof T)[];
  return gen(
    (rand, size) => {
      const out = {} as T;
      for (const k of names) out[k] = fields[k].make(rand, size);
      return out;
    },
    function* (v) {
      for (const k of names) for (const s of fields[k].shrink(v[k])) yield { ...v, [k]: s };
    },
  );
}

/** A tuple of generators. */
export function tuple<T extends unknown[]>(...gens: { [K in keyof T]: Gen<T[K]> }): Gen<T> {
  return gen(
    (rand, size) => gens.map((g) => g.make(rand, size)) as T,
    function* (v) {
      for (let i = 0; i < gens.length; i++)
        for (const s of (gens[i] as Gen<unknown>).shrink(v[i])) {
          const next = [...v] as T;
          next[i] = s;
          yield next;
        }
    },
  );
}

export interface ForAllOptions {
  /** How many inputs to try (200 by default: every property of the suite runs at least that many). */
  runs?: number;
  /** The seed; `PROPERTY_SEED` in the environment replays a failure. */
  seed?: number;
  /** The largest size a generator is asked for. */
  maxSize?: number;
  /** How many shrink steps at most. */
  maxShrinks?: number;
}

/** What `forAll` throws: the seed, the run, the input as found and as shrunk, and the property's own error. */
export class PropertyFailure extends Error {
  constructor(
    readonly seed: number,
    readonly run: number,
    readonly original: unknown,
    readonly shrunk: unknown,
    override readonly cause: unknown,
  ) {
    super(
      `Property failed (seed ${seed}, run ${run}).\nShrunk counterexample: ${show(shrunk)}\nOriginal: ${show(original)}\n${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
  }
}

function show(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, x) => (x instanceof Map ? [...x] : x instanceof Set ? [...x] : x));
  } catch {
    return String(v);
  }
}

const envSeed = (): number | undefined => {
  const raw = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PROPERTY_SEED;
  const n = raw ? Number(raw) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
};

function fails<T>(prop: (value: T) => unknown, value: T): { failed: false } | { failed: true; error: unknown } {
  try {
    const out = prop(value);
    if (out === false) return { failed: true, error: new Error("the property returned false") };
    return { failed: false };
  } catch (error) {
    return { failed: true, error };
  }
}

/**
 * Runs `prop` on `runs` inputs made by `g`. A property fails by throwing (an `expect`) or returning false; the input is
 * then shrunk and a `PropertyFailure` thrown. Returns how many runs passed.
 */
export function forAll<T>(g: Gen<T>, prop: (value: T) => unknown, options: ForAllOptions = {}): number {
  const runs = options.runs ?? 200;
  const seed = options.seed ?? envSeed() ?? 0x5eed;
  const maxSize = options.maxSize ?? 30;
  const rand = mulberry32(seed);
  for (let run = 0; run < runs; run++) {
    const size = Math.max(1, Math.round((maxSize * (run + 1)) / runs));
    const value = g.make(rand, size);
    const first = fails(prop, value);
    if (!first.failed) continue;
    let smallest = value;
    let error = first.error;
    let budget = options.maxShrinks ?? 2_000;
    let progress = true;
    while (progress && budget > 0) {
      progress = false;
      for (const candidate of g.shrink(smallest)) {
        if (--budget <= 0) break;
        const again = fails(prop, candidate);
        if (again.failed) {
          smallest = candidate;
          error = again.error;
          progress = true;
          break;
        }
      }
    }
    throw new PropertyFailure(seed, run, value, smallest, error);
  }
  return runs;
}

/** Every combination of the finite domains, in order: the model checker's state space. */
export function* product<T extends unknown[]>(...domains: { [K in keyof T]: readonly T[K][] }): Generator<T> {
  const lists = domains as readonly unknown[][];
  if (lists.some((d) => d.length === 0)) return;
  const index = lists.map(() => 0);
  while (true) {
    yield index.map((i, k) => (lists[k] as unknown[])[i]) as T;
    let k = lists.length - 1;
    while (k >= 0) {
      index[k] = (index[k] as number) + 1;
      if ((index[k] as number) < (lists[k] as unknown[]).length) break;
      index[k] = 0;
      k--;
    }
    if (k < 0) return;
  }
}

/**
 * Checks `prop` on every state of a finite space. Returns the number of states checked when all hold, or throws with
 * the first counterexample.
 */
export function exhaust<T>(states: Iterable<T>, prop: (state: T) => unknown): number {
  let n = 0;
  for (const state of states) {
    const out = fails(prop, state);
    if (out.failed)
      throw new Error(
        `Counterexample after ${n} states: ${show(state)}\n${out.error instanceof Error ? out.error.message : out.error}`,
      );
    n++;
  }
  return n;
}

/** The first state of a finite space where `prop` fails, or null: for a test that expects a counterexample. */
export function counterexample<T>(states: Iterable<T>, prop: (state: T) => unknown): T | null {
  for (const state of states) if (fails(prop, state).failed) return state;
  return null;
}
