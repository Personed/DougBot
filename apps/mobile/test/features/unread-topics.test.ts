import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { channelTopics } from "@talos/client";
import { unreadReplies } from "@talos/client/lib/unread-threads";
import { resources } from "@talos/i18n";
import i18next from "i18next";
import { unreadTopicsHref, unreadTopicsLabel } from "../../src/features/chat/unread-topics";
import { thread } from "./fixtures";

const source = (file: string) => readFileSync(join(import.meta.dir, "../../src/features/chat", file), "utf8");

test("the indicator opens one topic directly, several as a channel list and none when caught up", () => {
  const newest = thread({ id: "new", unread: 36, replyCount: 48 });
  const oldest = thread({ id: "old", state: "closed", unread: 1 });
  const first = { threads: [newest, thread({ id: "seen", unread: 0 })], nextCursor: "older" };
  const older = { threads: [oldest], nextCursor: null };
  expect(unreadTopicsHref("c1", channelTopics("c1", first).unread)).toBeNull();
  const pending = channelTopics("c1", first, older).unread;
  expect(unreadTopicsHref("c1", pending)).toBe("/unread-topics/c1");
  expect(pending.map((item) => unreadTopicsHref("c1", [item]))).toEqual(["/chat/c1?thread=new", "/chat/c1?thread=old"]);
  expect(unreadTopicsHref("c1", [oldest])).toBe("/chat/c1?thread=old");
  expect(unreadTopicsHref("c1", [])).toBeNull();
  expect(unreadTopicsHref("c2", [oldest])).toBeNull();
  expect(unreadTopicsHref("c1", [thread({ id: "old&m=other" })])).toBeNull();
  expect(unreadTopicsHref("../c1", pending)).toBeNull();
});

test("reply badges count only unread replies; the navigation count is topics, never replies", () => {
  const partial = thread({ id: "partial", replyCount: 8, unread: 2 });
  expect(unreadReplies(partial)).toBe(2);
  expect(unreadReplies({ ...partial, state: "archived" })).toBe(0);
  expect(unreadReplies({ ...partial, following: false })).toBe(0);
  expect(unreadReplies(thread({ id: "old-server" }))).toBe(0);
  expect(channelTopics("c1", { threads: [partial], nextCursor: null }).unread).toHaveLength(1);
});

test("the button keeps Portuguese and English labels and uses the active locale elsewhere", async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: "es", resources });
  expect(unreadTopicsLabel(i18n.t, "pt-BR", 0)).toBeNull();
  expect(unreadTopicsLabel(i18n.t, "pt-BR", 1)).toBe("1 tópico não lido");
  expect(unreadTopicsLabel(i18n.t, "en-US", 2)).toBe("2 unread topics");
  expect(unreadTopicsLabel(i18n.t, "es", 3)).toBe("Hilos: 3 con respuestas sin leer");
});

test("the button is separate from the members and hold gestures; the list reads only on confirmation", () => {
  const chat = source("ChatScreen.tsx");
  expect(chat).toContain("onPress={openMembers}");
  expect(chat).toContain("<ConversationSwitcher");
  expect(chat).toContain("accessibilityLabel={unreadTopics}");
  expect(chat).toContain("onPress={() => router.push(topicsHref)}");
  expect(chat).toContain("onPress: () => router.push(`/unread-topics/");
  const list = source("UnreadTopicsScreen.tsx");
  expect(list).not.toContain("useMarkThreadRead");
  expect(list).not.toContain("useMarkChannelRead");
  expect(list).not.toContain("channelName");
  expect(list).toContain("onPress={() => router.push(chatHref(topic.channelId, topic.id))}");
  expect(list).toContain("onConfirm: () => mark.mutate({ ids, through, userId }");
  expect(list.match(/mark\.mutate\(/g)).toHaveLength(1);
  expect(source("cards.tsx")).toContain("<Count value={unread} inverted");
});
