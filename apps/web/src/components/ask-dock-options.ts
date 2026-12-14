/**
 * What the dock above the composer reads from a request card (`AskDock`), apart so it is tested without a screen.
 *
 * The dock watches its card for changes to its buttons. A card also carries decoration that redraws on its own (the
 * Doug standing on its edge, `.rq__peek`): what changes there is never a button, and the same buttons read again are
 * no new state, so neither redraws the dock.
 */

/** `key`: its place among the card's buttons and its words, so React keeps each one's focus as the card changes. */
export type DockOption = { key: string; label: string; button: HTMLButtonElement; press: () => void };

/** The same options: the same words in the same places, on the same buttons. */
export function sameOptions(a: readonly DockOption[], b: readonly DockOption[]): boolean {
  return a.length === b.length && a.every((o, i) => o.key === b[i]?.key && o.button === b[i]?.button);
}

/** Decoration on the card, never a button: what changes inside it is not the dock's business. */
const DECORATION = ".rq__peek";

/** Whether a change on the card can touch its buttons: false when every record is inside its decoration. */
export function touchesOptions(records: readonly Pick<MutationRecord, "target">[]): boolean {
  return records.some((r) => {
    const target = r.target as Node & { closest?: (s: string) => Element | null; parentElement?: Element | null };
    const at = typeof target.closest === "function" ? target : target.parentElement;
    return !at?.closest?.(DECORATION);
  });
}
