import type { Agent, AgentGroup, SidebarPins, SidebarView } from "../api/types";
import { groupOf } from "./agent-groups";

/** At most this many pinned rows on top of each section (`SIDEBAR_PIN_LIMIT`, packages/engine/src/sidebar-items.ts). */
export const SIDEBAR_PIN_LIMIT = 5;
export type PinKind = keyof SidebarPins;
/** AGENTES' orders, as its ⋯ menu lists them (`AGENT_SORTS`, packages/engine/src/sidebar-items.ts). */
export const AGENT_SORTS = [
  "recent",
  "arranged",
  "mine",
  "working",
] as const satisfies readonly SidebarView["agentSort"][];

/** The view of someone who never changed it. */
export const SIDEBAR_VIEW_DEFAULT: SidebarView = {
  agentSort: "recent",
  showAllAgents: false,
  pins: null,
  hiddenAgents: [],
  folders: [],
};
const NO_PINS: SidebarPins = { agents: [], channels: [], people: [] };

/**
 * Day one ("Fixar no topo" never used nor dismissed): the person's own agents on top of AGENTES, the most recently
 * active first (`lastActive`: agent id → ISO time of its DM's last message), then in the workspace's order (the
 * agents' list: as they were made, a template team in its template's order), at most the limit. Only the ones in no
 * group: these follow the DMs' activity, so a grouped agent pinned here would move inside its group whenever its
 * agents talked.
 */
export function dayOnePins(
  agents: readonly Pick<Agent, "id" | "name" | "ownerUserId">[],
  myUserId: string,
  lastActive: ReadonlyMap<string, string> = new Map(),
  groups: readonly AgentGroup[] = [],
): string[] {
  return agents
    .filter((a) => a.ownerUserId === myUserId && !groupOf(groups, a.id))
    .sort((a, b) => (lastActive.get(b.id) ?? "").localeCompare(lastActive.get(a.id) ?? ""))
    .slice(0, SIDEBAR_PIN_LIMIT)
    .map((a) => a.id);
}

/**
 * What shows pinned: the saved pins, or on day one only `dayOne` agents. With `known` (the ids each list holds), a pin
 * of something gone (a deleted agent, a channel I left) is left out: it never shows, so no one could take it off, and
 * it would hold one of the five places for good. A list not loaded yet (missing or empty) keeps its pins.
 */
export function pinsOf(
  view: SidebarView,
  dayOne: readonly string[],
  known: { [K in PinKind]?: readonly string[] | undefined } = {},
): SidebarPins {
  const pins = view.pins ?? { ...NO_PINS, agents: [...dayOne] };
  const kept = (kind: PinKind) => {
    const ids = known[kind];
    return ids?.length ? pins[kind].filter((id) => ids.includes(id)) : pins[kind];
  };
  return { agents: kept("agents"), channels: kept("channels"), people: kept("people") };
}

/**
 * `id` pinned first in its section (where the person looks: at the end of the pinned rows, the row next to them
 * hardly moved), or taken off; null when the section already holds the limit.
 */
export function togglePin(pins: SidebarPins, kind: PinKind, id: string): SidebarPins | null {
  const list = pins[kind];
  if (list.includes(id)) return { ...pins, [kind]: list.filter((x) => x !== id) };
  if (list.length >= SIDEBAR_PIN_LIMIT) return null;
  return { ...pins, [kind]: [id, ...list] };
}

/** A pins list by its key's first letter, and back: `a:<agent id>`, `p:<user id>`, `c:<channel id>`. */
const KIND_OF_LETTER: Record<string, PinKind> = { a: "agents", p: "people", c: "channels" };
const LETTER_OF_KIND = { agents: "a", people: "p", channels: "c" } as const;

/** A pinned conversation's key, as the lab's rows and a category's items name it (`ConversationKey`, lab-list.ts). */
export const pinKey = (kind: PinKind, id: string) => `${LETTER_OF_KIND[kind]}:${id}`;

