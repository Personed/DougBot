import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createFakeZimMedia } from "@talos/adapters";
import { createHttpApi } from "@talos/client/api/http-client";
import { clearHouseLineCache } from "@talos/engine";
import {
  type Browser,
  browser,
  createTestServer,
  listen,
  seedOrg,
  signUp,
  type TestServer,
  upgradeStatus,
} from "./harness";

/**
 * The phone app's own requests for "Nova sessão" and for asking the Doug to call, against the server's routes: the
 * phone calls them through `@talos/client`'s `api.sessions` and `api.phoneCalls` (the web's client), and this runs
 * those exact calls on `createApp`. The routes come with the web's change (docs/adr/doug-0056-conversation-sessions.md,
 * `routes/app/sessions-calls.ts`); on a tree without them there is nothing to check yet, and the phone takes its
 * older-server way (doug-0057 §6).
 */
const routes = existsSync(join(import.meta.dir, "../src/routes/app/sessions-calls.ts"));

let t: TestServer | undefined;
let mockLineServer: ReturnType<typeof Bun.serve> | undefined;
let appWsServer: ReturnType<typeof listen> | undefined;
afterEach(async () => {
  clearHouseLineCache();
  await Promise.race([appWsServer?.stop(true), Bun.sleep(500)]);
  appWsServer = undefined;
  await Promise.race([mockLineServer?.stop(true), Bun.sleep(500)]);
  mockLineServer = undefined;
  await t?.close();
  t = undefined;
});

/** The shared client, every request going into the test server with the signed-in person's cookie. */
function phoneApi(b: Browser) {
  return createHttpApi({
    fetch: async (url, init) => {
      const at = new URL(String(url), "http://phone.test");
      const headers = Object.fromEntries(
        new Headers(init?.headers as ConstructorParameters<typeof Headers>[0]).entries(),
      );
      return b(`${at.pathname}${at.search}`, {
        method: init?.method ?? "GET",
        headers,
        ...(init?.body !== undefined && init?.body !== null ? { body: init.body as RequestInit["body"] } : {}),
      });
    },
  });
}

test.skipIf(!routes)("the phone's session calls: list, the pencil, read and reopen the first", async () => {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@acme.test");
  const { orgId, agentId } = await seedOrg(b);
  const api = phoneApi(b);
  const { channelId } = await api.dms.open(orgId, { agentId });
  if (!api.sessions) throw new Error("the shared client has no sessions");
  expect((await api.sessions.list(orgId, channelId)).sessions).toEqual([]);
  await api.chat.post(orgId, channelId, { body: "Primeira conversa", clientId: "c-1" });
  await new Promise((r) => setTimeout(r, 15));
  const started = await api.sessions.start(orgId, channelId);
  expect(started.session?.current).toBe(true);
  const { sessions } = await api.sessions.list(orgId, channelId);
  expect(sessions.map((s) => [s.id === null, s.current])).toEqual([
    [false, true],
    [true, false],
  ]);
  const first = await api.sessions.messages(orgId, channelId, "first");
  expect(first.messages.map((m) => m.body)).toEqual(["Primeira conversa"]);
  expect((await api.sessions.reopen(orgId, channelId, "first")).session?.current).toBe(true);
});

test.skipIf(!routes)(
  "the phone's call requests: readiness, my number, and the server's refusal as a code",
  async () => {
    t = await createTestServer();
    const b = browser(t);
    await signUp(b, "ana@acme.test");
    const { orgId } = await seedOrg(b);
    const api = phoneApi(b);
    if (!api.phoneCalls) throw new Error("the shared client has no phone calls");
    expect(await api.phoneCalls.ready(orgId)).toEqual({
      state: "no_line",
      canSetUp: true,
      source: "none",
      fromNumber: "",
      myNumber: null,
      myNumberVerified: false,
      useMyNumber: true,
      canVerifyNumber: false,
      canTakeOver: false,
      canEndCall: false,
    });
    expect(await api.phoneCalls.saveMyNumber("+55 11 99999-0101")).toEqual({ number: "+5511999990101" });
    expect(await api.phoneCalls.myNumber()).toEqual({ number: "+5511999990101" });
    // The sheet's "Me ligue" with no line: the server's own code, which the phone says in lay words.
    const refused = await api.phoneCalls.request(orgId, { target: "me", to: null, about: null }).catch((e) => e);
    expect(refused).toBeInstanceOf(Error);
    expect((refused as { code?: string }).code).toBe("phone.no_line");
  },
);

