import { describe, expect, test } from "bun:test";
import type { AgentScope } from "@talos/adapters/machine-protocol";
import { observeSnapshot } from "@talos/engine";
import {
  formatMacLook,
  type MacDesktopHelper,
  MacDesktopManager,
  type MacDesktopSession,
  type MacLookRaw,
} from "../../runner/mac-desktop";

const ALICE: AgentScope = { id: "agent-alice", handle: "doug", name: "Doug" };
const BOB: AgentScope = { id: "agent-bob", handle: "dev", name: "Dev" };

function sampleLook(extraNodes: MacLookRaw["nodes"] = []): MacLookRaw {
  return {
    app: "Notes",
    title: "Meeting Notes",
    screen: { width: 1440, height: 900 },
    nodes: [
      { role: "AXWindow", name: "Meeting Notes", depth: 0 },
      {
        role: "AXButton",
        name: "New Note",
        depth: 1,
        enabled: true,
        bounds: { x: 100, y: 40, width: 80, height: 30 },
      },
      {
        role: "AXTextArea",
        name: "Body",
        value: "Hello team",
        depth: 1,
        focused: true,
        bounds: { x: 200, y: 120, width: 600, height: 400 },
      },
      ...extraNodes,
    ],
  };
}

function fakeHelper(opts: { idleSec?: () => number; look?: () => MacLookRaw } = {}) {
  const actions: Record<string, unknown>[] = [];
  let closed = false;
  const helper: MacDesktopHelper = {
    async check() {
      return { accessibility: true, screen: true, screenSize: { width: 1440, height: 900 } };
    },
    async idleSeconds() {
      return opts.idleSec ? opts.idleSec() : 100;
    },
    async look() {
      return opts.look ? opts.look() : sampleLook();
    },
    async act(cmd) {
      actions.push(cmd);
    },
    async capture(region) {
      return {
        data: Buffer.from("fake-jpg").toString("base64"),
        width: region?.width ?? 1440,
        height: region?.height ?? 900,
      };
    },
    async apps() {
      return [
        { id: "Notes", name: "Notes" },
        { id: "Safari", name: "Safari" },
      ];
    },
    close() {
      closed = true;
    },
  };
  return { helper, actions, isClosed: () => closed };
}

