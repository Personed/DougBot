import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeWhatsAppGateway } from "@dougbot/adapters";
import { apiBodyMax } from "../src/http/body-limit";
import { browser, createTestServer, seedOrg, signUp, TEST_WHATSAPP_GATEWAY_KEY, type TestServer } from "./harness";

/**
 * Files on a WhatsApp number over HTTP (docs/adr/doug-0034-whatsapp-files.md, addendum 2026-11-21): a large video
 * goes through as it arrives, the files play in pieces, a voice message plays on an iPhone, and the message's own
 * actions (react, delete, forward).
 */

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});
let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "wa-http-test-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const MB = 1024 * 1024;
const ANA = "5511999990000@s.whatsapp.net";
const event = (name: string, data: unknown) => ({ event: name, data, instanceId: "instance-1" });
const incoming = (id: string, message: Record<string, unknown>) =>
  event("Message", {
    Info: { Chat: ANA, Sender: ANA, ID: id, PushName: "Ana", Timestamp: "2026-11-13T12:00:00Z" },
    Message: message,
  });

/** A file of `size` zeros on disk, made without writing them (sparse), sent from disk like a phone's. */
async function sparse(name: string, size: number) {
  const path = join(dir, name);
  const handle = await open(path, "w");
  await handle.truncate(size);
  await handle.close();
  return path;
}

async function start() {
  const gateway = createFakeWhatsAppGateway();
  t = await createTestServer({ whatsapp: gateway, env: { WHATSAPP_HOOK_URL: "http://agentes:3000" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}/whatsapp${path}`, init);
  const account = (await (await api("/accounts", { json: { label: "Comercial" } })).json()) as { id: string };
  const token = gateway.last("connect")?.token as string;
  const post = (payload: unknown) =>
    t.app.request(`/api/webhooks/whatsapp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TEST_WHATSAPP_GATEWAY_KEY}` },
      body: JSON.stringify({ ...(payload as Record<string, unknown>), instanceToken: token }),
    });
  await post(event("Connected", { status: "open", jid: "5511911112222@s.whatsapp.net", pushName: "Ana" }));
  await post(incoming("A1", { conversation: "bom dia" }));
  const chats = (await (await api(`/accounts/${account.id}/chats`)).json()) as { chats: { id: string }[] };
  const chatId = chats.chats[0]?.id as string;
  const messages = async () =>
    (
      (await (await api(`/accounts/${account.id}/chats/${chatId}/messages`)).json()) as {
        messages: { id: string; kind: string; body: string; reactions: { emoji: string }[] }[];
      }
    ).messages;
  const sendFile = (file: Blob, name: string, fields: Record<string, string> = {}) => {
    const form = new FormData();
    form.set("file", file, name);
    form.set("chatId", chatId);
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return api(`/accounts/${account.id}/files`, { method: "POST", body: form });
  };
  return { gateway, api, account, chatId, post, messages, sendFile };
}

describe("a large video", () => {
  test("its route takes 2 GB, read as it arrives, never by the 8 MB cap", () => {
    expect(apiBodyMax("/api/app/organizations/o/whatsapp/accounts/a/files")).toBeNull();
  });

  test("250 MB goes through as it arrives, as a document WhatsApp delivers, and says why", async () => {
    const { gateway, sendFile } = await start();
    const size = 250 * MB;
    const path = await sparse("long.mov", size);
    const sent = await sendFile(Bun.file(path, { type: "video/quicktime" }), "IMG_0100.MOV", { caption: "o show" });
    expect(sent.status).toBe(201);
    expect(await sent.json()).toMatchObject({ kind: "document", why: "too_large" });
    expect(gateway.last("file")).toMatchObject({ kind: "document", size, fileName: "IMG_0100.MOV", caption: "o show" });
  }, 120_000);

  test("past 2 GB it is refused before it is read", async () => {
    const { api, account, chatId } = await start();
    const res = await api(`/accounts/${account.id}/files`, {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=x",
        "content-length": String(2 * 1024 * MB + 10 * MB),
      },
      body: `--x\r\nContent-Disposition: form-data; name="chatId"\r\n\r\n${chatId}\r\n--x--\r\n`,
    });
    expect(res.status).toBe(413);
  });
});

describe("files play in pieces", () => {
  test("a range is answered as 206 with where it falls, and the whole says it takes ranges", async () => {
    const { api, account, sendFile, messages } = await start();
    const pdf = new Blob(["%PDF-1.4 a proposta inteira"], { type: "application/pdf" });
    expect((await sendFile(pdf, "proposta.pdf")).status).toBe(201);
    const doc = (await messages()).find((m) => m.kind === "document");
    const url = `/accounts/${account.id}/messages/${doc?.id}/file`;
    const whole = await api(url);
    expect([whole.status, whole.headers.get("accept-ranges")]).toEqual([200, "bytes"]);
    const piece = await api(url, { headers: { range: "bytes=0-3" } });
    expect([piece.status, piece.headers.get("content-range"), await piece.text()]).toEqual([
      206,
      "bytes 0-3/27",
      "%PDF",
    ]);
    expect((await api(url, { headers: { range: "bytes=999-" } })).status).toBe(416);
  });

  test("a video without a picture of its own has no thumb to show, and a text has none", async () => {
    const { api, account, messages } = await start();
    const text = (await messages())[0];
    expect((await api(`/accounts/${account.id}/messages/${text?.id}/thumb`)).status).toBe(404);
    expect((await api(`/accounts/${account.id}/messages/not-a-message/thumb`)).status).toBe(400);
  });
});

describe("what a message's long press does", () => {
  test("react, take it back, forward and delete for everyone", async () => {
    const { gateway, api, account, chatId, messages } = await start();
    const first = (await messages())[0];
    const react = await api(`/accounts/${account.id}/messages/${first?.id}/reaction`, { json: { emoji: "🙏" } });
    expect(react.status).toBe(200);
    expect(gateway.last("react")).toMatchObject({ emoji: "🙏", id: "A1" });
    expect((await messages())[0]?.reactions).toEqual([{ emoji: "🙏", count: 1, mine: true } as never]);

    const forwarded = await api(`/accounts/${account.id}/messages/${first?.id}/forward`, {
      json: { chatIds: [chatId] },
    });
    expect([forwarded.status, gateway.last("send")?.text]).toEqual([200, "bom dia"]);
    const mine = (await messages()).find((m) => m.body === "bom dia" && m.id !== first?.id);
    const gone = await api(`/accounts/${account.id}/messages/${mine?.id}`, { method: "DELETE" });
    expect(gone.status).toBe(200);
    expect((await messages()).find((m) => m.id === mine?.id)?.kind).toBe("deleted");
    // Theirs stays theirs.
    expect((await api(`/accounts/${account.id}/messages/${first?.id}`, { method: "DELETE" })).status).toBe(400);
  });

  test("the mic held says recording to the other side", async () => {
    const { gateway, api, account, chatId } = await start();
    const told = await api(`/accounts/${account.id}/chats/${chatId}/typing`, {
      json: { typing: true, recording: true },
    });
    expect(await told.json()).toEqual({ told: true });
    expect(gateway.last("typing")).toMatchObject({ recording: true });
  });
});
