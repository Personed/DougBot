import type { PubSub } from "@talos/adapters";
import { and, count, type Database, type Executor, eq, inArray, isNotNull, isNull, lt, schema } from "@talos/db";
import { type BlockSpec, parseBlockSpec, specActs } from "@talos/ui/blocks/spec";
import { type ApprovalView, listApprovals } from "./approvals";
import {
  type ArtifactContent,
  type ArtifactDeps,
  type ArtifactDetailView,
  blockCapabilityAllowed,
  type ChoiceQuestion,
  createConversationArtifact,
  getArtifact,
  updateArtifact,
} from "./artifacts";
import { runAuthorityById } from "./authority";
import { type BlockStateView, getBlockState, refuseAppView } from "./block-state";
import { requireChannelAccess } from "./channels";
import { publishDelivery } from "./delivery";
import { isAgentOnlyDm } from "./dms";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent } from "./events";
import { cutText } from "./format";
import type { Judge } from "./judge";
import { validateUses } from "./local-apps/types";
import { MAX_MESSAGE_LENGTH, type MessageView, postPersonMessage } from "./messages";
import { ASKS_NOTHING_REAL, asksNothingReal, TOLD_NOT_TO_ASK, toldNotToAsk } from "./no-ask";
import type { Notice } from "./notices";
import { can } from "./organizations";
import { enqueue } from "./outbox";
import { deliverNoticeToRun } from "./run-resume";
import { listsEveryTool } from "./tools/directory";
import { onceInListing } from "./tools/listing-memo";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import { personCardPlace } from "./works";

const { agentRuns, agents, artifacts, channelMembers, channels, choiceAnswers, messages, pollVotes, polls, users } =
  schema;

/**
 * What lives in a conversation and not in the Drive (ADR 0113). A file is for keeping; a block is for using now: a
 * small interactive thing in the agent's reply, and what the person picks comes back to the agent. A poll is the
 * same for several people, drawn by the apps themselves: a vote is an act of the person's, so no page may cast one.
 */

export const SHOW_BLOCK_TOOL = "show_block";
export const START_POLL_TOOL = "start_poll";
export const ASK_CHOICES_TOOL = "ask_choices";
export const POLL_CLOSE_JOB = "poll.close";

const DEFAULT_POLL_HOURS = 24;
const MAX_POLL_HOURS = 7 * 24;
/** What a block can send back: the person reads it before it goes. */
export const BLOCK_REPLY_CHARS = 2000;

const SCIENCE_MANUAL = `
Science: use {"type":"note","science":{"summary":"…","steps":["…"],"formula":"a*x+b","domain":{"label":"x","unit":"1","min":-1,"max":1,"step":1},"output":{"label":"y","unit":"1","precision":2},"parameters":[{"name":"a","label":"Slope","unit":"1","min":-4,"max":4,"step":1,"value":2},{"name":"b","label":"Intercept","unit":"1","min":-4,"max":4,"step":1,"value":1}]}}. Use the person's language and include an explanation of the units. At most 24 points; variables, parentheses and + - * / only. "1" is dimensionless; cm, cm² and cm³ must agree with the formula. Edits are local; keep a useful text reply too.`;

const SOLID_MANUAL = `
3D: use {"type":"note","solid":{"shape":"cuboid","description":"…","dimensions":[{"name":"width","label":"Width","unit":"cm","min":1,"max":10,"step":1,"value":2},{"name":"height","label":"Height","unit":"cm","min":1,"max":10,"step":1,"value":3},{"name":"depth","label":"Depth","unit":"cm","min":1,"max":10,"step":1,"value":4}],"camera":{"yaw":30,"pitch":20},"points":[{"face":"front","label":"Front"}]}}. Use the person's language. Faces are front, top or side. Do not send assets or code. The app starts in 2D and calculates volume locally.`;

/**
 * The manual an agent writes blocks from: the parts and the formula language of `@talos/ui/blocks/spec` and
 * `expr`, which the apps draw with their own components. The agent's own page (`html`, over the kit in
 * `packages/client/src/lib/block-kit.ts`) is the way out for what no part shows, and runs only when a person asks.
 */
