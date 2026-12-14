import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Agent, LiveVoiceRoom } from "@talos/client";
import {
  type CallAudioDriver,
  callBarRoom,
  callBarShown,
  callLevel,
  callPress,
  createCallAudio,
  elapsedText,
  inviteableCallAgents,
  levelsFromStats,
  phoneHostsOthers,
  tilesOf,
  withLine,
} from "../../src/features/call/logic";
import { conversationControls } from "../../src/features/chat/logic";

/** Voice calls in the phone app (docs/adr/doug-0006-live-voice.md, the phone app): the rules apart from WebRTC. */

const room = (over: Partial<LiveVoiceRoom> = {}): LiveVoiceRoom => ({
  id: "r",
  channelId: "c",
  hostUserId: "me",
  agentIds: ["a1"],
  topic: null,
  people: [{ userId: "me", joinedAt: "", phone: true }],
  status: "live",
  startedAt: new Date(0).toISOString(),
  endedAt: null,
  lines: [],
  reportMessageId: null,
  ...over,
});

describe("a call on the phone", () => {
  test("how loud each one is, from WebRTC's stats", () => {
    const levels = levelsFromStats(
      [
        { type: "media-source", kind: "audio", audioLevel: 0.25 },
        { type: "inbound-rtp", kind: "audio", audioLevel: 0.04, trackIdentifier: "t-agent" },
        { type: "inbound-rtp", kind: "audio", audioLevel: 0.5, trackIdentifier: "t-unknown" },
        { type: "inbound-rtp", kind: "video", audioLevel: 1, trackIdentifier: "t-agent" },
      ],
      (id) => (id === "t-agent" ? "agent:a1" : null),
      "person:me",
    );
    expect(levels.get("person:me")).toBeCloseTo(0.7);
    expect(levels.get("agent:a1")).toBeCloseTo(0.28);
    expect(levels.size).toBe(2);
  });

  test("the phone says it alone hears the agents only while it runs them with others on", () => {
    expect(phoneHostsOthers(room(), "me")).toBe(false);
    const withBia = room({
      people: [
        { userId: "me", joinedAt: "", phone: true },
        { userId: "bia", joinedAt: "", phone: true },
      ],
    });
    expect(phoneHostsOthers(withBia, "me")).toBe(true);
    expect(phoneHostsOthers({ ...withBia, hostUserId: "bia" }, "me")).toBe(false);
    expect(phoneHostsOthers({ ...withBia, agentIds: [] }, "me")).toBe(false);
  });

  test("tiles: this person first, then the others, then the agents", () => {
    const r = room({
      people: [
        { userId: "bia", joinedAt: "" },
        { userId: "me", joinedAt: "", phone: true },
      ],
      agentIds: ["a1", "a2"],
    });
    expect(tilesOf(r, "me")).toEqual(["person:me", "person:bia", "agent:a1", "agent:a2"]);
    expect(tilesOf(null, "me")).toEqual(["person:me"]);
  });

  test("what was said, a line per turn, the last ones", () => {
    let lines = withLine([], "agent", " Olá");
    lines = withLine(lines, "agent", ", tudo bem?");
    lines = withLine(lines, "me", "Tudo");
    expect(lines).toEqual([
      { n: 1, who: "agent", text: "Olá, tudo bem?" },
      { n: 2, who: "me", text: "Tudo" },
    ]);
    for (let i = 0; i < 20; i++) lines = withLine(lines, i % 2 ? "me" : "agent", `${i}`);
    expect(lines.length).toBe(6);
    expect(new Set(lines.map((l) => l.n)).size).toBe(6);
    expect(withLine(lines, "agent", " ")).toEqual(lines);
  });

  test("with an agent, the conversation it is had in has its own bar", () => {
    expect(callBarShown(true, "live", "/chat/c1", "c1")).toBe(false);
    expect(callBarShown(true, "live", "/chat/c2", "c1")).toBe(true);
    expect(callBarShown(true, "live", "/chat/c1")).toBe(true);
  });

  test("how long the call has been on", () => {
    expect(elapsedText(0, 187_000)).toBe("3:07");
    expect(elapsedText(0, 3_765_000)).toBe("1:02:45");
    expect(elapsedText(10, 0)).toBe("0:00");
  });
});

