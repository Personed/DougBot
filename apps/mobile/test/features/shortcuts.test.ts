import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALES } from "@talos/i18n/locale";
import appConfig from "../../app.config";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../../src/features/i18n/keys.pt-BR";
import { CURTAIN, curtainExit } from "../../src/features/launch/curtain";
import {
  cachedDm,
  DEFAULT_TALK,
  keptAgent,
  pressWhileDictating,
  TALK_AGENTS_MAX,
  TALK_WAIT_MS,
  type TalkAgent,
  talkAgentsFrom,
  talkBlock,
  talkConfig,
  talkFromUrl,
  talkGoal,
  talkPlan,
  talkReady,
  talkSettingsFrom,
  talkUrl,
  withWorkspaceAgents,
} from "../../src/features/shortcuts/logic";
import {
  dropTalk,
  onTalkPress,
  pressTalk,
  talkHref,
  trustTalk,
  waitingTalk,
} from "../../src/features/shortcuts/pending";
import {
  DICTATION_WAIT_MS,
  dictatingNow,
  holdDictation,
  requestDictation,
  sendDictation,
  takeDictation,
} from "../../src/features/voice/dictation-request";

/** "Falar com o agente" from outside the app (docs/adr/doug-0126-talk-from-the-button.md). */

const P = "https://talos.app";
const agent = (id: string, orgId = "o1", place = P): TalkAgent => ({ place, orgId, id, name: id, workspace: orgId });
const HERE = { place: P, orgId: "o1", orgIds: ["o1", "o2"] };

describe("the link", () => {
  test("every part is optional, and both of the app's schemes are taken", () => {
    expect(talkFromUrl("talos://talk")).toEqual({ ask: {}, proof: null });
    expect(talkFromUrl("talos:///talk?mode=dictate")).toEqual({ ask: { mode: "dictate" }, proof: null });
    expect(talkFromUrl("agenteschat://talk?org=o1&agent=a1&mode=voice")).toEqual({
      ask: { org: "o1", agent: "a1", mode: "voice" },
      proof: null,
    });
    expect(talkFromUrl(talkUrl({ org: "o1", agent: "a1", mode: "voice" }))?.ask).toEqual({
      org: "o1",
      agent: "a1",
      mode: "voice",
    });
  });

  test("what is malformed is left out, and another address is no press", () => {
    expect(talkFromUrl("talos://talk?org=..%2F..&agent=a%20b&mode=listen&k=short")).toEqual({ ask: {}, proof: null });
    expect(talkFromUrl("talos://talkative")).toBeNull();
    expect(talkFromUrl("https://talos.app/talk?mode=voice")).toBeNull();
    expect(talkFromUrl("talos://chat/c1")).toBeNull();
  });

  test("only a proof of the right shape is carried to the phone's check", () => {
    const k = "a".repeat(32);
    expect(talkFromUrl(`talos://talk?k=${k}`)?.proof).toBe(k);
    expect(talkFromUrl(`talos://talk?k=${"a".repeat(200)}`)?.proof).toBeNull();
    // A link can't say that it is trusted, nor which account's place it is about.
    expect(talkFromUrl("talos://talk?trusted=1&place=x")).toEqual({ ask: {}, proof: null });
  });
});

describe("a press", () => {
  afterEach(() => dropTalk());

  test("waits for a sign-in, then is over", () => {
    const p = pressTalk({ mode: "voice" }, true, 1000);
    expect(talkHref(p)).toBe(`/talk?n=${p.id}`);
    expect(waitingTalk(1000 + TALK_WAIT_MS)?.id).toBe(p.id);
    expect(waitingTalk(1001 + TALK_WAIT_MS)).toBeNull();
  });

  test("an untrusted one becomes the person's only by its own tap", () => {
    const first = pressTalk({}, false);
    const second = pressTalk({}, false);
    trustTalk(first.id);
    expect(waitingTalk()?.trusted).toBe(false);
    trustTalk(second.id);
    expect(waitingTalk()?.trusted).toBe(true);
    dropTalk(first.id);
    expect(waitingTalk()).not.toBeNull();
  });

  test("is heard once per press", () => {
    let heard = 0;
    const off = onTalkPress(() => heard++);
    pressTalk({}, true);
    off();
    pressTalk({}, true);
    expect(heard).toBe(1);
  });
});

