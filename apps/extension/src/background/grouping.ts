import { serialQueue } from "../serial";
import {
  AGENT_GROUP_COLLAPSE_KEY,
  AGENT_GROUPING_KEY,
  formatGroupTitle,
  parseAgentGroupCollapse,
  parseAgentGrouping,
  readStorageKey,
} from "../settings";
import { recordEvent } from "./diagnostics";

/**
 * Manages Chrome tab groups owned by TALOS agents:
 * - Configurable mode: `shared` ("TALOS · N"), `agent` ("TALOS · <Nome>"), or `none`.
 * - Keeps agent groups right after pinned tabs at the start of the tab strip.
 * - Auto-collapses agent groups when the user focuses another tab (unless `collapseMode === "off"`
 *   or a tab in the group is waiting for user approval).
 * - Always expands the group when a handoff / approval needs the user's attention.
 */

const STORAGE_KEY = "talosAgentGroups";
/** The brand's green, so the tabs an agent holds read as TALOS's at a glance. */
const GROUP_COLOR = "green";
/** The person's own tabs an agent moved into its group, put back loose when it lets them go. */
const LENT_KEY = "talosLentGrouped";
const groups = new Set<number>();
const agentGroups = new Map<string, number>();
let sharedGroupId: number | undefined;
let restored: Promise<void> | undefined;
const keepers: ((tabId: number) => boolean)[] = [];

export function keepGroupOpenWhile(check: (tabId: number) => boolean) {
  keepers.push(check);
}

async function isGroupNeeded(groupId: number): Promise<boolean> {
  if (!keepers.length) return false;
  const tabs = await chrome.tabs.query({ groupId }).catch(() => []);
  return tabs.some((tab) => tab.id !== undefined && keepers.some((check) => check(tab.id as number)));
}

async function groupingMode() {
  return parseAgentGrouping(await readStorageKey(AGENT_GROUPING_KEY));
}

async function collapseMode() {
  return parseAgentGroupCollapse(await readStorageKey(AGENT_GROUP_COLLAPSE_KEY));
}

function save() {
  void chrome.storage.local.set({ [STORAGE_KEY]: Array.from(groups) }).catch(() => undefined);
}

function forget(groupId: number) {
  if (sharedGroupId === groupId) sharedGroupId = undefined;
  for (const [k, v] of agentGroups) {
    if (v === groupId) agentGroups.delete(k);
  }
  if (groups.delete(groupId)) save();
}

function restore(): Promise<void> {
  restored ??= chrome.storage.local
    .get(STORAGE_KEY)
    .then((stored) => {
      const list = stored[STORAGE_KEY];
      if (Array.isArray(list)) {
        for (const id of list) if (typeof id === "number") groups.add(id);
      }
    })
    .catch(() => undefined);
  return restored;
}

async function keepFirst(windowId: number) {
  const tabs = await chrome.tabs.query({ windowId }).catch(() => [] as chrome.tabs.Tab[]);
  const pinned = tabs.filter((tab) => tab.pinned).length;
  const order: number[] = [];
  for (const tab of tabs) {
    if (tab.groupId !== undefined && groups.has(tab.groupId) && !order.includes(tab.groupId)) {
      order.push(tab.groupId);
    }
  }
  if (!order.length) return;
  const agentTabs = tabs.filter((tab) => tab.groupId !== undefined && groups.has(tab.groupId)).length;
  if (tabs.slice(pinned, pinned + agentTabs).every((tab) => tab.groupId !== undefined && groups.has(tab.groupId))) {
    return;
  }
  let index = pinned;
  for (const groupId of order) {
    await chrome.tabGroups.move(groupId, { index }).catch(() => undefined);
    index += tabs.filter((tab) => tab.groupId === groupId).length;
  }
}

const pendingReorder = new Map<number, ReturnType<typeof setTimeout>>();
function scheduleKeepFirst(windowId: number) {
  const prev = pendingReorder.get(windowId);
  if (prev) clearTimeout(prev);
  pendingReorder.set(
    windowId,
    setTimeout(() => {
      pendingReorder.delete(windowId);
      void restore().then(() => keepFirst(windowId));
    }, 150),
  );
}

async function collapseUnlessActive(groupId: number) {
  if ((await collapseMode()) === "off") return;
  const group = await chrome.tabGroups.get(groupId).catch(() => undefined);
  if (!group) {
    forget(groupId);
    return;
  }
  if (group.collapsed) return;
  const [active] = await chrome.tabs.query({ active: true, windowId: group.windowId }).catch(() => []);
  if (active?.groupId === groupId || (await isGroupNeeded(groupId))) return;
  await chrome.tabGroups.update(groupId, { collapsed: true }).catch(() => undefined);
}

