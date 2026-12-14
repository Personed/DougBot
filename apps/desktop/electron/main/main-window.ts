/**
 * The main window: the server open now inside the app (TALOS, or a server of the person's own, `servers.ts`). It
 * loads the server's pages itself, so every change to the web shows here at once, and gets no access to this computer:
 * six calls only (the `main-window` preload and `MAIN_COMMANDS`): the window's own minimize, maximize and close, the
 * system's right-click menu, `page_ready`, and `this_mac`. Links to anywhere else open in the person's browser, and so
 * does social sign-in (Google and Apple refuse embedded web views): the site hands the session back through
 * `/desktop/sign-in` and `/desktop/signed-in` (apps/server desktop-sign-in.ts). What the site may ask of this computer
 * is `this_mac` (see `thisMac`).
 *
 * Several may be open at once, each on its own server, side by side (docs/adr/doug-0156-desktop-multi-server-windows.md):
 * each window has its own cover, its own page state and its own server, and every call of a page is answered for the
 * window it came from (`BrowserWindow.fromWebContents(event.sender)`), never for "the" window. They all live in this
 * one process, so `servers.json`, the runners, the tray and the Dock are never raced by a second app.
 *
 * The rules (where a navigation goes, what a request may hold, how often a notification shows) are plain functions;
 * a window is made in `open`.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type {
  BrowserWindow,
  Event as ElectronEvent,
  IpcMainInvokeEvent,
  Notification as SystemNotification,
} from "electron";
import { isMainLabel, mainLabelFor, type ServerWindowLabel } from "../shared/commands";
import { api } from "./api";
import * as appIcon from "./app-icon";
import * as appUpdate from "./app-update";
import * as cover from "./cover";
import { servedHere } from "./discover";
import { forgetWindow, setBadge, setWindowBadge, totals } from "./dock";
import { DOWNLOAD_TOKEN, downloadToastScript, keepDownload, revealDownload } from "./downloads";
import * as hostSync from "./host-sync";
import { goodId } from "./ids";
import { register, respond } from "./ipc";
import * as island from "./island";
import { beginQuit } from "./lifecycle";
import * as localApps from "./local-apps";
import * as local from "./local-server";
import {
  addServerWindow,
  allServerWindows,
  currentServerWindow,
  mainFocused,
  mainWindow,
  noteFocused,
  removeServerWindow,
  type ServerWindowEntry,
  serverWindowFor,
  serverWindowForOrigin,
  setServerOrigin,
} from "./main-ref";
import * as menus from "./menus";
import { takeNoticeClick } from "./notify";
import { appRoot, homeDir, inspectorBuild, isLinux, isMac } from "./paths";
import * as servers from "./servers";
import * as sessions from "./sessions";
import * as ui from "./ui-windows";
import * as updater from "./updater";
import * as windowState from "./window-state";
import { emitTo, labelOf, pageOf, registerPage, unregisterPage } from "./windows";
import * as workspaces from "./workspaces";

/** The kind of label every server window's is (`main:<id>`; `isMainLabel`). */
export const LABEL = "main";

/** The site sends social sign-in here: it must open in the browser, never in the window. */
export const BROWSER_SIGN_IN = "/desktop/sign-in";
/** The site comes here once the browser handed the session over: the window comes to the front. */
export const SIGNED_IN = "/desktop/signed-in";
/** The help pages: background reading opens in the browser, never in place of the conversation. The site's pages are `/docs` and `/docs/<page>`; `/help` is the older address, which the server redirects there. */
export const HELP = ["/docs", "/help"] as const;
/** `path` is one of the help pages (the folder itself or anything under it, never `/docsx`). */
export const isHelpPath = (path: string): boolean => HELP.some((root) => path === root || path.startsWith(`${root}/`));
/** The server's page that posts its GitHub App manifest to github.com (ADR 0156): the window would hand that post to the browser without its form, so the whole page opens there. */
export const GITHUB_APP_MANIFEST = "/api/app/github-app/manifest/start";
/** Cloudflare Turnstile, the bot check of the site's sign-in pages: its frame loads inside the page. */
export const BOT_CHECK_HOST = "challenges.cloudflare.com";
/**
 * YouTube's privacy-enhanced player, opened by a click on a YouTube link's card (docs/adr/doug-0150-youtube-cards.md):
 * it loads inside the page as a frame, never as the window's page.
 */
export const VIDEO_PLAYER_HOST = "www.youtube-nocookie.com";

/**
 * Chromium's built-in PDF viewer, which the site's PDF previews open (a `blob:` frame of type application/pdf): it draws
 * the pages in a frame of its own at `chrome-extension://<this id>/<stream id>`. Refused, the viewer shows its bar and
 * no page at all.
 */
export const PDF_VIEWER_ID = "mhjfbmdgcfjbbpaeojofohoefgiehjai";

/** Whether a frame inside the page (never the window's own page) may load `url` in place: the video player and the PDF viewer's pages. */
export const framePlays = (url: string): boolean => {
  try {
    const at = new URL(url);
    if (at.protocol === "chrome-extension:") return at.hostname === PDF_VIEWER_ID;
    return (
      at.protocol === "https:" &&
      at.hostname === VIDEO_PLAYER_HOST &&
      at.port === "" &&
      at.pathname.startsWith("/embed/")
    );
  } catch {
    return false;
  }
};

export const MAIN_WIDTH = 1240;
export const MAIN_HEIGHT = 800;
export const MIN_WIDTH = 960;
export const MIN_HEIGHT = 600;
/** A link the system may open is at most this long. */
export const MAX_OUTSIDE_URL = 8192;

// ───────────────────────────── where a navigation goes ─────────────────────────────

/** What a navigation in the window does. */
export type Route = "stay" | "front" | "outside" | "drop";

/** Whether two addresses are the same site: scheme, host and port (the default one counted). */
export const sameSite = (url: URL, site: URL): boolean =>
  url.protocol === site.protocol && url.hostname === site.hostname && effectivePort(url) === effectivePort(site);

function effectivePort(url: URL): string {
  if (url.port) return url.port;
  return url.protocol === "https:" ? "443" : url.protocol === "http:" ? "80" : "";
}

/** The schemes the system may open for the window: the web, mail, and this app's own links (deep-link.ts checks those again when they come back). Anything else a page or a link someone wrote must never be able to launch (file:, smb:, an app's own links…). */
export function outsideOrDrop(url: URL): "outside" | "drop" {
  switch (url.protocol) {
    case "http:":
    case "https:":
    case "mailto:":
    case "talos:":
    case "agenteschat:":
      return "outside";
    default:
      return "drop";
  }
}

/** Where `url` goes while the window shows `site`. */
export function route(url: URL, site: URL): Route {
  switch (url.protocol) {
    case "http:":
    case "https:": {
      if (sameSite(url, site)) {
        const path = url.pathname;
        if (path === BROWSER_SIGN_IN || path === GITHUB_APP_MANIFEST) return "outside";
        if (path === SIGNED_IN) return "front";
        if (isHelpPath(path)) return "outside";
        return "stay";
      }
      if (url.protocol === "https:" && url.hostname === BOT_CHECK_HOST && url.port === "") return "stay";
      return "outside";
    }
    // The site's own previews (sandboxed HTML, PDFs) load from these.
    case "blob:":
    case "data:":
    case "about:":
      return "stay";
    default:
      return outsideOrDrop(url);
  }
}

/**
 * A new window asked for one of the server's own files (`/api/…`, e.g. a portal card's attachment opened with no viewer):
 * the window downloads it instead of moving its page's router to an address that is no page. Routes that must open in
 * the browser (`GITHUB_APP_MANIFEST`) stay `"outside"` and are not turned into downloads.
 */
export const opensAsDownload = (url: URL, site: URL): boolean =>
  (url.protocol === "http:" || url.protocol === "https:") &&
  sameSite(url, site) &&
  route(url, site) === "stay" &&
  url.pathname.startsWith("/api/");

/** The server last chosen (`servers.json`): the one a new window opens when nothing names one; null before the first run chose one. */
export const site = (): URL | null => servers.current();

/**
 * The route for `url` in the window on `origin` (that window's own server, never the one another window shows);
 * with no origin, against the server last chosen; with neither, nothing stays in the window.
 */
export function routeNow(url: URL, origin?: string | null): Route {
  const current = origin ? parseUrl(origin) : site();
  return current ? route(url, current) : outsideOrDrop(url);
}

function parseUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** Opens `url` in the person's browser, when it is a link the system may open. */
export function openOutside(url: URL): void {
  if (url.href.length > MAX_OUTSIDE_URL || outsideOrDrop(url) === "drop") return;
  void api()
    .shell.openExternal(url.href)
    .catch(() => {});
}

/** Whether this computer's agents may work for `origin`: any server elsewhere, never a server on this computer itself, the server here included at its Tailscale address. */
export const agentsHere = servers.agentsHere;

// ───────────────────────────── looks ─────────────────────────────

/** What the window shows before the site paints: the site's own background (packages/ui tokens.css `--side`), never the web view's white. */
export const backdrop = cover.backdrop;

/**
 * Where `url` goes inside the page that is already there: the site's router (`__agentesNavigate`, apps/web
 * __root.tsx) moves without loading the page again; before the site is up, a plain load.
 */
export function goInPage(url: URL): string | null {
  const path = `${url.pathname}${url.search}${url.hash}`;
  if (path === "/") return null; // the root: only the window comes, as the person left it
  return `(window.__agentesNavigate || ((p) => location.assign(p)))(${JSON.stringify(path)})`;
}

