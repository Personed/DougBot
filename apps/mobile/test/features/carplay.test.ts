import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALES } from "@talos/i18n/locale";
import { createCallAudio } from "../../src/features/call/logic";
import { type CarAgent, type CarCall, CarController, type CarDeps } from "../../src/features/carplay/controller";
import { CAR_FACES } from "../../src/features/carplay/faces";
import {
  CAR_APPROVAL_LINE,
  CAR_GIVE_UP_MS,
  CAR_IDLE_MS,
  CAR_INTERRUPTED_MS,
  CAR_NOTICES,
  CAR_RULES,
  CAR_STATES,
  CAR_WORKING_IDLE_MS,
  carAgents,
  carEnded,
  carIdle,
  carNotice,
  carRetries,
  carState,
  newApprovals,
} from "../../src/features/carplay/logic";
import type { CarEvent, CarNative, CarStatus } from "../../src/features/carplay/native";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../../src/features/i18n/keys.pt-BR";

/** The app in the car (docs/adr/doug-0130-carplay-voice.md). */

const APP = join(import.meta.dir, "../..");

describe("the rules", () => {
  const live = { phase: "live", micOn: true, working: false, caption: null, level: 0 };

  test("one state at a time, and never more than Apple's template takes", () => {
    expect(CAR_STATES.length).toBeLessThanOrEqual(5);
    expect(carState({ ...live, phase: "connecting" })).toBe("connecting");
    expect(carState(live)).toBe("listening");
    expect(carState({ ...live, working: true })).toBe("thinking");
    expect(carState({ ...live, working: true, caption: { who: "agent" }, level: 0.5 })).toBe("speaking");
    expect(carState({ ...live, micOn: false })).toBe("muted");
  });

  test("each failure says its own thing", () => {
    expect(carNotice({ status: 401 })).toBe("signedOut");
    expect(carNotice({ status: 400, code: "live_voice.no_credits" })).toBe("noCredits");
    expect(carNotice({ status: 400, code: "live_voice.month_limit" })).toBe("noCredits");
    for (const code of ["off", "update_app", "key_invalid"])
      expect(carNotice({ status: 400, code: `live_voice.${code}` })).toBe("voiceOff");
    expect(carNotice({ status: 404 })).toBe("noAgent");
    expect(carNotice(new TypeError("Network request failed"))).toBe("offline");
    expect(carNotice({ status: 500 })).toBe("failed");
    expect(carEnded("connection_lost")).toBe("offline");
    expect(carEnded(null)).toBe("ended");
  });

  test("what needs the phone offers no button to try in the car", () => {
    for (const n of ["signedOut", "noMic", "voiceOff", "noCredits"] as const) expect(carRetries(n)).toBe(false);
    expect(carRetries("offline")).toBe(true);
  });

  test("the list fits the car, the agent talked to first", () => {
    const list = Array.from({ length: 30 }, (_, i) => ({ id: `a${i}` }));
    expect(carAgents(list, "a20", 500)).toHaveLength(12);
    expect(carAgents(list, "a20", 500)[0]?.id).toBe("a20");
    expect(carAgents(list, null, 4)).toHaveLength(4);
  });

  test("silence ends it, later while the agent works", () => {
    expect(carIdle(0, false, CAR_IDLE_MS + 1)).toBe(true);
    expect(carIdle(0, true, CAR_IDLE_MS + 1)).toBe(false);
    expect(carIdle(0, true, CAR_WORKING_IDLE_MS + 1)).toBe(true);
  });

  test("only this agent's new pending requests", () => {
    const list = [
      { id: "1", agentId: "a", status: "pending" },
      { id: "2", agentId: "b", status: "pending" },
      { id: "3", agentId: "a", status: "approved" },
    ];
    expect(newApprovals(list, "a", new Set()).map((a) => a.id)).toEqual(["1"]);
    expect(newApprovals(list, "a", new Set(["1"]))).toEqual([]);
  });

  test("in the car the sound keeps the system's route: no speaker forced, no proximity, the phone's screen left alone", () => {
    const log: string[] = [];
    const audio = createCallAudio({
      start: () => log.push("start"),
      stop: () => log.push("stop"),
      setKeepScreenOn: (on) => log.push(`screen:${on}`),
      setForceSpeakerphoneOn: (f) => log.push(`speaker:${f}`),
      startProximitySensor: () => log.push("prox:on"),
      stopProximitySensor: () => log.push("prox:off"),
    });
    audio.start("car");
    expect(log).toEqual(["start", "screen:false", "speaker:null", "prox:off"]);
  });
});

