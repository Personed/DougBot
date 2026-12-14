import { createApi, dmWith, myOrgs } from "./api";
import { getOrCreateAgentWindow, installAgentWindowListeners } from "./background/agent-window";
import {
  attach,
  attachedTabIds,
  detach,
  detachAll,
  installDebuggerHubListeners,
  onDetach,
} from "./background/debugger-hub";
import { recentEvents, recordEvent } from "./background/diagnostics";
import {
  expandTabGroup,
  forgetSessionColor,
  groupAgentTab,
  groupLentTab,
  installGroupingListeners,
  keepGroupOpenWhile,
  noteTabKey,
  renameSessionGroup,
  sessionColor,
  setTabSession,
  settleTabGroup,
  tabSessions,
  ungroupLentTabs,
} from "./background/grouping";
import {
  applyToolbarBadge,
  clearApprovalNotice,
  installNoticeListeners,
  notifyApprovalNeeded,
  notifyDebuggingBarCanceled,
} from "./background/notices";
import {
  closeAllAgentTabs,
  installTabCleanupListeners,
  setTabCleanupChangeHandler,
  touchAgentTab,
  trackAgentTab,
  trackedCount,
} from "./background/tab-cleanup";
import { originPattern, serverOrigin } from "./protocol";
import {
  AGENTS_PORT,
  type ConnectionState,
  type FromPanelPort,
  type FromStatusPage,
  formatDiagnosticsReport,
  loadSettings,
  readStorageKey,
  SERVER_KEY,
  STATUS_PORT,
  type ToPanelPort,
  type ToStatusPage,
  type WorkerSnapshot,
} from "./settings";
import { cleanXReply, X_ORIGINS, X_REPLY_KEY, X_SCRIPT_ID, type XReply, xReplyBody, xReplyPage } from "./x-replies";

/**
 * TALOS Chrome extension service worker:
 * - Coordinates persistent debugger attachments (`debugger-hub`), agent tab lifecycle (`tab-cleanup`),
 *   smart tab grouping (`grouping`), optional dedicated agent window (`agent-window`), toolbar badges &
 *   user notices (`notices`), and live status/diagnostics (`STATUS_PORT`).
 * - Opens guided onboarding (`onboarding.html?first-run`) on first install.
 * - Releases all debuggers immediately when the side panel closes so no agent ever controls a tab
 *   with nobody watching (docs/adr/doug-0079-person-browser.md).
 */

/*
 * One panel per tab (docs/adr/doug-0079-person-browser.md, addendum 2026-12-07): the toolbar button opens the panel on
 * the tab in front, bound to it ("panel.html?tab=<id>"). Chrome shows it only on that tab: another tab has none, and
 * coming back shows it again as it was. Its agents act on that tab. No panel for the window as a whole.
 */
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);
chrome.sidePanel.setOptions({ enabled: false }).catch(() => undefined);
chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  // Both straight from the click: Chrome opens a panel only in answer to the person's gesture.
  void chrome.sidePanel.setOptions({ tabId: tab.id, path: `panel.html?tab=${tab.id}`, enabled: true });
  void chrome.sidePanel.open({ tabId: tab.id }).catch(() => undefined);
});

const statusPorts = new Set<chrome.runtime.Port>();
const panelPorts = new Set<chrome.runtime.Port>();

type Waiting = { agentName: string; label: string; tabId: number };
type Annotating = { tabId: number; count: number };

/**
 * What each open panel says of its agents: one panel per tab, side by side (doug-0079, addendum 2026-12-11), so one
 * panel's state never clears another's. The globals below are what all of them add up to, for the badge and the status
 * page.
 */
interface PanelState {
  /** The tab the panel is bound to (`panel.html?tab=<id>`), null for a panel without one. */
  tabId: number | null;
  allowed: boolean;
  working: string | null;
  waiting: Waiting | null;
  annotating: Annotating | null;
}
const panelStates = new Map<chrome.runtime.Port, PanelState>();

let agentAllowed = false;
let workingAgent: string | null = null;
let waitingApproval: Waiting | null = null;
let annotating: Annotating | null = null;

