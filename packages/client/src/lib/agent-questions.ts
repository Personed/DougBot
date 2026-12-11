import type { AgentQuestion } from "../api/types";

/** Whether an agent's question waits on this person: it is for them, or for anyone in the conversation. */
export const questionWaitsOn = (q: Pick<AgentQuestion, "requestedForUserId">, meId: string | null | undefined) =>
  !q.requestedForUserId || q.requestedForUserId === meId;

/**
 * A question's first line or paragraph as its title, the rest as its body: "Como resolvo com o Alex?" over what it
 * found (calm chat's card, docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04). One paragraph is
 * the title alone.
 */
export function questionParts(text: string): { title: string; body: string | null } {
  const trimmed = text.trim();
  const cut = trimmed.indexOf("\n");
  if (cut < 0) return { title: trimmed, body: null };
  const body = trimmed.slice(cut).trim();
  return { title: trimmed.slice(0, cut).trim(), body: body || null };
}

/** The letter of the i-th choice on calm chat's card: A, B, C… */
export const choiceLetter = (i: number) => String.fromCharCode(65 + i);

/** The choice a key picks on calm chat's card: 1 to 9 or its letter; -1 for any other key. */
export function choiceKey(key: string): number {
  if (/^[1-9]$/.test(key)) return Number(key) - 1;
  if (/^[a-z]$/i.test(key)) return key.toUpperCase().charCodeAt(0) - 65;
  return -1;
}
