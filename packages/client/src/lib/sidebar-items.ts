import type { SidebarItem, SidebarItems, SidebarPlace, SidebarSection } from "../api/types";

/** The tools at the top of the sidebar, in their order (mirrors `SIDEBAR_ITEMS`, packages/engine/src/sidebar-items.ts). */
export const SIDEBAR_ITEMS: readonly SidebarItem[] = [
  "waiting",
  "portal",
  "media",
  "approvals",
  "proposals",
  "threads",
  "issues",
  "kanban",
  "wiki",
  "drive",
  "routines",
  "calendar",
  "team",
  "dashboards",
  "taskManager",
];

/** Where each tool goes for someone who never moved it. */
export const SIDEBAR_DEFAULTS: Record<SidebarItem, SidebarPlace> = {
  waiting: "auto",
  // Listed only where the server has an approval portal (ADR 9001): the apps leave it out elsewhere.
  portal: "always",
  // Listed only where the server generates media (ADR doug-0011). TALOS keeps the list to the five the team opens
  // all day (Início, Portal, Revisão, Tarefas, Configurações): Mídia, Threads and Drive start in the tools' grid.
  media: "more",
  approvals: "auto",
  proposals: "more",
  threads: "more",
  issues: "always",
  // Boards (docs/adr/doug-0050-boards.md): the team's shared plan, in sight from the start.
  kanban: "always",
  wiki: "more",
  drive: "more",
  routines: "more",
  calendar: "more",
  // TALOS: in More; the agents' list already ends with "Mais N agentes na Equipe".
  team: "more",
  dashboards: "more",
  taskManager: "more",
};

/**
 * The same in a personal workspace (ADR 0159): the sidebar is the person's conversations, so every tool starts in More
 * and only what waits on the person comes into sight, while something does. Only what is in sight changes: every tool is still one
 * click away, and a choice the person made still wins. Portal (ADR 9001) is the one tool in sight from the start, beside
 * "Waiting on you": a server gets an approval portal because its people work in it.
 */
export const PERSONAL_SIDEBAR_DEFAULTS: Record<SidebarItem, SidebarPlace> = {
  waiting: "auto",
  // Listed only where the server has an approval portal (ADR 9001): the apps leave it out elsewhere.
  portal: "always",
  // Listed only where the server generates media (ADR doug-0011).
  media: "always",
  approvals: "auto",
  proposals: "more",
  threads: "more",
  issues: "more",
  kanban: "more",
  wiki: "more",
  drive: "more",
  routines: "more",
  calendar: "more",
  team: "more",
  dashboards: "more",
  taskManager: "more",
};

/** Where each tool goes by default in a workspace of this mode (`personal`: ADR 0159). */
export const sidebarDefaults = (personal = false) => (personal ? PERSONAL_SIDEBAR_DEFAULTS : SIDEBAR_DEFAULTS);

/**
 * The tools' default order in a personal workspace (mirrors `PERSONAL_SIDEBAR_ITEMS`, packages/engine/src/
 * sidebar-items.ts): what waits for the person first, as in a team's, then Routines and Drive, the ones they use most.
 */
export const PERSONAL_SIDEBAR_ITEMS: readonly SidebarItem[] = [
  "waiting",
  "portal",
  "media",
  "approvals",
  "proposals",
  "routines",
  "drive",
  "calendar",
  "issues",
  "kanban",
  "threads",
  "team",
  "wiki",
  "dashboards",
  "taskManager",
];

/**
 * What an admin may take out of a workspace's sidebar for everyone (Settings › General, `hiddenTools`): the tools, plus
 * WhatsApp and video review, which the dock shows on its own. Mirrors `WORKSPACE_TOOLS` in
 * packages/engine/src/sidebar-items.ts. Aprovações is a tab of "Esperando você", so it has no switch of its own.
 */
export const WORKSPACE_TOOLS = [
  ...SIDEBAR_ITEMS.filter((id) => id !== "approvals"),
  "whatsapp",
  "review",
  "marketplace",
  "localApps",
] as const;
export type WorkspaceTool = SidebarItem | "whatsapp" | "review" | "marketplace" | "localApps";

