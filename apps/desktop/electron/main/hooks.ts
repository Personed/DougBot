/**
 * What the modules of the main process need from the windows, the tray, the menus and the cover. They don't import
 * those: the app's entry registers them once (`registerHooks`) and each module calls through here, so a module can be
 * read, run and tested without a window. Until something is registered, a hook does nothing (or answers "no window").
 */
import type { Org, ServerWorkspaces } from "../shared/types";

export type WindowName = "popover" | "welcome" | "prefs" | "notch" | "pointer";

/** What the computer's side learned at start, for the window layer to decide what to open first. */
export interface BootResult {
  /** The app started at login: it stays in the background (the tray). */
  atLogin: boolean;
  /** The setup a macOS "Quit & Reopen" interrupted: the window to open again and the main window's page then. */
  resume: { window: "welcome" | "prefs"; page: string | null } | null;
}

export interface AppHooks {
  /** The computer's side is up (`boot` is done): the window layer opens what the person should see first. */
  ready(started: BootResult): void | Promise<void>;
  /** The popover follows its content: its window takes this size, in points. */
  resizePage(label: string, width: number, height: number): void;
  /** The main window's page address now; null while it has none (no window, or its cover only). */
  mainPageUrl(): string | null;
  /**
   * The window on `url`'s server shows it (opening one first when none shows that server, or another one with
   * `newWindow`); the other servers' windows stay as they are.
   */
  showUrl(url: string, options?: { newWindow?: boolean }): void | Promise<void>;
  /** The servers some window shows now. */
  openOrigins(): string[];
  /** A server's address `old` is known by `next` now: its windows are that server's still. */
  serverMoved(old: string, next: string): void;
  /** A server left the list: its windows close, or the last one moves on (`main-window.ts` `serverRemoved`). */
  serverRemoved(origin: string): void | Promise<void>;
  /** Opens one installed Mini-App in its standalone window (`talos://app/<orgId>/<appId>?window=1`). */
  openLocalApp(orgId: string, appId: string): void | Promise<void>;
  /** The main window on the server open now, or the first run while there is none (`open_app`). */
  openMain(page?: string | null): void | Promise<void>;
  /** The main window hides (no server is left to open). */
  hideMain(): void;
  /** The server on `oldOrigin` moved to another address: the window follows if it was showing it. */
  followMove(oldOrigin: string): void;
  /** Opens or brings back one of the app's windows. */
  present(name: WindowName): void | Promise<void>;
  /** The app is about to leave (quit, reopen): the main window's place is kept and every window hides. */
  prepareToLeave(): void;
  /** The line "Copy details" starts with (versions, and on Linux how the window draws). */
  details(): string | null;
  /** The welcome window exists but is hidden (a setup runs behind it). */
  welcomeHidden(): boolean;
  /** Takes the welcome window away. */
  destroyWelcome(): void;
  /** The cover over a page of the server here: stopped, failing, held. */
  coverOverServerHere(): void;
  /** The server here answers: a cover waiting for it goes, and open windows recover if it went away (`recovered`). */
  coverServerHereReady(recovered?: boolean): void;
  /** The tray's menu and icon read the server here's state again. */
  refreshTray(): void;
  /** The servers list changed (the tray and the menus list them). */
  serversChanged(): void;
  /** The app's labels in its language, as the popover set them (`app_menu_set`). */
  menuLabels(): Record<string, string>;
  /** The system's notification for a workspace's news; its click opens `url` in the main window. */
  workspaceNotice(title: string, body: string, url: string): void;
  /** The notch's island hears what changed in the workspaces. */
  islandTell(before: ServerWorkspaces[], after: ServerWorkspaces[]): void;
}

const nothing = () => undefined;

const defaults: AppHooks = {
  ready: nothing,
  resizePage: nothing,
  mainPageUrl: () => null,
  showUrl: nothing,
  openOrigins: () => [],
  serverMoved: nothing,
  serverRemoved: nothing,
  openLocalApp: nothing,
  openMain: nothing,
  hideMain: nothing,
  followMove: nothing,
  present: nothing,
  prepareToLeave: nothing,
  details: () => null,
  welcomeHidden: () => false,
  destroyWelcome: nothing,
  coverOverServerHere: nothing,
  coverServerHereReady: nothing,
  refreshTray: nothing,
  serversChanged: nothing,
  menuLabels: () => ({}),
  workspaceNotice: nothing,
  islandTell: nothing,
};

export const hooks: AppHooks = { ...defaults };

/** The windows' side says how to do what the modules ask. A later call replaces only what it names. */
export function registerHooks(next: Partial<AppHooks>): void {
  Object.assign(hooks, next);
}

/** Back to nothing (tests). */
export function resetHooks(): void {
  Object.assign(hooks, defaults);
}

export type { Org };
