/**
 * Making this copy of the app the one the system opens `talos://` (and the older `agenteschat://`) links with, where
 * the package doesn't do it. A `.deb` and a Mac's Info.plist register the schemes themselves (`electron-builder.yml`
 * `protocols`); these copies don't:
 *  - an AppImage, which installs nothing: its link handler is a launcher in the person's own applications folder,
 *    pointing at the AppImage file itself (never at its temporary mount, which is gone when the app quits) and written
 *    again when the file moves;
 *  - a copy run from the source (`electron .`), which the system knows by `process.execPath` and the app's folder;
 *  - a packaged Mac app (`DougBot.app`): Info.plist declares the schemes, and `setAsDefaultProtocolClient` reclaims
 *    them on startup so a previously run dev `Electron.app` cannot hijack Google/provider sign-in callbacks;
 *  - the Windows app: electron-builder's NSIS installer ignores `protocols`, so without this no browser could hand a
 *    connector's sign-in back to the app (it stayed on the provider's "connected" page and the app's window waited).
 *    The installer writes the keys too (build/installer/installer.nsh), and every start writes them again: a key left
 *    by the Tauri app named an exe the move to Electron removed.
 * A copy a `.deb` installed is left to the `.deb`'s own launcher: this one never takes the schemes from it.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { api } from "./api";
import { LEGACY_SCHEME, SCHEME } from "./deep-link";
import { appRoot, homeDir } from "./paths";

/** The launcher's file name (in `~/.local/share/applications`). */
export const ENTRY_NAME = "talos-appimage.desktop";
/** The launcher the `.deb` installs: while it exists, it is the handler. */
export const PACKAGE_ENTRY = "/usr/share/applications/talos.desktop";

const SCHEMES = [SCHEME, LEGACY_SCHEME];

/**
 * One word of an `Exec=` line. Left bare when nothing in it needs quoting: `xdg-open`'s own fallback (a desktop it
 * doesn't know) reads the program from the line's first word and can't run one that is quoted, which is what broke
 * the older shell's links. Otherwise quoted as the desktop entry spec asks: `"`, `` ` ``, `$` and `\` escaped, `%` doubled.
 */
export function execWord(word: string): string {
  if (/^[A-Za-z0-9_./+:@,=-]+$/.test(word)) return word;
  const escaped = word
    .replace(/\\/g, "\\\\\\\\")
    .replace(/(["`$])/g, "\\$1")
    .replace(/%/g, "%%");
  return `"${escaped}"`;
}

/** The launcher's text: starts `command` with the link as its argument (`%U`). */
export function entryText(command: readonly string[]): string {
  const exec = `${command.map(execWord).join(" ")} %U`;
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=TALOS",
    "Comment=TALOS, where people and AI agents work together.",
    `Exec=${exec}`,
    "Icon=talos",
    "Terminal=false",
    "NoDisplay=true",
    "StartupWMClass=TALOS",
    "Categories=Network;Chat;",
    `MimeType=${SCHEMES.map((s) => `x-scheme-handler/${s}`).join(";")};`,
    "",
  ].join("\n");
}

/** What starts this copy when a link opens it, or null where the package already says (or nothing here can). */
export function launchCommand(
  env: NodeJS.ProcessEnv,
  defaultApp: boolean,
  execPath: string,
  root: string,
  platform: NodeJS.Platform = process.platform,
): string[] | null {
  if (env.APPIMAGE) return [env.APPIMAGE];
  if (defaultApp) return [execPath, resolve(root)];
  // The installed Windows app: its own exe (`"<exe>" "%1"`, as the installer writes it).
  if (platform === "win32") return [execPath];
  return null;
}

export interface Disk {
  read(path: string): string | null;
  write(path: string, text: string): void;
  exists(path: string): boolean;
}

const realDisk: Disk = {
  read: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  },
  write: (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode: 0o644 });
  },
  exists: existsSync,
};

/**
 * Writes the launcher when it is missing or out of date. True when it changed (the system's tables need telling).
 * Nothing is written while the `.deb`'s launcher is there.
 */
export function writeEntry(
  command: readonly string[],
  dataHome: string,
  disk: Disk = realDisk,
  packageEntry = PACKAGE_ENTRY,
): boolean {
  if (disk.exists(packageEntry)) return false;
  const path = join(dataHome, "applications", ENTRY_NAME);
  const text = entryText(command);
  if (disk.read(path) === text) return false;
  disk.write(path, text);
  return true;
}

/** Tells the desktop about the launcher: the mime tables and the default for each scheme. Best effort, never in the way. */
function announce(dataHome: string): void {
  const run = (cmd: string, args: string[]) => {
    try {
      spawn(cmd, args, { stdio: "ignore", detached: true })
        .on("error", () => {})
        .unref();
    } catch {
      // The tool isn't there: the desktop reads the folder by itself at its next start.
    }
  };
  run("update-desktop-database", [join(dataHome, "applications")]);
  for (const scheme of SCHEMES) run("xdg-mime", ["default", ENTRY_NAME, `x-scheme-handler/${scheme}`]);
}

/** Once the app is ready. */
export function registerLinkHandler(
  platform: NodeJS.Platform = process.platform,
  defaultApp: boolean = process.defaultApp === true,
): void {
  const { app } = api();
  const command = launchCommand(process.env, defaultApp, process.execPath, appRoot(), platform);
  const checker = (app as { isDefaultProtocolClient?: (s: string, p?: string, a?: string[]) => boolean })
    .isDefaultProtocolClient;
  if (!command) {
    // Packaged macOS: Info.plist declares our schemes, but Launch Services keeps whichever app claimed them
    // earlier (e.g. a dev Electron.app) until we explicitly claim them by bundle identifier.
    if (platform === "darwin" && !defaultApp) {
      for (const scheme of SCHEMES) {
        if (typeof checker === "function" && checker.call(app, scheme)) continue;
        app.setAsDefaultProtocolClient(scheme);
      }
    }
    return;
  }
  if (platform === "linux") {
    const dataHome = process.env.XDG_DATA_HOME || join(homeDir(), ".local", "share");
    if (writeEntry(command, dataHome)) announce(dataHome);
    return;
  }
  // From the source on a Mac or Windows, and the installed Windows app: the system is told the program (and the
  // source's folder). On Windows this writes `HKCU\Software\Classes\<scheme>`, so skip rewriting when already bound.
  for (const scheme of SCHEMES) {
    if (typeof checker === "function" && checker.call(app, scheme, command[0], command.slice(1))) continue;
    app.setAsDefaultProtocolClient(scheme, command[0], command.slice(1));
  }
}