describe("the conversation's call button", () => {
  const base = { inThisCall: false, live: false, dmAgent: false, keyOk: true as boolean | null };
  test("never hides: with no voice key an agent's DM says what is missing", () => {
    expect(callPress({ ...base, dmAgent: true, keyOk: false })).toBe("needs-key");
    expect(callPress({ ...base, dmAgent: true, keyOk: true })).toBe("call-agent");
    // While the key is asked, the call itself says if it fails.
    expect(callPress({ ...base, dmAgent: true, keyOk: null })).toBe("call-agent");
  });
  test("a group opens Chamada de voz, key or not (people call with no key)", () => {
    expect(callPress({ ...base, keyOk: false })).toBe("start");
  });
  test("the call this phone is on opens, a live one here joins", () => {
    expect(callPress({ ...base, inThisCall: true, live: true })).toBe("open");
    expect(callPress({ ...base, live: true, dmAgent: true, keyOk: false })).toBe("join");
  });
});

describe("phone audio routing (earpiece, speaker, headset-safe default)", () => {
  test("earpiece uses default route (null, flag 0) so headsets keep audio; speaker forces loudspeaker and stops proximity", () => {
    const log: string[] = [];
    const driver: CallAudioDriver = {
      start: (s) => log.push(`start:${s?.media}`),
      stop: () => log.push("stop"),
      setKeepScreenOn: (on) => log.push(`keepScreen:${on}`),
      setForceSpeakerphoneOn: (flag) => log.push(`forceSpeaker:${String(flag)}`),
      startProximitySensor: () => log.push("prox:on"),
      stopProximitySensor: () => log.push("prox:off"),
    };
    const audio = createCallAudio(driver);
    // Changing route before start does nothing.
    audio.setRoute("speaker");
    expect(log).toEqual([]);

    audio.start("earpiece");
    expect(log).toEqual(["start:audio", "keepScreen:true", "forceSpeaker:null", "prox:on"]);

    log.length = 0;
    audio.setRoute("speaker");
    expect(log).toEqual(["forceSpeaker:true", "prox:off"]);

    log.length = 0;
    audio.setRoute("earpiece");
    expect(log).toEqual(["forceSpeaker:null", "prox:on"]);

    log.length = 0;
    audio.stop();
    expect(log).toEqual(["prox:off", "keepScreen:false", "stop"]);
    expect(audio.isOn()).toBe(false);
  });
});

describe("call bar while navigating and inviting agents mid-call", () => {
  test("call bar shows outside /call while active, reserves space, and hides on /call or after end", () => {
    expect(callBarShown(true, "live", "/")).toBe(true);
    expect(callBarShown(true, "live", "/call")).toBe(false);
    expect(callBarShown(true, "ended", "/")).toBe(false);
    expect(callBarShown(false, "live", "/")).toBe(false);
    expect(callBarRoom(true, 44)).toBeGreaterThan(44);
    expect(callBarRoom(false, 44)).toBe(0);
    expect(callLevel({ levels: { "person:me": 0.2, "person:bia": 0.8 } })).toBe(0.8);
  });

  test("inviteableCallAgents respects talk_to_agents, canTalk, excludes unlisted & in-call, puts the Doug first", () => {
    const make = (over: Partial<Agent>): Agent =>
      ({
        id: "a",
        handle: "a",
        name: "A",
        role: "",
        instructions: "",
        model: "m",
        ownerUserId: null,
        hasCredential: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        canTalk: true,
        listed: true,
        builtin: null,
        ...over,
      }) as Agent;
    const ana = make({ id: "ana", name: "Ana", canTalk: true });
    const doug = make({ id: "doug", name: "Doug", builtin: "right_hand", canTalk: true });
    const priv = make({ id: "priv", name: "Priv", canTalk: false });
    const hidden = make({ id: "hidden", name: "Hidden", listed: false });
    const all = [ana, priv, hidden, doug];
    const allowedOrg = { permissions: ["post", "talk_to_agents"] as const };
    const noTalkOrg = { permissions: ["post"] as const };

    expect(inviteableCallAgents(all, allowedOrg, []).map((a) => a.id)).toEqual(["doug", "ana"]);
    expect(inviteableCallAgents(all, allowedOrg, ["doug"]).map((a) => a.id)).toEqual(["ana"]);
    expect(inviteableCallAgents(all, noTalkOrg, [])).toEqual([]);
  });
});

