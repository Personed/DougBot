import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { generateAppIconPng } from "./icons";
import { buildLocalAppLink } from "./link";
import { appBundleId, desktopFileSlug, sanitizeLauncherName } from "./names";

/**
 * OS-specific Mini-App launcher installers (macOS .app, Windows Start Menu shortcut, Linux .desktop).
 * Adapted from OpenMausBot (`electron/app-install/launchers.mjs`, Copyright 2026 Milind Soni and OpenMausBot
 * contributors, Apache-2.0).
 */

export const OWNERSHIP_KEY = "X-TALOS-LocalApp";

export interface LauncherEnv {
  platform: NodeJS.Platform;
  homeDir: string;
  dataDir: string;
  env: NodeJS.ProcessEnv;
}

export interface LauncherInput {
  orgId: string;
  appId: string;
  name: string;
}

export interface InstalledLauncher {
  launcherPath: string;
  iconPath: string;
  bundleId: string;
  displayName: string;
}

export const ownershipMarker = (orgId: string, appId: string) => `${orgId}/${appId}`;

const xmlEscape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function ensureParent(filePath: string) {
  mkdirSync(dirname(filePath), { recursive: true });
}

export function macApplicationsDir(env: LauncherEnv): string {
  return join(env.homeDir, "Applications", "TALOS Apps");
}

export function winStartMenuDir(env: LauncherEnv): string {
  const appData = env.env.APPDATA || join(env.homeDir, "AppData", "Roaming");
  return join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "TALOS Apps");
}

export function linuxApplicationsDir(env: LauncherEnv): string {
  const dataHome = env.env.XDG_DATA_HOME || join(env.homeDir, ".local", "share");
  return join(dataHome, "applications");
}

export function launcherPathFor(env: LauncherEnv, input: LauncherInput): string {
  const safeName = sanitizeLauncherName(input.name);
  switch (env.platform) {
    case "darwin":
      return join(macApplicationsDir(env), `${safeName}.app`);
    case "win32":
      return join(winStartMenuDir(env), `${safeName}.cmd`);
    default:
      return join(linuxApplicationsDir(env), `${desktopFileSlug(input.orgId, input.appId)}.desktop`);
  }
}

export function launcherOwnedBy(env: LauncherEnv, targetPath: string, orgId: string, appId: string): boolean {
  if (!existsSync(targetPath)) return false;
  const marker = ownershipMarker(orgId, appId);
  try {
    if (env.platform === "darwin") {
      const plist = readFileSync(join(targetPath, "Contents", "Info.plist"), "utf8");
      return plist.includes(xmlEscape(marker));
    }
    const content = readFileSync(targetPath, "utf8");
    return content.includes(`${OWNERSHIP_KEY}=${marker}`);
  } catch {
    return false;
  }
}

export function installLauncher(env: LauncherEnv, input: LauncherInput): InstalledLauncher {
  const displayName = sanitizeLauncherName(input.name);
  const deepLink = buildLocalAppLink({ orgId: input.orgId, appId: input.appId, window: true });
  const marker = ownershipMarker(input.orgId, input.appId);
  const bundleId = appBundleId(input.orgId, input.appId);
  const iconDir = join(env.dataDir, "local-app-icons");
  mkdirSync(iconDir, { recursive: true });
  const iconPath = join(iconDir, `${desktopFileSlug(input.orgId, input.appId)}.png`);
  writeFileSync(iconPath, generateAppIconPng(input.appId, 128));

  const launcherPath = launcherPathFor(env, input);
  ensureParent(launcherPath);

  if (env.platform === "darwin") {
    const contents = join(launcherPath, "Contents");
    const macos = join(contents, "MacOS");
    const resources = join(contents, "Resources");
    mkdirSync(macos, { recursive: true });
    mkdirSync(resources, { recursive: true });
    const execPath = join(macos, "launch");
    const plistPath = join(contents, "Info.plist");
    const resIconPath = join(resources, "icon.png");
    writeFileSync(resIconPath, readFileSync(iconPath));
    writeFileSync(
      plistPath,
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0"><dict>',
        `<key>CFBundleIdentifier</key><string>${xmlEscape(bundleId)}</string>`,
        `<key>CFBundleName</key><string>${xmlEscape(displayName)}</string>`,
        `<key>CFBundleExecutable</key><string>launch</string>`,
        `<key>CFBundleIconFile</key><string>icon.png</string>`,
        `<key>LSBackgroundOnly</key><true/>`,
        `<key>${OWNERSHIP_KEY}</key><string>${xmlEscape(marker)}</string>`,
        "</dict></plist>\n",
      ].join("\n"),
    );
    writeFileSync(
      execPath,
      `#!/bin/sh\n# ${OWNERSHIP_KEY}=${marker}\nexec /usr/bin/open ${JSON.stringify(deepLink)}\n`,
    );
    chmodSync(execPath, 0o755);
  } else if (env.platform === "win32") {
    writeFileSync(launcherPath, `@echo off\r\nREM ${OWNERSHIP_KEY}=${marker}\r\nstart "" "${deepLink}"\r\n`);
  } else {
    const escapedName = displayName.replaceAll("\n", " ");
    writeFileSync(
      launcherPath,
      [
        "[Desktop Entry]",
        "Type=Application",
        `Name=${escapedName}`,
        `Exec=xdg-open ${deepLink}`,
        `Icon=${iconPath}`,
        "Terminal=false",
        "Categories=Utility;",
        `StartupWMClass=${bundleId}`,
        `${OWNERSHIP_KEY}=${marker}`,
        "",
      ].join("\n"),
    );
    chmodSync(launcherPath, 0o755);
  }

  return { launcherPath, iconPath, bundleId, displayName };
}

export function uninstallLauncher(
  env: LauncherEnv,
  launcherPath: string,
  iconPath: string | null,
  orgId: string,
  appId: string,
): boolean {
  let removed = false;
  if (launcherOwnedBy(env, launcherPath, orgId, appId)) {
    rmSync(launcherPath, { recursive: true, force: true });
    removed = true;
  }
  if (iconPath && existsSync(iconPath)) {
    rmSync(iconPath, { force: true });
  }
  return removed;
}
