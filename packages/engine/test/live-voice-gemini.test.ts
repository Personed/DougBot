import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  GEMINI_LIVE_MODEL,
  GEMINI_LIVE_URL,
  geminiVoiceCost,
  geminiVoiceFor,
  isGeminiVoice,
} from "@talos/providers/live-voice";
import {
  createCredential,
  GEMINI_INPUT_MIME,
  geminiSession,
  geminiUsageTokens,
  houseRelayWaiting,
  type LiveDialectEvent,
  type LiveVoiceDeps,
  liveVoiceView,
  openHouseRelay,
  setAgentVoice,
  setLiveVoiceEngine,
  startLiveSession,
  WORK_TOOL,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/** Gemini Live (docs/adr/doug-0157-gemini-live-voice.md): its translation, its engine, its keys and its relay. */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

/** A JSON message as `JSON.parse` gives it, read field by field. */
type Sent = ReturnType<typeof JSON.parse>;

/** A fake Live API socket: the key and address each one was opened with, what was sent, and the model's side. */
function model() {
  const sockets: {
    url: string;
    key: string;
    sent: Sent[];
    on: { open(): void; message(d: string): void; close(): void };
  }[] = [];
  return {
    sockets,
    sent: () => sockets.flatMap((s) => s.sent),
    open: ((url: string, key: string, on: (typeof sockets)[number]["on"]) => {
      const socket = { url, key, sent: [] as Sent[], on };
      sockets.push(socket);
      queueMicrotask(() => on.open());
      return { send: (data: string) => socket.sent.push(JSON.parse(data)), close: () => {} };
    }) as NonNullable<LiveVoiceDeps["gemini"]>["open"],
    emit: (event: object, at = sockets.length - 1) => sockets[at]?.on.message(JSON.stringify(event)),
    drop: (at = sockets.length - 1) => sockets[at]?.on.close(),
  };
}

function deps(extra: Partial<LiveVoiceDeps> = {}): LiveVoiceDeps {
  return { db: f.db, pubsub: f.pubsub, keyWrapper: f.keyWrapper, keyWrappers: [f.keyWrapper], ...extra };
}

const tick = (ms = 20) => new Promise((done) => setTimeout(done, ms));
const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");

describe("the translation between GPT-Live's events and Gemini Live's", () => {
  function bridge(over: Partial<Parameters<typeof geminiSession>[0]> = {}) {
    const up: Sent[] = [];
    const events: LiveDialectEvent[] = [];
    const audio: Uint8Array[] = [];
    let reconnects = 0;
    const s = geminiSession(
      {
        instructions: "Você é a Ana.",
        voice: "Kore",
        language: "pt-BR",
        delegate: true,
        speakFirst: false,
        model: "gemini-live-test",
        ...over,
      },
      {
        upstream: (m) => up.push(m as Sent),
        event: (e) => events.push(e),
        audio: (p) => audio.push(p),
        reconnect: () => {
          reconnects++;
        },
      },
    );
    const model = (m: object) => s.fromModel(JSON.stringify(m));
    return { s, up, events, audio, model, reconnects: () => reconnects };
  }

  test("the setup names the model, the voice, the instructions, the tool and both transcripts, and says it started once", () => {
    const { s, up, events, model } = bridge();
    s.open();
    const { setup } = up[0] as { setup: Sent };
    expect(setup.model).toBe("models/gemini-live-test");
    expect(setup.generationConfig).toEqual({
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } },
    });
    expect(setup.systemInstruction.parts[0].text).toContain("Você é a Ana.");
    expect(setup.tools[0].functionDeclarations[0].name).toBe(WORK_TOOL);
    expect(setup.inputAudioTranscription).toEqual({});
    expect(setup.outputAudioTranscription).toEqual({});
    expect(setup.sessionResumption).toEqual({});
    model({ setupComplete: {} });
    model({ setupComplete: {} });
    expect(events.map((e) => e.type)).toEqual(["session.started"]);
    // It doesn't speak first: nothing more went up.
    expect(up).toHaveLength(1);
  });

  test("Ouvir and samples speak first after the setup, and have no tool", () => {
    const { s, up, model } = bridge({ delegate: false, speakFirst: true });
    s.open();
    expect(up[0]?.setup.tools).toBeUndefined();
    model({ setupComplete: {} });
    expect(up[1]?.clientContent.turnComplete).toBe(true);
    expect(JSON.stringify(up[1])).toContain("The call just connected");
  });

  test("the microphone goes up as 16 kHz PCM unless muted; the voice comes down as binary audio and transcripts", () => {
    const { s, up, events, audio, model } = bridge();
    s.open();
    // Before the setup completes, the microphone is dropped.
    s.audioIn(new Uint8Array([1, 2]));
    expect(up).toHaveLength(1);
    model({ setupComplete: {} });
    s.audioIn(new Uint8Array([1, 2, 3, 4]));
    expect(up.at(-1)).toEqual({ realtimeInput: { audio: { mimeType: GEMINI_INPUT_MIME, data: b64([1, 2, 3, 4]) } } });
    s.command({ type: "session.input_audio.mute" });
    expect(up.at(-1)).toEqual({ realtimeInput: { audioStreamEnd: true } });
    const count = up.length;
    s.audioIn(new Uint8Array([5, 6]));
    expect(up).toHaveLength(count);
    s.command({ type: "session.input_audio.unmute" });
    s.audioIn(new Uint8Array([5, 6]));
    expect(up).toHaveLength(count + 1);

    model({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: b64([9, 8, 7]) } }] },
        inputTranscription: { text: "oi" },
        outputTranscription: { text: "Olá!" },
      },
    });
    expect([...(audio[0] ?? [])]).toEqual([9, 8, 7]);
    expect(events).toContainEqual({ type: "session.input_transcript.delta", delta: "oi" });
    expect(events).toContainEqual({ type: "session.output_transcript.delta", delta: "Olá!" });
    model({ serverContent: { interrupted: true } });
    expect(events.at(-1)).toEqual({ type: "session.speech.started" });
    model({ serverContent: { turnComplete: true } });
    expect(events.at(-1)).toEqual({ type: "session.output.done" });
  });

  test("a text turn waits for the voice's turn to end, so it never cuts what it is saying", () => {
    const { s, up, model } = bridge();
    s.open();
    model({ setupComplete: {} });
    model({ serverContent: { outputTranscription: { text: "Estou falando" } } });
    s.command({ type: "session.thinking.append", content: "O cliente é a Acme." });
    expect(up).toHaveLength(1);
    model({ serverContent: { turnComplete: true } });
    expect(up[1]?.clientContent).toMatchObject({ turnComplete: false });
    expect(JSON.stringify(up[1])).toContain("O cliente é a Acme.");
    s.command({ type: "session.commentary.append", content: "A reunião é às 15h." });
    expect(up[2]?.clientContent.turnComplete).toBe(true);
    expect(JSON.stringify(up[2])).toContain("Say this now");
  });

  test("delegating is a function call; the work's answer is its response, and another function gets an error", () => {
    const { s, up, events, model } = bridge();
    s.open();
    model({ setupComplete: {} });
    model({ toolCall: { functionCalls: [{ id: "c1", name: WORK_TOOL, args: { request: "  mande o relatório  " } }] } });
    expect(events.at(-1)).toEqual({
      type: "session.delegation.created",
      delegation: { id: "c1", request: "mande o relatório" },
    });
    // A quiet note on work it is waiting for adds nothing.
    s.command({ type: "session.thinking.append", content: "trabalhando", delegation_id: "c1" });
    expect(up).toHaveLength(1);
    s.command({ type: "session.commentary.append", content: "Enviado.", delegation_id: "c1" });
    expect(up.at(-1)).toEqual({
      toolResponse: { functionResponses: [{ id: "c1", name: WORK_TOOL, response: { result: "Enviado." } }] },
    });
    // Answered once: a second answer for it is a line to say.
    s.command({ type: "session.commentary.append", content: "De novo.", delegation_id: "c1" });
    expect(up.at(-1)?.clientContent).toBeDefined();
    model({ toolCall: { functionCalls: [{ id: "x", name: "other", args: {} }] } });
    expect(up.at(-1)).toEqual({
      toolResponse: { functionResponses: [{ id: "x", name: "other", response: { error: "unknown function" } }] },
    });
    // A call the model cancelled gets its answer as a line instead.
    model({ toolCall: { functionCalls: [{ id: "c2", name: WORK_TOOL, args: { request: "x" } }] } });
    model({ toolCallCancellation: { ids: ["c2"] } });
    s.command({ type: "session.commentary.append", content: "Feito.", delegation_id: "c2" });
    expect(up.at(-1)?.toolResponse).toBeUndefined();
  });

  test("goAway asks for a new socket, which resumes the session by its handle; what came in between waits for it", () => {
    const { s, up, model, reconnects } = bridge();
    s.open();
    model({ setupComplete: {} });
    // Without a handle there is nothing to resume.
    model({ goAway: { timeLeft: "10s" } });
    expect(reconnects()).toBe(0);
    model({ sessionResumptionUpdate: { newHandle: "h-1", resumable: true } });
    model({ sessionResumptionUpdate: { newHandle: "h-ignored", resumable: false } });
    model({ goAway: { timeLeft: "10s" } });
    expect(reconnects()).toBe(1);
    expect(s.suspend()).toBe(true);
    s.command({ type: "session.commentary.append", content: "Olá de novo." });
    s.audioIn(new Uint8Array([1, 2]));
    const before = up.length;
    s.open();
    expect(up[before]?.setup.sessionResumption).toEqual({ handle: "h-1" });
    expect(up).toHaveLength(before + 1);
    model({ setupComplete: {} });
    // The held line went up once set up again, and the session didn't start twice.
    expect(JSON.stringify(up.at(-1))).toContain("Olá de novo.");
    s.command({ type: "session.close" });
    expect(s.closed()).toBe(true);
    expect(s.suspend()).toBe(false);
  });

  test("what it cost comes from the model's usage, by modality and token", () => {
    const { s, model } = bridge();
    expect(s.cost()).toMatchObject({ costNanoUsd: 0, reported: false });
    const usage = {
      promptTokenCount: 1100,
      responseTokenCount: 520,
      promptTokensDetails: [
        { modality: "AUDIO", tokenCount: 1000 },
        { modality: "TEXT", tokenCount: 100 },
      ],
      responseTokensDetails: [
        { modality: "AUDIO", tokenCount: 500 },
        { modality: "TEXT", tokenCount: 20 },
      ],
    };
    const tokens = geminiUsageTokens(usage);
    expect(tokens).toEqual({ audioIn: 1000, textIn: 100, audioOut: 500, textOut: 20 });
    model({ usageMetadata: usage });
    model({ usageMetadata: usage });
    const cost = s.cost();
    expect(cost.reported).toBe(true);
    expect(cost.tokens).toEqual({ audioIn: 2000, textIn: 200, audioOut: 1000, textOut: 40 });
    expect(cost.costNanoUsd).toBe(2 * geminiVoiceCost(tokens));
    // Without details, the prompt counts as audio in and the response as audio out.
    expect(geminiUsageTokens({ promptTokenCount: 10, responseTokenCount: 5 })).toEqual({
      audioIn: 10,
      textIn: 0,
      audioOut: 5,
      textOut: 0,
    });
  });
});

