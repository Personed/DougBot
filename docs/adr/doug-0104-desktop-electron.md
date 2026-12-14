# doug-0104: The desktop app runs on Electron

Status: accepted, 2026-12-01. This instance's own. Changes how ADR 0036's shell is built; everything ADR 0036 and its
addenda say about what the app does stays.

## Context

The desktop app (ADR 0036) was a Tauri shell: Rust, the system's web view (WKWebView, WebView2, WebKitGTK) and Tauri's
command and capability system. Its main window loads the *server's own* page, so every change to the web shows at once;
the windows of the app itself (the menu bar's popover, Welcome, Preferences, the notch's island and the cover over the
main window) are one React bundle.

Three things were wrong with it, all on the Mac, where the app lives most:

- **Speed.** The system web view starts late, throttles a hidden window, and its pages share nothing with the server's
  own Chromium-tested CSS: every glass layer, blur and animation of the site was tuned on Chromium and paid for on
  WebKit. WebKitGTK on Linux paints on the CPU by default for the same reason (`graphics.rs`'s Compatibility mode).
- **Two languages to change one app.** A window's rule, a native menu or the cookie reader was Rust; the rest of the
  app, the runner, the server and the tests were TypeScript. The Rust half was tested by reading its text.
- **Crashes with no recourse.** A web view out of its window at the wrong moment aborted the whole app (the 0.8.15
  report the cookie tests used to guard); there was no way to read the session without the window.

## Decision

The shell is Electron 45 (electron-vite for the three builds, electron-builder for the packages). Nothing the people see
changes except that it opens faster; nothing the app keeps moves.

### Continuity: the same app, to the system

- **`app.talos.desktop` stays**: it is the `appId` of `electron-builder.yml` and the name of the config and data folder
  (`appConfigDir()`, `appDataDir()` in `electron/main/paths.ts`), exactly where Tauri kept them. `servers.json`,
  `window.json`, `theme`, `local-server.json`, `setup.json`, `background-service.json`, `compatibility-mode` and the
  login item carry over untouched, as do `~/.agentes` (the server here) and `~/.agentes-runner` (the runners' homes).
- **Cookies carry over too, with one caveat.** The main window's session is Electron's *default session*: no partition of
  its own, anywhere (`test/cookies.test.ts` holds it). A person who updates from the Tauri app is signed in again once,
  because WebKit's cookie store and Chromium's are not the same file; their servers, workspaces and settings are all there.
- **Self-update.** Tauri's updater bundle and its minisign key are gone from the app: `electron-updater` reads the
  server's own feed (`/api/desktop/electron-update/<file>`: each system's `latest*.yml` and the builds and blockmaps they
  name, with the byte ranges differential downloads ask for). Nothing downloads without Preferences asking, and nothing
  installs on quit; before it installs, the runners and the server here stop gracefully, as when quitting.
  An installed Tauri app has no path to the first Electron build by itself (its updater checks a Tauri bundle's minisign
  signature, and an Electron release ships none): people install the first Electron build from the download page over
  it (the same `appId`, the same folders), and from then on the app updates itself. `/api/desktop/update` stays for the
  Tauri apps still out there. `release-native` still signs `native.json`, the one file `install.sh` verifies, with the
  same minisign format.

### Where the trust is

Electron's power is in the main process, so the rule is: **a page asks, the main process decides, and no page is trusted
with a path to Node.**

- Every renderer is sandboxed with context isolation (`app.enableSandbox()` before the app is ready, and again in each
  window's `webPreferences`); nobody has `nodeIntegration`; no page opens a window or a `<webview>`.
- **Three preloads, three trust levels** (`electron/preload`, one built file each, requiring nothing but `electron`):
  - `app`: the four windows of the app's own pages. Each gets the commands its own table lists (`WINDOW_COMMANDS`).
  - `cover`: the cover over the main window. Thirteen commands (`COVER_COMMANDS`), on its own channel.
  - `main-window`: the **server's own page**, a remote page and so the least trusted. It gets six calls and no more
    (`MAIN_COMMANDS`): `this_mac`, `page_ready`, `context_menu` and the window's minimize, maximize and close, under the
    names the site already calls (`__TAURI_INTERNALS__.invoke`, so servers of earlier versions keep working), each on a
    channel of its own (`main:*`). `scripts/verify-preload.ts` runs the built preloads in a bare VM after every build.
- **The table is checked twice**: by the preload before a call leaves the page, and by the main process on arrival, by the
  label of the page the *app* registered for that window, never by anything the page says (`electron/main/ipc.ts`). A
  command that is about one window says which (`only`); `test/capabilities.test.ts` reads every window's code for the
  commands it can reach and holds them to the tables, and `test/electron-security.test.ts` runs the door against every
  window and every command.
- **The main window's six channels** answer only the main window's own top frame (never the cover, never a frame inside
  the page) on a server of the app's list (`servers.json`), and `this_mac` rebuilds each request from the keys it may have
  (`checked`), as the Rust bridge did: sizes, ids, rates (one notification every 3 s and 60 an hour, a sign-in every 10 s,
  16 requests waiting at most), and the system's own dialog before a page pairs this computer.
- **Navigation** keeps its rules (`route` in `main-window.ts`): a page of the open server stays; sign-in, the GitHub manifest
  and help go to the browser; Cloudflare's bot check stays on its host and default port; `blob:`, `data:` and `about:` stay;
  the web, mail and the app's own links go out; every other scheme (`file:`, `smb:`, `vscode:`, `javascript:`…) is dropped.
  A frame inside a page never opens the browser.
- **The app's own pages** are served by a scheme of their own, `talos-desktop://app/…`, from `out/renderer` in the
  archive (`electron/main/protocol.ts`): host `app` only, GET and HEAD only, the path resolved under the folder and refused
  if it leaves it, `no-store`, `nosniff`, and the pages' strict CSP on those answers alone. The remote main window's own
  headers are never touched. Electron's fuses switch off running as Node, Node's environment hooks and inspector flags, and
  loading anything but the packed app, and check the archive's integrity.

### Speed, where it is paid

The first window comes before anything slow: `app.whenReady().then(…)` (never `await app.whenReady()` at the top level of
an ES module, which never returns) reads the server list and the server here, tells Chromium to open the connection to the
server the window will ask for, makes the main window and its cover, and only then starts the runners, the host sync, every
server's workspaces and the login item, off that path. The boot facts the main page reads at once are in memory. The window
keeps running hidden (`backgroundThrottling: false`), compiles with the V8 code cache (`v8CacheOptions`), the menu bar's
popover is made hidden a moment after start so the first click opens it, `koffi` (the Mac's few native calls) and
`electron-updater` load when first used, and the cover's web contents are closed once it has faded.

### What stayed in the web

The three Tauri-isms stay as the page's contract with the shell, so a server needs no change for the shell to change:
`window.__agentesDesktop` (version, platform, `engine: "electron"`), `__TAURI_INTERNALS__.invoke` and the
`data-tauri-drag-region` attribute, now dragged by `-webkit-app-region` (in `desktop.css`, and injected into a page of an
older server when it loads).

## Consequences

- One language and one toolchain for the app; its window, cookie, bridge and menu rules are plain functions with tests that
  run them (`test/electron-security.test.ts`), not text searches of Rust.
- The app is bigger (Chromium) and takes the Chromium security update cadence: Electron is pinned to an exact version and
  moves with `bun update`, not with the system.
- Linux's Compatibility mode keeps its file, its default (on: drawing without the graphics card) and its `--compatibility-mode`
  flag; its effect is Chromium's `disableHardwareAcceleration()` at the next opening.
- The Windows installer is electron-builder's assisted NSIS with our words and pictures (`build/installer/installer.nsh`),
  built on a Windows runner (the uninstaller is run to be embedded).

## Addendum 2026-12-03: the bridge from installed Tauri apps

The sentence above ("an installed Tauri app has no path to the first Electron build") no longer holds: the release also
carries what the Tauri updater (tauri-plugin-updater 2.x, key id `7A0F2B5B27AB4282`) installs, under the names
`/api/desktop/update` already serves: `TALOS_<v>_universal.app.tar.gz` (the notarized, stapled app, one root folder,
no AppleDouble files), `TALOS_<v>_{x64,arm64}-setup.exe` and `TALOS_<v>_{amd64,arm64}.AppImage`, each with a `.sig`
made by `apps/desktop/scripts/bridge-sign.sh` (the pinned Tauri CLI) and checked against the public key by
`bridge-sig.ts` before upload. On Windows the updater runs the installer with `/P /UPDATE /R /ARGS …`: `installer.nsh`
shows only the progress, removes the Tauri install (folder, processes, uninstall entry, publisher key), points the login
entry at the new exe, opens the app again with the old arguments and leaves the person's data alone. A deb has no
in-place update (the server answers 204).

### macOS 11 and 12 are never left without an app

Electron 45 needs macOS 13 and the Tauri apps ran on 11. Read from the 0.8.19 source and tauri-plugin-updater: nothing
can stop the swap from the app's side (the plugin checks no `LSMinimumSystemVersion`; the request carries `target`,
`arch`, `current` and `bundle`, a fixed user agent and no system version; the site's page gets `window.__agentesDesktop`
with `version` and `platform` but no system version, the WebKit user agent freezes it at 10_15_7, and the install is a
command of the app's own windows, which the night's auto-update calls from the menu bar popover and Preferences
from a click, never from the page). So the decision is the server's:

- `DESKTOP_BRIDGE_MAC` (default off). While off, `/api/desktop/update` for a Mac keeps offering the newest Tauri-era
  release (`darwin-tauri` in `routes/desktop.ts`), which is the build the app already is: 204 for 0.8.19. A release is
  of the Tauri era when it carries no `latest-mac.yml` (electron-builder's manifest, which every Electron release
  publishes), whatever its version number. Windows and Linux are not affected. Turning it on is the decision that every
  Mac below 13 may be given an app that does not open.
- The older Mac app shows, once a newer build exists, a dismissible line (`MacAppOutdated.tsx`, only when
  `__agentesDesktop` says no `engine: "electron"` on a Mac) that the new app needs macOS 13, with a button to the download
  page.
- `/api/desktop/latest` for a Mac adds `legacy`, the newest Tauri-era Mac release, and the download page shows it under
  the Mac steps ("macOS 11 or 12: version 0.8.19"), from `/api/desktop/download/0.8.19/…`.
- `DESKTOP_BRIDGE_LINUX` (default off) is the same switch for a Linux AppImage: while off, `/api/desktop/update` keeps
  offering it the newest Tauri-era release (one with no `latest-linux.yml` or `latest-linux-arm64.yml`, per architecture),
  which is the build it already is. A deb is never updated in place either way.
- What proves the bridge (`desktop.yml`): Windows runs the released 0.8.19 installer and then ours with the updater's own
  arguments (`bridge-windows-check.ps1`); Linux does to the released 0.8.19 AppImage what `install_appimage` does and starts
  it again from the same path (`bridge-linux-check.sh`); every system signs in through the real page of the app on the
  server that ships with it, quits and opens again signed in (`login-check.ts`). The real Tauri updater itself cannot be
  pointed at a test server: its endpoint is built in and its TLS roots are the bundled ones.

### Opening the bridge: three switches, a test list and the order (addendum 2026-12-03)

- `DESKTOP_BRIDGE_WINDOWS` (default off) is the third switch, for x64 and ARM64 alike: while off, `/api/desktop/update`
  keeps offering a Windows app the newest Tauri-era release (one with no `latest.yml`), which is the build it already is.
- `DESKTOP_BRIDGE_TEST_IPS` (empty by default) is a comma-separated list of IPv4 and IPv6 addresses and CIDR ranges; one
  that is neither stops the server at boot. An update check whose real client address is in it gets the bridge on all
  three systems whatever the switches say. The address is the one every rate limit uses (`clientIp`): `x-forwarded-for`
  read from the right, past `TRUSTED_PROXIES` and internal hops, which is what the proxy in front appended; what the
  client wrote further left never counts. The list takes it only from that header: without `x-forwarded-for` the request
  did not come through the proxy, and `x-real-ip`, `cf-connecting-ip`, `true-client-ip` and `forwarded` are the client's
  to write, so they are never read. On talos.app the DNS points at the machine, Caddy (`reverse_proxy agentes:3000`)
  sets `X-Forwarded-For` to the client alone, there is no Cloudflare in front and `TRUSTED_PROXIES` is empty. Behind
  Cloudflare, `TRUSTED_PROXIES` must hold its ranges and the proxy after it must append. The route answers
  `Cache-Control: no-store`: its answer depends on who asks.
- The order after publishing: with every switch off and the Electron release published, a real 0.8.19 app of each system
  (a Mac on 13 or later, Windows, a Linux AppImage) is updated from a listed address through its own "Atualizar e
  reabrir" button; it must reopen as Electron, sign in, quit and reopen signed in, with its data and its login entry. Only
  after each system has done that is its switch turned on (the Mac's last, with the macOS 13 notice in mind).

### The Tauri app's notice follows its updater (addendum 2026-12-05)

An installed Tauri app shows "Version x is available" and its notes from `GET /api/desktop/latest`, read in its web view, and its "Update" installs what `GET /api/desktop/update` offers. With a system's bridge off, the second offers the newest Tauri release, while the first named the newest build, the Electron one: the app promised a version its updater never brought, and after installing the last Tauri release it kept promising it. `/desktop/latest` now answers a request from a Tauri web view (origin `tauri://localhost`, or `http(s)://tauri.localhost` on Windows; never sent by the site or the Electron app) the way `/desktop/update` would: the newest Tauri release until the bridge is on for that system or that address (`bridged` in `apps/server/src/routes/desktop.ts`), with `cache-control: no-store`. Every other caller, the download page included, keeps the newest build and the Mac's last Tauri build beside it (`legacy`).
### The Mac app moves itself into Applications (addendum 2026-12-05)

A Mac app outside Applications can't update itself: opened from Downloads or a disk image without being moved, an app that isn't notarized runs from a read-only copy macOS makes (App Translocation), where the updater's rename fails, and the updater gives up without asking for a password. The server can't see it (an update request carries no path). So the Electron app, once it has the person's labels, asks once per run, with the system's own dialog, to move itself (`app.moveToApplicationsFolder`, which moves the bundle and opens it again from there) when it is packaged on a Mac and either outside Applications (`app.isInApplicationsFolder()`) or translocated (`/AppTranslocation/` in its path). "Not now" holds the offer a week (`move-to-applications.json` in the app's data folder); a move that fails says to drag it in Finder. `apps/desktop/electron/main/move-to-applications.ts`, labels `moveTo*` (`menu-labels.ts`, every language). `DESKTOP_BRIDGE_MAC` stays off until a release with this has been out.

### The app follows production (addendum 2026-12-06)

The app carries the server's own files for "Run TALOS on this computer", so a release cut by hand days earlier ran an older TALOS than the site: people downloading only the Mac app took it for the old version and built from source instead. Now a timer on the machine that deploys (`deploy/desktop/auto-release.sh`, `talos-desktop-auto.timer`, every two hours) reads the commit production runs from `/api/health` and, when the newest release doesn't carry what changed under `apps/server`, `apps/web`, `apps/desktop` or `packages`, moves the build repository's main forward to it (never forced) and starts the Desktop workflow with `release = auto`. That mode needs no version commit on main: when main's version is already released, the next patch goes in a commit of its own on top of main, reachable only from its tag; a version a person wrote on main, with its notes in `RELEASE_NOTES.md`, is released as it is. Without a written section, the notes say the app caught up with the site and list the new features' subjects. One release a day at most (`MIN_HOURS`, 20): a Mac build costs ten times Linux minutes. Every release, by hand or automatic, also goes to the public repository's Releases with the same files and notes, on main's commit (`PUBLIC_RELEASES_TOKEN`), since the builds are cut in a private repository that holds the Apple secrets.

### A new version said in the window (addendum 2026-12-09)

Only the menu bar's popover and Preferences › Updates said a version was out, and the night's install needs the computer awake between 03:00 and 05:00: people stayed on an old app for days without knowing. Now the popover's check (at start and every six hours) hands the version and its notes to the main process (`app_update_found`, the popover's alone), which keeps it and tells every server window's page (`window.__agentesAppUpdate`, a fixed name with JSON-quoted words, as the download toast). The site draws its own card at the toasts' corner, with the approved "new version" Doug rising over its edge (`DougSide`): the version, one line, up to three notes, "Atualizar agora" and "Depois" (a day). A page that loads later asks for it (`this_mac` `appUpdate`), and "Atualizar agora" is `this_mac` `installAppUpdate`: the page names no version and no file, the app installs what its own feed offers, through the same `installUpdate` as Preferences, one install at a time for every caller, its progress and "reopening" sent back to every page. With no window showing the card (none open, or a site too old to draw it) the popover says it once per version by the system's notification. `apps/desktop/electron/main/app-update.ts`, web `lib/app-update.ts` and `components/AppUpdateCard.tsx`.

## The download button always brings the newest build (addendum 2026-12-09)

A download button used to point at its release's own link (`/api/desktop/download/<version>/<file>`), so a page left open, a link copied into a chat or an email, or a cached answer handed out the version the page was loaded with. `/api/desktop/latest` now also answers `latestUrl` (and `appImage.latestUrl`): `/api/desktop/download/latest?target=&arch=[&file=appimage]`, which redirects, uncached, to whichever build is newest when it is opened. Every button on the web goes through `latestDownloadHref` (`packages/client/src/lib/machines.ts`), held by `apps/web/test/download-latest.test.ts`; `url` and `sha256` stay pinned to one version for what checks a file. An installed Tauri app's answer carries no `latestUrl` (it keeps its own release), and the legacy Mac build stays pinned on purpose.

## Lightweight macOS compositor, adaptive pointer gate, and interactive obsidian notch (addendum 2026-12-10)

Leaving `setIgnoreMouseEvents(true, { forward: true })` always active on the macOS notch panel installs a global mouse-move monitor that wakes Chromium on every cursor pixel across the screen, and compositing hardware vibrancy behind the opaque main window plus `::before` `backdrop-filter` pseudo-elements in the web renderer adds constant GPU overdraw. `PointerForwardingGate` (`apps/desktop/electron/main/pointer-forwarding-gate.ts`) keeps mouse forwarding off whenever the cursor is outside the panel bounds, polls adaptively at 50–250 ms while visible and click-through, and enables forwarding (plus an initial synthetic `mouseMove`) only inside a 2 px entry margin around the panel. The notch panel now also supports an `"island"` floating capsule mode when the primary display lacks a physical camera housing, renders a pure `#000000` obsidian surface with static SVG avatars (`staticSvg`) and zero `backdrop-filter`, receives live Cloud/remote runs (`notch-working`) and immediate read dismissals (`notch-message-read`), and answers questions (`notch_answer`) or cancels active runs (`notch_stop_run`) directly inline via the main process's allowlisted workspace session proxy. On macOS, the main window is opaque (`backdrop(dark)`) without `vibrancy: "sidebar"`, the tray popover uses `visualEffectState: "followWindow"` with visibility-gated observers/polling, `cover.ts` uses `OPENING_MS = 120`, and `desktop.css` drops `::before` glass blurs alongside Mac pointer-tracking `requestAnimationFrame` work.