/** The window's name for the page's title: the site's own long title (sign-in, the landing) is just the app's. */
export function windowTitle(title: string): string {
  const t = title.trim();
  // The window is named TALOS; the site's long title may still start with either name.
  if (t === "" || t.startsWith("agentes.chat ·") || t.startsWith("TALOS ·")) return "TALOS";
  return t;
}

/** Drag regions for pages of servers older than the app's own CSS: `data-tauri-drag-region` drags, interactive controls and top overlays don't. */
export const DRAG_CSS = `[data-tauri-drag-region]{-webkit-app-region:drag}[data-tauri-drag-region] :is(button,a,input,textarea,select,[role="button"],[tabindex],.titlebar__nav,.titlebar__workspace,.titlebar__search){-webkit-app-region:no-drag}:is(.ni,.thread-panel,.thread-panel__scrim,.members-sheet__scrim,.brw-ac.is-full,.wiki-nav,.wiki__scrim,.shell__scrim,.sidebar[data-open="true"],.t3-side,.t3-scrim,[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],dialog[open],[data-radix-popper-content-wrapper]){-webkit-app-region:no-drag}`;

// ───────────────────────────── downloads ─────────────────────────────

/** Where a download lands: ~/Downloads under its own name, never over an existing file. Null when the name is no file's. */
export function downloadTarget(dir: string, suggested: string, exists: (path: string) => boolean): string | null {
  const name = basename(suggested.replaceAll("\\", "/"));
  if (name === "" || name === "." || name === "..") return null;
  const first = join(dir, name);
  if (!exists(first)) return first;
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let n = 1; n < 1000; n += 1) {
    const next = join(dir, `${stem} (${n})${ext}`);
    if (!exists(next)) return next;
  }
  return null;
}

/** The quarantine mark a browser gives (flags, when in hex seconds, who): the Mac checks the file before it opens. */
export const quarantineValue = (nowSecs: number): string => `0081;${nowSecs.toString(16)};TALOS;`;

/**
 * A file downloaded from the site gets the quarantine mark, as from a browser, so the Mac checks it before it opens.
 * Only here: the app-wide switch (LSFileQuarantineEnabled) also marked what the agents' commands make, and Gatekeeper
 * then stopped every binary they built (Info.plist).
 */
function quarantine(path: string): void {
  if (!isMac()) return;
  execFile(
    "/usr/bin/xattr",
    ["-w", "com.apple.quarantine", quarantineValue(Math.floor(Date.now() / 1000)), path],
    () => {},
  );
}

/**
 * A session's downloads (each session a server window loads in, `sessions.ts` `prepare`): the server windows' only, from
 * whichever is open; the app's own pages download nothing.
 */
export function wireDownloads(target: import("electron").Session): void {
  const { app } = api();
  target.on("will-download", (_event, item, contents) => {
    if (!isMainLabel(labelOf(contents))) return;
    const path = downloadTarget(app.getPath("downloads"), item.getFilename(), existsSync);
    if (!path) {
      item.cancel();
      return;
    }
    item.setSavePath(path);
    item.once("done", (_done, state) => {
      if (state !== "completed") return;
      quarantine(path);
      const token = keepDownload(path);
      const name = basename(path);
      const folder = dirname(path);
      // The page's toast in the window that downloaded (`downloads.ts`); the system's notification when the window is
      // behind or the page is too old to show one. A click on it shows the file in its folder.
      const shown = contents.isDestroyed()
        ? Promise.resolve(false)
        : contents.executeJavaScript(downloadToastScript(token, name, basename(folder))).then(
            (said) => said === true,
            () => false,
          );
      void shown.then((said) => {
        if (!said || !mainFocused()) menus.downloaded(name, folder, () => void revealDownload(token).catch(() => {}));
      });
    });
  });
}

// ───────────────────────────── what the page may ask ─────────────────────────────

const PREF_TABS = ["folders", "tools", "updates"] as const;
/** Organizations in the Go menu (⌘⌥1–9 for the first nine). */
export const MAX_ORGS = 20;
/** A notification's size, as a phone push's (apps/server push-messages.ts). */
export const NOTIFY_TITLE_MAX = 80;
export const NOTIFY_BODY_MAX = 180;
/** A notification handed to the island, at most this much JSON. */
export const ISLAND_MAX = 16 * 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasControlChar = (text: string, allowNewline = false): boolean => {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code <= 0x1f || (code >= 0x7f && code <= 0x9f)) && !(allowNewline && ch === "\n")) return true;
  }
  return false;
};

/** A short display name the page sends (an organization's): trimmed, at most 80 characters. */
export function displayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = Array.from(value.trim()).slice(0, 80).join("");
  return name !== "" && !hasControlChar(name) ? name : null;
}

export type Request = Record<string, unknown> & { kind: string };

