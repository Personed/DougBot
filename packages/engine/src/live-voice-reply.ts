import { clipWhole } from "@talos/ui/clip";
import { approvalActionTitle } from "./approval-action-title";
import { readableBody, readableWords } from "./message-preview";
import { isQuickAck } from "./quick-ack";

/**
 * What a voice says of an agent's answer in the chat (docs/adr/doug-0006-live-voice.md, addendum 2026-12-03): a short
 * answer is told; something written (code, a draft, a file, a card, a long text) stays in the chat, and the voice only
 * confirms in the first person that it is there.
 */

/** One of the agent's messages answering what was asked on a call. */
export interface AgentReplyMessage {
  body: string;
  meta: Record<string, unknown> | null;
}

/** The most a voice session takes of an answer. */
export const SPOKEN_REPLY_CHARS = 1800;
/** An answer longer than this, as it would be said, is something to read: it stays in the chat. */
export const SPOKEN_ANSWER_CHARS = 700;
/** How much of what was written the voice gets, to say in a sentence what it is. */
const GIST_CHARS = 300;
/** A cue names this many files and waiting cards, titles and questions cut: its instructions must always fit. */
const NAMED = 3;
const TITLE_CHARS = 80;
const QUESTIONS_CHARS = 400;

/** An answer written for a screen, as something to say: no markdown, links or code read out. */
export function speakable(text: string) {
  return text
    .replace(/```[\s\S]*?```/g, " (the code is in the chat) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " (the link is in the chat) ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\*\*|__|~~/g, "")
    .replace(/\|/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const CODE_BLOCK = /```|~~~/;
const LIST_LINE = /^\s*(?:[-*•]|\d{1,3}[.)])\s+\S/;
const HEADING_LINE = /^#{1,6}\s+\S/;
const QUOTE_LINE = /^\s*>/;
const TABLE_RULE = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*\|/;
/** An email written out: its subject line. */
const SUBJECT_LINE = /^[ \t>*_#]*(?:assunto|subject|asunto)[ \t*_]*:/i;

/** Whether the words are a written thing (a draft, a list, a table, a long text) rather than an answer to tell. */
export function isWrittenText(text: string) {
  if (speakable(text).length > SPOKEN_ANSWER_CHARS) return true;
  const lines = text.split("\n");
  const count = (pattern: RegExp) => lines.filter((l) => pattern.test(l)).length;
  const quoted = lines.filter((l) => QUOTE_LINE.test(l));
  return (
    count(TABLE_RULE) > 0 ||
    count(SUBJECT_LINE) > 0 ||
    count(LIST_LINE) >= 5 ||
    count(HEADING_LINE) >= 2 ||
    quoted.length >= 3 ||
    quoted.join(" ").length >= 160
  );
}

const record = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
const titled = (v: unknown) => (typeof v === "string" && v.trim() ? `«${clipWhole(v.trim(), TITLE_CHARS)}»` : "");
const fileTitles = (meta: Record<string, unknown>) =>
  Array.isArray(meta.artifacts) ? meta.artifacts.map((a) => titled(record(a)?.title) || "(untitled)") : [];

const named = (items: string[], between: string) =>
  items.length > NAMED
    ? `${items.slice(0, NAMED).join(between)} and ${items.length - NAMED} more`
    : items.join(between);

const hasResults = (meta: Record<string, unknown>) => Array.isArray(meta.cards) && meta.cards.length > 0;

/** A card that waits for the person: an approval, a key, a button. */
const hasCard = (meta: Record<string, unknown>) =>
  Boolean(meta.approvalId || meta.secretRequestId || meta.questionId || meta.actionCard);

/**
 * Whether a message of the agent is part of its answer: words or something put in the chat. The lines said on the way
 * (the fast first reply, `say_now`) are not: the result comes after them.
 */
export function isAnswerMessage(m: AgentReplyMessage) {
  const meta = m.meta ?? {};
  if (isQuickAck(meta) || meta.sayNow) return false;
  return Boolean(readableBody(m.body, meta).trim()) || fileTitles(meta).length > 0 || hasResults(meta) || hasCard(meta);
}

/** The first words of what was written, without its code, quotes, tables and lists: what it is about. */
function gist(text: string) {
  const prose = text
    .replace(/(```|~~~)[\s\S]*?(\1|$)/g, "\n")
    .split("\n")
    .filter((l) => ![LIST_LINE, QUOTE_LINE, TABLE_RULE].some((p) => p.test(l)) && !l.trim().startsWith("|"))
    .join("\n");
  const said = speakable(prose).replace(/\s+/g, " ").trim();
  if (said.length <= GIST_CHARS) return said;
  const start = clipWhole(said, GIST_CHARS);
  const sentence = Math.max(start.lastIndexOf(". "), start.lastIndexOf("! "), start.lastIndexOf("? "));
  return sentence > GIST_CHARS / 3 ? start.slice(0, sentence + 1) : `${start.trimEnd()}…`;
}