/** The pins list and the id a conversation's key names; null for anything else. */
export function pinOfKey(key: string): { kind: PinKind; id: string } | null {
  const kind = key.charAt(1) === ":" ? KIND_OF_LETTER[key.charAt(0)] : undefined;
  return kind && key.length > 2 ? { kind, id: key.slice(2) } : null;
}

/** What a change to the strip of pinned faces gives: the pins and their order, saved together. */
export interface PinsChange {
  pins: SidebarPins;
  pinOrder: string[];
}

/**
 * What is pinned, as keys in the order the strip of faces shows them (docs/adr/doug-0045-simple-mode.md, addendum
 * 2026-12-08, "the pinned faces, moved by hand"): the ones the person gave a place (`order`, `SidebarView.pinOrder`),
 * in that order, after any with no place yet, which stand in the kinds' order (agents, people, groups, each as its
 * list has them: the newest pin first). With no order saved that is the whole strip, as it was before one could be
 * given. A key of something not pinned holds no place.
 */
export function pinnedOrder(pins: SidebarPins, order: readonly string[] = []): string[] {
  const all = [
    ...pins.agents.map((id) => pinKey("agents", id)),
    ...pins.people.map((id) => pinKey("people", id)),
    ...pins.channels.map((id) => pinKey("channels", id)),
  ];
  const pinned = new Set(all);
  const placed = [...new Set(order)].filter((key) => pinned.has(key));
  const has = new Set(placed);
  return [...all.filter((key) => !has.has(key)), ...placed];
}

/** The pins and their order for a strip that shows these keys: every one placed, each list in the strip's order. */
function pinsInOrder(keys: readonly string[]): PinsChange {
  const pins: SidebarPins = { agents: [], channels: [], people: [] };
  for (const key of keys) {
    const pin = pinOfKey(key);
    if (pin) pins[pin.kind].push(pin.id);
  }
  return { pins, pinOrder: [...keys] };
}

const within = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.trunc(n) || 0));

/**
 * A pinned conversation moved to `to`, its place in the strip once it is there (0 first). Null when it isn't pinned
 * or is there already. From then on every pin has a place of its own.
 */
export function movePin(pins: SidebarPins, order: readonly string[], key: string, to: number): PinsChange | null {
  const now = pinnedOrder(pins, order);
  const from = now.indexOf(key);
  const at = within(to, 0, now.length - 1);
  if (from < 0 || from === at) return null;
  const rest = now.filter((k) => k !== key);
  return pinsInOrder([...rest.slice(0, at), key, ...rest.slice(at)]);
}

/**
 * A conversation pinned at `to`, its place in the strip once it is there: `"full"` when its list already holds the
 * limit, and one that is pinned already is moved (`movePin`). Null for a key that names no conversation.
 */
export function pinAt(
  pins: SidebarPins,
  order: readonly string[],
  key: string,
  to: number,
): PinsChange | "full" | null {
  const pin = pinOfKey(key);
  if (!pin) return null;
  if (pins[pin.kind].includes(pin.id)) return movePin(pins, order, key, to);
  if (pins[pin.kind].length >= SIDEBAR_PIN_LIMIT) return "full";
  const now = pinnedOrder(pins, order);
  const at = within(to, 0, now.length);
  return pinsInOrder([...now.slice(0, at), key, ...now.slice(at)]);
}

/**
 * A conversation off the pinned, the others where they are: the saved order is kept as it was less this one, so a
 * strip nobody arranged stays one. Null when it isn't pinned.
 */
export function unpinKey(pins: SidebarPins, order: readonly string[], key: string): PinsChange | null {
  const pin = pinOfKey(key);
  if (!pin || !pins[pin.kind].includes(pin.id)) return null;
  return {
    pins: { ...pins, [pin.kind]: pins[pin.kind].filter((id) => id !== pin.id) },
    pinOrder: order.filter((k) => k !== key),
  };
}

/**
 * A place among the faces the strip shows, as a place among every pin (what `movePin` and `pinAt` take): the strip
 * leaves out a pin with no conversation to show (a person never written to, an agent out of reach), which keeps its
 * place all the same. `to` is where `key` stands among the faces shown once it is there: before the face that then
 * follows it, else after the last one shown.
 */
