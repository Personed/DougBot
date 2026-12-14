/**
 * The app's commands this layer answers, registered under the names the pages call (`src/host/electron.ts`). The
 * commands that are about a window (showing and hiding them, the tray, the notch, the menus, the main window's own
 * bridge, the cover) belong to the window layer, which registers its own through the same `register`.
 */
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { LocalChoice } from "../shared/types";
import * as appUpdate from "./app-update";
import { autostartEnabled, setAutostart } from "./autostart";
import * as deepLink from "./deep-link";
import { discover } from "./discover";
import { openPath, openUrl } from "./external";
import { rememberMacVersion } from "./graphics";
import { hooks } from "./hooks";
import * as hostSync from "./host-sync";
import { hasControlOrSpace, validHomeId } from "./ids";
import { register } from "./ipc";
import * as local from "./local-server";
import { allServerWindows, openServerOrigins } from "./main-ref";
import { systemNotify } from "./notify";
import { archName, osName } from "./paths";
import * as prepare from "./prepare";
import { backgroundServiceEnabled, runners, setBackgroundService } from "./runners";
import * as servers from "./servers";
import * as tailscale from "./tailscale";
import { MAC_APP } from "./tailscale";
import * as updater from "./updater";
import { appVersion } from "./version";
import * as workspaces from "./workspaces";
import { setWelcomeMode } from "./workspaces";

type Args = Record<string, unknown>;

const text = (args: Args, key: string): string => {
  const value = args[key];
  if (typeof value !== "string") throw `${key} is missing`;
  return value;
};
const maybeText = (args: Args, key: string): string | null => {
  const value = args[key];
  return typeof value === "string" ? value : null;
};
const flag = (args: Args, key: string): boolean => {
  const value = args[key];
  if (typeof value !== "boolean") throw `${key} is missing`;
  return value;
};

// ───────────────────────────── what opens in the browser ─────────────────────────────

/**
 * The providers' own sign-in pages the runner gets from `claude auth login` / `codex login --device-auth`: the account
 * dialog's "Open the link" when the browser didn't open by itself.
 */
export function isSignInUrl(url: string): boolean {
  return [
    "https://claude.com/cai/oauth/authorize?",
    "https://claude.ai/oauth/authorize?",
    "https://auth.openai.com/codex/device",
  ].some((prefix) => url.startsWith(prefix));
}

/** The app's own builds ("Download version …" in Updates), whichever server it opens: served by this fork's own site. */
export const isAppDownload = (url: string): boolean => url.startsWith("https://talos.app/api/desktop/download/");

/**
 * The help pages on the docs site ("Which one to choose?", "How folders work"), whichever server it opens: TALOS's
 * own `https://talos.app/docs/<page>`, or the older address with a language folder (`/pt/docs/<page>`).
 */
export function isHelpPage(url: string): boolean {
  const rest = url.startsWith("https://talos.app/")
    ? url.slice("https://talos.app/".length)
    : url.startsWith("https://agentes.chat/")
      ? url.slice("https://agentes.chat/".length)
      : null;
  if (rest === null) return false;
  const slash = rest.indexOf("/");
  const lang = slash >= 0 ? rest.slice(0, slash) : "";
  const path = slash >= 0 && lang.length === 2 && /^[a-z]{2}$/.test(lang) ? rest.slice(slash + 1) : rest;
  return path.startsWith("docs/");
}

/**
 * A server's own source archive (`/source/<file>`, docs/adr/doug-0125-source-offer.md): opened in the browser so it
 * downloads instead of navigating the main window.
 */
export function isSourceArchive(url: string, knownServers: readonly string[] = servers.get().servers): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (!parsed.pathname.startsWith("/source/")) return false;
  return parsed.origin === "https://talos.app" || knownServers.includes(parsed.origin);
}

/** Static legal and attribution links in Preferences › Updates › About: always opened in the browser. */
export function isAboutUrl(url: string): boolean {
  return (
    url === "https://www.gnu.org/licenses/agpl-3.0.html" ||
    url === "https://agentes.chat" ||
    url === "https://agentes.chat/" ||
    url === "https://github.com/TALOSAPP/talos"
  );
}