export const BLOCK_MANUAL = `A live block is for using now: a simulator, filter, comparison or short form. Reports are files; use ask_choices for plain choices.

Answer “what is the total?” in text. Use show_sector_card for a sector summary when available. Simulate a variable discount in a block; reuse its block_id for “change it to 8%”. Missing data, access or rich UI? Use text, no guessing. Correct a validation error once, then use text.

Describe it in spec, as JSON. The app draws it with its own parts, in its look and in both themes: you write no HTML, CSS or colors. There is no network: put the data in the block. Everyone in the conversation sees what is typed in a block, so never ask for passwords, keys or card numbers in one: use request_secret. Every word on it is in the person's language.

spec: {data, state, compute, parts, send}, all but parts optional.
- data: fixed values the formulas read (prices, lists of records).
- state: starting values that no input holds (a step, a pick).
- compute: name: formula, in order; each reads the values above it. What the block shows follows from these.
- parts: what it shows, top to bottom. Any part takes "when": a formula, to show it only then.

Inputs (each has a name; its value is the same for everyone, and you read it):
- {"type":"slider","name","label","min","max","step","value","format","unit"}
- {"type":"choice","name","label","options":["A","B"],"value"} buttons, one pick; "value":null starts with none, as a quiz needs
- {"type":"field","name","label","input":"text|number|date|textarea","placeholder"}
- {"type":"switch","name","label","value":false}
Showing:
- {"type":"heading|text|note","text"} and {"type":"list","items":[...]}; {name} or {name:format} in the text fills in a value
- {"type":"stat","label","value","format","unit","sub","tone"} a big number; {"type":"stats","items":[stats]} a row of them; tone is a formula giving "up" or "down"
- {"type":"result","label","value","format","unit"} the answer the block gives, large and centered
- {"type":"progress","label","value","max","format"}
- {"type":"chart","chart":"bar|line|pie","label","items":[{"label","value"}],"unit"}, or "data": a formula giving [{label, value}]
- {"type":"table","columns":[{"label","key","format"}],"rows"}: the records, or a formula giving them
Layout: {"type":"row","parts"} side by side; {"type":"card","label","sub","parts"}, and with "name" and "value" a card is a choice (a click sets name to value); {"type":"more","label","parts"} details that open; {"type":"actions","buttons":[{"label","set":{"name":"formula"}} or {"label","draw":{"name","options":[...]}}]}.
A button with "say" sends that message to you as the person's, at once: {"label":"Aprovar","say":"Aprovado: a copy do carrossel."}. A button with "open" opens a place in the app: {"label":"Ver tarefas","open":{"place":"tasks"}} (places: tasks, task with "id" its number, proposals, approvals, review, portal (Gestão de projetos), whatsapp, calendar, link with an https "href").
Copy (a post, a carousel, an ad, a script): words to read, edit and reuse, drawn the way the piece looks. Whenever you pitch ideas or hand over copy for a carousel, a static post or a reel, show it in a block made of these:
- {"type":"tags","items":["Carrossel","Topo de funil"]} the format first, then funnel, client, version
- {"type":"ideas","label":"Pautas","note","items":[{"id":"1","format":"Carrossel · 6 lâminas","funnel":"Topo","title","thesis","signal","owner":"Rosa","selected":true}]} multi-select ideation deck with format filters and batch handoff buttons ("Desenvolver" / "Cronograma")
- {"type":"hook","label":"Gancho","text","mark"} single large hook; mark is words of the text to highlight
- {"type":"hooks","name":"gancho","label":"Escolha o gancho","collaborative":true,"items":[{"angle":"Contraintuitivo","text","recommended":true}]} live A/B/C hook switcher bound to {gancho} (plus team votes when collaborative)
- {"type":"slides","label","editable":true,"preview":"instagram","account","items":[{"tag":"Capa","title":"{gancho}","text","art":"visual cue for Rosa"}]} carousel slides side by side (optional inline edit, art direction note and Instagram feed preview)
- {"type":"poster","eyebrow","title","mark","sub","button","art"} static post as it will look (inside a row with fields beside it)
- {"type":"fields","items":[{"label":"Headline","value"}]} post or ad metadata (thesis, sources, art cues)
- {"type":"timeline","label","pace","style","teleprompter":true,"reviewable":true,"durationSec":36,"items":[{"time":"00–02","stage":"Gancho","text":"spoken line","note":"shot/audio","screen":"words on screen"}]} reel script with Storyboard ↔ Teleprompter and scene-by-scene cut review
- {"type":"copy","label":"Legenda","text","editable":true,"preview":"instagram"} caption with Copy button, optional inline edit and 125-char Instagram fold check
- Studio & ops parts:
  - {"type":"schedule_grid","account","days":["Seg","Ter","Qua","Qui","Sex"],"published":[...],"items":[{"id","day","title","format","funnel","selected":true}]} weekly calendar + 3x3 feed cover grid
  - {"type":"art_review","account","ratio":"4:5","safeZone":true,"variants":[{"id","label","title","sub","tone","image"}]} proofing board with Instagram/Reels Safe Zone toggle and spatial revision pins
  - {"type":"ad_preview","platform":"meta","account","headline":"{gancho}","body","cta","metrics":[{"label","value":"cpl","format":"brl"}]} paid ad card paired with slider/compute formulas
  - {"type":"channel_draft","channel":"email|linkedin|whatsapp","from","to","subject","attachment","tones":[{"label","text"}],"text","editable":true} editable channel-shaped approval preview
  - {"type":"meeting_actions","duration","decisions":[...],"items":[{"id","text","owner","due","selected":true}]} post-call decisions and inline-editable owner/date action list
  - {"type":"scope_builder","name":"escopo","costName":"custo","items":[{"id","title","price":1800,"cost":800,"selected":true}]} modular deliverables feeding compute formulas via {escopo}, {custo}, {escopo_count}
  - {"type":"compare","label","selectable":true,"name":"lado","left":{...},"right":{...}} side-by-side A/B or before/after comparison
  - {"type":"checklist","label","items":[{"id","text","owner","status":"done|pending|blocked"}]} go-live readiness tracker with pending nudge CTA
  - {"type":"references","label","items":[{"id","source","title","format","insight","url"}]} saveable swipe-file and research references (https:// only)
Actions with {"label":"Aprovar e mandar pra Rosa","say":"...","primary":true} automatically append any inline slide/copy edits to say.
Copy, art and reel blocks get a next-step panel under them (card, client, week, producer in Gestão). While a block's state says awaiting_next_step_panel, let the person confirm there: don't ask which client or week and don't make a second card. When it names card=<id>, put finished work on that card.
format: brl (1200 is R$ 1.200), brl_cents (120050 centavos is R$ 1.200,50), mil (12 is R$ 12 mil: the value is in thousands), pct, int. A chart takes unit ("R$", "%", "h").
Keep original prices in data as centavos. Round only the final total (ties toward +infinity). Guard calculations and sends that read inputs hidden by when.

A value, a "set" and a "when" are formulas, written as text: + - * / % ^, == != < > <= >=, && || !, a ? b : c, 'text', [lists], {label: 'A', value: x}, row.field, list[0]. Functions: min max abs round(x, digits) floor ceil sqrt clamp(x, lo, hi) sum avg count len map filter find sort reverse slice first last range join includes lower upper text number fmt(x, 'brl') if. List functions take a step: sum(items, x => x.price * x.qty), map(range(12), m => {label: 'M' + (m + 1), value: saldo * (1 + taxa / 100) ^ m}), filter(lojas, l => cidade == 'Todas' || l.cidade == cidade).

A draw button asks the server to pick once for everyone; a result with that name shows the pick.

To get an answer, add send: {"label":"Usar este preço","text":"Usar {preco:brl}.","needs":["a"],"hint":"Why it waits"}. The app shows the text and the button outside the block and the person decides; it reaches you as their message. needs lists values that must be filled or true. Add it only when your next step depends on the answer: you read what people set even without it.

When a number comes from your own formula, show how in a "more" part and call it an estimate. If the block is refused, the error says where (parts[2].value: ...): fix that and call again.

Example:
{"data":{"custo":40},"compute":{"margem":"(preco - custo) / preco * 100"},"parts":[{"type":"slider","name":"preco","label":"Preço","min":50,"max":200,"step":10,"value":100,"format":"brl"},{"type":"stat","label":"Margem","value":"margem","format":"pct"}],"send":{"label":"Usar este preço","text":"Usar {preco:brl}."}}

A draw:
{"parts":[{"type":"result","label":"Sorteado","value":"nome"},{"type":"actions","align":"center","buttons":[{"label":"Sortear","draw":{"name":"nome","options":["Ana","Bia"]}}]}]}

Only when no part can show it (a game, a free drawing, an animation), send html instead of spec: short HTML with an inline script and canvas, no <html> or <body>, no network, colors only from the CSS variables --ink, --muted, --raised, --line and --s1 to --s6. agentes.set(name, value), agentes.on(s => ...) and agentes.draw(name, options) share its state like the parts do. It shows as a card that runs only when a person presses it, so a spec is always better when the parts reach.`;

