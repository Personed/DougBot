import type { Message } from "../api/types";

type Timed = { createdAt: string; id: string; local?: Message["local"] };

/**
 * A message on its way (`local: "pending"`) was sent just now: after everything the server has, whatever the two
 * clocks say. By time alone, my first of two quick messages, once the server has it (its clock, later than mine),
 * would move under the second still on its way, and back when that one lands.
 */
const sending = (m: Timed) => (m.local === "pending" ? 1 : 0);

export const byTime = (a: Timed, b: Timed) =>
  sending(a) - sending(b) ||
  (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? -1 : 1);

/** Adds (or replaces) a message in a list, keeping it ordered and without duplicates. */
export function upsertMessage(list: Message[] | undefined, message: Message): Message[] {
  const rest = (list ?? []).filter((m) => m.id !== message.id);
  return [...rest, message].sort(byTime);
}
