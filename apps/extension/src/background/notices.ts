import { AGENT_NOTIFY_HANDOFF_KEY, DEFAULT_SETTINGS, parseToggle, readStorageKey } from "../settings";
import { recordEvent } from "./diagnostics";

/**
 * Toolbar badge state & user-facing notices:
 * - Distinct toolbar badges so the user always sees extension state at a glance:
 *   - No badge while agents are permitted or one works: the notch on the page and the panel say it in words
 *   - Blue    `#2563eb` "WAIT" — an agent is waiting for user approval
 *   - Coral   `#e04f33` "PIN" / count — visual annotation mode active
 * - Deduplicated notification when Chrome's debugging bar Cancel detaches all tabs.
 * - Optional approval notification (when enabled in Settings + permission granted)
 *   that focuses the waiting tab and window on click.
 */

const DEBUG_BAR_NOTIFICATION_ID = "talos-debugging-bar-canceled";
const HANDOFF_NOTIFICATION_PREFIX = "talos-approval-";
const handoffTabs = new Map<string, number>();

export interface BadgeState {
  agentAllowed: boolean;
  workingAgent: string | null;
  waitingApproval: { agentName: string; label: string; tabId: number } | null;
  annotating: { tabId: number; count: number } | null;
}

const msg = (key: string, sub?: string | string[]) => chrome.i18n.getMessage(key, sub) || key;

export async function applyToolbarBadge(state: BadgeState): Promise<void> {
  if (state.waitingApproval) {
    await chrome.action.setBadgeBackgroundColor({ color: "#2563eb" }).catch(() => undefined);
    await chrome.action.setBadgeTextColor({ color: "#ffffff" }).catch(() => undefined);
    await chrome.action.setBadgeText({ text: "WAIT" }).catch(() => undefined);
    await chrome.action
      .setTitle({ title: msg("badgeWaiting", [state.waitingApproval.agentName, state.waitingApproval.label]) })
      .catch(() => undefined);
    return;
  }
  if (state.annotating) {
    const label = state.annotating.count > 0 ? String(state.annotating.count) : "PIN";
    await chrome.action.setBadgeBackgroundColor({ color: "#e04f33" }).catch(() => undefined);
    await chrome.action.setBadgeTextColor({ color: "#ffffff" }).catch(() => undefined);
    await chrome.action.setBadgeText({ text: label }).catch(() => undefined);
    await chrome.action.setTitle({ title: msg("badgeAnnotating") }).catch(() => undefined);
    return;
  }
  if (state.workingAgent) {
    await chrome.action.setBadgeText({ text: "" }).catch(() => undefined);
    await chrome.action.setTitle({ title: msg("agentWorking", state.workingAgent) }).catch(() => undefined);
    return;
  }
  if (state.agentAllowed) {
    await chrome.action.setBadgeText({ text: "" }).catch(() => undefined);
    await chrome.action.setTitle({ title: msg("agentAllowed") }).catch(() => undefined);
    return;
  }
  await chrome.action.setBadgeText({ text: "" }).catch(() => undefined);
  await chrome.action.setTitle({ title: msg("actionTitle") }).catch(() => undefined);
}

async function canNotify(): Promise<boolean> {
  if (typeof chrome.notifications?.create !== "function") return false;
  return chrome.permissions.contains({ permissions: ["notifications"] }).catch(() => false);
}

/** Explains once (deduplicated) when clicking Cancel on Chrome's debugging banner stopped all agent tabs. */
export async function notifyDebuggingBarCanceled(): Promise<void> {
  recordEvent("notice.debuggingBarCanceled");
  if (!(await canNotify())) return;
  await chrome.notifications
    .create(DEBUG_BAR_NOTIFICATION_ID, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
      title: msg("noticeDebugBarTitle"),
      message: msg("noticeDebugBarBody"),
    })
    .catch(() => undefined);
}

const hookedNoticeEvents = new WeakSet<object>();

function ensureNoticeListeners() {
  const onClicked = chrome.notifications?.onClicked;
  if (!onClicked || hookedNoticeEvents.has(onClicked)) return;
  hookedNoticeEvents.add(onClicked);
  onClicked.addListener((notificationId) => {
    const tabId = handoffTabs.get(notificationId);
    if (tabId === undefined) return;
    handoffTabs.delete(notificationId);
    void chrome.notifications?.clear(notificationId).catch(() => undefined);
    void chrome.tabs
      .get(tabId)
      .then(async (tab) => {
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
        await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
      })
      .catch(() => undefined);
  });
  chrome.notifications?.onClosed?.addListener((notificationId) => {
    handoffTabs.delete(notificationId);
  });
}

/** Optional notification when an agent needs approval on a tab; clicking focuses that tab. */
export async function notifyApprovalNeeded(tabId: number, agentName: string, label: string): Promise<void> {
  const enabled =
    parseToggle(await readStorageKey(AGENT_NOTIFY_HANDOFF_KEY), DEFAULT_SETTINGS.agentNotifyHandoff) === "on";
  if (!enabled || !(await canNotify())) return;
  ensureNoticeListeners();
  const id = `${HANDOFF_NOTIFICATION_PREFIX}${tabId}`;
  handoffTabs.set(id, tabId);
  await chrome.notifications
    .create(id, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
      title: msg("noticeApprovalTitle", agentName),
      message: label,
      requireInteraction: true,
    })
    .catch(() => undefined);
}

export async function clearApprovalNotice(tabId?: number): Promise<void> {
  if (typeof chrome.notifications?.clear !== "function") return;
  if (tabId !== undefined) {
    const id = `${HANDOFF_NOTIFICATION_PREFIX}${tabId}`;
    handoffTabs.delete(id);
    await chrome.notifications.clear(id).catch(() => undefined);
    return;
  }
  for (const id of handoffTabs.keys()) {
    await chrome.notifications.clear(id).catch(() => undefined);
  }
  handoffTabs.clear();
}

export function installNoticeListeners() {
  ensureNoticeListeners();
  chrome.permissions?.onAdded?.addListener((added) => {
    if (added.permissions?.includes("notifications")) ensureNoticeListeners();
  });
}
