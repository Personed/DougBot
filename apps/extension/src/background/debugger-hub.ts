import { serialQueue } from "../serial";
import { readStorageKey } from "../settings";
import { recordEvent } from "./diagnostics";

/**
 * Single source of truth for `chrome.debugger` attachments across the extension.
 *
 * Persists attached tab IDs and their URLs to `chrome.storage.local` so a Manifest V3
 * service-worker restart never forgets tabs it attached. Restores carefully by verifying
 * the tab still exists and still matches the recorded URL.
 */

const STORAGE_KEY = "debuggerHubTabs";
const serialize = serialQueue();
const attached = new Map<number, string>();
let restored: Promise<void> | undefined;

type DetachListener = (tabId: number, reason: string) => void;
const detachListeners = new Set<DetachListener>();
const hookedDetachEvents = new WeakSet<object>();

function ensureDebuggerDetachListener() {
  const onDetachEvent = chrome.debugger?.onDetach;
  if (!onDetachEvent || hookedDetachEvents.has(onDetachEvent)) return;
  hookedDetachEvents.add(onDetachEvent);
  onDetachEvent.addListener((source, reason) => {
    const tabId = source.tabId;
    if (tabId === undefined) return;
    void restore().then(async () => {
      if (!attached.has(tabId)) return;
      attached.delete(tabId);
      recordEvent("debugger.onDetach", { tabId, reason });
      await persist();
      for (const listener of detachListeners) listener(tabId, reason);
    });
  });
}

function persist() {
  const obj: Record<string, string> = {};
  for (const [id, url] of attached) obj[String(id)] = url;
  return serialize(async () => {
    await chrome.storage.local.set({ [STORAGE_KEY]: obj }).catch(() => undefined);
  });
}

export function restore(): Promise<void> {
  restored ??= (async () => {
    const stored = await readStorageKey(STORAGE_KEY);
    if (!stored || typeof stored !== "object") return;
    const entries = Object.entries(stored as Record<string, unknown>);
    let changed = false;
    for (const [rawId, rawUrl] of entries) {
      const tabId = Number(rawId);
      if (!Number.isInteger(tabId) || typeof rawUrl !== "string") {
        changed = true;
        continue;
      }
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (!tab) {
        changed = true;
        continue;
      }
      attached.set(tabId, tab.url ?? rawUrl);
    }
    if (changed) await persist();
  })();
  return restored;
}

/** Human-friendly explanation for Chrome's restricted URLs or foreign debugger conflicts. */
export function describeAttachError(error: unknown, url?: string): string {
  const msg = error instanceof Error ? error.message : String(error);
  if (/Another debugger is already attached/i.test(msg)) {
    return "Another debugger (such as DevTools) is already attached to this tab. Close DevTools on this tab and try again.";
  }
  if (url && /^chrome(-extension)?:|^edge:|^about:/i.test(url)) {
    return "Chrome does not allow extensions to control browser internal pages.";
  }
  if (url && /^https?:\/\/chromewebstore\.google\.com/i.test(url)) {
    return "Chrome does not allow extensions to control the Chrome Web Store.";
  }
  if (url && /^file:/i.test(url)) {
    return "To control local files, enable 'Allow access to file URLs' in chrome://extensions for TALOS.";
  }
  return msg;
}

export async function attach(tabId: number): Promise<void> {
  await restore();
  if (attached.has(tabId)) return;
  if (!chrome.debugger) {
    throw new Error("Debugger permission has not been granted.");
  }
  ensureDebuggerDetachListener();
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!/Another debugger is already attached/i.test(msg)) {
      recordEvent("debugger.attach.error", { tabId, error: msg });
      throw new Error(describeAttachError(error, tab?.url));
    }
    // Check whether it is already ours (e.g., after a worker restart before restore finished).
    const targets = await chrome.debugger.getTargets().catch(() => []);
    const ours = targets.some((t) => t.tabId === tabId && t.attached);
    if (!ours || !attached.has(tabId)) {
      recordEvent("debugger.attach.conflict", { tabId });
      throw new Error(describeAttachError(error, tab?.url));
    }
  }
  attached.set(tabId, tab?.url ?? "");
  recordEvent("debugger.attached", { tabId });
  await persist();
  // Sessions side by side (doug-0079, addendum 2026-12-11): an agent's tab is often not the one in front, and Chrome
  // drops clicks and keys sent to a hidden tab. With focus emulated the tab takes them as if it were in front (checked
  // in a real Chrome: clicks and keys land in a background tab, screenshots work either way). Ends with the session.
  await chrome.debugger
    .sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true })
    .catch((error: unknown) =>
      recordEvent("debugger.focus.error", { tabId, error: error instanceof Error ? error.message : String(error) }),
    );
}

export async function markAttached(tabId: number): Promise<void> {
  await restore();
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!attached.has(tabId)) {
    attached.set(tabId, tab?.url ?? "");
    await persist();
  }
}

export async function detach(tabId: number): Promise<void> {
  await restore();
  const had = attached.delete(tabId);
  if (chrome.debugger) {
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
  }
  if (had) {
    recordEvent("debugger.detached", { tabId });
    await persist();
  }
}

export async function detachAll(): Promise<number[]> {
  await restore();
  const ids = Array.from(attached.keys());
  attached.clear();
  if (chrome.debugger) {
    for (const tabId of ids) {
      await chrome.debugger.detach({ tabId }).catch(() => undefined);
    }
  }
  if (ids.length > 0) {
    recordEvent("debugger.detachedAll", { count: ids.length });
    await persist();
  }
  return ids;
}

export function isAttached(tabId: number): boolean {
  return attached.has(tabId);
}

export function attachedTabIds(): number[] {
  return Array.from(attached.keys());
}

export function onDetach(listener: DetachListener) {
  detachListeners.add(listener);
  return () => detachListeners.delete(listener);
}

export function installDebuggerHubListeners() {
  ensureDebuggerDetachListener();
  chrome.permissions?.onAdded?.addListener((added) => {
    if (added.permissions?.includes("debugger")) ensureDebuggerDetachListener();
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    if (!attached.delete(tabId)) return;
    void persist();
  });

  chrome.runtime.onStartup.addListener(() => {
    attached.clear();
    void chrome.storage.local.remove(STORAGE_KEY).catch(() => undefined);
  });

  void restore();
}