describe("Gemini Live as a workspace's engine", () => {
  test("it is picked, never the default; it needs the server's support and a key", async () => {
    f = await setup();
    await expect(setLiveVoiceEngine(deps(), f.owner.id, f.org.id, "gemini")).rejects.toThrow();
    const none = deps({ gemini: { apiKey: null, open: model().open } });
    expect((await liveVoiceView(none, f.owner.id, f.org.id)).gemini).toEqual({ paidBy: "none" });
    await expect(setLiveVoiceEngine(none, f.owner.id, f.org.id, "gemini")).rejects.toThrow("Gemini key");

    const d = deps({ gemini: { apiKey: "server-gemini-key", open: model().open } });
    expect(await liveVoiceView(d, f.owner.id, f.org.id)).toMatchObject({
      engine: "gpt-live",
      gemini: { paidBy: "platform" },
    });
    expect(await setLiveVoiceEngine(d, f.owner.id, f.org.id, "gemini")).toMatchObject({
      engine: "gemini",
      chosenEngine: "gemini",
    });
    // A server that stops offering it falls back without losing the choice.
    expect((await liveVoiceView(deps(), f.owner.id, f.org.id)).engine).not.toBe("gemini");
  });

  test("the workspace's own Gemini key pays before the server's", async () => {
    f = await setup();
    const d = deps({ gemini: { apiKey: "server-gemini-key", open: model().open } });
    await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "gemini",
      label: "Gemini",
      apiKey: "AIza-own-workspace-key-0001",
    });
    expect((await liveVoiceView(d, f.owner.id, f.org.id)).gemini).toEqual({ paidBy: "own" });
    const noServer = deps({ gemini: { apiKey: null, open: model().open } });
    expect((await setLiveVoiceEngine(noServer, f.owner.id, f.org.id, "gemini")).engine).toBe("gemini");
  });

  test("each agent has a Gemini voice of its own; its owner or an admin picks another", async () => {
    f = await setup();
    expect(isGeminiVoice(geminiVoiceFor(f.agent.id))).toBe(true);
    const agent = await setAgentVoice(f.db, f.owner.id, f.org.id, f.agent.id, "Charon", { engine: "gemini" });
    expect(agent).toMatchObject({ geminiVoice: "Charon", voice: null });
    await expect(
      setAgentVoice(f.db, f.owner.id, f.org.id, f.agent.id, "luca_v3.1", { engine: "gemini" }),
    ).rejects.toThrow("voice must be one of");
  });
});

