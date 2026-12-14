import type { OsPermission } from "@talos/adapters/machine-protocol";
import type { ServerCheck } from "@talos/client/lib/server";
import type { HelloLine } from "../control/client";
import type { Candidate } from "../control/first-run";
import type {
  KeepRunning,
  LocalChoice,
  LocalServerStatus,
  ReachResult,
  ReachStage,
  StepChange,
  Tailnet,
} from "../control/local-server";
import type { LinkInfo } from "../control/pair";
import type { MacPermission, SetupState } from "../control/permissions";
import type { Platform } from "../control/platform";
import type { ServerList, ServerWorkspaces } from "../control/server";
import type { ThisMacRequest } from "../control/this-mac";
import type { TrayState } from "../control/tray";

/** The app's windows (the labels the main process gives them). */
export type WindowName = "popover" | "welcome" | "prefs" | "notch" | "pointer";
export const WINDOW_NAMES: readonly WindowName[] = ["popover", "welcome", "prefs", "notch", "pointer"];

export interface ScreenHitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenHitTarget {
  app: string;
  bundleId?: string;
  windowTitle?: string;
  role?: string;
  label?: string;
  text?: string;
  selection?: string;
  surroundingText?: string;
  rect: ScreenHitRect;
}

export type PointerOpenMode = "pointing" | "quick";

export interface PointerOpenPayload {
  mode: PointerOpenMode;
  display: ScreenHitRect;
  cursor: { x: number; y: number };
}

export interface PointerAgent {
  id: string;
  name: string;
  handle: string;
  isRightHand: boolean;
  look?: { color?: string; eyes?: string; accessory?: string };
}

export interface PointerWorkspace {
  server: string;
  orgId: string;
  orgName: string;
  agents: PointerAgent[];
}

export interface PointerTargets {
  workspaces: PointerWorkspace[];
  defaultServer: string | null;
  defaultOrgId: string | null;
  defaultAgentId: string | null;
}

export interface PointerMessage {
  id: string;
  authorType: "person" | "agent" | "system";
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
  screen?: { app: string; label?: string; text?: string } | null;
}

export interface PointerPollResult {
  messages: PointerMessage[];
  statusText: string | null;
  working: boolean;
}

export interface PointerAskInput {
  server: string;
  orgId: string;
  agentId: string;
  channelId?: string | null;
  text: string;
  screen?: ScreenHitTarget | null;
  pins?: ScreenHitTarget[] | null;
  captureRect?: ScreenHitRect | null;
}

export interface PointerAskResult {
  server: string;
  orgId: string;
  agentId: string;
  channelId: string;
  messageId: string;
  createdAt: string;
}

export interface PointerTranscribeInput {
  server: string;
  orgId: string;
  agentId: string;
  channelId?: string | null;
  audioBase64: string;
  mimeType: string;
  durationMs: number;
  language?: string;
}

export interface PointerHandoffInput {
  server: string;
  orgId: string;
  orgName?: string;
  agentId: string;
  agentName: string;
  agentLook?: unknown;
  channelId: string;
  text: string;
  label?: string;
}

export interface PointerCreateTaskInput {
  server: string;
  orgId: string;
  agentId?: string | null;
  title: string;
  description?: string;
}

export interface PointerCreateTaskResult {
  id: string;
  number: number;
  title: string;
  path: string;
}

/** One organization home and its runner child, as the Rust side knows it. */
export interface RunnerInfo {
  homeId: string;
  dir: string;
  running: boolean;
  hello: HelloLine | null;
}

export interface RunnerStateChange {
  homeId: string;
  running: boolean;
  /** The home was deleted (left the organization). */
  removed: boolean;
}

/**
 * What the island says of the person's workspaces (`island.ts`): an agent's new message (answered on the island),
 * a question, an approval waiting or a run that failed; `link` opens that conversation.
 */