describe("where a press goes", () => {
  const goal = (
    ask: Parameters<typeof talkGoal>[0],
    over: Partial<Parameters<typeof talkGoal>[1]> = {},
    known: TalkAgent[] = [],
  ) => talkGoal(ask, { ...DEFAULT_TALK, ...over }, HERE, known, [P, "https://other"]);

  test("with nothing named, the choice in Atalhos, else the right hand here", () => {
    expect(goal({})).toEqual({ place: P, orgId: "o1", agentId: null, mode: "voice" });
    expect(goal({}, { agent: agent("a2", "o2"), mode: "dictate" })).toEqual({
      place: P,
      orgId: "o2",
      agentId: "a2",
      mode: "dictate",
    });
    expect(goal({ mode: "dictate" })).toMatchObject({ mode: "dictate" });
  });

  test("what the button names wins over the choice", () => {
    expect(goal({ org: "o2" }, { agent: agent("a1") })).toEqual({
      place: P,
      orgId: "o2",
      agentId: null,
      mode: "voice",
    });
    expect(goal({ agent: "a9" }, { agent: agent("a1") }, [agent("a9", "o2")])).toMatchObject({
      orgId: "o2",
      agentId: "a9",
    });
    expect(goal({ agent: "a9" })).toMatchObject({ orgId: "o1", agentId: "a9" });
  });

  test("another account on this phone is opened; one it isn't in is said", () => {
    expect(goal({ org: "o7" }, {}, [agent("a1", "o7", "https://other")])).toMatchObject({ place: "https://other" });
    expect(goal({ org: "o7" })).toBe("gone");
    expect(goal({}, { agent: agent("a1", "o7", "https://left") })).toBe("gone");
    expect(goal({ org: "o7", agent: "a1", place: "https://left" })).toBe("gone");
  });

  test("off says so", () => expect(goal({}, { enabled: false })).toBe("off"));
});

describe("what is in the way", () => {
  const ok = { mode: "voice", agent: "ok", voice: "ok", dictation: true, mic: "granted" } as const;
  test("each case, in the order a person can solve it", () => {
    expect(talkBlock(ok)).toBeNull();
    expect(talkBlock({ ...ok, agent: "gone", mic: "blocked" })).toBe("agent-gone");
    expect(talkBlock({ ...ok, agent: "locked" })).toBe("agent-locked");
    expect(talkBlock({ ...ok, voice: "off" })).toBe("voice-off");
    expect(talkBlock({ ...ok, mode: "dictate", voice: "off" })).toBeNull();
    expect(talkBlock({ ...ok, mode: "dictate", dictation: false })).toBe("dictate-off");
    expect(talkBlock({ ...ok, mic: "blocked" })).toBe("mic-blocked");
    // Never asked yet, or a server that doesn't say: the next step asks or answers.
    expect(talkBlock({ ...ok, mic: "ask", voice: null })).toBeNull();
  });
});

