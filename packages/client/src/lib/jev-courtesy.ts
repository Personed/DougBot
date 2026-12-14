import type { JevCourtesyAsk, JevKey } from "../api/types";

/**
 * TALOS's courtesy week of Jev (docs/adr/doug-0105-jev-courtesy-relay.md), as the apps show it: the consent page's
 * request, the days left, and the owner's daily reminder.
 */

const DAY_MS = 86_400_000;
/** A state, a challenge: 32 random bytes or their SHA-256, base64url. */
const KEY = /^[A-Za-z0-9_-]{43}$/;
const CALLBACK = "/api/app/jev/trial/callback";
/** After the week, the reminder still shows this long, then stops asking. */
const ENDED_REMINDS_MS = 30 * DAY_MS;

/** The consent page's address read: the server that asked and what goes back to it; null when it isn't one. */
export function courtesyAskOf(search: Record<string, unknown>): { origin: string; input: JevCourtesyAsk } | null {
  const { return: back, state, code_challenge: challenge } = search;
  if (typeof back !== "string" || typeof state !== "string" || typeof challenge !== "string") return null;
  if (!KEY.test(state) || !KEY.test(challenge)) return null;
  let url: URL;
  try {
    url = new URL(back);
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.pathname !== CALLBACK || url.search) return null;
  return { origin: url.origin, input: { return: back, state, codeChallenge: challenge } };
}

/** Whole days left, counting today: 0 once it ended. */
export function courtesyDaysLeft(endsAt: string, now = Date.now()) {
  const left = new Date(endsAt).getTime() - now;
  return left <= 0 ? 0 : Math.ceil(left / DAY_MS);
}

/**
 * The owner's reminder: while the week runs (`running`, with the days left), and for a while after it ended with no
 * key of their own (`ended`). Null otherwise.
 */
export function courtesyReminder(
  jev: JevKey | null | undefined,
  now = Date.now(),
): { kind: "running"; days: number; lastDay: boolean } | { kind: "ended" } | null {
  if (!jev?.trial) return null;
  if (jev.source === "trial") {
    const left = new Date(jev.trial.endsAt).getTime() - now;
    return { kind: "running", days: courtesyDaysLeft(jev.trial.endsAt, now), lastDay: left < DAY_MS };
  }
  if (jev.source === null && now - new Date(jev.trial.endsAt).getTime() < ENDED_REMINDS_MS && jev.trial.ended) {
    return { kind: "ended" };
  }
  return null;
}

/** The local day a reminder was hidden on: it shows again the next day. */
export const reminderDay = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