type ToolsOf = { hiddenTools?: string[]; portal?: boolean };
/**
 * Whether the approval portal is this workspace's (ADR 9001 §18): the server has one (`AuthConfig.approvalPortal`)
 * and it belongs here. An older server, which says nothing per workspace, shows it wherever it has one. The one check
 * the web and the phone app read: where it is false Portal says "Em breve" (no data, no count), and what only the
 * portal fills doesn't show (the clients' change requests, a client's portal link).
 */
export const portalHere = (org: ToolsOf | null | undefined, serverHasOne: boolean | undefined) =>
  serverHasOne === true && org?.portal !== false;

/** The tools' default order in a workspace of this mode: the list's and More's. */
export const sidebarItemOrder = (personal = false) => (personal ? PERSONAL_SIDEBAR_ITEMS : SIDEBAR_ITEMS);

/** The tools with a count in the sidebar: only these can wait in More until there is something (`auto`). */
export const SIDEBAR_COUNTED: readonly SidebarItem[] = ["waiting", "approvals", "proposals", "threads"];

/** The sidebar's sections in their default order (mirrors `SIDEBAR_SECTIONS`, packages/engine/src/sidebar-items.ts). */
export const SIDEBAR_SECTIONS: readonly SidebarSection[] = ["tools", "channels", "agents", "people"];
/** The same in a personal workspace (ADR 0159): the agents before the group conversations. */
export const PERSONAL_SIDEBAR_SECTIONS: readonly SidebarSection[] = ["tools", "agents", "channels", "people"];

/** The sections' default order in a workspace of this mode. */
export const sidebarSections = (personal = false) => (personal ? PERSONAL_SIDEBAR_SECTIONS : SIDEBAR_SECTIONS);

/** `order` with `section` (a section or a tool) moved one place up (-1) or down (+1); the same order at an end. */
export function moveSection<T extends string>(order: readonly T[], section: T, by: -1 | 1): T[] {
  const next = [...order];
  const i = next.indexOf(section);
  const j = i + by;
  if (i < 0 || j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j] as T, section];
  return next;
}

/**
 * The saved order as this build can show it: only the tools it knows, then any the order lacks (in the mode's default
 * order). A tab left open across a deploy reads a newer server's tools, and a tool it has no page for would break the
 * sidebar.
 */
export const knownToolOrder = (saved: readonly SidebarItem[], personal = false): SidebarItem[] => [
  ...new Set([...saved.filter((id) => SIDEBAR_ITEMS.includes(id)), ...sidebarItemOrder(personal)]),
];

export const sameOrder = (a: readonly string[], b: readonly string[]) => a.join() === b.join();

/** `order` with `item` put just before or after `target`; the same order when either isn't in it or they're one. */
export function placeTool(
  order: readonly SidebarItem[],
  item: SidebarItem,
  target: SidebarItem,
  where: "before" | "after",
): SidebarItem[] {
  if (item === target || !order.includes(item) || !order.includes(target)) return [...order];
  const rest = order.filter((x) => x !== item);
  rest.splice(rest.indexOf(target) + (where === "after" ? 1 : 0), 0, item);
  return rest;
}

/**
 * `item` one place up (-1) or down (+1) among the tools `shown` in the list: past its neighbour there, whatever sits
 * in More between them. The same order at an end.
 */
export function moveShownTool(
  order: readonly SidebarItem[],
  shown: readonly SidebarItem[],
  item: SidebarItem,
  by: -1 | 1,
): SidebarItem[] {
  const target = shown[shown.indexOf(item) + by];
  return target ? placeTool(order, item, target, by < 0 ? "before" : "after") : [...order];
}

/** Where a tool shows: the person's choice, else the default of the workspace's mode. */
export const sidebarPlace = (items: SidebarItems | undefined, item: SidebarItem, personal = false): SidebarPlace =>
  items?.[item] ?? sidebarDefaults(personal)[item];

/** In the list, else in More: `always`, or `auto` while its count is above zero. */
export const inSidebarList = (place: SidebarPlace, count: number) =>
  place === "always" || (place === "auto" && count > 0);

/**
 * The choices with one tool moved. One put back on its default (the mode's) is dropped, so `{}` is the default, and a
 * workspace that changes mode shows its new defaults for every tool the person never moved.
 */
export function withSidebarPlace(
  items: SidebarItems | undefined,
  item: SidebarItem,
  place: SidebarPlace,
  personal = false,
): SidebarItems {
  const next = { ...items };
  if (place === sidebarDefaults(personal)[item]) delete next[item];
  else next[item] = place;
  return next;
}