/** Recomputes the globals from every panel's state. */
function sumPanels() {
  const all = [...panelStates.values()];
  agentAllowed = all.some((p) => p.allowed);
  workingAgent = all.find((p) => p.working)?.working ?? null;
  waitingApproval = all.find((p) => p.waiting)?.waiting ?? null;
  annotating = all.find((p) => p.annotating)?.annotating ?? null;
}

/** Whether some panel waits on the person's approval in that tab. */
const waitingIn = (tabId: number) => [...panelStates.values()].some((p) => p.waiting?.tabId === tabId);

/** Every panel's agents stopped (Parar todos, the debugging bar's Cancel). */
function resetPanels() {
  for (const p of panelStates.values()) {
    p.allowed = false;
    p.working = null;
    p.waiting = null;
  }
  sumPanels();
}

/** Forgets what any panel said of that tab: its approval wait and its notes. */
function forgetTabInPanels(tabId: number) {
  for (const p of panelStates.values()) {
    if (p.waiting?.tabId === tabId) p.waiting = null;
    if (p.annotating?.tabId === tabId) p.annotating = null;
  }
  sumPanels();
}

function panelTabOf(port: chrome.runtime.Port): number | null {
  try {
    const raw = new URL(port.sender?.url ?? "").searchParams.get("tab");
    const tab = raw ? Number(raw) : Number.NaN;
    return Number.isInteger(tab) && tab > 0 ? tab : null;
  } catch {
    return null;
  }
}
let lastConnection: ConnectionState = "unconfigured";
let lastServer: string | null = null;
const activeStatusTabs = new Set<number>();

// Keep any tab group expanded while a tab inside it waits for user approval.
keepGroupOpenWhile(waitingIn);

async function probeConnection(): Promise<{ server: string | null; connection: ConnectionState }> {
  const raw = await readStorageKey(SERVER_KEY);
  const server = typeof raw === "string" ? serverOrigin(raw) : null;
  lastServer = server;
  if (!server) {
    lastConnection = "unconfigured";
    return { server: null, connection: "unconfigured" };
  }
  const hasPerm = await chrome.permissions.contains({ origins: [originPattern(server)] }).catch(() => false);
  if (!hasPerm) {
    lastConnection = "permission-needed";
    return { server, connection: "permission-needed" };
  }
  try {
    const res = await fetch(`${server}/api/auth/get-session`, { credentials: "include" });
    if (!res.ok) {
      lastConnection = "signed-out";
      return { server, connection: "signed-out" };
    }
    const body = (await res.json().catch(() => null)) as { user?: unknown } | null;
    lastConnection = body?.user ? "connected" : "signed-out";
    return { server, connection: lastConnection };
  } catch {
    lastConnection = "offline";
    return { server, connection: "offline" };
  }
}

async function buildSnapshot(checkServer = false): Promise<WorkerSnapshot> {
  if (checkServer) await probeConnection();
  else if (lastServer === null) {
    const raw = await readStorageKey(SERVER_KEY);
    lastServer = typeof raw === "string" ? serverOrigin(raw) : null;
  }
  const settings = await loadSettings();
  const manifest = chrome.runtime.getManifest();
  return {
    version: manifest.version,
    extensionId: chrome.runtime.id,
    server: lastServer,
    connection: lastConnection,
    panelOpen: panelPorts.size > 0,
    agentAllowed,
    workingAgent,
    waitingApproval,
    attachedTabCount: attachedTabIds().length,
    agentTabCount: trackedCount(),
    annotating,
    settings,
  };
}

function broadcastSnapshot(checkServer = false) {
  void buildSnapshot(checkServer).then((snapshot) => {
    const message: ToStatusPage = { type: "snapshot", snapshot };
    for (const port of statusPorts) {
      try {
        port.postMessage(message);
      } catch {
        statusPorts.delete(port);
      }
    }
  });
}

function syncBadge() {
  void applyToolbarBadge({
    agentAllowed,
    workingAgent,
    waitingApproval,
    annotating,
  });
}

function broadcastToPanels(message: ToPanelPort) {
  for (const port of panelPorts) {
    try {
      port.postMessage(message);
    } catch {
      panelPorts.delete(port);
    }
  }
}

