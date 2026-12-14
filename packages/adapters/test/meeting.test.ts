import { describe, expect, test } from "bun:test";
import {
  createFakeMeetingBridge,
  createHttpMeetingBridge,
  createSpeechEngine,
  encodeSocks5Address,
  MEETING_PROTOCOL_VERSION,
  MeetingBridgeError,
} from "../src";

describe("SOCKS5 literal address encoding (doug-0126)", () => {
  test("encodes IPv4 with ATYP=0x01", () => {
    const buf = encodeSocks5Address("203.0.113.42");
    expect([...buf]).toEqual([1, 203, 0, 113, 42]);
  });

  test("encodes IPv6 with ATYP=0x04", () => {
    const buf = encodeSocks5Address("[2001:db8::1]");
    expect(buf[0]).toBe(4);
    expect(buf.length).toBe(17);
    expect(buf.readUInt16BE(1)).toBe(0x2001);
    expect(buf.readUInt16BE(3)).toBe(0x0db8);
    expect(buf.readUInt16BE(15)).toBe(0x0001);
  });

  test("encodes hostname with ATYP=0x03", () => {
    const buf = encodeSocks5Address("meet.google.com");
    expect(buf[0]).toBe(3);
    expect(buf[1]).toBe("meet.google.com".length);
    expect(buf.subarray(2).toString("latin1")).toBe("meet.google.com");
  });
});

describe("Speech audio/ogg extension fix", () => {
  test("sends audio/ogg as voice.ogg instead of voice.m4a", async () => {
    let sentFileName = "";
    const engine = createSpeechEngine(
      "local",
      { baseUrl: "http://speech.test/v1", model: "parakeet" },
      {
        fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
          const form = init?.body as FormData;
          const file = form.get("file") as File;
          sentFileName = file.name;
          return new Response(JSON.stringify({ text: "olá mundo" }), { status: 200 });
        }) as unknown as typeof fetch,
      },
    );
    expect(engine).not.toBeNull();
    const out = await engine!.file({
      audio: new Uint8Array([1, 2, 3]),
      contentType: "audio/ogg; codecs=opus",
      language: "pt",
      terms: [],
    });
    expect(out.text).toBe("olá mundo");
    expect(sentFileName).toBe("voice.ogg");
  });
});

describe("createHttpMeetingBridge", () => {
  test("fails over on 409 busy to the next free worker and cleans up tunnel", async () => {
    const deletedTunnels: string[] = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "http://w1:8090/health") {
        return new Response(
          JSON.stringify({
            protocolVersion: MEETING_PROTOCOL_VERSION,
            workerId: "w1",
            bootId: "b1",
            busy: false,
            platforms: ["google_meet"],
          }),
        );
      }
      if (url === "http://w2:8090/health") {
        return new Response(
          JSON.stringify({
            protocolVersion: MEETING_PROTOCOL_VERSION,
            workerId: "w2",
            bootId: "b2",
            busy: false,
            platforms: ["google_meet", "microsoft_teams"],
          }),
        );
      }
      if (url.includes("/v1/tunnels/")) {
        if (init?.method === "DELETE") deletedTunnels.push(url);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === "http://w1:8090/v1/sessions/s1" && init?.method === "PUT") {
        return new Response(JSON.stringify({ error: "busy" }), { status: 409 });
      }
      if (url === "http://w2:8090/v1/sessions/s1" && init?.method === "PUT") {
        return new Response(JSON.stringify({ workerId: "w2", bootId: "b2", state: "joining" }), { status: 201 });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const bridge = createHttpMeetingBridge({
      workerUrls: ["http://w1:8090", "http://w2:8090"],
      apiKey: "test-secret-key-123456",
      fetch: fakeFetch,
    });
    const res = await bridge.startSession(
      { sessionId: "s1", mode: "direct", proxyUser: "u", proxyPass: "p", ttlSec: 600 },
      {
        sessionId: "s1",
        platform: "google_meet",
        meetingUrl: "https://meet.google.com/abc-defg-hij",
        displayName: "TALOS Notes",
        transparencyNotice: "Notice",
        sessionCode: "a1b2c3",
        lobbyTimeoutSec: 600,
        maxDurationSec: 14400,
        emptyRoomTimeoutSec: 120,
        proxyUser: "u",
        proxyPass: "p",
      },
    );
    expect(res.workerId).toBe("w2");
    expect(res.workerUrl).toBe("http://w2:8090");
    expect(deletedTunnels).toEqual(["http://w1:8090/v1/tunnels/s1"]);
  });

  test("rejects protocolVersion mismatch", async () => {
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          protocolVersion: MEETING_PROTOCOL_VERSION + 99,
          workerId: "w1",
          bootId: "b1",
          busy: false,
          platforms: ["google_meet"],
        }),
      )) as unknown as typeof fetch;

    const bridge = createHttpMeetingBridge({
      workerUrls: ["http://w1:8090"],
      apiKey: "test-secret-key-123456",
      fetch: fakeFetch,
    });
    await expect(
      bridge.startSession(
        { sessionId: "s1", mode: "direct", proxyUser: "u", proxyPass: "p", ttlSec: 600 },
        {
          sessionId: "s1",
          platform: "google_meet",
          meetingUrl: "https://meet.google.com/abc-defg-hij",
          displayName: "TALOS Notes",
          transparencyNotice: "Notice",
          sessionCode: "a1b2c3",
          lobbyTimeoutSec: 600,
          maxDurationSec: 14400,
          emptyRoomTimeoutSec: 120,
          proxyUser: "u",
          proxyPass: "p",
        },
      ),
    ).rejects.toMatchObject({ code: "protocol_mismatch" } satisfies Partial<MeetingBridgeError>);
  });
});

describe("createFakeMeetingBridge", () => {
  test("buffers audio until ack frees it", async () => {
    const fake = createFakeMeetingBridge();
    const started = await fake.startSession(
      { sessionId: "s1", mode: "direct", proxyUser: "u", proxyPass: "p", ttlSec: 600 },
      {
        sessionId: "s1",
        platform: "google_meet",
        meetingUrl: "https://meet.google.com/abc-defg-hij",
        displayName: "TALOS Notes",
        transparencyNotice: "Notice",
        sessionCode: "a1b2c3",
        lobbyTimeoutSec: 600,
        maxDurationSec: 14400,
        emptyRoomTimeoutSec: 120,
        proxyUser: "u",
        proxyPass: "p",
      },
    );
    const seq = fake.pushEvent("s1", {
      kind: "audio_ready",
      startMs: 0,
      endMs: 5000,
      durationMs: 5000,
      contentType: "audio/webm",
      speakers: [{ name: "Ana", shareMs: 5000 }],
      confidence: "high",
      audio: new Uint8Array([9, 8, 7]),
    });
    const feed = await fake.pullFeed(started.workerUrl, "s1", 0);
    expect(feed.events).toHaveLength(1);
    const chunk = await fake.fetchAudio(started.workerUrl, "s1", seq);
    expect([...chunk.bytes]).toEqual([9, 8, 7]);
    await fake.ack(started.workerUrl, "s1", seq);
    await expect(fake.fetchAudio(started.workerUrl, "s1", seq)).rejects.toBeInstanceOf(MeetingBridgeError);
  });
});
