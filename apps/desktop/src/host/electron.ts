import { checkServer } from "@talos/client/lib/server";
import type { Candidate } from "../control/first-run";
import type {
  KeepRunning,
  LocalServerStatus,
  ReachResult,
  ReachStage,
  StepChange,
  Tailnet,
} from "../control/local-server";
import type { LinkInfo } from "../control/pair";
import type { SetupState } from "../control/permissions";
import { platformOf } from "../control/platform";
import type { ServerList, ServerWorkspaces } from "../control/server";
import type { ThisMacRequest } from "../control/this-mac";
import type { TrayState } from "../control/tray";
import {
  type AppInfo,
  type BadgeCounts,
  type CompatMode,
  type Host,
  type IslandMessage,
  type IslandRosterAgent,
  type IslandWorkingAgent,
  type MenuAction,
  type NotchInfo,
  type PointerAskResult,
  type PointerOpenPayload,
  type PointerPollResult,
  type PointerTargets,
  type RunnerInfo,
  type RunnerStateChange,
  type ScreenHitTarget,
  type SiteAnswer,
  WINDOW_NAMES,
  type WindowName,
} from "./types";

/**
 * What the app's windows get from the shell around them (the `app` preload): the window's own label, each call it may
 * make (a rejection is the plain string the command gave, as the pages have always read it), the events the shell
 * sends and the popover's resize.
 */
interface ElectronBridge {
  readonly window: string;
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  on(event: string, listener: (payload: unknown) => void): () => void;
  resize(width: number, height: number): void;
}

const bridge = (): ElectronBridge | undefined =>
  typeof window === "undefined" ? undefined : (window as { __talosElectron?: ElectronBridge }).__talosElectron;

/** Running inside the Electron shell (not a plain browser). */
export const inElectron = () => bridge() !== undefined;