async function pushPageStatus(
  tabId: number,
  payload:
    | { mode: "working"; agentName: string; statusText?: string; stopText?: string }
    | { mode: "approval"; agentName: string; label: string; approveText: string; declineText: string }
    | { mode: "cursor"; x: number; y: number; label: string; press?: boolean }
    | { mode: "clear" },
) {
  if (payload.mode === "clear") {
    activeStatusTabs.delete(tabId);
    await chrome.tabs.sendMessage(tabId, { __talosPageStatus: 1, ...payload }).catch(() => undefined);
    return;
  }
  activeStatusTabs.add(tabId);
  const delivered = await chrome.tabs
    .sendMessage(tabId, { __talosPageStatus: 1, ...payload })
    .then(() => true)
    .catch(() => false);
  if (!delivered) {
    await chrome.scripting
      .executeScript({ target: { tabId }, files: ["page-status.js"], world: "ISOLATED" })
      .catch(() => undefined);
    await chrome.tabs.sendMessage(tabId, { __talosPageStatus: 1, ...payload }).catch(() => undefined);
  }
}

/**
 * Parar on one tab's notch: that tab let go and its panel told; every other tab's session goes on (doug-0079,
 * addendum 2026-12-11).
 */
async function stopTabByUser(tabId: number) {
  if (waitingIn(tabId)) void clearApprovalNotice(tabId);
  forgetTabInPanels(tabId);
  await detach(tabId);
  await ungroupLentTabs(tabId);
  await pushPageStatus(tabId, { mode: "clear" });
  broadcastToPanels({ type: "stop-requested", reason: "user", tabId });
  syncBadge();
  broadcastSnapshot(false);
}

/** Parar todos (the status page): every tab let go, every panel told. */
function stopAgentsByUser() {
  resetPanels();
  void detachAll();
  void ungroupLentTabs();
  void clearAllPageStatus();
  void clearApprovalNotice();
  broadcastToPanels({ type: "stop-requested", reason: "user" });
  syncBadge();
  broadcastSnapshot(false);
}

async function clearAllPageStatus() {
  const tabs = Array.from(activeStatusTabs);
  activeStatusTabs.clear();
  for (const tabId of tabs) {
    await chrome.tabs.sendMessage(tabId, { __talosPageStatus: 1, mode: "clear" }).catch(() => undefined);
  }
}

async function openOnboardingTab(query = "") {
  const base = chrome.runtime.getURL("onboarding.html");
  const existing = await chrome.tabs.query({ url: `${base}*` }).catch(() => []);
  const tab = existing[0];
  if (tab?.id !== undefined) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
    await chrome.tabs.update(tab.id, { active: true }).catch(() => undefined);
    return;
  }
  await chrome.tabs.create({ url: `${base}${query}` }).catch(() => undefined);
}

// ── Install & lifecycle listeners ────────────────────────────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(({ reason }) => {
  recordEvent("extension.installed", { reason });
  if (reason === "install") {
    void openOnboardingTab("?first-run");
  }
});

installDebuggerHubListeners();
installGroupingListeners();
installAgentWindowListeners();
installNoticeListeners();
installTabCleanupListeners(() => new Set(attachedTabIds()));
setTabCleanupChangeHandler(() => broadcastSnapshot(false));

onDetach((tabId, reason) => {
  void pushPageStatus(tabId, { mode: "clear" });
  if (reason === "canceled_by_user") {
    resetPanels();
    void clearAllPageStatus();
    void clearApprovalNotice();
    void notifyDebuggingBarCanceled();
    broadcastToPanels({ type: "stop-requested", reason: "debugging-bar" });
  }
  syncBadge();
  broadcastSnapshot(false);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  // What a panel kept for that tab (`panel.ts`: its opening, its session) goes with it.
  void chrome.storage.session.remove([`panelOpen:${tabId}`, `panelSession:${tabId}`]).catch(() => undefined);
  void tabSessions().then((all) => {
    const gone = all[tabId];
    if (!gone) return;
    void setTabSession(tabId, null);
    void forgetSessionColor(gone.key);
  });
  activeStatusTabs.delete(tabId);
  if (waitingIn(tabId)) void clearApprovalNotice(tabId);
  forgetTabInPanels(tabId);
  syncBadge();
  broadcastSnapshot(false);
});