async function refreshSharedTitle(groupId: number) {
  const tabs = await chrome.tabs.query({ groupId }).catch(() => []);
  if (tabs.length === 0) return;
  const title = formatGroupTitle("shared", null, tabs.length);
  await chrome.tabGroups.update(groupId, { title, color: GROUP_COLOR }).catch(() => undefined);
}

/**
 * Places `tabId` into the appropriate TALOS tab group according to user settings.
 * Returns the assigned groupId or `TAB_GROUP_ID_NONE` when grouping is `"none"`.
 */
export async function groupAgentTab(
  tabId: number,
  windowId: number,
  agent: { id: string; name: string },
): Promise<number> {
  await restore();
  const mode = await groupingMode();
  if (mode === "none") return chrome.tabGroups.TAB_GROUP_ID_NONE;

  try {
    let targetGroupId: number | undefined;
    if (mode === "shared") {
      if (sharedGroupId !== undefined) {
        const g = await chrome.tabGroups.get(sharedGroupId).catch(() => undefined);
        if (g && g.windowId === windowId) targetGroupId = sharedGroupId;
        else sharedGroupId = undefined;
      }
      const groupId = await chrome.tabs.group({
        tabIds: [tabId],
        ...(targetGroupId !== undefined ? { groupId: targetGroupId } : { createProperties: { windowId } }),
      });
      sharedGroupId = groupId;
      groups.add(groupId);
      save();
      await refreshSharedTitle(groupId);
      await keepFirst(windowId);
      await collapseUnlessActive(groupId);
      return groupId;
    }

    // Per-agent grouping ("agent")
    const known = agentGroups.get(agent.id);
    if (known !== undefined) {
      const g = await chrome.tabGroups.get(known).catch(() => undefined);
      if (g && g.windowId === windowId) targetGroupId = known;
      else agentGroups.delete(agent.id);
    }
    const groupId = await chrome.tabs.group({
      tabIds: [tabId],
      ...(targetGroupId !== undefined ? { groupId: targetGroupId } : { createProperties: { windowId } }),
    });
    agentGroups.set(agent.id, groupId);
    groups.add(groupId);
    save();
    await chrome.tabGroups
      .update(groupId, { title: formatGroupTitle("agent", agent.name, 1), color: GROUP_COLOR })
      .catch(() => undefined);
    await keepFirst(windowId);
    await collapseUnlessActive(groupId);
    return groupId;
  } catch (error) {
    recordEvent("groups.error", { tabId, error: error instanceof Error ? error.message : String(error) });
    return chrome.tabGroups.TAB_GROUP_ID_NONE;
  }
}

/** Always expands the group holding `tabId` (used on handoff / approval so the user sees it immediately). */
export async function expandTabGroup(tabId: number): Promise<void> {
  await restore();
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (tab?.groupId !== undefined && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE && groups.has(tab.groupId)) {
    await chrome.tabGroups.update(tab.groupId, { collapsed: false }).catch(() => undefined);
  }
}

/** Folds the tab's group back up once approval finishes (unless active or auto-collapse is off). */
export async function settleTabGroup(tabId: number): Promise<void> {
  await restore();
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (tab?.groupId !== undefined && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE && groups.has(tab.groupId)) {
    await collapseUnlessActive(tab.groupId);
  }
}

export function installGroupingListeners() {
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    void restore().then(async () => {
      if ((await collapseMode()) === "off") return;
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      for (const groupId of groups) {
        if (tab?.groupId === groupId) continue;
        const group = await chrome.tabGroups.get(groupId).catch(() => undefined);
        if (!group) forget(groupId);
        else if (group.windowId === windowId && !group.collapsed && !(await isGroupNeeded(groupId))) {
          await chrome.tabGroups.update(groupId, { collapsed: true }).catch(() => undefined);
        }
      }
    });
  });

  chrome.tabs.onRemoved.addListener(() => {
    if (sharedGroupId !== undefined) void refreshSharedTitle(sharedGroupId);
  });

  chrome.tabGroups.onRemoved.addListener((group) => forget(group.id));

  chrome.tabs.onCreated.addListener((tab) => {
    if (groups.size > 0 && tab.windowId !== undefined) scheduleKeepFirst(tab.windowId);
  });

  chrome.tabs.onAttached.addListener((_tabId, info) => {
    if (groups.size > 0) scheduleKeepFirst(info.newWindowId);
  });

  chrome.runtime.onStartup.addListener(() => {
    groups.clear();
    agentGroups.clear();
    sharedGroupId = undefined;
    void chrome.storage.local.remove(STORAGE_KEY).catch(() => undefined);
  });

  void restore();
}

async function lentGrouped(): Promise<number[]> {
  const stored = await chrome.storage.local.get(LENT_KEY).catch((): Record<string, unknown> => ({}));
  const list = stored[LENT_KEY];
  return Array.isArray(list) ? list.filter((id): id is number => typeof id === "number") : [];
}

