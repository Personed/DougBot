/**
 * Portal URL/search key constants kept leaf-level so route `validateSearch` stays independent of `lib/portal.ts`.
 */

/**
 * A portal card's id as an address carries it (`?card=`): the bridge's (`c-…`) or the server's own portal's UUID
 * (ADR 9001 §18), the same two the server's routes take.
 */
export const PORTAL_CARD_ID = /^(?:c-[0-9a-f]{6,32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * The four things the overview counts on top, each a filter of the pipeline: what waits on the team (an adjustment
 * asked, or a production day that passed), what the team is making, what is with the client, what is approved and
 * waits for a date.
 */
export const PORTAL_FOCI = ["you", "making", "client", "schedule"] as const;
export type PortalFocus = (typeof PORTAL_FOCI)[number];
