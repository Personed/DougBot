import { DOUG_RIGHT_HAND, offeredDougAgents } from "./index";

/**
 * The business types a company's workspace picks from (the onboarding's first step and the gallery), each a template
 * that makes the Doug team with the agents that business needs (docs/adr/doug-0051-team-by-business.md). The other
 * agents stay in the list, unchecked, a tap away.
 */
export const BUSINESSES = [
  "agency",
  "store",
  "clinic",
  "software",
  "support",
  "services",
  "realestate",
  "infoproduct",
  "creator",
] as const;
export type Business = (typeof BUSINESSES)[number];

/** MARK and the traffic team that answers to him: paid ads come as one group. */
const TRAFFIC = () =>
  offeredDougAgents().flatMap((a) => (a.handle === "mark" || a.team === "trafego" ? [a.handle] : []));

/** Each business's agents by handle, besides the DOUG, who is always there; `all` is every one. */
const PICKS: Record<Business, "all" | readonly (string | typeof TRAFFIC)[]> = {
  agency: "all",
  store: [TRAFFIC, "rosa", "social-media", "chess", "joao", "kiara"],
  clinic: ["social-media", "rosa", "joao", "kiara"],
  software: ["junin", "chess", "joao", "social-media"],
  support: ["kiara", "social-media"],
  services: ["social-media", "rosa", "chess", "joao", "kiara"],
  realestate: ["sony", "rosa", "social-media", "joao"],
  infoproduct: ["sony", "chess", "nina", TRAFFIC, "social-media"],
  creator: ["sony", "social-media", "chess", "nina"],
};

/** The handles a business's Doug team is made with, the DOUG first, in the material's order. */
export function dougPicksFor(business: Business): string[] {
  const all = offeredDougAgents().map((a) => a.handle);
  const pick = PICKS[business];
  if (pick === "all") return all;
  const wanted = new Set<string>([DOUG_RIGHT_HAND, ...pick.flatMap((p) => (typeof p === "string" ? [p] : p()))]);
  return all.filter((h) => wanted.has(h));
}

/** Every business's handles, for the apps to check the right agents on the team step. */
export const dougPicks = (): Record<Business, string[]> =>
  Object.fromEntries(BUSINESSES.map((b) => [b, dougPicksFor(b)])) as Record<Business, string[]>;
