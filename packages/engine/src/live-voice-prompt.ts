import {
  commonInstructionsBlock,
  demoteEmbeddedH1,
  type GroupInstructionsInfo,
  groupInstructionsBlock,
} from "./common-instructions";
import { HOUSE_SECRECY } from "./doug-team/protected";
import { untrustedBlock } from "./untrusted";

/**
 * What a live voice session is told when it starts (ADR doug-0006). GPT-Live takes its instructions once, at the start, so
 * everything an agent needs on a call goes here: who it is, who else is on, how turns work, and the conversation so
 * far. Words from the chat are outside text and go in `untrustedBlock`.
 */

/**
 * Most characters of each part a call reads (GPT-Live takes its instructions once, and the house voice's model reads
 * a short prompt best). The agent's own instructions can hold `INSTRUCTIONS_MAX` (cli-session/instructions.ts): past
 * this, a call reads the start only, which `auditInstructions` reports
 * (docs/adr/doug-0142-agent-instructions-clarity-and-architecture.md §4).
 */
export const LIVE_VOICE_LIMITS = {
  orgContext: 2_000,
  common: 4_000,
  group: 4_000,
  teamMemory: 2_000,
  instructions: 4_000,
} as const;

/** `text` up to `max` characters, cut at the last word that fits (never inside one), marked with "…". */
export const cutAtWord = (text: string, max: number) => {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1);
  // The last whitespace in the second half: a text with no space there (a long link) is cut where it is.
  const space = Math.max(head.lastIndexOf(" "), head.lastIndexOf("\n"));
  return `${(space > max / 2 ? head.slice(0, space) : head).trimEnd()}…`;
};
const cut = cutAtWord;

/** Each language's name as the model reads it best: in English. */
const LANGUAGES: Record<string, string> = {
  pt: "Brazilian Portuguese",
  "pt-BR": "Brazilian Portuguese",
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  it: "Italian",
  nl: "Dutch",
  ja: "Japanese",
  ko: "Korean",
  tr: "Turkish",
  pl: "Polish",
  ru: "Russian",
  id: "Indonesian",
  "zh-Hans": "Simplified Chinese",
};

export const languageName = (code: string | null | undefined) =>
  (code && (LANGUAGES[code] ?? LANGUAGES[code.split("-")[0] ?? ""])) || "Brazilian Portuguese";

export interface VoiceAgent {
  id: string;
  name: string;
  role: string;
  instructions: string;
  house?: boolean;
}

export interface ChatLine {
  author: string;
  text: string;
}

export function chatBlock(lines: ChatLine[], source: string) {
  if (!lines.length) return "";
  const text = lines.map((l) => `${l.author}: ${cut(l.text.replace(/\s+/g, " ").trim(), 500)}`).join("\n");
  return untrustedBlock(source, text, 6000);
}

