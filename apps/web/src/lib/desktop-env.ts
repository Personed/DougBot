import type { AppNotification, SignInProvider } from "@talos/client";
import type { i18n as I18n } from "i18next";
import { useEffect } from "react";
import { STORAGE_KEYS, storage } from "./storage";
import type { DesktopServerWorkspaces } from "./workspaces";

/**
 * The site inside the TALOS desktop app (ADR 0036, ADR 0066): the app's main window loads it and
 * sets `window.__agentesDesktop` before it starts. The site gets nothing of the computer but how it draws
 * (`renderer`, and on Linux `system`: distribution, session, WebKitGTK, graphics card). It draws its own
 * title bar and sends Google/Apple sign-in to the browser (`apps/desktop/electron/main/main-window.ts`).
 */
export const inDesktopApp = () =>
  typeof window !== "undefined" && Boolean((window as { __agentesDesktop?: unknown }).__agentesDesktop);

/**
 * An installed Tauri-era app on a Mac (docs/adr/doug-0104-desktop-electron.md, addendum 2026-12-03): the app says
 * `engine: "electron"` from the Electron build on, and never before. Its version, when it says one.
 */
export function oldMacApp(): { version: string | null } | null {
  if (!inDesktopApp()) return null;
  const app = (window as { __agentesDesktop?: { platform?: unknown; engine?: unknown; version?: unknown } })
    .__agentesDesktop;
  if (app?.engine === "electron" || (app?.platform !== undefined && app.platform !== "mac")) return null;
  return { version: typeof app?.version === "string" ? app.version : null };
}

