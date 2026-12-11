import { createHash } from "node:crypto";

/**
 * Safe OS launcher naming & bundle identifiers for installed Mini-Apps.
 * Adapted from OpenMausBot (`electron/app-install/names.mjs`, Copyright 2026 Milind Soni and OpenMausBot
 * contributors, Apache-2.0).
 */

const UNSAFE_FS_CHARS = /[<>:"/\\|?*]/g;
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

export const LAUNCHER_NAME_MAX = 64;

function stripControlChars(raw: string): string {
  return Array.from(raw, (ch) => {
    const code = ch.charCodeAt(0);
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? " " : ch;
  }).join("");
}

export function sanitizeLauncherName(raw: string): string {
  let clean = stripControlChars(raw)
    .replace(UNSAFE_FS_CHARS, " ")
    .replace(/\.\.+/g, " ")
    .replace(/\.+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean || clean === "." || clean === "..") return "TALOS App";
  clean = Array.from(clean).slice(0, LAUNCHER_NAME_MAX).join("").trim().replace(/\.+$/, "");
  if (!clean) return "TALOS App";
  if (WINDOWS_RESERVED.test(clean)) clean = `${clean} App`;
  return clean;
}

export function appHash(orgId: string, appId: string): string {
  return createHash("sha256").update(`${orgId}:${appId}`).digest("hex").slice(0, 16);
}

export function appBundleId(orgId: string, appId: string): string {
  return `app.talos.desktop.localapp.${appHash(orgId, appId)}`;
}

export function desktopFileSlug(orgId: string, appId: string): string {
  return `talos-app-${appHash(orgId, appId)}`;
}
