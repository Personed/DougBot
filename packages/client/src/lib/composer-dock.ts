/**
 * The card docked above the composer: the request an agent waits on (an approval, a question, a browser or desktop
 * handoff), with its options numbered so the keyboard answers it. Pure rules, shared by the apps; the web draws them in
 * `components/AskDock.tsx`.
 */

/** The kinds the dock answers: the ones whose card carries its own buttons. A secret or a proposal opens its card. */
export const DOCKED_KINDS = ["approval", "question", "browser", "desktop"] as const;

/** At most nine options, one per digit key. */
export const DOCK_KEYS = 9;

/** The request the dock shows: the latest one waiting of a kind it answers, or none. */
export function dockedAsk<A extends { kind: string }>(asks: readonly A[]): A | null {
  for (let i = asks.length - 1; i >= 0; i--) {
    const ask = asks[i];
    if (ask && (DOCKED_KINDS as readonly string[]).includes(ask.kind)) return ask;
  }
  return null;
}

export type DockKey = {
  key: string;
  /** The composer holds nothing but spaces. */
  composerEmpty: boolean;
  /** Focus is on the dock (one of its options), not on the composer. */
  inDock: boolean;
  /** How many options the dock shows. */
  count: number;
  /** The option chosen, 0-based, or -1. */
  selected: number;
  mods?: { alt?: boolean; ctrl?: boolean; meta?: boolean; shift?: boolean };
};

export type DockAction =
  | { type: "focus" }
  | { type: "select"; index: number }
  | { type: "confirm"; index: number }
  | { type: "composer" }
  | null;

/**
 * What a key does to the dock: ↑ from an empty composer goes to the dock; inside it, 1–9 choose, ↑/↓ move, Enter answers
 * with the chosen option and Esc goes back to the composer. Anything with a modifier, or any key while the composer holds
 * words, is the composer's.
 */
export function dockKeyAction(k: DockKey): DockAction {
  if (k.count <= 0) return null;
  const m = k.mods ?? {};
  if (m.alt || m.ctrl || m.meta) return null;
  if (!k.inDock) return k.key === "ArrowUp" && k.composerEmpty && !m.shift ? { type: "focus" } : null;
  if (k.key === "Escape") return { type: "composer" };
  if (/^[1-9]$/.test(k.key)) {
    const index = Number(k.key) - 1;
    return index < Math.min(k.count, DOCK_KEYS) ? { type: "select", index } : null;
  }
  if (k.key === "ArrowUp") return { type: "select", index: Math.max(0, (k.selected < 0 ? k.count : k.selected) - 1) };
  if (k.key === "ArrowDown") {
    if (k.selected >= k.count - 1) return { type: "composer" };
    return { type: "select", index: k.selected + 1 };
  }
  if (k.key === "Enter" && !m.shift) return k.selected >= 0 ? { type: "confirm", index: k.selected } : null;
  return null;
}
