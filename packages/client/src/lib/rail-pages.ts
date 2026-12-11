/*
 * The rail of pages beside the conversations (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-08): one bar for
 * everyone, Modo Dev or not, each person choosing which pages stay on it and in what order (`SidebarView.rail`); the
 * rest wait under "…". Início always leads. Pure, for every app that draws the rail.
 */

/** Every page the rail knows, in the default order: the bar's first, then "…"'s. */
export const RAIL_PAGES = [
  "home",
  "review",
  "portal",
  "issues",
  "whatsapp",
  "marketplace",
  "apps",
  "drive",
  "team",
  "routines",
  "memory",
  "usage",
  "calendar",
  "meetings",
  "dashboards",
  "localApps",
  "media",
] as const;
export type RailPage = (typeof RAIL_PAGES)[number];

/** On the bar for someone who never chose (the owner, 27 November 2026: Tarefas, WhatsApp and Apps on it). */
export const RAIL_DEFAULT: readonly RailPage[] = [
  "home",
  "review",
  "portal",
  "issues",
  "whatsapp",
  "marketplace",
  "apps",
];

/** The page that is always on the bar, first. */
export const RAIL_FIXED: RailPage = "home";

/**
 * The pages here (`available`, those this workspace and person have, in `RAIL_PAGES`' order) split into the bar, in
 * the person's order, and "…", in the default's. A saved page that isn't here (WhatsApp without a number) waits
 * hidden, and comes back where it was when it is.
 */
export function railSplit<T extends { id: string }>(
  available: readonly T[],
  saved: readonly string[] | null | undefined,
): { bar: T[]; more: T[] } {
  const chosen = saved ?? RAIL_DEFAULT;
  const byId = new Map(available.map((p) => [p.id, p]));
  const fixed = byId.get(RAIL_FIXED);
  const bar = [
    ...(fixed ? [fixed] : []),
    ...chosen.flatMap((id) => (id === RAIL_FIXED ? [] : (byId.get(id) ?? []))),
  ].filter((p, i, all) => all.indexOf(p) === i);
  return { bar, more: available.filter((p) => !bar.includes(p)) };
}

/** What is saved now: the person's choice, or the default written out (so a first change starts from it). */
const current = (saved: readonly string[] | null | undefined): string[] =>
  (saved ?? RAIL_DEFAULT).filter((id) => id !== RAIL_FIXED);

/** `id` put on the bar (at its end) or taken off it; Início never moves. */
export function withRailPage(saved: readonly string[] | null | undefined, id: string, on: boolean): string[] {
  const now = current(saved);
  if (id === RAIL_FIXED) return now;
  const without = now.filter((x) => x !== id);
  return on ? [...without, id] : without;
}

/**
 * `id` one place up (-1) or down (+1) among the bar's pages `shown` (the ones here, in order): past its neighbour
 * there, wherever pages that aren't here sit between them. The same order at an end.
 */
export function moveRailPage(
  saved: readonly string[] | null | undefined,
  shown: readonly string[],
  id: string,
  by: -1 | 1,
): string[] {
  const now = current(saved);
  const visible = shown.filter((x) => x !== RAIL_FIXED);
  const target = visible[visible.indexOf(id) + by];
  if (!target || !now.includes(id) || !now.includes(target)) return now;
  const rest = now.filter((x) => x !== id);
  rest.splice(rest.indexOf(target) + (by > 0 ? 1 : 0), 0, id);
  return rest;
}
