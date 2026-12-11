import { createHash } from "node:crypto";
import type { ApprovalPortal, PortalCard, PortalList, PubSub, VideoCopies } from "@talos/adapters";
import { and, desc, eq, gte, isNull, ne, or, schema, sql } from "@talos/db";
import {
  type BlockSpec,
  buildPipelineSteps,
  type CompiledPortalCardContent,
  type ContentClassification,
  type ContentKind,
  classifyContentBlock,
  compileBlockForPortalCard,
  formatPortalWeekLabel,
  type PersistedPipelineExecution,
  type PersistedPipelineState,
  PIPELINE_ACTIONS,
  PIPELINE_STATE,
  type PipelineAction,
  type PipelineStage,
  type PipelineStepView,
  type PortalType,
  parseBlockSpec,
  pipelineWords,
  readPipelineState,
} from "@talos/ui/blocks/spec";
import { PORTAL_SEND_FILES, personPortalReader, portalAuthorOf, sendForApproval } from "./approval-portal";
import { portalClientNaming } from "./approval-portal-clients";
import { withoutFinance } from "./approval-portal-private";
import {
  type PortalTaskDeps,
  portalHere,
  portalTaskRefs,
  startPortalAgent,
  syncPortalTaskForItem,
  syncPortalTasks,
} from "./approval-portal-tasks";
import { type ArtifactDeps, fileRefOf, getArtifact } from "./artifacts";
import { canTalkTo, REACH_COLUMNS, speakerOf } from "./audience";
import {
  type BlockStateView,
  claimPipelineExecution,
  finishPipelineExecution,
  getBlockState,
  markPipelineApproved,
  releasePipelineExecution,
  writeBlockPipeline,
} from "./block-state";
import { requireChannelAccess } from "./channels";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { type Judge, type JudgeAnswer, type JudgeQuestion, judgeNameFor } from "./judge";
import { postPersonMessage } from "./messages";
import { can, type Membership } from "./organizations";
import { findConversationPortalCards } from "./portal-card-links";
import { cardDayRefusal, realDay } from "./portal-list-weeks";
import { personLocale } from "./requester";
import { isRightHand } from "./right-hand";
import { closedRefusal } from "./standing";

const { agents, artifacts, artifactVersions, blockStates, issues, messages, portalClients, users } = schema;

/**
 * A content block's next step (docs/adr/doug-0152-jev-content-pipeline.md): what a person's approval of a carousel, a
 * reel's script, a piece of art or a week's grid leads to (a card in Gestão for the producer, the files on the card
 * the work already has, the client's approval, a hand-off), decided by Jev over a baseline the rules give and held to
 * what the workspace really has: only agents the person may talk to, only clients and plan lists they see, never a
 * client's finance. What the server did is kept in the block's state under `PIPELINE_STATE`, once per request.
 */

/** The judgment's name, for usage records, fakes and logs. */
export const CONTENT_PIPELINE_JUDGE_KIND = "content_next_step";
/** How long the judge may take before the rules' answer stands. */
const JUDGE_TIMEOUT_MS = 2500;
/** What a decision is kept for, by block state: a panel opened again within it reads the same answer. */
const DECISION_TTL_MS = 2 * 60_000;
const DECISIONS_KEPT = 500;
/** What the block's state keeps of what the server did: the latest ones. */
const EXECUTIONS_KEPT = 12;
/** Clients whose lists one plan reads, and how many at once. */
const CLIENTS_READ = 60;
const LISTS_AT_ONCE = 6;
/** Cards offered to pick from. */
const EXISTING_CARDS = 40;
/** Drive files of the conversation offered to put on a card. */
const RECENT_FILES = 20;
/** Cards one batch makes. */
const BATCH_CARDS = 20;
/** The same ids the portal mints (`c-…`, `l-…`) or its own portal's UUIDs. */
const PORTAL_ID = /^(?:[a-z]-[0-9a-f]{6,32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export type BlockPipelineContentKind = ContentKind;
export type BlockPipelineStage = PipelineStage;
export type BlockPipelineAction = PipelineAction;
export type BlockPipelineStepView = PipelineStepView;
export type BlockPipelineExecution = PersistedPipelineExecution;
export type BlockPipelinePersistedState = PersistedPipelineState;
export type BlockPipelinePostType = PortalType;
export type BlockPipelineSource = "jev" | "llm" | "rules";

export interface BlockPipelineClientOption {
  client: string;
  name: string;
  handle: string | null;
  color: string | null;
}

export interface BlockPipelineListOption {
  id: string;
  client: string;
  name: string;
  label: string;
  week: { from: string; to: string } | null;
  cardCount: number;
  isCurrentWeek: boolean;
}

export interface BlockPipelineAgentOption {
  id: string;
  name: string;
  handle: string;
  role: string;
  line: string;
  houseTemplate: string | null;
  look: { color: string; eyes: string; accessory: string } | null;
  suggestedReason?: string | null;
}

export interface BlockPipelineFileOption {
  id: string;
  title: string;
  contentType: string | null;
  kind: string;
  preselected: boolean;
}

export interface BlockPipelineLinkedCard {
  id: string;
  client: string;
  title: string;
  type: BlockPipelinePostType;
  state: "todo" | "doing";
  listId: string | null;
  listName: string | null;
  produceOn: string | null;
  date: string | null;
  taskId: string | null;
  taskNumber: number | null;
  memberIds: string[];
  filesCount: number;
  itemId: string | null;
}

export interface BlockPipelineRecommendation {
  action: BlockPipelineAction;
  agentId: string | null;
  agentName: string | null;
  agentHandle: string | null;
  client: string | null;
  clientName: string | null;
  listId: string | null;
  listName: string | null;
  cardId: string | null;
  headline: string;
  reason: string;
  ctaLabel: string;
  secondaryAction: BlockPipelineAction | null;
  secondaryLabel: string | null;
  source: BlockPipelineSource;
  confidence: number;
  latencyMs: number;
}

export interface BlockPipelineCardPreview {
  title: string;
  type: BlockPipelinePostType;
  caption: string;
  descriptionPreview: string;
  slidesCount: number;
  scenesCount: number;
  hasArtNotes: boolean;
}

export interface BlockPipelinePlan {
  artifactId: string;
  version: number;
  applicable: boolean;
  contentKind: BlockPipelineContentKind;
  stage: BlockPipelineStage;
  approved: boolean;
  approvedAt: string | null;
  approvedByName: string | null;
  portalEnabled: boolean;
  canAssignWork: boolean;
  steps: BlockPipelineStepView[];
  recommendation: BlockPipelineRecommendation;
  cardPreview: BlockPipelineCardPreview;
  linkedCard: BlockPipelineLinkedCard | null;
  options: {
    agents: BlockPipelineAgentOption[];
    clients: BlockPipelineClientOption[];
    listsByClient: Record<string, BlockPipelineListOption[]>;
    existingCards: BlockPipelineLinkedCard[];
    attachableFiles: BlockPipelineFileOption[];
  };
  persisted: BlockPipelinePersistedState | null;
}

export interface BlockPipelinePlanInput {
  version?: number;
  refresh?: boolean;
  /** The button that approved the work, and the message it sent: what the judge reads of the person's intent. */
  actionLabel?: string | null;
  actionText?: string | null;
}

export interface BlockPipelineApproveInput {
  version: number;
  clientRequestId: string;
  label?: string | null;
  say?: string | null;
  buttonKey?: string | null;
}

export interface BlockPipelineApproveResult {
  ok: true;
  block: BlockStateView;
  plan: BlockPipelinePlan;
}

export interface BlockPipelineExecuteInput {
  version: number;
  clientRequestId: string;
  action: BlockPipelineAction;
  agentId?: string | null;
  client?: string | null;
  listId?: string | null;
  newListName?: string | null;
  newListWeek?: { from: string; to: string } | null;
  cardId?: string | null;
  title?: string | null;
  caption?: string | null;
  produceOn?: string | null;
  postDate?: string | null;
  note?: string | null;
  artifactIds?: string[];
  sendToClient?: boolean;
}

export interface BlockPipelineExecuteResult {
  ok: true;
  deduplicated: boolean;
  execution: BlockPipelineExecution;
  block: BlockStateView;
  plan: BlockPipelinePlan;
}

export interface ContentPipelineDeps extends ArtifactDeps {
  pubsub: PubSub;
  judge?: Judge;
  /** The whole portal: what a person reads of it is narrowed here, by their role (ADR 9001 §21). */
  portal?: ApprovalPortal | null;
  log?: PortalTaskDeps["log"];
  now?: () => Date;
  /** Smaller copies of long videos sent to the client's approval, as the portal's own send makes them. */
  videoCopies?: VideoCopies | null;
}

type AgentRow = {
  id: string;
  name: string;
  handle: string;
  role: string;
  houseTemplate: string | null;
  appearance: { color: string; eyes: string; accessory: string } | null;
  statusText: string | null;
  builtin: "right_hand" | null;
} & Parameters<typeof canTalkTo>[0];

const AGENT_COLUMNS = {
  ...REACH_COLUMNS,
  id: agents.id,
  name: agents.name,
  handle: agents.handle,
  role: agents.role,
  houseTemplate: agents.houseTemplate,
  appearance: agents.appearance,
  statusText: agents.statusText,
  builtin: agents.builtin,
};

/** Everything a block's next step is decided from, read once per request. */
interface PipelineContext {
  artifactId: string;
  version: number;
  title: string;
  channelId: string;
  threadId: string | null;
  createdAt: string;
  spec: BlockSpec | null;
  membership: Membership;
  canPost: boolean;
  canAssignWork: boolean;
  locale: string;
  personName: string;
  channel: { name: string; kind: string; topic: string };
  creatorAgent: AgentRow | null;
  block: BlockStateView;
  persisted: PersistedPipelineState | null;
  classified: ContentClassification;
  compiled: CompiledPortalCardContent;
  eligibleAgents: AgentRow[];
  portalActive: boolean;
  /** The portal as this person sees it (no finance unless an administrator); null: none here. */
  portal: ApprovalPortal | null;
  /** The whole portal, for the task passes that follow a change (they skip finance by its flag). */
  rawPortal: ApprovalPortal | null;
  clients: BlockPipelineClientOption[];
  listsByClient: Record<string, BlockPipelineListOption[]>;
  cards: PortalCard[];
  taskRefs: Map<string, { id: string; number: number }>;
  existingCards: BlockPipelineLinkedCard[];
  linkedCard: BlockPipelineLinkedCard | null;
  attachableFiles: BlockPipelineFileOption[];
  today: string;
}

/** Lowercase, without accents: "Vídeo" and "video" read the same. */
const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
const isPortalAction = (action: PipelineAction) =>
  action === "handoff_and_card" ||
  action === "create_card_only" ||
  action === "attach_to_card" ||
  action === "send_to_client_portal" ||
  action === "batch_schedule_cards";
const isMedia = (contentType: string | null) => !!contentType && /^(image|video)\//.test(contentType);

/** Words of three letters or more, for comparing titles and names. */
function tokensOf(text: string): Set<string> {
  return new Set(
    plain(text)
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3),
  );
}

/** How alike two titles are by their words (Dice: twice the shared words over all of them), 0..1. */
function titleLikeness(a: string, b: string): number {
  const x = tokensOf(a);
  const y = tokensOf(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared += 1;
  return (2 * shared) / (x.size + y.size);
}

/** The kind of post a scheduled item or an idea is, from its format and title. */
function postTypeOfText(text: string): BlockPipelinePostType {
  const hints = plain(text);
  if (/\bstor(?:y|ies|ys)\b/.test(hints)) return "story";
  if (/carross?el|carousel|slides?\b|lamina/.test(hints)) return "carousel";
  if (/\breels?\b|\bvideos?\b|\broteiro\b|\bshorts?\b|\btiktok\b/.test(hints)) return "reel";
  return "image";
}

/** Runs `work` over `items`, `limit` at a time, in their order. */
async function inBatches<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += limit) out.push(...(await Promise.all(items.slice(i, i + limit).map(work))));
  return out;
}