/** Whether version `a` is newer than `b` (their dot-separated numbers; a missing part is 0). */
export function isNewerVersion(a: string, b: string): boolean {
  const x = a.split("-")[0]?.split(".").map(Number) ?? [];
  const y = b.split("-")[0]?.split(".").map(Number) ?? [];
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

export type DesktopPlatform = "mac" | "windows" | "linux";

/** The system the app runs on; apps from before Windows and Linux say nothing, and were Macs. */
export function desktopPlatform(): DesktopPlatform | null {
  if (!inDesktopApp()) return null;
  const platform = (window as { __agentesDesktop?: { platform?: unknown } }).__agentesDesktop?.platform;
  return platform === "windows" || platform === "linux" ? platform : "mac";
}

/**
 * How the app's window paints: "cpu" when every frame is drawn in software (Linux's WebKitGTK without its graphics
 * card path). Apps from before say nothing, and on Linux they always painted on the CPU.
 */
export function desktopRenderer(): "gpu" | "cpu" | null {
  const platform = desktopPlatform();
  if (!platform) return null;
  const renderer = (window as { __agentesDesktop?: { renderer?: unknown } }).__agentesDesktop?.renderer;
  if (renderer === "gpu" || renderer === "cpu") return renderer;
  return platform === "linux" ? "cpu" : "gpu";
}

/** How the desktop app draws on this computer, for the error reports' tags (`desktop_*`); nothing outside the app. */
export function desktopReportTags(): Record<string, string> {
  const renderer = desktopRenderer();
  if (!renderer) return {};
  const system = (window as { __agentesDesktop?: { system?: unknown } }).__agentesDesktop?.system;
  const tags: Record<string, string> = { desktop_renderer: renderer };
  if (system && typeof system === "object")
    for (const [key, value] of Object.entries(system))
      if (typeof value === "string" && value) tags[`desktop_${key}`] = value;
  return tags;
}

/**
 * `{{device}}` in the site's words about this computer ("Use this Mac", "Use this computer"), in the
 * page's language, kept right when the language changes.
 */
export function applyDesktopDevice(i18n: I18n, platform: DesktopPlatform) {
  const apply = () => {
    const interpolation = i18n.options.interpolation ?? {};
    interpolation.defaultVariables = {
      ...interpolation.defaultVariables,
      device: i18n.t(`machines.thisMac.device.${platform}`),
    };
    i18n.options.interpolation = interpolation;
  };
  apply();
  i18n.on("languageChanged", apply);
}

/**
 * A connector's OAuth started in the app's window: the provider opens in the browser, which isn't signed in, so
 * the server hands what it sent back to the app (`talos://desktop/connectors/oauth`), which opens
 * `/desktop/connector` in its window to finish there (packages/engine oauth-return.ts). Apps from before say
 * nothing and keep the web's return.
 */
export const takesConnectorReturn = () =>
  (window as { __agentesDesktop?: { connectorReturn?: unknown } }).__agentesDesktop?.connectorReturn === true;

export const oauthReturnPath = (path: string) => (takesConnectorReturn() ? `desktop:${path}` : path);

/** A mailbox's return in that link: `state=mail`, `code=connected|failed` (packages/engine oauth-return.ts). */
export const DESKTOP_MAIL_STATE = "mail";

/** The window opens this in the browser instead of loading it (main-window.ts). */
export const BROWSER_SIGN_IN_PATH = "/desktop/sign-in";
/** Loading this brings the window to the front (main-window.ts), then goes on to `to`. */
export const SIGNED_IN_PATH = "/desktop/signed-in";

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** 32 random bytes (base64url): kept by the window, never sent until it redeems. */
export function newVerifier() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** The verifier's SHA-256 (base64url): what travels through the browser. */
export async function challengeOf(verifier: string) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

/** `access`: an early-access link's token, for the sign-up the browser makes (DesktopSignInPage). */
export const browserSignInUrl = (provider: SignInProvider, requestId: string, access?: string) =>
  `${BROWSER_SIGN_IN_PATH}?${new URLSearchParams({ provider, request: requestId, ...(access ? { access } : {}) })}`;

/**
 * What the site may ask of this computer (ADR 0036, `this_mac` in main-window.ts): which of this server's
 * organizations it works for, pairing it with one (the app asks the person in its own dialog first; the site
 * then confirms the runner's code with its own session), reconnecting it, the app's Preferences on a tab, its
 * access requests, the badge, notifications and the app's icon (ADR 0179). Nothing else reaches the computer.
 */
export interface ThisMacStatus {
  orgs: { orgId: string; machineId: string | null; connection: string }[];
  /** False where agents can't work on this computer for this server: a server on this computer itself. */
  agentsHere?: boolean;
  /** This server runs inside the app on this computer: the app signs its owner in ("Continue on this Mac"). */
  local?: boolean;
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
const invoke = <T>(request: Record<string, unknown>): Promise<T> => {
  const tauri = (window as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__;
  if (!inDesktopApp() || typeof tauri?.invoke !== "function") return Promise.reject(new Error("not in the app"));
  return tauri.invoke("this_mac", { request }) as Promise<T>;
};

/**
 * The site painted its first screen: the app's cover over the window goes (apps/desktop cover.ts). Older apps
 * don't have it; nothing happens there.
 */
export function pageReady() {
  const tauri = (window as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__;
  if (!inDesktopApp() || typeof tauri?.invoke !== "function") return;
  void tauri.invoke("page_ready", { theme: themeChoice() }).catch(() => {});
}

/**
 * The person's theme as they chose it ("light", "dark" or "system"; TALOS opens dark when nothing was chosen): the
 * app keeps it, so its window and its cover open in it next time, not only in the system's (apps/desktop cover.ts).
 */
function themeChoice(): "light" | "dark" | "system" {
  const saved = storage.get(STORAGE_KEYS.theme);
  return saved === "light" || saved === "system" ? saved : "dark";
}

/**
 * A window that gives the page no frames (a system that counts it as covered or hidden) never runs the two frames:
 * `pageReady` goes this long after anyway, or the app's cover would stay over a page that is there.
 */
export const PAINT_FALLBACK_MS = 1000;

/** `pageReady` once the screen just rendered is on the glass (two frames on, or `PAINT_FALLBACK_MS`): a first screen's mount effect. Once. */
export function pageReadyAfterPaint() {
  if (!inDesktopApp()) return;
  let sent = false;
  const send = () => {
    if (sent) return;
    sent = true;
    clearTimeout(fallback);
    pageReady();
  };
  const fallback = setTimeout(send, PAINT_FALLBACK_MS);
  requestAnimationFrame(() => requestAnimationFrame(send));
}

/** How long the cover waits, once the first screen painted, for its first data before it goes anyway. */
export const SETTLE_CAP_MS = 500;
/** No fetch for this long counts as settled: one load handing over to the next (the session, then the lists). */
export const SETTLE_QUIET_MS = 30;

/** What `pageReadyWhenSettled` reads of the query client (react-query's `isFetching` and its cache's `subscribe`). */
export interface FetchWatch {
  fetching: () => number;
  subscribe: (listener: () => void) => () => void;
}

/**
 * `pageReady` once the first screen painted and its first data came (nothing fetching for `SETTLE_QUIET_MS`), or
 * `capMs` after it painted on a slow network. The cover then thins into the workspace as it will stay, or into its
 * skeletons as one calm state: never an empty window, nor a list that says "nothing here" before anything arrived
 * (docs/adr/doug-0055-redesign-vidro.md, "Abrir leve"). Returns its cleanup; nothing outside the app.
 */
export function pageReadyWhenSettled(watch: FetchWatch, capMs = SETTLE_CAP_MS): () => void {
  if (!inDesktopApp()) return () => {};
  let done = false;
  let unsubscribe = () => {};
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let cap: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    done = true;
    unsubscribe();
    clearTimeout(quiet);
    clearTimeout(cap);
  };
  const finish = () => {
    if (done) return;
    stop();
    pageReadyAfterPaint();
  };
  const check = () => {
    clearTimeout(quiet);
    if (!done && watch.fetching() === 0) quiet = setTimeout(finish, SETTLE_QUIET_MS);
  };
  unsubscribe = watch.subscribe(check);
  cap = setTimeout(finish, capMs);
  check();
  return stop;
}

/**
 * Links that open a new window (`target="_blank"`) in the app: the window's `on_new_window` sends them on, a page
 * of this server to the window and anything else to the browser (main-window.ts). The app's shell plugin adds
 * a click listener of its own to every page (on `body`, as the page loads) that takes these links, even one whose
 * click the page handled, and asks the app over IPC, which the site may not do, so a click did nothing. This one
 * takes the click at the last element under `body` on its way up (the React root, or what the site lays over it in
 * `body`: a dialog, a popover, a side panel, a toast): after the page's own handlers (one that handled the click
 * itself, a popup, keeps it) and before the plugin's, which never sees it. React handles the clicks in what it puts
 * in `body` on `body` itself, after the plugin: a link there that handles its own click does it in `onClickCapture`.
 */
export function routeNewWindowLinks(): () => void {
  const route = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (link?.target !== "_blank" || !/^(https?|mailto|tel):$/.test(link.protocol)) return;
    e.stopPropagation();
    if (e.defaultPrevented) return;
    e.preventDefault();
    window.open(link.href, "_blank", "noopener");
  };
  // Last on that element, after the page's own listeners there, for this click: one a click stopped on its way left
  // behind runs for the next click, which it checks like any other.
  const onClick = (e: MouseEvent) => {
    const path = e.composedPath();
    const top = path[path.indexOf(document.body) - 1] as HTMLElement | undefined;
    top?.removeEventListener("click", route);
    top?.addEventListener("click", route, { once: true });
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}

/** The app's Preferences tabs a page may open (`answerThisMac` in apps/desktop control/this-mac.ts). */
export type PrefsTab = "folders" | "tools" | "updates" | "servers";

/**
 * How long a read of the app may take (`status`, `workspaces`). The app's own waits end sooner (10 s for its server
 * here, 10 s per other server); one that never answers (the menu bar's popover not loaded yet) would otherwise leave
 * its query fetching for good, polled again every minute behind it. Only reads: an action is never given up on.
 */
export const THIS_MAC_READ_MS = 30_000;

/** A read of the app that fails after `ms` instead of waiting forever. */
export function readWithin<T>(read: Promise<T>, ms = THIS_MAC_READ_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("this_mac_timeout")), ms);
  });
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