const str = (v: unknown) => (typeof v === "string" ? v : "");
const failed = (error: unknown): ToolOutput => ({
  content: `Failed: ${error instanceof Error ? error.message : String(error)}`,
  isError: true,
});
const actorOf = async (ctx: ToolContext, db: Database) => {
  const place = await personCardPlace(db, ctx);
  return {
    type: "agent" as const,
    agentId: ctx.agentId,
    channelId: place.channelId,
    threadId: place.threadId,
    runId: ctx.runId,
  };
};

export interface PollVote {
  userId: string;
  option: number;
}

/** A poll as the apps draw it; its question and options are the artifact's content (`poll.updated`). */
export interface PollView {
  id: string;
  closesAt: string;
  closedAt: string | null;
  /** How many people can answer: the conversation's members, or more when others voted. */
  people: number;
  votes: PollVote[];
}

async function memberCount(db: Database, channelId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(channelMembers)
    .where(and(eq(channelMembers.channelId, channelId), isNotNull(channelMembers.userId)));
  return row?.n ?? 0;
}

async function loadPollView(db: Database, orgId: string, artifactId: string, channelId: string): Promise<PollView> {
  const [poll] = await db
    .select()
    .from(polls)
    .where(and(eq(polls.artifactId, artifactId), eq(polls.orgId, orgId)));
  if (!poll) throw new NotFoundError("Poll not found");
  const votes = await db
    .select({ userId: pollVotes.userId, option: pollVotes.option })
    .from(pollVotes)
    .where(eq(pollVotes.artifactId, artifactId));
  const voters = new Set(votes.map((v) => v.userId)).size;
  return {
    id: artifactId,
    closesAt: poll.closesAt.toISOString(),
    closedAt: poll.closedAt?.toISOString() ?? null,
    people: Math.max(voters, await memberCount(db, channelId)),
    votes,
  };
}

/** A poll, for someone who can see its conversation. */
export async function getPoll(deps: ArtifactDeps, userId: string, orgId: string, artifactId: string) {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId);
  if (a.kind !== "poll" || !a.channelId) throw new NotFoundError("Poll not found");
  return loadPollView(deps.db, orgId, artifactId, a.channelId);
}