/** The Action Button's dictation (docs/adr/doug-0155-iphone-action-button-dictation.md). */
describe("a dictation press", () => {
  const known = { here: true, agents: true, settings: true, voice: true, allowed: true } as const;
  test("waits for neither live voice nor a call", () => {
    expect(talkReady({ ...known, mode: "dictate", voice: false })).toBe(true);
    expect(talkReady({ ...known, mode: "dictate", allowed: false })).toBe(false);
    expect(talkReady({ ...known, mode: "voice", voice: false })).toBe(false);
    expect(talkReady({ ...known, mode: "voice", allowed: false })).toBe(true);
    expect(talkReady({ ...known, mode: "dictate", here: false })).toBe(false);
    expect(talkReady({ ...known, mode: "dictate", settings: false })).toBe(false);
  });

  const ok = { mode: "dictate", agent: "ok", voice: null, dictation: true, allowed: true, mic: "granted" } as const;
  test("says an allowance used up before the conversation opens", () => {
    expect(talkPlan(ok)).toEqual({ mode: "dictate", block: null });
    expect(talkPlan({ ...ok, allowed: false })).toEqual({ mode: "dictate", block: "dictate-limit" });
    // Unknown (an older server, a failed read): the conversation's microphone checks again.
    expect(talkPlan({ ...ok, allowed: null }).block).toBeNull();
    // What a person solves first still comes first.
    expect(talkPlan({ ...ok, allowed: false, agent: "locked" }).block).toBe("agent-locked");
    expect(talkPlan({ ...ok, allowed: false, dictation: false }).block).toBe("dictate-off");
  });

  test("a voice press records instead where the call can't start", () => {
    const voice = { ...ok, mode: "voice" } as const;
    expect(talkPlan({ ...voice, voice: "ok" })).toEqual({ mode: "voice", block: null });
    expect(talkPlan({ ...voice, voice: "off" })).toEqual({ mode: "dictate", block: null });
    expect(talkPlan({ ...voice, voice: "off", allowed: false })).toEqual({ mode: "dictate", block: "dictate-limit" });
    // Voice messages off or unknown too: said, with its ways out.
    expect(talkPlan({ ...voice, voice: "off", dictation: false })).toEqual({ mode: "voice", block: "voice-off" });
    expect(talkPlan({ ...voice, voice: "off", dictation: null })).toEqual({ mode: "voice", block: "voice-off" });
    // The default press stays voice: the fallback is the plan's, never a changed choice.
    expect(DEFAULT_TALK.mode).toBe("voice");
  });

  test("opens the DM the phone already has, with no round trip", () => {
    const dms = [
      { channelId: "c-person", with: { type: "person", id: "a1" } },
      { channelId: "c-a1", with: { type: "agent", id: "a1" } },
    ];
    expect(cachedDm(dms, "a1")).toBe("c-a1");
    expect(cachedDm(dms, "a2")).toBeNull();
    expect(cachedDm(undefined, "a1")).toBeNull();
  });

  test("pressed again while recording sends it; another agent's sends it and starts there", () => {
    const now = { channelId: "c1", agentId: "a1" };
    const press = { mode: "dictate", agentId: null, trusted: true } as const;
    expect(pressWhileDictating(null, press)).toBe("start");
    expect(pressWhileDictating(now, press)).toBe("send");
    expect(pressWhileDictating(now, { ...press, agentId: "a1" })).toBe("send");
    expect(pressWhileDictating(now, { ...press, agentId: "a2" })).toBe("send-then-start");
    expect(pressWhileDictating({ ...now, agentId: null }, { ...press, agentId: "a2" })).toBe("send");
    // A call, or a link nobody vouches for, never ends a take.
    expect(pressWhileDictating(now, { ...press, mode: "voice" })).toBe("start");
    expect(pressWhileDictating(now, { ...press, trusted: false })).toBe("start");
  });

  test("the take recording now is sent once, and forgotten when it ends", async () => {
    expect(sendDictation()).toBe(false);
    let sent = 0;
    const end = holdDictation("c1", "a1", () => {
      sent++;
      return Promise.resolve(true);
    });
    expect(dictatingNow()).toEqual({ channelId: "c1", agentId: "a1" });
    const done = sendDictation();
    expect(done).not.toBe(false);
    expect(await done).toBe(true);
    expect(sent).toBe(1);
    // A later take's registration isn't cleared by an earlier one ending.
    const later = holdDictation("c2", null, () => false);
    end();
    expect(dictatingNow()?.channelId).toBe("c2");
    expect(sendDictation()).toBe(false);
    later();
    expect(dictatingNow()).toBeNull();
  });

  test("a cold start with a press waiting lifts the splash at once", () => {
    expect(curtainExit({ reduced: false, morph: true, hurry: true, sinceMount: 0, sinceReady: 0 })).toEqual({
      waitMs: 0,
      exitMs: CURTAIN.hurryExitMs,
    });
    expect(curtainExit({ reduced: true, morph: false, hurry: false, sinceMount: 0, sinceReady: 0 }).exitMs).toBe(
      CURTAIN.reducedExitMs,
    );
    expect(curtainExit({ reduced: false, morph: false, hurry: false, sinceMount: 0, sinceReady: 0 }).waitMs).toBe(
      CURTAIN.minMs,
    );
    expect(CURTAIN.hurryExitMs).toBeLessThan(CURTAIN.reducedExitMs);
  });
});