/** The request rebuilt from the keys it may have; anything else is refused with a word. */
export function checked(raw: unknown): Request {
  if (!isRecord(raw)) throw "unknown request";
  const text = (key: string): string | undefined => (typeof raw[key] === "string" ? (raw[key] as string) : undefined);
  const org = (): string => {
    const id = text("orgId") ?? "";
    if (!goodId(id)) throw "bad organization id";
    return id;
  };
  const server = (): string => {
    const s = text("server") ?? "";
    if (servers.originOf(s) !== s) throw "bad server";
    return s;
  };
  const count = (key: string): number => {
    const v = raw[key];
    return typeof v === "number" && Number.isInteger(v) && v >= 0 ? Math.min(v, 100_000) : 0;
  };
  switch (text("kind")) {
    case "status":
      return { kind: "status" };
    case "requests":
      return { kind: "requests" };
    case "signIn":
      return { kind: "signIn" };
    case "servers":
      return { kind: "servers" };
    // Every server's workspaces (ADR 0154): the app reads them; the page asks nothing of its own.
    case "workspaces":
      return { kind: "workspaces" };
    case "addWorkspace":
      return { kind: "addWorkspace" };
    // A server of the app's list: only its origin, and whether it opens in another window even when one shows it.
    case "openServer":
      return raw.newWindow === true
        ? { kind: "openServer", server: server(), newWindow: true }
        : { kind: "openServer", server: server() };
    // Another window on the asking page's own server, beside it (docs/adr/doug-0156-desktop-multi-server-windows.md).
    case "newWindow":
      return { kind: "newWindow" };
    // A workspace of another server of the app's list: only its origin and the workspace's id.
    case "openWorkspace": {
      const out: Request = { kind: "openWorkspace", server: server(), orgId: org() };
      // Which of that server's accounts it belongs to (ADR 0183): an id, like the workspace's.
      const account = text("account");
      if (account !== undefined) {
        if (!goodId(account)) throw "bad account id";
        out.account = account;
      }
      return out;
    }
    // The folder is the app's to know: the page names none.
    case "files":
      return { kind: "files" };
    // A finished download in its folder: the page names the token the app gave it (`downloads.ts`), never a path.
    case "revealDownload": {
      const id = text("id") ?? "";
      if (!DOWNLOAD_TOKEN.test(id)) throw "bad download";
      return { kind: "revealDownload", id };
    }
    // The app's new version (`app-update.ts`): what it is, and "Update now". The page names nothing else.
    case "appUpdate":
    case "installAppUpdate":
      return { kind: text("kind") as string };
    // A workspace switch's words for the cover over the next load: two short lines of text, never markup.
    case "coverNote": {
      const title = displayName(raw.title);
      if (!title) throw "bad title";
      return { kind: "coverNote", title, name: displayName(raw.name) ?? "" };
    }
    // The app icon (ADR 0179): one of the app's own ids, an agent the site drew (who it is and its two PNGs), or none to read the one kept.
    case "appIcon": {
      if (raw.agent !== undefined && raw.agent !== null) {
        const who = appIcon.about(raw.agent);
        if (!who) throw "bad agent";
        const agent = raw.agent as Record<string, unknown>;
        const dock = typeof agent.dock === "string" && appIcon.picture(agent.dock) ? agent.dock : null;
        const window = typeof agent.window === "string" && appIcon.picture(agent.window) ? agent.window : null;
        if (!dock || !window) throw "bad picture";
        return { kind: "appIcon", agent: who, dock, window };
      }
      const icon = text("icon");
      if (icon === undefined) return { kind: "appIcon" };
      if (!appIcon.find(icon)) throw "unknown icon";
      return { kind: "appIcon", icon };
    }
    case "connect": {
      const out: Request = { kind: "connect", orgId: org() };
      const name = displayName(raw.orgName);
      if (name) out.orgName = name;
      return out;
    }
    case "reconnect":
      return { kind: "reconnect", orgId: org() };
    case "prefs": {
      const tab = text("tab");
      if (tab && (PREF_TABS as readonly string[]).includes(tab)) return { kind: "prefs", tab };
      throw "unknown tab";
    }
    // The Dock's badge: two counts, nothing else.
    case "badge":
      return { kind: "badge", waiting: count("waiting"), unread: count("unread") };
    // The Go menu's organizations: ids like `orgId`, short names.
    case "orgs": {
      if (!Array.isArray(raw.orgs)) throw "bad organizations";
      const orgs = raw.orgs.slice(0, MAX_ORGS).map((entry: unknown) => {
        const id = isRecord(entry) ? entry.id : undefined;
        const name = isRecord(entry) ? displayName(entry.name) : null;
        if (typeof id !== "string" || !goodId(id) || !name) throw "bad organization";
        return { id, name };
      });
      return { kind: "orgs", orgs };
    }
    // A notification: short text, and a path of the same server to open when the app comes back.
    case "notify": {
      const title = (text("title") ?? "").trim();
      const body = (text("body") ?? "").trim();
      const path = text("path") ?? "/";
      const fits =
        title !== "" &&
        Array.from(title).length <= NOTIFY_TITLE_MAX &&
        Array.from(body).length <= NOTIFY_BODY_MAX &&
        !hasControlChar(`${title}${body}`, true);
      const local = path.startsWith("/") && !path.startsWith("//") && !path.includes("\\") && path.length <= 512;
      if (!fits || !local) throw "bad notification";
      const out: Request = { kind: "notify", title, body, path };
      // Someone's agent uses a phone here: the web's Stop, as the notification's button.
      const phone = text("phoneId");
      if (phone !== undefined) {
        if (!goodId(phone)) throw "bad notification";
        out.stop = { orgId: org(), phoneId: phone };
      }
      return out;
    }
    // What the page just heard for the notch's island: the notification as the inbox has it, the agent's name and look as the page knows them, the workspace's unread count. Only those keys, kept small.
    case "island": {
      const notification = raw.notification;
      if (!isRecord(notification) || JSON.stringify(notification).length > ISLAND_MAX) throw "bad notification";
      const out: Request = { kind: "island", orgId: org(), notification, unread: count("unread") };
      if (raw.agent !== undefined && raw.agent !== null) {
        const sent: Record<string, unknown> = {};
        const agent = isRecord(raw.agent) ? raw.agent : {};
        const name = displayName(agent.name);
        if (name) sent.name = name;
        const look = agent.appearance;
        if (isRecord(look) && JSON.stringify(look).length <= 1024) sent.appearance = look;
        out.agent = sent;
      }
      return out;
    }
    // A notification settled elsewhere (read, done, dismissed, removed): dropped from the notch right away.
    case "islandRead": {
      const id = text("id") ?? "";
      if (!goodId(id)) throw "bad notification";
      return { kind: "islandRead", orgId: org(), id };
    }
    // Live active cloud/remote runs (`max 3`) and workspace bots for the rollover launcher (`max 24`).
    case "islandWorking":
    case "islandAgents": {
      const kind = text("kind") as "islandWorking" | "islandAgents";
      const working = kind === "islandWorking";
      const err = working ? "bad working" : "bad agents";
      const orgId = org();
      if (!Array.isArray(raw.agents)) throw err;
      const agents = raw.agents.slice(0, working ? 3 : 24).map((entry: unknown) => {
        if (!isRecord(entry)) throw err;
        const agentId = typeof entry.agentId === "string" ? entry.agentId : "";
        const name = displayName(entry.name);
        const link = typeof entry.link === "string" ? entry.link : "";
        const validLink =
          link.startsWith(`/org/${orgId}/`) && !link.includes("//") && !link.includes("\\") && link.length <= 400;
        if (!goodId(agentId) || !name || !validLink) throw err;
        const out: Record<string, unknown> = { agentId, name, link };
        if (working) {
          const runId = typeof entry.runId === "string" ? entry.runId : "";
          const rawTask = typeof entry.task === "string" ? entry.task.trim() : "";
          const task = Array.from(rawTask).slice(0, 160).join("");
          if (!goodId(runId) || hasControlChar(task)) throw err;
          out.runId = runId;
          out.task = task;
        }
        if (entry.appearance !== undefined && entry.appearance !== null) {
          if (!isRecord(entry.appearance) || JSON.stringify(entry.appearance).length > 1024) throw err;
          out.appearance = entry.appearance;
        }
        return out;
      });
      return { kind, orgId, agents };
    }
    case "localAppOpenWindow": {
      const orgId = org();
      const appId = text("appId") ?? "";
      if (!localApps.LOCAL_APP_ID.test(appId)) throw "bad app id";
      const title = displayName(raw.title) ?? undefined;
      return { kind: "localAppOpenWindow", orgId, appId, ...(title ? { title } : {}) };
    }
    case "localAppInstall":
    case "localAppAddToDesktop": {
      const orgId = org();
      const appId = text("appId") ?? "";
      if (!localApps.LOCAL_APP_ID.test(appId)) throw "bad app id";
      const name = displayName(raw.name);
      if (!name) throw "bad app name";
      const kind = raw.kind === "localAppInstall" ? "localAppInstall" : "localAppAddToDesktop";
      return { kind, orgId, appId, name };
    }
    case "localAppUninstall":
    case "localAppRemoveFromDesktop": {
      const orgId = org();
      const appId = text("appId") ?? "";
      if (!localApps.LOCAL_APP_ID.test(appId)) throw "bad app id";
      const kind = raw.kind === "localAppUninstall" ? "localAppUninstall" : "localAppRemoveFromDesktop";
      return { kind, orgId, appId };
    }
    case "localAppListInstalled":
      return { kind: "localAppListInstalled", orgId: org() };
    case "localAppCleanup": {
      const orgId = org();
      if (!Array.isArray(raw.keepIds)) throw "bad keepIds";
      const keepIds = raw.keepIds
        .slice(0, 500)
        .filter((id): id is string => typeof id === "string" && localApps.LOCAL_APP_ID.test(id));
      return { kind: "localAppCleanup", orgId, keepIds };
    }
    default:
      throw "unknown request";
  }
}

/** `files` reaches the popover only from the server here's own page, marked `local`: the folder it shows is this computer's. */
export function filesGate(request: Request, serverHere: boolean): Request {
  if (request.kind !== "files") return request;
  if (!serverHere) throw "not_here";
  return { ...request, local: true };
}

// ───────────────────────────── notifications ─────────────────────────────

/** At most one notification every 3 seconds and 60 an hour. */
export const NOTIFY_GAP_MS = 3000;
export const NOTIFY_PER_HOUR = 60;

/** Whether one more notification fits the limits at `now` (and counts it). */
export function noticeFits(sent: number[], now: number): boolean {
  while (sent.length > 0 && now - (sent[0] ?? now) > 3_600_000) sent.shift();
  const last = sent[sent.length - 1];
  if ((last !== undefined && now - last < NOTIFY_GAP_MS) || sent.length >= NOTIFY_PER_HOUR) return false;
  sent.push(now);
  return true;
}

const notices = { on: true, sent: [] as number[] };
const liveNotices = new Set<SystemNotification>();

/** Preferences › General › "Let me know about messages and requests" (the popover sends it at start). */
export function setNoticesOn(on: boolean): void {
  notices.on = on;
}

export interface Stop {
  server: string;
  orgId: string;
  phoneId: string;
}

/** The notifications' Stop button: the web's own, with the window's session for that server. When it can't (signed out, offline, no longer allowed), the phone's page opens, where Stop is. */
async function stopPhone(stop: Stop): Promise<void> {
  const path = `/api/app/organizations/${stop.orgId}/devices/phones/${stop.phoneId}/stop`;
  const stopped = await workspaces.withSession(stop.server, "POST", path, "{}").then(
    (answer) => answer.status >= 200 && answer.status < 300,
    () => false,
  );
  if (!stopped) {
    const url = parseUrl(`${stop.server}/org/${stop.orgId}/settings/devices/phones/${stop.phoneId}`);
    if (url) await showUrl(url).catch(() => {});
  }
}

/**
 * A notification with the site's limits: only while the window isn't in front, only while the person wants them, at most
 * one every 3 seconds and 60 an hour. `url` (a page of a server of the app's list, the one open or another, ADR 0154)
 * opens when it is clicked; only a click opens a page: coming back to the app any other way (its icon, Alt+Tab) leaves
 * the window where it was.
 */
export function showNotice(title: string, body: string, url: URL, stop?: Stop | null): void {
  if (mainFocused() || !notices.on || !noticeFits(notices.sent, Date.now())) return;
  const { Notification } = api();
  if (!Notification.isSupported()) return;
  const stopLabel = stop ? menus.labels().notifyStop : undefined;
  const notification = new Notification({
    title,
    body,
    // The Mac's notifications have buttons; elsewhere the click opens the phone's page, where Stop is.
    ...(isMac() && stop && stopLabel ? { actions: [{ type: "button" as const, text: stopLabel }] } : {}),
  });
  liveNotices.add(notification);
  const done = () => liveNotices.delete(notification);
  notification.on("click", () => {
    done();
    void showUrl(url).catch(() => {});
  });
  notification.on("action", () => {
    done();
    if (stop) void stopPhone(stop);
  });
  notification.on("close", done);
  notification.on("failed", done);
  notification.show();
}

/** The system's notification for a workspace's news: its click opens `url` in the main window. */
export function workspaceNotice(title: string, body: string, url: string): void {
  const page = parseUrl(url);
  if (page) showNotice(title, body, page, null);
}

// ───────────────────────────── the windows ─────────────────────────────

/** What a window's navigations remember: the status of the page it loaded last, and whether its first load is under way. */
export interface NavState {
  lastStatus: number | null;
  /**
   * The window's first page is loading (from `loadURL` until that navigation starts, or the call ends): the engine says
   * it starts after the window is made and its cover attached, and it is not "a page loading again".
   */
  making: boolean;
}

/** One server window as this module keeps it: the registry's entry, its cover and its page's own state. */
interface Held extends NavState {
  entry: ServerWindowEntry;
  cover: cover.CoverView;
  lastFit: { zoom: number; full: boolean; maximized: boolean } | null;
}

