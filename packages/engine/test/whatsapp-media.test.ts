import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFakeWhatsAppGateway,
  createFfmpegWhatsAppMedia,
  createMetaCloudGateway,
  type VoiceOut,
} from "@dougbot/adapters";
import { eq, schema } from "@dougbot/db";
import {
  createFileArtifact,
  createMetaWhatsAppAccount,
  createWhatsAppAccount,
  createWhatsAppFileCache,
  deleteWhatsAppMessage,
  enrichWhatsAppAudio,
  forwardWhatsAppMessage,
  handleMetaWhatsAppWebhook,
  handleWhatsAppEvent,
  hearWhatsAppAudio,
  listWhatsAppChats,
  listWhatsAppMessages,
  META_AUDIO_MAX_BYTES,
  META_IMAGE_MAX_BYTES,
  META_VIDEO_MAX_BYTES,
  planWhatsAppSend,
  reactToWhatsAppMessage,
  sendWhatsAppDriveFile,
  sendWhatsAppFile,
  sendWhatsAppText,
  sendWhatsAppVoiceText,
  typingInWhatsAppChat,
  WHATSAPP_VIDEO_MAX_BYTES,
  type WhatsAppDeps,
  whatsappMessageFileOnDisk,
  whatsappMessageThumb,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * Files a person sends from a number go as WhatsApp's own app sends them, and what arrives plays here
 * (docs/adr/doug-0034-whatsapp-files.md, addendum 2026-11-21): the plan by type and size, ffmpeg's preparation (real
 * files, where this machine has ffmpeg), the copies kept to play in pieces, an iPhone's voice messages, reactions,
 * deleting and forwarding.
 */

let f: Fixture;
afterEach(() => f?.close());

const ffmpeg = Bun.which("ffmpeg");
const ANA = "5511999990000@s.whatsapp.net";
const AT = "2026-11-13T12:00:00Z";
let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "wa-media-test-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

/** A real file made by ffmpeg from its test sources: `args` are the output's, `name` its file. */
async function made(name: string, input: string[], args: string[]) {
  const out = join(dir, name);
  const proc = Bun.spawn(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", ...input, ...args, out], {
    stdout: "ignore",
    stderr: "pipe",
  });
  if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
  return { path: out, size: Bun.file(out).size };
}
const picture = ["-f", "lavfi", "-i", "testsrc=size=320x240:rate=10"];
const sound = ["-f", "lavfi", "-i", "sine=frequency=440:duration=1"];

const event = (name: string, data: unknown) => ({ event: name, data, instanceId: "instance-1" });
const incoming = (id: string, message: Record<string, unknown>) =>
  event("Message", {
    Info: { Chat: ANA, Sender: ANA, IsFromMe: false, ID: id, PushName: "Ana", Timestamp: AT },
    Message: message,
  });

async function connected(media: WhatsAppDeps["media"] = ffmpeg ? createFfmpegWhatsAppMedia() : null) {
  const gateway = createFakeWhatsAppGateway();
  const deps: WhatsAppDeps = {
    db: f.db,
    gateway,
    keyWrappers: [f.keyWrapper],
    pubsub: f.pubsub,
    hookBase: "http://agentes:3000",
    media,
    files: createWhatsAppFileCache({ dir: await mkdtemp(join(dir, "cache-")) }),
  };
  const account = await createWhatsAppAccount(deps, f.owner.id, f.org.id, { label: "Comercial" });
  const secret = gateway.last("connect")?.webhookUrl.split("/").at(-1) as string;
  const post = (payload: unknown) => handleWhatsAppEvent(deps, secret, payload);
  await post(event("Connected", { status: "open", jid: "5511911112222:3@s.whatsapp.net", pushName: "Ana" }));
  await post(incoming("A1", { conversation: "bom dia" }));
  const chatId = (await listWhatsAppChats(deps, f.owner.id, f.org.id, account.id)).chats[0]?.id as string;
  const send = (input: SendInput) =>
    sendWhatsAppFile(deps, f.owner.id, f.org.id, account.id, { chatId, ...input } as Parameters<
      typeof sendWhatsAppFile
    >[4]);
  const messages = async () => (await listWhatsAppMessages(deps, f.owner.id, f.org.id, account.id, chatId)).messages;
  return { gateway, deps, account, post, chatId, send, messages };
}

