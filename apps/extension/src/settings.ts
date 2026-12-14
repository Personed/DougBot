/**
 * Extension settings, defaults, parsers, and worker <-> UI port message types.
 * All settings live in `chrome.storage.local` so every surface (service worker, side panel,
 * settings page, onboarding page) stays live-synced via `chrome.storage.onChanged`.
 */

export const SERVER_KEY = "server";
export const AGENT_MODE_KEY = "agentMode";
export const AGENT_WINDOW_KEY = "agentTabWindow";
export const AGENT_GROUPING_KEY = "agentGrouping";
export const AGENT_GROUP_COLLAPSE_KEY = "agentGroupCollapse";
export const AGENT_IDLE_CLOSE_KEY = "agentIdleCloseMinutes";
export const AGENT_MUTE_TABS_KEY = "agentMuteTabs";
export const AGENT_NOTIFY_HANDOFF_KEY = "agentNotifyHandoff";

export const STATUS_PORT = "talos-status";
export const AGENTS_PORT = "agents";

export type AgentMode = "approve" | "auto";
export type AgentTabWindow = "current" | "separate";
export type AgentGrouping = "shared" | "agent" | "none";
export type AgentGroupCollapse = "auto" | "off";
export type AgentIdleCloseMinutes = 0 | 10 | 30 | 60;
export type ToggleSetting = "on" | "off";

export interface ExtensionSettings {
  agentMode: AgentMode;
  agentTabWindow: AgentTabWindow;
  agentGrouping: AgentGrouping;
  agentGroupCollapse: AgentGroupCollapse;
  agentIdleCloseMinutes: AgentIdleCloseMinutes;
  agentMuteTabs: ToggleSetting;
  agentNotifyHandoff: ToggleSetting;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  agentMode: "auto",
  agentTabWindow: "current",
  agentGrouping: "shared",
  agentGroupCollapse: "auto",
  agentIdleCloseMinutes: 30,
  agentMuteTabs: "on",
  agentNotifyHandoff: "off",
};

export function parseAgentMode(value: unknown): AgentMode {
  return value === "approve" ? "approve" : "auto";
}

export function parseAgentTabWindow(value: unknown): AgentTabWindow {
  return value === "separate" ? "separate" : "current";
}

export function parseAgentGrouping(value: unknown): AgentGrouping {
  if (value === "agent" || value === "none") return value;
  return "shared";
}

export function parseAgentGroupCollapse(value: unknown): AgentGroupCollapse {
  return value === "off" ? "off" : "auto";
}

export function parseAgentIdleClose(value: unknown): AgentIdleCloseMinutes {
  if (value === 0 || value === 10 || value === 30 || value === 60) return value;
  return DEFAULT_SETTINGS.agentIdleCloseMinutes;
}

export function parseToggle(value: unknown, fallback: ToggleSetting): ToggleSetting {
  if (value === "on" || value === "off") return value;
  return fallback;
}

export function parseSettings(raw: Record<string, unknown>): ExtensionSettings {
  return {
    agentMode: parseAgentMode(raw[AGENT_MODE_KEY]),
    agentTabWindow: parseAgentTabWindow(raw[AGENT_WINDOW_KEY]),
    agentGrouping: parseAgentGrouping(raw[AGENT_GROUPING_KEY]),
    agentGroupCollapse: parseAgentGroupCollapse(raw[AGENT_GROUP_COLLAPSE_KEY]),
    agentIdleCloseMinutes: parseAgentIdleClose(raw[AGENT_IDLE_CLOSE_KEY]),
    agentMuteTabs: parseToggle(raw[AGENT_MUTE_TABS_KEY], DEFAULT_SETTINGS.agentMuteTabs),
    agentNotifyHandoff: parseToggle(raw[AGENT_NOTIFY_HANDOFF_KEY], DEFAULT_SETTINGS.agentNotifyHandoff),
  };
}