/**
 * A tab of the person's that an agent starts using goes into the TALOS group of its window, so the tab strip shows
 * which tabs the agent holds. A tab already in one of the person's own groups stays where they put it.
 */
const SESSION_COLORS = ["green", "blue", "pink", "purple", "cyan", "orange", "yellow", "red", "grey"] as const;
export type SessionColor = (typeof SESSION_COLORS)[number];
const SESSION_KEY = "dougbotSessionColors";

/** A session's colour, kept for its panel's life: the first one no other open panel or DougBot group in the window shows. */
export function sessionColor(key: string, windowId: number): Promise<SessionColor> {
  return colorQueue(() => pickSessionColor(key, windowId));
}

/**
 * One write at a time to each stored list (colours, tab sessions, lent tabs): two panels opening together read and
 * write them across awaits, and without the queue one's write drops the other's.
 */
const colorQueue = serialQueue();
const tabQueue = serialQueue();
const lentQueue = serialQueue();

async function pickSessionColor(key: string, windowId: number): Promise<SessionColor> {
  const stored = await chrome.storage.local.get(SESSION_KEY).catch((): Record<string, unknown> => ({}));
  const known = (stored[SESSION_KEY] ?? {}) as Record<string, SessionColor>;
  const mine = known[key];
  if (mine && SESSION_COLORS.includes(mine)) return mine;
  await restore();
  const taken = new Set<string>();
  for (const groupId of groups) {
    const g = await chrome.tabGroups.get(groupId).catch(() => undefined);
    if (g && g.windowId === windowId) taken.add(g.color);
  }
  // Only panels still open hold a colour: a browser closed without its panels closing first frees theirs too.
  const live = new Set(Object.values(await tabSessions()).map((x) => x.key));
  for (const [k, color] of Object.entries(known)) if (k !== key && live.has(k)) taken.add(color);
  const color: SessionColor =
    SESSION_COLORS.find((c) => !taken.has(c)) ?? SESSION_COLORS[Object.keys(known).length % 9] ?? "green";
  // The last 40 sessions are remembered: older panels have closed.
  const kept = Object.fromEntries([...Object.entries(known), [key, color]].slice(-40));
  await chrome.storage.local.set({ [SESSION_KEY]: kept }).catch(() => undefined);
  return color;
}

/** A panel closed: its colour is free for the next session. */
export function forgetSessionColor(key: string): Promise<void> {
  return colorQueue(async () => {
    const stored = await chrome.storage.local.get(SESSION_KEY).catch((): Record<string, unknown> => ({}));
    const known = { ...((stored[SESSION_KEY] ?? {}) as Record<string, SessionColor>) };
    if (!(key in known)) return;
    delete known[key];
    await chrome.storage.local.set({ [SESSION_KEY]: known }).catch(() => undefined);
  });
}

/** Chrome's group titles are short: the session's name, cut at a word. */
export function sessionGroupTitle(title: string): string {
  const clean = title.replace(/\s+/g, " ").trim();
  if (clean.length <= 28) return clean;
  const cut = clean.slice(0, 28);
  const space = cut.lastIndexOf(" ");
  return `${(space > 12 ? cut.slice(0, space) : cut).replace(/[\s·,.-]+$/, "")}…`;
}

/** The session's tab in a group of its own, named after the session and in its colour. */
async function groupSessionTab(tabId: number, windowId: number, session: { key: string; title: string }) {
  const color = await sessionColor(session.key, windowId);
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  let groupId = tab?.groupId;
  // A group the session shares with other tabs (the shared "Doug" one) is not its own: it gets one.
  const alone =
    groupId !== undefined &&
    groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE &&
    groups.has(groupId) &&
    (await chrome.tabs.query({ groupId }).catch(() => [])).length === 1;
  if (!alone) {
    groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } });
    groups.add(groupId);
    save();
  }
  const id = groupId as number;
  await chrome.tabGroups.update(id, { title: sessionGroupTitle(session.title), color }).catch(() => undefined);
  await keepFirst(windowId);
  return id;
}

/** The session's name changed (a new task in its panel): its group says so. */
export async function renameSessionGroup(tabId: number, session: { key: string; title: string }): Promise<void> {
  await restore();
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab || tab.groupId === undefined || !groups.has(tab.groupId)) return;
  const color = await sessionColor(session.key, tab.windowId);
  await chrome.tabGroups.update(tab.groupId, { title: sessionGroupTitle(session.title), color }).catch(() => undefined);
}

/**
 * A tab of the person's that an agent starts using goes into the DougBot group of its window, so the tab strip shows
 * which tabs the agent holds; with a panel's session, a group of that session's own (`groupSessionTab`). A tab already
 * in one of the person's own groups stays where they put it.
 */