/** What a test sends: a file's input without its conversation, bytes or a file on disk. */
type Without<T> = T extends unknown ? Omit<T, "chatId"> : never;
type SendInput = Without<Parameters<typeof sendWhatsAppFile>[4]>;

const ascii = (bytes: Uint8Array | undefined, from: number, to: number) =>
  new TextDecoder().decode((bytes ?? new Uint8Array()).subarray(from, to));

describe("what a file goes as", () => {
  test("by its type and size, as WhatsApp's app sends it", () => {
    const plan = (mimeType: string, size = 1000, more: Partial<Parameters<typeof planWhatsAppSend>[0]> = {}) =>
      planWhatsAppSend({ mimeType, size, canPrep: true, ...more });
    expect(plan("image/jpeg")).toEqual({ kind: "image", prep: "none", why: null });
    // An iPhone's photo and video: made what the gateway takes, not sent as files.
    expect(plan("image/heic")).toEqual({ kind: "image", prep: "picture", why: null });
    expect(plan("video/quicktime")).toEqual({ kind: "video", prep: "video", why: null });
    expect(plan("video/mp4; codecs=avc1")).toEqual({ kind: "video", prep: "video", why: null });
    expect(plan("image/gif")).toEqual({ kind: "video", prep: "gif", why: null });
    expect(plan("audio/x-m4a")).toEqual({ kind: "audio", prep: "none", why: null });
    expect(plan("application/octet-stream", 10, { voice: true })).toEqual({ kind: "audio", prep: "ogg", why: null });
    expect(plan("audio/ogg", 10, { voice: true })).toEqual({ kind: "audio", prep: "none", why: null });
    expect(plan("application/pdf")).toEqual({ kind: "document", prep: "none", why: null });
    // Past what WhatsApp sends as a video or a photo: a document, and why.
    expect(plan("video/quicktime", WHATSAPP_VIDEO_MAX_BYTES + 1)).toEqual({
      kind: "document",
      prep: "none",
      why: "too_large",
    });
    expect(plan("image/png", 17 * 1024 * 1024).why).toBe("too_large");
    // The person's choice wins.
    expect(plan("video/mp4", 1000, { document: true })).toEqual({ kind: "document", prep: "none", why: null });
    // Without ffmpeg: an MP4 still goes as a video, what needs making goes as a document and says so.
    expect(plan("video/mp4", 1000, { canPrep: false }).kind).toBe("video");
    expect(plan("video/quicktime", 1000, { canPrep: false })).toEqual({
      kind: "document",
      prep: "none",
      why: "format",
    });
    expect(plan("image/heic", 1000, { canPrep: false }).why).toBe("format");
  });

  test("enforces Meta Cloud API limits, converts WebP and WebM voice, and falls back to document", () => {
    const plan = (mimeType: string, size = 1000, more: Partial<Parameters<typeof planWhatsAppSend>[0]> = {}) =>
      planWhatsAppSend({ mimeType, size, canPrep: true, provider: "meta", ...more });
    // WebP becomes JPEG for Meta (not supported as raw image); without ffmpeg it falls back to document.
    expect(plan("image/webp")).toEqual({ kind: "image", prep: "picture", why: null });
    expect(plan("image/webp", 1000, { canPrep: false })).toEqual({ kind: "document", prep: "none", why: "format" });
    // Stricter Meta limits: 5 MB image, 16 MB video, 16 MB audio.
    expect(plan("image/jpeg", META_IMAGE_MAX_BYTES)).toEqual({ kind: "image", prep: "none", why: null });
    expect(plan("image/jpeg", META_IMAGE_MAX_BYTES + 1)).toEqual({
      kind: "document",
      prep: "none",
      why: "too_large",
    });
    expect(plan("video/mp4", META_VIDEO_MAX_BYTES)).toEqual({ kind: "video", prep: "video", why: null });
    expect(plan("video/mp4", META_VIDEO_MAX_BYTES + 1)).toEqual({
      kind: "document",
      prep: "none",
      why: "too_large",
    });
    // WebM or recorded voice messages convert to Ogg Opus with ffmpeg; unsupported audio without ffmpeg goes as doc.
    expect(plan("audio/webm; codecs=opus", 1000, { voice: true })).toEqual({ kind: "audio", prep: "ogg", why: null });
    expect(plan("audio/webm", 1000, { canPrep: false })).toEqual({ kind: "document", prep: "none", why: "format" });
    expect(plan("audio/mpeg")).toEqual({ kind: "audio", prep: "none", why: null });
    expect(plan("audio/mpeg", META_AUDIO_MAX_BYTES + 1)).toEqual({
      kind: "document",
      prep: "none",
      why: "too_large",
    });
  });

  test("without ffmpeg an iPhone's video goes as a document that says why, never as a broken video", async () => {
    f = await setup();
    const { gateway, send } = await connected(null);
    const sent = await send({ bytes: new Uint8Array(2048), mimeType: "video/quicktime", fileName: "IMG_0001.MOV" });
    expect([sent.kind, sent.why]).toEqual(["document", "format"]);
    expect(gateway.last("file")).toMatchObject({ kind: "document", fileName: "IMG_0001.MOV", size: 2048 });
  });
});