/** A person's choices, replacing their last ones. Empty takes their vote back. The last one in closes the poll. */
export async function votePoll(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  options: number[],
): Promise<PollView> {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId);
  if (a.kind !== "poll" || a.content.kind !== "poll" || !a.channelId) throw new NotFoundError("Poll not found");
  const { membership } = await requireChannelAccess(deps.db, userId, orgId, a.channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  const { options: labels, multiple } = a.content;
  const chosen = [...new Set(options)];
  if (chosen.some((o) => !Number.isInteger(o) || o < 0 || o >= labels.length)) {
    throw new ValidationError("no such option");
  }
  if (!multiple && chosen.length > 1) throw new ValidationError("this poll takes one option");
  await deps.db.transaction(async (tx) => {
    const [poll] = await tx
      .select()
      .from(polls)
      .where(and(eq(polls.artifactId, artifactId), eq(polls.orgId, orgId), isNull(polls.closedAt)))
      .for("update");
    if (!poll || poll.closesAt.getTime() <= Date.now()) {
      throw new ValidationError("This poll has closed", "poll.closed");
    }
    await tx.delete(pollVotes).where(and(eq(pollVotes.artifactId, artifactId), eq(pollVotes.userId, userId)));
    if (chosen.length > 0) {
      await tx.insert(pollVotes).values(chosen.map((option) => ({ orgId, artifactId, userId, option })));
    }
  });
  const poll = await loadPollView(deps.db, orgId, artifactId, a.channelId);
  await publishChannelEvent(deps.pubsub, { type: "poll.updated", channelId: a.channelId, poll });
  if (new Set(poll.votes.map((v) => v.userId)).size >= poll.people) {
    return (await closePoll(deps, orgId, artifactId)) ?? poll;
  }
  return poll;
}

/** How a closed poll came out, as the agent reads it. */
async function resultText(
  db: Database,
  content: { question: string; options: string[] },
  poll: PollView,
): Promise<string> {
  const ids = [...new Set(poll.votes.map((v) => v.userId))];
  const people = ids.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))
    : [];
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "someone";
  const lines = content.options.map((label, i) => {
    const who = poll.votes.filter((v) => v.option === i).map((v) => nameOf(v.userId));
    return `- ${label}: ${who.length}${who.length ? ` (${who.join(", ")})` : ""}`;
  });
  return `"${content.question}"\n${lines.join("\n")}\n${ids.length} of ${poll.people} people answered.`;
}

/**
 * Closes a poll once: its time came (`POLL_CLOSE_JOB`) or the last person voted. The agent that started it hears the
 * result. Returns null when it had already closed or is gone.
 */
export async function closePoll(deps: ArtifactDeps, orgId: string, artifactId: string): Promise<PollView | null> {
  const [closed] = await deps.db
    .update(polls)
    .set({ closedAt: new Date() })
    .where(and(eq(polls.artifactId, artifactId), eq(polls.orgId, orgId), isNull(polls.closedAt)))
    .returning();
  if (!closed) return null;
  const [row] = await deps.db
    .select({ agentId: artifacts.createdById, channelId: artifacts.channelId })
    .from(artifacts)
    .where(and(eq(artifacts.id, artifactId), eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt)));
  if (!row?.channelId) return null;
  const actor = { type: "agent" as const, agentId: row.agentId, channelId: row.channelId };
  const a = await getArtifact(deps, actor, orgId, artifactId);
  if (a.content.kind !== "poll" || !a.channelId) return null;
  const poll = await loadPollView(deps.db, orgId, artifactId, a.channelId);
  await publishChannelEvent(deps.pubsub, { type: "poll.updated", channelId: a.channelId, poll });
  const [run] = await deps.db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, closed.runId)));
  if (!run) return poll;
  const notice: Notice = {
    kind: "poll_result",
    from: "Your poll",
    text: await resultText(deps.db, a.content, poll),
    refs: { artifactId, runId: run.id },
  };
  const delivered = await deps.db.transaction((tx) => deliverNoticeToRun(tx, run, notice));
  await publishDelivery(deps.pubsub, delivered).catch(() => {});
  return poll;
}

type ReplyDeps = ArtifactDeps & { pubsub: PubSub; judge?: Judge };

/**
 * What a person sent back from a block: their own message to the agent that made it, in the block's place. The apps
 * show this exact text beside the button, outside the block: the block proposes, the person sends.
 */
export async function replyToBlock(
  deps: ReplyDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: { text: string; clientId?: string | null },
): Promise<MessageView> {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId);
  if (a.kind !== "block" || !a.channelId) throw new NotFoundError("Block not found");
  refuseAppView(a.content);
  const text = input.text.trim();
  if (!text) throw new ValidationError("Nothing to send");
  if (text.length > BLOCK_REPLY_CHARS) throw new ValidationError("That is too long to send");
  return replyAsPerson(deps, userId, orgId, a, text, { blockReply: { id: a.id, title: a.title } }, input.clientId);
}

/** The person's own message to the agent that made `a`, where `a` is: in a channel it names the agent. */
async function replyAsPerson(
  deps: ReplyDeps,
  userId: string,
  orgId: string,
  a: { channelId: string | null; threadId: string | null; createdBy: { id: string } },
  text: string,
  meta: Record<string, unknown>,
  clientId?: string | null,
): Promise<MessageView> {
  if (!a.channelId) throw new NotFoundError("Not in a conversation");
  const [where] = await deps.db
    .select({ kind: channels.kind, handle: agents.handle })
    .from(channels)
    .leftJoin(agents, and(eq(agents.orgId, orgId), eq(agents.id, a.createdBy.id)))
    .where(and(eq(channels.id, a.channelId), eq(channels.orgId, orgId)));
  // Other agents may be in the channel: the answer goes to the one that asked.
  const body = where?.handle && where.kind !== "dm" ? `@${where.handle} ${text}` : text;
  return postPersonMessage(deps, userId, orgId, a.channelId, { body, threadId: a.threadId, clientId, meta });
}