/**
 * Who produces each kind of content, by the house template first and then by the words of an agent's handle, role
 * and status line: a workspace that named its designer otherwise still finds it.
 */
const SPECIALISTS: Partial<Record<ContentKind | "review", { templates: string[]; words: RegExp }>> = {
  reel: { templates: ["sony"], words: /video|reel|editor|edicao|motion|corte/ },
  carousel: { templates: ["rosa"], words: /arte|design|criativ|visual|carross|ilustr/ },
  image: { templates: ["rosa"], words: /arte|design|criativ|visual|ilustr/ },
  story: { templates: ["rosa"], words: /arte|design|criativ|visual|stor/ },
  ad: { templates: ["mark", "rosa"], words: /trafego|\bads?\b|midia paga|anuncio|performance|design/ },
  channel_draft: { templates: ["social-media"], words: /social|comunic|copy|midia/ },
  ideas: { templates: ["chess", "copywriter"], words: /estrateg|copy|roteir|redat|conteudo/ },
  schedule: { templates: ["social-media", "chess"], words: /social|estrateg|conteudo|planej/ },
  review: { templates: ["social-media", "max"], words: /social|atendim|cliente|account|comunic/ },
};

/** The agent best fitted to produce this kind of content, never the block's own author while another one fits. */
function matchSpecialist(kind: ContentKind | "review", candidates: AgentRow[], creator: AgentRow | null) {
  const rule = SPECIALISTS[kind];
  if (!rule || candidates.length === 0) return null;
  const scored = candidates
    .map((agent) => {
      const template = (agent.houseTemplate ?? "").toLowerCase();
      const handle = agent.handle.toLowerCase();
      const rank = rule.templates.findIndex((t) => t === template || t === handle);
      const words = plain(`${agent.handle} ${agent.name} ${agent.role} ${agent.statusText ?? ""}`);
      const score = rank >= 0 ? 10 - rank : rule.words.test(words) ? 1 : 0;
      return { agent, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  const other = scored.find((s) => s.agent.id !== creator?.id);
  return (other ?? scored[0])?.agent ?? null;
}

/** The client a block is for: the account it names, its conversation, its title or tags; the only one when one. */
function matchClient(ctx: Pick<PipelineContext, "clients" | "classified" | "channel" | "title">) {
  if (ctx.clients.length === 0) return null;
  if (ctx.clients.length === 1) return ctx.clients[0] ?? null;
  const account = plain((ctx.classified.accountHint ?? "").replace(/^@/, ""));
  const hints = plain([ctx.channel.name, ctx.channel.topic, ctx.title, ...ctx.classified.tags].join(" "));
  let best: { client: BlockPipelineClientOption; score: number } | null = null;
  for (const client of ctx.clients) {
    const names = [client.client, client.name, client.handle ?? ""]
      .map((n) => plain(n.replace(/^@/, "")).trim())
      .filter((n) => n.length >= 3);
    let score = 0;
    if (
      account &&
      names.some((n) => n === account || n.replace(/[^a-z0-9]/g, "") === account.replace(/[^a-z0-9]/g, ""))
    )
      score = 3;
    else if (names.some((n) => hints.includes(n))) score = 2;
    else if (account && names.some((n) => account.includes(n) || n.includes(account))) score = 1;
    if (score > 0 && (!best || score > best.score)) best = { client, score };
  }
  return best?.client ?? null;
}

/** The week the work goes in: one the block names (by name or by a day in it), else this week, the next, the first. */
function matchList(lists: BlockPipelineListOption[], ctx: Pick<PipelineContext, "title" | "classified" | "compiled">) {
  if (lists.length === 0) return null;
  const hints = plain([ctx.title, ...ctx.classified.tags].join(" "));
  const named = lists.find((l) => plain(l.name).length >= 4 && hints.includes(plain(l.name)));
  if (named) return named;
  const days = ctx.compiled.selectedScheduleItems.map((i) => realDay(i.day)).filter((d): d is string => !!d);
  const dated = lists.find((l) => l.week && days.some((d) => l.week && d >= l.week.from && d <= l.week.to));
  if (dated) return dated;
  return lists.find((l) => l.isCurrentWeek) ?? lists[0] ?? null;
}

/** Lists in the order a person picks from: this week, the weeks ahead, lists with no week, then past weeks. */
function sortLists(lists: BlockPipelineListOption[], today: string) {
  const group = (l: BlockPipelineListOption) => (l.isCurrentWeek ? 0 : !l.week ? 2 : l.week.from > today ? 1 : 3);
  return lists
    .map((l, i) => ({ l, i }))
    .sort((a, b) => {
      const ga = group(a.l);
      const gb = group(b.l);
      if (ga !== gb) return ga - gb;
      if (ga === 1) return (a.l.week?.from ?? "").localeCompare(b.l.week?.from ?? "");
      if (ga === 3) return (b.l.week?.from ?? "").localeCompare(a.l.week?.from ?? "");
      return a.i - b.i;
    })
    .map((x) => x.l);
}

const agentOption = (agent: AgentRow): BlockPipelineAgentOption => ({
  id: agent.id,
  name: agent.name,
  handle: agent.handle,
  role: agent.role,
  line: agent.statusText ?? "",
  houseTemplate: agent.houseTemplate,
  look: agent.appearance
    ? {
        color: agent.appearance.color ?? "",
        eyes: agent.appearance.eyes ?? "",
        accessory: agent.appearance.accessory ?? "",
      }
    : null,
});

/** A card as the panel shows it, with its list's name and its task. */
function linkedOf(
  card: PortalCard,
  listNames: Map<string, string>,
  taskRefs: Map<string, { id: string; number: number }>,
): BlockPipelineLinkedCard {
  const task = taskRefs.get(card.id);
  return {
    id: card.id,
    client: card.client,
    title: card.title,
    type: card.type,
    state: card.state,
    listId: card.list,
    listName: card.list ? (listNames.get(card.list) ?? null) : null,
    produceOn: card.produceOn,
    date: card.date,
    taskId: task?.id ?? null,
    taskNumber: task?.number ?? null,
    memberIds: card.members,
    filesCount: card.files.length,
    itemId: card.item,
  };
}

const isOpenCard = (card: PortalCard) => !card.item && !card.done && !card.material && !card.finance;

/** The person's view of the block and everything around it that the next step reads. */
async function loadContext(
  deps: ContentPipelineDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version?: number,
): Promise<PipelineContext> {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId, version);
  if (a.kind !== "block" || !a.channelId || a.content.kind !== "block") throw new NotFoundError("Block not found");
  const channelId = a.channelId;
  const { channel, membership } = await requireChannelAccess(deps.db, userId, orgId, channelId);
  const now = deps.now?.() ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const [locale, [person], block] = await Promise.all([
    personLocale(deps.db, userId),
    deps.db.select({ name: users.name }).from(users).where(eq(users.id, userId)),
    getBlockState(deps, userId, orgId, artifactId, a.shownVersion),
  ]);
  // A connected app's view or the agent's own page holds no content of ours to move on: never a pipeline.
  let spec: BlockSpec | null = null;
  if (a.content.spec && a.content.app === undefined) {
    try {
      spec = parseBlockSpec(a.content.spec);
    } catch {
      spec = null;
    }
  }
  const classified: ContentClassification = spec
    ? classifyContentBlock(spec, a.title)
    : {
        applicable: false,
        contentKind: "other",
        portalType: "image",
        initialStage: "copy",
        accountHint: null,
        tags: [],
      };
  const compiled = spec
    ? compileBlockForPortalCard(spec, block.state, a.title, locale)
    : compileBlockForPortalCard({ parts: [] } as unknown as BlockSpec, {}, a.title, locale);
  const persisted = readPipelineState(block.state);

  const base: PipelineContext = {
    artifactId,
    version: a.shownVersion,
    title: a.title,
    channelId,
    threadId: a.threadId,
    createdAt: a.createdAt,
    spec,
    membership,
    canPost: can(membership, "post"),
    canAssignWork: can(membership, "assign_work"),
    locale,
    personName: person?.name ?? "",
    channel: { name: channel.name, kind: channel.kind, topic: channel.topic },
    creatorAgent: null,
    block,
    persisted,
    classified,
    compiled,
    eligibleAgents: [],
    portalActive: false,
    portal: null,
    rawPortal: deps.portal ?? null,
    clients: [],
    listsByClient: {},
    cards: [],
    taskRefs: new Map(),
    existingCards: [],
    linkedCard: null,
    attachableFiles: [],
    today,
  };
  if (!classified.applicable) return base;

  const rows = (await deps.db
    .select(AGENT_COLUMNS)
    .from(agents)
    .where(and(eq(agents.orgId, orgId), isNull(agents.deletedAt), isNull(agents.archivedAt)))) as AgentRow[];
  const speaker = speakerOf(membership);
  base.eligibleAgents = rows.filter((agent) => !isRightHand(agent) && canTalkTo(agent, userId, speaker));
  if (a.createdBy.type === "agent") base.creatorAgent = rows.find((agent) => agent.id === a.createdBy.id) ?? null;

  base.portalActive = Boolean(deps.portal && (await portalHere(deps.db, orgId)));
  if (base.portalActive && deps.portal) {
    const portal = can(membership, "administrator") ? deps.portal : withoutFinance(deps.portal);
    base.portal = portal;
    await loadPortal(deps, orgId, base, portal).catch((error) => {
      // The portal not answering leaves the panel with what doesn't need it: a hand-off still works.
      deps.log?.warn("content pipeline: the approval portal could not be read", {
        error: error instanceof Error ? error.message : String(error),
      });
      base.portalActive = false;
      base.portal = null;
    });
  }
  base.attachableFiles = await attachableFilesOf(deps, userId, orgId, base);
  return base;
}

/** The clients, their plan lists, the cards and the card this block is tied to, as the person sees them. */
async function loadPortal(deps: ContentPipelineDeps, orgId: string, ctx: PipelineContext, portal: ApprovalPortal) {
  const [cards, items, naming, taskRefs, looks, kept] = await Promise.all([
    portal.cards(),
    portal.items().catch(() => []),
    portalClientNaming(deps.db, orgId),
    portalTaskRefs(deps.db, orgId),
    portal.clientLooks().catch(() => ({ colors: {}, logos: {} }) as Awaited<ReturnType<ApprovalPortal["clientLooks"]>>),
    deps.db
      .select({ client: portalClients.client, handle: portalClients.handle, color: portalClients.color })
      .from(portalClients)
      .where(eq(portalClients.orgId, orgId)),
  ]);
  ctx.cards = cards;
  ctx.taskRefs = new Map([...taskRefs].map(([cardId, ref]) => [cardId, { id: ref.id, number: ref.number }]));
  const keptBy = new Map(kept.map((k) => [k.client, k]));
  const slugs = new Set([
    ...cards.map((c) => c.client),
    ...items.map((i) => i.client),
    ...Object.keys(looks.colors),
    ...Object.keys(looks.logos),
    ...naming.made.keys(),
    ...kept.map((k) => k.client),
  ]);
  ctx.clients = [...slugs]
    .filter((slug) => slug && !naming.hidden.has(slug))
    .map((slug) => ({
      client: slug,
      name: naming.names.get(slug) ?? slug,
      handle: keptBy.get(slug)?.handle ?? null,
      color: looks.colors[slug] ?? keptBy.get(slug)?.color ?? null,
    }))
    .sort((x, y) => x.name.localeCompare(y.name))
    .slice(0, CLIENTS_READ);

  const listNames = new Map<string, string>();
  const lists = await inBatches(ctx.clients, LISTS_AT_ONCE, async (c) => ({
    client: c.client,
    lists: await portal.lists(c.client).catch((): PortalList[] => []),
  }));
  for (const { client, lists: all } of lists) {
    for (const l of all) listNames.set(l.id, l.name);
    // Work goes to the schedule only: never a shelf of materials, never finance.
    const plan = all
      .filter((l) => l.kind === "plan")
      .map(
        (l): BlockPipelineListOption => ({
          id: l.id,
          client,
          name: l.name,
          label: formatPortalWeekLabel(l, ctx.locale),
          week: l.week ?? null,
          cardCount: cards.filter((card) => card.list === l.id).length,
          isCurrentWeek: !!l.week && l.week.from <= ctx.today && ctx.today <= l.week.to,
        }),
      );
    ctx.listsByClient[client] = sortLists(plan, ctx.today);
  }

  const visible = cards.filter((card) => !card.finance && !card.material);
  const byId = new Map(visible.map((card) => [card.id, card]));
  const found = await linkedCardId(deps, orgId, ctx, byId);
  const linked = found.confirmed ? byId.get(found.confirmed) : undefined;
  ctx.linkedCard = linked ? linkedOf(linked, listNames, ctx.taskRefs) : null;
  const preferred = ctx.linkedCard?.client ?? matchClient(ctx)?.client ?? null;
  // A card that only looks like this work is offered first, never taken on its own.
  const likely = new Map(found.candidates.map((id, i) => [id, found.candidates.length - i]));
  ctx.existingCards = visible
    .filter(isOpenCard)
    .sort(
      (x, y) =>
        (likely.get(y.id) ?? 0) - (likely.get(x.id) ?? 0) ||
        Number(y.client === preferred) - Number(x.client === preferred) ||
        y.updatedAt - x.updatedAt,
    )
    .slice(0, EXISTING_CARDS)
    .map((card) => linkedOf(card, listNames, ctx.taskRefs));
}

/**
 * The card this block's work already has (`confirmed`), in order: the one this block, or an earlier version of it,
 * was tied to; the card of the task whose conversation this is; one another block of the same thread was tied to;
 * outside a thread, one another block of the conversation was tied to, only when this block reviews finished work, so
 * art made after a copy's approval lands on that copy's card while a new copy never takes an old copy's card. Cards
 * that only look like the work (another block's outside a thread, an open card of its client with nearly the same
 * title) are `candidates`: offered first, never taken without the person picking one.
 */
async function linkedCardId(
  deps: ContentPipelineDeps,
  orgId: string,
  ctx: PipelineContext,
  cards: Map<string, PortalCard>,
): Promise<{ confirmed: string | null; candidates: string[] }> {
  const candidates: string[] = [];
  const offer = (id: string) => {
    if (cards.has(id) && !candidates.includes(id)) candidates.push(id);
  };
  const own = ctx.persisted?.cardId;
  if (own && cards.has(own)) return { confirmed: own, candidates };

  const near = await deps.db
    .select({ artifactId: blockStates.artifactId, state: blockStates.state })
    .from(blockStates)
    .innerJoin(artifacts, eq(artifacts.id, blockStates.artifactId))
    .where(
      and(
        eq(blockStates.orgId, orgId),
        eq(artifacts.orgId, orgId),
        eq(artifacts.channelId, ctx.channelId),
        ctx.threadId ? eq(artifacts.threadId, ctx.threadId) : isNull(artifacts.threadId),
        eq(artifacts.kind, "block"),
        isNull(artifacts.deletedAt),
        or(
          ne(blockStates.artifactId, ctx.artifactId),
          and(eq(blockStates.artifactId, ctx.artifactId), ne(blockStates.version, ctx.version)),
        ),
        sql`${blockStates.state}->${PIPELINE_STATE}->>'cardId' is not null`,
      ),
    )
    .orderBy(desc(blockStates.updatedAt))
    .limit(10);
  for (const row of near) {
    const id = readPipelineState(row.state)?.cardId;
    if (row.artifactId === ctx.artifactId && id && cards.has(id)) return { confirmed: id, candidates };
  }

  const tasks = await deps.db
    .select({ source: issues.source })
    .from(issues)
    .where(
      and(
        eq(issues.orgId, orgId),
        sql`${issues.source}->>'type' = 'portal'`,
        or(
          eq(issues.conversationChannelId, ctx.channelId),
          ...(ctx.threadId ? [eq(issues.threadRootId, ctx.threadId)] : []),
        ),
      ),
    )
    .limit(5);
  for (const t of tasks) {
    const id = (t.source as { cardId?: unknown }).cardId;
    if (typeof id === "string" && cards.has(id)) return { confirmed: id, candidates };
  }

  // A card a person linked in this conversation (its thread, else its last hours): the copy is for that card
  // (docs/adr/doug-0162-manual-client-approval-upload.md).
  const linked = await findConversationPortalCards(deps.db, orgId, {
    channelId: ctx.channelId,
    threadRootId: ctx.threadId,
    triggerMessageId: null,
  }).catch(() => []);
  for (const ref of linked) if (cards.has(ref.cardId)) return { confirmed: ref.cardId, candidates };

  const sameWork = !!ctx.threadId || ctx.classified.initialStage === "review";
  for (const row of near) {
    const id = readPipelineState(row.state)?.cardId;
    if (!id || !cards.has(id)) continue;
    if (sameWork) return { confirmed: id, candidates };
    offer(id);
  }

  const client = matchClient(ctx);
  if (client) {
    const alike = [...cards.values()]
      .filter((card) => card.client === client.client && isOpenCard(card))
      .map((card) => ({ id: card.id, score: titleLikeness(card.title, ctx.compiled.title) }))
      .filter((c) => c.score >= 0.6)
      .sort((x, y) => y.score - x.score);
    for (const c of alike) offer(c.id);
  }
  return { confirmed: null, candidates };
}

/**
 * The Drive files of the block's conversation (its thread, when in one) the person may read, the newest first: the
 * pictures and videos shown with the block, or made by the same run, come already picked when the block reviews
 * finished work.
 */
async function attachableFilesOf(
  deps: ContentPipelineDeps,
  userId: string,
  orgId: string,
  ctx: PipelineContext,
): Promise<BlockPipelineFileOption[]> {
  const since = new Date(Date.parse(ctx.createdAt) - 86_400_000);
  const [shownWith, made, recent] = await Promise.all([
    deps.db
      .select({ meta: messages.meta })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          eq(messages.channelId, ctx.channelId),
          gte(messages.createdAt, Number.isNaN(since.getTime()) ? new Date(0) : since),
          isNull(messages.deletedAt),
          sql`${messages.meta}->'artifacts' @> ${JSON.stringify([{ id: ctx.artifactId }])}::jsonb`,
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(1),
    deps.db
      .select({ runId: artifactVersions.runId })
      .from(artifactVersions)
      .where(and(eq(artifactVersions.artifactId, ctx.artifactId), eq(artifactVersions.version, ctx.version))),
    deps.db
      .select({
        id: artifacts.id,
        title: artifacts.title,
        kind: artifacts.kind,
        contentType: artifactVersions.contentType,
        runId: artifactVersions.runId,
      })
      .from(artifacts)
      .leftJoin(
        artifactVersions,
        and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.currentVersion)),
      )
      .where(
        and(
          eq(artifacts.orgId, orgId),
          eq(artifacts.kind, "file"),
          eq(artifacts.channelId, ctx.channelId),
          ctx.threadId ? eq(artifacts.threadId, ctx.threadId) : isNull(artifacts.threadId),
          isNull(artifacts.deletedAt),
        ),
      )
      .orderBy(desc(artifacts.updatedAt))
      .limit(RECENT_FILES),
  ]);
  const besides = new Set<string>();
  const shown = shownWith[0]?.meta?.artifacts;
  if (Array.isArray(shown)) {
    for (const f of shown as { id?: unknown }[]) if (typeof f?.id === "string") besides.add(f.id);
  }
  const runId = made[0]?.runId ?? null;
  const reviews = ctx.classified.initialStage === "review";
  const readable = await Promise.all(
    recent.map(async (f) => ((await fileRefOf(deps.db, userId, orgId, f.id).catch(() => null)) ? f : null)),
  );
  return readable
    .filter((f): f is NonNullable<typeof f> => f !== null)
    .map((f) => ({
      id: f.id,
      title: f.title,
      contentType: f.contentType ?? null,
      kind: f.kind,
      preselected: reviews && isMedia(f.contentType ?? null) && (besides.has(f.id) || (!!runId && f.runId === runId)),
    }));
}

