import { goodId } from "../ids";

const SCHEME = "talos";
const LEGACY_SCHEME = "agenteschat";

/**
 * Deep links & page URLs for installable Mini-Apps (`talos://app/<orgId>/<appId>?window=1`).
 * Adapted from OpenMausBot (`electron/app-link.mjs`, Copyright 2026 Milind Soni and OpenMausBot contributors,
 * Apache-2.0).
 */

export const LOCAL_APP_ID = /^la_[A-Za-z0-9_-]{16}$/;
const MAX_LINK_LENGTH = 512;

export interface ParsedLocalAppLink {
  orgId: string;
  appId: string;
  window: boolean;
}

export function buildLocalAppLink(input: { orgId: string; appId: string; window?: boolean }): string {
  if (!goodId(input.orgId)) throw new Error("bad organization id");
  if (!LOCAL_APP_ID.test(input.appId)) throw new Error("bad app id");
  const url = new URL(`${SCHEME}://app/${encodeURIComponent(input.orgId)}/${encodeURIComponent(input.appId)}`);
  if (input.window !== false) url.searchParams.set("window", "1");
  return url.toString();
}

export function parseLocalAppLink(raw: string | URL): ParsedLocalAppLink | null {
  let url: URL;
  try {
    url = typeof raw === "string" ? new URL(raw) : raw;
  } catch {
    return null;
  }
  if (url.href.length > MAX_LINK_LENGTH) return null;
  if (url.protocol !== `${SCHEME}:` && url.protocol !== `${LEGACY_SCHEME}:`) return null;
  if (url.host !== "app") return null;
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length !== 2) return null;
  let orgId: string;
  let appId: string;
  try {
    orgId = decodeURIComponent(segments[0] ?? "");
    appId = decodeURIComponent(segments[1] ?? "");
  } catch {
    return null;
  }
  if (!goodId(orgId) || !LOCAL_APP_ID.test(appId)) return null;
  const winParam = url.searchParams.get("window");
  const standalone = winParam === "1" || winParam === "true";
  return { orgId, appId, window: standalone };
}

export function buildLocalAppPageUrl(site: URL, orgId: string, appId: string, standalone = true): URL {
  if (!goodId(orgId)) throw new Error("bad organization id");
  if (!LOCAL_APP_ID.test(appId)) throw new Error("bad app id");
  const path = standalone
    ? `/local-app/${encodeURIComponent(orgId)}/${encodeURIComponent(appId)}`
    : `/org/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}`;
  return new URL(path, site.origin);
}
