import { lowerFirst } from "@talos/client/lib/format";

/**
 * The quiet line under an agent's name in a conversation's header (the redesign's `.ctop`): what it does while it
 * works, in green, else only its role, short. No presence word and no second clause: the line fits beside the face
 * and the pill on a 320 phone. Pure, so it is unit-tested.
 */

/** The most a working line keeps before it becomes the plain "trabalhando…". */
export const DOING_MAX = 26;
/** The most a role keeps: its first clause, else its first words up to this. */
export const ROLE_MAX = 22;

/** A role's first clause ("CEO · braço direito" → "CEO", "Design, capas e posts" → "Design"), never cut mid-word. */
export function shortRole(role: string | null | undefined): string | undefined {
  const first = (role ?? "").split(/\s+[·|–—-]\s+|[,;(]|\s+e\s+|\s+and\s+/)[0]?.trim() ?? "";
  if (!first) return undefined;
  if (first.length <= ROLE_MAX) return first;
  const words = first.split(/\s+/);
  let out = "";
  for (const w of words) {
    if (`${out} ${w}`.trim().length > ROLE_MAX) break;
    out = `${out} ${w}`.trim();
  }
  // A cut never ends on a small joining word ("Coordenadora de" → "Coordenadora").
  const kept = out.split(" ");
  while (kept.length > 1 && JOINERS.has((kept.at(-1) ?? "").toLocaleLowerCase())) kept.pop();
  return kept.join(" ") || first.slice(0, ROLE_MAX);
}

/**
 * The right hand's one role word on every screen (its conversation's header, the "···" sheet, its profile, the lists
 * that show its stored role): the role its workspace gave it, else the product's label cut to its first clause.
 */
export function rightHandRole(own: string | null | undefined, label: string): string | undefined {
  return shortRole(own?.trim() || label);
}

const JOINERS = new Set([
  "de",
  "da",
  "do",
  "das",
  "dos",
  "e",
  "a",
  "o",
  "para",
  "com",
  "em",
  "of",
  "the",
  "and",
  "for",
  "to",
  "in",
  "y",
  "del",
  "la",
  "el",
]);

export function agentHeaderLine(
  doing: string | null | undefined,
  role: string | null | undefined,
  working: string,
  locale?: string,
): string | undefined {
  const now = doing?.trim();
  // No "…" after it: the working dots before the line already say it goes on (the mock's `.ctop small`).
  if (now) return now.length <= DOING_MAX ? lowerFirst(now, locale) : working;
  return shortRole(role);
}