// Re-apply toolbar badge & status pill after navigation inside an active tab.
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "complete") {
    // The tab's own panel says who works there (no one, when it went quiet); a tab no panel holds, the one at work.
    const own = [...panelStates.values()].find((p) => p.tabId === tabId);
    const here = own ? own.working : workingAgent;
    // A question on that page stays: the working notch would cover it.
    if (here && activeStatusTabs.has(tabId) && !waitingIn(tabId)) {
      void pushPageStatus(tabId, { mode: "working", agentName: here });
    }
    syncBadge();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  broadcastSnapshot(SERVER_KEY in changes);
});

// ── Port connections (Side Panel + Onboarding/Settings) ──────────────────────────────────────────────────────────────

function isOwnExtensionPort(port: chrome.runtime.Port): boolean {
  if (port.sender?.id && port.sender.id !== chrome.runtime.id) return false;
  if (port.sender?.url && !port.sender.url.startsWith(chrome.runtime.getURL(""))) return false;
  return true;
}

chrome.runtime.onConnect.addListener((port) => {
  if (!isOwnExtensionPort(port)) {
    port.disconnect();
    return;
  }

  if (port.name === STATUS_PORT) {
    statusPorts.add(port);
    void buildSnapshot(true).then((snapshot) => {
      try {
        port.postMessage({ type: "snapshot", snapshot } satisfies ToStatusPage);
      } catch {
        statusPorts.delete(port);
      }
    });
    port.onMessage.addListener((raw) => {
      const msg = raw as FromStatusPage;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "refresh") {
        broadcastSnapshot(true);
      } else if (msg.type === "close-agent-tabs") {
        void closeAllAgentTabs().then((count) => {
          try {
            port.postMessage({ type: "closed-agent-tabs", count } satisfies ToStatusPage);
          } catch {
            // ignore closed port
          }
          broadcastSnapshot(false);
        });
      } else if (msg.type === "stop-agents") {
        stopAgentsByUser();
      } else if (msg.type === "copy-diagnostics") {
        void buildSnapshot(false).then((snapshot) => {
          const report = formatDiagnosticsReport(snapshot, recentEvents());
          try {
            port.postMessage({ type: "diagnostics", report } satisfies ToStatusPage);
          } catch {
            // ignore closed port
          }
        });
      }
    });
    port.onDisconnect.addListener(() => {
      statusPorts.delete(port);
    });
    return;
  }

  if (port.name === AGENTS_PORT) {
    panelPorts.add(port);
    const mine: PanelState = {
      tabId: panelTabOf(port),
      allowed: false,
      working: null,
      waiting: null,
      annotating: null,
    };
    panelStates.set(port, mine);
    recordEvent("panel.connected");
    broadcastSnapshot(false);

    port.onMessage.addListener((raw) => {
      const msg = raw as FromPanelPort;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "agent-state") {
        const wasAllowed = mine.allowed;
        mine.allowed = msg.allowed;
        mine.working = msg.workingAgent;
        // A panel that just connected says "not allowed" before anything: nothing of it is on screen to clear.
        if (!mine.allowed && (wasAllowed || mine.waiting)) {
          const was = mine.waiting?.tabId;
          mine.waiting = null;
          // Only this panel's tab: another panel's agents keep their notch and their approval card.
          if (mine.tabId === null) {
            // A panel bound to no tab clears all only when it is the only one.
            if (panelStates.size === 1) {
              void clearAllPageStatus();
              void clearApprovalNotice();
            } else if (was !== undefined) void clearApprovalNotice(was);
          } else {
            if (activeStatusTabs.has(mine.tabId)) void pushPageStatus(mine.tabId, { mode: "clear" });
            void clearApprovalNotice(mine.tabId);
            if (was !== undefined && was !== mine.tabId) void clearApprovalNotice(was);
          }
        }
        sumPanels();
        syncBadge();
        broadcastSnapshot(false);
      } else if (msg.type === "approval-state") {
        const prevTab = mine.waiting?.tabId;
        mine.waiting = msg.waiting;
        sumPanels();
        if (mine.waiting) {
          void expandTabGroup(mine.waiting.tabId);
          void notifyApprovalNeeded(mine.waiting.tabId, mine.waiting.agentName, mine.waiting.label);
        } else if (prevTab !== undefined && !waitingIn(prevTab)) {
          void clearApprovalNotice(prevTab);
          void settleTabGroup(prevTab);
        }
        syncBadge();
        broadcastSnapshot(false);
      } else if (msg.type === "annotate-state") {
        mine.annotating = msg.tabId !== null ? { tabId: msg.tabId, count: msg.count } : null;
        sumPanels();
        syncBadge();
        broadcastSnapshot(false);
      }
    });

    port.onDisconnect.addListener(() => {
      panelPorts.delete(port);
      panelStates.delete(port);
      sumPanels();
      recordEvent("panel.disconnected");
      if (panelPorts.size === 0) {
        void detachAll();
        void ungroupLentTabs();
        void clearAllPageStatus();
        void clearApprovalNotice();
      } else if (mine.tabId !== null) {
        // That panel's tab is let go at once: no agent works a tab nobody watches (doug-0079). The others go on.
        const tabId = mine.tabId;
        void detach(tabId).then(() => ungroupLentTabs(tabId));
        if (activeStatusTabs.has(tabId)) void pushPageStatus(tabId, { mode: "clear" });
        if (!waitingIn(tabId)) void clearApprovalNotice(tabId);
      }
      syncBadge();
      broadcastSnapshot(false);
    });
  }
});