test.skipIf(!routes)(
  "house line plug-and-play, caller ID verification, live events, takeover, end, and byte-range recording over HTTP",
  async () => {
    const SECRET = "house-line-secret-0123456789";
    const audioBytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x10, 0x20, 0x30, 0x40]);
    const dialed: Record<string, unknown>[] = [];
    let verifyHookUrl = "";
    let callEventsUrl = "";
    let callReportUrl = "";

    mockLineServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        if (req.headers.get("authorization") !== `Bearer ${SECRET}`) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        const path = new URL(req.url).pathname;
        if (path === "/line") {
          return Response.json({
            from: "+15555550100",
            engines: ["gpt-live", "qwen"],
            capabilities: ["live", "end", "takeover_relay", "takeover_phone", "recording", "caller_id"],
          });
        }
        if (path === "/caller-id/verify") {
          const body = (await req.json()) as { report: string };
          verifyHookUrl = body.report;
          return Response.json({ code: "123456", expiresInSeconds: 600 });
        }
        if (path === "/call") {
          const body = (await req.json()) as { events: string; report: string } & Record<string, unknown>;
          dialed.push(body);
          callEventsUrl = body.events;
          callReportUrl = body.report;
          return Response.json({ sid: "CA-HTTP-1" });
        }
        if (path === "/call/CA-HTTP-1/takeover") {
          return Response.json({ wsUrl: "/call/CA-HTTP-1/stream", sampleRate: 16000, token: "up-tok" });
        }
        if (path === "/call/CA-HTTP-1/end") {
          return Response.json({ ok: true });
        }
        if (path === "/call/CA-HTTP-1/recording") {
          return new Response(audioBytes, {
            status: 200,
            headers: { "content-type": "audio/mpeg", "content-length": String(audioBytes.byteLength) },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });

    t = await createTestServer({
      env: {
        PHONE_SERVICE_URL: mockLineServer.url.toString().replace(/\/+$/, ""),
        PHONE_SERVICE_SECRET: SECRET,
      },
      // Calls on the server's own line are paid from the workspace's credits (docs/adr/doug-0035-phone-calls.md).
      zimMedia: createFakeZimMedia({ credits: 100_000 }),
    });
    const b = browser(t);
    await signUp(b, "ana@acme.test");
    const { orgId } = await seedOrg(b);
    const api = phoneApi(b);
    if (!api.phoneCalls) throw new Error("the shared client has no phone calls");

    expect(await api.phoneCalls.ready(orgId)).toMatchObject({
      state: "ready",
      source: "house",
      fromNumber: "+15555550100",
      canVerifyNumber: true,
      canTakeOver: true,
      canEndCall: true,
    });

    const verifyStart = await api.phoneCalls.verifyCallerId?.(orgId, "+14155550101");
    expect(verifyStart).toMatchObject({ number: "+14155550101", code: "123456" });
    const verifyPath = new URL(verifyHookUrl).pathname;
    expect(
      (await t.app.request(verifyPath, { method: "POST", body: JSON.stringify({ status: "verified" }) })).status,
    ).toBe(200);
    expect(await api.phoneCalls.callerId?.(orgId)).toMatchObject({
      number: "+14155550101",
      verified: true,
      useAsCallerId: true,
    });

    const placed = await api.phoneCalls.request(orgId, {
      target: "other",
      to: "+14155550199",
      name: "Sam",
      about: "Confirmar",
    });
    expect(dialed[0]).toMatchObject({ to: "+14155550199", from: "+14155550101" });

    // Unknown webhook secrets return 404 cleanly.
    const badEventRes = await t.app.request(`/api/webhooks/phone-call/${placed.call.id}/wrong/event`, {
      method: "POST",
      body: JSON.stringify({ type: "answered" }),
    });
    expect(badEventRes.status).toBe(404);

    // Live events webhook updates the call cleanly.
    const eventPath = new URL(callEventsUrl).pathname;
    expect(
      (await t.app.request(eventPath, { method: "POST", body: JSON.stringify({ type: "answered" }) })).status,
    ).toBe(200);
    expect(
      (
        await t.app.request(eventPath, {
          method: "POST",
          body: JSON.stringify({ type: "line", line: { who: "person", text: "Alô!" } }),
        })
      ).status,
    ).toBe(200);
    expect(await api.phoneCalls.get(orgId, placed.call.id)).toMatchObject({
      status: "live",
      lines: [{ who: "person", text: "Alô!" }],
    });

    // Take over & end over HTTP.
    const took = await api.phoneCalls.takeOver?.(orgId, placed.call.id, { mode: "relay", sampleRate: 16000 });
    expect(took).toMatchObject({ transport: "relay", path: "/api/phone-calls/relay", sampleRate: 16000 });
    const wrapping = await api.phoneCalls.end?.(orgId, placed.call.id);
    expect(wrapping?.status).toBe("wrapping_up");

    // Final report downloads recording and serves byte ranges.
    const reportPath = new URL(callReportUrl).pathname;
    expect(
      (
        await t.app.request(reportPath, {
          method: "POST",
          body: JSON.stringify({
            status: "ended",
            seconds: 30,
            lines: [{ who: "person", text: "Alô!" }],
            recording: true,
          }),
        })
      ).status,
    ).toBe(200);
    expect((await api.phoneCalls.get(orgId, placed.call.id)).hasRecording).toBe(true);

    const recPath = new URL(api.phoneCalls.recordingUrl?.(orgId, placed.call.id) ?? "", "http://phone.test").pathname;
    const partial = await b(recPath, { headers: { range: "bytes=0-3" } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe(`bytes 0-3/${audioBytes.byteLength}`);
    expect(Array.from(new Uint8Array(await partial.arrayBuffer()))).toEqual([0x49, 0x44, 0x33, 0x04]);

    // Caller ID toggle updates preference.
    expect(await api.phoneCalls.setUseCallerId?.(false)).toEqual({ useAsCallerId: false });
  },
);

test.skipIf(!routes)(
  "WebSocket PCM relay bridges binary PCM16 frames and JSON control frames end-to-end and burns the ticket",
  async () => {
    const SECRET = "house-line-secret-0123456789";
    const upstreamTokens: string[] = [];
    let upstreamClosed = false;
    let markUpstreamClosed!: () => void;
    const closedPromise = new Promise<void>((resolve) => {
      markUpstreamClosed = resolve;
    });

    mockLineServer = Bun.serve<{ auth: string }>({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req, srv) {
        const parsed = new URL(req.url);
        if (parsed.pathname === "/call/CA-WS-1/stream") {
          const auth = req.headers.get("authorization") ?? "";
          if (auth !== "Bearer ws-ephemeral-tok") {
            return new Response("Unauthorized", { status: 401 });
          }
          upstreamTokens.push(auth);
          return srv.upgrade(req, { data: { auth } }) ? undefined : new Response("upgrade failed", { status: 400 });
        }
        if (req.headers.get("authorization") !== `Bearer ${SECRET}`) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        if (parsed.pathname === "/line") {
          return Response.json({
            from: "+15555550100",
            engines: ["gpt-live"],
            capabilities: ["live", "end", "takeover_relay"],
          });
        }
        if (parsed.pathname === "/call") {
          return Response.json({ sid: "CA-WS-1" });
        }
        if (parsed.pathname === "/call/CA-WS-1/takeover") {
          return Response.json({ wsUrl: "/call/CA-WS-1/stream", sampleRate: 16000, token: "ws-ephemeral-tok" });
        }
        return new Response("not found", { status: 404 });
      },
      websocket: {
        open() {},
        message(ws, data) {
          if (typeof data === "string") {
            const parsed = JSON.parse(data) as { type: string };
            ws.send(JSON.stringify({ type: "ack", echoed: parsed.type }));
          } else {
            const bytes = new Uint8Array(data);
            ws.sendBinary(new Uint8Array([...bytes, 0xfe]));
          }
        },
        close() {
          upstreamClosed = true;
          markUpstreamClosed();
        },
      },
    });

    t = await createTestServer({
      env: {
        PHONE_SERVICE_URL: mockLineServer.url.toString().replace(/\/+$/, ""),
        PHONE_SERVICE_SECRET: SECRET,
      },
      zimMedia: createFakeZimMedia({ credits: 100_000 }),
    });
    appWsServer = listen(t);

    const b = browser(t);
    await signUp(b, "ws@acme.test");
    const { orgId } = await seedOrg(b);
    const api = phoneApi(b);
    if (!api.phoneCalls) throw new Error("the shared client has no phone calls");

    const placed = await api.phoneCalls.request(orgId, {
      target: "other",
      to: "+14155550199",
      about: "Teste WebSocket",
    });
    const took = await api.phoneCalls.takeOver?.(orgId, placed.call.id, { mode: "relay", sampleRate: 16000 });
    if (took?.transport !== "relay") throw new Error("expected relay transport");

    const wsUrl = `ws://127.0.0.1:${appWsServer.port}${took.path}?ticket=${encodeURIComponent(took.ticket)}`;
    const clientWs = new WebSocket(wsUrl);
    clientWs.binaryType = "arraybuffer";

    const receivedTexts: string[] = [];
    const receivedBins: Uint8Array[] = [];
    await new Promise<void>((resolve, reject) => {
      clientWs.onopen = () => resolve();
      clientWs.onerror = () => reject(new Error("ws failed to open"));
    });

    const gotBoth = new Promise<void>((resolve) => {
      clientWs.onmessage = (ev) => {
        if (typeof ev.data === "string") receivedTexts.push(ev.data);
        else receivedBins.push(new Uint8Array(ev.data as ArrayBuffer));
        if (receivedTexts.length >= 1 && receivedBins.length >= 1) resolve();
      };
    });

    clientWs.send(new Uint8Array([0x01, 0x02, 0x03, 0x04]));
    clientWs.send(JSON.stringify({ type: "mute" }));
    await Promise.race([
      gotBoth,
      Bun.sleep(3000).then(() => {
        throw new Error("timed out waiting for relayed WebSocket frames");
      }),
    ]);

    expect(upstreamTokens).toEqual(["Bearer ws-ephemeral-tok"]);
    expect(Array.from(receivedBins[0] ?? [])).toEqual([0x01, 0x02, 0x03, 0x04, 0xfe]);
    expect(JSON.parse(receivedTexts[0] ?? "{}")).toEqual({ type: "ack", echoed: "mute" });

    // Reusing a spent ticket is refused with 403.
    expect(await upgradeStatus(wsUrl, {})).toBe(403);

    clientWs.close();
    await Promise.race([closedPromise, Bun.sleep(2000)]);
    expect(upstreamClosed).toBe(true);
  },
);