export interface IslandMessage {
  server: string;
  orgId: string;
  orgName: string;
  id: string;
  mode: "message" | "question" | "approval" | "failed";
  agent: { id: string; name: string; look?: { color?: string; eyes?: string; accessory?: string } } | null;
  text: string;
  label?: string;
  at: string;
  /** Where a reply goes; absent: "Abrir chat" only. */
  channelId?: string;
  threadId?: string;
  link: string;
  unread: number;
  /** An approval waiting: Aprovar and Recusar on the island only when the server calls it `routine`. */
  approval?: { id: string; routine: boolean; title?: string };
  /** A question waiting: quick-pick suggestions + direct inline answer from the island. */
  question?: { id: string; suggestions: string[] };
}

/** A live agent run reported by an open server window (Cloud or remote servers). */
export interface IslandWorkingAgent {
  server: string;
  orgId: string;
  runId: string;
  agent: { id: string; name: string; look?: unknown };
  task: string;
  link: string;
}

/** A talkable bot reported by an open server window for the notch's idle rollover launcher. */
export interface IslandRosterAgent {
  server: string;
  orgId: string;
  agent: { id: string; name: string; look?: unknown };
  link: string;
}

/** The MacBook's notch or dynamic island pill, in points. */
export interface NotchInfo {
  width: number;
  height: number;
  mode?: "notch" | "island";
}

export interface AppInfo {
  version: string;
  /** Rust's name: `macos`, `windows` or `linux`. */
  os: string;
  /** Rust's name: `aarch64` or `x86_64`. */
  arch: string;
  /** The system's own version where the app reads it (macOS: `15.1`). */
  system?: string | null;
  /** The line to copy: versions, and on Linux how it draws ("TALOS 0.8.9 · Linux · Ubuntu 26.04 LTS · …"). */
  details: string;
}

/** Linux's Compatibility mode (graphics.ts): drawing without the graphics card at the next opening. */
export interface CompatMode {
  on: boolean;
  /** This opening fell back: the last one, with the graphics card, never painted. True for the first ask only. */
  fellBack: boolean;
  /** WEBKIT_DISABLE_DMABUF_RENDERER was set when the app started: it decides (`on` says what it does), not the switch. */
  own: boolean;
}

/** A server's answer to `siteFetch`: its status and body as text. */
export interface SiteAnswer {
  status: number;
  body: string;
}

/** What the site last put on the Dock's badge (`this_mac` `badge`). */
export interface BadgeCounts {
  waiting: number;
  unread: number;
}

/**
 * What the web view may ask of the app around it: the Electron shell in the real app, an in-browser fake
 * in development (`bun run dev`). Nothing here reaches the file system or a shell beyond these calls.
 */
