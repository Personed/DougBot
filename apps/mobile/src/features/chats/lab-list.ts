import type { SidebarFolder, SidebarPins } from "@talos/client";
import { type ConversationKey, chatList } from "@talos/client/lib/lab-list";
import { pinnedOrder, placeAmong } from "@talos/client/lib/sidebar-view";
import type { ConversationRow } from "./logic";

/*
 * Conversas as a chat app's list, the web's lab shape on the phone (docs/adr/doug-0045-simple-mode.md, addendum
 * 2026-11-26; docs/adr/doug-0070-native-chrome.md): one list, the Doug first, what the person pinned, then everything
 * by its last message, newest on top, the person's own categories (`SidebarView.folders`) as chips over it. Pure, so
 * the order is unit-tested; the rules themselves are the web's (`@talos/client/lib/lab-list`).
 */

/** A row's key in the person's pins and categories: `a:` an agent, `p:` a person, `c:` a channel; null: neither. */
export function labKeyOf(r: ConversationRow): ConversationKey | null {
  if (r.kind === "channel") return `c:${r.channelId}`;
  if (r.kind === "dm") return `${r.with.type === "agent" ? "a" : "p"}:${r.with.id}`;
  return null;
}

/** A row of the list with its key, name and time, as the web's rules read it. */
export interface LabRow {
  key: ConversationKey;
  name: string;
  at: string | null;
  row: ConversationRow;
}

/** The keys the person pinned, in the three kinds of `SidebarView.pins`. */
export const pinnedKeys = (pins: SidebarPins) =>
  new Set<string>([
    ...pins.agents.map((id) => `a:${id}`),
    ...pins.people.map((id) => `p:${id}`),
    ...pins.channels.map((id) => `c:${id}`),
  ]);

/**
 * The list as WhatsApp's chats (the owner, 29 November 2026): no sections, the Doug first, what the person pinned,
 * then everything by its last message, newest on top. `rows` are the conversations (a DM row before a starter of the
 * same agent: the first of a key wins); `dougId` the right hand's agent id, always the first pinned row; `name` names a
 * row for the sort by name among those that never spoke. A category is a tab over the list: with `folderId` only its
 * conversations (the Doug among them only when the person put it there). The pinned rows keep the order the person
 * gave them on any device (`pinOrder`, `SidebarView.pinOrder`, the web's strip of faces); with none, as they were
 * pinned.
 */
export function labHome(
  rows: readonly ConversationRow[],
  pins: SidebarPins,
  folders: readonly SidebarFolder[],
  dougId: string | undefined,
  name: (r: ConversationRow) => string,
  folderId: string | null = null,
  pinOrder: readonly string[] = [],
): { pinned: LabRow[]; rest: LabRow[] } {
  const seen = new Set<string>();
  const listed: LabRow[] = [];
  for (const row of rows) {
    const key = labKeyOf(row);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    listed.push({ key, name: name(row), at: row.at, row });
  }
  const pinned = pinnedKeys(pins);
  const dougKey = dougId ? `a:${dougId}` : null;
  const doug = folderId ? undefined : listed.find((r) => r.key === dougKey);
  const list = chatList(
    listed.filter((r) => r !== doug),
    pinned,
    folders,
    folderId,
  );
  const place = new Map(pinnedOrder(pins, pinOrder).map((key, i) => [key, i]));
  const top = list.filter((r) => pinned.has(r.key)).sort((a, b) => (place.get(a.key) ?? 0) - (place.get(b.key) ?? 0));
  return { pinned: doug ? [doug, ...top] : top, rest: list.filter((r) => !pinned.has(r.key)) };
}

/**
 * Excludes the right-hand agent row (`dougId`) from a lab home list when it is rendered separately in the pinned
 * card at the top of Conversas, so Doug never appears twice (in `pinned`, `rest`, or downstream `splitUnreadLab`).
 */
export function withoutPinnedLab(
  list: { pinned: readonly LabRow[]; rest: readonly LabRow[] },
  dougId: string | undefined,
): { pinned: LabRow[]; rest: LabRow[] } {
  if (!dougId) return { pinned: [...list.pinned], rest: [...list.rest] };
  const dougKey = `a:${dougId}`;
  return {
    pinned: list.pinned.filter((item) => item.key !== dougKey),
    rest: list.rest.filter((item) => item.key !== dougKey),
  };
}

/**
 * Separates unread conversations into a dedicated top group while preserving order and preventing duplicates
 * between `unread`, `pinned`, and `rest`.
 */
export function splitUnreadLab(
  pinned: readonly LabRow[],
  rest: readonly LabRow[],
): { unread: LabRow[]; pinned: LabRow[]; rest: LabRow[] } {
  const unreadKeys = new Set<string>();
  const unread: LabRow[] = [];
  for (const item of [...pinned, ...rest]) {
    if (item.row.unread <= 0 || unreadKeys.has(item.key)) continue;
    unreadKeys.add(item.key);
    unread.push(item);
  }
  return {
    unread,
    pinned: pinned.filter((item) => !unreadKeys.has(item.key)),
    rest: rest.filter((item) => !unreadKeys.has(item.key)),
  };
}

export interface UnreadSectionWords {
  unread: string;
  all: string;
}

const UNREAD_WORDS: Record<"pt" | "en", UnreadSectionWords> = {
  pt: { unread: "Não lidas", all: "Todas" },
  en: { unread: "Unread", all: "All" },
};

export function unreadSectionWords(lang: string | undefined): UnreadSectionWords {
  return lang?.toLowerCase().startsWith("pt") ? UNREAD_WORDS.pt : UNREAD_WORDS.en;
}

/**
 * "Mover para cima" / "Mover para baixo" on a pinned row (the web's strip of faces moved by hand, docs/adr/
 * doug-0045-simple-mode.md addendum 2026-12-08): the place among every pin (`order`, `pinnedOrder`'s) that puts `key`
 * one row up (`by` -1) or down (1) among the pinned rows shown (`shown`, their keys in order), for `movePin`. Null at
 * either end, or for a row that isn't one of them. A pin with no row to show keeps its own place (`placeAmong`).
 */
export function pinStep(order: readonly string[], shown: readonly string[], key: string, by: -1 | 1): number | null {
  const at = shown.indexOf(key);
  const to = at + by;
  if (at < 0 || to < 0 || to >= shown.length) return null;
  return placeAmong(order, shown, key, to);
}