describe.skipIf(!ffmpeg)("each kind through the gateway, made by ffmpeg", () => {
  test("an iPhone's H.264 QuickTime goes as a real MP4 video, plays here at once, with its first frame", async () => {
    f = await setup();
    const { gateway, deps, account, send, messages } = await connected();
    const mov = await made(
      "clip.mov",
      [...picture, ...sound],
      ["-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"],
    );
    const sent = await send({ ...mov, mimeType: "video/quicktime", fileName: "IMG_0002.MOV", caption: "olha" });
    expect([sent.kind, sent.why]).toEqual(["video", null]);
    const call = gateway.last("file");
    expect(call).toMatchObject({ kind: "video", mimeType: "video/mp4", fileName: "IMG_0002.mp4", caption: "olha" });
    // The gateway checks the bytes: an MP4's own box and brand, not QuickTime's.
    expect(ascii(call?.head, 4, 12)).toBe("ftypisom");

    const video = (await messages())[0];
    expect(video).toMatchObject({ kind: "video", body: "olha", thumb: true });
    // Kept as sent: it plays without asking WhatsApp, and its first frame is made from it.
    const file = await whatsappMessageFileOnDisk(deps, f.owner.id, f.org.id, account.id, video?.id as string);
    expect(file.mimeType).toBe("video/mp4");
    expect(gateway.last("download")).toBeUndefined();
    const thumb = await whatsappMessageThumb(deps, f.owner.id, f.org.id, account.id, video?.id as string);
    const jpeg = thumb && "path" in thumb ? new Uint8Array(await Bun.file(thumb.path).arrayBuffer()) : null;
    expect([jpeg?.[0], jpeg?.[1]]).toEqual([0xff, 0xd8]);
  });

  test("a video WhatsApp's phones may not play (MPEG-4 part 2) is made H.264", async () => {
    f = await setup();
    const { gateway, deps, account, send, messages } = await connected();
    const avi = await made("old.avi", picture, ["-t", "1", "-c:v", "mpeg4", "-an"]);
    const sent = await send({ ...avi, mimeType: "video/x-msvideo", fileName: "old.avi" });
    expect([sent.kind, gateway.last("file")?.mimeType]).toEqual(["video", "video/mp4"]);
    // What went is what is kept here: read back by ffmpeg, it is H.264.
    const video = (await messages())[0];
    const file = await whatsappMessageFileOnDisk(deps, f.owner.id, f.org.id, account.id, video?.id as string);
    expect((await createFfmpegWhatsAppMedia()?.probe(file.path))?.video).toBe("h264");
  });

  test("a picture of another type (BMP, as a HEIC) goes as a JPEG photo", async () => {
    f = await setup();
    const { gateway, send } = await connected();
    const bmp = await made("photo.bmp", picture, ["-frames:v", "1"]);
    const sent = await send({ ...bmp, mimeType: "image/bmp", fileName: "IMG_0003.BMP" });
    expect(sent.kind).toBe("image");
    const call = gateway.last("file");
    expect(call).toMatchObject({ kind: "image", mimeType: "image/jpeg", fileName: "IMG_0003.jpg" });
    expect([call?.head?.[0], call?.head?.[1]]).toEqual([0xff, 0xd8]);
  });

  test("a JPEG, a recording and a PDF go as a photo, a voice message and a document, and a reply quotes", async () => {
    f = await setup();
    const { gateway, send, messages } = await connected();
    const first = (await messages())[0];
    const jpeg = await made("photo.jpg", picture, ["-frames:v", "1"]);
    expect((await send({ ...jpeg, mimeType: "image/jpeg", fileName: "a.jpg", replyToId: first?.id })).kind).toBe(
      "image",
    );
    expect(gateway.last("file")).toMatchObject({ kind: "image", replyTo: "A1" });
    const m4a = await made("voice.m4a", sound, ["-c:a", "aac"]);
    expect((await send({ ...m4a, mimeType: "audio/mp4", fileName: "voice.m4a", voice: true })).kind).toBe("audio");
    expect(
      (await send({ bytes: new TextEncoder().encode("%PDF-1.4"), mimeType: "application/pdf", fileName: "p.pdf" }))
        .kind,
    ).toBe("document");
    // The person chose a document: a video keeps its full quality.
    const mp4 = await made("full.mp4", picture, ["-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p"]);
    const chosen = await send({ ...mp4, mimeType: "video/mp4", fileName: "full.mp4", document: true });
    expect([chosen.kind, gateway.last("file")?.size]).toEqual(["document", mp4.size]);
    const photo = (await messages()).find((m) => m.kind === "image");
    expect(photo?.quote).toMatchObject({ body: "bom dia", fromMe: false });
  });
});

