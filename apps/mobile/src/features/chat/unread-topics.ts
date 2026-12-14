import type { ThreadInfo } from "@talos/client";
import type { TFunction } from "i18next";
import { chatHref } from "../links/logic";
import { isSafeId } from "../shared/logic";
import { unreadTopicsLine } from "./title-room";

export function unreadTopicsLabel(t: TFunction, language: string, count: number) {
  if (!count) return null;
  return /^(pt|en)\b/i.test(language) ? unreadTopicsLine(language, count) : t("shell.unreadThreads", { count });
}

export function unreadTopicsHref(channelId: string, topics: readonly Pick<ThreadInfo, "id" | "channelId">[]) {
  if (!isSafeId(channelId) || !topics.length) return null;
  if (topics.length > 1) return `/unread-topics/${channelId}` as const;
  const topic = topics[0];
  return topic?.channelId === channelId && isSafeId(topic.id) ? chatHref(channelId, topic.id) : null;
}
