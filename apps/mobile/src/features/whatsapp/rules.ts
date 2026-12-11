import type { WhatsAppAccount, WhatsAppChat, WhatsAppMessage } from "@talos/client";
import { mediaKindOf } from "@talos/client/lib/whatsapp-media-kind";
import { type WhatsAppSenderFacts, whatsappSender } from "@talos/client/lib/whatsapp-runs";
import type { WhatsAppWords } from "./words";

export { linkParts, type TextPart } from "@talos/client/lib/text-links";

/*
 * The WhatsApp screens' pure rules (docs/adr/doug-0001-whatsapp-numbers.md), kept apart from React so they are
 * unit-tested: whether the feature shows, where the first screen goes, and how a conversation and a message read.
 */

/** Whether WhatsApp shows: the same rule as the web's rail, sidebar and Ferramentas. */
export { whatsappShown } from "@talos/client/lib/whatsapp-shown";

/** Where WhatsApp opens: with a single number, straight on its conversations (null: the list of numbers). */
export function onlyAccount(accounts: readonly WhatsAppAccount[]): string | null {
  return accounts.length === 1 ? (accounts[0]?.id ?? null) : null;
}

/** The numbers in the order a person wants them: their own first, then by name. */
export function accountsInOrder(accounts: readonly WhatsAppAccount[]): WhatsAppAccount[] {
  return [...accounts].sort((a, b) => Number(b.mine) - Number(a.mine) || a.label.localeCompare(b.label));
}

/** A number as WhatsApp writes it: "+55 11 99999-0000" for a Brazilian one, "+<digits>" for anyone else. */
export function showPhone(digits: string | null | undefined): string {
  if (!digits) return "";
  const br = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(digits);
  return br ? `+55 ${br[1]} ${br[2]}-${br[3]}` : `+${digits}`;
}

/** What a conversation is called: the name WhatsApp told, else its number, else what kind it is. */
export function chatTitle(chat: Pick<WhatsAppChat, "name" | "phone" | "group">, w: WhatsAppWords): string {
  return chat.name || showPhone(chat.phone) || (chat.group ? w.group : w.unknown);
}

type Kind = keyof WhatsAppWords["kind"];
const isKind = (kind: string, w: WhatsAppWords): kind is Kind => kind in w.kind;

/** A message's words in a list: its text, or its kind's name when it has none. */
export function previewOf(kind: string, text: string, w: WhatsAppWords): string {
  if (text) return text;
  if (isKind(kind, w)) return w.kind[kind];
  return kind === "text" ? "" : w.kind.other;
}

/** A conversation's last line: "Você: …" when it was ours. */
export function lastLine(chat: Pick<WhatsAppChat, "lastKind" | "lastText" | "lastFromMe">, w: WhatsAppWords): string {
  const words = previewOf(chat.lastKind, chat.lastText, w);
  return chat.lastFromMe && words ? `${w.you}: ${words}` : words;
}

/** How a message's file is drawn: a picture, a voice to play, or a row that names it. */
export type FileShape = "picture" | "sticker" | "audio" | "row" | null;

export function fileShape(message: Pick<WhatsAppMessage, "kind" | "file" | "media">): FileShape {
  if (message.kind === "text" || message.kind === "deleted") return null;
  // Nothing to fetch (WhatsApp told no file, or kept none): the row names it.
  if (!message.media || !message.file) return "row";
  // A photo or a sound sent as a document shows as what it is (`mediaKindOf`).
  const kind = mediaKindOf(message);
  if (kind === "image") return "picture";
  if (kind === "sticker") return "sticker";
  if (kind === "audio") return "audio";
  return "row";
}