/** What the rules give: the baseline Jev decides over, and the answer when Jev doesn't. */
interface Picks {
  action: PipelineAction;
  agent: AgentRow | null;
  client: BlockPipelineClientOption | null;
  list: BlockPipelineListOption | null;
}

function resolveStructuralNextStep(ctx: PipelineContext): Picks {
  const { classified, portalActive, linkedCard } = ctx;
  const client =
    (linkedCard ? ctx.clients.find((c) => c.client === linkedCard.client) : undefined) ?? matchClient(ctx) ?? null;
  const lists = client ? (ctx.listsByClient[client.client] ?? []) : [];
  const list =
    (linkedCard?.listId ? lists.find((l) => l.id === linkedCard.listId) : undefined) ?? matchList(lists, ctx);
  const none: Picks = { action: "none", agent: null, client, list };

  // A step was done and nobody approved anything since: the work is with its producer or the client now. Files put on
  // a card and not sent yet are the one step left.
  const last = ctx.persisted && !ctx.persisted.awaitingNextStep ? ctx.persisted.executions.at(-1) : undefined;
  if (last) {
    if (last.action === "attach_to_card" && !last.postId && linkedCard && portalActive) {
      return { ...none, action: "send_to_client_portal" };
    }
    return { ...none, agent: ctx.eligibleAgents.find((a) => a.id === ctx.persisted?.agentId) ?? null };
  }

  if (classified.initialStage === "review") {
    if (linkedCard && portalActive) {
      const action =
        ctx.attachableFiles.length === 0 && linkedCard.filesCount > 0 ? "send_to_client_portal" : "attach_to_card";
      return { ...none, action };
    }
    if (portalActive && ctx.clients.length > 0) return { ...none, action: "create_card_only" };
    const agent = matchSpecialist("review", ctx.eligibleAgents, ctx.creatorAgent);
    return agent ? { ...none, action: "handoff_agent_only", agent } : none;
  }
  if (classified.contentKind === "schedule" || classified.contentKind === "ideas") {
    const chosen = ctx.compiled.selectedScheduleItems.length + ctx.compiled.selectedIdeas.length;
    if (portalActive && chosen > 0) return { ...none, action: "batch_schedule_cards" };
    const agent = matchSpecialist(classified.contentKind, ctx.eligibleAgents, ctx.creatorAgent);
    if (portalActive && client && agent) return { ...none, action: "handoff_and_card", agent };
    return agent ? { ...none, action: "handoff_agent_only", agent } : none;
  }
  const agent = matchSpecialist(classified.contentKind, ctx.eligibleAgents, ctx.creatorAgent);
  if (portalActive && client && agent) return { ...none, action: "handoff_and_card", agent };
  if (portalActive && client) return { ...none, action: "create_card_only" };
  if (agent) return { ...none, action: "handoff_agent_only", agent };
  return none;
}

