import type { TFunction } from "i18next";
import type { Agent, HouseTexts, HouseTextsCause } from "../api/types";
import { can } from "./permissions";

/**
 * A server given the house's texts (the Doug team's instructions and house skills) that doesn't have them now
 * (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): what an agent made from them, its page and its owner
 * are told.
 */
export interface HouseAway {
  cause: HouseTextsCause;
  /** The server goes on asking by itself. */
  retrying: boolean;
}

/** Null: the texts are here, or the server was never given them. */
export const houseAwayOf = (texts: HouseTexts | null | undefined): HouseAway | null =>
  texts && texts.state !== "ready" ? { cause: texts.cause ?? "unreadable", retrying: texts.state === "waiting" } : null;

/** How often a screen asks again: soon while the server is still trying, now and then while all is well. */
export function houseAskAgainMs(texts: HouseTexts | null | undefined): number | false {
  if (!texts) return false;
  return texts.state === "waiting" ? 30_000 : 5 * 60_000;
}

/** The sentence for why an agent is without the house's instructions and skills. */
export function houseAwayKey({ cause, retrying }: HouseAway) {
  if (cause === "relay_unreachable") return "dougTeam.away.relayUnreachable" as const;
  if (cause === "relay_refused")
    return retrying ? ("dougTeam.away.relayRefusedRetrying" as const) : ("dougTeam.away.relayRefused" as const);
  if (cause === "relay_off") return "dougTeam.away.relayOff" as const;
  if (cause === "unreadable") return "dougTeam.away.unreadable" as const;
  return "dougTeam.away.opening" as const;
}

/**
 * The line under a reply the server marked as made without the house's material (`meta.houseAway`), or null. The
 * agent is told too, and may say nothing: this is the server's own word.
 */
export const houseAwayReplyLine = (t: TFunction, meta: unknown): string | null =>
  (meta as { houseAway?: unknown } | null | undefined)?.houseAway === true ? t("dougTeam.away.reply") : null;

/**
 * Whether the owner's notice shows: to whoever manages the agents, in a workspace with agents made from the house's
 * material. A server only now opening them says nothing yet.
 */
export const houseNoticeShows = (
  away: HouseAway | null,
  org: Parameters<typeof can>[0],
  agents: readonly Pick<Agent, "houseInstructions">[],
) =>
  away !== null &&
  away.cause !== "opening" &&
  away.cause !== "no_workspace" &&
  can(org, "manage_agents") &&
  agents.some((a) => a.houseInstructions);

/** Whether "Tentar de novo" can do anything: the server is still asking, and this person may ask it to now. */
export const mayAskHouseAgain = (away: HouseAway, org: Parameters<typeof can>[0]) =>
  away.retrying && can(org, "create_agents");
