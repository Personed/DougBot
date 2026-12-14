/**
 * How much of what agents sent to their models came from the provider's prompt cache, for the usage screens
 * (Configurações › Uso, an agent's Uso, people's usage). Read from `usage_records` as it is: `input_tokens` already
 * leaves out the cache's reads and writes on every brain and provider (`capTokens` in `usage-caps.ts`), so the whole
 * prompt is the three summed and the hit rate is the share read from the cache.
 */

/** One group's prompt tokens: fresh input, read from the cache, written to it. */
export interface PromptTokens {
  input: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface PromptCacheStats {
  /** Fresh input tokens, outside the cache. */
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** `inputTokens + cacheReadTokens + cacheWriteTokens`. */
  totalPromptTokens: number;
  /** `cacheReadTokens / totalPromptTokens`, 0–1; null with no prompt tokens at all. */
  cacheHitRate: number | null;
}

const count = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

/** The rows' prompt tokens summed, with the share read from the cache. */
export function promptCacheOf(rows: Iterable<PromptTokens>): PromptCacheStats {
  let input = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  for (const r of rows) {
    input += count(r.input);
    cacheRead += count(r.cacheRead);
    cacheWrite += count(r.cacheWrite);
  }
  const total = input + cacheRead + cacheWrite;
  return {
    inputTokens: input,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    totalPromptTokens: total,
    cacheHitRate: total > 0 ? cacheRead / total : null,
  };
}

/**
 * The rows grouped by `keyOf` (an agent, a model), each with its stats; groups with no prompt tokens left out, the
 * biggest prompt first.
 */
export function promptCacheBy<R extends PromptTokens>(
  rows: Iterable<R>,
  keyOf: (row: R) => string | null,
): { key: string; cache: PromptCacheStats }[] {
  const groups = new Map<string, R[]>();
  for (const r of rows) {
    const key = keyOf(r);
    if (key === null) continue;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  return [...groups]
    .map(([key, list]) => ({ key, cache: promptCacheOf(list) }))
    .filter((g) => g.cache.totalPromptTokens > 0)
    .sort((a, b) => b.cache.totalPromptTokens - a.cache.totalPromptTokens || a.key.localeCompare(b.key));
}