export const thisMac = {
  status: () => readWithin(invoke<ThisMacStatus>({ kind: "status" })),
  /**
   * The runner's code for the site to confirm; null when this computer is already in `orgId`. `orgName` is
   * what the app's own dialog names (display only).
   */
  connect: (orgId: string, orgName?: string) =>
    invoke<{ userCode: string | null }>({ kind: "connect", orgId, ...(orgName ? { orgName } : {}) }),
  /** The socket again (this Mac went offline for `orgId`). */
  reconnect: (orgId: string) => invoke<unknown>({ kind: "reconnect", orgId }),
  openPrefs: (tab: PrefsTab) => invoke<unknown>({ kind: "prefs", tab }),
  /** The menu bar's popover, where access requests are answered. */
  showRequests: () => invoke<unknown>({ kind: "requests" }),
  /** System Settings on the microphone's list (a voice message macOS refused); an older app refuses it. */
  openMicrophoneSettings: () => invoke<unknown>({ kind: "privacy", pane: "microphone" }),
  /** System Settings on the Local Network list (Wi-Fi pairing found no phone); an older app refuses it. */
  openLocalNetworkSettings: () => invoke<unknown>({ kind: "privacy", pane: "network" }),
  /**
   * The app icon on this computer (ADR 0179): one of the app's ids, or an agent with the Dock's and the windows'
   * pictures drawn here (PNG in base64); the app keeps and shows it, and answers the one kept (nothing asked: reads it).
   */
  appIcon: (
    pick?:
      | { icon: string }
      | { agent: { orgId: string; id: string; name: string; look: object; dock: string; window: string } },
  ) => invoke<{ icon?: string; agent?: unknown }>({ kind: "appIcon", ...pick }),
  /** The Dock's badge: how many wait on the person, and unread (a dot when nothing waits). */
  badge: (waiting: number, unread: number) => invoke<unknown>({ kind: "badge", waiting, unread }),
  /** The Mac's Go menu: the person's organizations (⌘⌥1–9). */
  orgs: (orgs: { id: string; name: string }[]) => invoke<unknown>({ kind: "orgs", orgs }),
  /**
   * A notification while the app is in the background (the app limits how many); `path` opens on a click. With
   * `phoneId` (a phone of the person's that someone's agent uses), it has a Stop button, the same stop as the web's.
   */
  notify: (title: string, body: string, path: string, stop?: { orgId: string; phoneId: string }) =>
    invoke<unknown>({ kind: "notify", title, body, path, ...stop }),
  /**
   * The notch's island on a Mac, at once: a notification as it arrived, the agent's name and look as this page knows
   * them, and the workspace's unread count. The app shows only an agent's message, question, approval or failed run,
   * and only while the window is behind (apps/desktop/electron/main/island.ts).
   */
  island: (
    orgId: string,
    notification: AppNotification,
    agent: { name: string; appearance?: unknown } | undefined,
    unread: number,
  ) => invoke<unknown>({ kind: "island", orgId, notification, unread, ...(agent ? { agent } : {}) }),
  /** Dismisses a settled notification from the Mac's notch immediately (read, done, dismissed elsewhere). */
  islandRead: (orgId: string, id: string) => invoke<unknown>({ kind: "islandRead", orgId, id }),
  /** Reports currently active agent runs in this org to the Mac's notch (cloud & remote workspaces). */
  islandWorking: (
    orgId: string,
    agents: Array<{ runId: string; agentId: string; name: string; task: string; link: string; appearance?: unknown }>,
  ) => invoke<unknown>({ kind: "islandWorking", orgId, agents }),
  /** Reports active talkable agents in this org to the Mac's notch rollover launcher. */
  islandAgents: (orgId: string, agents: Array<{ agentId: string; name: string; link: string; appearance?: unknown }>) =>
    invoke<unknown>({ kind: "islandAgents", orgId, agents }),
  /**
   * On the server the app runs here: the app signs its owner in (its owner key buys a one-time sign-in, which
   * this window trades at `/desktop/handover`; the key never reaches the page). The window moves there.
   */
  signIn: () => invoke<unknown>({ kind: "signIn" }),
  /** The app's own window to pick another server (its first run), from the sign-in page. */
  otherServer: () => invoke<unknown>({ kind: "servers" }),
  /** The folder where the server the app runs here keeps its files, in Finder or the file manager. */
  revealFiles: () => invoke<unknown>({ kind: "files" }),
  /** A file the app downloaded, selected in its folder: `id` is the token the app gave the page for it (`downloadToasts`). */
  revealDownload: (id: string) => invoke<unknown>({ kind: "revealDownload", id }),
  /** The app's own newer version, if its check found one (apps/desktop `app-update.ts`). */
  appUpdate: () => invoke<{ update: { version: string; notes: string } | null }>({ kind: "appUpdate" }),
  /** Downloads the app's newer version and reopens on it; `installing` false when there was nothing newer. */
  installAppUpdate: () => invoke<{ installing: boolean }>({ kind: "installAppUpdate" }),
  /** The other servers' workspaces, as the app read them with each one's session (ADR 0154). */
  workspaces: () =>
    readWithin(invoke<{ servers: DesktopServerWorkspaces[] }>({ kind: "workspaces" })).then((r) => r.servers),
  /**
   * The window goes to a workspace of another server of the app's list, already signed in there. `account`: which of
   * that server's accounts it belongs to, when the app read several (ADR 0183).
   */
  openWorkspace: (server: string, orgId: string, account?: string) =>
    invoke<unknown>({ kind: "openWorkspace", server, orgId, ...(account ? { account } : {}) }),
  /**
   * The words the app's cover shows over the next page load, a workspace switch's (docs/adr/doug-0060-animations.md,
   * addendum 2026-11-29): "Switching workspace" and where to. An older app refuses it: its cover opens as usual.
   */
  coverNote: (title: string, line: string) => invoke<unknown>({ kind: "coverNote", title, name: line }),
  /** The app's own window to add a workspace: a new one on TALOS, or the team's server. */
  addWorkspace: () => invoke<unknown>({ kind: "addWorkspace" }),
  /**
   * The window goes to a server of the app's list on its own first page (its sign-in when the app has no session
   * there). An app without it refuses: the caller falls back to the app's servers window.
   */
  openServer: (server: string, options?: { newWindow?: boolean }) =>
    invoke<unknown>({ kind: "openServer", server, ...(options?.newWindow ? { newWindow: true } : {}) }),
  /** One more window of the app on this page's server, beside this one (ADR doug-0156). An older app refuses it. */
  newWindow: () => invoke<unknown>({ kind: "newWindow" }),
};