const held = new Map<number, Held>();
/** The rules' own state, for the tests that run them without a window. */
const loose: NavState = { lastStatus: null, making: false };
let leaving = false;
/** The first window of this run marks the opening (cover.ts `opening`); the ones after it are no opening. */
let openedOnce = false;

const heldOf = (win: BrowserWindow | null | undefined): Held | null => {
  if (!win || win.isDestroyed()) return null;
  return held.get(win.webContents.id) ?? null;
};
const heldNow = (): Held | null => heldOf(mainWindow());

/** The status of the page that loaded last in the window in front (`did-navigate`), for `cover.siteLoaded`; null until that page's own answer. */
export const loadStatus = (state: NavState = heldNow() ?? loose): number | null => state.lastStatus;

/** A page answered: its status. */
export function pageAnswered(status: number, state: NavState = loose): void {
  state.lastStatus = status;
}

/**
 * A navigation of a window's top frame starts: whether the cover covers it. The status of the page before is
 * forgotten (the new page answers with its own), and the first navigation of a window just made is never "a page
 * loading again". The engine says a navigation starts before this window's own rules have refused it (`will-navigate`
 * comes next): the cover is for a page that will load, never for one sent to the browser or dropped.
 */
export function coverForNavigation(
  details: { isMainFrame: boolean; isSameDocument: boolean; url: string },
  routeOf: (url: URL) => Route = routeNow,
  state: NavState = loose,
): boolean {
  if (!details.isMainFrame || details.isSameDocument) return false;
  state.lastStatus = null;
  if (state.making) {
    state.making = false;
    return false;
  }
  const target = parseUrl(details.url);
  if (!target) return false;
  const where = routeOf(target);
  return where === "stay" || where === "front";
}

/** Whether a main-frame load failure (`did-fail-load`) should put the cover up so Chromium's error page never stays exposed. */
export function coverForFailedLoad(errorCode: number, isMainFrame: boolean): boolean {
  // ERR_ABORTED (-3) means a newer navigation replaced this one, not a failure.
  return isMainFrame && errorCode !== -3;
}

/** For tests: a window is being made (`loadURL` asked, its navigation not started). */
export function setMaking(on: boolean, state: NavState = loose): void {
  state.making = on;
}

/** The app is leaving: the windows' close really closes. */
export function setLeaving(): void {
  leaving = true;
}

/** `win` (the window in front, or the last to come forward, when none is named) comes to the front, restored if it was minimized. */
export function front(win: BrowserWindow | null = mainWindow()): void {
  if (!win || win.isDestroyed()) throw "window not found";
  if (win.isMinimized()) win.restore();
  win.show();
  if (isMac()) api().app.focus({ steal: true });
  win.focus();
}

/** Script injected into a server window to keep its zoom, full-screen and real maximized state in sync with Electron. */
export const fitPageScript = (zoom: number, full: boolean, maximized: boolean): string =>
  `document.documentElement.style.setProperty('--app-zoom','${zoom}');document.documentElement.toggleAttribute('data-fullscreen',${full});document.documentElement.setAttribute('data-maximized','${maximized ? "true" : "false"}');window.dispatchEvent(new Event('agentes:window-maximized'));`;

/**
 * Tells a window's page its zoom (`--app-zoom`: its title bar stays 48pt and level with the window's buttons),
 * whether the window is full screen (no room kept for the buttons then), and its real maximized state (so a window
 * shrunk to fit a 1024×768 screen never reads as maximized). The same triple again tells nothing.
 */
export function fitPage(force = false, win: BrowserWindow | null = mainWindow()): void {
  const state = heldOf(win);
  if (!win || !state) return;
  const next = {
    zoom: menus.currentZoom(win.webContents.id),
    full: win.isFullScreen(),
    maximized: win.isMaximized(),
  };
  const sameFit = state.lastFit && state.lastFit.zoom === next.zoom && state.lastFit.full === next.full;
  if (!force && sameFit && state.lastFit?.maximized === next.maximized) return;
  state.lastFit = next;
  void win.webContents.executeJavaScript(fitPageScript(next.zoom, next.full, next.maximized)).catch(() => {});
}

/** Tells the renderer whether its window is hidden (tray/minimized) and toggles Chromium throttling cleanly. */
export function syncWindowHidden(win: BrowserWindow | null, hidden: boolean): void {
  if (!win || win.isDestroyed()) return;
  (win.webContents as { setBackgroundThrottling?: (allowed: boolean) => void }).setBackgroundThrottling?.(hidden);
  void win.webContents
    .executeJavaScript(
      `document.documentElement.toggleAttribute('data-window-hidden',${hidden});window.dispatchEvent(new Event('agentes:window-visibility'));`,
    )
    .catch(() => {});
}

const pageOfWindow = (win: BrowserWindow): string | null => {
  const url = win.isDestroyed() ? "" : win.webContents.getURL();
  return url && url !== "about:blank" ? url : null;
};

/** The address the window in front (or the last to come forward) shows now; null while it has none (no window, or its cover only). */
export function pageUrl(): string | null {
  const win = mainWindow();
  return win ? pageOfWindow(win) : null;
}

/** The addresses every server window shows now. */
export function pageUrls(): string[] {
  return allServerWindows()
    .map((entry) => pageOfWindow(entry.window))
    .filter((url): url is string => url !== null);
}

const ignoreAbort = (error: unknown): void => {
  // A load that a newer one replaced is not a failure.
  if (!/ERR_ABORTED/.test(String(error))) throw error;
};

/** How a page opens: `newWindow` makes another window for it even when one shows its server already. */
export interface OpenOptions {
  newWindow?: boolean;
}

/**
 * What opening `url` does, given the windows open (a plain function, so the rule reads as one): `focus` the window that
 * shows its server already (`load` when the page must load whole: another server than its page shows, or a fragment
 * that carries a one-time secret, which the router would keep in its history; `move` when the site's router can go
 * there in place), or `make` a new one, beside the others: no window shows that server, or `newWindow` asks for one.
 */
export function openPlan(
  url: URL,
  windowOrigin: string | null,
  windowPage: string | null,
  options: OpenOptions = {},
): { kind: "make" } | { kind: "focus"; load: boolean } {
  if (options.newWindow || windowOrigin === null) return { kind: "make" };
  const showing = windowPage ? parseUrl(windowPage) : null;
  const load = !showing || !sameSite(showing, url) || url.hash !== "";
  return { kind: "focus", load };
}

/**
 * A window on `url`, a page of a server in the list, which becomes the server last chosen: the window that shows that
 * server already comes to the front (and goes there), or, when none does (or `newWindow` asks), a new window opens on it,
 * beside the ones already open. Never another window's server is replaced.
 */
export async function showUrl(input: string | URL, options: OpenOptions = {}): Promise<void> {
  const asked = typeof input === "string" ? parseUrl(input) : input;
  if (!asked) throw "not a URL";
  const url = local.pageForPeople(asked);
  const origin = url.origin;
  if (!servers.get().servers.includes(origin)) throw "not a server of this app";
  if (site()?.origin !== origin) servers.choose(origin);
  const existing = serverWindowForOrigin(origin);
  const plan = openPlan(url, existing?.serverOrigin ?? null, existing ? pageOfWindow(existing.window) : null, options);
  if (plan.kind === "make" || !existing) {
    make(url, origin);
    return;
  }
  if (plan.load) {
    await existing.window.webContents.loadURL(url.href).catch(ignoreAbort);
  } else {
    const js = goInPage(url);
    if (js) void existing.window.webContents.executeJavaScript(js).catch(() => {});
  }
  front(existing.window);
}

/** File › New window, and the site's own ask: another window on `server` (the one in front's when none is named). */
export async function openNewWindow(server: string | null): Promise<void> {
  const origin = server ?? currentServerWindow()?.serverOrigin ?? site()?.origin ?? null;
  if (!origin) throw "no server chosen yet";
  const url = parseUrl(origin);
  if (!url) throw "not a URL";
  await showUrl(url, { newWindow: true });
}

/** A server's address `old` is known by `next` now (servers.ts `replace`): the windows on it are that server's still. */
export function serverMoved(old: string, next: string): void {
  for (const entry of allServerWindows()) if (entry.serverOrigin === old) setServerOrigin(entry.webContentsId, next);
}

/** The server here left the address `old` (its port was taken): a window still on it goes to its server's new address, shown or not, so it never stays on whatever answers at the old port. */
export function followMove(old: string): void {
  for (const entry of allServerWindows()) {
    const showing = parseUrl(pageOfWindow(entry.window) ?? "");
    if (!showing || showing.origin !== old) continue;
    const target = entry.serverOrigin !== old ? parseUrl(entry.serverOrigin) : site();
    if (target) void entry.window.webContents.loadURL(target.href).catch(() => {});
  }
}

/** A server left the list: its windows close, but the last window, which goes to the server last chosen or hides when none is left. */
export async function serverRemoved(origin: string): Promise<void> {
  const next = site();
  for (const entry of allServerWindows()) {
    if (entry.serverOrigin !== origin) continue;
    if (allServerWindows().length > 1) {
      entry.window.destroy();
      continue;
    }
    if (next && serverWindowForOrigin(next.origin) === null) {
      setServerOrigin(entry.webContentsId, next.origin);
      await entry.window.webContents.loadURL(next.href).catch(() => {});
    } else entry.window.hide();
  }
}

/** Hides every server window (no server is left to open). */
export function hideMain(): void {
  for (const entry of allServerWindows()) entry.window.hide();
}