/**
 * What the workspace really allows, whatever was proposed: no portal action where the portal is off or the person
 * can't assign work, no card to attach to that isn't there, no hand-off without an agent.
 */
function enforce(ctx: PipelineContext, picks: Picks): Picks {
  let { action } = picks;
  const portalOk = ctx.portalActive && ctx.canAssignWork;
  const chosen = ctx.compiled.selectedScheduleItems.length + ctx.compiled.selectedIdeas.length;
  if (!portalOk && isPortalAction(action)) action = picks.agent ? "handoff_agent_only" : "none";
  if (action === "batch_schedule_cards" && chosen === 0) action = picks.agent ? "handoff_and_card" : "create_card_only";
  if (action === "send_to_client_portal" && (!ctx.linkedCard || ctx.linkedCard.filesCount === 0)) {
    action = ctx.linkedCard && ctx.attachableFiles.length > 0 ? "attach_to_card" : "create_card_only";
  }
  if (action === "attach_to_card" && !ctx.linkedCard) action = "create_card_only";
  if (action === "attach_to_card" && ctx.attachableFiles.length === 0) {
    action = ctx.linkedCard && ctx.linkedCard.filesCount > 0 ? "send_to_client_portal" : "none";
  }
  if ((action === "handoff_and_card" || action === "create_card_only") && ctx.clients.length === 0) {
    action = picks.agent ? "handoff_agent_only" : "none";
  }
  if (action === "handoff_and_card" && !picks.agent) action = "create_card_only";
  if (action === "handoff_agent_only" && !picks.agent) action = "none";
  return { ...picks, action };
}

/** A second way, besides the suggested one, that the panel offers. */
function secondaryOf(ctx: PipelineContext, picks: Picks): PipelineAction | null {
  const options: PipelineAction[] =
    picks.action === "handoff_and_card"
      ? ["create_card_only", "handoff_agent_only"]
      : picks.action === "create_card_only"
        ? ["handoff_and_card", "handoff_agent_only"]
        : picks.action === "attach_to_card"
          ? ["send_to_client_portal", "create_card_only"]
          : picks.action === "send_to_client_portal"
            ? ["attach_to_card"]
            : picks.action === "handoff_agent_only"
              ? ["handoff_and_card", "create_card_only"]
              : picks.action === "batch_schedule_cards"
                ? ["create_card_only"]
                : [];
  for (const option of options) {
    const kept = enforce(ctx, { ...picks, action: option });
    if (kept.action === option && option !== picks.action) return option;
  }
  return null;
}

/** The judge's picks, kept a short while by block state, so the panel opened again asks nothing. */
const decisions = new Map<string, { at: number; answers: Record<string, JudgeAnswer>; source: BlockPipelineSource }>();

/**
 * What a decision is kept by: the block's content and what people set in it, never its pipeline's own writes (an
 * approval only bumps `rev`), and what the judge reads around it. Without the words a button sent, a plan read after
 * an approval finds the decision that approval made (`base`).
 */
function decisionKeys(orgId: string, ctx: PipelineContext, input: BlockPipelinePlanInput | undefined) {
  const values = Object.fromEntries(Object.entries(ctx.block.state).filter(([key]) => key !== PIPELINE_STATE));
  const base = [
    orgId,
    ctx.artifactId,
    ctx.version,
    createHash("sha256").update(JSON.stringify(values)).digest("base64url"),
    input?.actionLabel ?? ctx.persisted?.approvedLabel ?? "",
    ctx.persisted?.stage ?? ctx.classified.initialStage,
    ctx.persisted?.executions.length ?? 0,
    ctx.linkedCard?.id ?? "",
    ctx.linkedCard?.filesCount ?? 0,
    ctx.attachableFiles.length,
  ].join("\u0000");
  const text = input?.actionText ?? null;
  return { base, full: text === null ? null : `${base}\u0000text\u0000${text}` };
}

function keepDecision(key: string, value: { answers: Record<string, JudgeAnswer>; source: BlockPipelineSource }) {
  while (decisions.size >= DECISIONS_KEPT) {
    const oldest = decisions.keys().next().value;
    if (oldest === undefined) break;
    decisions.delete(oldest);
  }
  decisions.delete(key);
  decisions.set(key, { at: Date.now(), ...value });
}

const criterion = (text: string) => cut(oneLine(text), 240);