describe("conversation controls: person-to-person calls stay, agent-only actions stay with agents", () => {
  test("person DM keeps regular audio call, hides sessions, AI live voice, Doug phone calls and agent actions", () => {
    expect(
      conversationControls({
        isThread: false,
        dmType: "person",
        dmAgentTalkable: false,
        channelMember: false,
        channelAgentCount: 0,
        hasRightHand: true,
      }),
    ).toEqual({
      hasAgents: false,
      callable: true,
      liveVoice: false,
      phoneCall: false,
      sessions: false,
      agentActions: false,
    });
  });

  test("channel without agents keeps regular audio call, hides sessions, AI live voice, phone calls and agent actions", () => {
    expect(
      conversationControls({
        isThread: false,
        dmType: null,
        dmAgentTalkable: false,
        channelMember: true,
        channelAgentCount: 0,
        hasRightHand: true,
      }),
    ).toEqual({
      hasAgents: false,
      callable: true,
      liveVoice: false,
      phoneCall: false,
      sessions: false,
      agentActions: false,
    });
  });

  test("reachable agent DM enables sessions, AI live voice, Doug phone calls and agent actions", () => {
    expect(
      conversationControls({
        isThread: false,
        dmType: "agent",
        dmAgentTalkable: true,
        channelMember: false,
        channelAgentCount: 0,
        hasRightHand: true,
      }),
    ).toEqual({
      hasAgents: true,
      callable: true,
      liveVoice: true,
      phoneCall: true,
      sessions: true,
      agentActions: true,
    });
  });

  test("locked agent DM hides call, sessions, phone calls and agent actions", () => {
    expect(
      conversationControls({
        isThread: false,
        dmType: "agent",
        dmAgentTalkable: false,
        channelMember: false,
        channelAgentCount: 0,
        hasRightHand: true,
      }),
    ).toEqual({
      hasAgents: true,
      callable: false,
      liveVoice: false,
      phoneCall: false,
      sessions: false,
      agentActions: false,
    });
  });

  test("channel with agents enables live voice, sessions and agent actions; phone calls require Doug", () => {
    expect(
      conversationControls({
        isThread: false,
        dmType: null,
        dmAgentTalkable: false,
        channelMember: true,
        channelAgentCount: 2,
        hasRightHand: false,
      }),
    ).toEqual({
      hasAgents: true,
      callable: true,
      liveVoice: true,
      phoneCall: false,
      sessions: true,
      agentActions: true,
    });
  });

  test("threads hide calls and sessions and keep agent actions only when agents are present", () => {
    expect(
      conversationControls({
        isThread: true,
        dmType: "person",
        dmAgentTalkable: false,
        channelMember: false,
        channelAgentCount: 0,
        hasRightHand: true,
      }),
    ).toEqual({
      hasAgents: false,
      callable: false,
      liveVoice: false,
      phoneCall: false,
      sessions: false,
      agentActions: false,
    });
    expect(
      conversationControls({
        isThread: true,
        dmType: null,
        dmAgentTalkable: false,
        channelMember: true,
        channelAgentCount: 1,
        hasRightHand: true,
      }),
    ).toEqual({
      hasAgents: true,
      callable: false,
      liveVoice: false,
      phoneCall: false,
      sessions: false,
      agentActions: true,
    });
  });

  test("ChatScreen and AllSheet gate sessions, phone calls and agent-only controls via conversationControls", () => {
    const chatSrc = readFileSync(resolve(import.meta.dir, "../../src/features/chat/ChatScreen.tsx"), "utf8");
    expect(chatSrc).toContain("conversationControls({");
    expect(chatSrc).toContain("controls.sessions");
    expect(chatSrc).toContain("controls.liveVoice");
    expect(chatSrc).toContain("controls.phoneCall");
    expect(chatSrc).toContain("controls.agentActions");
    expect(chatSrc).toContain('icon: "handset" as const');

    const allSrc = readFileSync(resolve(import.meta.dir, "../../src/features/chats/AllSheet.tsx"), "utf8");
    expect(allSrc).toContain("conversation.agents !== false");
  });

  test("AgentCallView keeps danger tone unshadowed by an explicit undefined color when failed", () => {
    const viewSrc = readFileSync(resolve(import.meta.dir, "../../src/features/call/AgentCallView.tsx"), "utf8");
    expect(viewSrc).toContain("failed ? undefined : { color:");
    expect(viewSrc).not.toContain("{ color: failed ? undefined");
  });
});