describe("MacDesktopManager", () => {
  test("formatMacLook emits [ref=eN] lines parsed cleanly by observeSnapshot", () => {
    let n = 0;
    const { reply, boxes } = formatMacLook(sampleLook(), () => `e${++n}`);
    expect(reply.address).toBe("desktop://notes/main");
    expect(reply.title).toBe("Meeting Notes");
    expect(reply.snapshot).toContain('- button "New Note" [ref=e1]');
    expect(reply.snapshot).toContain('- textbox "Body" [ref=e2] (focused): Hello team');
    expect(boxes.get("e1")).toEqual({ role: "button", name: "New Note", x: 100, y: 40, width: 80, height: 30 });

    const observed = observeSnapshot({
      text: reply.snapshot,
      url: reply.address,
      title: reply.title,
      refs: reply.refs,
    });
    expect(observed.elements.find((e) => e.ref === "e1")).toMatchObject({ role: "button", name: "New Note" });
    expect(observed.elements.find((e) => e.ref === "e2")).toMatchObject({ role: "textbox", name: "Body" });
  });

  test("look, act (ref center click), capture, apps, and single-controller lock (desktop_busy)", async () => {
    let now = 10_000;
    const sessions: (MacDesktopSession | null)[] = [];
    const fake = fakeHelper({ idleSec: () => 100 });
    const mgr = new MacDesktopManager({
      platform: "darwin",
      helper: fake.helper,
      now: () => now,
      onSessionChange: (s) => sessions.push(s),
    });

    expect(mgr.info()).toEqual({ available: true });
    const look = await mgr.look(ALICE);
    expect(look.refs.e1?.name).toBe("New Note");
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.agentId).toBe(ALICE.id);

    // Competing agent is refused with desktop_busy.
    await expect(mgr.look(BOB)).rejects.toMatchObject({ code: "desktop_busy" });

    // Clicking e1 hits the center of (100, 40, 80x30) => (140, 55).
    now += 1000;
    const acted = await mgr.act(ALICE, { kind: "click", at: { ref: "e1" } }, true);
    expect(fake.actions).toEqual([{ kind: "click", x: 140, y: 55 }]);
    expect(acted.look?.address).toBe("desktop://notes/main");

    // Capture & apps work for active session holder.
    const shot = await mgr.capture(ALICE);
    expect(shot.width).toBe(1440);
    expect(shot.height).toBe(900);
    expect(shot.screen).toEqual({ width: 1440, height: 900 });
    expect(shot.region).toBeNull();
    expect((await mgr.apps(ALICE)).apps.map((a) => a.name)).toEqual(["Notes", "Safari"]);

    mgr.stopAll();
    expect(fake.isClosed()).toBe(true);
    expect(mgr.activeSession).toBeNull();
  });

  test("pauses immediately with user_interrupted on physical input", async () => {
    let now = 20_000;
    let hidIdle = 50;
    const fake = fakeHelper({ idleSec: () => hidIdle });
    const mgr = new MacDesktopManager({
      platform: "darwin",
      helper: fake.helper,
      now: () => now,
    });

    await mgr.look(ALICE);
    // First action succeeds and sets lastInputAt = 20_000.
    await mgr.act(ALICE, { kind: "click", at: { ref: "e1" } }, false);

    // 2 seconds later, physical HID idle is 0.2s (< 2.0s elapsed) -> human touched mouse/keyboard!
    now += 2_000;
    hidIdle = 0.2;
    await expect(mgr.act(ALICE, { kind: "press", key: "Enter" }, false)).rejects.toMatchObject({
      code: "user_interrupted",
    });
    expect(mgr.activeSession).toBeNull();
  });

  test("Notch stopSession() immediately stops session and interrupts subsequent act()", async () => {
    const events: (MacDesktopSession | null)[] = [];
    const fake = fakeHelper();
    const mgr = new MacDesktopManager({
      platform: "darwin",
      helper: fake.helper,
      onSessionChange: (s) => events.push(s),
    });

    await mgr.look(ALICE);
    expect(mgr.activeSession?.active).toBe(true);

    expect(mgr.stopSession()).toBe(true);
    expect(mgr.activeSession).toBeNull();
    expect(events.at(-1)).toBeNull();

    // Next act() is immediately interrupted even before helper runs.
    await expect(mgr.act(ALICE, { kind: "press", key: "a" }, false)).rejects.toMatchObject({
      code: "user_interrupted",
    });
    expect(fake.actions).toHaveLength(0);
  });

  test("refuses session-ending UI targets and lock/shutdown shortcuts", async () => {
    const fake = fakeHelper({
      look: () =>
        sampleLook([
          {
            role: "AXMenuItem",
            name: "Shut Down…",
            depth: 1,
            bounds: { x: 10, y: 10, width: 100, height: 20 },
          },
          {
            role: "AXMenuItem",
            name: "Bloquear Tela",
            depth: 1,
            bounds: { x: 10, y: 40, width: 100, height: 20 },
          },
        ]),
    });
    const mgr = new MacDesktopManager({ platform: "darwin", helper: fake.helper });
    const look = await mgr.look(ALICE);
    const shutdownRef = Object.entries(look.refs).find(([, v]) => v.name.startsWith("Shut Down"))?.[0];
    const lockRef = Object.entries(look.refs).find(([, v]) => v.name === "Bloquear Tela")?.[0];
    expect(shutdownRef).toBeDefined();
    expect(lockRef).toBeDefined();

    await expect(mgr.act(ALICE, { kind: "click", at: { ref: shutdownRef as string } }, false)).rejects.toMatchObject({
      code: "not_allowed",
    });
    await expect(mgr.act(ALICE, { kind: "click", at: { ref: lockRef as string } }, false)).rejects.toMatchObject({
      code: "not_allowed",
    });
    await expect(mgr.act(ALICE, { kind: "press", key: "ctrl+cmd+q" }, false)).rejects.toMatchObject({
      code: "not_allowed",
    });
    expect(fake.actions).toHaveLength(0);
  });

  test("reports unavailable cleanly on non-darwin", async () => {
    const mgr = new MacDesktopManager({ platform: "linux" });
    expect(mgr.info().available).toBe(false);
    await expect(mgr.look(ALICE)).rejects.toMatchObject({ code: "desktop_unavailable" });
  });
});