function placeSettings(origin: string): { x?: number; y?: number; width: number; height: number } {
  const { screen } = api();
  const areas = screen.getAllDisplays().map((d) => d.workArea);
  const place = windowState.placeOn(windowState.forServer(windowState.load(), origin), areas, {
    width: MAIN_WIDTH,
    height: MAIN_HEIGHT,
  });
  // Beside the windows already open, never exactly over one of them.
  const others = allServerWindows()
    .filter((entry) => !entry.window.isMinimized?.())
    .map((entry) => {
      const [x = 0, y = 0] = entry.window.getPosition();
      const [width = MAIN_WIDTH, height = MAIN_HEIGHT] = entry.window.getContentSize();
      return { x, y, width, height };
    });
  return windowState.cascade(place, others, areas);
}

/** The window's options: the platform's own look, and the session its server's pages load in. */
export function windowOptions(
  place: { x?: number; y?: number; width: number; height: number },
  dark: boolean,
  platform: NodeJS.Platform = process.platform,
  partition: string = sessions.DEFAULT_PARTITION,
): import("electron").BrowserWindowConstructorOptions {
  const common: import("electron").BrowserWindowConstructorOptions = {
    title: "TALOS",
    show: false,
    useContentSize: true,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    ...place,
    webPreferences: {
      preload: join(appRoot(), "out", "preload", "main-window.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      // Hidden, the page keeps running, as Slack's: conversations stay live, the Dock badge stays right, and coming back finds it as it was.
      backgroundThrottling: false,
      v8CacheOptions: "bypassHeatCheck",
      devTools: inspectorBuild(),
      spellcheck: true,
      // The default session for every server but one on this computer's loopback beside the server here (sessions.ts).
      ...(partition !== sessions.DEFAULT_PARTITION ? { partition } : {}),
    },
  };
  if (platform === "darwin") {
    return {
      ...common,
      titleBarStyle: "hidden",
      trafficLightPosition: { x: 16, y: 16 },
      backgroundColor: backdrop(dark),
    };
  }
  // Windows: no frame, the page's glass title bar draws the minimize, maximize and close buttons
  // (docs/adr/doug-0055-redesign-vidro.md; apps/web DesktopWindow.tsx); the system's shadow and resizing edges stay.
  // Linux keeps the system's own frame.
  return { ...common, ...(platform === "win32" ? { frame: false } : {}), backgroundColor: backdrop(dark) };
}

/**
 * Shows a window on `url` (a page of the server last chosen when it is one), or on that server: the window that shows
 * it comes forward, made on first use. Already open, it never reloads (where the person was, drafts, scroll stay): only
 * the route moves.
 */
export async function open(url?: URL | null, options: OpenOptions = {}): Promise<void> {
  const origin = url && servers.get().servers.includes(url.origin) ? url.origin : (site()?.origin ?? null);
  if (!origin) throw "no server chosen yet";
  const target = parseUrl(origin) as URL;
  const wanted = url && sameSite(url, target) ? url : null;
  const existing = options.newWindow ? null : serverWindowForOrigin(origin);
  if (existing) {
    const js = wanted ? goInPage(wanted) : null;
    if (js) void existing.window.webContents.executeJavaScript(js).catch(() => {});
    front(existing.window);
    return;
  }
  make(wanted ?? target, origin);
}

/** A new window on `origin`, with its own cover over it, loading `start`. The first one is the first thing the app does once it is ready. */
function make(start: URL, origin: string): void {
  const { BrowserWindow, nativeTheme } = api();
  const dark = cover.savedTheme() ? cover.savedTheme() === "dark" : nativeTheme.shouldUseDarkColors;
  const saved = windowState.forServer(windowState.load(), origin);
  const partition = sessions.partitionFor(origin);
  // The session's policy and downloads before its first page asks for anything.
  sessions.prepare(partition);
  const win = new BrowserWindow(windowOptions(placeSettings(origin), dark, process.platform, partition));
  const contents = win.webContents;
  const id = contents.id;
  const label = mainLabelFor(id);
  const entry = addServerWindow({ window: win, webContentsId: id, label, serverOrigin: origin, partition });
  const own = cover.createCover({
    id,
    window: win,
    site: () => parseUrl(serverWindowFor({ id })?.serverOrigin ?? origin),
    partition,
  });
  const state: Held = { entry, cover: own, lastFit: null, lastStatus: null, making: false };
  held.set(id, state);
  // Before the page loads: its preload asks who it is at once.
  registerPage(label, contents);
  wirePage(win, state);
  wireWindow(win, state);
  rememberOpen();
  // The server's page starts loading before anything else is made around it.
  // `making` holds across the navigation's own start (an event of its own, after this function ends) and goes with it.
  state.making = true;
  void contents
    .loadURL(start.href)
    .catch(() => {})
    .finally(() => {
      state.making = false;
    });
  if (saved.zoom !== null) contents.setZoomFactor(menus.restoreZoom(saved.zoom, id));
  // A new window starts with the bundle's icon on Windows and Linux: the person's pick (ADR 0179).
  appIcon.show();
  const coverReady = own.attach();
  // The app's opening is the first window's: the ones after it are no opening.
  if (!openedOnce) {
    openedOnce = true;
    cover.opening();
  }
  let revealed = false;
  const reveal = () => {
    if (revealed || win.isDestroyed()) return;
    revealed = true;
    if (saved.maximized) win.maximize();
    own.syncBounds();
    win.show();
    front(win);
    own.revealed();
  };
  void coverReady.then(reveal, reveal);
}

/** The servers some window shows, kept so the next start opens them all again (not while the app is leaving). */
function rememberOpen(): void {
  if (leaving) return;
  servers.setOpen(allServerWindows().map((entry) => entry.serverOrigin));
}

/** The route of `url` in the window `state` holds: against that window's own server. */
const routeIn = (state: Held) => (url: URL) => routeNow(url, state.entry.serverOrigin);

function wirePage(win: BrowserWindow, state: Held): void {
  const contents = win.webContents;
  const routeOf = routeIn(state);
  contents.setWindowOpenHandler(({ url }) => {
    // `target="_blank"`, ⌘-click and window.open: a page of the window's server moves the window there; anything else
    // opens in the browser. Never a window the site makes.
    const target = parseUrl(url);
    if (!target) return { action: "deny" };
    const at = parseUrl(state.entry.serverOrigin ?? "") ?? site();
    if (at && opensAsDownload(target, at)) {
      contents.downloadURL(target.href);
      return { action: "deny" };
    }
    if (routeOf(target) === "stay" && (target.protocol === "http:" || target.protocol === "https:")) {
      setImmediate(() => {
        if (win.isDestroyed()) return;
        const js = goInPage(target);
        if (js) void contents.executeJavaScript(js).catch(() => {});
        try {
          front(win);
        } catch {
          // Closed meanwhile.
        }
      });
    } else {
      openOutside(target);
    }
    return { action: "deny" };
  });
  const decide = (event: ElectronEvent, text: string, frame: { main: boolean }) => {
    const target = parseUrl(text);
    if (!target) {
      event.preventDefault();
      return;
    }
    const where = routeOf(target);
    if (where === "stay") return;
    if (where === "front") {
      // Not from inside the navigation: the window's own thread is busy with it.
      if (frame.main)
        setImmediate(
          () =>
            void Promise.resolve()
              .then(() => front(win))
              .catch(() => {}),
        );
      return;
    }
    event.preventDefault();
    // A frame inside the page is not a person's click: it is never sent to the browser.
    if (frame.main && where === "outside") openOutside(target);
  };
  contents.on("will-navigate", (event, url) => decide(event, url, { main: true }));
  contents.on("will-redirect", (event, url, _inPlace, isMainFrame) => decide(event, url, { main: isMainFrame }));
  contents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame) return; // `will-navigate` has it
    if (framePlays(event.url)) return;
    decide(event as unknown as ElectronEvent, event.url, { main: false });
  });
  // A whole page loading again (⌘R, the system ended it, a full navigation): the cover, never a blank window.
  contents.on("did-start-navigation", (details) => {
    if (coverForNavigation(details, routeOf, state)) state.cover.show(0);
  });
  contents.on("did-navigate", (_event, _url, status) => {
    pageAnswered(status, state);
    state.cover.newDocument();
    // The page's own zoom stays the window's across its loads.
    const want = menus.currentZoom(contents.id);
    if (contents.getZoomFactor() !== want) contents.setZoomFactor(want);
  });
  // A main-frame load that failed (e.g. ERR_CONNECTION_REFUSED during a local server restart) leaves Chromium on
  // `chrome-error://chromewebdata/`: bring the cover up immediately so it reloads automatically once the server answers.
  contents.on("did-fail-load", (_event, errorCode, _desc, _url, isMainFrame) => {
    if (coverForFailedLoad(errorCode, isMainFrame)) state.cover.loadFailed();
  });
  // A covered navigation that brought no new document (a download, a refused or aborted load): the page that painted
  // is still there, and the cover lifts (cover.ts `loadSettled`).
  contents.on("did-stop-loading", () => state.cover.loadSettled());
  contents.on("did-finish-load", () => {
    // The page's own sizes follow the zoom (desktop.css), and the bar knows about full screen.
    fitPage(true, win);
    cover.siteLoaded(state.lastStatus);
  });
  // Pages of servers older than the app's own CSS still drag by their title bar.
  contents.on("dom-ready", () => {
    void contents.insertCSS(DRAG_CSS).catch(() => {});
  });
  // The window's name is the page's ("#loja · Acme"): the Window menu, Mission Control, VoiceOver.
  contents.on("page-title-updated", (event, title) => {
    event.preventDefault();
    if (!win.isDestroyed()) win.setTitle(windowTitle(title));
  });
  // After long in the background the system may end a window's page to free memory, which leaves it blank: it loads
  // again (the site opens from the disk cache, so it is back at once).
  contents.on("render-process-gone", (_event, details) => {
    cover.logLine(`main renderer gone: ${details.reason} (exit ${details.exitCode})`);
    if (details.reason === "clean-exit" || contents.isDestroyed()) return;
    state.cover.show(0);
    contents.reload();
  });
  // Windows and Linux have no menu bar of the app to zoom with: the keys do.
  if (!isMac()) {
    contents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || !input.control || input.alt || input.meta) return;
      const by = input.key === "=" || input.key === "+" ? 1 : input.key === "-" ? -1 : input.key === "0" ? 0 : null;
      if (by === null) return;
      event.preventDefault();
      applyZoom(by, win);
    });
  }
}