/**
 * The app keeps a window per server, several open at once (`serverWindows` in `window.__agentesDesktop`, ADR
 * doug-0156): a workspace of another server opens in that server's own window and this one stays where it is. An older
 * app moves this window there instead.
 */
export const desktopServerWindows = () =>
  inDesktopApp() &&
  (window as { __agentesDesktop?: { serverWindows?: unknown } }).__agentesDesktop?.serverWindows === true;

/** The app lists every server's workspaces (`workspaces` in `window.__agentesDesktop`, ADR 0154); older apps don't. */
export const desktopListsWorkspaces = () =>
  inDesktopApp() && (window as { __agentesDesktop?: { workspaces?: unknown } }).__agentesDesktop?.workspaces === true;

/** The app takes `otherServer` (`servers` in `window.__agentesDesktop`); older apps refuse it. */
export const desktopPicksServer = () =>
  inDesktopApp() && (window as { __agentesDesktop?: { servers?: unknown } }).__agentesDesktop?.servers === true;

/** The app keeps the person's app icon (`appIcon` in `window.__agentesDesktop`, ADR 0179); older apps refuse it. */
export const desktopPicksAppIcon = () =>
  inDesktopApp() && (window as { __agentesDesktop?: { appIcon?: unknown } }).__agentesDesktop?.appIcon === true;