export async function readStorageKey(key: string): Promise<unknown> {
  try {
    const raw = await chrome.storage.local.get(key);
    return raw[key];
  } catch {
    return undefined;
  }
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const raw = await chrome.storage.local
    .get([
      AGENT_MODE_KEY,
      AGENT_WINDOW_KEY,
      AGENT_GROUPING_KEY,
      AGENT_GROUP_COLLAPSE_KEY,
      AGENT_IDLE_CLOSE_KEY,
      AGENT_MUTE_TABS_KEY,
      AGENT_NOTIFY_HANDOFF_KEY,
    ])
    .catch((): Record<string, unknown> => ({}));
  return parseSettings(raw);
}

export type ConnectionState = "unconfigured" | "permission-needed" | "offline" | "signed-out" | "connected";

export interface DiagnosticEvent {
  at: string;
  event: string;
  detail?: Record<string, unknown>;
}

export interface WorkerSnapshot {
  version: string;
  extensionId: string;
  server: string | null;
  connection: ConnectionState;
  panelOpen: boolean;
  agentAllowed: boolean;
  workingAgent: string | null;
  waitingApproval: { agentName: string; label: string; tabId: number } | null;
  attachedTabCount: number;
  agentTabCount: number;
  annotating: { tabId: number; count: number } | null;
  settings: ExtensionSettings;
}

/** Messages sent from UI pages (Settings / Onboarding) to the service worker over `STATUS_PORT`. */
export type FromStatusPage =
  | { type: "refresh" }
  | { type: "close-agent-tabs" }
  | { type: "stop-agents" }
  | { type: "copy-diagnostics" };

/** Messages pushed from the service worker to UI pages over `STATUS_PORT`. */
export type ToStatusPage =
  | { type: "snapshot"; snapshot: WorkerSnapshot }
  | { type: "closed-agent-tabs"; count: number }
  | { type: "diagnostics"; report: string };

/** Messages sent from the side panel to the service worker over `AGENTS_PORT`. */
export type FromPanelPort =
  | { type: "sync-attached"; tabs: number[] }
  | { type: "agent-state"; allowed: boolean; workingAgent: string | null }
  | {
      type: "approval-state";
      waiting: { agentName: string; label: string; tabId: number } | null;
    }
  | { type: "annotate-state"; tabId: number | null; count: number };

/** Messages pushed from the service worker to the side panel over `AGENTS_PORT`. */
export type ToPanelPort =
  /** `tabId`: Parar on that tab's notch stops only the session working there (doug-0079, addendum 2026-12-11). */
  | { type: "stop-requested"; reason: "user" | "debugging-bar"; tabId?: number }
  | { type: "approval-decision"; tabId: number; approved: boolean };

/** Formats a shared or per-agent tab group title with optional live tab count. */
/** The tab group's name on the tab strip: "Doug", as one word the eye finds; per agent, that agent's name. */
export function formatGroupTitle(mode: AgentGrouping, agentName: string | null, _tabCount: number): string {
  if (mode === "agent" && agentName) return agentName;
  return "Doug";
}

/** Formats a plain-text diagnostics report safe to paste into a bug report (no cookies, tokens, or page content). */
export function formatDiagnosticsReport(snapshot: WorkerSnapshot, events: DiagnosticEvent[]): string {
  const lines = [
    `TALOS Extension v${snapshot.version}`,
    `Extension ID: ${snapshot.extensionId}`,
    `Server: ${snapshot.server ?? "(not configured)"}`,
    `Connection: ${snapshot.connection}`,
    `Panel open: ${snapshot.panelOpen ? "yes" : "no"}`,
    `Agents allowed: ${snapshot.agentAllowed ? "yes" : "no"}`,
    `Working agent: ${snapshot.workingAgent ?? "none"}`,
    `Attached tabs: ${snapshot.attachedTabCount}`,
    `Agent-opened tabs: ${snapshot.agentTabCount}`,
    `Annotating: ${snapshot.annotating ? `tab ${snapshot.annotating.tabId} (${snapshot.annotating.count} pins)` : "no"}`,
    `Settings: ${JSON.stringify(snapshot.settings)}`,
    "",
    `Recent events (${events.length}):`,
    ...events.map((e) => {
      const detail = e.detail && Object.keys(e.detail).length > 0 ? ` ${JSON.stringify(e.detail)}` : "";
      return `  ${e.at}  ${e.event}${detail}`;
    }),
  ];
  return lines.join("\n");
}