/**
 * A choice card's answer as the apps draw it (`choices.updated`); its questions are the artifact's content. A pick past
 * a question's last option is "Outra resposta": what was written is in `others`, at that question's place.
 */
export interface ChoicesView {
  id: string;
  answer: {
    userId: string;
    picks: number[];
    messageId: string | null;
    at: string;
    others?: (string | null)[];
  } | null;
}

/**
 * A claim whose message was never posted (the process died between the two steps) stops holding the card after this:
 * the card opens again. Posting can wait on the judge, so it is far longer than a post takes.
 */
const UNPOSTED_CLAIM_MS = 5 * 60_000;
const unposted = (artifactId: string) =>
  and(
    eq(choiceAnswers.artifactId, artifactId),
    isNull(choiceAnswers.messageId),
    lt(choiceAnswers.createdAt, new Date(Date.now() - UNPOSTED_CLAIM_MS)),
  );

/** The written answers a reply carries (`meta.choiceReply.others`), the person's message being where they live. */
async function writtenAnswers(db: Database, orgId: string, messageId: string) {
  const [row] = await db
    .select({ meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.id, messageId)))
    .limit(1);
  const others = (row?.meta.choiceReply as { others?: unknown } | undefined)?.others;
  return Array.isArray(others) && others.every((o) => o === null || typeof o === "string")
    ? (others as (string | null)[])
    : undefined;
}

async function loadChoicesView(db: Database, orgId: string, artifactId: string): Promise<ChoicesView> {
  const [row] = await db
    .select()
    .from(choiceAnswers)
    .where(and(eq(choiceAnswers.artifactId, artifactId), eq(choiceAnswers.orgId, orgId)));
  const lost = row && !row.messageId && row.createdAt.getTime() < Date.now() - UNPOSTED_CLAIM_MS;
  if (!row || lost) return { id: artifactId, answer: null };
  const others = row.messageId ? await writtenAnswers(db, orgId, row.messageId) : undefined;
  return {
    id: artifactId,
    answer: {
      userId: row.userId,
      picks: row.picks,
      messageId: row.messageId,
      at: row.createdAt.toISOString(),
      ...(others ? { others } : {}),
    },
  };
}

/** A choice card and its answer, for someone who can see its conversation. */
export async function getChoices(deps: ArtifactDeps, userId: string, orgId: string, artifactId: string) {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId);
  if (a.kind !== "choices") throw new NotFoundError("Choice card not found");
  return loadChoicesView(deps.db, orgId, artifactId);
}

/**
 * What the agent reads as the person's reply: each question with its pick, or what they wrote instead, one per line.
 * The question is always there: the agent's own history shows its reply text, not the card it sent.
 */
export function choiceReplyText(
  questions: ChoiceQuestion[],
  picks: number[],
  others: readonly (string | null | undefined)[] = [],
): string {
  return questions.map((q, i) => `${q.question} ${others[i] ?? q.options[picks[i] as number]?.label ?? ""}`).join("\n");
}

/**
 * A person picks on a choice card (ADR 0124): one option per question, or a written answer ("Outra resposta": the
 * pick past its last option, the text in `others` at its place), once, the first answer in. It goes to the agent as
 * that person's own message (`meta.choiceReply`, which keeps what was written), and the card shows the answer to
 * everyone.
 */
export async function answerChoices(
  deps: ReplyDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: { picks: number[]; others?: (string | null)[] | null; clientId?: string | null },
): Promise<{ choices: ChoicesView; message: MessageView }> {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId);
  if (a.kind !== "choices" || a.content.kind !== "choices" || !a.channelId)
    throw new NotFoundError("Choice card not found");
  const { questions } = a.content;
  const picks = input.picks;
  const others = questions.map((q, i) => (picks[i] === q.options.length ? (input.others?.[i]?.trim() ?? "") : null));
  const fits = (p: number, i: number) => {
    const q = questions[i];
    if (!q || !Number.isInteger(p)) return false;
    const written = others[i];
    if (written === null || written === undefined) return Boolean(q.options[p]);
    return written.length > 0 && written.length <= MAX_MESSAGE_LENGTH;
  };
  if (picks.length !== questions.length || !picks.every(fits))
    throw new ValidationError("Pick an option or write an answer for each question");
  const wrote = others.some((o) => o !== null);
  await deps.db.delete(choiceAnswers).where(unposted(artifactId));
  const [claimed] = await deps.db
    .insert(choiceAnswers)
    .values({ artifactId, orgId, userId, picks })
    .onConflictDoNothing()
    .returning({ artifactId: choiceAnswers.artifactId });
  if (!claimed) throw new ConflictError("This card was already answered", "choices.answered");
  const message = await replyAsPerson(
    deps,
    userId,
    orgId,
    a,
    choiceReplyText(questions, picks, others),
    { choiceReply: { id: a.id, title: a.title, ...(wrote ? { others } : {}) } },
    input.clientId,
  ).catch(async (error: unknown) => {
    // Not sent: the card stays open for another try.
    await deps.db.delete(choiceAnswers).where(eq(choiceAnswers.artifactId, artifactId));
    throw error;
  });
  await deps.db.update(choiceAnswers).set({ messageId: message.id }).where(eq(choiceAnswers.artifactId, artifactId));
  const choices = await loadChoicesView(deps.db, orgId, artifactId);
  await publishChannelEvent(deps.pubsub, { type: "choices.updated", channelId: a.channelId, choices });
  return { choices, message };
}