export async function groupLentTab(
  tabId: number,
  agent: { id: string; name: string },
  session?: { key: string; title: string },
): Promise<void> {
  await restore();
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab || tab.windowId === undefined) return;
  if (tab.groupId !== undefined && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE && !groups.has(tab.groupId)) {
    return;
  }
  let groupId: number;
  if (session && (await groupingMode()) !== "none") {
    try {
      groupId = await groupSessionTab(tabId, tab.windowId, session);
    } catch (error) {
      recordEvent("groups.error", { tabId, error: error instanceof Error ? error.message : String(error) });
      return;
    }
  } else {
    if (tab.groupId !== undefined && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) return;
    groupId = await groupAgentTab(tabId, tab.windowId, agent);
  }
  if (groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) return;
  await lentQueue(async () => {
    const list = await lentGrouped();
    if (!list.includes(tabId)) await chrome.storage.local.set({ [LENT_KEY]: [...list, tabId] }).catch(() => undefined);
  });
}

/** Puts the person's tabs back out of the TALOS group once the agent lets them go (one tab, or all of them). */
export async function ungroupLentTabs(tabId?: number): Promise<void> {
  const list = await lentGrouped();
  const going = tabId === undefined ? list : list.filter((id) => id === tabId);
  if (!going.length) return;
  const held = await tabSessions();
  for (const id of going) {
    // A tab whose panel holds a session keeps its session's group: it stays the session's tab after the agent stops.
    if (held[id]?.root) continue;
    const tab = await chrome.tabs.get(id).catch(() => undefined);
    if (tab?.groupId !== undefined && groups.has(tab.groupId)) await chrome.tabs.ungroup([id]).catch(() => undefined);
  }
  const left = list.filter((id) => !going.includes(id));
  await chrome.storage.local.set({ [LENT_KEY]: left }).catch(() => undefined);
  if (sharedGroupId !== undefined) await refreshSharedTitle(sharedGroupId);
}

/**
 * The session each tab's panel holds (addendum 2026-12-11), kept for the browser's life: the panel's key (its colour),
 * the session's root once it has one, its agent and name. A tab holding a session sits in that session's group, so the
 * tab strip shows it in the colour the panel shows.
 */
export interface TabSession {
  key: string;
  root: string | null;
  agentId: string | null;
  title: string;
}
const TAB_SESSIONS_KEY = "dougbotTabSessions";

export async function tabSessions(): Promise<Record<string, TabSession>> {
  const got = await chrome.storage.session.get(TAB_SESSIONS_KEY).catch((): Record<string, unknown> => ({}));
  return (got[TAB_SESSIONS_KEY] ?? {}) as Record<string, TabSession>;
}

export async function setTabSession(tabId: number, session: TabSession | null): Promise<void> {
  const before = await tabQueue(async () => {
    const all = { ...(await tabSessions()) };
    const was = all[tabId];
    if (session) all[tabId] = session;
    else delete all[tabId];
    await chrome.storage.session.set({ [TAB_SESSIONS_KEY]: all }).catch(() => undefined);
    return was;
  });
  if (!session) return;
  await restore();
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab || tab.windowId === undefined) return;
  const inOurs = tab.groupId !== undefined && groups.has(tab.groupId);
  const inTheirs = tab.groupId !== undefined && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE && !inOurs;
  if (session.root && session.title.trim() && !inTheirs && (await groupingMode()) !== "none") {
    await groupSessionTab(tabId, tab.windowId, { key: session.key, title: session.title }).catch((error) =>
      recordEvent("groups.error", { tabId, error: error instanceof Error ? error.message : String(error) }),
    );
  } else if (!session.root && before?.root && inOurs) {
    // A new, empty session in this tab: the last one's group lets the tab go until this one starts (an agent that
    // takes the tab again groups it again).
    await chrome.tabs.ungroup([tabId]).catch(() => undefined);
    await lentQueue(async () => {
      const list = await lentGrouped();
      if (list.includes(tabId)) {
        await chrome.storage.local.set({ [LENT_KEY]: list.filter((id) => id !== tabId) }).catch(() => undefined);
      }
    });
  }
}

/** A panel asked for its colour: its key counts as open from now on, before it says which session it shows. */
export function noteTabKey(tabId: number, key: string): Promise<void> {
  return tabQueue(async () => {
    const all = { ...(await tabSessions()) };
    const was = all[tabId];
    if (was?.key === key) return;
    all[tabId] = { key, root: was?.root ?? null, agentId: was?.agentId ?? null, title: was?.title ?? "" };
    await chrome.storage.session.set({ [TAB_SESSIONS_KEY]: all }).catch(() => undefined);
  });
}
