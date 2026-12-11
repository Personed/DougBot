type Tree = Record<string, unknown>;

const isTree = (v: unknown): v is Tree => typeof v === "object" && v !== null && !Array.isArray(v);

export type DeepMerge<A, B> = A extends object
  ? B extends object
    ? {
        [K in keyof A | keyof B]: K extends keyof B
          ? K extends keyof A
            ? DeepMerge<A[K], B[K]>
            : B[K]
          : K extends keyof A
            ? A[K]
            : never;
      }
    : B
  : B;

/**
 * Deep merge of string trees: `b` wins on the same leaf, nested objects merge (a language over English). Arrays and
 * functions are leaves.
 */
export function deepMerge<T extends object>(a: T, b: object): T {
  const out: Tree = { ...(a as Tree) };
  for (const [k, v] of Object.entries(b)) {
    const prev = out[k];
    out[k] = isTree(v) && isTree(prev) ? deepMerge(prev, v) : v;
  }
  return out as T;
}

/** Recursive merge combining split boot and rest translation trees with intersected result types. */
export function mergeLocaleTrees<A extends object, B extends object>(a: A, b: B): DeepMerge<A, B> {
  return deepMerge(a as unknown as Tree, b) as unknown as DeepMerge<A, B>;
}