/**
 * A page of a server this app opens goes to the main window, on that server; a provider's sign-in page, the app's own
 * downloads and the help pages open in the person's browser. Nothing else.
 */
export async function openExternal(url: string): Promise<void> {
  if (url.length > 4096 || hasControlOrSpace(url)) throw "not a link the app opens";
  if (isSignInUrl(url) || isAppDownload(url) || isHelpPage(url) || isSourceArchive(url) || isAboutUrl(url))
    return openUrl(url);
  let page: URL;
  try {
    page = new URL(url);
  } catch {
    throw "not a URL";
  }
  await hooks.showUrl(page.toString());
}

// ───────────────────────────── the registry ─────────────────────────────

/** Registers every command of this layer. Once, at start. */
/** The app's versions for a page. The Mac's version read here is kept for the details line, which names it (graphics.ts). */
export function appInfo(readSystem: () => string | null = prepare.systemVersion) {
  const system = readSystem();
  rememberMacVersion(system);
  return {
    version: appVersion(),
    os: osName(),
    arch: archName(),
    system,
    details: hooks.details() ?? `TALOS ${appVersion()} · ${osName()} ${archName()}`,
  };
}

export function registerCommands(): void {
  // The runners.
  register("runners_list", () => runners.list());
  register("runner_send", (args, context) => runners.send(text(args, "homeId"), text(args, "line"), context.label));
  register("runner_add", () => runners.add());
  register("runner_remove", (args) => runners.remove(text(args, "homeId")));

  // Links, folders, notifications, the app's own facts.
  register("open_external", (args) => openExternal(text(args, "url")));
  register("reveal_folder", async (args) => {
    const path = text(args, "path");
    const isFolder =
      isAbsolute(path) &&
      (await stat(path).then(
        (s) => s.isDirectory(),
        () => false,
      ));
    if (!isFolder) throw "not a folder";
    await openPath(path);
  });
  register("pick_folder", async () => {
    const { BrowserWindow, dialog } = await import("electron");
    const parent = BrowserWindow.getFocusedWindow();
    const options = { properties: ["openDirectory" as const] };
    const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  });
  register("notify", (args) => systemNotify(text(args, "title"), text(args, "body")));
  register("app_info", () => appInfo());
  register("autostart_get", () => autostartEnabled());
  register("autostart_set", (args) => setAutostart(flag(args, "on")));
  register("background_service_get", () => backgroundServiceEnabled());
  register("background_service_set", (args) => setBackgroundService(flag(args, "on")));
  register("update_install", () => updater.installUpdate());
  register("update_cancel", () => updater.cancelUpdate());
  // The popover's check found a newer version: every server window shows its card (`app-update.ts`).
  const pages = appUpdate.callServerPages(allServerWindows);
  appUpdate.followInstalls(updater.watchUpdate, pages);
  register("app_update_found", (args) => appUpdate.found(args.version, args.notes ?? "", pages), ["popover"]);

  // The servers this app opens.
  // The list, and the servers some window shows now (docs/adr/doug-0156-desktop-multi-server-windows.md).
  register("servers_get", () => ({ ...servers.get(), open: [...openServerOrigins()] }));
  register("server_choose", (args) =>
    servers.chooseServer(text(args, "server"), maybeText(args, "page"), { newWindow: args.newWindow === true }),
  );
  register("server_remove", (args) => servers.removeServer(text(args, "server")));
  register("server_sign_out", (args) => servers.signOut(text(args, "server")));
  register("discover", () => discover());
  register("link_take", () => deepLink.takeLink(), ["welcome"]);
  register("pair_link_info", (args) => deepLink.pairLinkInfo(text(args, "server"), text(args, "code")), ["welcome"]);

  // Every server's workspaces.
  register("workspaces_get", () => {
    if (workspaces.stale()) workspaces.trigger();
    return workspaces.list();
  }, ["prefs", "popover", "welcome"]);
  register(
    "site_fetch",
    (args) =>
      workspaces.withSession(text(args, "server"), text(args, "method"), text(args, "path"), maybeText(args, "body")),
    ["prefs", "welcome"],
  );
  // A database another build migrated: the welcome window opens on Run here, which asks what to do with it.
  register("welcome_mode_take", () => workspaces.takeWelcomeMode() ?? (local.otherBuild() ? "owner" : null), [
    "welcome",
  ]);
  register("welcome_add", async () => {
    setWelcomeMode("add");
    await hooks.present("welcome");
  }, ["prefs"]);

  // The server here.
  const any = ["welcome", "popover", "prefs", "main-cover"] as const;
  register("local_server_status", (_, { label }) => local.status(label === "welcome"), any);
  register(
    "local_server_install",
    async (args) => {
      const choice = args.choice as LocalChoice | undefined;
      if (
        !choice ||
        typeof choice !== "object" ||
        typeof choice.reach !== "boolean" ||
        typeof choice.usage !== "boolean"
      ) {
        throw "bad name or email";
      }
      const normalized: LocalChoice = {
        name: choice.name ?? null,
        email: choice.email ?? null,
        reach: choice.reach,
        usage: choice.usage,
      };
      if (!local.validChoice(normalized)) throw "bad name or email";
      await local.setUp(normalized);
    },
    ["welcome"],
  );
  register("local_server_cancel", () => local.cancelSetup(), ["welcome"]);
  register(
    "local_server_other_build",
    (args) => {
      const choice = args.choice;
      if (choice !== "fresh" && choice !== "keep") throw "bad choice";
      return local.otherBuildFromWindow(choice);
    },
    ["welcome"],
  );
  register("local_server_start", () => local.startFromWindow(), any);
  register(
    "local_server_stop",
    (args) => {
      const minutes = typeof args.minutes === "number" ? args.minutes : null;
      return local.stopFromWindow(flag(args, "forget"), minutes);
    },
    ["popover", "prefs"],
  );
  register("local_server_erase", () => local.eraseFromWindow(), ["prefs"]);
  register("local_server_restart", () => local.restartFromWindow(), ["popover", "prefs"]);
  register("local_server_reach", (args) => local.reachFromWindow(flag(args, "on")), ["prefs", "main-cover"]);
  register("local_server_reach_stop", () => local.stopReach(), ["welcome", "prefs"]);
  register("local_server_usage", (args) => local.setUsage(flag(args, "on")), ["prefs"]);
  register("local_server_backup", () => local.backupFromWindow(), ["prefs"]);
  register("local_server_backups_set", (args) => local.setBackups(flag(args, "nightly"), maybeText(args, "copyTo")), [
    "prefs",
  ]);
  register("local_server_restore", (args) => local.restoreFromWindow(text(args, "file")), ["prefs"]);
  register("keep_running", () => local.keepRunning(), ["prefs"]);
  register("open_system_settings", (args) => local.openSystemSettings(text(args, "page")), ["prefs"]);
  register("local_server_diagnostics", () => local.diagnostics(), any);
  register(
    "local_server_sync",
    (args) => {
      const rotate = args.rotate;
      if (
        !Array.isArray(rotate) ||
        rotate.length > 50 ||
        rotate.some((o) => typeof o !== "string" || !validHomeId(o))
      ) {
        throw "bad organization id";
      }
      return hostSync.syncNow(rotate as string[]);
    },
    ["popover"],
  );

  // Tailscale.
  register("tailscale_status", () => tailscale.tailnet(), ["welcome", "prefs", "main-cover"]);
  register(
    "tailscale_open",
    (args) => {
      const page = text(args, "page");
      if (page === "app" && process.platform === "darwin") return openPath(MAC_APP);
      if (page === "download") return openUrl("https://tailscale.com/download");
      if (page === "https") return openUrl(local.httpsAdminUrl() ?? "https://login.tailscale.com/admin/dns");
      throw "unknown page";
    },
    ["welcome", "prefs", "main-cover"],
  );

  // What a Mac asks of the person before the agents can work.
  register("screen_access", () => prepare.screenAccess());
  register("screen_request", () => prepare.screenRequest());
  register("accessibility_access", () => prepare.accessibilityAccess());
  register("disk_access", () => prepare.diskAccess());
  register("network_ask", () => prepare.askLocalNetwork());
  register("privacy_open", (args) => prepare.openPrivacy(text(args, "pane")));
  register("setup_state_get", () => prepare.setupStateGet());
  register("setup_state_set", (args) => prepare.setupStateSet(args.state ?? null));
}