/** Asks the judge for the next step, its producer, client and week, over what the rules found. */
async function askJudge(
  deps: ContentPipelineDeps,
  orgId: string,
  ctx: PipelineContext,
  base: Picks,
  input: BlockPipelinePlanInput | undefined,
): Promise<{ answers: Record<string, JudgeAnswer>; source: BlockPipelineSource } | null> {
  const judge = deps.judge;
  if (!judge) return null;
  const keys = decisionKeys(orgId, ctx, input);
  const kept = decisions.get(keys.full ?? keys.base);
  if (kept && !input?.refresh && Date.now() - kept.at < DECISION_TTL_MS) return kept;

  const agentKeys = new Map(ctx.eligibleAgents.map((a) => [a.handle, a]));
  const clientKeys = new Map(ctx.clients.map((c) => [c.client, c]));
  const lists = base.client ? (ctx.listsByClient[base.client.client] ?? []) : [];
  const listKeys = new Map(lists.map((l, i) => [`list_${i + 1}`, l]));
  const questions: Record<string, JudgeQuestion> = {
    ready_to_advance: {
      type: "noul",
      instructions:
        "The content in this block (a post's copy, a reel's script, a piece of art, a week's schedule) is ready to move on to its next step: the person approved it or nothing in it still waits on a decision.",
      criteria: {
        true: "Approved or complete: it can go to production, to the team's board or to the client.",
        false: "It still needs changes or a choice before anyone produces or sends it.",
      },
    },
    next_action: {
      type: "choice",
      instructions:
        "Pick the single best next step for this content in a marketing team's workflow. The team's board (Gestão) holds one card per post, in weekly lists per client. Only steps that make sense for the content's stage are right: copy goes to a producer, finished art goes on its card or to the client.",
      criteria: {
        handoff_and_card:
          "Approved copy or script: make a card on the client's board and hand it to the specialist who produces it.",
        create_card_only: "Keep it on the client's board as a card, with no producer yet.",
        attach_to_card: "Finished art or a cut that belongs on the card the work already has: put the files on it.",
        send_to_client_portal: "The card already has the finished files: send them to the client to approve.",
        handoff_agent_only: "Hand it to a specialist in the conversation, with no card.",
        batch_schedule_cards: "A schedule or a set of chosen ideas: one card per chosen post in the right week.",
        revise: "It still needs changes before it moves on.",
        none: "Nothing to do with it now.",
      },
    },
  };
  if (agentKeys.size > 0) {
    questions.target_agent = {
      type: "choice",
      instructions:
        "Which specialist should produce the next step of this content (design for carousels and static art, video editing for reels, paid media for ads)? Never the agent who wrote it when someone else fits.",
      criteria: {
        ...Object.fromEntries(
          [...agentKeys].map(([handle, a]) => [
            handle,
            criterion(`${a.name} (@${a.handle}): ${a.role}${a.statusText ? `. ${a.statusText}` : ""}`),
          ]),
        ),
        none: "No specialist handoff needed.",
      },
    };
  }
  if (clientKeys.size >= 2) {
    questions.target_client = {
      type: "choice",
      instructions: "Which client is this content for, from the account it names, its conversation and its words?",
      criteria: {
        ...Object.fromEntries(
          [...clientKeys].map(([slug, c]) => [
            slug,
            criterion(`${c.name}${c.handle ? ` (@${c.handle.replace(/^@/, "")})` : ""}`),
          ]),
        ),
        none: "Not clearly tied to a single client.",
      },
    };
  }
  if (listKeys.size >= 2) {
    questions.target_list = {
      type: "choice",
      instructions: `Which weekly list should the card go in? Today is ${ctx.today}: this week's list fits unless the content names another week or day.`,
      criteria: {
        ...Object.fromEntries(
          [...listKeys].map(([k, l]) => [k, criterion(`${l.label}${l.isCurrentWeek ? " (this week)" : ""}`)]),
        ),
        none: "No specific weekly list stands out.",
      },
    };
  }
  const creator = ctx.creatorAgent;
  try {
    const answers = await judge.ask({
      orgId,
      kind: CONTENT_PIPELINE_JUDGE_KIND,
      subject: ctx.artifactId,
      timeoutMs: JUDGE_TIMEOUT_MS,
      state: {
        block_title: ctx.compiled.title,
        content_kind: ctx.classified.contentKind,
        portal_type: ctx.classified.portalType,
        current_stage: ctx.persisted?.stage ?? ctx.classified.initialStage,
        creator_agent: creator ? `${creator.name} (@${creator.handle}, ${creator.role})` : null,
        channel_name: ctx.channel.name || null,
        action_label: input?.actionLabel ?? ctx.persisted?.approvedLabel ?? null,
        action_text: input?.actionText ?? null,
        content_summary: ctx.compiled.summary,
        portal_enabled: ctx.portalActive,
        linked_card: ctx.linkedCard
          ? {
              id: ctx.linkedCard.id,
              client: ctx.linkedCard.client,
              title: ctx.linkedCard.title,
              list: ctx.linkedCard.listName,
              files_count: ctx.linkedCard.filesCount,
            }
          : null,
        attachable_files_count: ctx.attachableFiles.length,
        today: ctx.today,
      },
      questions,
    });
    const source: BlockPipelineSource = judgeNameFor(judge, orgId) === "jev" ? "jev" : "llm";
    const decided = { answers, source };
    if (keys.full) keepDecision(keys.full, decided);
    keepDecision(keys.base, decided);
    return decided;
  } catch (error) {
    deps.log?.info?.("content pipeline: the judge did not answer, the rules decide", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** The judge's picks over the rules', each one only from what is really there. */
function mergeJudge(ctx: PipelineContext, base: Picks, answers: Record<string, JudgeAnswer>): Picks {
  const picks = { ...base };
  const approved = !!ctx.persisted?.approvedAt;
  const choice = answers.next_action?.choice;
  if (choice && (PIPELINE_ACTIONS as readonly string[]).includes(choice)) {
    const action = choice as PipelineAction;
    // Work a person approved never turns back into "revise" or "nothing" on the judge's word.
    if (!(approved && (action === "revise" || action === "none"))) picks.action = action;
  }
  const agentPick = answers.target_agent?.choice;
  const agent = agentPick ? ctx.eligibleAgents.find((a) => a.handle === agentPick) : undefined;
  if (agent) picks.agent = agent;
  const clientPick = answers.target_client?.choice;
  const client = clientPick ? ctx.clients.find((c) => c.client === clientPick) : undefined;
  // A card the work already has decides its client.
  if (client && !ctx.linkedCard) {
    picks.client = client;
    const lists = ctx.listsByClient[client.client] ?? [];
    if (!picks.list || picks.list.client !== client.client) picks.list = matchList(lists, ctx);
  }
  const listPick = answers.target_list?.choice;
  const m = listPick ? /^list_(\d+)$/.exec(listPick) : null;
  if (m && picks.client && !ctx.linkedCard?.listId) {
    const lists = base.client ? (ctx.listsByClient[base.client.client] ?? []) : [];
    const list = lists[Number(m[1]) - 1];
    if (list && list.client === picks.client.client) picks.list = list;
  }
  return picks;
}

/** The suggestion in the person's words: what it does, why, and the button's label. */
function recommendationWords(ctx: PipelineContext, picks: Picks) {
  const pt = ctx.locale.toLowerCase().startsWith("pt");
  const w = pipelineWords(ctx.locale).actions;
  const agent = picks.agent?.name ?? null;
  const clientName = picks.client?.name ?? null;
  const listName = picks.list?.label ?? null;
  const where = clientName
    ? pt
      ? ` de ${clientName}${listName ? `, em ${listName}` : ""}`
      : ` for ${clientName}${listName ? `, in ${listName}` : ""}`
    : "";
  const count = ctx.compiled.selectedScheduleItems.length || ctx.compiled.selectedIdeas.length;
  const done = !ctx.persisted?.awaitingNextStep && (ctx.persisted?.executions.length ?? 0) > 0;
  const cta = (action: PipelineAction): string => {
    switch (action) {
      case "handoff_and_card":
        return w.handoff_and_card(agent);
      case "handoff_agent_only":
        return w.handoff_agent_only(agent);
      case "batch_schedule_cards":
        return w.batch_schedule_cards(count || null);
      default:
        return w[action]();
    }
  };
  const lines: Record<PipelineAction, { headline: string; reason: string }> = pt
    ? {
        handoff_and_card: {
          headline: `Card na Gestão e produção com ${agent ?? "quem produz"}`,
          reason: `O conteúdo aprovado vai para um card no quadro${where}. ${agent ?? "Quem produz"} começa a produzir a partir dele.`,
        },
        create_card_only: {
          headline: "Guardar na Gestão",
          reason: `O card leva o que foi aprovado para o quadro${where}. Quem produz pode ser escolhido depois.`,
        },
        attach_to_card: {
          headline: "Anexar ao card que já existe",
          reason: `Esta peça já tem um card${ctx.linkedCard ? ` ("${cut(ctx.linkedCard.title, 60)}")` : ""}. Os arquivos vão para ele, sem card repetido.`,
        },
        send_to_client_portal: {
          headline: "Enviar para o cliente aprovar",
          reason: "O card já tem os arquivos prontos. Falta o cliente ver e aprovar.",
        },
        handoff_agent_only: {
          headline: `Passar para ${agent ?? "quem produz"}`,
          reason: ctx.portalActive
            ? `${agent ?? "Quem produz"} recebe a copy e a direção de arte aqui na conversa.`
            : `${agent ?? "Quem produz"} recebe a copy e a direção de arte aqui na conversa. A Gestão não está ligada, então nada vai para um card.`,
        },
        batch_schedule_cards: {
          headline: count
            ? `Levar ${count} ${count === 1 ? "post" : "posts"} para o cronograma`
            : "Levar para o cronograma",
          reason: `Cada post escolhido vira um card no quadro${where}, com quem produz quando ele estiver indicado.`,
        },
        revise: {
          headline: "Ajustar antes de seguir",
          reason: "Ainda falta fechar o conteúdo antes do próximo passo.",
        },
        none: done
          ? {
              headline: agent ? `Com ${agent}` : "Feito",
              reason: ctx.persisted?.postId
                ? "O post foi para o cliente aprovar."
                : ctx.persisted?.cardId
                  ? "O card está na Gestão e o trabalho segue por lá."
                  : "O próximo passo já foi dado.",
            }
          : { headline: "Nada a fazer agora", reason: "Este bloco não pede um próximo passo agora." },
      }
    : {
        handoff_and_card: {
          headline: `Card in Gestão, produced by ${agent ?? "the producer"}`,
          reason: `The approved content goes on a card on the board${where}. ${agent ?? "The producer"} starts producing from it.`,
        },
        create_card_only: {
          headline: "Keep it in Gestão",
          reason: `The card takes what was approved to the board${where}. Who produces it can be picked later.`,
        },
        attach_to_card: {
          headline: "Attach to the card it already has",
          reason: `This piece already has a card${ctx.linkedCard ? ` ("${cut(ctx.linkedCard.title, 60)}")` : ""}. The files go on it, with no second card.`,
        },
        send_to_client_portal: {
          headline: "Send to the client for approval",
          reason: "The card already has the finished files. The client still has to see and approve them.",
        },
        handoff_agent_only: {
          headline: `Hand to ${agent ?? "the producer"}`,
          reason: ctx.portalActive
            ? `${agent ?? "The producer"} gets the copy and the art direction here in the conversation.`
            : `${agent ?? "The producer"} gets the copy and the art direction here in the conversation. Gestão isn't on, so nothing goes on a card.`,
        },
        batch_schedule_cards: {
          headline: count ? `Put ${count} ${count === 1 ? "post" : "posts"} on the schedule` : "Put it on the schedule",
          reason: `Each chosen post becomes a card on the board${where}, with its producer when one is named.`,
        },
        revise: {
          headline: "Adjust before moving on",
          reason: "The content still needs closing before its next step.",
        },
        none: done
          ? {
              headline: agent ? `With ${agent}` : "Done",
              reason: ctx.persisted?.postId
                ? "The post went to the client for approval."
                : ctx.persisted?.cardId
                  ? "The card is in Gestão and the work goes on there."
                  : "The next step was already taken.",
            }
          : { headline: "Nothing to do now", reason: "This block doesn't call for a next step now." },
      };
  return { ...lines[picks.action], cta };
}

const notApplicableRecommendation = (locale: string): BlockPipelineRecommendation => {
  const pt = locale.toLowerCase().startsWith("pt");
  return {
    action: "none",
    agentId: null,
    agentName: null,
    agentHandle: null,
    client: null,
    clientName: null,
    listId: null,
    listName: null,
    cardId: null,
    headline: pipelineWords(locale).actions.none(),
    reason: pt ? "Este bloco não traz conteúdo para produzir." : "This block holds no content to produce.",
    ctaLabel: pipelineWords(locale).actions.none(),
    secondaryAction: null,
    secondaryLabel: null,
    source: "rules",
    confidence: 1,
    latencyMs: 0,
  };
};

/** The plan a context gives, deciding with the judge when it may. */
async function planOf(
  deps: ContentPipelineDeps,
  orgId: string,
  ctx: PipelineContext,
  input: BlockPipelinePlanInput | undefined,
  useJudge: boolean,
): Promise<BlockPipelinePlan> {
  const startedAt = performance.now();
  const { classified, compiled, persisted } = ctx;
  const stage = persisted?.stage ?? classified.initialStage;
  const approved = !!persisted?.approvedAt;
  const cardPreview: BlockPipelineCardPreview = {
    title: compiled.title,
    type: classified.portalType,
    caption: compiled.caption,
    descriptionPreview: cut(compiled.description, 400),
    slidesCount: compiled.slidesCount,
    scenesCount: compiled.scenesCount,
    hasArtNotes: compiled.hasArtNotes,
  };
  const common = {
    artifactId: ctx.artifactId,
    version: ctx.version,
    contentKind: classified.contentKind,
    stage,
    approved,
    approvedAt: persisted?.approvedAt ?? null,
    approvedByName: persisted?.approvedByName ?? null,
    portalEnabled: ctx.portalActive,
    canAssignWork: ctx.canAssignWork,
    cardPreview,
    persisted,
  };
  if (!classified.applicable) {
    return {
      ...common,
      applicable: false,
      steps: [],
      recommendation: notApplicableRecommendation(ctx.locale),
      linkedCard: null,
      options: { agents: [], clients: [], listsByClient: {}, existingCards: [], attachableFiles: [] },
    };
  }

  const structural = enforce(ctx, resolveStructuralNextStep(ctx));
  // A step done with nothing approved since leaves nothing to decide: the judge is asked only while one waits.
  const waiting = !!persisted?.awaitingNextStep || (persisted?.executions.length ?? 0) === 0;
  const decided = useJudge && waiting ? await askJudge(deps, orgId, ctx, structural, input) : null;
  const picks = decided ? enforce(ctx, mergeJudge(ctx, structural, decided.answers)) : structural;
  const source: BlockPipelineSource = decided?.source ?? "rules";
  const fromJudge = decided?.answers.next_action;
  const confidence = fromJudge
    ? clamp01(
        fromJudge.confidence ??
          (fromJudge.probabilities && picks.action in fromJudge.probabilities
            ? (fromJudge.probabilities[picks.action] ?? 0)
            : Math.max(0, ...Object.values(fromJudge.probabilities ?? {}))),
      )
    : picks.action === "none"
      ? 0.5
      : picks.agent && picks.client
        ? 0.85
        : 0.7;
  const words = recommendationWords(ctx, picks);
  const secondary = secondaryOf(ctx, picks);
  // The card the work already has is changed in place, never made twice.
  const cardId =
    picks.action === "handoff_agent_only" || picks.action === "batch_schedule_cards"
      ? null
      : (ctx.linkedCard?.id ?? null);
  const recommendation: BlockPipelineRecommendation = {
    action: picks.action,
    agentId: picks.agent?.id ?? null,
    agentName: picks.agent?.name ?? null,
    agentHandle: picks.agent?.handle ?? null,
    client: picks.client?.client ?? null,
    clientName: picks.client?.name ?? null,
    listId: picks.list?.id ?? null,
    listName: picks.list?.label ?? null,
    cardId,
    headline: words.headline,
    reason: words.reason,
    ctaLabel: words.cta(picks.action),
    secondaryAction: secondary,
    secondaryLabel: secondary ? words.cta(secondary) : null,
    source,
    confidence: Math.round(confidence * 100) / 100,
    latencyMs: Math.round(performance.now() - startedAt),
  };
  const pt = ctx.locale.toLowerCase().startsWith("pt");
  const agentsOffered = ctx.eligibleAgents.map((agent) => ({
    ...agentOption(agent),
    ...(agent.id === picks.agent?.id
      ? { suggestedReason: pt ? "Combina com este tipo de conteúdo" : "Fits this kind of content" }
      : {}),
  }));
  return {
    ...common,
    applicable: true,
    steps: buildPipelineSteps(
      classified.contentKind,
      stage,
      approved,
      ctx.locale,
      persisted?.agentName ?? picks.agent?.name ?? null,
      persisted,
    ),
    recommendation,
    linkedCard: ctx.linkedCard,
    options: {
      agents: agentsOffered,
      clients: ctx.clients,
      listsByClient: ctx.listsByClient,
      existingCards: ctx.existingCards,
      attachableFiles: ctx.attachableFiles,
    },
  };
}

/**
 * A block's next step as the server reads it now (docs/adr/doug-0152-jev-content-pipeline.md): the rules' baseline,
 * then Jev's picks over it when a judge is set, every pick held to what the person really has. A block with no content
 * to produce answers `applicable: false` and asks nobody.
 */
export async function orchestrateBlockNextStep(
  deps: ContentPipelineDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input?: BlockPipelinePlanInput,
): Promise<BlockPipelinePlan> {
  const ctx = await loadContext(deps, userId, orgId, artifactId, input?.version);
  return planOf(deps, orgId, ctx, input, true);
}

const shortText = (v: string | null | undefined, max: number) => {
  const t = v ? oneLine(v) : "";
  return t ? t.slice(0, max) : null;
};

/**
 * A person approved a content block's work from one of its buttons: the block keeps who and when, waits on its next
 * step in the panel under it (`awaitingNextStep`), and the plan for that step comes back. The approval is written
 * before anything slow (the portal, the judge), so an agent reading the block right after already sees it waits on
 * the panel. The same `clientRequestId` again approves nothing twice and asks the judge nothing new.
 */
export async function approveBlockPipeline(
  deps: ContentPipelineDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: BlockPipelineApproveInput,
): Promise<BlockPipelineApproveResult> {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId, input.version);
  if (a.kind !== "block" || !a.channelId || a.content.kind !== "block") throw new NotFoundError("Block not found");
  const { membership } = await requireChannelAccess(deps.db, userId, orgId, a.channelId);
  const closed = closedRefusal(membership.standing);
  if (closed) throw closed;
  if (!can(membership, "post")) throw new ForbiddenError();
  let spec: BlockSpec | null = null;
  if (a.content.spec && a.content.app === undefined) {
    try {
      spec = parseBlockSpec(a.content.spec);
    } catch {
      spec = null;
    }
  }
  const classified = spec ? classifyContentBlock(spec, a.title) : null;
  if (!classified?.applicable) {
    throw new ValidationError("This block has no content to move on", "pipeline.not_applicable");
  }
  const [person] = await deps.db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const at = (deps.now?.() ?? new Date()).toISOString();
  const label = shortText(input.label, 120);
  await markPipelineApproved(deps, userId, orgId, artifactId, a.shownVersion, input.clientRequestId, (current) => ({
    ...(current ?? { executions: [] }),
    contentKind: current?.contentKind ?? classified.contentKind,
    stage: current?.stage ?? classified.initialStage,
    approvedAt: at,
    approvedBy: userId,
    approvedByName: person?.name || null,
    approvedLabel: label,
    awaitingNextStep: true,
  }));

  const ctx = await loadContext(deps, userId, orgId, artifactId, a.shownVersion);
  const plan = await planOf(deps, orgId, ctx, { actionLabel: label, actionText: shortText(input.say, 1000) }, true);
  const { source, confidence } = plan.recommendation;
  if (ctx.persisted?.lastSource === source && ctx.persisted?.lastConfidence === confidence) {
    return { ok: true, block: ctx.block, plan };
  }
  const block = await writeBlockPipeline(deps, userId, orgId, artifactId, ctx.version, (current) => ({
    ...(current ?? { contentKind: ctx.classified.contentKind, stage: ctx.classified.initialStage, executions: [] }),
    lastSource: source,
    lastConfidence: confidence,
  }));
  return { ok: true, block, plan: { ...plan, persisted: readPipelineState(block.state) } };
}

/** What the execution did, to keep in the block and hand back. */
type Done = Omit<PersistedPipelineExecution, "id" | "at" | "by" | "byName" | "clientRequestId" | "action">;

/** The plan lists of a client the person sees, and one of them by id (never materials, never finance). */
function planListOf(ctx: PipelineContext, client: string, listId: string) {
  const list = (ctx.listsByClient[client] ?? []).find((l) => l.id === listId);
  if (!list) throw new NotFoundError("List not found");
  return list;
}

/**
 * Does the next step a person confirmed, once per `clientRequestId` (a second press answers what the first did):
 * a card in Gestão with its producer, files on the card the work has, the client's approval, a hand-off in the
 * conversation, or one card per chosen post. Every pick is checked again here: the agent the person may talk to,
 * the client and plan list they see, the files they read.
 */
export async function executeBlockPipeline(
  deps: ContentPipelineDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: BlockPipelineExecuteInput,
): Promise<BlockPipelineExecuteResult> {
  const ctx = await loadContext(deps, userId, orgId, artifactId, input.version);
  const closed = closedRefusal(ctx.membership.standing);
  if (closed) throw closed;
  if (!ctx.canPost) throw new ForbiddenError();
  if (!ctx.classified.applicable) {
    throw new ValidationError("This block has no content to move on", "pipeline.not_applicable");
  }
  const { action } = input;
  if (action === "none" || action === "revise") throw new ValidationError("Nothing to do for this step");
  if (isPortalAction(action)) {
    if (!deps.portal || !(await portalHere(deps.db, orgId)) || !ctx.portal) {
      throw new NotFoundError("Approval portal is not available in this workspace", "portal.off");
    }
    if (!ctx.canAssignWork) throw new ForbiddenError("You need permission to assign work in Gestão");
  }
  for (const refusal of [
    cardDayRefusal("produce_on", input.produceOn, "day"),
    cardDayRefusal("date", input.postDate, "date"),
  ]) {
    if (refusal) throw new ValidationError(refusal);
  }
  if (input.newListWeek) {
    const from = realDay(input.newListWeek.from);
    const to = realDay(input.newListWeek.to);
    if (!from || !to || from > to) throw new ValidationError("A week is two real days, the first not after the last");
  }

  let agent: AgentRow | null = null;
  if (input.agentId) {
    const [row] = (await deps.db
      .select(AGENT_COLUMNS)
      .from(agents)
      .where(
        and(eq(agents.orgId, orgId), eq(agents.id, input.agentId), isNull(agents.deletedAt), isNull(agents.archivedAt)),
      )) as AgentRow[];
    if (!row) throw new NotFoundError("Agent not found");
    if (!canTalkTo(row, userId, speakerOf(ctx.membership))) {
      throw new ForbiddenError("You can't hand work to this agent");
    }
    agent = row;
  }

  const fileIds = [...new Set(input.artifactIds ?? [])];
  if (fileIds.length > PORTAL_SEND_FILES) throw new ValidationError(`At most ${PORTAL_SEND_FILES} files`);
  const files: { id: string; name: string }[] = [];
  for (const id of fileIds) {
    const ref = await fileRefOf(deps.db, userId, orgId, id).catch(() => null);
    if (ref?.artifactKind !== "file") throw new NotFoundError("File not found");
    files.push({ id: ref.id, name: (ref.fileName ?? ref.title).slice(0, 200) });
  }

  const claim = await claimPipelineExecution(
    deps,
    userId,
    orgId,
    artifactId,
    ctx.version,
    input.clientRequestId,
    action,
    ctx.classified.contentKind,
    ctx.classified.initialStage,
  );
  if (claim.status === "deduplicated") {
    const again = { ...ctx, block: claim.block, persisted: readPipelineState(claim.block.state) };
    return {
      ok: true,
      deduplicated: true,
      execution: claim.execution,
      block: claim.block,
      plan: await planOf(deps, orgId, again, undefined, false),
    };
  }

  const release = () =>
    releasePipelineExecution(deps, orgId, artifactId, ctx.version, input.clientRequestId).catch(() => {});
  let done: Done;
  try {
    const step = await sameCardStep(ctx, input, readPipelineState(claim.block.state));
    done = await runAction(deps, userId, orgId, ctx, step, agent, files);
  } catch (error) {
    await release();
    throw error;
  }

  const at = (deps.now?.() ?? new Date()).toISOString();
  const execution: PersistedPipelineExecution = {
    id: crypto.randomUUID(),
    clientRequestId: input.clientRequestId,
    action,
    ...done,
    at,
    by: userId,
    ...(ctx.personName ? { byName: ctx.personName } : {}),
  };
  const record = (current: PersistedPipelineState | null): PersistedPipelineState => {
    const base = current ?? {
      contentKind: ctx.classified.contentKind,
      stage: ctx.classified.initialStage,
      executions: [],
    };
    const keep = <K extends keyof PersistedPipelineState>(k: K, v: PersistedPipelineState[K] | undefined) =>
      v === undefined || v === null ? base[k] : v;
    return {
      ...base,
      // Doing the step is approving the work it carries.
      approvedAt: base.approvedAt ?? at,
      approvedBy: base.approvedBy ?? userId,
      approvedByName: base.approvedByName ?? (ctx.personName || null),
      awaitingNextStep: false,
      cardId: keep("cardId", done.cardId),
      client: keep("client", done.client),
      listId: keep("listId", done.listId),
      listName: keep("listName", done.listName),
      taskId: keep("taskId", done.taskId),
      taskNumber: keep("taskNumber", done.taskNumber),
      agentId: keep("agentId", done.agentId),
      agentName: keep("agentName", done.agentName),
      postId: keep("postId", done.postId),
      executions: [...base.executions, execution].slice(-EXECUTIONS_KEPT),
    };
  };
  let block: BlockStateView;
  try {
    block = await finishPipelineExecution(deps, userId, orgId, artifactId, ctx.version, record, input.clientRequestId);
  } catch (error) {
    await release();
    deps.log?.warn("content pipeline: a step was done but the block could not keep it", {
      block: artifactId,
      action,
      card: done.cardId ?? null,
      error: error instanceof Error ? error.message : String(error),
    });
    // The step itself happened (a card made, a message posted): say so, never that nothing changed.
    throw new ConflictError(
      "The step was done, but the block could not record it: reload before doing it again",
      "pipeline.state_save_failed",
      { ...(done.cardId ? { cardId: done.cardId } : {}) },
    );
  }
  const after = { ...ctx, block, persisted: readPipelineState(block.state) };
  if (done.cardId && ctx.portal) {
    // Re-read the card after any create, update, attach or send so the returned plan reflects its new files, list and post.
    const card = (await ctx.portal.cards().catch((): PortalCard[] => [])).find((c) => c.id === done.cardId);
    const refs = await portalTaskRefs(deps.db, orgId).catch(() => new Map());
    if (card) {
      const names = new Map(Object.values(ctx.listsByClient).flatMap((ls) => ls.map((l) => [l.id, l.name] as const)));
      if (done.listId && done.listName) names.set(done.listId, done.listName);
      const fresh = linkedOf(card, names, new Map([...refs].map(([k, r]) => [k, { id: r.id, number: r.number }])));
      after.linkedCard = fresh;
      after.existingCards = [fresh, ...ctx.existingCards.filter((c) => c.id !== fresh.id)];
    }
  }
  return {
    ok: true,
    deduplicated: false,
    execution,
    block,
    plan: await planOf(deps, orgId, after, undefined, false),
  };
}

/**
 * The step as it runs: a card step on a block whose work already has its card in Gestão (`cardId` kept in the
 * block) changes that card in place instead of making a second one, unless the person picked another client.
 */
async function sameCardStep(
  ctx: PipelineContext,
  input: BlockPipelineExecuteInput,
  kept: PersistedPipelineState | null,
): Promise<BlockPipelineExecuteInput> {
  if (input.action !== "handoff_and_card" && input.action !== "create_card_only") return input;
  const cardId = kept?.cardId ?? ctx.persisted?.cardId;
  if (input.cardId || !cardId || !ctx.portal) return input;
  const known = ctx.cards.find((c) => c.id === cardId);
  const card = known ?? (await ctx.portal.cards().catch((): PortalCard[] => [])).find((c) => c.id === cardId);
  if (!card || card.finance || card.material) return input;
  if (input.client && input.client !== card.client) return input;
  return { ...input, cardId: card.id, client: input.client ?? card.client };
}

/** The step itself, once the block was taken for it. */
async function runAction(
  deps: ContentPipelineDeps,
  userId: string,
  orgId: string,
  ctx: PipelineContext,
  input: BlockPipelineExecuteInput,
  agent: AgentRow | null,
  files: { id: string; name: string }[],
): Promise<Done> {
  const taskDeps: PortalTaskDeps = { db: deps.db, pubsub: deps.pubsub, log: deps.log };
  const tag = `[Bloco: ${ctx.artifactId}]`;
  const note = input.note ? input.note.trim().slice(0, 2000) : "";
  /** What follows a card change on the board: its task now, and the agent put first on it starting. Never fails it. */
  const follow = async (cardId: string, startAgent: AgentRow | null) => {
    if (!ctx.rawPortal) return;
    try {
      await syncPortalTasks(taskDeps, ctx.rawPortal, orgId, { cardId });
      if (startAgent) await startPortalAgent(taskDeps, userId, orgId, cardId, startAgent.id);
    } catch (error) {
      deps.log?.warn("content pipeline: a card's task could not follow it", {
        card: cardId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  const taskOf = async (cardId: string) => {
    const ref = (await portalTaskRefs(deps.db, orgId).catch(() => new Map())).get(cardId);
    return { taskId: ref?.id ?? null, taskNumber: ref?.number ?? null };
  };
  const clientOf = () => {
    const slug = input.client ?? ctx.linkedCard?.client ?? (ctx.clients.length === 1 ? ctx.clients[0]?.client : null);
    if (!slug) throw new ValidationError("Pick the client first", "pipeline.client_required");
    if (!ctx.clients.some((c) => c.client === slug)) throw new NotFoundError("Client not found");
    return slug;
  };
  /** The plan list the work goes in: one the person picked, a new week, or none. */
  const listOf = async (portal: ApprovalPortal, client: string) => {
    if (input.listId) {
      if (!PORTAL_ID.test(input.listId)) throw new NotFoundError("List not found");
      return planListOf(ctx, client, input.listId);
    }
    const name = input.newListName?.trim();
    if (name) {
      const list = await portal.createList(client, name.slice(0, 80), "plan", input.newListWeek ?? null);
      if (list.kind !== "plan") throw new ConflictError("That name is taken by another list", "pipeline.list_taken");
      return { id: list.id, name: list.name };
    }
    return null;
  };
  const portal = ctx.portal;

  switch (input.action) {
    case "handoff_and_card":
    case "create_card_only": {
      if (!portal) throw new NotFoundError("Approval portal is not available in this workspace", "portal.off");
      const handing = input.action === "handoff_and_card";
      if (handing && !agent) throw new ValidationError("Pick who produces it", "pipeline.agent_required");
      const client = clientOf();
      const list = await listOf(portal, client);
      const description = cut([ctx.compiled.description, note, tag].filter(Boolean).join("\n\n"), 20_000);
      const fields = {
        title: cut(oneLine(input.title ?? "") || ctx.compiled.title, 120),
        type: ctx.classified.portalType,
        caption: (input.caption ?? ctx.compiled.caption).slice(0, 5000),
        description,
        ...(list ? { list: list.id } : {}),
        ...(input.produceOn ? { produceOn: input.produceOn } : {}),
        ...(input.postDate ? { date: input.postDate } : {}),
        ...(note ? { note } : {}),
      };
      let card: PortalCard;
      if (input.cardId) {
        const existing = (await portal.cards()).find((c) => c.id === input.cardId);
        if (!existing || existing.finance || existing.material || existing.client !== client) {
          throw new NotFoundError("Card not found");
        }
        const merged = [...existing.files, ...files.filter((f) => !existing.files.some((e) => e.id === f.id))];
        if (merged.length > PORTAL_SEND_FILES)
          throw new ValidationError(`A card takes at most ${PORTAL_SEND_FILES} files`);
        card = await portal.updateCard(
          existing.id,
          {
            ...fields,
            ...(handing && agent
              ? { state: "doing" as const, members: [agent.id, ...existing.members.filter((m) => m !== agent.id)] }
              : {}),
            ...(files.length ? { files: merged } : {}),
          },
          userId,
        );
      } else {
        card = await portal.createCard(
          client,
          {
            ...fields,
            state: handing && agent ? "doing" : "todo",
            members: agent ? [agent.id] : [],
            files,
          },
          userId,
        );
      }
      await follow(card.id, handing ? agent : null);
      return {
        cardId: card.id,
        client,
        listId: list?.id ?? card.list,
        listName: list?.name ?? null,
        ...(await taskOf(card.id)),
        agentId: agent?.id ?? null,
        agentName: agent?.name ?? null,
        filesCount: card.files.length,
      };
    }

    case "attach_to_card": {
      if (!portal) throw new NotFoundError("Approval portal is not available in this workspace", "portal.off");
      const cardId = input.cardId ?? ctx.linkedCard?.id;
      if (!cardId) throw new ValidationError("Pick the card first", "pipeline.card_required");
      const existing = (await portal.cards()).find((c) => c.id === cardId);
      if (!existing || existing.finance || existing.material) throw new NotFoundError("Card not found");
      if (files.length === 0) throw new ValidationError("Pick at least one file", "pipeline.files_required");
      const merged = [...existing.files, ...files.filter((f) => !existing.files.some((e) => e.id === f.id))];
      if (merged.length > PORTAL_SEND_FILES)
        throw new ValidationError(`A card takes at most ${PORTAL_SEND_FILES} files`);
      // The block's caption goes on the card with its files; an empty one never clears the card's.
      const caption = (input.caption ?? ctx.compiled.caption ?? "").trim();
      const card = await portal.updateCard(
        existing.id,
        {
          files: merged,
          ...(caption ? { caption: caption.slice(0, 5000) } : {}),
          ...(note ? { note } : {}),
        },
        userId,
      );
      await follow(card.id, null);
      let postId: string | null = null;
      if (input.sendToClient === true && merged.length > 0) {
        postId = await sendToClient(
          deps,
          userId,
          orgId,
          ctx,
          portal,
          card,
          merged.map((f) => f.id),
          input,
        );
      }
      return {
        cardId: card.id,
        client: card.client,
        listId: card.list,
        listName: card.list ? (planNameOf(ctx, card.client, card.list) ?? null) : null,
        ...(await taskOf(card.id)),
        postId,
        filesCount: merged.length,
      };
    }

    case "send_to_client_portal": {
      if (!portal) throw new NotFoundError("Approval portal is not available in this workspace", "portal.off");
      const cardId = input.cardId ?? ctx.linkedCard?.id;
      if (!cardId) throw new ValidationError("Pick the card first", "pipeline.card_required");
      const card = (await portal.cards()).find((c) => c.id === cardId);
      if (!card || card.finance || card.material) throw new NotFoundError("Card not found");
      const ids = files.length ? files.map((f) => f.id) : card.files.map((f) => f.id);
      if (ids.length === 0) throw new ValidationError("The card has no files to send", "pipeline.files_required");
      const postId = await sendToClient(deps, userId, orgId, ctx, portal, card, ids, input);
      return {
        cardId: card.id,
        client: card.client,
        listId: card.list,
        listName: card.list ? (planNameOf(ctx, card.client, card.list) ?? null) : null,
        ...(await taskOf(card.id)),
        postId,
        filesCount: ids.length,
      };
    }

    case "handoff_agent_only": {
      if (!agent) throw new ValidationError("Pick who produces it", "pipeline.agent_required");
      const pt = ctx.locale.toLowerCase().startsWith("pt");
      const intro = pt
        ? "segue o conteúdo aprovado para você produzir."
        : "here is the approved content for you to produce.";
      // The block is named in the message's meta, never as machine text in what people read.
      const body = [
        `@${agent.handle} ${intro}`,
        ctx.compiled.description,
        note ? `${pt ? "Recado" : "Note"}: ${note}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      await postPersonMessage({ db: deps.db, pubsub: deps.pubsub, judge: deps.judge }, userId, orgId, ctx.channelId, {
        body,
        threadId: ctx.threadId,
        meta: { blockPipeline: { artifactId: ctx.artifactId } },
        ...(files.length ? { attachments: files.map((f) => f.id) } : {}),
      });
      return { agentId: agent.id, agentName: agent.name, filesCount: files.length };
    }

    case "batch_schedule_cards": {
      if (!portal) throw new NotFoundError("Approval portal is not available in this workspace", "portal.off");
      const client = clientOf();
      const list = await listOf(portal, client);
      const items = (
        ctx.compiled.selectedScheduleItems.length
          ? ctx.compiled.selectedScheduleItems.map((i) => ({
              title: i.title,
              format: i.format ?? "",
              detail: [i.day, i.funnel].filter(Boolean).join(" · "),
              owner: i.owner ?? "",
              day: realDay(i.day),
            }))
          : ctx.compiled.selectedIdeas.map((i) => ({
              title: i.title,
              format: i.format,
              detail: i.thesis ?? "",
              owner: i.owner ?? "",
              day: null as string | null,
            }))
      ).slice(0, BATCH_CARDS);
      if (items.length === 0) throw new ValidationError("Pick at least one post", "pipeline.items_required");
      const created: NonNullable<PersistedPipelineExecution["createdCards"]> = [];
      let first: { cardId: string; agent: AgentRow | null } | null = null;
      for (const item of items) {
        // A post that names its owner goes to that agent alone; the agent picked in the panel takes the rest.
        const producer = item.owner.trim() ? ownerAgent(item.owner, ctx.eligibleAgents) : agent;
        try {
          const card = await portal.createCard(
            client,
            {
              title: cut(oneLine(item.title) || ctx.compiled.title, 120),
              type: postTypeOfText(`${item.format} ${item.title}`),
              state: "todo",
              description: [item.format, item.detail, note, tag].filter(Boolean).join("\n\n").slice(0, 20_000),
              ...(list ? { list: list.id } : {}),
              ...(item.day ? { date: item.day } : {}),
              members: producer ? [producer.id] : [],
            },
            userId,
          );
          await follow(card.id, producer);
          created.push({
            cardId: card.id,
            title: card.title.slice(0, 60),
            listName: list?.name ?? null,
            agentName: producer?.name ?? null,
          });
          first ??= { cardId: card.id, agent: producer };
        } catch (error) {
          // The cards made stay made: stopping here would make them again on a retry.
          if (!first) throw error;
          deps.log?.warn("content pipeline: a scheduled card could not be made", {
            error: error instanceof Error ? error.message : String(error),
          });
          break;
        }
      }
      if (!first) throw new ValidationError("No card could be made");
      return {
        cardId: first.cardId,
        client,
        listId: list?.id ?? null,
        listName: list?.name ?? null,
        ...(await taskOf(first.cardId)),
        agentId: first.agent?.id ?? null,
        agentName: first.agent?.name ?? null,
        createdCards: created,
      };
    }

    default:
      throw new ValidationError("Nothing to do for this step");
  }
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The agent a schedule's post names as its owner: its name or handle exactly, or as a whole word of the owner's
 * text ("Rosa e Sony" names Rosa), never inside another word ("Mariana" never names @ana).
 */
function ownerAgent(owner: string, candidates: AgentRow[]): AgentRow | null {
  const said = plain(owner).replace(/^@/, "").trim();
  if (!said) return null;
  for (const a of candidates) {
    const names = [plain(a.name).trim(), plain(a.handle).replace(/^@/, "").trim()].filter((n) => n.length > 0);
    if (names.some((n) => n === said)) return a;
  }
  for (const a of candidates) {
    const names = [plain(a.name).trim(), plain(a.handle).replace(/^@/, "").trim()].filter((n) => n.length >= 3);
    if (names.some((n) => new RegExp(`(?:^|[^a-z0-9])@?${escapeRegex(n)}(?:$|[^a-z0-9])`).test(said))) return a;
  }
  return null;
}

const planNameOf = (ctx: PipelineContext, client: string, listId: string) =>
  (ctx.listsByClient[client] ?? []).find((l) => l.id === listId)?.name;

/** Sends a card's files to the client's approval as the person, once per block and card, and answers the post's id. */
async function sendToClient(
  deps: ContentPipelineDeps,
  userId: string,
  orgId: string,
  ctx: PipelineContext,
  portal: ApprovalPortal,
  card: PortalCard,
  artifactIds: string[],
  input: BlockPipelineExecuteInput,
): Promise<string | null> {
  const job = await sendForApproval(portal, personPortalReader(deps, userId, orgId, deps.videoCopies ?? null), {
    client: card.client,
    type: card.type,
    title: card.title,
    caption: input.caption ?? card.caption,
    card: card.id,
    artifactIds,
    editor: (await portalAuthorOf(deps.db, orgId, artifactIds)) ?? undefined,
    key: `${orgId}:pipeline:${ctx.artifactId}:${card.id}`,
    by: userId,
  });
  if (job.state === "failed") {
    throw new ValidationError(job.error ?? "The approval portal refused the send", "pipeline.send_failed");
  }
  await syncPortalTaskForItem({ db: deps.db, pubsub: deps.pubsub, log: deps.log }, portal, orgId, {
    cardId: card.id,
    client: card.client,
    itemId: job.item ?? undefined,
  });
  return job.item;
}

/** For tests: the judge's kept decisions are forgotten. */
export function forgetPipelineDecisions() {
  decisions.clear();
}