// ── Replies on X that call TALOS (docs/adr/doug-0148-x-replies.md) ─────────────────────────────────────────────────

/** The script on x.com runs only while the person allows the extension there (asked once, in the panel). */
async function syncXScript() {
  const allowed = await chrome.permissions.contains({ origins: [...X_ORIGINS] }).catch(() => false);
  const have = await chrome.scripting.getRegisteredContentScripts({ ids: [X_SCRIPT_ID] }).catch(() => []);
  if (allowed && have.length === 0) {
    await chrome.scripting
      .registerContentScripts([
        {
          id: X_SCRIPT_ID,
          matches: [...X_ORIGINS],
          js: ["x-replies.js"],
          runAt: "document_idle",
          persistAcrossSessions: true,
        },
      ])
      .catch(() => undefined);
  } else if (!allowed && have.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: [X_SCRIPT_ID] }).catch(() => undefined);
  }
}
void syncXScript();
chrome.permissions.onAdded.addListener(() => void syncXScript());
chrome.permissions.onRemoved.addListener(() => void syncXScript());

/** Where the panel keeps its workspace and its agent per workspace (`panel.ts`). */
const PANEL_PREFS_KEY = "panelPrefs";

/**
 * Sends a reply on X to the workspace's X agent: the workspace the panel shows first, else the first one that has it
 * set up. The person's DM with that agent gets their reply, the post quoted and its link, with the thread as the page
 * (outside content for the agent). Then the panel of that tab turns to that conversation.
 */
async function sendXReply(tabId: number, reply: XReply) {
  const raw = await readStorageKey(SERVER_KEY);
  const server = typeof raw === "string" ? serverOrigin(raw) : null;
  if (!server) return;
  const api = createApi(server);
  const stored = (await chrome.storage.local.get(PANEL_PREFS_KEY))[PANEL_PREFS_KEY];
  const prefs = (stored && typeof stored === "object" ? stored : {}) as {
    orgId?: string;
    agentId?: Record<string, string>;
  };
  const orgs = await myOrgs(api).catch(() => []);
  orgs.sort((a, b) => Number(b.id === prefs.orgId) - Number(a.id === prefs.orgId));
  for (const org of orgs) {
    const view = await api
      .get<{ agent: { id: string } | null }>(`/organizations/${org.id}/x-replies`)
      .catch(() => null);
    const agentId = view?.agent?.id;
    if (!agentId) continue;
    await chrome.storage.local.set({
      [PANEL_PREFS_KEY]: { ...prefs, orgId: org.id, agentId: { ...(prefs.agentId ?? {}), [org.id]: agentId } },
    });
    try {
      const channelId = await dmWith(api, org.id, agentId);
      await api.send("POST", `/organizations/${org.id}/channels/${channelId}/messages`, {
        body: xReplyBody(reply, chrome.i18n.getMessage("xLinkToPost")),
        clientId: crypto.randomUUID(),
        page: xReplyPage(reply),
      });
      recordEvent("x.replySent", { tabId });
      await chrome.storage.local.set({ [X_REPLY_KEY]: { tabId, orgId: org.id, agentId, at: Date.now() } });
    } catch (error) {
      recordEvent("x.replyFailed", { tabId, error: error instanceof Error ? error.message : String(error) });
      await chrome.storage.local.set({
        [X_REPLY_KEY]: { tabId, orgId: org.id, agentId, at: Date.now(), failed: true },
      });
    }
    return;
  }
  recordEvent("x.notSetUp", { tabId });
  await chrome.storage.local.set({ [X_REPLY_KEY]: { tabId, at: Date.now(), notSetUp: true } });
}