describe("a Gemini Live session", () => {
  async function start(d: LiveVoiceDeps, transports: ("relay" | "webrtc")[] = ["relay", "webrtc"]) {
    await setLiveVoiceEngine(d, f.owner.id, f.org.id, "gemini");
    return startLiveSession(d, f.owner.id, f.org.id, {
      kind: "sample",
      agentId: f.agent.id,
      transports,
      language: "pt-BR",
    });
  }

  test("it opens with a ticket on the server's key, carries the call through the relay, and records its usage", async () => {
    f = await setup();
    const m = model();
    const d = deps({ gemini: { apiKey: "server-gemini-key", model: "gemini-live-test", open: m.open } });
    await setAgentVoice(f.db, f.owner.id, f.org.id, f.agent.id, "Puck", { engine: "gemini" });
    const session = await start(d);
    if (session.transport !== "relay") throw new Error(session.transport);
    expect(session).toMatchObject({
      engine: "gemini",
      voice: "Puck",
      sampleRate: 24000,
      inputSampleRate: 16000,
      maxSeconds: 30,
    });
    // The key never goes to the app.
    expect(JSON.stringify(session)).not.toContain("server-gemini-key");
    expect(houseRelayWaiting(session.ticket)).toBe(true);

    const toApp: string[] = [];
    const audio: Uint8Array[] = [];
    let closed = false;
    const relay = openHouseRelay(d, session.ticket, {
      text: (t) => toApp.push(JSON.parse(t).type),
      binary: (p) => audio.push(p),
      close: () => {
        closed = true;
      },
    });
    if (!relay) throw new Error("no relay");
    expect(openHouseRelay(d, session.ticket, { text() {}, binary() {}, close() {} })).toBeNull();
    await tick();
    expect(m.sockets[0]).toMatchObject({ url: GEMINI_LIVE_URL, key: "server-gemini-key" });
    expect(m.sockets[0]?.sent[0]?.setup).toMatchObject({ model: "models/gemini-live-test" });
    m.emit({ setupComplete: {} });
    expect(toApp).toContain("session.started");
    m.emit({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: b64([4, 4]) } }] } } });
    expect(audio).toHaveLength(1);
    relay.message(new Uint8Array([1, 2, 3, 4]));
    expect(m.sent().some((e) => JSON.stringify(e.realtimeInput ?? null).includes(GEMINI_INPUT_MIME))).toBe(true);
    const usage = { promptTokenCount: 400, responseTokenCount: 600 };
    m.emit({ usageMetadata: usage });

    await tick(1100);
    relay.message(JSON.stringify({ type: "session.close" }));
    expect(closed).toBe(true);
    const until = Date.now() + 3000;
    let row: typeof schema.liveVoiceSessions.$inferSelect | undefined;
    while (Date.now() < until) {
      [row] = await f.db.select().from(schema.liveVoiceSessions).where(eq(schema.liveVoiceSessions.id, session.id));
      if (row?.endedAt) break;
      await tick(50);
    }
    const cost = geminiVoiceCost(geminiUsageTokens(usage));
    expect(row).toMatchObject({ engine: "gemini", paidBy: "platform", seconds: 1, costNanoUsd: cost });
    await tick(50);
    const records = await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.provider, "gemini"));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ model: "gemini-live-test" });
  });

  test("a socket that drops resumes on a new one with the workspace's own key, the app's socket kept", async () => {
    f = await setup();
    const m = model();
    const d = deps({ gemini: { apiKey: "server-gemini-key", open: m.open } });
    await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "gemini",
      label: "Gemini",
      apiKey: "AIza-own-workspace-key-0002",
    });
    const session = await start(d);
    if (session.transport !== "relay") throw new Error(session.transport);
    const toApp: string[] = [];
    let closed = false;
    const relay = openHouseRelay(d, session.ticket, {
      text: (t) => toApp.push(JSON.parse(t).type),
      binary() {},
      close: () => {
        closed = true;
      },
    });
    await tick();
    expect(m.sockets[0]?.key).toBe("AIza-own-workspace-key-0002");
    m.emit({ setupComplete: {} });
    m.emit({ sessionResumptionUpdate: { newHandle: "h-9", resumable: true } });
    m.drop();
    await tick();
    expect(m.sockets).toHaveLength(2);
    expect(m.sockets[1]?.sent[0]?.setup.sessionResumption).toEqual({ handle: "h-9" });
    expect(closed).toBe(false);
    // The old socket's late messages are ignored; the new one carries on.
    m.emit({ serverContent: { outputTranscription: { text: "velho" } } }, 0);
    m.emit({ setupComplete: {} });
    m.emit({ serverContent: { outputTranscription: { text: "novo" } } });
    expect(toApp.filter((t) => t === "session.started")).toHaveLength(1);
    expect(toApp.filter((t) => t === "session.output_transcript.delta")).toHaveLength(1);
    relay?.close();
    await tick(100);
    const [row] = await f.db.select().from(schema.liveVoiceSessions).where(eq(schema.liveVoiceSessions.id, session.id));
    expect(row).toMatchObject({ engine: "gemini", paidBy: "own" });
    expect(row?.endedAt).not.toBeNull();
  });

  test("a session that never started costs nothing; an app with only WebRTC is told to update", async () => {
    f = await setup();
    const m = model();
    const d = deps({ gemini: { apiKey: "server-gemini-key", open: m.open } });
    const session = await start(d);
    if (session.transport !== "relay") throw new Error(session.transport);
    openHouseRelay(d, session.ticket, { text() {}, binary() {}, close() {} })?.close();
    await tick(100);
    const [row] = await f.db.select().from(schema.liveVoiceSessions).where(eq(schema.liveVoiceSessions.id, session.id));
    expect(row).toMatchObject({ seconds: 0, costNanoUsd: 0 });
    expect(await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.provider, "gemini"))).toEqual([]);

    await expect(start(d, ["webrtc"])).rejects.toMatchObject({ code: "live_voice.gemini_app" });
    expect(GEMINI_LIVE_MODEL).toBeTruthy();
  });
});
