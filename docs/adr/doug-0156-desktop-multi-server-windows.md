# doug-0156: Several servers open at once in the desktop app, a window each

Status: accepted, 2026-12-08. This instance's own. Extends docs/adr/doug-0104-desktop-electron.md and ADR 0154.

## Context

The desktop app keeps a list of servers (ADR 0154: TALOS Cloud, a team's own, the server here) but shows one at a
time: the main window is one `BrowserWindow`, and choosing another server loads it in that window. Someone who works
with agents on two servers has to switch back and forth, and each switch reloads the page. People asked to keep two
servers open side by side and talk with both servers' agents without switching.

## Decision

**One process, several server windows.** The app keeps `requestSingleInstanceLock()` and its single main process.
What was "the main window" becomes a registry of server windows (`electron/main/main-ref.ts`): each entry is the
window, its page's web contents id, its label, the origin of the server it shows, its session partition and when it
last came to the front. `currentServerWindow()` (the focused one, else the last to come forward) is the window the
menus, the badge and the app's own actions speak to when nothing names one. `openServerOrigins()` is the set of
servers some window shows.

**One window per server by default.** Opening a page (`showUrl`, `open`) goes to the window that shows its server
already, which comes to the front; a server no window shows gets a new window. A window never loads another server in
place of the one it shows. `newWindow: true` always makes another window, even on a server already open
(`openPlan` in `main-window.ts` is that rule as one function). A new window is placed with its server's last frame
(`window-state.ts` keeps one per server, `byServer`, the 20 last moved) and moved down and to the right by 28 px until
it is clear of the others (`cascade`).

**Labels.** Each server window's page is `main:<webContentsId>` and its cover `main-cover:<id>`
(`shared/commands.ts`: `mainLabelFor`, `isMainLabel`, `isCoverLabel`, `baseLabel`, `windowIdOf`). The capability
tables are unchanged: a numbered label is checked as the bare one, so every server window has exactly the main
window's calls and every cover the cover's. The IPC handlers find their window from the sender
(`BrowserWindow.fromWebContents(event.sender)`, then the registry), never from "the main window".

**Sessions.** Chromium keeps cookies, storage and cache apart by site, so two servers on two addresses never share a
sign-in in the default session. Cookies are per host, not per port, though, so two servers on this computer's loopback
would push each other's sign-in out once both are open. `electron/main/sessions.ts` names the session for an origin
as a plain function (`partitionFor`): every server on an address of its own, TALOS Cloud included, and the server
here keep the default session (nobody is signed out by this change); any other loopback server gets a persistent
partition of its own, `persist:server-<first 16 hex of sha256(origin)>`, and signs in there once. Every session a window
uses gets the app's policy before its first page (`prepare`: `hardenSession`'s request and permission handlers,
`wireDownloads`), and the cookie reader reads the jar of the session a server's pages use (`cookies.ts`), so the
workspaces list, sign-out and removing a server touch that server's own cookies. Only `sessions.ts` names a partition
(a test holds it).

**Per window, not per app.** Each server window has its own cover (`CoverView` in `cover.ts`, found by the window's
web contents id; a retry clears the cache of that window's session only), its own zoom and its own Go menu of
organizations (`menus.ts`, rebuilt when another window comes to the front), its own navigation state and its own
route: `routeNow(url, origin)` judges a link against the window's own server, never the one another window shows.
The Dock's badge sums each window's counts, kept by the window's web contents id (`dock.ts` `countsFor`), and a
window's part leaves when it closes or its page says 0 and 0.

**The menus.** Servers › puts a check on every server a window shows; a click brings that window forward or opens the
server in a window of its own. "Open in a new window ›" lists every server, and File › New window (⌘⌥N / Ctrl+Alt+N)
opens another window on the server in front. A right-click choice goes back to the window that asked
(`ctx@<id>:…`). Menu actions go to the window in front.

**The page's calls stay six.** The main window's preload keeps its six channels (`MAIN_COMMANDS`). `this_mac` gains
`newWindow: true` on `openServer` (a server of the list in a window of its own) and the kind `newWindow` (another
window on the asking page's own server). What a page says of itself (`badge`, `orgs`, `coverNote`) is kept as that
window's own: the bridge hands the asking web contents id to the action. `openWorkspace` of another server goes to
that server's own window, and the asking window stays where it is. `window.__agentesDesktop.serverWindows: true` tells
the site so: the workspace switcher (`openElsewhere` in `apps/web/src/components/WorkspaceSwitcher.tsx`) shows no
curtain and sends no cover note for a load that doesn't happen in its window. An older app has no such flag and keeps
its old behavior.

**Starting and closing.** `servers.json` gains `open`: the servers with a window, written when windows open and close.
At start the app opens a window for each, the one last chosen last (in front). Closing a window while others are open
closes it for good (its cover, its badge part, its menu state and its registry entry go with it); closing the last one
only hides it, as before, so the app keeps running in the tray and the menu bar.

**Notifications.** The app tells a new unread on a server only when no window shows it: every server a window shows
tells its own news through its page (`news` and `shownServers` in `workspaces.ts`).

**Links that come back.** A connector's OAuth return finishes on the server whose workspaces hold its `org`, else on
the window in front's (`connectorServer` in `deep-link.ts`). A Mini-App window opens on the asking page's server and
loads in that server's session; it may only ask for its own server's chats (`appServer`, `isLocalAppSender` in
`local-apps/windows.ts`).

**The app's own windows.** Preferences › Servers shows "Open now" on every server a window shows (`servers_get`
answers `open`; `serverShown` in `src/control/server.ts`) and "Open in a new window" for each, the server here
included; the tray's popover names the servers open and has New window. `chooseServer(server, page, {newWindow})` is
the call both use.

## Consequences

- Two servers are open side by side, each with its own agents, sign-in, badge part and notifications, with no reload
  between them.
- A loopback server that isn't the server here (a developer's second server) is signed in again once, in its own
  session. Everything else keeps the session it had.
- Code that meant "the main window" now names which one: the registry's helpers, the sender of an IPC call or the
  window in front. `mainWindow()` remains as the window in front for the few callers that mean exactly that.
- Several windows on one server are allowed (New window); the one that came forward last answers for that server.