// ── The conversation ────────────────────────────────────────────────────────────

const A: CarAgent = { orgId: "o", id: "a", name: "Doug" };
const B: CarAgent = { orgId: "o", id: "b", name: "Rosa" };

function callOf() {
  let state: ReturnType<CarCall["getState"]> = {
    phase: "connecting",
    error: null,
    micOn: true,
    working: false,
    closedBy: null,
    caption: null,
    level: 0,
  };
  const subs = new Set<() => void>();
  const log: string[] = [];
  const set = (patch: Partial<typeof state>) => {
    state = { ...state, ...patch };
    for (const fn of subs) fn();
  };
  return {
    log,
    set,
    start: async () => {
      log.push("start");
      set({ phase: "live" });
    },
    stop: async () => void log.push("stop"),
    subscribe: (fn: () => void) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    getState: () => state,
    setMic: (on: boolean) => {
      log.push(`mic:${on}`);
      set({ micOn: on });
    },
    tell: (text: string) => void log.push(`tell:${text}`),
  };
}

function setup(over: Partial<CarDeps> = {}, status: Partial<CarStatus> = {}) {
  const shown: string[] = [];
  const calls: { agent: CarAgent; rules: string; call: ReturnType<typeof callOf> }[] = [];
  let send: (e: CarEvent) => void = () => {};
  const native: CarNative = {
    status: async () => ({ connected: true, active: false, mic: "granted", maxItems: 100, ...status }),
    showVoice: async (v) => {
      shown.push(`voice:${v.states[0]?.titles[0]}`);
      return true;
    },
    setState: (id) => void shown.push(`state:${id}`),
    showNotice: async (v) => {
      shown.push(`notice:${v.titles[0]}${v.talk ? "+talk" : ""}`);
      return true;
    },
    showAgents: async (v) => {
      shown.push(`agents:${v.items.map((i) => i.name).join(",")}`);
      return true;
    },
    onEvent: (listener) => {
      send = listener;
    },
  };
  const deps: CarDeps = {
    native,
    agents: async () => ({ agents: [A, B], chosen: A }),
    call: async (agent, rules) => {
      const call = callOf();
      calls.push({ agent, rules, call });
      return call;
    },
    approvals: async () => [],
    busy: () => false,
    t: (key) => key,
    now: () => Date.now(),
    ...over,
  };
  const car = new CarController(deps);
  return { car, shown, calls, send: (e: CarEvent) => send(e) };
}

/** Lets what is already resolved run. */
const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const pass = async (ms: number) => {
  for (let left = ms; left > 0; left -= 500) {
    jest.advanceTimersByTime(Math.min(500, left));
    await settle();
  }
};

