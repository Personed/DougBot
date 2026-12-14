import { STORAGE_KEYS, sessionStore } from "./storage";

/**
 * Switching workspaces (docs/adr/doug-0060-animations.md, addendum 2026-11-29): while the next workspace opens, a
 * curtain says so with the Doug walking out of his tile and back in (`WorkspaceSwitch`). One open switch at a time;
 * a switch that loads the page again (another account) leaves a note in `sessionStore` the next page picks up, and
 * `index.html` shows its words before the app's own script runs.
 */
export interface WorkspaceSwitchNote {
  /** The workspace it goes to, by name (or the account's, when it opens an account), and its id when known. */
  name: string;
  orgId: string | null;
  /** When it started (`Date.now()`), and whether this page loaded in the middle of it. */
  at: number;
  reloaded: boolean;
}

/** A note older than this is a leftover (a load that failed, a tab closed): the next page ignores it. */
export const SWITCH_NOTE_MS = 20_000;

let current: WorkspaceSwitchNote | null = null;
const listeners = new Set<() => void>();
const tell = () => {
  for (const l of listeners) l();
};

export const workspaceSwitchNow = () => current;
export function subscribeWorkspaceSwitch(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A switch starts. `reload`: the page loads again for it; `title` is the line it says, for `index.html`'s copy. */
export function startWorkspaceSwitch(
  name: string,
  orgId: string | null,
  opts: { reload?: boolean; title?: string } = {},
) {
  current = { name, orgId, at: Date.now(), reloaded: false };
  if (opts.reload)
    sessionStore.set(
      STORAGE_KEYS.workspaceSwitch,
      JSON.stringify({ title: opts.title ?? "", name, orgId, at: current.at }),
    );
  tell();
}

/** The curtain went: nothing is switching any more. */
export function endWorkspaceSwitch() {
  current = null;
  sessionStore.remove(STORAGE_KEYS.workspaceSwitch);
  tell();
}

/** The note a switch left before this page loaded (read once at boot, `now` for tests). */
export function readReloadedSwitch(raw: string | null, now = Date.now()): WorkspaceSwitchNote | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { name?: unknown; orgId?: unknown; at?: unknown };
    if (typeof v.name !== "string" || typeof v.at !== "number" || now - v.at > SWITCH_NOTE_MS || v.at > now)
      return null;
    return { name: v.name, orgId: typeof v.orgId === "string" ? v.orgId : null, at: v.at, reloaded: true };
  } catch {
    return null;
  }
}

/** At boot: a switch this page loaded in the middle of goes on here. */
export function resumeWorkspaceSwitch() {
  const note = readReloadedSwitch(sessionStore.get(STORAGE_KEYS.workspaceSwitch));
  sessionStore.remove(STORAGE_KEYS.workspaceSwitch);
  if (note) {
    current = note;
    tell();
  }
}

/** The workspace id in an app path (`/org/<id>/…`), or null outside one. */
export function orgOfPath(pathname: string): string | null {
  const m = /^\/org\/([^/?#]+)/.exec(pathname);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

/** Whether this path is the switch's destination (any workspace when it didn't know which). */
export const arrivedAt = (note: WorkspaceSwitchNote, pathname: string) => {
  const org = orgOfPath(pathname);
  return org !== null && (note.orgId === null || note.orgId === org);
};
