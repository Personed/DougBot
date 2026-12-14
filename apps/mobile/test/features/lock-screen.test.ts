import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FACE_LOOKS,
  faceFile,
  faceLookOf,
  liveColor,
  liveStaleAt,
  nativeState,
  readPresses,
  startsLiveActivity,
} from "../../src/features/live-activity/logic";
import {
  blockPressOf,
  categoryActions,
  isBlockCategory,
  pressClientId,
  readPushActions,
  sameButtons,
} from "../../src/features/push/block-actions";

/** The lock screen (docs/adr/doug-0021-lock-screen.md): a live block's buttons, and the Live Activity. */

const APP = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(APP, path), "utf8");

describe("a live block's buttons on a notification", () => {
  const BUTTONS = [
    { id: "block:2.0", title: "Confirmar", background: true },
    { id: "open", title: "Abrir" },
  ];

  test("the buttons a push brings, as Android (JSON) or the iPhone (a list) hands them, checked", () => {
    expect(readPushActions(JSON.stringify(BUTTONS))).toEqual(BUTTONS);
    expect(readPushActions(BUTTONS)).toEqual(BUTTONS);
    expect(readPushActions("not json")).toEqual([]);
    expect(readPushActions([{ id: "bad id!", title: "x" }, { id: "open", title: " " }, null])).toEqual([]);
  });

  test("one that answers alone asks for the phone unlocked and leaves the app closed; Abrir opens it", () => {
    expect(categoryActions(BUTTONS)).toEqual([
      {
        identifier: "block:2.0",
        buttonTitle: "Confirmar",
        options: { opensAppToForeground: false, isAuthenticationRequired: true },
      },
      {
        identifier: "open",
        buttonTitle: "Abrir",
        options: { opensAppToForeground: true, isAuthenticationRequired: false },
      },
    ]);
    expect(sameButtons(categoryActions(BUTTONS), BUTTONS)).toBe(true);
    expect(sameButtons(undefined, BUTTONS)).toBe(false);
    expect(isBlockCategory("doug.block.0a1b2c3d")).toBe(true);
    expect(isBlockCategory("device.in_use")).toBe(false);
  });

  test("a press names the workspace, the block, its version and the button; anything else is no press", () => {
    const data = { orgId: "o", blockId: "b", blockVersion: "2", notificationId: "n" };
    expect(blockPressOf(data, "block:2.0")).toEqual({ orgId: "o", blockId: "b", version: 2, key: "2.0" });
    expect(blockPressOf(data, "open")).toBeNull();
    expect(blockPressOf({ ...data, blockVersion: "x" }, "block:2.0")).toBeNull();
    expect(blockPressOf({ orgId: "o" }, "block:2.0")).toBeNull();
    expect(pressClientId("0190f1c4-2a5b-7c3d-8e9f-0a1b2c3d4e5f", "2.0")).toBe(
      "p:0190f1c4-2a5b-7c3d-8e9f-0a1b2c3d4e5f:2.0",
    );
    expect(pressClientId("n".repeat(80), "k").length).toBe(64);
  });
});