/** Choices need someone to pick: a run a person is behind, where people read (ADR 0124). */
export async function someoneAnswers(ctx: ToolContext) {
  if (ctx.background || !ctx.runId) return false;
  const [channel] = await onceInListing(`channel-kind:${ctx.orgId}:${ctx.channelId}`, () =>
    ctx.db
      .select({ kind: channels.kind, dmKey: channels.dmKey })
      .from(channels)
      .where(and(eq(channels.id, ctx.channelId), eq(channels.orgId, ctx.orgId))),
  );
  if (!channel || isAgentOnlyDm(channel)) return false;
  return (await runAuthorityById(ctx.db, ctx.orgId, ctx.runId)).kind === "person";
}

/**
 * `show_block` and `start_poll`: no scope, like `react` and `ask_user`, because they only speak in the agent's own
 * conversation and touch nothing outside it (ADR 0109). `tools/run-policy.ts` lists them as `HERE`.
 */
export function createBlockToolSource(deps: ArtifactDeps): ToolSource {
  const showBlock: ToolDefinition = {
    name: SHOW_BLOCK_TOOL,
    // The manual comes on first use (a call without html), not in every request (token-trim B2).
    description:
      "Show a live block in your reply: a small interactive thing the person uses now (an email/WhatsApp/post draft with `channel_draft`, `compare`, `checklist`, `meeting_actions`, a what-if simulator, options to see side by side, a filterable view, a short form); what they pick comes back to you. Use it on your own whenever using something beats reading about it; nobody needs to ask for one, and it needs no approval: the app draws it from your description and it can't reach anything. Plain numbers stay a table or a chart, reports and documents stay files, and a question with plain choices is ask_choices. Call it first with only `title` to get the manual (the parts and formulas a block is described with), then with `spec`. To change a block you showed, send its block_id.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 200, description: "What it is, in the person's language" },
        subtitle: { type: "string", maxLength: 120, description: "A short line: where the data comes from and when" },
        spec: { type: "object", description: "The block: data, state, compute, parts and send (see the manual)" },
        html: {
          type: "string",
          description: "Only when no part can show it: your own page, which runs only when a person presses it",
        },
        uses: {
          type: "array",
          items: { type: "string", maxLength: 160 },
          maxItems: 32,
          description: "Optional capabilities for HTML blocks saved as Mini-Apps: 'state' and/or '<connector>:<tool>'",
        },
        block_id: { type: "string", minLength: 36, maxLength: 36, description: "A block of yours to replace" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Show ${str(input.title)}` }),
    async execute(input, ctx) {
      const spec = input.spec;
      const html = str(input.html);
      const hasSpec = spec !== undefined && spec !== null;
      if (!hasSpec && !html.trim()) {
        const science = blockCapabilityAllowed(deps, ctx.orgId, "science") ? SCIENCE_MANUAL : "";
        const solid = blockCapabilityAllowed(deps, ctx.orgId, "solid") ? SOLID_MANUAL : "";
        return { content: BLOCK_MANUAL + science + solid };
      }
      try {
        const actor = await actorOf(ctx, deps.db);
        const title = str(input.title);
        const subtitle = str(input.subtitle).trim() || undefined;
        const blockId = str(input.block_id);
        const uses = validateUses(input.uses);
        // A server action is the server's to make (docs/adr/doug-0020-doug-sector-cards.md §4): an agent's block can't.
        if (hasSpec && specActs(parseBlockSpec(spec)).length > 0) {
          return failed(new Error('a button can\'t have "act" in your blocks: use "say" to answer you, or "open"'));
        }
        // A spec when there is one: a page runs only on a click, so the parts win when the agent sent both.
        const content: Extract<ArtifactContent, { kind: "block" }> = hasSpec
          ? { kind: "block", spec: spec as BlockSpec, subtitle }
          : { kind: "block", html, subtitle, ...(uses.length > 0 ? { uses } : {}) };
        const a = blockId
          ? await updateArtifact(deps, actor, ctx.orgId, blockId, { content, note: "updated", title })
          : await createConversationArtifact(deps, actor, ctx.orgId, { title, content });
        return {
          // Worded so no model takes the id for something to write: one wrote `::block[<id>]` into its reply.
          content: `Showing "${a.title}" under your reply (block_id ${a.id}, only to change it with show_block). It appears there by itself: your reply needs no marker, tag or id for it. Write a line or two around it, and don't repeat what it shows.`,
          data: { artifact: { id: a.id, version: a.version, title: a.title } },
        };
      } catch (error) {
        return failed(error);
      }
    },
  };

  const startPoll: ToolDefinition = {
    name: START_POLL_TOOL,
    description:
      "Start a vote among the people in this conversation: they mark options, everyone sees the votes come in, and the result reaches you when it closes (at closes_in_hours, or as soon as everyone has voted). Use it when a group has to decide; for one person's choice use ask_user or a block.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", minLength: 1, maxLength: 200 },
        options: { type: "array", items: { type: "string", minLength: 1, maxLength: 120 }, minItems: 2, maxItems: 8 },
        multiple: { type: "boolean", description: "Each person may mark more than one" },
        closes_in_hours: {
          type: "number",
          minimum: 1,
          maximum: MAX_POLL_HOURS,
          description: `Default ${DEFAULT_POLL_HOURS}`,
        },
      },
      required: ["question", "options"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Start a vote: ${cutText(str(input.question), 60)}` }),
    async execute(input, ctx) {
      try {
        const hours = typeof input.closes_in_hours === "number" ? input.closes_in_hours : DEFAULT_POLL_HOURS;
        const closesAt = new Date(Date.now() + Math.min(MAX_POLL_HOURS, Math.max(1, hours)) * 3600_000);
        const question = str(input.question);
        const a = await createConversationArtifact(deps, await actorOf(ctx, deps.db), ctx.orgId, {
          title: question,
          content: {
            kind: "poll",
            question,
            options: (input.options as string[]) ?? [],
            multiple: input.multiple === true,
          },
        });
        await deps.db.transaction(async (tx) => {
          await tx.insert(polls).values({ artifactId: a.id, orgId: ctx.orgId, runId: ctx.runId, closesAt });
          await enqueue(tx, {
            orgId: ctx.orgId,
            kind: POLL_CLOSE_JOB,
            payload: { artifactId: a.id },
            dedupeKey: `${POLL_CLOSE_JOB}:${a.id}`,
            runAt: closesAt,
          });
        });
        return {
          content: `The vote is in your reply. It closes on ${closesAt.toISOString()} or when everyone has voted, and you'll hear the result then. Say in a line what you're asking and end your turn.`,
          data: { artifact: { id: a.id, version: a.version, title: a.title } },
        };
      } catch (error) {
        return failed(error);
      }
    },
  };

  const askChoices: ToolDefinition = {
    name: ASK_CHOICES_TOOL,
    description:
      'Ask the person to pick between a few clear options on a one-click card (lettered A, B, C…) instead of listing them in your reply: which way to go, which fix, now or later. Up to 5 related decisions in one card (questions), each also taking a written answer: never add an "Other" option. Never for an open question, a secret (request_secret) or an approval of a sensitive action (that action asks by itself). The pick reaches you as their next message; to stop mid-work for an answer, use ask_user. After calling, at most one short line and end your turn: don\'t repeat the options in your text.',
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 120, description: "A few words: what is being decided" },
        questions: {
          type: "array",
          minItems: 1,
          maxItems: 5,
          items: {
            type: "object",
            properties: {
              question: { type: "string", minLength: 1, maxLength: 300 },
              options: {
                type: "array",
                minItems: 2,
                maxItems: 6,
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string", minLength: 1, maxLength: 120 },
                    description: { type: "string", maxLength: 200, description: "One short line, when it helps" },
                  },
                  required: ["label"],
                  additionalProperties: false,
                },
              },
            },
            required: ["question", "options"],
            additionalProperties: false,
          },
        },
      },
      required: ["title", "questions"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Ask: ${cutText(str(input.title), 60)}` }),
    async execute(input, ctx) {
      try {
        const questions = (input.questions as ChoiceQuestion[]) ?? [];
        if (await toldNotToAsk(deps.db, ctx.orgId, ctx.triggerMessageId)) return { content: TOLD_NOT_TO_ASK };
        if (
          questions.length > 0 &&
          questions.every((q) =>
            asksNothingReal(
              str(q.question),
              (q.options ?? []).map((o) => str(o.label)),
            ),
          )
        )
          return { content: ASKS_NOTHING_REAL };
        const a = await createConversationArtifact(deps, await actorOf(ctx, deps.db), ctx.orgId, {
          title: str(input.title).trim(),
          content: { kind: "choices", questions },
        });
        return {
          content: "The card is in your reply. Their pick reaches you as their next message: end your turn now.",
          data: { artifact: { id: a.id, version: a.version, title: a.title } },
        };
      } catch (error) {
        return failed(error);
      }
    },
  };

  // A run that lists every tool has it whoever is behind the run, and is told why it can't use it when nobody can pick.
  const choices: ToolDefinition = {
    ...askChoices,
    async execute(input, ctx) {
      if (!(await someoneAnswers(ctx))) {
        return {
          content:
            "Nobody can pick on a card in this run (a routine's work, or a conversation between agents): decide within your permissions and say what you chose, or write the options in your answer.",
          isError: true,
        };
      }
      return askChoices.execute(input, ctx);
    },
  };

  return {
    name: "blocks",
    tools: async (ctx) =>
      listsEveryTool(ctx)
        ? [showBlock, startPoll, choices]
        : [showBlock, startPoll, ...((await someoneAnswers(ctx)) ? [askChoices] : [])],
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What the apps draw as a card in the conversation rather than a file's tile: its height depends on what it holds. */
const CARD_KINDS = ["block", "poll", "choices"] as const;
/**
 * The line a reply posts for what it carries when it wrote no words of its own: "File saved." only where a file is
 * among it. A card an agent put in the conversation (a question, a vote, a live block) is no file saved: a question and
 * a vote are said as what they are, with the card's own title, and a block by its title. A connected app's view
 * (`app`) says nothing. Empty when there is nothing to say.
 */
export async function cardOrFileLine(
  db: Executor,
  orgId: string,
  attached: { id: string; title: string; app?: true }[] | undefined,
): Promise<{ body: string; code?: { code: string; params?: Record<string, string> } }> {
  const own = (attached ?? []).filter((a) => !a.app);
  if (own.length === 0) return { body: "" };
  const rows = await db
    .select({ id: artifacts.id, kind: artifacts.kind })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.orgId, orgId),
        inArray(
          artifacts.id,
          own.map((a) => a.id),
        ),
      ),
    );
  const kinds = new Map(rows.map((r) => [r.id, r.kind]));
  const isCard = (id: string) => (CARD_KINDS as readonly string[]).includes(kinds.get(id) ?? "");
  if (!own.every((a) => isCard(a.id))) return { body: "File saved.", code: { code: "file_saved" } };
  // A question first: it is what waits on the person.
  const card = own.find((a) => kinds.get(a.id) === "choices") ?? own.find((a) => kinds.get(a.id) === "poll") ?? own[0];
  const title = card?.title.trim() ?? "";
  const kind = card ? kinds.get(card.id) : undefined;
  if (kind === "choices")
    return { body: `A question for you: ${title}`, code: { code: "card_question", params: { title } } };
  if (kind === "poll") return { body: `A vote: ${title}`, code: { code: "card_poll", params: { title } } };
  return { body: title };
}