describe("what arrives plays here", () => {
  test.skipIf(!ffmpeg)("a voice message in Ogg Opus is played as an M4A an iPhone opens, made once", async () => {
    f = await setup();
    const { gateway, deps, account, post, messages } = await connected();
    const ogg = await made("voice.ogg", sound, ["-c:a", "libopus"]);
    gateway.download = {
      mimeType: "audio/ogg",
      bytes: new Uint8Array(await Bun.file(ogg.path).arrayBuffer()),
    };
    await post(incoming("V1", { audioMessage: { mimetype: "audio/ogg; codecs=opus", PTT: true, seconds: 1 } }));
    const voice = (await messages()).find((m) => m.kind === "audio");
    const read = (as?: "m4a") =>
      whatsappMessageFileOnDisk(deps, f.owner.id, f.org.id, account.id, voice?.id as string, as ? { as } : {});
    const original = await read();
    expect(original.mimeType).toBe("audio/ogg; codecs=opus");
    const m4a = await read("m4a");
    expect(m4a.mimeType).toBe("audio/mp4");
    expect(ascii(new Uint8Array(await Bun.file(m4a.path).slice(0, 12).arrayBuffer()), 4, 8)).toBe("ftyp");
    await read("m4a");
    // Fetched from WhatsApp once, whatever was asked after.
    expect(gateway.calls.filter((c) => c.op === "download")).toHaveLength(1);
  });

  test("a video's small picture is the one WhatsApp sent with it, without fetching the video", async () => {
    f = await setup();
    const { gateway, deps, account, post, messages } = await connected(null);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]).toString("base64");
    await post(
      incoming("W1", {
        videoMessage: { mimetype: "video/mp4", seconds: 12, JPEGThumbnail: jpeg, width: 720, height: 1280 },
      }),
    );
    const video = (await messages()).find((m) => m.kind === "video");
    expect(video).toMatchObject({ thumb: true, size: { width: 720, height: 1280 }, media: { seconds: 12 } });
    const thumb = await whatsappMessageThumb(deps, f.owner.id, f.org.id, account.id, video?.id as string);
    expect(thumb && "bytes" in thumb ? thumb.bytes[0] : null).toBe(0xff);
    expect(gateway.last("download")).toBeUndefined();
  });

  test("asked together, the pieces of one file fetch it from WhatsApp once", async () => {
    f = await setup();
    const { gateway, deps, account, post, messages } = await connected(null);
    await post(incoming("D1", { documentMessage: { mimetype: "application/pdf", fileName: "x.pdf" } }));
    const doc = (await messages()).find((m) => m.kind === "document");
    const read = () => whatsappMessageFileOnDisk(deps, f.owner.id, f.org.id, account.id, doc?.id as string);
    const all = await Promise.all([read(), read(), read(), read()]);
    expect(new Set(all.map((a) => a.path)).size).toBe(1);
    expect(gateway.calls.filter((c) => c.op === "download")).toHaveLength(1);
  });
});