/** "0:07", "1:32": a voice message's length. */
export function clockOf(seconds: number | null | undefined): string {
  const total = Math.max(0, Math.round(seconds ?? 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** The text above a conversation the agent left to a person: why, in its words or ours. */
export function handedLine(note: string, w: WhatsAppWords): string {
  if (note === "limit") return w.agent.limit;
  if (note === "failed") return w.agent.failed;
  if (note.startsWith("failed: ")) return w.agent.failedWhy(note.slice(8));
  if (note && note !== "handoff") return `${w.agent.handed} ${note}`;
  return w.agent.handed;
}

/** The local day a moment falls on ("2026-11-16"), to put a divider where the day changes. */
export function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/**
 * In a list drawn latest first (inverted: the screen reads it from the bottom up), whether a day divider goes above
 * the message at `index`: it is the oldest one loaded, or the one before it in time fell on another day.
 */
export function startsDay(messages: readonly Pick<WhatsAppMessage, "at">[], index: number, complete: boolean): boolean {
  const here = messages[index];
  if (!here) return false;
  const older = messages[index + 1];
  if (!older) return complete;
  return dayKey(older.at) !== dayKey(here.at);
}

/**
 * Whose name the phone writes over a message of ours ("Enviada por …"): the agent that wrote it, or a colleague.
 * The reader's own, the phone's and an automatic reply carry no name.
 */
export function writerOf(
  message: Pick<WhatsAppMessage, "fromMe" | "sentByAgentId" | "sentByUserId">,
  me: string | null,
): { type: "agent" | "person"; id: string } | null {
  if (!message.fromMe) return null;
  if (message.sentByAgentId) return { type: "agent", id: message.sentByAgentId };
  if (message.sentByUserId && message.sentByUserId !== me) return { type: "person", id: message.sentByUserId };
  return null;
}

/**
 * Who a bubble is from on the phone, to tell a run of one sender's bubbles: theirs as the web tells them
 * (`whatsappSender`), ours by whose name stands over them (`writerOf`). What carries no name here is one sender, so
 * no run parts with nothing on the screen to say why.
 */
export function runSender(message: WhatsAppSenderFacts, group: boolean, me: string | null): string {
  if (!message.fromMe) return whatsappSender(message, group);
  const writer = writerOf(message, me);
  return writer ? `me:${writer.type}:${writer.id}` : "me";
}

/** What a run is read with: whether the conversation is a group, who reads it, and whether all of it is loaded. */
export interface RunContext {
  group: boolean;
  me: string | null;
  complete: boolean;
}

/**
 * Where the message at `index` stands in its run, in a list drawn latest first. A run is one sender's messages in a
 * row within a day. Its `first` has the room over it and says who the run is from (a group's sender, who wrote
 * ours), so a name is on the screen once per run: in the bubble, or on a plate over a sticker, which has none. Its
 * `last` has the cut corner.
 */
export function runPlace(
  messages: readonly (WhatsAppSenderFacts & Pick<WhatsAppMessage, "at">)[],
  index: number,
  run: RunContext,
): { first: boolean; last: boolean } {
  if (!messages[index]) return { first: false, last: false };
  // Whether the message at `i` opens a run: nothing loaded before it, a new day, or another sender before it.
  const opens = (i: number) => {
    const at = messages[i];
    const older = messages[i + 1];
    if (!at || !older || startsDay(messages, i, run.complete)) return true;
    return runSender(older, run.group, run.me) !== runSender(at, run.group, run.me);
  };
  return { first: opens(index), last: index === 0 || opens(index - 1) };
}

/** The list's filters, as WhatsApp's own row of them, and the conversations waiting for a person ("Sua vez"). */
export type ChatFilter = "all" | "suggestions" | "needs_person" | "unread" | "groups";

/** A conversation the agent left to a person. A server that doesn't say so apart tells it by where the agent stands. */
const needsPerson = (chat: Pick<WhatsAppChat, "agent" | "needsPerson">) => chat.needsPerson ?? chat.agent === "person";

const keeps: Record<ChatFilter, (chat: WhatsAppChat) => boolean> = {
  all: () => true,
  suggestions: (chat) => Boolean(chat.suggestion),
  needs_person: needsPerson,
  unread: (chat) => chat.unread > 0,
  groups: (chat) => chat.group,
};

/** Whether a conversation's words hold every word searched for (its name, number or last line), any case or accent. */
function matches(chat: WhatsAppChat, query: string, w: WhatsAppWords): boolean {
  const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fold(`${chatTitle(chat, w)} ${chat.phone ?? ""} ${chat.lastText}`);
  return words.every((word) => hay.includes(word));
}

/** The conversations a filter and a search leave, in the order they came. */
export function filterChats(
  chats: readonly WhatsAppChat[],
  filter: ChatFilter,
  query: string,
  w: WhatsAppWords,
): WhatsAppChat[] {
  return chats.filter((chat) => keeps[filter](chat) && matches(chat, query, w));
}

/** How many conversations have a pending reply suggestion. */
export const suggestedChats = (chats: readonly Pick<WhatsAppChat, "suggestion">[]) =>
  chats.filter((chat) => Boolean(chat.suggestion)).length;

/** How many conversations wait for a person (the "Sua vez" filter's count). */
export const needsPersonChats = (chats: readonly Pick<WhatsAppChat, "agent" | "needsPerson">[]) =>
  chats.filter(needsPerson).length;

/** How many conversations have something unread (the "Não lidas" filter's count). */
export const unreadChats = (chats: readonly WhatsAppChat[]) => chats.filter((chat) => chat.unread > 0).length;

/**
 * How long after the other side wrote the list still says the agent is answering. The agent answers every message
 * of a conversation it is on (docs/adr/doug-0002-whatsapp-agent.md), after a wait the number sets (3 to 300 s) and
 * "typing…": past this it has answered, or something stopped it, and the list shows the last line again.
 */
export const ANSWERING_MS = 6 * 60_000;

/**
 * Whether the number's agent is answering this conversation now: it is on here, the last message is the other
 * side's and recent. A group it answers only once called, so a group never says it from the list alone.
 */
export function agentAnswering(
  chat: Pick<WhatsAppChat, "agent" | "group" | "lastFromMe" | "lastAt">,
  now = Date.now(),
): boolean {
  if (chat.agent !== "on" || chat.group || chat.lastFromMe || !chat.lastAt) return false;
  const since = now - new Date(chat.lastAt).getTime();
  return since >= 0 && since < ANSWERING_MS;
}

/** The agent answers here (its face on the photo's corner): on, or only paused while a person writes. */
export const agentHere = (chat: Pick<WhatsAppChat, "agent">) => chat.agent === "on" || chat.agent === "quiet";

/** Whether the strip above the field offers to stop the agent here: it answers, or would after its pause. */
export const agentStoppable = (chat: Pick<WhatsAppChat, "agent"> | null | undefined) =>
  chat?.agent === "on" || chat?.agent === "quiet";

/** Initials for a photo that has none: the first letters of the first two words, else the number's last two digits. */
export function initialsOf(title: string): string {
  const words = title
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  const letters = words.filter((word) => /\p{L}/u.test(word[0] ?? ""));
  if (letters.length >= 2) return `${letters[0]?.[0] ?? ""}${letters[1]?.[0] ?? ""}`.toUpperCase();
  if (letters.length === 1) return (letters[0] ?? "").slice(0, 2).toUpperCase();
  const digits = title.replace(/\D/g, "");
  return digits.slice(-2) || "?";
}

/** One of a few tones for a photo with no picture, the same for the same conversation every time. */
export function toneOf(id: string, tones: readonly string[]): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return tones[hash % tones.length] ?? tones[0] ?? "#4F7DF0";
}

/**
 * A voice message's bars at the width drawn: WhatsApp's own loudness (`wave`, 0 to 100) taken to `count` bars, or,
 * when it sent none, a calm shape of the message's own (`id`). Each bar is 0 to 1, never under a dot.
 */
export function waveBars(wave: readonly number[] | null | undefined, id: string, count: number): number[] {
  const floor = 0.12;
  if (wave && wave.length > 0) {
    const peak = Math.max(...wave, 1);
    return Array.from({ length: count }, (_, i) => {
      const from = Math.floor((i * wave.length) / count);
      const to = Math.max(from + 1, Math.floor(((i + 1) * wave.length) / count));
      const slice = wave.slice(from, to);
      const value = Math.max(...slice) / peak;
      return Math.max(floor, Math.min(1, value));
    });
  }
  let seed = 0;
  for (let i = 0; i < id.length; i++) seed = (seed * 31 + id.charCodeAt(i)) >>> 0;
  return Array.from({ length: count }, () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return floor + ((seed % 1000) / 1000) * 0.6;
  });
}

/** How far the finger slides on the mic, as WhatsApp reads it: left to drop the take, up to keep it going. */
export const SLIDE_CANCEL = 110;
export const SLIDE_LOCK = 80;

/** What a hold on the mic means where the finger is now. */
export function holdAt(dx: number, dy: number): "hold" | "cancel" | "lock" {
  "worklet";
  if (-dx >= SLIDE_CANCEL && -dx > -dy) return "cancel";
  if (-dy >= SLIDE_LOCK) return "lock";
  return "hold";
}

type SegmenterClass = new (
  locale?: string,
  options?: { granularity: "grapheme" },
) => { segment: (text: string) => Iterable<{ index: number }> };

/** The field's words without their last character, an emoji (flags, skin tones, families) as one. */
export function withoutLast(text: string): string {
  if (!text) return text;
  try {
    const Segmenter = (Intl as unknown as { Segmenter?: SegmenterClass }).Segmenter;
    if (Segmenter) {
      let last = 0;
      for (const piece of new Segmenter(undefined, { granularity: "grapheme" }).segment(text)) last = piece.index;
      return text.slice(0, last);
    }
  } catch {}
  // No segmenter (older engines): a flag is two letters of its own, any other emoji a pictograph and what joins it.
  const flag = /\p{Regional_Indicator}{2}$/u.exec(text);
  if (flag) return text.slice(0, flag.index);
  const pictograph =
    /\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}]|\u200D\p{Extended_Pictographic}\uFE0F?)*$/u;
  const match = pictograph.exec(text);
  if (match) return text.slice(0, match.index);
  return Array.from(text).slice(0, -1).join("");
}
