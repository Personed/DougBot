import { afterEach, describe, expect, test } from "bun:test";
import { provideApi } from "../../electron/main/api";
import {
  chatUrlFor,
  HOLD_ACTIVATE_MS,
  hasActiveRunReceipt,
  installShortcuts,
  parseAgentStatus,
  parseAgents,
  parseMessages,
  resetPointer,
  SHORTCUT_POINT,
  SHORTCUT_QUICK,
  setShortcutsEnabled,
  shortcutsEnabled,
  stepHoldState,
  uninstallShortcuts,
} from "../../electron/main/pointer";
import {
  cropBoxFor,
  LINUX_HIT_SCRIPT,
  physicalRectToDip,
  rightAltDown,
  screenRefFromHit,
  WINDOWS_WORKER_SCRIPT,
} from "../../electron/main/screen-hit";
import { sitePathAllowed } from "../../electron/main/workspaces";
import { APP_EVENTS, APP_WINDOWS, WINDOW_COMMANDS } from "../../electron/shared/commands";
import { suggestAgentForScreen } from "../../src/pointer/suggest-agent";

afterEach(() => {
  resetPointer();
  provideApi(null);
});

describe("floating screen pointer", () => {
  test.skipIf(process.platform !== "linux" || !Bun.which("python3"))(
    "AT-SPI finds elements beyond the sibling scan limit and keeps a bounded fallback",
    () => {
      const fixture = `
import sys
from types import SimpleNamespace as Record
def element(name, width, children=()):
    node = Record(get_name=lambda: name, get_role_name=lambda: "label", get_process_id=lambda: 42,
        get_child_count=lambda: len(children), get_child_at_index=lambda index: children[index],
        get_text_iface=lambda: None, get_component_iface=lambda: node,
        get_extents=lambda coord: Record(x=0, y=0, width=width, height=60))
    return node
event = element("Review", 160)
calendar = element("Calendar", 640, [element("Day", 320)] + [None] * 100 + [event])
if sys.argv[4] == "point":
    calendar.get_accessible_at_point = lambda left, top, coord: event if (left, top) == (120, 25) else None
desktop = element("Desktop", 1024, [element("Agenda", 800, [calendar])])
sys.modules["gi"] = Record(require_version=lambda *args: None)
sys.modules["gi.repository"] = Record(Atspi=Record(get_desktop=lambda index: desktop, CoordType=Record(SCREEN=0)))
`;
      for (const [mode, label] of [
        ["point", "Review"],
        ["unsupported", "Day"],
      ] as const) {
        const result = Bun.spawnSync(["python3", "-I", "-c", fixture + LINUX_HIT_SCRIPT, "120", "25", "99", mode]);
        expect(result.exitCode).toBe(0);
        expect(JSON.parse(result.stdout.toString())).toMatchObject({ app: "Agenda", label });
      }
    },
  );

  test("cropBoxFor maps screen DIP rect onto retina display thumbnail and clamps cleanly", () => {
    const crop = cropBoxFor(
      { x: 100, y: 50, width: 200, height: 100 },
      { x: 0, y: 0, width: 1440, height: 900 },
      { width: 2880, height: 1800 },
    );
    expect(crop).toEqual({ x: 200, y: 100, width: 400, height: 200 });

    // Clamps out-of-bounds rect on a secondary monitor with negative x offset.
    const clamped = cropBoxFor(
      { x: -1600, y: -20, width: 400, height: 120 },
      { x: -1440, y: 0, width: 1440, height: 900 },
      { width: 1440, height: 900 },
    );
    expect(clamped).toEqual({ x: 0, y: 0, width: 400, height: 120 });
  });

  test("screenRefFromHit produces a clean ScreenRefInput payload", () => {
    const ref = screenRefFromHit({
      app: "  Slack  ",
      windowTitle: "#support · Acme Labs",
      role: "AXStaticText",
      label: "Jenny 9:21 AM",
      text: "where does this actually stand?",
      rect: { x: 12, y: 34, width: 300, height: 60 },
    });
    expect(ref).toEqual({
      app: "Slack",
      windowTitle: "#support · Acme Labs",
      role: "AXStaticText",
      label: "Jenny 9:21 AM",
      text: "where does this actually stand?",
      rect: { x: 12, y: 34, width: 300, height: 60 },
    });
  });

  test("parseAgents puts the right-hand agent first and skips archived agents", () => {
    const agents = parseAgents({
      agents: [
        { id: "11111111-1111-4111-8111-111111111111", name: "Junin", handle: "junin", isRightHand: false },
        { id: "22222222-2222-4222-8222-222222222222", name: "Doug", handle: "doug", isRightHand: true },
        {
          id: "33333333-3333-4333-8333-333333333333",
          name: "Old",
          handle: "old",
          archivedAt: "2026-01-01T00:00:00Z",
        },
      ],
    });
    expect(agents.map((a) => a.name)).toEqual(["Doug", "Junin"]);
  });

  test("parseMessages and parseAgentStatus parse server payloads cleanly", () => {
    const msgs = parseMessages(
      {
        messages: [
          {
            id: "m2",
            createdAt: "2026-12-11T18:00:05Z",
            author: { type: "agent", id: "a1", name: "Doug" },
            body: "Two things changed since last time.",
          },
          {
            id: "m1",
            createdAt: "2026-12-11T18:00:01Z",
            author: { type: "person", id: "u1", name: "Ana" },
            body: "what changed?",
            meta: { screen: { app: "Calendar", label: "Launch review" } },
          },
        ],
      },
      "2026-12-11T18:00:00Z",
    );
    expect(msgs.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(msgs[0]?.screen).toEqual({ app: "Calendar", label: "Launch review" });

    const status = parseAgentStatus(
      {
        agents: [{ agentId: "a1", presence: "busy", status: { by: "auto", text: "Digging around" } }],
      },
      "a1",
    );
    expect(status).toEqual({ working: true, statusText: "Digging around" });

    expect(
      hasActiveRunReceipt(
        {
          messages: [{ receipts: { handled: [{ agentId: "a1", status: "running" }] } }],
        },
        "a1",
      ),
    ).toBe(true);
    expect(
      hasActiveRunReceipt(
        {
          messages: [{ receipts: { handled: [{ agentId: "a1", status: "done" }] } }],
        },
        "a1",
      ),
    ).toBe(false);
  });

  test("physicalRectToDip scales Windows HiDPI coordinates back to DIPs cleanly", () => {
    expect(physicalRectToDip({ x: 300, y: 150, width: 600, height: 300 }, 1.5)).toEqual({
      x: 200,
      y: 100,
      width: 400,
      height: 200,
    });
    expect(WINDOWS_WORKER_SCRIPT).toContain("AutomationElement]::FromPoint");
    expect(WINDOWS_WORKER_SCRIPT).toContain("[Console]::In.ReadLine()");
  });

  test("Right Alt reads the held bit independently of the Windows UI Automation worker", () => {
    expect(WINDOWS_WORKER_SCRIPT).not.toContain("GetAsyncKeyState");
    expect(WINDOWS_WORKER_SCRIPT).not.toContain("-eq 'key'");
    const visible = { downSince: 1000, visible: true, openedByHold: true, locked: false };
    for (const state of [-32768, -32767, 0x8000]) {
      const pressed = rightAltDown((key) => (key === 0xa5 ? state : 0));
      expect(stepHoldState(pressed, 1500, visible)).toBeNull();
    }
    const released = rightAltDown(() => 1);
    expect(stepHoldState(released, 1500, visible)).toBe("hide");
    expect(rightAltDown((key) => (key === 0xa4 ? -32768 : 0))).toBe(false);
  });

  test("stepHoldState activates after HOLD_ACTIVATE_MS and closes on release unless locked", () => {
    expect(
      stepHoldState(true, 1000 + HOLD_ACTIVATE_MS - 10, {
        downSince: 1000,
        visible: false,
        openedByHold: false,
        locked: false,
      }),
    ).toBeNull();
    expect(
      stepHoldState(true, 1000 + HOLD_ACTIVATE_MS, {
        downSince: 1000,
        visible: false,
        openedByHold: false,
        locked: false,
      }),
    ).toBe("open");
    // Releasing without locking closes cleanly.
    expect(stepHoldState(false, 1500, { downSince: null, visible: true, openedByHold: true, locked: false })).toBe(
      "hide",
    );
    // Releasing AFTER locking a selection keeps the composer open!
    expect(stepHoldState(false, 1500, { downSince: null, visible: true, openedByHold: true, locked: true })).toBeNull();
  });

  test("chatUrlFor only accepts known servers, valid IDs, and safe org paths", () => {
    const ok = chatUrlFor(["https://talos.app"], "https://talos.app", "org-1234", "agent-5678", null);
    expect(ok?.href).toBe("https://talos.app/org/org-1234/dm/agent/agent-5678");

    const issue = chatUrlFor(
      ["https://talos.app"],
      "https://talos.app",
      "org-1234",
      "agent-5678",
      null,
      "/org/org-1234/issues/42",
    );
    expect(issue?.href).toBe("https://talos.app/org/org-1234/issues/42");

    // Rejects cross-org or query injection custom paths (falls back to DM URL).
    const crossOrg = chatUrlFor(
      ["https://talos.app"],
      "https://talos.app",
      "org-1234",
      "agent-5678",
      null,
      "/org/other-org/issues/99",
    );
    expect(crossOrg?.href).toBe("https://talos.app/org/org-1234/dm/agent/agent-5678");

    expect(chatUrlFor(["https://talos.app"], "https://evil.example", "org-1234", "agent-5678", null)).toBeNull();
  });

  test("sitePathAllowed permits pointer DM, messages, agent-status, and issues routes only", () => {
    expect(sitePathAllowed("POST", "/api/app/organizations/org-1234/dms")).toBe(true);
    expect(sitePathAllowed("POST", "/api/app/organizations/org-1234/issues")).toBe(true);
    expect(sitePathAllowed("GET", "/api/app/organizations/org-1234/channels/ch-5678/messages")).toBe(true);
    expect(sitePathAllowed("GET", "/api/app/organizations/org-1234/agent-status")).toBe(true);
    expect(sitePathAllowed("DELETE", "/api/app/organizations/org-1234/dms")).toBe(false);
    expect(sitePathAllowed("DELETE", "/api/app/organizations/org-1234/issues")).toBe(false);
  });

  test("suggestAgentForScreen picks the right specialist for code and creative apps", () => {
    const team = [
      { id: "a-doug", name: "Doug", handle: "doug", isRightHand: true },
      { id: "a-junin", name: "Junin", handle: "junin", isRightHand: false },
      { id: "a-chess", name: "Chess", handle: "chess", isRightHand: false },
    ];
    const codePick = suggestAgentForScreen(team, {
      app: "VS Code",
      windowTitle: "pointer.ts",
      text: "TypeError: cannot read property",
      rect: { x: 0, y: 0, width: 100, height: 100 },
    });
    expect(codePick?.agent.id).toBe("a-junin");

    const designPick = suggestAgentForScreen(team, {
      app: "Figma",
      windowTitle: "Campanha Reels",
      rect: { x: 0, y: 0, width: 100, height: 100 },
    });
    expect(designPick?.agent.id).toBe("a-chess");

    const generalPick = suggestAgentForScreen(team, {
      app: "Calendar",
      windowTitle: "December 2026",
      rect: { x: 0, y: 0, width: 100, height: 100 },
    });
    expect(generalPick).toBeNull();
  });

  test("IPC security tables include pointer window and commands", () => {
    expect(APP_WINDOWS).toContain("pointer");
    expect(WINDOW_COMMANDS.pointer).toContain("pointer_hit");
    expect(WINDOW_COMMANDS.pointer).toContain("pointer_ask");
    expect(WINDOW_COMMANDS.pointer).toContain("pointer_transcribe");
    expect(WINDOW_COMMANDS.pointer).toContain("pointer_handoff_notch");
    expect(WINDOW_COMMANDS.pointer).toContain("pointer_paste_reply");
    expect(WINDOW_COMMANDS.pointer).toContain("pointer_create_task");
    expect(WINDOW_COMMANDS.pointer).toContain("pointer_poll");
    expect(APP_EVENTS).toContain("pointer://open");
  });

  test("installShortcuts registers Alt+Space and Alt+Shift+Space and uninstalls cleanly", () => {
    const registered: string[] = [];
    const unregistered: string[] = [];
    provideApi({
      globalShortcut: {
        register: (accel: string) => {
          registered.push(accel);
          return true;
        },
        unregister: (accel: string) => {
          unregistered.push(accel);
        },
      } as unknown as Electron.GlobalShortcut,
    });

    installShortcuts();
    expect(shortcutsEnabled()).toBe(true);
    expect(registered).toEqual([SHORTCUT_QUICK, SHORTCUT_POINT]);

    setShortcutsEnabled(false);
    expect(shortcutsEnabled()).toBe(false);
    expect(unregistered).toEqual([SHORTCUT_QUICK, SHORTCUT_POINT]);

    uninstallShortcuts();
  });
});
