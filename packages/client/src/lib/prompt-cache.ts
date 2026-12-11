import type { PromptCache } from "../api/types";

/**
 * The prompt cache on the usage screens: the share of what agents sent their AI that the provider read from its
 * cache. The server sends the counts and the rate (`input` leaves the cache's reads and writes out).
 */

/** The hit rate as a percent, 0–100; null when nothing was sent. */
export function cachePercent(cache: Pick<PromptCache, "cacheHitRate" | "totalPromptTokens">): number | null {
  if (cache.totalPromptTokens <= 0 || cache.cacheHitRate === null) return null;
  return Math.max(0, Math.min(100, cache.cacheHitRate * 100));
}

/** Whether there's anything to show: some prompt sent, any of it through a cache. */
export const showsPromptCache = (cache: PromptCache | undefined | null): cache is PromptCache =>
  !!cache && cache.totalPromptTokens > 0 && cache.cacheReadTokens + cache.cacheWriteTokens > 0;