describe("the conversation", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  async function talking(over: Partial<CarDeps> = {}) {
    const t = setup(over);
    await t.car.start();
    t.send({ type: "active" });
    await settle();
    const first = t.calls[0];
    if (!first) throw new Error("no call");
    return { ...t, call: first.call, first };
  }

  test("plugging the car in starts nothing: only coming to its screen does", async () => {
    const t = setup();
    await t.car.start();
    await settle();
    expect(t.shown).toEqual([]);
    expect(t.calls).toHaveLength(0);
  });

  test("it opens on the voice, the screen before the microphone, with the chosen agent and the driving rules", async () => {
    const t = await talking();
    expect(t.shown[0]).toBe("voice:calling");
    expect(t.shown[1]).toBe("voice:calling");
    expect(t.first.agent).toEqual(A);
    expect(t.first.rules).toBe(CAR_RULES);
    expect(t.call.log).toEqual(["start"]);
    await pass(1000);
    expect(t.shown.at(-1)).toBe("state:listening");
  });

  test("the car opened the app while it was starting", async () => {
    const t = setup({}, { active: true });
    await t.car.start();
    await settle();
    expect(t.calls).toHaveLength(1);
  });

  test("leaving its screen or pulling the cable closes the microphone at once", async () => {
    for (const type of ["background", "disconnect"] as const) {
      const t = await talking();
      t.send({ type });
      expect(t.call.log.at(-1)).toBe("stop");
      await pass(5000);
      expect(t.calls).toHaveLength(1);
    }
  });

  test("a call that opens after the screen was left never starts", async () => {
    let give: (c: CarCall) => void = () => {};
    const t = setup({ call: () => new Promise((done) => (give = done)) });
    await t.car.start();
    t.send({ type: "active" });
    await settle();
    t.send({ type: "background" });
    const late = callOf();
    give(late);
    await settle();
    expect(late.log).toEqual([]);
  });

  test("mute, end and talk again", async () => {
    const t = await talking();
    t.send({ type: "mute" });
    expect(t.call.getState().micOn).toBe(false);
    await pass(1000);
    expect(t.shown.at(-1)).toBe("state:muted");
    t.send({ type: "end" });
    await settle();
    expect(t.call.log.at(-1)).toBe("stop");
    expect(t.shown.at(-1)).toBe("notice:notice.ended+talk");
    t.send({ type: "talk" });
    await settle();
    expect(t.calls).toHaveLength(2);
  });

  test("a phone call or Siri silences it, and it goes on as it was", async () => {
    const t = await talking();
    t.send({ type: "interrupted" });
    expect(t.call.getState().micOn).toBe(false);
    // The button does nothing while the audio is someone else's.
    t.send({ type: "mute" });
    expect(t.call.getState().micOn).toBe(false);
    t.send({ type: "resumed", resume: true });
    expect(t.call.getState().micOn).toBe(true);
    expect(t.call.log).not.toContain("stop");
  });

  test("an interruption that takes long, or is not given back, ends it", async () => {
    const long = await talking();
    long.send({ type: "interrupted" });
    await pass(CAR_INTERRUPTED_MS + 500);
    expect(long.call.log.at(-1)).toBe("stop");
    expect(long.shown.at(-1)).toBe("notice:notice.paused+talk");
    const kept = await talking();
    kept.send({ type: "interrupted" });
    kept.send({ type: "resumed", resume: false });
    expect(kept.call.log.at(-1)).toBe("stop");
  });

  test("muted before the interruption, muted after it", async () => {
    const t = await talking();
    t.send({ type: "mute" });
    t.send({ type: "interrupted" });
    t.send({ type: "resumed", resume: true });
    expect(t.call.getState().micOn).toBe(false);
  });

  test("the network gone, the voice failing: said, with a way to try again", async () => {
    const lost = await talking();
    lost.call.set({ closedBy: "connection_lost" });
    lost.call.set({ phase: "ended" });
    await settle();
    expect(lost.shown.at(-1)).toBe("notice:notice.offline+talk");
    const failed = await talking();
    failed.call.set({ phase: "failed", error: { status: 400, code: "live_voice.no_credits" } });
    await settle();
    expect(failed.shown.at(-1)).toBe("notice:notice.noCredits");
  });

  test("nobody signed in, no microphone, a call on the phone, no agent: said, the microphone never opens", async () => {
    const cases: [Partial<CarDeps>, Partial<CarStatus>, string][] = [
      [{ agents: async () => "signedOut" }, {}, "notice:notice.signedOut"],
      [{}, { mic: "undetermined" }, "notice:notice.noMic"],
      [{}, { mic: "denied" }, "notice:notice.noMic"],
      [{ busy: () => true }, {}, "notice:notice.busy+talk"],
      [{ agents: async () => ({ agents: [], chosen: null }) }, {}, "notice:notice.noAgent+talk"],
    ];
    for (const [over, status, notice] of cases) {
      const t = setup(over, status);
      await t.car.start();
      t.send({ type: "active" });
      await settle();
      expect(t.shown.at(-1)).toBe(notice);
      expect(t.calls).toHaveLength(0);
    }
  });

  test("a server that doesn't answer", async () => {
    const t = setup({ agents: () => new Promise(() => {}) });
    await t.car.start();
    t.send({ type: "active" });
    await settle();
    await pass(CAR_GIVE_UP_MS + 500);
    expect(t.shown.at(-1)).toBe("notice:notice.offline+talk");
  });

  test("another agent: the conversation ends before the list, and the choice lasts until the cable", async () => {
    const t = await talking();
    t.send({ type: "agents" });
    await settle();
    expect(t.call.log.at(-1)).toBe("stop");
    expect(t.shown.at(-1)).toBe("agents:Doug,Rosa");
    // Back with nobody chosen: ready, and nothing opened by itself.
    t.send({ type: "agentsClosed" });
    await settle();
    expect(t.shown.at(-1)).toBe("notice:notice.ended+talk");
    expect(t.calls).toHaveLength(1);
    t.send({ type: "agents" });
    await settle();
    t.send({ type: "agent", id: "b" });
    await settle();
    expect(t.calls.at(-1)?.agent).toEqual(B);
    t.send({ type: "background" });
    t.send({ type: "active" });
    await settle();
    expect(t.calls.at(-1)?.agent).toEqual(B);
    t.send({ type: "disconnect" });
    t.send({ type: "active" });
    await settle();
    expect(t.calls.at(-1)?.agent).toEqual(A);
  });

  test("silence ends it: the car's audio is not held", async () => {
    const t = await talking();
    await pass(CAR_IDLE_MS + 2000);
    expect(t.call.log.at(-1)).toBe("stop");
    expect(t.shown.at(-1)).toBe("notice:notice.ended+talk");
  });

  test("an approval is told by voice, once, and nothing in the car decides it", async () => {
    let list = [{ id: "old", agentId: "a", status: "pending" as const }];
    const t = await talking({ approvals: async () => list });
    await pass(1000);
    t.call.set({ working: true });
    list = [...list, { id: "new", agentId: "a", status: "pending" as const }];
    await pass(12_000);
    expect(t.call.log.filter((l) => l === `tell:${CAR_APPROVAL_LINE}`)).toHaveLength(1);
    const sources = ["controller", "start", "logic", "native"].map((f) =>
      readFileSync(join(APP, `src/features/carplay/${f}.ts`), "utf8"),
    );
    expect(sources.join("\n")).not.toMatch(/approvals\.(approve|decide|refuse|decideMany)/);
  });
});