/** The app takes `revealFiles` (`files` in `window.__agentesDesktop`); older apps refuse it. */
export const desktopRevealsFiles = () =>
  inDesktopApp() && (window as { __agentesDesktop?: { files?: unknown } }).__agentesDesktop?.files === true;

/** Installed Mini-App record returned by Desktop IPC. */
export interface LocalAppInstalledEntry {
  orgId: string;
  appId: string;
  name: string;
  launcherPath: string;
  iconPath: string | null;
  desktopPath: string | null;
  bundleId: string;
  installedAt: string;
  updatedAt: string;
}

interface StandaloneBridge {
  openChat(input: { orgId: string; channelId: string; threadId?: string | null }): Promise<void>;
  install(input: { orgId: string; appId: string; name: string }): Promise<LocalAppInstalledEntry>;
  uninstall(input: { orgId: string; appId: string }): Promise<{ removed: boolean }>;
  addToDesktop(input: { orgId: string; appId: string; name: string }): Promise<LocalAppInstalledEntry>;
  removeFromDesktop(input: { orgId: string; appId: string }): Promise<LocalAppInstalledEntry | null>;
  listInstalled(input: { orgId: string }): Promise<LocalAppInstalledEntry[]>;
}

const standaloneBridge = (): StandaloneBridge | null =>
  typeof window !== "undefined" ? ((window as { __talosLocalApp?: StandaloneBridge }).__talosLocalApp ?? null) : null;

/** Running inside a standalone Desktop Mini-App window (`local-app-window.cjs`). */
export const inLocalAppWindow = () => standaloneBridge() !== null;

