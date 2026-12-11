/**
 * Text waiting to be put in a conversation's composer (⌘K "Pedir a um
 * agente" opens the DM with it). Read with `peekDraft` (render-safe), then
 * `clearDraft` once used.
 *
 * `join`: the text goes after what the person already had in that box, instead of in its place (`draftJoins` tells
 * the composer), so a hand-off from another screen never erases a draft someone was writing.
 */
interface HandedDraft {
  text: string;
  join: boolean;
}

const drafts = new Map<string, HandedDraft>();
const listeners = new Map<string, Set<() => void>>();

export const setDraftFor = (key: string, text: string, options: { join?: boolean } = {}) => {
  drafts.set(key, { text, join: options.join ?? true });
  for (const fn of listeners.get(key) ?? []) fn();
};
export const peekDraft = (key: string) => drafts.get(key)?.text;
/** Whether the waiting text is added after the box's own, or replaces it. */
export const draftJoins = (key: string) => drafts.get(key)?.join ?? false;
export const clearDraft = (key: string) => {
  drafts.delete(key);
};
/** Runs while a DM is already mounted so a newly handed draft reaches its composer at once. */
export const onDraftFor = (key: string, fn: () => void) => {
  const set = listeners.get(key) ?? new Set();
  set.add(fn);
  listeners.set(key, set);
  return () => {
    set.delete(fn);
    if (set.size === 0) listeners.delete(key);
  };
};