export function placeAmong(order: readonly string[], shown: readonly string[], key: string, to: number): number {
  const others = order.filter((k) => k !== key);
  const faces = shown.filter((k) => k !== key);
  const next = faces[within(to, 0, faces.length)];
  const before = next === undefined ? -1 : others.indexOf(next);
  if (before >= 0) return before;
  const last = faces[faces.length - 1];
  const after = last === undefined ? -1 : others.indexOf(last);
  return after >= 0 ? after + 1 : others.length;
}

/**
 * A section's rows split into its pinned ones (`top`, in the pins' order) and the rest (in theirs). A pin puts an
 * agent on top of its own setor (or of the agents in none), never out of it: a setor holds its agents whoever put
 * them there, and whenever.
 */
export function splitPinned<T>(items: readonly T[], pins: readonly string[], idOf: (item: T) => string) {
  const top = pins.flatMap((id) => items.filter((item) => idOf(item) === id));
  return { top, rest: items.filter((item) => !top.includes(item)) };
}

/**
 * `view` with these agents out of its pins; null when none of them is pinned. An agent the person just put in a group
 * by hand lands where they put it, not on top of the group as a pinned one would.
 */
export function unpinAgents(view: SidebarView, ids: readonly string[]): SidebarView | null {
  const agents = view.pins?.agents.filter((id) => !ids.includes(id));
  if (!view.pins || !agents || agents.length === view.pins.agents.length) return null;
  return { ...view, pins: { ...view.pins, agents } };
}

/**
 * `view` with the agent pinned again at `at` among the pinned agents (Desfazer after a move took its pin off). In a
 * strip the person arranged it goes back beside the agent it stood next to: the place it still holds in the order,
 * else before the pinned agent after it, else after the one before it.
 */
export function repinAgent(view: SidebarView, id: string, at: number): SidebarView {
  const pins = view.pins;
  if (!pins || pins.agents.includes(id) || pins.agents.length >= SIDEBAR_PIN_LIMIT) return view;
  const back = { ...view, pins: { ...pins, agents: [...pins.agents.slice(0, at), id, ...pins.agents.slice(at)] } };
  const order = view.pinOrder ?? [];
  const key = pinKey("agents", id);
  if (order.includes(key)) return back;
  const after = pins.agents[at];
  const before = pins.agents[at - 1];
  const next = after === undefined ? -1 : order.indexOf(pinKey("agents", after));
  const last = before === undefined ? -1 : order.indexOf(pinKey("agents", before));
  const place = next >= 0 ? next : last >= 0 ? last + 1 : -1;
  return place < 0 ? back : { ...back, pinOrder: [...order.slice(0, place), key, ...order.slice(place)] };
}

/**
 * One group's agents in the person's order: the latest message first (`recent`, `lastActive`: agent id → ISO time of
 * its DM's last message; never talked to: after, in the workspace's order), the workspace's arranged order
 * (`arranged`), the ones I'm responsible for first (`mine`) or the ones working now first (`working`, `busy` their
 * ids), each of those two by latest message after that (docs/adr/doug-0014-latest-first.md).
 */
export function sortAgents<A extends Pick<Agent, "id" | "ownerUserId">>(
  agents: readonly A[],
  sort: SidebarView["agentSort"],
  myUserId: string,
  busy: ReadonlySet<string> = new Set(),
  lastActive: ReadonlyMap<string, string> = new Map(),
): A[] {
  if (sort === "arranged") return [...agents];
  // Stable: two never talked to keep the workspace's order.
  const latest = [...agents].sort((a, b) => (lastActive.get(b.id) ?? "").localeCompare(lastActive.get(a.id) ?? ""));
  if (sort === "recent") return latest;
  const first = (a: A) => (sort === "mine" ? a.ownerUserId === myUserId : busy.has(a.id));
  return [...latest.filter(first), ...latest.filter((a) => !first(a))];
}