// ── The switch ──────────────────────────────────────────────────────────────────

const { withCarScene, ENTITLEMENT, ROLE, SOURCES, WORDS } = require("../../plugins/with-carplay") as {
  withCarScene: (plist: Record<string, unknown>) => Record<string, { [key: string]: unknown }>;
  ENTITLEMENT: string;
  ROLE: string;
  SOURCES: string[];
  WORDS: string;
};

describe("TALOS_CARPLAY", () => {
  const config = (value: string | undefined) => {
    const env = { ...process.env };
    delete env.TALOS_CARPLAY;
    if (value !== undefined) env.TALOS_CARPLAY = value;
    const out = Bun.spawnSync({
      cmd: ["bun", "-e", "const c=require('./app.config.ts').default;console.log(JSON.stringify(c({config:{}})))"],
      cwd: APP,
      env,
    });
    return out.stdout.toString();
  };

  test("off (or anything but 1): the config is the one of before, with no word of it", () => {
    const off = config(undefined);
    expect(off).toContain('"slug":"talos"');
    expect(off.toLowerCase()).not.toContain("carplay");
    for (const value of ["0", "", "true"]) expect(config(value)).toBe(off);
  });

  test("on, the only difference is the plugin", () => {
    const off = JSON.parse(config(undefined));
    const on = JSON.parse(config("1"));
    expect(on.plugins.filter((p: unknown) => p === "./plugins/with-carplay")).toHaveLength(1);
    on.plugins = on.plugins.filter((p: unknown) => p !== "./plugins/with-carplay");
    expect(on).toEqual(off);
  });

  test("the native side is in no pod: nothing of it is found without the plugin", () => {
    expect(existsSync(join(APP, "modules/carplay"))).toBe(false);
    for (const file of SOURCES) expect(file.startsWith("plugins/carplay/")).toBe(true);
    for (const file of SOURCES) expect(existsSync(join(APP, file))).toBe(true);
  });

  test("the car's scene beside the phone's, which stays as it was", () => {
    const phone = [{ UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate" }];
    const plist = {
      A: 1,
      UIApplicationSceneManifest: {
        UIApplicationSupportsMultipleScenes: false,
        UISceneConfigurations: { UIWindowSceneSessionRoleApplication: phone },
      },
    };
    const before = JSON.stringify(plist);
    const out = withCarScene(plist);
    expect(JSON.stringify(plist)).toBe(before);
    const scenes = out.UIApplicationSceneManifest?.UISceneConfigurations as Record<string, unknown[]>;
    expect(scenes.UIWindowSceneSessionRoleApplication).toEqual(phone);
    expect(scenes[ROLE]).toHaveLength(1);
    expect(ENTITLEMENT).toBe("com.apple.developer.carplay-voice-based-conversation");
  });

  // Apple's guide: a message may tell a condition, never ask to pick up or manipulate the iPhone.
  test("no word on the car's screen sends the driver to the phone", () => {
    const words = JSON.parse(readFileSync(join(APP, WORDS), "utf8")) as Record<string, { locked: string }>;
    const said = [
      ...Object.values(featureKeysEn.carplay.notice),
      ...Object.values(featureKeysPtBR.carplay.notice),
      words.en?.locked ?? "",
      words["pt-BR"]?.locked ?? "",
    ];
    for (const line of said)
      expect(line).not.toMatch(/\b(unlock|open|allow|sign in|log in|pick up|desbloque|abra|entre|libere|pegue)\w*/i);
  });

  test("the Doug in every state, within Apple's numbers, his frames in the app", () => {
    const { faces, FACES } = require("../../plugins/with-carplay") as {
      faces: (root: string) => string[];
      FACES: string;
    };
    const files = faces(APP);
    for (const id of [...CAR_STATES, "notice"] as const) {
      const face = CAR_FACES[id];
      expect(face.seconds).toBeGreaterThanOrEqual(0.3);
      expect(face.seconds).toBeLessThanOrEqual(5);
      for (let i = 0; i < face.frames.length; i++) expect(files).toContain(`${FACES}/doug-car-${id}-${i}@2x.png`);
      expect(files).not.toContain(`${FACES}/doug-car-${id}-${face.frames.length}@2x.png`);
    }
    // Light enough to carry: 150 points at twice, a few frames each.
    const bytes = files.reduce((n, f) => n + Bun.file(join(APP, f)).size, 0);
    expect(bytes).toBeLessThan(2_000_000);
  });

  test("words in every language", () => {
    const words = JSON.parse(readFileSync(join(APP, WORDS), "utf8")) as Record<string, { locked: string }>;
    expect(Object.keys(words).sort()).toEqual(
      LOCALES.filter((l) => l.ready)
        .map((l) => l.code as string)
        .sort(),
    );
    expect(Object.keys(featureKeysEn.carplay.state).sort()).toEqual([...CAR_STATES].sort());
    expect(Object.keys(featureKeysEn.carplay.notice).sort()).toEqual([...CAR_NOTICES].sort());
  });
});