describe("what the phone keeps", () => {
  test("unreadable choices are the default", () => {
    expect(talkSettingsFrom(null)).toEqual(DEFAULT_TALK);
    expect(talkSettingsFrom("{")).toEqual(DEFAULT_TALK);
    expect(talkSettingsFrom(JSON.stringify({ enabled: false, mode: "x", agent: { id: "a" } }))).toEqual({
      enabled: false,
      mode: "voice",
      agent: null,
    });
  });

  test("a workspace's agents are replaced, the others' kept, a signed-out account's dropped", () => {
    const known = [agent("old"), agent("b", "o2")];
    expect(withWorkspaceAgents(known, HERE, [agent("new")]).map((a) => a.id)).toEqual(["new", "b"]);
    expect(
      withWorkspaceAgents(
        [],
        HERE,
        Array.from({ length: 200 }, (_, i) => agent(`a${i}`)),
      ).length,
    ).toBe(TALK_AGENTS_MAX);
    const raw = JSON.stringify([agent("a"), agent("b", "o2", "https://left"), { id: 1 }]);
    expect(talkAgentsFrom(raw, [P]).map((a) => a.id)).toEqual(["a"]);
  });

  test("an agent that is gone is no longer the choice; one elsewhere stays", () => {
    expect(keptAgent(agent("a"), HERE, [agent("b")], [P])).toBeNull();
    expect(keptAgent(agent("a"), HERE, [{ ...agent("a"), name: "New" }], [P])?.name).toBe("New");
    expect(keptAgent(agent("z", "o2"), HERE, [], [P])?.id).toBe("z");
    expect(keptAgent(agent("z", "o2", "https://left"), HERE, [], [P])).toBeNull();
  });

  test("the buttons are told the chosen agent, else who answers", () => {
    expect(talkConfig(DEFAULT_TALK, agent("doug"), [])).toMatchObject({ agentId: "doug", mode: "voice" });
    expect(talkConfig({ ...DEFAULT_TALK, agent: agent("a") }, agent("doug"), [])).toMatchObject({ agentId: "a" });
    expect(talkConfig(DEFAULT_TALK, null, [])).toMatchObject({ agentId: null, place: null });
  });
});

describe("dictating on arrival", () => {
  test("the conversation asked for takes it once, and only in time", () => {
    requestDictation("c1", 0);
    expect(takeDictation("c2", 1)).toBe(false);
    expect(takeDictation("c1", 1)).toBe(true);
    expect(takeDictation("c1", 2)).toBe(false);
    requestDictation("c1", 0);
    expect(takeDictation("c1", DICTATION_WAIT_MS + 1)).toBe(false);
  });
});

