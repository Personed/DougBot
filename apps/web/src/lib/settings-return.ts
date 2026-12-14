import { STORAGE_KEYS, sessionStore } from "./storage";

/** A workspace's settings, any of their pages (a section, a computer, a role, a phone). */
export const isSettingsPath = (path: string) => /^\/org\/[^/]+\/settings(?:[/_]|$)/.test(path);

/**
 * Every workspace page shown (`href`: path, search and hash): the last one outside the settings is where their
 * "Voltar" goes, kept per tab so a reload inside the settings keeps it. A settings page leaves it as it was.
 */
export function rememberNonSettings(href: string) {
  const path = href.split(/[?#]/)[0] ?? "";
  if (path.startsWith("/org/") && !isSettingsPath(path)) sessionStore.set(STORAGE_KEYS.settingsReturn, href);
}

/** Where the settings' "Voltar" goes: the last page shown in `orgId` outside them, else null (the button stays away). */
export function lastNonSettings(orgId: string): string | null {
  const href = sessionStore.get(STORAGE_KEYS.settingsReturn);
  return href?.startsWith(`/org/${orgId}/`) || href === `/org/${orgId}` ? href : null;
}
