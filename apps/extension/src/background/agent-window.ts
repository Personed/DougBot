import { serialQueue } from "../serial";
import { readStorageKey } from "../settings";
import { recordEvent } from "./diagnostics";

/**
 * Optional dedicated background window for agent tabs when `agentTabWindow === "separate"`.
 * Never steals focus from the user's active window.
 */

const STORAGE_KEY = "talosAgentWindowId";
const serialize = serialQueue();
let windowId: number | undefined;
let restored: Promise<void> | undefined;

async function restore() {
  restored ??= (async () => {
    const stored = await readStorageKey(STORAGE_KEY);
    if (typeof stored !== "number") return;
    const win = await chrome.windows.get(stored).catch(() => undefined);
    if (win?.id !== undefined) windowId = win.id;
    else await chrome.storage.local.remove(STORAGE_KEY).catch(() => undefined);
  })();
  return restored;
}

export async function getOrCreateAgentWindow(): Promise<{ windowId: number; reusedBlankTabId?: number }> {
  return serialize(async () => {
    await restore();
    if (windowId !== undefined) {
      const existing = await chrome.windows.get(windowId).catch(() => undefined);
      if (existing?.id !== undefined) return { windowId: existing.id };
      windowId = undefined;
    }
    const created = await chrome.windows.create({
      url: "about:blank",
      focused: false,
      type: "normal",
      width: 1280,
      height: 860,
    });
    if (created.id === undefined) throw new Error("Chrome could not open an agent window");
    windowId = created.id;
    await chrome.storage.local.set({ [STORAGE_KEY]: windowId }).catch(() => undefined);
    recordEvent("window.created", { windowId });
    const blankTabId = created.tabs?.[0]?.id;
    return { windowId, ...(blankTabId !== undefined ? { reusedBlankTabId: blankTabId } : {}) };
  });
}

export function installAgentWindowListeners() {
  chrome.windows.onRemoved.addListener((removedId) => {
    if (removedId !== windowId) return;
    windowId = undefined;
    void chrome.storage.local.remove(STORAGE_KEY).catch(() => undefined);
  });
  chrome.runtime.onStartup.addListener(() => {
    windowId = undefined;
    void chrome.storage.local.remove(STORAGE_KEY).catch(() => undefined);
  });
  void restore();
}
