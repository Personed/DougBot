import type { Message } from "@talos/client";
import { VOICE_SPEEDS, voiceParts } from "@talos/client/lib/voice";
import type { VoiceSend } from "./outbox";

/**
 * Voice on the phone (ADR 0100), the part with no device in it: how levels become a wave, and voice messages on their
 * way. What the web shares is in `@talos/client/lib/voice`.
 */

export const nextSpeed = (speed: number) =>
  VOICE_SPEEDS[(VOICE_SPEEDS.indexOf(speed as (typeof VOICE_SPEEDS)[number]) + 1) % VOICE_SPEEDS.length] ?? 1;

/**
 * The words said in a voice message, for its player: not what was typed beside the take, not when no engine could make
 * them out, nor before the server answers.
 */
export function spokenWords(message: Pick<Message, "body" | "meta" | "local">): string | null {
  return message.local ? null : voiceParts(message).words;
}

export const hasWords = (message: Pick<Message, "body" | "meta" | "local">) => spokenWords(message) !== null;

/** The upload's form fields besides the recording; an older server ignores `text` and `attachments`. */
export function voiceFields(item: VoiceSend): [string, string][] {
  const fields: [string, string][] = [
    ["durationMs", String(item.durationMs)],
    ["peaks", JSON.stringify(item.peaks)],
    ["clientId", item.clientId],
  ];
  if (item.threadId) fields.push(["threadId", item.threadId]);
  if (item.replyTo) fields.push(["replyTo", item.replyTo]);
  if (item.language) fields.push(["language", item.language]);
  if (item.text?.trim()) fields.push(["text", item.text]);
  if (item.artifacts?.length) fields.push(["attachments", JSON.stringify(item.artifacts.map((a) => a.id))]);
  return fields;
}

/** Tries before the bubble says it didn't go (the first miss is often a blip the next try fixes). */
const FAILED_AFTER = 2;

/** The bubble until the real message arrives: my audio, not playable yet, no words; what I typed above it, my files. */
export const localVoiceMessage = (item: VoiceSend): Message => ({
  id: `local-${item.clientId}`,
  channelId: item.channelId,
  threadId: item.threadId,
  author: { type: "person", id: item.authorId },
  body: item.text ?? "",
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {
    voice: {
      clipId: `local:${item.clientId}`,
      durationMs: item.durationMs,
      peaks: item.peaks,
      ...(item.text ? { text: item.text } : {}),
    },
    ...(item.artifacts?.length ? { artifacts: item.artifacts } : {}),
    // Why it didn't go yet, under "Não foi enviada" once it failed: a sender is never left guessing.
    ...(item.lastError ? { sendError: item.lastError } : {}),
    // The server has it (it answered 202): it posts the message once the words are made out, which can take a moment;
    // the bubble stops saying "Enviando…" meanwhile (the recording is safe there).
    ...(item.accepted ? { voiceAccepted: true } : {}),
  },
  clientId: item.clientId,
  local: (item.tries ?? 0) >= FAILED_AFTER ? "failed" : "pending",
  createdAt: item.createdAt,
});

/** Waits between upload tries, while the phone has no way through. */
export function retryDelayMs(attempt: number): number {
  return [2_000, 5_000, 15_000, 30_000][Math.min(attempt, 3)] ?? 30_000;
}

/** An answer to an upload: done, wait and try again, or never going to work. */
export function uploadVerdict(status: number): "done" | "retry" | "refused" {
  if (status >= 200 && status < 300) return "done";
  if (status === 408 || status === 429 || status >= 500) return "retry";
  return "refused";
}
