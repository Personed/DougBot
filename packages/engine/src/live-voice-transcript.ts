import { type ArtifactDeps, createFileArtifact } from "./artifacts";
import { MAX_MESSAGE_LENGTH } from "./messages";
import { grantedScopeKeys, grantKey } from "./tools/scopes";

/**
 * What a finished call leaves in its conversation (docs/adr/doug-0006-live-voice.md, addendum 2026-12-03): nothing said
 * is dropped. A transcript that fits goes in the message asking for the summary; a longer one is saved whole as a file
 * of the conversation, attached to that message, and the message quotes its beginning and its end.
 */

/** The longest transcript that always goes whole in the message; past it, it is saved as a file. */
export const INLINE_TRANSCRIPT_CHARS = 24_000;
/** Room left for everything around an excerpt that has to fit in one message. */
const AROUND_EXCERPT_CHARS = 2000;

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** What was said in one go, in pieces of at most `max` characters, cut between words: nothing is left out. */
export function splitSaid(text: string, max: number): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let at = rest.lastIndexOf(" ", max);
    if (at < max / 2) at = isHighSurrogate(rest.charCodeAt(max - 1)) ? max - 1 : max;
    pieces.push(rest.slice(0, at).trimEnd());
    rest = rest.slice(at).trimStart();
  }
  if (rest) pieces.push(rest);
  return pieces;
}

/**
 * A text's beginning and end, about `max` characters between them, cut between lines where one is near; how much of the
 * middle is left out. For a text longer than `max`.
 */
export function headAndTail(text: string, max: number) {
  const half = Math.floor(max / 2);
  let end = text.lastIndexOf("\n", half);
  if (end < half / 2) end = isHighSurrogate(text.charCodeAt(half - 1)) ? half - 1 : half;
  const from = text.length - half;
  const line = text.indexOf("\n", from);
  const start =
    line >= 0 && line < text.length - half / 2 ? line + 1 : isLowSurrogate(text.charCodeAt(from)) ? from + 1 : from;
  return { head: text.slice(0, end), tail: text.slice(start), omitted: start - end };
}

/** What was asked on a call, as one message: whole while it fits; past that, its beginning and its end. */
export function askThatFits(text: string, max = MAX_MESSAGE_LENGTH) {
  if (text.length <= max) return text;
  const { head, tail } = headAndTail(text, max - 10);
  return `${head}\n[…]\n${tail}`;
}

export interface CallTranscript {
  orgId: string;
  /** Who the message and its file are posted as. */
  userId: string;
  channelId: string;
  /** What the message asks. */
  ask: string;
  /** The line over the transcript: the kind of call, how long, who was on. */
  header: string;
  /** Each turn, `**Name:** words`, oldest first. */
  turns: string[];
  /** The agent asked for the summary; null: nobody is. */
  readerAgentId: string | null;
  /** The file's title, and its name without the extension. */
  title: string;
  fileName: string;
}

export interface CallTranscriptDeps {
  db: ArtifactDeps["db"];
  /** Where the whole transcript of a long call is kept. Absent: the message holds all it can. */
  artifacts?: ArtifactDeps;
  log?: { warn(message: string, data?: Record<string, unknown>): void };
}

async function saveTranscript(deps: CallTranscriptDeps, call: CallTranscript) {
  if (!deps.artifacts) return null;
  const document = `# ${call.title}\n\n${call.header}\n\n${call.turns.join("\n\n")}\n`;
  try {
    const file = await createFileArtifact(deps.artifacts, { type: "person", userId: call.userId }, call.orgId, {
      title: call.title,
      name: `${call.fileName}.md`,
      contentType: "text/markdown",
      channelId: call.channelId,
      bytes: new TextEncoder().encode(document),
    });
    return { id: file.id, title: file.title };
  } catch (error) {
    // No room, no permission to add files, or the storage is down: the message carries what it can.
    deps.log?.warn("live voice: a call's transcript couldn't be saved as a file", {
      orgId: call.orgId,
      channelId: call.channelId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** Whether the agent asked for the summary can open a file: without that, the message has to hold the words. */
async function opensFiles(deps: CallTranscriptDeps, orgId: string, agentId: string) {
  return (await grantedScopeKeys(deps.db, orgId, agentId)).has(grantKey(null, "drive:read"));
}

/** The message asking for a call's notes, and the files it carries. */
export async function transcriptMessage(
  deps: CallTranscriptDeps,
  call: CallTranscript,
): Promise<{ body: string; attachments: string[] }> {
  const transcript = call.turns.join("\n");
  const message = (...parts: string[]) => [call.ask, ...parts].join("\n\n");
  const whole = message(call.header, transcript);
  if (transcript.length <= INLINE_TRANSCRIPT_CHARS && whole.length <= MAX_MESSAGE_LENGTH)
    return { body: whole, attachments: [] };

  const file = await saveTranscript(deps, call);
  const attachments = file ? [file.id] : [];
  const where = file ? `«${file.title}» (artifact ${file.id})` : "";
  const readable = Boolean(file) && (!call.readerAgentId || (await opensFiles(deps, call.orgId, call.readerAgentId)));

  // Nowhere for the agent to read it from: every word goes in the message while it fits.
  if (!readable) {
    const note = file ? `A transcrição também está no arquivo anexado ${where}.` : "";
    const full = note ? message(note, call.header, transcript) : whole;
    if (full.length <= MAX_MESSAGE_LENGTH) return { body: full, attachments };
  }

  const budget = readable
    ? INLINE_TRANSCRIPT_CHARS - 1000
    : MAX_MESSAGE_LENGTH - call.ask.length - call.header.length - AROUND_EXCERPT_CHARS;
  const { head, tail, omitted } = headAndTail(transcript, budget);
  const left = omitted.toLocaleString("pt-BR");
  const note = file
    ? [
        `A transcrição completa, do começo ao fim, está no arquivo anexado ${where}.`,
        readable &&
          call.readerAgentId &&
          "Antes de escrever o resumo, leia o arquivo inteiro com read_artifact, seguindo pelo offset até o fim, para não perder nada do começo nem do meio. Volte a ele quando perguntarem depois sobre esta conversa.",
        "Abaixo vão só o começo e o final.",
      ]
        .filter(Boolean)
        .join(" ")
    : "A conversa não coube inteira nesta mensagem e o arquivo com a transcrição completa não pôde ser salvo: abaixo vão o começo e o final. Não invente o que está no meio.";
  const gap = `[… ${left} caracteres do meio não aparecem nesta mensagem${file ? `; estão no arquivo ${where}` : ""} …]`;
  return { body: message(note, call.header, head, gap, tail), attachments };
}