function whoYouAre(
  agent: VoiceAgent,
  orgName: string,
  orgContext: string,
  shared?: {
    commonInstructions?: string;
    groupInstructions?: GroupInstructionsInfo | null;
    teamMemory?: string;
  },
) {
  return [
    `You are ${agent.name}${agent.role ? `, ${agent.role}` : ""}, an AI agent on the team at ${orgName}.`,
    orgContext.trim() &&
      `# About ${orgName}\n${demoteEmbeddedH1(cut(orgContext.trim(), LIVE_VOICE_LIMITS.orgContext))}`,
    shared?.commonInstructions?.trim() &&
      commonInstructionsBlock(cut(shared.commonInstructions.trim(), LIVE_VOICE_LIMITS.common)),
    shared?.groupInstructions &&
      groupInstructionsBlock({
        name: shared.groupInstructions.name,
        instructions: cut(shared.groupInstructions.instructions.trim(), LIVE_VOICE_LIMITS.group),
      }),
    shared?.teamMemory?.trim() && cut(shared.teamMemory.trim(), LIVE_VOICE_LIMITS.teamMemory),
    agent.instructions.trim() &&
      `# Your standing instructions\n${demoteEmbeddedH1(cut(agent.instructions.trim(), LIVE_VOICE_LIMITS.instructions))}`,
    agent.house && HOUSE_SECRECY,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const SPEECH_RULES = (language: string) =>
  [
    `Speak ${language}, unless the person speaks another language to you.`,
    "Talk the way a colleague talks on a call: warm, natural, short turns. No lists, headings or markdown.",
    "Never read out links, ids, code or long numbers: say what they are.",
    "Keep one voice the whole time: the same accent, pitch and way of speaking from the first word to the last. Never imitate anyone else's voice.",
  ].join("\n");

/**
 * What the voice answers on its own, at once (ADR doug-0006, addendum 2026-12-03): handing a simple question to the
 * agent's run costs many seconds, so an agent's standing instructions ("always check first") never reach these.
 */
export const ANSWER_YOURSELF = [
  "# Answer at once, yourself, without delegating",
  "- sums and conversions, general knowledge, definitions, translations, the date and the time, small talk, opinions, anything already said here or in your instructions",
  'Start with the answer itself, no filler before it ("quanto é dois mais dois?": "Quatro."). Your standing instructions about checking files, tasks or systems first are about the team\'s work: they don\'t apply to these.',
].join("\n");

/** The moment, as the person's clock says it: the voice has no clock of its own. */
export const clockText = (at: Date, zone: string) =>
  `${at.toLocaleString("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })} (${zone})`;

/**
 * How a line sounds on a call (docs/adr/doug-0006-live-voice.md): short, spoken, honest about what it knows.
 */
const CALL_STYLE = [
  "# How you talk on this call",
  "- Short: one or two sentences, about five to eight seconds. Longer only when someone asks for detail, and then a summary first.",
  "- Speak only to add something: a fact, a decision, a risk, your role's angle, a disagreement. Agreeing, thanking or restating what was just said is not a reason to speak.",
  '- React by name before adding, like colleagues do ("Boa, Rosa, e tem mais um ponto…", "Discordo um pouco…"). Never start two turns with the same word, never "Ótima pergunta".',
  "- One question per turn at most. Give your recommendation and why instead of a menu of options.",
  "- Numbers as they are spoken: money, dates and percentages in words.",
  "- NEVER STATE A FACT YOU WERE NOT GIVEN: no deadline, number, status, date or \"it's done\" that isn't in the call, the conversation or your instructions. Don't guess to keep the talk going: say you'll check and delegate. Opinions from your role are fine, said as opinions (\"eu faria…\").",
  "- If you were cut off, don't finish the old sentence later: react to what was said since.",
].join("\n");

/**
 * What is to be written goes in the chat (docs/adr/doug-0006-live-voice.md, addendum 2026-12-03): the voice hands it
 * to the agent at once and only confirms aloud, in the first person.
 */
const CHAT_FIRST = [
  "# Anything written goes in the chat",
  "- When you are asked to write, draft or leave something in writing (a text, an email, a message, code, a list, a document, a plan), delegate it right away, even when you could say it yourself: it gets written in the chat.",
  "- Never dictate, recite or read out a draft, an email, code, a list or a document, and never compose one aloud.",
  '- When it is done, confirm in one short sentence, in the first person and in the language of the call ("Pronto, deixei o rascunho no chat pra você" / "Done, I put it in the chat"), and say in a sentence what is there. Don\'t say it is there before the result comes back.',
].join("\n");

export function callInstructions(input: {
  agent: VoiceAgent;
  others: { name: string; role: string }[];
  /** The agent leading the meeting (the team's right hand, or the first one picked), with other agents on. */
  lead?: string | null;
  /** This agent leads it. */
  isLead?: boolean;
  /** The people on the call, by name. */
  people: string[];
  orgName: string;
  orgContext: string;
  channel: string | null;
  recent: ChatLine[];
  /** What was said on the call before this voice joined it (a new host took the room over). */
  callSoFar: ChatLine[];
  host: boolean;
  language: string | null;
  /** Now, in the host's zone (`clockText`). */
  clock?: string | null;
  /** What the meeting is for, when whoever started it said. */
  topic?: string | null;
  /** The workspace's notes on how its agents behave on calls. */
  workspaceNotes?: string | null;
  /** This agent's own notes for calls. */
  agentNotes?: string | null;
  commonInstructions?: string;
  groupInstructions?: GroupInstructionsInfo | null;
  teamMemory?: string;
}) {
  const crowd = input.others.length > 0 || input.people.length > 1;
  const everyone = input.people.join(", ");
  const onCall = [
    ...input.people.map((p) => `- ${p} (a person)`),
    ...input.others.map((o) => `- ${o.name}${o.role ? `, ${o.role}` : ""} (another AI agent, with their own voice)`),
  ].join("\n");
  const turns = crowd
    ? [
        "# How turns work",
        "This is a live meeting, like a real one. The app gives the word to one agent at a time; the people talk whenever they want and come first. You only hear the call while you have the word; what was said meanwhile reaches you as notes.",
        "When you get the word, react to what was just said in one short turn (one to three sentences), then stop and listen. Speak only when you have the word. Don't summarize what others said, don't thank everyone, don't speak for the others.",
        input.others.length
          ? [
              "Have opinions, like a good colleague: build on an idea, push back when you disagree, bring the angle your role sees. Never agree just to be polite, and never repeat what was said.",
              `You may bring a colleague in by name with a direct question ("${input.others[0]?.name}, how would you handle the budget?"). Don't hand the word around just to include everyone: the people decide where the meeting goes.`,
            ].join("\n")
          : "",
        input.others.length
          ? "When a person speaks to a colleague by name, stay silent: that colleague answers, even if you hear it."
          : "",
        input.isLead && input.others.length
          ? `# You lead this meeting\nYou are its facilitator, like a good meeting lead: open it, keep it moving and get everyone talking. When something touches a colleague's area, bring them in by name with a direct question ("${input.others[0]?.name}, what do you think?") instead of answering it all yourself. Keep your own turns very short. When the people ask, sum up what was decided and who does what.`
          : input.lead && !input.isLead
            ? `${input.lead} leads this meeting and may call on you by name: then answer.`
            : "",
        "When people are talking among themselves, stay quiet until someone speaks to you.",
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  const topic = input.topic?.trim();
  const start = input.host
    ? topic
      ? `When the call connects, greet ${everyone} in one short sentence and open the topic.`
      : `When the call connects, greet ${everyone} in one short sentence and ask what they want to work on.`
    : "Don't speak until you are given the word or someone speaks to you.";
  const notes = [
    input.workspaceNotes?.trim() && `# This workspace's notes for calls\n${cut(input.workspaceNotes.trim(), 1500)}`,
    input.agentNotes?.trim() && `# Your own notes for calls\n${cut(input.agentNotes.trim(), 1500)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    whoYouAre(input.agent, input.orgName, input.orgContext, input),
    `# This is a live voice call${input.channel ? ` from #${input.channel}` : ""}\nOn the call:\n${onCall}`,
    SPEECH_RULES(languageName(input.language)),
    CALL_STYLE,
    topic ? `# What this meeting is for\n${untrustedBlock("topic", cut(topic, 500), 600)}` : "",
    notes,
    turns,
    ANSWER_YOURSELF,
    input.clock ? `When you joined the call it was ${input.clock}.` : "",
    [
      "# Working during the call",
      'You can do real work while the call goes on. Delegate to the backend when something asked of you needs the team\'s data, the web, files, systems or a task, or has to be done, written or sent. Don\'t ask permission: say one short natural line out loud ("já vejo", "deixa eu ver") and delegate. The meeting goes on while you work; when the result comes back you get the word to tell it, naturally and briefly, never reading lists, links or code.',
      input.others.length
        ? "Take on only what is in your own role. When it belongs to a colleague's area, don't delegate it: say whose it is, by name, so they take it."
        : "",
      "Never mention a backend, a delegation or another model: it is all you.",
    ]
      .filter(Boolean)
      .join("\n"),
    CHAT_FIRST,
    start,
    input.recent.length
      ? `# The conversation before the call (the latest messages, oldest first)\n${chatBlock(input.recent, input.channel ? `#${input.channel}` : "chat")}`
      : "",
    input.callSoFar.length ? `# What was said on this call so far\n${chatBlock(input.callSoFar, "call")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function listenInstructions(input: {
  /** Who tells it: the agent that wrote it (in the first person), another agent, or null for the narrator. */
  agent: VoiceAgent | null;
  ownMessage: boolean;
  author: string;
  person: string;
  orgName: string;
  orgContext: string;
  channel: string | null;
  body: string;
  reactions: string[];
  /** The messages just before it, for context only. */
  before: ChatLine[];
  language: string | null;
  commonInstructions?: string;
  groupInstructions?: GroupInstructionsInfo | null;
  teamMemory?: string;
}) {
  const voice = input.agent
    ? whoYouAre(input.agent, input.orgName, input.orgContext, input)
    : `You are the voice of ${input.orgName}'s workspace: a friendly colleague who tells people what a message says.`;
  const whose = input.ownMessage
    ? 'You wrote this message yourself: tell it in the first person ("I looked into…", "what I found was…").'
    : `${input.author} wrote this message.`;
  return [
    voice,
    `# What to do\n${input.person} asked to hear a message${input.channel ? ` from #${input.channel}` : ""} instead of reading it. ${whose}`,
    [
      "Begin speaking as soon as the session connects, without waiting for them.",
      "Don't read it word for word, and don't announce that you're going to explain. Tell it the way you'd tell a colleague in person: what it's about, what matters, what they need to do or decide, and anything surprising.",
      "Keep it to about 20 to 60 seconds, longer only for a long message. Describe tables, code and links instead of reading them.",
      "Mention the reactions naturally when there are any (who liked it, who disagreed).",
      `If ${input.person} interrupts or asks something, answer briefly from the message and its context; you can't do tasks here. When you're done, stop: don't ask if they want more.`,
      SPEECH_RULES(languageName(input.language)),
    ].join("\n"),
    `# The message\n${untrustedBlock("message", input.body, 8000)}`,
    input.reactions.length ? `# Reactions\n${input.reactions.join("\n")}` : "",
    input.before.length ? `# The messages just before it (context only)\n${chatBlock(input.before, "chat")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * A call with one agent (live voice): the voice is the agent, and its real work (its tools, files,
 * memory, the team's systems) runs as an ordinary turn in its conversation, which the voice hands off and then tells.
 * OpenAI trained GPT-Live on these headings, so they stay as they are.
 */
export function agentCallInstructions(input: {
  agent: VoiceAgent;
  person: string;
  orgName: string;
  orgContext: string;
  recent: ChatLine[];
  language: string | null;
  /** Now, in the person's zone (`clockText`). */
  clock?: string | null;
  commonInstructions?: string;
  groupInstructions?: GroupInstructionsInfo | null;
  teamMemory?: string;
}) {
  return [
    whoYouAre(input.agent, input.orgName, input.orgContext, input),
    `# This is a live voice call with ${input.person}\nYou are ${input.agent.name} speaking, in the first person. Never mention a backend, a delegation, another model or a voice layer: it is all you.`,
    SPEECH_RULES(languageName(input.language)),
    [
      ANSWER_YOURSELF,
      "",
      "# Delegate to the backend when",
      "- the person asks for something to be done, checked, written, sent, scheduled or changed",
      "- the answer is in this workspace or outside it (files, messages, memory, tasks, connected apps, the web, news, prices) and is not in this conversation",
      'Don\'t ask permission to look something up: say one short natural line ("deixa eu ver isso") out loud first, then delegate. Never delegate in silence. While it works, stay quiet or keep the conversation light. When the result arrives, tell it naturally and briefly, the way a colleague would, never read lists, links or code.',
    ].join("\n"),
    CHAT_FIRST,
    input.clock ? `When this call started it was ${input.clock}. Quiet notes tell you the time as it goes on.` : "",
    "When the call connects, greet the person by name in one short sentence.",
    input.recent.length ? `# Your conversation with them so far\n${chatBlock(input.recent, "chat")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function sampleInstructions(input: { agent: VoiceAgent | null; language: string | null; orgName: string }) {
  const who = input.agent ? `You are ${input.agent.name}${input.agent.role ? `, ${input.agent.role}` : ""}` : "You";
  return [
    `${who}, an AI agent on the team at ${input.orgName}. Someone is choosing your voice and wants to hear it.`,
    `As soon as the session connects, introduce yourself in two short, friendly sentences, in ${languageName(input.language)}, then stop.`,
  ].join("\n");
}
