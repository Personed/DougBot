import { afterEach, expect, test } from "bun:test";
import { createFakePushSender } from "@talos/adapters";
import {
  addChannelMember,
  createFileArtifact,
  createJobHandlers,
  drainOutbox,
  listChannels,
  listDms,
  listMembers,
  listNotifications,
  openDm,
  postPersonMessage,
  previewMediaKind,
  readableBody,
  readableWords,
  registerPushDevice,
  renderPush,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/** A message of only files (a photo sent with no words) is never listed as nothing: lists, notifications and push. */

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

/** A 3×2 PNG's first bytes: what `imageSize` reads. */
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 3, 0, 0, 0, 2, 8, 6, 0,
  0, 0,
]);

const photo = (title: string) => ({ artifacts: [{ id: "a", version: 1, title }] });

test("a message of only files is listed by its first file; words, media and voice keep their own rule", () => {
  expect(readableBody("", photo("IMG_2041.HEIC"))).toBe("IMG_2041.HEIC");
  expect(previewMediaKind("", photo("IMG_2041.HEIC"))).toBe("photo");
  expect(previewMediaKind("", { artifacts: [{ id: "a", title: "colada", width: 3, height: 2 }] })).toBe("photo");
  expect(previewMediaKind("", photo("contrato.pdf"))).toBe("file");
  expect(previewMediaKind("olha", photo("contrato.pdf"))).toBeNull();
  expect(readableBody("olha", photo("contrato.pdf"))).toBe("olha");
  expect(previewMediaKind("", { artifacts: [] })).toBeNull();
  // A file's name is never read aloud as what someone said.
  expect(readableWords("", photo("contrato.pdf"))).toBe("");
});

test("a push for a photo alone says photo in the phone's language; another file is quoted by its name", () => {
  const base = { kind: "dm", waiting: false, actorName: "Ana" };
  expect(renderPush("pt-BR", { ...base, text: "IMG_2041.jpg", media: "photo" }).body).toBe("📷 Foto");
  expect(renderPush("en", { ...base, text: "IMG_2041.jpg", media: "photo" }).body).toBe("📷 Photo");
  expect(renderPush("ja", { ...base, media: "photo" }).body).toBe("📷 写真");
  expect(renderPush("pt-BR", { ...base, text: "contrato.pdf", media: "file" }).body).toBe("contrato.pdf");
});

test("channel list, DM list, the inbox and the phone's push all say a photo sent with no words", async () => {
  f = await setup();
  const fx = f;
  const bia = await addMember(fx.db, fx.org.id, "member", "bia");
  await listMembers(fx.db, fx.org.id);
  await addChannelMember(fx.db, fx.owner.id, fx.org.id, fx.general.id, { userId: bia.id });
  await registerPushDevice(fx.db, bia.id, { token: "b1a0".repeat(16), platform: "ios", locale: "pt-BR" });
  const push = createFakePushSender({});
  const handlers = createJobHandlers({ ...fx.jobDeps, push });
  const sendPhoto = async (channelId: string, name: string) => {
    const file = await createFileArtifact(fx.artifactDeps, { type: "person", userId: fx.owner.id }, fx.org.id, {
      title: name,
      name,
      bytes: PNG,
      contentType: "image/png",
      channelId,
    });
    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, channelId, {
      body: "",
      attachments: [file.id],
    });
    await drainOutbox(fx.db, handlers);
  };

  await sendPhoto(fx.general.id, "foto.png");
  const general = (await listChannels(fx.db, bia.id, fx.org.id)).find((c) => c.id === fx.general.id);
  expect(general?.lastMessage).toMatchObject({
    preview: "foto.png",
    mediaKind: "photo",
    meta: { file: { kind: "photo", name: "foto.png" } },
  });

  const dm = await openDm(fx.db, fx.owner.id, fx.org.id, { userId: bia.id });
  await sendPhoto(dm.id, "praia.png");
  const summary = (await listDms(fx.db, bia.id, fx.org.id)).find((d) => d.channelId === dm.id);
  expect(summary?.lastMessage).toMatchObject({ body: "praia.png", mediaKind: "photo" });
  const inbox = await listNotifications({ db: fx.db, pubsub: fx.pubsub }, bia.id, fx.org.id);
  expect(inbox.items.find((n) => n.kind === "dm")?.latest).toMatchObject({ text: "praia.png", media: "photo" });
  expect(push.sent.map((m) => m.body)).toContain("📷 Foto");
});