describe("what the build carries", () => {
  const APP = join(import.meta.dir, "../..");
  const read = (path: string) => readFileSync(join(APP, path), "utf8");
  const catalog = (path: string) =>
    JSON.parse(read(path)) as { strings: Record<string, { localizations: Record<string, unknown> }> };

  test("the app and the widget share one call state, field for field", () => {
    expect(read("modules/talk-entry/ios/DougCallAttributes.swift")).toBe(
      read("targets/live-activity/DougCallAttributes.swift"),
    );
  });

  test("the intents are in the app's own target with or without the extensions", () => {
    const { plugins } = appConfig({ config: {} } as never);
    expect(plugins).toContain("./plugins/with-talk-shortcuts");
    const { SOURCES, STRINGS } = require(join(APP, "plugins/with-talk-shortcuts")) as Record<string, string[]>;
    for (const file of [...(SOURCES ?? []), ...(STRINGS ?? [])]) expect(existsSync(join(APP, file))).toBe(true);
  });

  test("Siri's phrases and the buttons' words are in every ready language, each phrase naming the app", () => {
    const ready = LOCALES.filter((l) => l.ready).map((l) => l.code);
    for (const entry of Object.values(catalog("targets/live-activity/DougTalk.xcstrings").strings))
      expect(Object.keys(entry.localizations).sort()).toEqual([...ready].sort());
    const phrases = JSON.parse(read("plugins/talk-shortcuts/phrases.json")) as Record<string, Record<string, string>>;
    expect(Object.keys(phrases).sort()).toEqual([...ready].sort());
    const provider = read("plugins/talk-shortcuts/DougTalkShortcuts.swift");
    for (const said of Object.values(phrases))
      for (const [key, words] of Object.entries(said)) {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: Apple's own placeholder
        expect(words).toContain("${applicationName}");
        expect(words.includes("{agent}")).toBe(key.includes("{agent}"));
        // biome-ignore lint/suspicious/noTemplateCurlyInString: Apple's own placeholders
        const swift = key.replace("${applicationName}", "\\(.applicationName)").replace("${agent}", "\\(\\.$agent)");
        expect(provider).toContain(swift);
      }
  });

  test("the app has its own group, never borrowed from another plugin", () => {
    const { withAppGroup } = require(join(APP, "plugins/with-talk-shortcuts")) as {
      withAppGroup(e: Record<string, unknown>, id?: string): Record<string, unknown>;
    };
    const key = "com.apple.security.application-groups";
    expect(withAppGroup({}, "app.talos")).toEqual({ [key]: ["group.app.talos"] });
    expect(withAppGroup({ [key]: ["group.other"] }, "app.talos")[key]).toEqual(["group.other", "group.app.talos"]);
    const once = withAppGroup({ [key]: ["group.app.talos"] }, "app.talos");
    expect(once[key]).toEqual(["group.app.talos"]);
    expect(withAppGroup({}, undefined)).toEqual({});
  });

  test("TestFlight and App Store builds carry the controls and widgets", () => {
    const eas = JSON.parse(read("eas.json")) as {
      build: Record<string, { ios?: { env?: Record<string, string> } }>;
    };
    for (const profile of ["preview", "production"])
      expect(eas.build[profile]?.ios?.env?.TALOS_APPLE_TARGETS).toBe("1");
  });

  test("the controls are set up per agent, reloaded with the choice, and listed under the app's name", () => {
    const widgets = read("targets/live-activity/DougTalkWidgets.swift");
    for (const kind of ["DougTalkControl", "DougDictateControl"])
      expect(widgets).toContain(`AppIntentControlConfiguration(kind: "${kind}", intent: DougControlAgentIntent.self)`);
    expect(widgets).not.toContain("StaticControlConfiguration");
    expect(widgets).toContain("DougDictateIntent(agent: configuration.agent)");
    expect(read("targets/live-activity/DougTalkIntents.swift")).toContain(
      "struct DougControlAgentIntent: ControlConfigurationIntent",
    );
    expect(read("modules/talk-entry/ios/TalkEntryModule.swift")).toContain("ControlCenter.shared.reloadAllControls()");
    const strings = catalog("targets/live-activity/DougTalk.xcstrings").strings;
    for (const key of ["control.talk", "control.dictate", "control.dictateDescription"])
      expect(strings[key]).toBeDefined();
    const shortcuts = read("plugins/talk-shortcuts/DougTalkShortcuts.swift");
    expect(shortcuts).toContain('"control.dictate"');
  });

  test("the steps name both Action Button paths and Siri's dictation, in English, Portuguese and Spanish", () => {
    const ios = (code: string) => {
      const tree =
        code === "en"
          ? featureKeysEn
          : code === "pt-BR"
            ? featureKeysPtBR
            : (JSON.parse(read(`src/features/i18n/locales/${code}.json`)) as typeof featureKeysEn);
      return tree.shortcuts;
    };
    const words = {
      en: { control: "Dictate to TALOS", talk: "Talk to TALOS", siri: "Dictate to my agent in TALOS" },
      "pt-BR": { control: "Ditar para TALOS", talk: "Falar com TALOS", siri: "Ditar para meu agente no TALOS" },
      es: { control: "Dictar a TALOS", talk: "Hablar con TALOS", siri: "Dictar a mi agente en TALOS" },
    };
    const xc = catalog("targets/live-activity/DougTalk.xcstrings").strings["control.dictate"]?.localizations as Record<
      string,
      { stringUnit: { value: string } }
    >;
    for (const [code, w] of Object.entries(words)) {
      const s = ios(code);
      expect(s.ios.controlSteps).toContain(w.control);
      expect(s.ios.actionSteps).toContain(w.control);
      expect(s.ios.actionSteps).toContain(w.talk);
      expect(s.ios.siriSteps).toContain(w.siri);
      expect(s.dictating).toContain("{{name}}");
      expect(s.stop.confirmDictate.title).toContain("{{name}}");
      expect(s.stop.dictateLimit.body).toContain("{{name}}");
      // What the steps name is what the iPhone lists.
      expect(xc[code]?.stringUnit.value).toBe(w.control);
    }
    expect(ios("es").dictating).toBe("Dictando a {{name}}");
    expect(ios("pt-BR").dictating).toBe("Ditando para {{name}}");
    expect(ios("en").dictating).toBe("Dictating to {{name}}");
    // The control first, then the shortcut, on the page that lists them.
    expect(read("src/features/shortcuts/ShortcutsPage.tsx")).toContain(
      'const IOS_STEPS = ["control", "action", "lock", "siri", "backTap"] as const;',
    );
  });

  test("the app's side and the intents name the same stored keys", () => {
    const intents = read("targets/live-activity/DougTalkIntents.swift");
    const module = read("modules/talk-entry/ios/TalkEntryModule.swift");
    for (const key of ["doug.talk.config", "doug.talk.key", "doug.talk.press", "doug.talk.pressed"]) {
      expect(intents).toContain(`"${key}"`);
      expect(module).toContain(`"${key}"`);
    }
  });
});