/** The most cards one page brings: a page of messages carries a few. */
const MAX_PAGE_CARDS = 40;
/** The most attached files (pictures, PDFs…) one page brings the details of, the newest first. */
const MAX_PAGE_FILES = 40;
/** The most approval cards one page brings, the newest first. */
const MAX_PAGE_APPROVALS = 40;

export interface MessageCards {
  artifacts: ArtifactDetailView[];
  polls: PollView[];
  choices: ChoicesView[];
  blocks: BlockStateView[];
  /** The approvals the messages' cards ask for (`meta.approvalId`), as `getApproval` gives each. */
  approvals: ApprovalView[];
}

/**
 * What a page of messages needs to draw its cards whole on the first paint (`include=cards`, one round trip): each
 * live block, vote and question card the messages carry (`meta.artifacts`), at the version they show, with the
 * block's state, the vote's marks and the card's answer; the details of the files they attach (a picture's tile, a
 * PDF's line), the newest first; and the approvals their cards ask for (`meta.approvalId`). Each file as its own
 * read gives it, each approval as `getApproval` does: the apps keep them where those reads go, so a conversation's
 * files and approvals cost no request each. One the person can't read is left out: its card asks for it and says so,
 * as before.
 */
export async function messageCards(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  messages: { meta?: Record<string, unknown> | null }[],
): Promise<MessageCards> {
  const shown = new Map<string, { id: string; version?: number }>();
  const approvalIds: string[] = [];
  // The newest first: past a page's bounds, the messages a conversation opens on keep theirs.
  for (const m of [...messages].reverse()) {
    const approvalId = m.meta?.approvalId;
    if (typeof approvalId === "string" && UUID.test(approvalId) && !approvalIds.includes(approvalId))
      approvalIds.push(approvalId);
    const refs = m.meta?.artifacts;
    if (!Array.isArray(refs)) continue;
    for (const r of refs as { id?: unknown; version?: unknown; deleted?: unknown }[]) {
      if (typeof r?.id !== "string" || !UUID.test(r.id) || r.deleted === true) continue;
      const version = typeof r.version === "number" ? r.version : undefined;
      shown.set(`${r.id}@${version ?? ""}`, { id: r.id, version });
    }
  }
  const out: MessageCards = { artifacts: [], polls: [], choices: [], blocks: [], approvals: [] };
  const approvalsRead =
    approvalIds.length > 0
      ? listApprovals(deps.db, userId, orgId, { ids: approvalIds.slice(0, MAX_PAGE_APPROVALS) }).catch((err) => {
          // Not for this person: each card asks for its own and says so.
          if (err instanceof NotFoundError || err instanceof ForbiddenError) return [];
          throw err;
        })
      : Promise.resolve([]);
  if (shown.size === 0) {
    out.approvals = await approvalsRead;
    return out;
  }
  const rows = await deps.db
    .select({ id: schema.artifacts.id, kind: schema.artifacts.kind })
    .from(schema.artifacts)
    .where(
      and(
        eq(schema.artifacts.orgId, orgId),
        inArray(schema.artifacts.id, [...new Set([...shown.values()].map((r) => r.id))]),
        inArray(schema.artifacts.kind, [...CARD_KINDS, "file"]),
      ),
    );
  const kinds = new Map(rows.map((r) => [r.id, r.kind]));
  const refs = [...shown.values()];
  const cards = refs.filter((r) => CARD_KINDS.includes(kinds.get(r.id) as (typeof CARD_KINDS)[number]));
  const files = refs.filter((r) => kinds.get(r.id) === "file").slice(0, MAX_PAGE_FILES);
  const [approvalViews] = await Promise.all([
    approvalsRead,
    ...[...cards.slice(0, MAX_PAGE_CARDS), ...files].map(async ({ id, version }) => {
      try {
        const a = await getArtifact(deps, { type: "person", userId }, orgId, id, version);
        if (a.kind === "poll") out.polls.push(await getPoll(deps, userId, orgId, id));
        if (a.kind === "choices") out.choices.push(await getChoices(deps, userId, orgId, id));
        if (a.kind === "block") out.blocks.push(await getBlockState(deps, userId, orgId, id, a.shownVersion));
        out.artifacts.push(a);
      } catch (err) {
        // Not readable by this person, or gone: its card loads on its own and says so.
        if (!(err instanceof NotFoundError || err instanceof ForbiddenError)) throw err;
      }
    }),
  ]);
  out.approvals = approvalViews;
  return out;
}
