import type { SidebarPins } from "@talos/client";
import { keys, useAgentGroups, useChannels, useDms, useSetSidebarView, useSidebarView } from "@talos/client";
import { hiddenAgentIds } from "@talos/client/lib/audience";
import { isRightHand } from "@talos/client/lib/right-hand";
import {
  dayOnePins,
  movePin,
  type PinKind,
  type PinsChange,
  pinAt,
  pinKey,
  pinnedOrder,
  pinOfKey,
  pinsOf,
  SIDEBAR_PIN_LIMIT,
  SIDEBAR_VIEW_DEFAULT,
  togglePin,
  unpinKey,
} from "@talos/client/lib/sidebar-view";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import type { MenuEntry } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import { useDirectory } from "./useDirectory";

/**
 * "Fixar no topo" (pins inside each sidebar section): what is pinned (on day one the person's own agents) and the menu
 * item that pins or unpins a row. Saved per person (`…/me/sidebar/view`). In the lab's sidebar the pinned are a strip
 * of faces in the person's own order (`order`), changed by `move`, `pinAt` and `unpin`.
 */
export function useSidebarPins() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const view = useSidebarView(org.id);
  // Until the person's own view arrives, nothing is pinned: never a day-one roster that the real one then replaces.
  // Read from the view itself (the query's default stands in until it comes), never from the cache outside a
  // subscription: the React Compiler keeps such a read, and the pins then never showed.
  const viewFailed = useQueryClient().getQueryState(keys.sidebarView(org.id))?.status === "error";
  const viewLoading = view === SIDEBAR_VIEW_DEFAULT && !viewFailed;
  const setView = useSetSidebarView(org.id);
  const dir = useDirectory(org.id);
  const dms = useDms(org.id).data;
  const groups = useAgentGroups(org.id).data;
  const channels = useChannels(org.id).data;
  const hidden = hiddenAgentIds(org, dir.agents);
  const listed = dir.agents.filter((a) => !hidden.has(a.id));
  const lastActive = new Map<string, string>();
  for (const d of dms ?? [])
    if (d.with.type === "agent" && d.lastMessage) lastActive.set(d.with.id, d.lastMessage.createdAt);
  const dayOne = dayOnePins(
    listed.filter((a) => !isRightHand(a)),
    me.user.id,
    lastActive,
    groups,
  );
  // A pin of something no longer in these lists holds no place.
  const known = {
    agents: listed.map((a) => a.id),
    channels: channels?.filter((c) => c.isMember).map((c) => c.id),
    people: dir.members.map((m) => m.userId),
  };
  const pins = viewLoading ? { agents: [], channels: [], people: [] } : pinsOf(view, dayOne, known);
  const order = pinnedOrder(pins, view.pinOrder);
  const full = (kind: PinKind) => toast.show(t(`sidebarPins.full.${kind}`), "info");
  const toggle = (kind: PinKind, id: string) => {
    if (!togglePin(pins, kind, id)) {
      full(kind);
      return;
    }
    const key = pinKey(kind, id);
    setView((now) => {
      const from = pinsOf(now, dayOne, known);
      // Taken off, it keeps no place in the strip's order: pinned again it stands where a new pin does.
      return { ...now, pins: togglePin(from, kind, id) ?? from, pinOrder: now.pinOrder?.filter((k) => k !== key) };
    });
  };
  /**
   * A change to the strip, made from the view as it is when it is saved: nothing is sent when it changes nothing, and
   * a list that holds the limit says so.
   */
  const change = (key: string, make: (pins: SidebarPins, order: readonly string[]) => PinsChange | "full" | null) => {
    const tried = make(pins, view.pinOrder ?? []);
    if (tried === "full") {
      const pin = pinOfKey(key);
      if (pin) full(pin.kind);
    }
    if (!tried || tried === "full") return;
    setView((now) => {
      const next = make(pinsOf(now, dayOne, known), now.pinOrder ?? []);
      return next && next !== "full" ? { ...now, ...next } : now;
    });
  };
  return {
    view,
    setView,
    pins,
    isPinned: (kind: PinKind, id: string) => pins[kind].includes(id),
    toggle,
    /** What is pinned, as conversation keys (`a:`, `p:`, `c:`) in the order the strip of faces shows them. */
    order,
    /** A pinned conversation to another place of the strip (`to`: where it stands once there, 0 first). */
    move: (key: string, to: number) => change(key, (p, o) => movePin(p, o, key, to)),
    /** A conversation pinned at a place of the strip; its list's limit is said when it has no room. */
    pinAt: (key: string, to: number) => change(key, (p, o) => pinAt(p, o, key, to)),
    /** A conversation off the pinned, the others where they are. */
    unpin: (key: string) => change(key, (p, o) => unpinKey(p, o, key)),
    /** Whether a conversation not pinned yet has room in its list. */
    hasRoom: (key: string) => {
      const pin = pinOfKey(key);
      return pin !== null && pins[pin.kind].length < SIDEBAR_PIN_LIMIT;
    },
    /** "Fixar no topo" / "Tirar do topo" for a row's menus. */
    entry: (kind: PinKind, id: string): MenuEntry => ({
      kind: "item",
      id: "pin",
      label: pins[kind].includes(id) ? t("sidebarPins.unpin") : t("sidebarPins.pin"),
      icon: "pin",
      run: () => toggle(kind, id),
    }),
  };
}
