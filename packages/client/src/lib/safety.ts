import type { ReportReason } from "../api/types";

/** The reasons offered when reporting a message, in the order the sheet lists them (the server's `REPORT_REASONS`). */
export const REPORT_REASONS: readonly ReportReason[] = [
  "spam",
  "harassment",
  "sexual",
  "violence",
  "illegal",
  "harmful_ai",
  "other",
];

/** The longest note a report carries (the server's `REPORT_NOTE_MAX`). */
export const REPORT_NOTE_MAX = 500;

/**
 * Whether to offer "Report" on a message: a message of someone else's, already sent (not the person's own, not one
 * still going out). Agents' messages are reportable: the store rules for AI-generated content ask for it.
 */
export function canReport(
  message: { local?: unknown; author: { type: string; id: string | null } },
  meId: string | null,
) {
  if (message.local) return false; // still going out (or failed): there is nothing to report yet
  return !(message.author.type === "person" && message.author.id === meId);
}

/** Whether a message is from a person the signed-in person blocked (a channel shows it folded, with "Show"). */
export function fromBlocked(
  message: { author: { type: string; id: string | null } },
  blocked: ReadonlySet<string>,
): boolean {
  return message.author.type === "person" && message.author.id !== null && blocked.has(message.author.id);
}