/** One zoom step (or back to 100%) of `win` (the one in front when none is named): its page, the kept place and the page's own sizes. */
export function applyZoom(by: number, win: BrowserWindow | null = mainWindow()): void {
  if (!win || win.isDestroyed()) return;
  const scale = menus.stepZoom(by, win.webContents.id);
  win.webContents.setZoomFactor(scale);
  const step = menus.ZOOM_STEPS.indexOf(scale);
  windowState.update((saved) => {
    saved.zoom = step >= 0 ? step : null;
  });
  fitPage(false, win);
}

function wireWindow(win: BrowserWindow, state: Held): void {
  const { nativeTheme } = api();
  const id = state.entry.webContentsId;
  const remember = (throttle: boolean) =>
    windowState.remember(win, throttle, Date.now(), serverWindowFor({ id })?.serverOrigin ?? null);
  win.on("move", () => remember(true));
  win.on("resize", () => {
    remember(true);
    // Full screen in or out: the page's title bar keeps or drops the room for the buttons.
    fitPage(false, win);
  });
  win.on("maximize", () => {
    remember(false);
    fitPage(false, win);
  });
  win.on("unmaximize", () => {
    remember(false);
    fitPage(false, win);
  });
  win.on("enter-full-screen", () => fitPage(false, win));
  win.on("leave-full-screen", () => fitPage(false, win));
  win.on("focus", () => focused(win));
  win.on("hide", () => syncWindowHidden(win, true));
  win.on("minimize", () => syncWindowHidden(win, true));
  win.on("show", () => syncWindowHidden(win, false));
  win.on("restore", () => syncWindowHidden(win, false));
  win.on("blur", () => {
    // Read there, a note the notch still holds goes now rather than at the next minute's read.
    if (island.holdsNote()) workspaces.trigger();
  });
  // A two-finger swipe on the trackpad moves in the page's history, as the Mac's own browsers do.
  if (isMac()) {
    win.on("swipe", (_event, direction) => {
      const history = win.webContents.navigationHistory;
      if (direction === "right" && history.canGoBack()) history.goBack();
      else if (direction === "left" && history.canGoForward()) history.goForward();
    });
  }
  win.on("close", (event) => {
    if (leaving) return;
    remember(false);
    // Another server window stays open: this one closes for good (its page, its cover and its counts go).
    if (allServerWindows().some((entry) => entry.webContentsId !== id)) return;
    // The last one is only hidden; quitting goes through "Quit".
    event.preventDefault();
    // Some Linux desktops show no tray icon: there the window stays in reach, minimized. One that may be black (its page
    // arrived on the graphics card and never painted) quits instead, so opening the app again draws without the
    // graphics card (graphics.ts `decide`).
    if (isLinux()) {
      if (cover.unpaintedOnGpu()) void beginQuit(api().app);
      else win.minimize();
      return;
    }
    // ⌘W in full screen: out of full screen first, so no empty Space stays behind.
    if (win.isFullScreen()) {
      win.setFullScreen(false);
      setTimeout(() => {
        if (!win.isDestroyed()) win.hide();
      }, 700);
      return;
    }
    win.hide();
  });
  win.on("closed", () => {
    cover.removeCover(id);
    unregisterPage(state.entry.label as ServerWindowLabel);
    held.delete(id);
    removeServerWindow(id);
    island.clearWorking(state.entry.serverOrigin);
    island.clearAgents(state.entry.serverOrigin);
    menus.windowClosed(id);
    // Its page's counts leave the badge: the other windows' stay.
    if (forgetWindow(id)) {
      const all = totals();
      const next = mainWindow();
      setBadgeNow(all.waiting, all.unread, next);
    }
    rememberOpen();
  });
  // The system's light or dark, for a person who follows it: a theme of their own keeps its ground.
  const followTheme = () => {
    if (win.isDestroyed() || cover.savedTheme() !== null) return;
    win.setBackgroundColor(backdrop(nativeTheme.shouldUseDarkColors));
  };
  nativeTheme.on("updated", followTheme);
  win.once("closed", () => nativeTheme.removeListener("updated", followTheme));
}

/** A server window came to the front: the menus and links speak to it, its server is the one last chosen, and the other servers' workspaces are read again. Its page stays as it was, even when a notification came meanwhile: only that notification's click opens its page. */
export function focused(win?: BrowserWindow | null): void {
  const entry = win ? serverWindowFor(win.webContents) : null;
  if (entry) {
    noteFocused(entry.webContentsId);
    if (site()?.origin !== entry.serverOrigin && servers.get().servers.includes(entry.serverOrigin))
      servers.choose(entry.serverOrigin);
    menus.windowFocused(entry.webContentsId);
  }
  workspaces.onFocus();
  // Brought forward by a notification of the server here: the popover says what happened and how to fix it.
  if (takeNoticeClick()) {
    try {
      ui.present("popover");
    } catch {
      // The popover can't open: nothing more to say.
    }
  }
}

/** "Open the app": the window in front (or the server last chosen's), the others too when they were open at the last quit, or the first run while there is none. A setup whose window was closed comes back where it is (still running, or on the step that failed). */
export async function openApp(): Promise<void> {
  if (servers.current() !== null && !ui.welcomeHidden()) {
    const shown = currentServerWindow();
    if (shown) {
      front(shown.window);
      return;
    }
    await open(null).catch(() => {});
  } else {
    ui.present("welcome");
  }
}

/** At start: a window for each server that had one at the last quit, the one last chosen in front. */
export async function openAtStart(page: URL | null): Promise<void> {
  const first = page && servers.get().servers.includes(page.origin) ? page.origin : (site()?.origin ?? null);
  const others = servers.get().open?.filter((origin) => origin !== first) ?? [];
  for (const origin of others) {
    const url = parseUrl(origin);
    if (url && servers.get().servers.includes(origin)) await open(url).catch(() => {});
  }
  await open(page);
}

/** The badge's counts, every window's together, on the window in front or the popover (the taskbar's button on Windows). */
function setBadgeNow(waiting: number, unread: number, win: BrowserWindow | null): void {
  setBadge(waiting, unread, mainFocused(), win ?? ui.windowOf("popover"));
}

// ───────────────────────────── what the site may ask of this computer ─────────────────────────────

/** How long the popover has to answer (`connect` waits for the runner's code). */
export const BRIDGE_TIMEOUT_MS = 30_000;
/** How long a request waits for the popover to start listening (the app just opened). */
export const LISTEN_TIMEOUT_MS = 10_000;
/** Requests waiting at once; more are refused. */
export const MAX_WAITING = 16;
/** The last owner sign-in, at most one every 10 seconds. */
export const SIGN_IN_GAP_MS = 10_000;
/** How long the server here has to answer for its pages to count. */
export const SERVER_HERE_WAIT_MS = 10_000;

interface Waiter {
  resolve(value: unknown): void;
  reject(reason: string): void;
  timer: ReturnType<typeof setTimeout> | null;
}

const waiting = new Map<number, Waiter>();
let nextId = 0;
let listening = false;
let onListening: Array<() => void> = [];
let lastSignIn: number | null = null;

/** The popover listens for `this_mac` requests now. */
export function setListening(): void {
  listening = true;
  const wake = onListening;
  onListening = [];
  for (const run of wake) run();
}

/** The popover's answer to a `this_mac` request. */
export function replyTo(id: unknown, ok: unknown, data: unknown): void {
  if (typeof id !== "number") return;
  const waiter = waiting.get(id);
  if (!waiter) return;
  waiting.delete(id);
  if (waiter.timer) clearTimeout(waiter.timer);
  if (ok === true) waiter.resolve(data ?? {});
  else waiter.reject(typeof data === "string" ? data : "failed");
}

