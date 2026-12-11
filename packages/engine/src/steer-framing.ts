import type { BrainKind } from "./brains/types";

/**
 * Fixed framing block for messages that arrive while a turn is already running (docs/adr/doug-0091-steer-like-lab.md).
 * Hidden from chat (`messages.body` stays untouched) and stripped from `transcript.request` (`withoutSteerNote`) so it
 * never leaks into UI summaries, sibling context, or "Continuar".
 */

export const STEER_NOTE_START = "<talos_steer>";
export const STEER_NOTE_END = "</talos_steer>";

export const STEER_NOTE_BODY =
  "It adds to your current work and does not cancel it. If it asks a question, answer the question first in a short line. If it changes or corrects the work, apply the change from this point. Then continue the unfinished work; do not start it again. Stop the current work only when the message tells you to stop or to do different work.";

export type SteerSender = "user" | "teammate" | "other";

/** Brains whose CLI natively frames live mid-turn user messages when steered on stdin. */
const LIVE_NATIVE_STEER_BRAINS: ReadonlySet<BrainKind> = new Set(["claude_code", "grok"]);

export function steerNote(sender: "user" | "teammate"): string {
  return [
    STEER_NOTE_START,
    `${sender === "user" ? "The user" : "A teammate"} sent the next message while you work on this turn. ${STEER_NOTE_BODY}`,
    STEER_NOTE_END,
  ].join("\n");
}

/**
 * Read after several messages a run takes together before its first reply (it waited for its AI, or they came in a
 * burst). Nothing else says they all still wait: left alone, a small model answers only the last one.
 */
export function unansweredNote(count: number): string {
  return [
    STEER_NOTE_START,
    `${count} messages above are waiting for your reply and none has been answered yet. Answer every one of them in this reply, in order: the last one does not replace the earlier ones. Only where a later one corrects or cancels an earlier one, follow the later.`,
    STEER_NOTE_END,
  ].join("\n");
}

/**
 * Returns the `<talos_steer>` block to prepend to a mid-run message, or null when it should be omitted:
 * - Claude Code / Grok on live steer (native mid-turn framing),
 * - routines and system notices (`sender === "other"`),
 * - user slash commands (`/`).
 */
export function steerNoteFor(
  brain: BrainKind | undefined,
  sender: SteerSender,
  body: string,
  options: { live?: boolean } = {},
): string | null {
  if (options.live && brain && LIVE_NATIVE_STEER_BRAINS.has(brain)) return null;
  if (sender === "other") return null;
  if (sender === "user" && body.trimStart().startsWith("/")) return null;
  return steerNote(sender);
}

/**
 * Natural teammate framing for Claude Code live steers so a colleague's mid-turn message reads as a message from a
 * teammate instead of a `tool_result` or system bracket.
 */
export function steerFramedAsUser(name: string, body: string, attached = ""): string {
  return `Your teammate ${name} sent you this message while you work:\n${body}${attached}`;
}

const STEER_NOTE_PATTERN = /<talos_steer>\r?\n[\s\S]*?\r?\n<\/talos_steer>\r?\n*/g;

/** Removes any `<talos_steer>…</talos_steer>` framing blocks from a string. */
export function withoutSteerNote(text: string): string {
  return text.replace(STEER_NOTE_PATTERN, "").trim();
}