export function createElectronHost(): Host {
  const shell = bridge();
  if (!shell) throw new Error("not inside the TALOS app");
  const invoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => shell.invoke<T>(cmd, args);
  /** The shell's `on` already answers with a plain unsubscribe. */
  const subscribe = <T>(event: string, cb: (payload: T) => void): (() => void) =>
    shell.on(event, (payload) => cb(payload as T));
  const name: WindowName = (WINDOW_NAMES as readonly string[]).includes(shell.window)
    ? (shell.window as WindowName)
    : "popover";
  let firstOpen: PointerOpenPayload | undefined;
  let stopBuffering =
    name === "pointer"
      ? subscribe<PointerOpenPayload>("pointer://open", (payload) => {
          firstOpen = payload;
        })
      : undefined;
  return {
    window: name,
    fake: false,
    platform: platformOf(navigator.userAgent),
    listRunners: () => invoke<RunnerInfo[]>("runners_list"),
    send: (homeId, line) => invoke<void>("runner_send", { homeId, line }),
    addRunner: () => invoke<string>("runner_add"),
    removeRunner: (homeId) => invoke<void>("runner_remove", { homeId }),
    onLine: (cb) => subscribe<{ homeId: string; line: string }>("runner://line", (p) => cb(p.homeId, p.line)),
    onRunnerState: (cb) => subscribe<RunnerStateChange>("runner://state", cb),
    onShown: (cb) => subscribe<WindowName>("window://shown", cb),
    openExternal: (url) => invoke<void>("open_external", { url }),
    servers: () => invoke<ServerList>("servers_get"),
    chooseServer: (server, page, options) =>
      invoke<void>("server_choose", { server, page: page ?? null, newWindow: options?.newWindow === true }),
    removeServer: (server) => invoke<void>("server_remove", { server }),
    signOutServer: (server) => invoke<void>("server_sign_out", { server }),
    workspaces: () => invoke<ServerWorkspaces[]>("workspaces_get"),
    onWorkspaces: (cb) => subscribe<null>("workspaces://changed", () => cb()),
    pairLinkInfo: (server, code) => invoke<LinkInfo>("pair_link_info", { server, code }),
    askToPair: (server, org) => invoke<boolean>("pair_ask", { server, org }),
    siteFetch: (server, method, path, body) =>
      invoke<SiteAnswer>("site_fetch", { server, method, path, body: body ?? null }),
    welcomeMode: () =>
      invoke<string | null>("welcome_mode_take").then((m) => (m === "add" || m === "owner" ? m : null)),
    addWorkspace: () => invoke<void>("welcome_add"),
    discover: () => invoke<Candidate[]>("discover"),
    // From the web view itself: every server answers `/api/instance` to any origin (it is public).
    checkServer: (server) => checkServer(server),
    takeLink: () => invoke<string | null>("link_take"),
    onLink: (cb) => subscribe<null>("link://pending", () => cb()),
    revealFolder: (path) => invoke<void>("reveal_folder", { path }),
    pickFolder: () => invoke<string | null>("pick_folder"),
    setTrayState: (state: TrayState) => invoke<void>("set_tray_state", { state }),
    setTrayVisible: (show) => invoke<void>("tray_visible", { show }),
    showWindow: (w) => invoke<void>("show_window", { name: w }),
    hideWindow: (w) => invoke<void>("hide_window", { name: w }),
    quit: () => invoke<void>("quit_app"),
    appInfo: () => invoke<AppInfo>("app_info"),
    compatMode: () => invoke<CompatMode>("compat_get"),
    setCompatMode: (on) => invoke<void>("compat_set", { on }),
    reopen: () => invoke<void>("app_reopen"),
    autostart: () => invoke<boolean>("autostart_get"),
    setAutostart: (on) => invoke<void>("autostart_set", { on }),
    backgroundService: () => invoke<boolean>("background_service_get"),
    setBackgroundService: (on) => invoke<void>("background_service_set", { on }),
    notify: (title, body) => invoke<void>("notify", { title, body }),
    installUpdate: () => invoke<boolean>("update_install"),
    cancelUpdate: () => invoke<void>("update_cancel"),
    appUpdateFound: (version, notes) => invoke<boolean>("app_update_found", { version, notes }),
    onUpdateProgress: (cb) => subscribe<[number, number | null]>("update://progress", ([got, total]) => cb(got, total)),
    setNotch: (on) => invoke<void>("notch_set", { on }),
    notchInfo: () => invoke<NotchInfo | null>("notch_info"),
    onNotchScreen: (cb) => subscribe<void>("notch://screen", () => cb()),
    onNotchHoverReset: (cb) => subscribe<void>("notch://hover-reset", () => cb()),
    notchPlace: (width, height) => invoke<NotchInfo | null>("notch_place", { width, height }),
    notchHaptic: () => invoke<void>("notch_haptic"),
    notchInteractive: (interactive, keyboard = false, expanded = false) =>
      invoke<void>("notch_interactive", { interactive, keyboard, expanded }),
    notchOpenApp: () => invoke<void>("notch_open_app"),
    onIslandMessage: (cb) => subscribe<IslandMessage>("notch-message", cb),
    onIslandRead: (cb) => subscribe<string>("notch-message-read", cb),
    onIslandWorking: (cb) => subscribe<IslandWorkingAgent[]>("notch-working", cb),
    onIslandAgents: (cb) => subscribe<IslandRosterAgent[]>("notch-agents", cb),
    islandReply: (m, text) =>
      invoke<void>("notch_reply", {
        server: m.server,
        orgId: m.orgId,
        channelId: m.channelId,
        threadId: m.threadId ?? null,
        text,
      }),
    islandDecide: (m, approvalId, approve) =>
      invoke<"decided" | "skipped">("notch_decide", { server: m.server, orgId: m.orgId, approvalId, approve }),
    islandOpen: (m) => invoke<void>("notch_open", { server: m.server, link: m.link }),
    islandAnswer: (m, questionId, text, choice) =>
      invoke<void>("notch_answer", { server: m.server, orgId: m.orgId, questionId, text, choice: choice === true }),
    islandStopRun: (m) => invoke<void>("notch_stop_run", { server: m.server, orgId: m.orgId, runId: m.runId }),
    resize: (width, height) => Promise.resolve(shell.resize(width, height)),
    onThisMac: (cb) =>
      subscribe<{ id: number; request: ThisMacRequest }>("this-mac://request", (p) => cb(p.id, p.request)),
    thisMacReply: (id, ok, data) => invoke<void>("this_mac_reply", { id, ok, data }),
    setAppMenu: (labels) => invoke<void>("app_menu_set", { labels }),
    onMenuAction: (cb) => subscribe<MenuAction>("menu://action", cb),
    thisMacListening: () => invoke<void>("this_mac_listening"),
    setSiteNotify: (on) => invoke<void>("notify_site_set", { on }),
    onBadge: (cb) => subscribe<BadgeCounts>("badge://counts", cb),
    localServer: () => invoke<LocalServerStatus>("local_server_status"),
    onLocalServer: (cb) => subscribe<LocalServerStatus>("local-server://status", cb),
    installLocalServer: (choice) => invoke<void>("local_server_install", { choice }),
    cancelLocalSetup: () => invoke<void>("local_server_cancel"),
    settleOtherBuild: (choice) => invoke<string | null>("local_server_other_build", { choice }),
    onSetupStep: (cb) => subscribe<StepChange>("local-server://step", cb),
    startLocalServer: () => invoke<void>("local_server_start"),
    stopLocalServer: (forget, minutes) => invoke<void>("local_server_stop", { forget, minutes: minutes ?? null }),
    restartLocalServer: () => invoke<void>("local_server_restart"),
    setLocalReach: (on) => invoke<ReachResult>("local_server_reach", { on }),
    onLocalReach: (cb) => subscribe<ReachStage>("local-server://reach", cb),
    stopLocalReach: () => invoke<void>("local_server_reach_stop"),
    setLocalUsage: (on) => invoke<void>("local_server_usage", { on }),
    backupLocalServer: () => invoke<string>("local_server_backup"),
    setLocalBackups: (nightly, copyTo) => invoke<void>("local_server_backups_set", { nightly, copyTo }),
    restoreLocalServer: (file) => invoke<void>("local_server_restore", { file }),
    eraseLocalServer: () => invoke<string>("local_server_erase"),
    keepRunning: () => invoke<KeepRunning>("keep_running"),
    openSystemSettings: (page) => invoke<void>("open_system_settings", { page }),
    localDiagnostics: () => invoke<string>("local_server_diagnostics"),
    syncLocalHomes: (rotate) => invoke<void>("local_server_sync", { rotate }),
    tailscale: () => invoke<Tailnet>("tailscale_status"),
    openTailscale: (page) => invoke<void>("tailscale_open", { page }),
    onNewHostHome: (cb) => subscribe<string>("host://new", cb),
    screenAccess: () => invoke<boolean>("screen_access"),
    requestScreenAccess: () => invoke<boolean>("screen_request"),
    diskAccess: () => invoke<boolean>("disk_access"),
    accessibilityAccess: () => invoke<boolean>("accessibility_access"),
    askLocalNetwork: () => invoke<void>("network_ask"),
    openPrivacy: (pane) => invoke<void>("privacy_open", { pane }),
    setupState: () => invoke<SetupState | null>("setup_state_get"),
    setSetupState: (state) => invoke<void>("setup_state_set", { state }),
    pointerHit: (x, y) => invoke<ScreenHitTarget | null>("pointer_hit", { x, y }),
    pointerHide: () => invoke<void>("pointer_hide"),
    pointerLocked: (locked) => invoke<void>("pointer_locked", { locked }),
    pointerTargets: () => invoke<PointerTargets>("pointer_targets"),
    pointerAsk: (input) => invoke<PointerAskResult>("pointer_ask", { ...input }),
    pointerTranscribe: (input) => invoke<{ text: string; channelId: string }>("pointer_transcribe", { ...input }),
    pointerHandoffNotch: (input) => invoke<{ handedOff: boolean }>("pointer_handoff_notch", { ...input }),
    pointerPasteReply: (text) => invoke<{ copied: boolean; pasted: boolean }>("pointer_paste_reply", { text }),
    pointerCreateTask: (input) => invoke("pointer_create_task", { ...input }),
    pointerPoll: (server, orgId, channelId, agentId, since) =>
      invoke<PointerPollResult>("pointer_poll", { server, orgId, channelId, agentId, since }),
    pointerOpenChat: (server, orgId, agentId, channelId, path) =>
      invoke<void>("pointer_open_chat", { server, orgId, agentId, channelId, path: path ?? null }),
    pointerOpen: (mode) => invoke<void>("pointer_open", { mode }),
    setPointerShortcuts: (on) => invoke<void>("pointer_shortcuts_set", { on }),
    pointerShortcuts: () => invoke<boolean>("pointer_shortcuts_get"),
    onPointerOpen: (cb) => {
      stopBuffering?.();
      stopBuffering = undefined;
      if (firstOpen && !document.hidden) cb(firstOpen);
      firstOpen = undefined;
      return subscribe<PointerOpenPayload>("pointer://open", cb);
    },
  };
}