export interface Host {
  readonly window: WindowName;
  /** The in-browser fake (design work), not the real app. */
  readonly fake: boolean;
  /** This computer's system: the copy's `{{device}}` and each system's own ways (tray, title bar). */
  readonly platform: Platform;
  listRunners(): Promise<RunnerInfo[]>;
  send(homeId: string, line: string): Promise<void>;
  /** A new, empty organization home with its runner started; resolves with its id. */
  addRunner(): Promise<string>;
  /** Stops the home's runner and deletes the home (the agents' folders stay). */
  removeRunner(homeId: string): Promise<void>;
  onLine(cb: (homeId: string, line: string) => void): () => void;
  onRunnerState(cb: (change: RunnerStateChange) => void): () => void;
  /** A window was brought up (`show_window`). */
  onShown(cb: (name: WindowName) => void): () => void;
  onNotchScreen?: (cb: () => void) => () => void;
  onNotchHoverReset?: (cb: () => void) => () => void;
  /**
   * A page of a server this app opens goes to the main window (switching to that server); a provider's
   * sign-in page opens in the person's browser. Nothing else opens.
   */
  openExternal(url: string): Promise<void>;
  /** The servers this app opens, the one last chosen (`servers.json`) and the ones a window shows now. */
  servers(): Promise<ServerList>;
  /**
   * Brings the window on `server` forward, or opens one on it beside the others (it joins the list and becomes the one
   * last chosen); on `page` when given (`/login`, `/signup`, a link's handover or owner page). `newWindow`: another
   * window even when one shows it (docs/adr/doug-0156-desktop-multi-server-windows.md).
   */
  chooseServer(server: string, page?: string, options?: { newWindow?: boolean }): Promise<void>;
  /** Every server's workspaces, as the app last read them with each one's session (ADR 0154). */
  workspaces(): Promise<ServerWorkspaces[]>;
  /** The app read the workspaces again and something changed. */
  onWorkspaces(cb: () => void): () => void;
  /**
   * A pair link's workspace and maker, asked of its server by the app without a session (the welcome window only);
   * rejects with `link_expired` (unknown, used or expired) or `unreachable`.
   */
  pairLinkInfo(server: string, code: string): Promise<LinkInfo>;
  /** The system's own dialog before Preferences pairs this computer with `org` on `server`: false when declined. */
  askToPair(server: string, org: string): Promise<boolean>;
  /**
   * One request to a server of the app's list with the main window's session there (Preferences and the welcome
   * window): this computer's devices, who can use them, a phone's Stop and confirming this computer's own pairing
   * code (`site_fetch` in workspaces.ts allows only those).
   */
  siteFetch(server: string, method: string, path: string, body?: string): Promise<SiteAnswer>;
  /**
   * How the welcome window opens, taken once: `add` from the site's "Add a workspace", `owner` when the app opened it
   * on Run here's form to make a new owner (no account is left on the server it runs, or it was just erased), else
   * null.
   */
  welcomeMode(): Promise<"add" | "owner" | null>;
  /** The welcome window in its adding mode ("Add a workspace", from Preferences). */
  addWorkspace(): Promise<void>;
  /** Takes `server` out of the list (the server and the account there stay as they are). */
  removeServer(server: string): Promise<void>;
  /** Signs the app out of `server`, which stays in the list (signed out); a window on it goes to its sign-in. */
  signOutServer(server: string): Promise<void>;
  /** Where a server may be: this computer and the person's Tailscale network, not checked yet. */
  discover(): Promise<Candidate[]>;
  /** Whether `server` is a TALOS server this app can use (`GET /api/instance`). */
  checkServer(server: string): Promise<ServerCheck>;
  /** The connect link (`agenteschat://connect…`) waiting for an answer, taken once; null when none. */
  takeLink(): Promise<string | null>;
  /** A connect link arrived (the welcome window takes it). */
  onLink(cb: () => void): () => void;
  /** Shows a local folder in Finder. */
  revealFolder(path: string): Promise<void>;
  pickFolder(): Promise<string | null>;
  setTrayState(state: TrayState): Promise<void>;
  /** The menu bar icon on a Mac (Windows and Linux always keep theirs, `tray.ts`). */
  setTrayVisible(show: boolean): Promise<void>;
  showWindow(name: WindowName): Promise<void>;
  hideWindow(name: WindowName): Promise<void>;
  quit(): Promise<void>;
  appInfo(): Promise<AppInfo>;
  /** Linux: Compatibility mode as the next opening will have it. */
  compatMode(): Promise<CompatMode>;
  setCompatMode(on: boolean): Promise<void>;
  /** Quits and opens the app again, for a setting read only when it starts. */
  reopen(): Promise<void>;
  autostart(): Promise<boolean>;
  setAutostart(on: boolean): Promise<void>;
  /** macOS: keep this Mac connected in the background via LaunchAgents after quitting the app (ADR doug-0100). */
  backgroundService(): Promise<boolean>;
  setBackgroundService(on: boolean): Promise<void>;
  notify(title: string, body: string): Promise<void>;
  /**
   * Downloads the newer version (its progress at `onUpdateProgress`), installs it and relaunches the app; false when
   * there is nothing to install. Rejects with "cancelled" after `cancelUpdate`.
   */
  installUpdate(): Promise<boolean>;
  /** Drops the download under way: nothing is installed until it is whole. */
  cancelUpdate(): Promise<void>;
  /**
   * The check found a newer version (the popover's): every server window shows its card (`electron/main/app-update.ts`).
   * True when the system's notification should say it instead: a version not said before that no window shows.
   */
  appUpdateFound(version: string, notes: string): Promise<boolean>;
  /** The download's bytes so far, and its size when the server says it. */
  onUpdateProgress(cb: (got: number, total: number | null) => void): () => void;
  /** Creates (on) or destroys (off) the notch window. */
  setNotch(on: boolean): Promise<void>;
  /** The notch of this Mac's screen; null without one (an external display alone). */
  notchInfo(): Promise<NotchInfo | null>;
  /** Sizes and shows the notch window over the notch (0 × 0 hides it); null when there's no notch. */
  notchPlace(width: number, height: number): Promise<NotchInfo | null>;
  /** A light tap of the trackpad under the finger (a Force Touch trackpad), as the island opens or a button acts. */
  notchHaptic(): Promise<void>;
  /** Switches click-through, optional keyboard focus, and expanded panel height (`notch_interactive`). */
  notchInteractive(interactive: boolean, keyboard?: boolean, expanded?: boolean): Promise<void>;
  /** Brings TALOS forward (or opens welcome on first run) when the folded idle notch is clicked (`notch_open_app`). */
  notchOpenApp(): Promise<void>;
  /** The island's news about the person's workspaces (the notch window only). */
  onIslandMessage(cb: (message: IslandMessage) => void): () => void;
  /** A note's notification read elsewhere (the chat, the phone, the inbox), by its id: the notch lets it go. */
  onIslandRead(cb: (id: string) => void): () => void;
  /** The person's reply from the island: their own message in that conversation, posted by the server's route. */
  islandReply(m: Pick<IslandMessage, "server" | "orgId" | "channelId" | "threadId">, text: string): Promise<void>;
  /**
   * Aprovar (only as routine: the server decides nothing else) or Recusar on the island: `skipped` when the server
   * didn't (not routine after all, already decided, not the person's), which the chat then shows.
   */
  islandDecide(
    m: Pick<IslandMessage, "server" | "orgId">,
    approvalId: string,
    approve: boolean,
  ): Promise<"decided" | "skipped">;
  /** Live active agent runs from open server windows (Cloud or remote servers). */
  onIslandWorking(cb: (agents: IslandWorkingAgent[]) => void): () => void;
  /** Talkable workspace bots from open server windows for the notch's idle rollover launcher. */
  onIslandAgents(cb: (agents: IslandRosterAgent[]) => void): () => void;
  /** "Abrir chat": the main window, at that conversation. */
  islandOpen(m: Pick<IslandMessage, "server" | "link">): Promise<void>;
  /** Answers a pending agent question directly from the island. */
  islandAnswer(
    m: Pick<IslandMessage, "server" | "orgId">,
    questionId: string,
    text: string,
    choice?: boolean,
  ): Promise<void>;
  /** Stops a live agent run directly from the island. */
  islandStopRun(m: Pick<IslandWorkingAgent, "server" | "orgId" | "runId">): Promise<void>;
  /** The current window's size in points (the popover follows its content). */
  resize(width: number, height: number): Promise<void>;
  /** The site in the main window asking this computer (the popover answers, `this_mac` in main-window.ts). */
  onThisMac(cb: (id: number, request: ThisMacRequest) => void): () => void;
  thisMacReply(id: number, ok: boolean, data: unknown): Promise<void>;
  /**
   * The menu bar's labels, the tray menu's on Windows and Linux and the pairing dialog's, in the app's
   * language (only the popover sets them; `app_menu_set` in menus.ts).
   */
  setAppMenu(labels: Record<string, string>): Promise<void>;
  /** A menu choice the popover owns (`menu://action`). */
  onMenuAction(cb: (action: MenuAction) => void): () => void;
  /** The popover listens for the site's requests now (requests sent before that wait, main-window.ts). */
  thisMacListening(): Promise<void>;
  /** Preferences › "Let me know about messages and requests": whether the site's notifications show. */
  setSiteNotify(on: boolean): Promise<void>;
  /** The Dock's counts whenever the site changes them. */
  onBadge(cb: (counts: BadgeCounts) => void): () => void;
  /** The server here (`local-server.ts`): whether this build carries it, what `~/.agentes` holds, its state. */
  localServer(): Promise<LocalServerStatus>;
  onLocalServer(cb: (status: LocalServerStatus) => void): () => void;
  /**
   * "Run TALOS on this computer": sets it up, starts it, makes the owner, makes this computer its agents'
   * computer, turns reach on when asked, and opens the main window there, signed in. Rejects with the step that
   * failed, or "cancelled" after `cancelLocalSetup`; each step's progress arrives at `onSetupStep`.
   */
  installLocalServer(choice: LocalChoice): Promise<void>;
  /**
   * A database another build migrated (`otherBuild`): `fresh` renames it beside itself in the folder, kept whole, so the
   * next setup makes a new one (resolves with where it went); `keep` leaves it to the other app and stops running the
   * server here (resolves with null). Nothing is deleted. Rejects with `none`, `starting`, `running`, `held` or `move`.
   */
  settleOtherBuild(choice: "fresh" | "keep"): Promise<string | null>;
  /** Cancel while it is set up: what it started stops and the database it made goes, then it rejects. */
  cancelLocalSetup(): Promise<void>;
  onSetupStep(cb: (change: StepChange) => void): () => void;
  startLocalServer(): Promise<void>;
  /**
   * Stops it, and it stays stopped (also when the app opens again) until Start, or for `minutes` and then it starts
   * by itself. `forget`: the app no longer runs it here (its data stays).
   */
  stopLocalServer(forget: boolean, minutes?: number): Promise<void>;
  restartLocalServer(): Promise<void>;
  /** Reach from the person's other devices (Tailscale), on or off; the main window follows the address. */
  setLocalReach(on: boolean): Promise<ReachResult>;
  /** What `setLocalReach` is doing while it takes. */
  onLocalReach(cb: (stage: ReachStage) => void): () => void;
  /** Stops waiting for HTTPS to be allowed in the tailnet (`setLocalReach` then answers `stopped`). */
  stopLocalReach(): Promise<void>;
  /** The usage-statistics switch (`TELEMETRY` in its settings; it starts again). */
  setLocalUsage(on: boolean): Promise<void>;
  /** "Back up now": the file it wrote. */
  backupLocalServer(): Promise<string>;
  /** The nightly backup's switch and the "Copy to" folder (null: none). */
  setLocalBackups(nightly: boolean, copyTo: string | null): Promise<void>;
  /** The server here goes back to one of its backups; rejects with `start` when that backup didn't start. */
  restoreLocalServer(file: string): Promise<void>;
  /**
   * "Erase and start over": it stops, its folder moves whole to `eraseTo`, the app forgets it and the welcome window
   * opens. Resolves with where its data went; when the folder couldn't move (its data stays where it was), rejects with
   * `held` (another server uses the folder), `move` (the move itself failed; it stays stopped) or `running` (it started
   * again meanwhile).
   */
  eraseLocalServer(): Promise<string>;
  /** Automatic login and start after a power failure (macOS). */
  keepRunning(): Promise<KeepRunning>;
  /** System Settings at Users & Groups or Energy (macOS). */
  openSystemSettings(page: "users" | "energy"): Promise<void>;
  /** What "Copy details" copies. */
  localDiagnostics(): Promise<string>;
  /** The server here's homes again, with new tokens for the organizations in `rotate`. */
  syncLocalHomes(rotate: string[]): Promise<void>;
  /** Tailscale on this computer. */
  tailscale(): Promise<Tailnet>;
  /** Tailscale's app (a Mac), its download page, or the admin page where HTTPS is turned on. */
  openTailscale(page: "app" | "download" | "https"): Promise<void>;
  /** A home the server here's sync just made (its first tools go on, `firstTools`). */
  onNewHostHome(cb: (homeId: string) => void): () => void;
  /** macOS: whether the app may record the screen (asks nothing). True elsewhere. */
  screenAccess(): Promise<boolean>;
  /**
   * macOS: the system's Screen Recording prompt, once a run of the app and after forgetting the app's own old entry;
   * System Settings's pane after that. It takes effect once the app opens again.
   */
  requestScreenAccess(): Promise<boolean>;
  /** macOS: whether the app has Full Disk Access (asks nothing, and no prompt can ask for it). True elsewhere. */
  diskAccess(): Promise<boolean>;
  /** macOS: whether the app has Accessibility permission (`AXIsProcessTrusted`, asks nothing). True elsewhere. */
  accessibilityAccess(): Promise<boolean>;
  /** macOS: a short Bonjour browse, which raises the Local Network prompt the first time. Nothing says the answer. */
  askLocalNetwork(): Promise<void>;
  /** System Settings › Privacy & Security on the permission's own list (the microphone: for voice messages). */
  openPrivacy(pane: MacPermission | OsPermission): Promise<void>;
  /** The setup macOS may quit the app in the middle of, kept until it is finished (`prepare.ts`). */
  setupState(): Promise<SetupState | null>;
  /** Keeps it (with the main window's page, to open there again) or, null, forgets it. */
  setSetupState(state: SetupState | null): Promise<void>;
  /** Floating screen pointer: hit-test the OS UI element under overlay-local coordinates `(x, y)`. */
  pointerHit(x: number, y: number): Promise<ScreenHitTarget | null>;
  /** Hides the floating screen pointer overlay cleanly. */
  pointerHide(): Promise<void>;
  /** Marks whether a selection is locked so releasing Right Option / Right Alt keeps the composer open. */
  pointerLocked(locked: boolean): Promise<void>;
  /** Signed-in workspaces and agents available to the floating screen pointer. */
  pointerTargets(): Promise<PointerTargets>;
  /** Sends a question from the floating overlay with optional screen context (single or multi-pin) and cropped screenshot. */
  pointerAsk(input: PointerAskInput): Promise<PointerAskResult>;
  /** Transcribes a voice clip recorded in the floating pill via DougBot's dictation route. */
  pointerTranscribe(input: PointerTranscribeInput): Promise<{ text: string; channelId: string }>;
  /** Hands the active floating conversation off to the macOS Dynamic Island / Notch and hides the overlay. */
  pointerHandoffNotch(input: PointerHandoffInput): Promise<{ handedOff: boolean }>;
  /** Copies the reply to clipboard, hides the overlay, and pastes into the app behind when permitted. */
  pointerPasteReply(text: string): Promise<{ copied: boolean; pasted: boolean }>;
  /** Creates a DougBot task/issue directly from the pointed context and reply. */
  pointerCreateTask(input: PointerCreateTaskInput): Promise<PointerCreateTaskResult>;
  /** Polls the floating mini-chat DM for replies and live agent status. */
  pointerPoll(
    server: string,
    orgId: string,
    channelId: string,
    agentId: string,
    since?: string,
  ): Promise<PointerPollResult>;
  /** Opens the full conversation (or a specific `/org/{orgId}/…` path) in the main DougBot window and hides the overlay. */
  pointerOpenChat(
    server: string,
    orgId: string,
    agentId: string | null,
    channelId: string | null,
    path?: string | null,
  ): Promise<void>;
  /** Opens the floating overlay from another window (Preferences / Popover). */
  pointerOpen(mode: PointerOpenMode): Promise<void>;
  /** Enables or disables the global shortcuts (`Alt+Space`, `Alt+Shift+Space`). */
  setPointerShortcuts(on: boolean): Promise<void>;
  /** Whether the global shortcuts are currently enabled. */
  pointerShortcuts(): Promise<boolean>;
  /** Fires when the main process opens the floating overlay in `pointing` or `quick` mode. */
  onPointerOpen(cb: (payload: PointerOpenPayload) => void): () => void;
}

export type MenuAction =
  | "updates"
  | "quit"
  | "requests"
  | "thisMac"
  | "servers"
  | "pause1h"
  | "pauseTomorrow"
  | "pauseManual"
  | "resume"
  // The Mac's Servers › this computer's server › Restart (menus.ts `here_menu`).
  | "hereRestart";