/** The system's own dialog before a page pairs this computer: the server's host from the app, the organization's name from the page (display only). False when declined, or before the labels arrived. */
export async function askToPair(org: string, host: string): Promise<boolean> {
  const l = menus.labels();
  const { pairTitle, pairBody, pairAllow, pairNotNow } = l;
  if (!pairTitle || !pairBody || !pairAllow || !pairNotNow) return false;
  const { dialog, BrowserWindow } = api();
  const options = {
    type: "warning" as const,
    title: pairTitle.replaceAll("{org}", org),
    message: pairTitle.replaceAll("{org}", org),
    detail: pairBody.replaceAll("{host}", host),
    buttons: [pairAllow, pairNotNow],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const parent = BrowserWindow.getFocusedWindow();
  const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return answer.response === 0;
}

/** What `thisMac` takes of the world: the app's own state, so the rules read as rules. */
export interface BridgeEnv {
  servers(): string[];
  isHere(origin: string): boolean;
  answersWithin(origin: string, ms: number): Promise<boolean>;
  servedHere(origin: string): Promise<boolean>;
  loopback(): string | null;
  /** Hands a request to the popover; false when there is no popover to hand it to. */
  relay(id: number, request: Request): boolean;
  ask(org: string, host: string): Promise<boolean>;
  now(): number;
  /** What the app answers by itself. */
  actions: BridgeActions;
}

/**
 * What the app answers by itself. `source` is the asking page's window (its web contents id): the badge, the Go menu
 * and the cover's words are that window's own, never every window's.
 */
export interface BridgeActions {
  badge(waiting: number, unread: number, source: number): void;
  appIcon(request: Request): unknown;
  orgs(orgs: Array<{ id: string; name: string }>, serverHere: boolean, source: number): void;
  signIn(origin: string): Promise<void>;
  notify(request: Request, site: URL): void;
  island(origin: string, request: Request): void;
  islandRead?(origin: string, request: Request): void;
  islandWorking?(origin: string, request: Request): void;
  islandAgents?(origin: string, request: Request): void;
  servers(): void;
  workspaces(origin: string): Promise<unknown>;
  coverNote(title: string, name: string, source: number): void;
  addWorkspace(): void;
  openWorkspace(request: Request): Promise<void>;
  openServer(server: string, newWindow: boolean): Promise<void>;
  newWindow(origin: string): Promise<void>;
  revealDownload(token: string): Promise<void>;
  /** The newer version the popover found, if any. */
  appUpdate(): appUpdate.AppUpdate | null;
  /** Downloads and installs it, then reopens: false when there is nothing newer after all. */
  installAppUpdate(): Promise<boolean>;
  localApp?(request: Request, origin: string): Promise<unknown>;
}

const realActions: BridgeActions = {
  // Each window's counts, added up: one window's page going never wipes another's.
  badge: (waitingCount, unreadCount, source) => {
    setWindowBadge(source, waitingCount, unreadCount, mainFocused(), mainWindow() ?? ui.windowOf("popover"));
  },
  appIcon: (request) => {
    if (request.agent !== undefined) {
      const who = appIcon.about(request.agent);
      const dock = appIcon.picture(request.dock);
      const window = appIcon.picture(request.window);
      if (!who || !dock || !window) throw "bad picture";
      appIcon.setAgent(who, dock, window);
    } else if (typeof request.icon === "string") {
      appIcon.set(request.icon);
    }
    return appIcon.kept();
  },
  orgs: (orgs, serverHere, source) => {
    // A new organization on the server here: this computer works for it within seconds. Signed in or a new workspace
    // anywhere: the workspaces are read again, so the app offers this computer to it at once.
    if (menus.setOrgs(orgs, source)) {
      if (serverHere) hostSync.trigger();
      workspaces.trigger();
    }
  },
  signIn: (origin) => local.signInWindow(origin),
  notify: (request, page) => {
    const path = typeof request.path === "string" ? request.path : "/";
    let url: URL;
    try {
      url = new URL(path, page);
    } catch {
      return;
    }
    const stop = isRecord(request.stop)
      ? { server: page.origin, orgId: String(request.stop.orgId), phoneId: String(request.stop.phoneId) }
      : null;
    showNotice(String(request.title ?? ""), String(request.body ?? ""), url, stop);
  },
  island: (origin, request) => {
    const orgId = typeof request.orgId === "string" ? request.orgId : "";
    const unread = typeof request.unread === "number" ? request.unread : 0;
    const message = island.fromPage(origin, menus.orgName(orgId) ?? "", unread, request);
    if (message) island.tellFromPage(message);
  },
  islandRead: (_origin, request) => {
    if (typeof request.id === "string") island.markRead(request.id);
  },
  islandWorking: (origin, request) => {
    island.setWorkingFromPage(origin, island.workingFromPage(origin, request));
  },
  islandAgents: (origin, request) => {
    island.setAgentsFromPage(origin, island.agentsFromPage(origin, request));
  },
  // Only a window of the app's own: the person picks and confirms the server there.
  servers: () => ui.present("welcome"),
  // The other servers' workspaces, as last read (the page's own server lists its own).
  workspaces: async (origin) => {
    // Never read yet (the app's first check ran before this window existed): read now and answer with it, so the site's
    // menu never starts empty for a minute.
    if (workspaces.neverRead()) await workspaces.refreshNow().catch(() => {});
    else if (workspaces.stale()) workspaces.trigger();
    return { servers: workspaces.list().filter((s) => s.server !== origin) };
  },
  // A workspace switch loads next: the cover over that window's load says so (cover.ts `note`).
  coverNote: (title, name, source) => cover.coverOf(source)?.note(title, name),
  // "Add a workspace": the welcome window, in that mode.
  addWorkspace: () => {
    workspaces.setWelcomeMode("add");
    ui.present("welcome");
  },
  // A workspace on another server of the list: that server's own window goes there (already signed in, its cookies),
  // made beside the asking one when none shows it; the asking window stays where it is.
  openWorkspace: async (request) => {
    // The page there moves the window to that account before it opens (`?as=`, ADR 0183).
    const account = typeof request.account === "string" ? `?as=${request.account}` : "";
    const url = parseUrl(`${String(request.server)}/org/${String(request.orgId)}${account}`);
    if (!url) throw "not a URL";
    await showUrl(url);
  },
  // Another server of the list on its first page: its sign-in when its window has no session there. `newWindow`: in a
  // window of its own even when one shows it.
  openServer: async (server, newWindow) => {
    const url = parseUrl(server);
    if (!url) throw "not a URL";
    await showUrl(url, { newWindow });
  },
  newWindow: (origin) => openNewWindow(origin),
  revealDownload: (token) => revealDownload(token),
  appUpdate: () => appUpdate.pending(),
  installAppUpdate: () => updater.installUpdate(),
  localApp: async (request, origin) => {
    const orgId = String(request.orgId ?? "");
    const appId = String(request.appId ?? "");
    switch (request.kind) {
      case "localAppOpenWindow":
        await localApps.openLocalAppWindow({
          orgId,
          appId,
          origin,
          title: typeof request.title === "string" ? request.title : undefined,
        });
        return {};
      case "localAppInstall":
        return localApps.installLocalApp({ orgId, appId, name: String(request.name ?? "") });
      case "localAppUninstall":
        return localApps.uninstallLocalApp(orgId, appId);
      case "localAppAddToDesktop":
        return localApps.addLocalAppToDesktop({ orgId, appId, name: String(request.name ?? "") });
      case "localAppRemoveFromDesktop":
        return localApps.removeLocalAppFromDesktop(orgId, appId);
      case "localAppListInstalled":
        return localApps.listInstalledApps(orgId);
      case "localAppCleanup":
        return { removed: localApps.cleanupInstalledLocalApps(orgId, (request.keepIds as string[]) ?? []) };
      default:
        throw "unknown request";
    }
  },
};

function realEnv(): BridgeEnv {
  return {
    servers: () => servers.get().servers,
    isHere: local.isHere,
    answersWithin: local.answersWithin,
    servedHere: (origin) => servedHere(homeDir(), origin),
    loopback: local.loopback,
    relay: (id, request) => {
      ui.ensurePopover();
      return emitToPopover({ id, request });
    },
    ask: askToPair,
    now: () => Date.now(),
    actions: realActions,
  };
}

function emitToPopover(payload: unknown): boolean {
  if (!pageOf("popover")) return false;
  emitTo("popover", "this-mac://request", payload);
  return true;
}

/** Who is calling a server window's channels: the window it came from (its label and web contents id), and the page's own address. */
export interface Caller {
  label: string | null;
  url: string;
  mainFrame: boolean;
  /** The calling page's web contents id: the window the answer is about. */
  id?: number;
}

/** The page's own server, when it is one of the app's (the window shows only those). */
export function pageOrigin(url: string, list: readonly string[]): string {
  const page = parseUrl(url);
  // A web page of a server, never a `blob:` or `data:` one (whose "origin" is the page that made it).
  const origin = page && (page.protocol === "http:" || page.protocol === "https:") ? page.origin : "";
  if (!list.includes(origin)) throw "not a server of this app";
  return origin;
}

/** What every call of a server window must be: from a server window's own page (any of the ones open), its top frame, on a server of the app's list. Throws the word; returns the page's origin. */
export function verifiedCaller(caller: Caller, list: readonly string[]): string {
  // The site itself, not the cover that shares its window.
  if (!isMainLabel(caller.label) || !caller.mainFrame) throw "only the main window asks this";
  return pageOrigin(caller.url, list);
}

/**
 * What the site may ask of this computer: which of its organizations this computer works for (`status`), pairing it with
 * one (`connect`: the system's own dialog asks first, then the site confirms the runner's code with its own session),
 * reconnecting it (`reconnect`), Preferences on a tab (`prefs`), the menu bar's access requests (`requests`), the Dock's
 * badge (`badge`), the Go menu's organizations (`orgs`), a notification while the app is in the background (`notify`),
 * the first run's window to pick another server (`servers`: the sign-in page's way out, the same window as Servers › Add
 * a server…) and, on the server here, signing its owner in (`signIn`: the app spends its owner key on a one-time sign-in,
 * which the window trades itself) and the folder of its files (`files`: Storage's "Show the folder"). Each request is
 * checked, rebuilt from the keys it may have, given the asking page's own `origin`, whether agents may work here for it
 * and whether it is the server here (`local`), and relayed: the popover's code owns the runners
 * (apps/desktop/src/control/this-mac.ts) and answers through `this_mac_reply`. The machine's token and the owner key
 * never leave the app.
 */
export async function thisMac(caller: Caller, raw: unknown, env: BridgeEnv = realEnv()): Promise<unknown> {
  const origin = verifiedCaller(caller, env.servers());
  // The asking window: what it says of itself (its counts, its menu, its cover's words) is kept as its own.
  const source = caller.id ?? -1;
  const request = checked(raw);
  const serverHere = env.isHere(origin);
  // The server here's pages count only while its own child answers there: another program can listen on its port while
  // it is down. A page that loaded as it came up waits for that a moment.
  if (serverHere && !(await env.answersWithin(origin, SERVER_HERE_WAIT_MS))) throw "not_ready";
  const page = parseUrl(origin);
  // What the app itself answers (the popover isn't needed).
  switch (request.kind) {
    case "badge":
      env.actions.badge(Number(request.waiting), Number(request.unread), source);
      return {};
    // The app icon picked on this computer (ADR 0179): kept by the app, for every server's pages.
    case "appIcon":
      return env.actions.appIcon(request);
    case "orgs":
      env.actions.orgs(request.orgs as Array<{ id: string; name: string }>, serverHere, source);
      return {};
    case "signIn": {
      if (!serverHere) throw "not_here";
      const now = env.now();
      if (lastSignIn !== null && now - lastSignIn < SIGN_IN_GAP_MS) throw "too_soon";
      lastSignIn = now;
      await env.actions.signIn(origin);
      return {};
    }
    case "notify":
      if (page) env.actions.notify(request, page);
      return {};
    // The notch's island, at once (the minute's reading of the other servers is `workspaces.ts`'s).
    case "island":
      env.actions.island(origin, request);
      return {};
    case "islandRead":
      env.actions.islandRead?.(origin, request);
      return {};
    case "islandWorking":
      env.actions.islandWorking?.(origin, request);
      return {};
    case "islandAgents":
      env.actions.islandAgents?.(origin, request);
      return {};
    case "servers":
      env.actions.servers();
      return {};
    case "workspaces":
      return env.actions.workspaces(origin);
    case "coverNote":
      env.actions.coverNote(String(request.title), String(request.name), source);
      return {};
    case "addWorkspace":
      env.actions.addWorkspace();
      return {};
    case "openWorkspace":
      if (!env.servers().includes(String(request.server))) throw "not a server of this app";
      await env.actions.openWorkspace(request);
      return {};
    case "openServer":
      if (!env.servers().includes(String(request.server))) throw "not a server of this app";
      await env.actions.openServer(String(request.server), request.newWindow === true);
      return {};
    case "newWindow":
      await env.actions.newWindow(origin);
      return {};
    case "revealDownload":
      await env.actions.revealDownload(String(request.id));
      return {};
    case "appUpdate":
      return { update: env.actions.appUpdate() };
    case "installAppUpdate":
      return { installing: await env.actions.installAppUpdate() };
    case "localAppOpenWindow":
    case "localAppInstall":
    case "localAppUninstall":
    case "localAppAddToDesktop":
    case "localAppRemoveFromDesktop":
    case "localAppListInstalled":
    case "localAppCleanup":
      return (await env.actions.localApp?.(request, origin)) ?? {};
    default:
      break;
  }
  const asksHere = request.kind === "status" || request.kind === "connect" || request.kind === "reconnect";
  const here = asksHere && agentsHere(origin, serverHere) && !(await env.servedHere(origin));
  let relayed: Request = request;
  if (asksHere) {
    relayed = { ...relayed, origin, agentsHere: here };
    // The server here's own homes point at its loopback address, whichever address the page has.
    if (serverHere) {
      relayed.local = true;
      const loopback = env.loopback();
      if (loopback) relayed.also = loopback;
    }
  }
  relayed = filesGate(relayed, serverHere);
  if (relayed.kind === "connect") {
    if (!here) throw "not_here";
    const host = page?.hostname ?? "";
    const named = typeof relayed.orgName === "string" ? relayed.orgName : null;
    const org = named ?? menus.orgName(String(relayed.orgId ?? "")) ?? host;
    if (!(await env.ask(org, host))) throw "declined";
  }
  return relay(env, relayed);
}

/** One request to the popover, and its answer: waits for it to listen, and for its reply. */
function relay(env: BridgeEnv, request: Request): Promise<unknown> {
  if (waiting.size >= MAX_WAITING) return Promise.reject("this computer is busy");
  const id = nextId++;
  return new Promise<unknown>((resolve, reject) => {
    const waiter: Waiter = { resolve, reject, timer: null };
    waiting.set(id, waiter);
    const fail = (why: string) => {
      if (waiting.delete(id) && waiter.timer) clearTimeout(waiter.timer);
      reject(why);
    };
    const send = () => {
      if (!waiting.has(id)) return;
      if (!env.relay(id, request)) {
        fail("this computer didn't answer");
        return;
      }
      waiter.timer = setTimeout(() => fail("this computer didn't answer"), BRIDGE_TIMEOUT_MS);
    };
    if (listening) {
      send();
      return;
    }
    // Right after the app opens, the popover may not listen yet: the request waits for it.
    const timer = setTimeout(() => {
      onListening = onListening.filter((run) => run !== go);
      send();
    }, LISTEN_TIMEOUT_MS);
    const go = () => {
      clearTimeout(timer);
      send();
    };
    onListening.push(go);
  });
}

/** For tests. */
export function resetMainWindow(): void {
  for (const waiter of waiting.values()) if (waiter.timer) clearTimeout(waiter.timer);
  waiting.clear();
  nextId = 0;
  listening = false;
  onListening = [];
  lastSignIn = null;
  notices.on = true;
  notices.sent.length = 0;
  leaving = false;
  openedOnce = false;
  held.clear();
  loose.lastStatus = null;
  loose.making = false;
}

// ───────────────────────────── the main window's own channels ─────────────────────────────

/**
 * The server windows' channels (`MAIN_COMMANDS`): six, each answered only for a server window's own page, and each about
 * the window it came from (`BrowserWindow.fromWebContents(event.sender)`), never the one in front: a click on one
 * window's buttons never minimizes another.
 */
export function installChannels(): void {
  const { ipcMain, Menu, BrowserWindow } = api();
  const callerOf = (event: IpcMainInvokeEvent): Caller => ({
    label: labelOf(event.sender),
    url: event.senderFrame?.url ?? "",
    mainFrame: event.senderFrame !== null && event.senderFrame === event.sender.mainFrame,
    id: event.sender.id,
  });
  const verified = (event: IpcMainInvokeEvent): string => verifiedCaller(callerOf(event), servers.get().servers);
  /** The asking page's own window. */
  const windowOf = (event: IpcMainInvokeEvent): BrowserWindow => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed() || !serverWindowFor(event.sender)) throw "window not found";
    return window;
  };
  ipcMain.handle("main:this_mac", (event, request) => respond(() => thisMac(callerOf(event), request)));
  ipcMain.handle("main:page_ready", (event, theme) =>
    respond(() => {
      try {
        if (!isMainLabel(callerOf(event).label)) throw "only the site says it painted";
        verified(event);
      } catch (refusal) {
        // The cover then waits for a page that already painted: the window's log says why (Copy details).
        cover.logLine(`page_ready refused: ${String(refusal).slice(0, 80)}`);
        throw refusal;
      }
      const own = cover.coverForContents(event.sender);
      if (!own) throw "window not found";
      own.pageReady(theme);
    }),
  );
  ipcMain.handle("main:context_menu", (event, payload) =>
    respond(() => {
      verified(event);
      const body = isRecord(payload) ? payload : {};
      if (!menus.goodToken(body.token)) throw "bad item";
      const items = menus.check(body.items);
      const window = windowOf(event);
      // The choice goes back to the page that asked, whichever window is in front by then.
      Menu.buildFromTemplate(menus.contextTemplate(body.token, items, event.sender.id)).popup({ window });
    }),
  );
  ipcMain.handle("main:window_minimize", (event) =>
    respond(() => {
      verified(event);
      windowOf(event).minimize();
    }),
  );
  ipcMain.handle("main:window_toggle_maximize", (event) =>
    respond(() => {
      verified(event);
      const win = windowOf(event);
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    }),
  );
  ipcMain.handle("main:window_close", (event) =>
    respond(() => {
      verified(event);
      windowOf(event).close();
    }),
  );
}

/** Registers the commands of the app's own windows that belong to the main window's bridge. */
export function registerCommands(): void {
  register("this_mac_listening", () => setListening(), ["popover"]);
  register("this_mac_reply", (args) => replyTo(args.id, args.ok, args.data), ["popover"]);
  register("notify_site_set", (args) => setNoticesOn(args.on === true), ["popover", "prefs"]);
  register(
    "pair_ask",
    async (args) => {
      const server = typeof args.server === "string" ? args.server : "";
      if (!servers.get().servers.includes(server)) throw "not a server of this app";
      const org = displayName(args.org);
      if (!org) throw "bad organization name";
      const host = parseUrl(server)?.hostname ?? "";
      return askToPair(org, host);
    },
    ["prefs"],
  );
}