/**
 * What the voice is given of the agent's answer. A short answer with nothing else: the words themselves, speakable.
 * Otherwise a cue to confirm aloud, in the first person, what is in the chat and what still waits on the person.
 */
export function spokenDelegationReply(messages: AgentReplyMessage[]): string {
  const files: string[] = [];
  const placed = new Set<string>();
  const waiting: string[] = [];
  const questions: string[] = [];
  /** The agent's own words (a card's body is the card, not its words). */
  const words: string[] = [];
  let written = false;
  for (const m of messages) {
    const meta = m.meta ?? {};
    const text = readableWords(m.body, meta).trim();
    const params = record(meta.bodyParams);
    files.push(...fileTitles(meta));
    if (hasResults(meta)) placed.add("cards with the results");
    if (meta.approvalId) {
      const rawTitle = typeof params?.title === "string" ? params.title.trim() : "";
      const rawWhy = typeof meta.why === "string" ? meta.why.trim() : "";
      const resolvedTitle =
        rawTitle || rawWhy
          ? approvalActionTitle({
              title: rawTitle,
              why: rawWhy || null,
            })
          : "";
      waiting.push(`an approval request ${titled(resolvedTitle)}`.trim());
    } else if (meta.secretRequestId) waiting.push(`a card asking for a key ${titled(params?.name)}`.trim());
    else if (meta.questionId) questions.push(speakable(text));
    else {
      if (meta.actionCard) waiting.push("a card with a button");
      if (!text) continue;
      words.push(text);
      if (CODE_BLOCK.test(text)) placed.add("the code");
      else if (isWrittenText(text)) written = true;
    }
  }
  const all = words.join("\n\n");
  const said = speakable(all);
  // Several short messages that together are a long read.
  if (said.length > SPOKEN_ANSWER_CHARS) written = true;
  if (files.length) placed.add(`${files.length > 1 ? "the files" : "the file"} ${named(files, ", ")}`);
  if (!written && !placed.size && !waiting.length && !questions.length) {
    if (said) return clipWhole(said, SPOKEN_REPLY_CHARS);
    // Nothing of it can be said (a picture alone): it is there to be seen.
    placed.add("my reply");
  }

  const there = [...(written ? ["the written text"] : []), ...placed];
  const about = gist(all);
  const cue = [
    "Answer aloud now, in the first person and in the language of this call, in one or two short sentences. Never read, dictate or recite what is written in the chat.",
    there.length > 0 &&
      `I put this in our chat: ${there.join("; ")}. Confirm it ("Pronto, deixei no chat pra você" / "Done, I put it in the chat") and say in one sentence what is there.`,
    waiting.length > 0 &&
      `I left in the chat, waiting for their answer: ${named(waiting, "; ")}. Say it is there for them ("Deixei no chat esperando seu OK") and that it isn't done until they answer.`,
    questions.length > 0 &&
      `I need an answer from them, also in the chat. Ask it briefly: ${clipWhole(questions.join(" "), QUESTIONS_CHARS)}`,
    about && `What I wrote with it begins (for your one sentence, not to be read out): ${about}`,
  ]
    .filter(Boolean)
    .join("\n");
  return clipWhole(cue, SPOKEN_REPLY_CHARS);
}