describe("the Live Activity", () => {
  test("work sent to an agent on an iPhone starts one; a steered message or a GIF alone doesn't", () => {
    const sent = { os: "ios", toAgent: true, steered: false, mediaAlone: false };
    expect(startsLiveActivity(sent)).toBe(true);
    expect(startsLiveActivity({ ...sent, os: "android" })).toBe(false);
    expect(startsLiveActivity({ ...sent, toAgent: false })).toBe(false);
    expect(startsLiveActivity({ ...sent, steered: true })).toBe(false);
    expect(startsLiveActivity({ ...sent, mediaAlone: true })).toBe(false);
    expect(liveColor("#EC4899")).toBe("#ec4899");
    expect(liveColor("rgb(1,2,3)")).toBe("#d97706");
  });

  test("the widget's attributes are the module's, and its state is the server's, field for field", () => {
    const widget = read("targets/live-activity/DougActivityAttributes.swift");
    expect(read("modules/live-activity/ios/DougActivityAttributes.swift")).toBe(widget);
    const state = widget.slice(widget.indexOf("struct ContentState"), widget.indexOf("public init("));
    const fields = [...state.matchAll(/public var (\w+):/g)].map((m) => m[1]);
    const server = read("../../packages/engine/src/live-activities.ts");
    const live = server.slice(server.indexOf("export interface LiveState"), server.indexOf("const OPEN ="));
    expect(fields).toEqual([...live.matchAll(/^ {2}(\w+): /gm)].map((m) => m[1]));
    // The module's record reads every field, and the app hands every field over.
    const module = read("modules/live-activity/ios/LiveActivityModule.swift");
    for (const field of fields) expect(module).toContain(`@Field var ${field}:`);
    const sample = {
      phase: "work" as const,
      agentId: "a",
      agentName: "Sony",
      role: "Vídeo",
      color: "#22D3EE",
      line: "Cortando o vídeo da Aurora",
      detail: "",
      stepsDone: 2,
      steps: 4,
      stepLine: "3 de 4 · legendas",
      since: 1,
      open: 1,
      faces: ["a"],
      answers: [],
      questionId: "",
      channelId: "c",
      threadId: "",
      stale: "Abra o app para ver como está",
    };
    expect(Object.keys(nativeState(sample))).toEqual(fields);
    expect(nativeState(sample).color).toBe("#22d3ee");
  });

  test("the faces the app leaves are the ones the widget reads, one per look and theme", () => {
    expect(faceLookOf("work")).toBe("trabalhando");
    expect(faceLookOf("queued")).toBe("trabalhando");
    expect(faceLookOf("wait")).toBe("pedindo");
    expect(faceLookOf("done")).toBe("terminou");
    expect(faceLookOf("failed")).toBe("ok");
    const id = "0190f1c4-2a5b-7c3d-8e9f-0a1b2c3d4e5f";
    expect(faceFile(id, "pedindo", true)).toBe(`${id}-pedindo-dark.png`);
    expect(faceFile(id.toUpperCase(), "ok", false)).toBe(`${id}-ok-light.png`);
    expect(faceFile("../x", "ok", true)).toBeNull();
    const look = read("targets/live-activity/DougLook.swift");
    expect(look).toContain('"\\(agentId.lowercased())-\\(look)-\\(dark ? "dark" : "light").png"');
    for (const kind of FACE_LOOKS) expect(look).toContain(`"${kind}"`);
  });

  test("updated by the app: out of date in 5 minutes alone, 15 where the server pushes too", () => {
    expect(liveStaleAt(0, false)).toBe(5 * 60_000);
    expect(liveStaleAt(0, true)).toBe(15 * 60_000);
  });

  test("a press on the lock screen: checked before it answers anything; the app and the intent share its keys", () => {
    const q = "0190f1c4-2a5b-7c3d-8e9f-0a1b2c3d4e5f";
    const press = { id: "p1", orgId: q, questionId: q, answer: "Vai a 1" };
    expect(readPresses(JSON.stringify([press]))).toEqual([press]);
    expect(readPresses([press, { ...press, questionId: "x/y" }, { ...press, answer: " " }, null])).toEqual([press]);
    expect(readPresses("not json")).toEqual([]);
    const intents = read("targets/live-activity/DougLiveIntents.swift");
    const module = read("modules/live-activity/ios/LiveActivityModule.swift");
    for (const key of ["doug.live.presses", "doug.live.pressed", "doug.live.press"]) {
      expect(intents).toContain(`"${key}"`);
      expect(module).toContain(`"${key}"`);
    }
    // Whoever holds a locked phone can't answer as its owner: the system asks for them first.
    expect(intents).toContain("authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication");
  });

  test("the extensions are signed apart from the app, and share the app's group", () => {
    const live = require(join(APP, "targets/live-activity/expo-target.config.js"))({
      ios: { bundleIdentifier: "app.talos" },
    });
    expect(live).toMatchObject({ type: "widget", name: "DougLive", bundleIdentifier: ".live" });
    expect(live.entitlements["com.apple.security.application-groups"]).toEqual(["group.app.talos"]);
    const notice = require(join(APP, "targets/notification-service/expo-target.config.js"))();
    expect(notice).toMatchObject({ type: "notification-service", name: "DougNotice" });
    // The extension registers only block categories, with the prefix the server names them by.
    expect(read("targets/notification-service/NotificationService.swift")).toContain('"doug.block."');
    expect(read("../../packages/engine/src/push-actions.ts")).toContain('"doug.block."');
  });

  test("live activities offer a watchOS Smart Stack card when running on watchOS 11+ / iOS 18+", () => {
    const look = read("targets/live-activity/DougLook.swift");
    expect(look).toContain("supplementalActivityFamilies([.small])");
    const live = read("targets/live-activity/DougLiveActivity.swift");
    expect(live).toContain(".watchSmartStack()");
    expect(live).toContain("@Environment(\\.activityFamily)");
    expect(live).toContain("WatchLiveCard");
    const call = read("targets/live-activity/DougCallActivity.swift");
    expect(call).toContain(".watchSmartStack()");
    expect(call).toContain("@Environment(\\.activityFamily)");
    expect(call).toContain("WatchCallCard");
  });
});