// ── RPC messages from Panel & in-page status card ────────────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((raw, sender, sendResponse) => {
  if (!raw || typeof raw !== "object") return;
  const msg = raw as Record<string, unknown>;

  // A reply on X that mentions TALOS, from the script on x.com (only there).
  if (msg.__talosXReply === 1) {
    const tabId = sender.tab?.id;
    const at = sender.tab?.url ?? sender.url ?? "";
    if (tabId === undefined || !/^https:\/\/(x|twitter)\.com\//.test(at)) return;
    const reply = cleanXReply(msg.reply);
    if (!reply) return;
    // At once, while the person's click still counts as theirs: Chrome opens a panel only in answer to a gesture.
    void chrome.sidePanel.setOptions({ tabId, path: `panel.html?tab=${tabId}`, enabled: true });
    void chrome.sidePanel.open({ tabId }).catch(() => undefined);
    void sendXReply(tabId, reply);
    return;
  }

  // Approval click coming from the in-page top-layer status card (only trusted clicks reach here).
  if (msg.__talosPageStatusReply === 1) {
    const tabId = sender.tab?.id;
    if (tabId === undefined) return;
    // Parar on the notch: only from a tab that shows it now.
    if (msg.stop === true) {
      if (!activeStatusTabs.has(tabId)) return;
      recordEvent("agents.pageStop", { tabId });
      void stopTabByUser(tabId);
      return;
    }
    if (!waitingIn(tabId)) return;
    const approved = msg.approved === true;
    recordEvent("approval.pageDecision", { tabId, approved });
    broadcastToPanels({ type: "approval-decision", tabId, approved });
    return;
  }

  // Only our own extension pages may invoke worker RPCs.
  if (sender.id && sender.id !== chrome.runtime.id) return;
  if (sender.url && !sender.url.startsWith(chrome.runtime.getURL(""))) return;

  if (msg.__talosWorkerRpc !== 1) return;

  const op = msg.op;
  const handle = async (): Promise<unknown> => {
    if (op === "attach") {
      const tabId = msg.tabId as number;
      await attach(tabId);
      await touchAgentTab(tabId);
      const agent = msg.agent as { id?: unknown; name?: unknown } | undefined;
      const session = msg.session as { key?: unknown; title?: unknown } | undefined;
      if (typeof agent?.id === "string" && typeof agent.name === "string") {
        await groupLentTab(
          tabId,
          { id: agent.id, name: agent.name },
          typeof session?.key === "string" && typeof session.title === "string" && session.title.trim()
            ? { key: session.key, title: session.title }
            : undefined,
        );
      }
      broadcastSnapshot(false);
      return { ok: true };
    }
    if (op === "session-color") {
      const tab = await chrome.tabs.get(msg.tabId as number).catch(() => undefined);
      if (!tab || typeof msg.key !== "string") return { ok: false, error: "no tab" };
      await noteTabKey(msg.tabId as number, msg.key);
      return { ok: true, color: await sessionColor(msg.key, tab.windowId) };
    }
    if (op === "session-rename") {
      const session = msg.session as { key?: unknown; title?: unknown } | undefined;
      if (typeof session?.key === "string" && typeof session.title === "string" && session.title.trim()) {
        await renameSessionGroup(msg.tabId as number, { key: session.key, title: session.title });
      }
      return { ok: true };
    }
    if (op === "session-set") {
      const tabId = msg.tabId as number;
      if (typeof tabId !== "number" || typeof msg.key !== "string") return { ok: false, error: "bad session" };
      await setTabSession(tabId, {
        key: msg.key,
        root: typeof msg.root === "string" ? msg.root : null,
        agentId: typeof msg.agentId === "string" ? msg.agentId : null,
        title: typeof msg.title === "string" ? msg.title.slice(0, 200) : "",
      });
      return { ok: true };
    }
    if (op === "sessions-open") {
      const all = await tabSessions();
      const sessions: { tabId: number; root: string | null; color: string }[] = [];
      for (const [id, s] of Object.entries(all)) {
        const tab = await chrome.tabs.get(Number(id)).catch(() => undefined);
        if (!tab || tab.windowId === undefined) continue;
        sessions.push({ tabId: Number(id), root: s.root, color: await sessionColor(s.key, tab.windowId) });
      }
      return { ok: true, sessions };
    }
    if (op === "focus-tab") {
      const tab = await chrome.tabs.update(msg.tabId as number, { active: true }).catch(() => undefined);
      if (tab?.windowId !== undefined)
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
      return { ok: !!tab };
    }
    if (op === "session-forget") {
      if (typeof msg.key === "string") await forgetSessionColor(msg.key);
      return { ok: true };
    }
    if (op === "detach") {
      const tabId = msg.tabId as number;
      await detach(tabId);
      await ungroupLentTabs(tabId);
      await pushPageStatus(tabId, { mode: "clear" });
      broadcastSnapshot(false);
      return { ok: true };
    }
    if (op === "detach-all") {
      await detachAll();
      await ungroupLentTabs();
      await clearAllPageStatus();
      broadcastSnapshot(false);
      return { ok: true };
    }
    if (op === "open-agent-tab") {
      const agent = msg.agent as { id: string; name: string };
      const panelWindowId = msg.windowId as number | undefined;
      const settings = await loadSettings();
      let targetWindowId = panelWindowId;
      let tabId: number | undefined;

      if (settings.agentTabWindow === "separate") {
        const win = await getOrCreateAgentWindow();
        targetWindowId = win.windowId;
        if (win.reusedBlankTabId !== undefined) {
          tabId = win.reusedBlankTabId;
        }
      }

      if (tabId === undefined) {
        const [active] = await chrome.tabs
          .query({ active: true, ...(targetWindowId !== undefined ? { windowId: targetWindowId } : {}) })
          .catch(() => []);
        const created = await chrome.tabs.create({
          url: "about:blank",
          windowId: targetWindowId,
          active: settings.agentTabWindow === "current",
          ...(active ? { index: active.index + 1 } : {}),
        });
        tabId = created.id;
      }
      if (tabId === undefined) throw new Error("Chrome could not open a tab");

      const tab = await chrome.tabs.get(tabId);
      const groupId = await groupAgentTab(tabId, tab.windowId, agent);
      await trackAgentTab(tabId, groupId);
      broadcastSnapshot(false);
      return { ok: true, tabId, windowId: tab.windowId };
    }
    if (op === "group-lent-tab") {
      const tabId = msg.tabId as number;
      const agent = msg.agent as { id: string; name: string };
      const tab = await chrome.tabs.get(tabId);
      await groupAgentTab(tabId, tab.windowId, agent);
      return { ok: true };
    }
    if (op === "page-status") {
      const tabId = msg.tabId as number;
      const payload = msg.payload as
        | { mode: "working"; agentName: string; statusText?: string; stopText?: string }
        | { mode: "approval"; agentName: string; label: string; approveText: string; declineText: string }
        | { mode: "cursor"; x: number; y: number; label: string; press?: boolean }
        | { mode: "clear" };
      await pushPageStatus(tabId, payload);
      return { ok: true };
    }
    if (op === "open-onboarding") {
      await openOnboardingTab();
      return { ok: true };
    }
    return { ok: false, error: "unknown rpc" };
  };

  void handle()
    .then((res) => sendResponse(res))
    .catch((error: unknown) =>
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }),
    );
  return true;
});