describe("reactions, deleting, forwarding and recording", () => {
  test("theirs and ours show on the message, one per person, and an empty one takes it back", async () => {
    f = await setup();
    const { gateway, deps, account, post, messages } = await connected(null);
    const reaction = (id: string, emoji: string) =>
      post(incoming(id, { reactionMessage: { key: { ID: "A1" }, text: emoji } }));
    await reaction("R1", "❤️");
    const first = (await messages()).find((m) => m.body === "bom dia");
    expect(first?.reactions).toEqual([{ emoji: "❤️", count: 1, mine: false }]);
    await reactToWhatsAppMessage(deps, f.owner.id, f.org.id, account.id, first?.id as string, "❤️");
    expect(gateway.last("react")).toMatchObject({ id: "A1", fromMe: false, emoji: "❤️" });
    expect((await messages()).find((m) => m.id === first?.id)?.reactions).toEqual([
      { emoji: "❤️", count: 2, mine: true },
    ]);
    await reaction("R2", "");
    await reactToWhatsAppMessage(deps, f.owner.id, f.org.id, account.id, first?.id as string, "👍");
    expect((await messages()).find((m) => m.id === first?.id)?.reactions).toEqual([
      { emoji: "👍", count: 1, mine: true },
    ]);
  });

  test("only our own messages are deleted for everyone", async () => {
    f = await setup();
    const { gateway, deps, account, chatId, messages } = await connected(null);
    await sendWhatsAppText(deps, f.owner.id, f.org.id, account.id, { chatId, text: "ops" });
    const ours = (await messages()).find((m) => m.body === "ops");
    const theirs = (await messages()).find((m) => m.body === "bom dia");
    await expect(deleteWhatsAppMessage(deps, f.owner.id, f.org.id, account.id, theirs?.id as string)).rejects.toThrow();
    await deleteWhatsAppMessage(deps, f.owner.id, f.org.id, account.id, ours?.id as string);
    expect(gateway.last("revoke")).toMatchObject({ chat: ANA, id: "SENT1" });
    expect((await messages()).find((m) => m.id === ours?.id)).toMatchObject({ kind: "deleted", body: "" });
  });

  test("a text and a file are forwarded as what they are", async () => {
    f = await setup();
    const { gateway, deps, account, post, chatId, messages } = await connected(null);
    await post(
      event("Message", {
        Info: {
          Chat: "5511888880000@s.whatsapp.net",
          Sender: "5511888880000@s.whatsapp.net",
          ID: "B1",
          PushName: "Bia",
          Timestamp: AT,
        },
        Message: { conversation: "oi" },
      }),
    );
    const bia = (await listWhatsAppChats(deps, f.owner.id, f.org.id, account.id)).chats.find((c) => c.name === "Bia");
    const text = (await messages()).find((m) => m.body === "bom dia");
    await forwardWhatsAppMessage(deps, f.owner.id, f.org.id, account.id, text?.id as string, [bia?.id as string]);
    expect(gateway.last("send")).toMatchObject({ to: "5511888880000@s.whatsapp.net", text: "bom dia" });
    await post(incoming("P1", { imageMessage: { mimetype: "image/jpeg", caption: "foto" } }));
    const photo = (await messages()).find((m) => m.kind === "image");
    await forwardWhatsAppMessage(deps, f.owner.id, f.org.id, account.id, photo?.id as string, [bia?.id as string]);
    expect(gateway.last("file")).toMatchObject({ kind: "image", caption: "foto", to: "5511888880000@s.whatsapp.net" });
    expect(chatId).toBeTruthy();
    // The same conversation twice is one; more than WhatsApp's five is refused.
    const many = Array.from({ length: 6 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`);
    await expect(
      forwardWhatsAppMessage(deps, f.owner.id, f.org.id, account.id, text?.id as string, many),
    ).rejects.toThrow();
  });

  test('holding the mic tells the other side "recording audio"', async () => {
    f = await setup();
    const { gateway, deps, account, chatId } = await connected(null);
    await typingInWhatsAppChat(deps, f.owner.id, f.org.id, account.id, chatId, true, true);
    expect(gateway.last("typing")).toMatchObject({ typing: true, recording: true });
  });

  test("auto-transcribing the latest audio updates the chat preview text too", async () => {
    f = await setup();
    const { deps, account, post, chatId } = await connected(null);
    await post(incoming("V_LATEST", { audioMessage: { mimetype: "audio/ogg; codecs=opus", PTT: true, seconds: 4 } }));
    const [accountRow] = await f.db
      .select()
      .from(schema.whatsappAccounts)
      .where(eq(schema.whatsappAccounts.id, account.id));
    expect(accountRow).toBeDefined();
    if (!accountRow) return;
    const heard = await hearWhatsAppAudio(
      {
        ...deps,
        speech: () => [
          {
            id: "local",
            model: "fake",
            nanoUsdPerHour: 0,
            minBilledSeconds: 0,
            file: async () => ({ text: "oi quero fechar o plano" }),
          },
        ],
      },
      accountRow,
      { id: chatId },
    );
    expect(heard).toBe(1);
    const chats = (await listWhatsAppChats(deps, f.owner.id, f.org.id, account.id)).chats;
    expect(chats[0]?.lastText).toBe("oi quero fechar o plano");
  });
});

describe.skipIf(!ffmpeg)("Meta Cloud API real ffmpeg media, voice notes, and Drive files", () => {
  test("converts WebM voice notes & ElevenLabs MP3 to Ogg Opus PTT, WebP & Drive BMP to JPEG, and serves cache", async () => {
    f = await setup();
    const uploads: { type: unknown; mime: string; head: Uint8Array }[] = [];
    const payloads: unknown[] = [];
    let downloads = 0;
    let seq = 0;
    const inboundOgg = await made("in-meta.ogg", sound, ["-c:a", "libopus"]);
    const inboundOggBytes = new Uint8Array(await Bun.file(inboundOgg.path).arrayBuffer());
    const metaGateway = createMetaCloudGateway({
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/media")) {
          const body = init?.body as FormData;
          const file = body.get("file") as Blob;
          uploads.push({
            type: body.get("type"),
            mime: file.type,
            head: new Uint8Array(await file.slice(0, 16).arrayBuffer()),
          });
          return Response.json({ id: `meta-media-${++seq}` });
        }
        if (url.endsWith("/messages")) {
          payloads.push(JSON.parse(String(init?.body)));
          return Response.json({ messages: [{ id: `wamid.OUT${++seq}` }] });
        }
        if (url === "https://lookaside.fbsbx.com/audio/in-voice-1") {
          downloads++;
          return new Response(inboundOggBytes, { headers: { "content-type": "audio/ogg" } });
        }
        if (url.endsWith("/in-voice-1")) {
          return Response.json({ url: "https://lookaside.fbsbx.com/audio/in-voice-1", mime_type: "audio/ogg" });
        }
        downloads++;
        return new Response("unexpected", { status: 500 });
      }) as typeof fetch,
    });

    const mp3 = await made("tts.mp3", sound, ["-c:a", "libmp3lame"]);
    const mp3Bytes = new Uint8Array(await Bun.file(mp3.path).arrayBuffer());
    const voiceOut: VoiceOut = {
      id: "elevenlabs",
      stream: () => {
        throw new Error("not streamed");
      },
      speak: async () => ({ bytes: mp3Bytes, mimeType: "audio/mpeg" }),
      voices: async () => [],
      preview: async () => null,
    };

    const deps: WhatsAppDeps & { artifacts?: typeof f.artifactDeps } = {
      db: f.db,
      gateway: null,
      metaGateway,
      keyWrappers: [f.keyWrapper],
      pubsub: f.pubsub,
      hookBase: "http://agentes:3000",
      media: createFfmpegWhatsAppMedia(),
      files: createWhatsAppFileCache({ dir: await mkdtemp(join(dir, "meta-cache-")) }),
      voiceOut,
      artifacts: f.artifactDeps,
    };

    const created = await createMetaWhatsAppAccount(deps, f.owner.id, f.org.id, {
      label: "Oficial",
      phoneNumberId: "109876543210",
      accessToken: "EAAG-test",
    });
    const secret = created.webhookPath.split("/").at(-1) as string;
    await handleMetaWhatsAppWebhook(
      deps,
      secret,
      JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "waba-1",
            changes: [
              {
                field: "messages",
                value: {
                  metadata: { phone_number_id: "109876543210", display_phone_number: "+55 11 91111-2222" },
                  contacts: [{ profile: { name: "Ana" }, wa_id: "5511999990000" }],
                  messages: [
                    {
                      id: "wamid.IN1",
                      from: "5511999990000",
                      timestamp: "1763035200",
                      type: "text",
                      text: { body: "oi" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      }),
      undefined,
    );
    const chatId = (await listWhatsAppChats(deps, f.owner.id, f.org.id, created.account.id)).chats[0]?.id as string;

    // 1. WebM microphone recording -> converted to mono Ogg Opus (`OggS`), `voice: true`, cached on disk, M4A for iOS.
    const webm = await made("mic.webm", sound, ["-c:a", "libopus"]);
    const voiceSent = await sendWhatsAppFile(deps, f.owner.id, f.org.id, created.account.id, {
      chatId,
      ...webm,
      mimeType: "audio/webm; codecs=opus",
      fileName: "voice.webm",
      voice: true,
    });
    expect(voiceSent.kind).toBe("audio");
    expect(uploads[0]?.type).toBe("audio/ogg");
    expect(ascii(uploads[0]?.head, 0, 4)).toBe("OggS");
    expect(payloads[0]).toMatchObject({ type: "audio", audio: { voice: true } });

    const [storedVoice] = await f.db
      .select()
      .from(schema.whatsappMessages)
      .where(eq(schema.whatsappMessages.id, voiceSent.messageId as string));
    expect((storedVoice?.raw as { audioMessage?: { ptt?: boolean } })?.audioMessage?.ptt).toBe(true);
    expect(storedVoice?.media?.seconds).toBe(1);
    const voiceView = (
      await listWhatsAppMessages(deps, f.owner.id, f.org.id, created.account.id, chatId)
    ).messages.find((m) => m.id === voiceSent.messageId);
    expect(voiceView?.wave).toHaveLength(64);
    expect(Math.max(...(voiceView?.wave ?? [0]))).toBeGreaterThan(0);
    expect(voiceView?.media).toMatchObject({ mimeType: "audio/ogg", fileName: null, seconds: 1 });

    const cachedM4a = await whatsappMessageFileOnDisk(
      deps,
      f.owner.id,
      f.org.id,
      created.account.id,
      voiceSent.messageId as string,
      { as: "m4a" },
    );
    expect(cachedM4a.mimeType).toBe("audio/mp4");
    expect(downloads).toBe(0);

    // 2. WebP image on Meta -> converted to JPEG (`0xff 0xd8`).
    const webp = await made("pic.webp", picture, ["-frames:v", "1"]);
    const picSent = await sendWhatsAppFile(deps, f.owner.id, f.org.id, created.account.id, {
      chatId,
      ...webp,
      mimeType: "image/webp",
      fileName: "foto.webp",
    });
    expect(picSent.kind).toBe("image");
    expect(uploads[1]?.type).toBe("image/jpeg");
    expect([uploads[1]?.head[0], uploads[1]?.head[1]]).toEqual([0xff, 0xd8]);

    // 3. TTS voice-text on Meta -> ElevenLabs MP3 converted to Ogg Opus (`OggS`) + cached on disk.
    const ttsSent = await sendWhatsAppVoiceText(deps, f.owner.id, f.org.id, created.account.id, {
      chatId,
      text: "Oi Ana",
    });
    expect(uploads[2]?.type).toBe("audio/ogg");
    expect(ascii(uploads[2]?.head, 0, 4)).toBe("OggS");
    expect(payloads[2]).toMatchObject({ type: "audio", audio: { voice: true } });
    const cachedTts = await whatsappMessageFileOnDisk(
      deps,
      f.owner.id,
      f.org.id,
      created.account.id,
      ttsSent.messageId as string,
    );
    expect(cachedTts.mimeType).toContain("audio/ogg");
    expect(downloads).toBe(0);
    const ttsView = (await listWhatsAppMessages(deps, f.owner.id, f.org.id, created.account.id, chatId)).messages.find(
      (m) => m.id === ttsSent.messageId,
    );
    expect(ttsView?.wave).toHaveLength(64);
    expect(Math.max(...(ttsView?.wave ?? [0]))).toBeGreaterThan(0);
    expect(ttsView?.media).toMatchObject({ mimeType: "audio/ogg", fileName: null, seconds: 1 });

    // 4. Drive `.bmp` artifact sent through `sendWhatsAppDriveFile` -> prepared as JPEG (`kind: "image"`).
    const bmp = await made("drive.bmp", picture, ["-frames:v", "1"]);
    const artifact = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "drive.bmp",
      name: "drive.bmp",
      contentType: "image/bmp",
      channelId: f.general.id,
      bytes: new Uint8Array(await Bun.file(bmp.path).arrayBuffer()),
    });
    const driveSent = await sendWhatsAppDriveFile(deps, f.owner.id, f.org.id, created.account.id, {
      chatId,
      artifactId: artifact.id,
      caption: "do drive",
    });
    expect(driveSent.kind).toBe("image");
    expect(uploads[3]?.type).toBe("image/jpeg");
    expect([uploads[3]?.head[0], uploads[3]?.head[1]]).toEqual([0xff, 0xd8]);

    // 5. Inbound Meta audio webhook -> enriched with 64-bar waveform, duration, and warmed disk cache.
    await handleMetaWhatsAppWebhook(
      deps,
      secret,
      JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "waba-1",
            changes: [
              {
                field: "messages",
                value: {
                  metadata: { phone_number_id: "109876543210", display_phone_number: "+55 11 91111-2222" },
                  contacts: [{ profile: { name: "Ana" }, wa_id: "5511999990000" }],
                  messages: [
                    {
                      id: "wamid.IN_VOICE1",
                      from: "5511999990000",
                      timestamp: "1763035260",
                      type: "audio",
                      audio: { id: "in-voice-1", mime_type: "audio/ogg; codecs=opus", voice: true },
                    },
                  ],
                },
              },
            ],
          },
        ],
      }),
      undefined,
    );
    const [accountRow] = await f.db
      .select()
      .from(schema.whatsappAccounts)
      .where(eq(schema.whatsappAccounts.id, created.account.id));
    expect(accountRow).toBeDefined();
    const inboundMsg = (
      await listWhatsAppMessages(deps, f.owner.id, f.org.id, created.account.id, chatId)
    ).messages.find((m) => m.kind === "audio" && !m.fromMe);
    expect(inboundMsg).toBeDefined();
    if (accountRow && inboundMsg) {
      await enrichWhatsAppAudio(deps, accountRow, chatId, inboundMsg.id);
      const updatedInbound = (
        await listWhatsAppMessages(deps, f.owner.id, f.org.id, created.account.id, chatId)
      ).messages.find((m) => m.id === inboundMsg.id);
      expect(updatedInbound?.wave).toHaveLength(64);
      expect(Math.max(...(updatedInbound?.wave ?? [0]))).toBeGreaterThan(0);
      expect(updatedInbound?.media).toMatchObject({ mimeType: "audio/ogg; codecs=opus", fileName: null, seconds: 1 });
      const inboundM4a = await whatsappMessageFileOnDisk(
        deps,
        f.owner.id,
        f.org.id,
        created.account.id,
        inboundMsg.id,
        {
          as: "m4a",
        },
      );
      expect(inboundM4a.mimeType).toBe("audio/mp4");
      expect(downloads).toBe(1);
    }
  });
});