/** Desktop app supports standalone Mini-App windows & OS launcher / Desktop shortcuts. */
export const desktopHasLocalApps = () =>
  inLocalAppWindow() ||
  (inDesktopApp() && (window as { __agentesDesktop?: { localApps?: unknown } }).__agentesDesktop?.localApps === true);

export const localAppDesktop = {
  openWindow: async (orgId: string, appId: string, title?: string): Promise<void> => {
    if (desktopHasLocalApps() && inDesktopApp()) {
      await invoke<unknown>({ kind: "localAppOpenWindow", orgId, appId, ...(title ? { title } : {}) });
      return;
    }
    const url = `/local-app/${encodeURIComponent(orgId)}/${encodeURIComponent(appId)}`;
    window.open(url, `talos-app-${appId}`, "width=1080,height=760,noopener");
  },
  openChat: async (
    orgId: string,
    channelId: string,
    threadId?: string | null,
    fallbackNavigate?: () => void,
  ): Promise<void> => {
    const bridge = standaloneBridge();
    if (bridge) {
      await bridge.openChat({ orgId, channelId, threadId });
      return;
    }
    fallbackNavigate?.();
  },
  install: async (orgId: string, appId: string, name: string): Promise<LocalAppInstalledEntry> => {
    const bridge = standaloneBridge();
    if (bridge) return bridge.install({ orgId, appId, name });
    return invoke<LocalAppInstalledEntry>({ kind: "localAppInstall", orgId, appId, name });
  },
  uninstall: async (orgId: string, appId: string): Promise<{ removed: boolean }> => {
    const bridge = standaloneBridge();
    if (bridge) return bridge.uninstall({ orgId, appId });
    return invoke<{ removed: boolean }>({ kind: "localAppUninstall", orgId, appId });
  },
  addToDesktop: async (orgId: string, appId: string, name: string): Promise<LocalAppInstalledEntry> => {
    const bridge = standaloneBridge();
    if (bridge) return bridge.addToDesktop({ orgId, appId, name });
    return invoke<LocalAppInstalledEntry>({ kind: "localAppAddToDesktop", orgId, appId, name });
  },
  removeFromDesktop: async (orgId: string, appId: string): Promise<LocalAppInstalledEntry | null> => {
    const bridge = standaloneBridge();
    if (bridge) return bridge.removeFromDesktop({ orgId, appId });
    return invoke<LocalAppInstalledEntry | null>({ kind: "localAppRemoveFromDesktop", orgId, appId });
  },
  listInstalled: async (orgId: string): Promise<LocalAppInstalledEntry[]> => {
    const bridge = standaloneBridge();
    if (bridge) return bridge.listInstalled({ orgId });
    if (!desktopHasLocalApps()) return [];
    return invoke<LocalAppInstalledEntry[]>({ kind: "localAppListInstalled", orgId });
  },
  cleanup: async (orgId: string, keepIds: string[]): Promise<void> => {
    if (!desktopHasLocalApps() || !inDesktopApp()) return;
    await invoke<unknown>({ kind: "localAppCleanup", orgId, keepIds }).catch(() => {});
  },
};

/**
 * The app's "Show QR code" (Preferences › Servers) opens the site with `?open=phone`: "Open on your phone"
 * opens once the account button is on screen.
 */
const phone = { asked: false, listeners: new Set<() => void>() };
export const asksForPhone = (search: string) => new URLSearchParams(search).get("open") === "phone";
export function askForPhone() {
  phone.asked = true;
  for (const listener of phone.listeners) listener();
}
/** True once per ask. */
export function takePhoneAsk() {
  const asked = phone.asked;
  phone.asked = false;
  return asked;
}
export function onPhoneAsk(listener: () => void) {
  phone.listeners.add(listener);
  return () => {
    phone.listeners.delete(listener);
  };
}

/** Schedules an idle desktop callback (with a short timer fallback) and returns its cancellation cleanup. */
export function onDesktopIdle(task: () => void, timeout = 250, fallbackMs = 120): () => void {
  const idle = globalThis as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  if (idle.requestIdleCallback) {
    const handle = idle.requestIdleCallback(task, { timeout });
    return () => idle.cancelIdleCallback?.(handle);
  }
  const timer = setTimeout(task, fallbackMs);
  return () => clearTimeout(timer);
}

/** The window's title in the app (and the tab's in a browser) while a screen shows; back when it goes. */
export function useDocumentTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    const before = document.title;
    document.title = title;
    return () => {
      document.title = before;
    };
  }, [title]);
}
