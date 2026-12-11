/**
 * A Marketplace feed item's key in a workspace's Marketplace (docs/adr/doug-0151-marketplace-feed.md): `feed-<id>`
 * beside `builtin-…` and `listing-…`. Apart from `feed.ts` so `origin.ts` stays free of imports back into the engine.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const feedItemKey = (id: string) => `feed-${id}`;

export function feedIdFromKey(itemKey: string): string | null {
  if (!itemKey.startsWith("feed-")) return null;
  const id = itemKey.slice("feed-".length);
  return UUID.test(id) ? id : null;
}
