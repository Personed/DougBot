import { ValidationError } from "../errors";

/**
 * "Nunca perguntar" needs a written reason (docs/adr/doug-0152-auditable-ai-governance.md, part 2): an agent that acts
 * without asking is an exception an auditor reads, so whoever sets it says why. The reason stays when the level
 * changes, so Desfazer can put "never" back.
 */
export const NEVER_ASK_REASON_MAX = 1000;

/** A reason as stored: trimmed, null when empty; refused past `NEVER_ASK_REASON_MAX`. */
export function cleanNeverAskReason(reason: string | null | undefined): string | null | undefined {
  if (reason === undefined) return undefined;
  const text = reason?.trim() ?? "";
  if (text.length > NEVER_ASK_REASON_MAX) {
    throw new ValidationError(`The reason is longer than ${NEVER_ASK_REASON_MAX} characters`);
  }
  return text || null;
}

/** Refuses "never" when neither the change nor what is stored says why. */
export function requireNeverAskReason(given: string | null | undefined, stored: string | null | undefined) {
  if (given?.trim() || (given === undefined && stored?.trim())) return;
  throw new ValidationError(
    'Say why this agent may act without asking before choosing "Never ask"',
    "aiGov.neverAskReasonRequired",
  );
}
