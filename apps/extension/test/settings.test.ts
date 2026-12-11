import { describe, expect, it } from "bun:test";
import {
  AGENT_GROUP_COLLAPSE_KEY,
  AGENT_GROUPING_KEY,
  AGENT_IDLE_CLOSE_KEY,
  AGENT_MODE_KEY,
  AGENT_MUTE_TABS_KEY,
  AGENT_NOTIFY_HANDOFF_KEY,
  AGENT_WINDOW_KEY,
  DEFAULT_SETTINGS,
  formatDiagnosticsReport,
  formatGroupTitle,
  parseAgentGroupCollapse,
  parseAgentGrouping,
  parseAgentIdleClose,
  parseAgentMode,
  parseAgentTabWindow,
  parseSettings,
  parseToggle,
  type WorkerSnapshot,
} from "../src/settings";

describe("extension settings parsers", () => {
  it("falls back to safe defaults on missing or invalid values", () => {
    expect(parseSettings({})).toEqual(DEFAULT_SETTINGS);
    expect(parseAgentMode("bogus")).toBe("auto");
    expect(parseAgentMode("approve")).toBe("approve");
    expect(parseAgentTabWindow("popup")).toBe("current");
    expect(parseAgentGrouping("invalid")).toBe("shared");
    expect(parseAgentGroupCollapse("always")).toBe("auto");
    expect(parseAgentIdleClose(42)).toBe(30);
    expect(parseToggle(undefined, "on")).toBe("on");
    expect(parseToggle("invalid", "off")).toBe("off");
  });

  it("parses every supported option cleanly", () => {
    const parsed = parseSettings({
      [AGENT_MODE_KEY]: "auto",
      [AGENT_WINDOW_KEY]: "separate",
      [AGENT_GROUPING_KEY]: "agent",
      [AGENT_GROUP_COLLAPSE_KEY]: "off",
      [AGENT_IDLE_CLOSE_KEY]: 60,
      [AGENT_MUTE_TABS_KEY]: "off",
      [AGENT_NOTIFY_HANDOFF_KEY]: "on",
    });
    expect(parsed).toEqual({
      agentMode: "auto",
      agentTabWindow: "separate",
      agentGrouping: "agent",
      agentGroupCollapse: "off",
      agentIdleCloseMinutes: 60,
      agentMuteTabs: "off",
      agentNotifyHandoff: "on",
    });
    expect(parseAgentIdleClose(0)).toBe(0);
    expect(parseAgentIdleClose(10)).toBe(10);
    expect(parseAgentGrouping("none")).toBe("none");
  });
});

describe("formatGroupTitle", () => {
  it("formats shared and per-agent group labels", () => {
    expect(formatGroupTitle("shared", "Ana", 1)).toBe("Doug");
    expect(formatGroupTitle("shared", "Ana", 3)).toBe("Doug");
    expect(formatGroupTitle("agent", "Ana", 1)).toBe("Ana");
    expect(formatGroupTitle("agent", null, 2)).toBe("Doug");
  });
});

describe("formatDiagnosticsReport", () => {
  it("includes version, connection, counts, settings and recent events without secrets", () => {
    const snapshot: WorkerSnapshot = {
      version: "0.1.0",
      extensionId: "abcdefghijklmnop",
      server: "https://talos.app",
      connection: "connected",
      panelOpen: true,
      agentAllowed: true,
      workingAgent: "Ana",
      waitingApproval: null,
      attachedTabCount: 1,
      agentTabCount: 2,
      annotating: { tabId: 7, count: 3 },
      settings: DEFAULT_SETTINGS,
    };
    const text = formatDiagnosticsReport(snapshot, [
      { at: "2026-11-30T00:00:00.000Z", event: "panel.connected" },
      { at: "2026-11-30T00:01:00.000Z", event: "debugger.attached", detail: { tabId: 7 } },
    ]);
    expect(text).toContain("TALOS Extension v0.1.0");
    expect(text).toContain("Server: https://talos.app");
    expect(text).toContain("Connection: connected");
    expect(text).toContain("Annotating: tab 7 (3 pins)");
    expect(text).toContain("panel.connected");
    expect(text).toContain('"tabId":7');
  });
});
