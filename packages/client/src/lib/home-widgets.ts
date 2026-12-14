import { HOME_WIDGETS, type HomeWidget } from "./chat-look";

/*
 * The home's widgets (docs/adr/doug-0055-redesign-vidro.md): a row that swipes sideways, two widgets to a page, with
 * the page's dots under it. Each person keeps their own (`chatPrefs.homeWidgets`, every device): "Segure para editar"
 * shakes them, a "−" takes one out, "+ Widget" lists every one there is. Pure, for the web and the phone app.
 */

export { HOME_WIDGETS, type HomeWidget };

/** Widgets on a page of the row. */
export const WIDGETS_PER_PAGE = 2;

/** A person who never chose: the decisions that wait on them and the clients' change requests first. */
export const DEFAULT_HOME_WIDGETS: readonly HomeWidget[] = ["decisions", "changes", "working", "agenda"];

/**
 * The widgets that read the approval portal: none where the workspace has none (`portalHere`, lib/sidebar-items.ts).
 * "Entregas da semana" reads the Drive (what the agents made this week, `weekBars`), so it shows everywhere.
 */
export const PORTAL_WIDGETS: readonly HomeWidget[] = ["changes", "portal"];

/** The defaults where the workspace has no portal: who works now takes the clients' changes' place, tasks close the row. */
export const DEFAULT_HOME_WIDGETS_NO_PORTAL: readonly HomeWidget[] = ["decisions", "working", "agenda", "tasks"];

/** Every widget there is here ("+ Widget"): the portal's only where the workspace has it. */
export const widgetChoices = (portal = true): HomeWidget[] =>
  HOME_WIDGETS.filter((w) => portal || !PORTAL_WIDGETS.includes(w));

/**
 * The person's widgets, in their order: their choice (an empty list is one), else the defaults. `portal`: whether the
 * workspace has the approval portal (`portalHere`); without it the defaults change and no portal widget shows.
 */
export function homeWidgetsOf(
  prefs: { homeWidgets?: readonly string[] } | null | undefined,
  portal = true,
): HomeWidget[] {
  const chosen = prefs?.homeWidgets;
  if (!chosen) return [...(portal ? DEFAULT_HOME_WIDGETS : DEFAULT_HOME_WIDGETS_NO_PORTAL)];
  const here = widgetChoices(portal) as readonly string[];
  return [...new Set(chosen.filter((w): w is HomeWidget => here.includes(w)))];
}

/** The row cut into pages of two. */
export function widgetPages<T>(list: readonly T[], per = WIDGETS_PER_PAGE): T[][] {
  const pages: T[][] = [];
  for (let i = 0; i < list.length; i += per) pages.push(list.slice(i, i + per));
  return pages;
}

/** One widget put in or taken out (the "+ Widget" sheet's tap): a new one goes at the end. */
export function toggleWidget(list: readonly HomeWidget[], id: HomeWidget): HomeWidget[] {
  return list.includes(id) ? list.filter((w) => w !== id) : [...list, id];
}

/** One widget moved to `to` (dragging while editing). */
export function moveWidget(list: readonly HomeWidget[], id: HomeWidget, to: number): HomeWidget[] {
  const rest = list.filter((w) => w !== id);
  const at = Math.max(0, Math.min(rest.length, to));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** The icon each widget shows in the sheet (the kit's names). */
export const WIDGET_ICONS: Readonly<Record<HomeWidget, string>> = {
  decisions: "approve",
  changes: "comment",
  working: "agent",
  agenda: "calendar",
  portal: "home",
  review: "video",
  deliveries: "chart",
  aiUsage: "coin",
  whatsapp: "message",
  tasks: "issues",
  routines: "routines",
};

/**
 * "Entregas da semana": how many things the agents delivered on each of the last seven days (oldest first), from the
 * Drive's files they made. `now` is the day it is read.
 */
export function weekBars(dates: readonly (string | null | undefined)[], now: Date): number[] {
  const bars = [0, 0, 0, 0, 0, 0, 0];
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY = 86_400_000;
  for (const d of dates) {
    if (!d) continue;
    const t = new Date(d);
    if (Number.isNaN(t.getTime())) continue;
    const day = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
    const ago = Math.round((today - day) / DAY);
    if (ago >= 0 && ago < 7) bars[6 - ago] = (bars[6 - ago] ?? 0) + 1;
  }
  return bars;
}
