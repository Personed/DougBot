import { type Breadcrumb, pathPattern, scrubText } from "@talos/adapters/error-scrub";

/**
 * What a person was doing just before the app died (ADR 0104 addendum of 2026-11-29): a small ring of the screens
 * they opened, the parts of them that drew and the actions they took, kept in memory so a crash report (or the file
 * a crashed build leaves behind) says where it happened, never who or what they typed.
 *
 * The same three fields go two ways: into a report as a breadcrumb (through `scrubBreadcrumb`, which masks them again)
 * and into `last-crash.txt`. Both are built here and both are already scrubbed, so nothing a person wrote leaves.
 */

export type BreadcrumbCategory = "screen" | "action" | "render";

export interface BreadcrumbEntry {
  /** Milliseconds since the epoch, when it happened. */
  timestamp: number;
  category: BreadcrumbCategory;
  /** The route as a pattern (`/chat/:id`), never the address with an id or a workspace's name in it. */
  screen: string;
  /** The part of the screen (a component's name), when the entry is about one. */
  component?: string;
  /** What the person did, a kind of thing (`pull_refresh`, `tab:chats`, `menu:pick`): never words they wrote. */
  action?: string;
}

/** How many the trail keeps: enough to see the way into a screen, short enough to read and send. */
export const MAX_BREADCRUMBS = 50;

/** One shared trail per JavaScript engine: the root screen records into it, `reportError` reads it. */
const trail: BreadcrumbEntry[] = [];

/** A segment with a digit, 24 characters or more (a token, a hash), or the one after a collection of named things. */
const NAMED_COLLECTION = new Set(["wiki", "pages", "files", "secrets"]);

/**
 * The route's pattern, cleaned as a path in a report is (`pathPattern`): ids, tokens and the names people chose are
 * `:id`, and free text is masked as everywhere. A pattern alone would leave a token-shaped segment (a session, a
 * signed link) as it is, so that rule is applied here too, then the mask.
 */
function cleanScreen(pathname: string): string {
  const path = (pathname.split(/[?#]/)[0] ?? "")
    .split("/")
    .map((segment, i, all) =>
      /\d/.test(segment) || segment.length >= 24 || (segment && NAMED_COLLECTION.has(all[i - 1] ?? ""))
        ? ":id"
        : segment,
    )
    .join("/");
  return scrubText(pathPattern(path));
}

/** A component's or an action's words: a name of ours, masked the same as any other free text. */
function cleanWord(word: string | undefined): string | undefined {
  if (word === undefined) return undefined;
  const clean = scrubText(word.trim()).slice(0, 120);
  return clean === "" ? undefined : clean;
}

function add(entry: Omit<BreadcrumbEntry, "timestamp">): BreadcrumbEntry {
  const full: BreadcrumbEntry = { timestamp: Date.now(), ...entry, screen: cleanScreen(entry.screen) };
  if (entry.component !== undefined) {
    const component = cleanWord(entry.component);
    if (component === undefined) delete full.component;
    else full.component = component;
  }
  if (entry.action !== undefined) {
    const action = cleanWord(entry.action);
    if (action === undefined) delete full.action;
    else full.action = action;
  }
  trail.push(full);
  // The oldest go first: the way in is less useful than the last few steps before the crash.
  if (trail.length > MAX_BREADCRUMBS) trail.splice(0, trail.length - MAX_BREADCRUMBS);
  return full;
}

/** A screen opened: the route's pattern. */
export function recordScreen(pathname: string): void {
  if (!pathname) return;
  add({ category: "screen", screen: pathname });
}

/** Something a person did on a screen, or a part of it drew: what, never with what. */
export function recordAction(component: string, action: string, screen?: string): void {
  add({ category: "action", screen: screen ?? lastScreen() ?? "", component, action });
}

/** A part of a screen drew, named for what it is: the entry a crash of that part is read beside. */
export function recordRender(component: string, screen?: string): void {
  add({ category: "render", screen: screen ?? lastScreen() ?? "", component });
}

/** Where the person is now, as `recordScreen` last saw it (null before any screen). */
export function lastScreen(): string | null {
  for (let i = trail.length - 1; i >= 0; i--) if (trail[i]?.category === "screen") return trail[i]?.screen ?? null;
  return null;
}

/** The trail as it is, oldest first. A copy: a caller may keep or send it. */
export function getBreadcrumbs(): BreadcrumbEntry[] {
  return trail.map((entry) => ({ ...entry }));
}

/** Forgets the trail (a test, or a signed-out app). */
export function clearBreadcrumbs(): void {
  trail.length = 0;
}

/** One entry as the line `last-crash.txt` carries. */
function lineOf(entry: BreadcrumbEntry): string {
  const parts = [entry.category, entry.screen || "-"];
  if (entry.component) parts.push(entry.component);
  if (entry.action) parts.push(entry.action);
  return `${new Date(entry.timestamp).toISOString()} ${parts.join(" ")}`;
}

/** The trail to read off the phone: one line per entry, the newest last. Empty when nothing happened yet. */
export function formatBreadcrumbTrail(entries: BreadcrumbEntry[] = trail): string {
  return entries.map(lineOf).join("\n");
}

/**
 * The trail as a report takes it: Sentry breadcrumbs with the three fields in `data`, scrubbed once more by the
 * reporter's own `beforeBreadcrumb` (`scrubBreadcrumb`, which knows these three keys).
 */
export function breadcrumbsForReport(entries: BreadcrumbEntry[] = trail): Breadcrumb[] {
  return entries.map((entry) => ({
    timestamp: entry.timestamp / 1000,
    category: `ui.${entry.category}`,
    level: "info" as const,
    data: {
      screen: entry.screen || undefined,
      ...(entry.component ? { component: entry.component } : {}),
      ...(entry.action ? { action: entry.action } : {}),
    },
  }));
}

/**
 * The screen, component and last action a report should be tagged with, from the trail: what a crash report is
 * searched by when its stack says nothing (a native crash, a frozen frame).
 */
export function lastContext(entries: BreadcrumbEntry[] = trail): {
  screen?: string;
  component?: string;
  action?: string;
} {
  let screen: string | undefined;
  let component: string | undefined;
  let action: string | undefined;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!entry) continue;
    if (screen === undefined && entry.category === "screen") screen = entry.screen || undefined;
    if (component === undefined && entry.component) component = entry.component;
    if (action === undefined && entry.category === "action" && entry.action) action = entry.action;
    if (screen !== undefined && component !== undefined && action !== undefined) break;
  }
  return {
    ...(screen ? { screen } : {}),
    ...(component ? { component } : {}),
    ...(action ? { action } : {}),
  };
}
