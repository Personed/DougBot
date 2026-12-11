/**
 * Where a long conversation's mounted rows begin.
 *
 * A conversation that opens at its end mounts only its last rows and adds older ones as the person scrolls up. Rows
 * that arrive at the end must not push the first mounted row out: removing a row above what the person reads, while
 * the list glides down to a new message, leaves the browser to correct the scroll mid-animation, and Chromium on a Mac
 * paints that as the list jumping back up and the new message going blank for a few frames. So the start only moves
 * back (older rows mounted) on its own, and moves forward only when the window is trimmed at rest.
 */

export interface WindowStartInput {
  /** The timeline's row keys, oldest first. */
  keys: readonly string[];
  /** How many rows the window holds when it is set again. */
  limit: number;
  /** The key of the first row mounted now, or null when the window is being set again (opened, trimmed). */
  kept: string | null;
  /** Rows that must be mounted, each with a few before it (a linked message, the "Novas" divider); -1 is none. */
  focus?: readonly { index: number; before: number }[];
}

/**
 * The index of the first row to mount. Every focused row below the window at rest gets its rows before it, whatever the
 * order of `focus` (one entry lowering the start must not hide another's rows before it).
 */
export function windowStart({ keys, limit, kept, focus = [] }: WindowStartInput): number {
  const atRest = Math.max(0, keys.length - limit);
  let start = atRest;
  for (const f of focus)
    if (f.index >= 0 && f.index < atRest) start = Math.min(start, Math.max(0, f.index - Math.max(0, f.before)));
  if (kept !== null) {
    const at = keys.indexOf(kept);
    if (at >= 0 && at < start) start = at;
  }
  return start;
}

/** The window holds more than it would at rest: a trim, once the list stops at its end, gives the extra rows back. */
export function windowOverflows(length: number, start: number, limit: number): boolean {
  return length - start > limit;
}
