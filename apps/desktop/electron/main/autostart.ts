/**
 * Start at login. A Mac and Windows use Electron's own login item; Linux, which Electron leaves out, gets the
 * freedesktop autostart entry. Every start at login carries `--autostart`, so it stays in the menu bar (the tray)
 * instead of opening the main window.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homeDir, isLinux, isMac } from "./paths";

/** The launch argument start at login passes. */
export const AUTOSTART_ARG = "--autostart";

const linuxEntry = (): string =>
  join(process.env.XDG_CONFIG_HOME || join(homeDir(), ".config"), "autostart", "app.talos.desktop.desktop");

/** The program the login item starts: the AppImage itself where there is one, else the app. */
const launcher = (): string => process.env.APPIMAGE || process.execPath;

const desktopFile = (): string =>
  `[Desktop Entry]\nType=Application\nName=TALOS\nExec="${launcher()}" ${AUTOSTART_ARG}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`;

/** Whether the app starts at login. */
export async function autostartEnabled(): Promise<boolean> {
  if (isLinux()) return existsSync(linuxEntry());
  const { app } = await import("electron");
  return app.getLoginItemSettings({ args: [AUTOSTART_ARG] }).openAtLogin;
}

export async function setAutostart(on: boolean): Promise<void> {
  if (isLinux()) {
    if (on) {
      mkdirSync(join(linuxEntry(), ".."), { recursive: true });
      writeFileSync(linuxEntry(), desktopFile());
    } else {
      rmSync(linuxEntry(), { force: true });
    }
    return;
  }
  const { app } = await import("electron");
  app.setLoginItemSettings({ openAtLogin: on, args: [AUTOSTART_ARG] });
}

/**
 * A start at login stays in the background, unless a person's Reopen brought the app back with its arguments (the
 * reopened app keeps the arguments it started with, `--autostart` too, and opens its windows all the same).
 */
export const startedAtLogin = (args: readonly string[], reopened: boolean): boolean =>
  !reopened && args.includes(AUTOSTART_ARG);

/**
 * The app has had other names and other shells, and the login item is named after the app: the old Mac LaunchAgents
 * (the one the previous shell wrote, and the one of the name before it) go and, if one was on, the login item takes its
 * place.
 */
export async function migrateLoginItem(): Promise<void> {
  if (!isMac()) return;
  let was = false;
  for (const name of ["agentes.plist", "TALOS.plist"]) {
    const old = join(homeDir(), "Library", "LaunchAgents", name);
    if (!existsSync(old)) continue;
    try {
      rmSync(old);
      was = true;
    } catch {
      // Left where it was: it still starts the app, and so does nothing worse.
    }
  }
  if (was) await setAutostart(true);
}

/** Start at login written before the flag existed: written again only if settings changed. */
export async function refreshLoginItem(): Promise<void> {
  if (isLinux()) return;
  try {
    const { app } = await import("electron");
    const existing = app.getLoginItemSettings({ args: [AUTOSTART_ARG] }) as {
      openAtLogin?: boolean;
      executableWillLaunchAtLogin?: boolean;
    };
    if (!existing.openAtLogin) return;
    const exact = app.getLoginItemSettings({ path: process.execPath, args: [AUTOSTART_ARG] });
    if (exact.openAtLogin && exact.executableWillLaunchAtLogin !== false) return;
    await setAutostart(true);
  } catch {
    // Ignore login-item query failures on platforms without support.
  }
}
