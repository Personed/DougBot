/**
 * A content block's next step: what kind of work a live block holds (a carousel, a reel's script, a week's grid),
 * where it stands on its way from idea to the team's board (Gestão), and what a person's approval leads to (a card
 * for the producer, the material attached to a card, the client's approval). Pure functions over the block's spec
 * and shared state, with no Node or DOM, so the server, the web and the phone read a block the same way.
 */

import type { BlockPart, BlockSpec, BlockViewPart, DraftChannel, MarkedText } from "./spec";
import { compileBlock, viewBlock } from "./spec";

/**
 * Where the server keeps a block's way through the pipeline inside `block_states.state`, beside `_acted`: written by
 * the server only. Its name starts with an underscore, which no input of an agent's block uses.
 */
export const PIPELINE_STATE = "_pipeline";

export const CONTENT_KINDS = [
  "carousel",
  "image",
  "reel",
  "story",
  "ad",
  "ideas",
  "schedule",
  "channel_draft",
  "other",
] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

export const PIPELINE_STAGES = ["ideation", "copy", "production", "review", "portal"] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const PIPELINE_ACTIONS = [
  "handoff_and_card",
  "create_card_only",
  "attach_to_card",
  "send_to_client_portal",
  "handoff_agent_only",
  "batch_schedule_cards",
  "revise",
  "none",
] as const;
export type PipelineAction = (typeof PIPELINE_ACTIONS)[number];

/** The kinds of post a card in Gestão holds. */
export type PortalType = "reel" | "carousel" | "image" | "story";

export interface PipelineStepView {
  id: PipelineStage;
  label: string;
  status: "done" | "current" | "upcoming";
  /** Who works on this step now (the producer's name on the production step). */
  ownerHint?: string;
}

/** One thing the server did for a block's next step, kept so a second press of the same request does nothing. */
export interface PersistedPipelineExecution {
  id: string;
  clientRequestId?: string;
  action: PipelineAction;
  cardId?: string | null;
  client?: string | null;
  listId?: string | null;
  listName?: string | null;
  taskId?: string | null;
  taskNumber?: number | null;
  agentId?: string | null;
  agentName?: string | null;
  postId?: string | null;
  filesCount?: number;
  createdCards?: Array<{ cardId: string; title: string; listName?: string | null; agentName?: string | null }>;
  at: string;
  by: string;
  byName?: string;
}

/** A block's way through the pipeline as the server keeps it under `PIPELINE_STATE`. */
export interface PersistedPipelineState {
  contentKind: ContentKind;
  stage: PipelineStage;
  approvedAt?: string | null;
  approvedBy?: string | null;
  approvedByName?: string | null;
  approvedLabel?: string | null;
  awaitingNextStep?: boolean;
  cardId?: string | null;
  client?: string | null;
  listId?: string | null;
  listName?: string | null;
  taskId?: string | null;
  taskNumber?: number | null;
  agentId?: string | null;
  agentName?: string | null;
  postId?: string | null;
  pendingKey?: string | null;
  lastSource?: "jev" | "llm" | "rules";
  lastConfidence?: number;
  executions: PersistedPipelineExecution[];
}

export interface ContentClassification {
  /** Whether the block holds content that goes on to production at all (a calculator or a chart does not). */
  applicable: boolean;
  contentKind: ContentKind;
  portalType: PortalType;
  initialStage: PipelineStage;
  /** The account the content is for (`@marca`), when a part names it. */
  accountHint: string | null;
  tags: string[];
}

/** Lowercase, without accents: "Lâmina" and "lamina" read the same. */
function plain(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

const CAROUSEL_WORDS = /carross?el|carousel|slides?\b|lamina/;
const STORY_WORDS = /\bstor(?:y|ies|ys)\b/;
const REEL_WORDS = /\breels?\b|\bvideos?\b|\broteiro\b|\bscript\b|\bshorts?\b|\btiktok\b/;

/**
 * The channels whose draft is a post for an audience, and so content with a production behind it. An e-mail, a
 * WhatsApp or a Slack message is a message to someone, not a piece to produce: it never gets Produção, Revisão or Gestão.
 */
const POST_CHANNELS: ReadonlySet<DraftChannel> = new Set(["instagram", "linkedin"]);

/** Every part, depth first, inside rows, cards and "more" sections. */
function eachPart(parts: BlockPart[], visit: (part: BlockPart) => void): void {
  for (const part of parts) {
    visit(part);
    if (part.type === "row" || part.type === "more") eachPart(part.parts, visit);
    else if (part.type === "card" && part.parts) eachPart(part.parts, visit);
  }
}

/** The kind of post a piece of copy is for, read from its tags and title. */
function postTypeOf(hints: string): PortalType {
  if (STORY_WORDS.test(hints)) return "story";
  if (CAROUSEL_WORDS.test(hints)) return "carousel";
  if (REEL_WORDS.test(hints)) return "reel";
  return "image";
}

/** What a block holds and where its work starts: the parts it has, in the order the most telling one wins. */
export function classifyContentBlock(spec: BlockSpec, title?: string): ContentClassification {
  const types = new Set<BlockPart["type"]>();
  const tags: string[] = [];
  let accountHint: string | null = null;
  let reviewableTimeline = false;
  let adFormat = "";
  let postDraft = false;
  eachPart(spec.parts, (p) => {
    types.add(p.type);
    if (p.type === "channel_draft" && POST_CHANNELS.has(p.channel)) postDraft = true;
    if (p.type === "tags") tags.push(...p.items);
    if (
      (p.type === "slides" || p.type === "schedule_grid" || p.type === "art_review" || p.type === "ad_preview") &&
      !accountHint &&
      p.account?.trim()
    )
      accountHint = p.account.trim();
    if (p.type === "timeline" && p.reviewable === true) reviewableTimeline = true;
    if (p.type === "ad_preview" && !adFormat && p.format) adFormat = p.format;
  });
  const hints = plain([...tags, title ?? ""].join(" "));
  const base = { accountHint, tags };
  const result = (
    contentKind: ContentKind,
    portalType: PortalType,
    initialStage: PipelineStage,
  ): ContentClassification => ({ applicable: true, contentKind, portalType, initialStage, ...base });

  if (types.has("art_review")) {
    const kind = CAROUSEL_WORDS.test(hints) ? "carousel" : "image";
    return result(kind, kind, "review");
  }
  if (types.has("timeline")) return result("reel", "reel", reviewableTimeline ? "review" : "copy");
  if (types.has("slides")) return result("carousel", "carousel", "copy");
  if (types.has("ad_preview")) {
    const adHints = plain(`${adFormat} ${hints}`);
    const portalType: PortalType = REEL_WORDS.test(adHints)
      ? "reel"
      : CAROUSEL_WORDS.test(adHints)
        ? "carousel"
        : "image";
    return result("ad", portalType, "copy");
  }
  if (types.has("poster")) return result("image", STORY_WORDS.test(hints) ? "story" : "image", "copy");
  if (types.has("schedule_grid")) return result("schedule", "image", "ideation");
  if (types.has("ideas")) return result("ideas", "image", "ideation");
  if (postDraft) return result("channel_draft", "image", "copy");
  if (types.has("copy") || types.has("hooks") || types.has("hook")) {
    const portalType = postTypeOf(hints);
    return result(portalType, portalType, "copy");
  }
  return { applicable: false, contentKind: "other", portalType: "image", initialStage: "copy", ...base };
}

/**
 * A button that asks for changes, another version or nothing at all: never an approval. The negations come first in
 * spirit: "desaprovar" and "unapprove" hold "aprovar" and "approve", so they are read before any approval.
 */
const NOT_APPROVAL = [
  "desaprovar",
  "desaprovado",
  "desaprovada",
  "reprovar",
  "reprovado",
  "reprovada",
  "nao aprovar",
  "nao aprovado",
  "nao aprovada",
  "disapprove",
  "unapprove",
  "outra versao",
  "ajustar",
  "ajuste",
  "pedir ajustes",
  "revisar",
  "descartar",
  "cancelar",
  "refazer",
  "change",
  "revise",
  "reject",
  "discard",
  "another version",
  "cobrar",
  "nudge",
  "escolher",
  "guardar",
];

/** A button that approves the work, hands it on or puts it on the schedule. */
const APPROVAL = [
  "aprovar",
  "aprovado",
  "aprovada",
  "approve",
  "approved",
  "liberar",
  "fechar copy",
  "fechar roteiro",
  "pode subir",
  "mandar pra",
  "mandar para",
  "enviar pra",
  "enviar para",
  "encaminhar",
  "subir no card",
  "jogar no cronograma",
  "salvar no cronograma",
  "agendar grade",
  "send to",
  "hand off",
  "add to schedule",
];

/** Whether a normalized text holds one of the phrases. */
function holds(text: string, phrases: readonly string[]): boolean {
  return phrases.some((w) => text.includes(w));
}

/**
 * How the message a button sends opens: the words before its first `:` or line break, without what it quotes or puts
 * in brackets. The rest is the work itself (edited slides, a draft's subject or text), whose words say nothing about
 * whether the button approves: "Aprovado: ajuste de texto…" is an approval of a text that talks about adjustments.
 */
function sayOpening(sayText: string): string {
  const first = sayText.split(/[:\n]/, 1)[0] ?? "";
  const bare = first.replace(/\[[^\]]*\]|"[^"]*"|“[^”]*”|«[^»]*»/g, " ");
  return plain(bare).slice(0, 120).replace(/\s+/g, " ").trim();
}

/**
 * Whether a block's button (its label and the message it sends) approves the work it shows. The label decides first:
 * a label that asks for changes or negates an approval ("Outra versão", "Desaprovar") is never one, whatever the
 * message says. Only the message's opening is read besides, never its body: an opening that asks for a change
 * ("Aprovar" sending "mas ajuste o título antes") is no approval, and a plain label ("OK", "Fechar") approves when the
 * opening does. A button with no label is read by the opening alone.
 */
export function isApprovalAction(label: string, sayText?: string | null): boolean {
  const lbl = plain(label).replace(/\s+/g, " ").trim();
  if (lbl && holds(lbl, NOT_APPROVAL)) return false;
  const head = sayText ? sayOpening(sayText) : "";
  if (head && holds(head, NOT_APPROVAL)) return false;
  if (lbl && holds(lbl, APPROVAL)) return true;
  return !!head && holds(head, APPROVAL);
}

/** The steps a kind of content goes through, each with the word for it. */
function stepPlan(contentKind: ContentKind, locale: string): { id: PipelineStage; label: string }[] {
  const w = pipelineWords(locale).steps;
  if (contentKind === "ideas" || contentKind === "schedule")
    return [
      { id: "ideation", label: contentKind === "schedule" ? w.schedule : w.idea },
      { id: "copy", label: w.copy },
      { id: "production", label: w.production },
      { id: "portal", label: w.portal },
    ];
  if (contentKind === "reel")
    return [
      { id: "copy", label: w.script },
      { id: "production", label: w.edit },
      { id: "review", label: w.review },
      { id: "portal", label: w.portal },
    ];
  return [
    { id: "copy", label: w.copy },
    { id: "production", label: w.production },
    { id: "review", label: w.review },
    { id: "portal", label: w.portal },
  ];
}

/**
 * The four steps a block shows, each done, current or still ahead. The block's stage is the current step (or the
 * first step at or past it, for a stage this kind of content skips); an approval moves it one on; a producer or a
 * card puts it at least on production; a post sent to the client puts it on the last step.
 */
export function buildPipelineSteps(
  contentKind: ContentKind,
  currentStage: PipelineStage,
  approved: boolean,
  locale: string,
  ownerName?: string | null,
  persisted?: PersistedPipelineState | null,
): PipelineStepView[] {
  const plan = stepPlan(contentKind, locale);
  const stage = persisted?.stage ?? currentStage;
  const order = (s: PipelineStage) => PIPELINE_STAGES.indexOf(s);
  let level = plan.findIndex((s) => order(s.id) >= order(stage));
  if (level < 0) level = plan.length - 1;
  if (approved || persisted?.approvedAt) level += 1;
  const production = plan.findIndex((s) => s.id === "production");
  if ((persisted?.agentId || persisted?.cardId) && production >= 0) level = Math.max(level, production);
  if (persisted?.postId) level = Math.max(level, plan.length - 1);
  const owner = (ownerName ?? persisted?.agentName ?? "").trim();
  return plan.map((s, i) => ({
    id: s.id,
    label: s.label,
    status: i < level ? "done" : i === level ? "current" : "upcoming",
    ...(s.id === "production" && owner ? { ownerHint: owner } : {}),
  }));
}

/** What a card in Gestão gets from a block: its title, caption and every word of the approved material. */
export interface CompiledPortalCardContent {
  title: string;
  caption: string;
  description: string;
  /** A short account of the material (at most 500 characters) for deciding the next step. */
  summary: string;
  slidesCount: number;
  scenesCount: number;
  hasArtNotes: boolean;
  accountHint: string | null;
  selectedScheduleItems: Array<{
    id: string;
    day: string;
    title: string;
    format?: string;
    funnel?: string;
    owner?: string;
  }>;
  selectedIdeas: Array<{ id: string; title: string; format: string; thesis?: string; owner?: string }>;
}

const DESCRIPTION_CHARS = 6000;
const SUMMARY_CHARS = 500;
const TITLE_CHARS = 120;

/** Block titles that only say what kind of thing it is: the card takes its words instead. */
const GENERIC_TITLES = new Set([
  "bloco",
  "block",
  "post",
  "posts",
  "conteudo",
  "content",
  "copy",
  "legenda",
  "caption",
  "carrossel",
  "carousel",
  "reel",
  "reels",
  "story",
  "stories",
  "roteiro",
  "script",
  "anuncio",
  "ad",
  "arte",
  "art",
  "rascunho",
  "draft",
  "ideias",
  "ideas",
  "grade",
  "cronograma",
  "schedule",
  "gancho",
  "hook",
  "hooks",
  "slides",
]);

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const marked = (t: MarkedText) => `${t.before}${t.mark}${t.after}`;
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const opt = (v: string | undefined | null) => (v?.trim() ? v.trim() : undefined);

/** Every part a block shows now, depth first, inside rows, cards and "more" sections. */
function eachView(parts: BlockViewPart[], visit: (part: BlockViewPart) => void): void {
  for (const part of parts) {
    visit(part);
    if (part.kind === "row" || part.kind === "more" || part.kind === "card") eachView(part.parts, visit);
  }
}

/**
 * A block's material as a card in Gestão holds it, read from what the block shows now (its shared state applied:
 * the hook picked, the slides edited, formulas filled in), so the card carries exactly what was approved.
 */
export function compileBlockForPortalCard(
  spec: BlockSpec,
  state: Record<string, unknown>,
  title: string,
  locale: string,
): CompiledPortalCardContent {
  const w = pipelineWords(locale).card;
  const lower = locale.toLowerCase();
  const thousand = lower.startsWith("pt") || lower.startsWith("es") ? "mil" : "k";
  let parts: BlockViewPart[] = [];
  try {
    parts = viewBlock(compileBlock(spec), state, { locale, thousand }).parts;
  } catch {
    // A block the server checked always compiles; one that doesn't still gets a card with its title.
    parts = [];
  }

  const sections: string[] = [];
  const captions: string[] = [];
  const selectedScheduleItems: CompiledPortalCardContent["selectedScheduleItems"] = [];
  const selectedIdeas: CompiledPortalCardContent["selectedIdeas"] = [];
  let hook = "";
  let firstTitle = "";
  let slidesCount = 0;
  let scenesCount = 0;
  let hasArtNotes = false;
  let accountHint: string | null = null;
  const takeTitle = (t: string | undefined) => {
    if (!firstTitle && t?.trim()) firstTitle = oneLine(t);
  };
  const takeAccount = (a: string | undefined) => {
    if (!accountHint && a?.trim()) accountHint = a.trim();
  };

  eachView(parts, (p) => {
    switch (p.kind) {
      case "hook": {
        const text = oneLine(marked(p.text));
        if (!text) break;
        if (!hook) hook = text;
        sections.push(`${p.label || w.hook}: ${text}`);
        break;
      }
      case "hooks": {
        const text = oneLine(p.selected);
        if (!text) break;
        if (!hook) hook = text;
        const angle = p.items.find((x) => x.selected)?.angle;
        sections.push(`${w.hook}${angle ? ` (${angle})` : ""}: ${text}`);
        break;
      }
      case "slides": {
        takeAccount(p.account);
        if (!p.items.length) break;
        const lines = [`${p.label || w.slides}:`];
        p.items.forEach((s, i) => {
          slidesCount += 1;
          takeTitle(s.title);
          const n = String(i + 1).padStart(2, "0");
          lines.push(`${n}${s.tag ? ` [${s.tag}]` : ""} ${oneLine(s.title)}`.trimEnd());
          if (s.text.trim()) lines.push(s.text.trim());
          if (s.art.trim()) {
            hasArtNotes = true;
            lines.push(`${w.art}: ${oneLine(s.art)}`);
          }
        });
        sections.push(lines.join("\n"));
        break;
      }
      case "poster": {
        const headline = oneLine(marked(p.title));
        takeTitle(headline);
        const lines = [`${w.piece}:`];
        if (p.eyebrow.trim()) lines.push(oneLine(p.eyebrow));
        if (headline) lines.push(headline);
        if (p.sub.trim()) lines.push(p.sub.trim());
        if (p.art.trim()) {
          hasArtNotes = true;
          lines.push(`${w.art}: ${oneLine(p.art)}`);
        }
        if (lines.length > 1) sections.push(lines.join("\n"));
        break;
      }
      case "copy": {
        const text = p.text.trim();
        if (text) captions.push(text);
        break;
      }
      case "timeline": {
        if (!p.items.length) break;
        const how = [p.pace, p.style].map((x) => x.trim()).filter(Boolean);
        const lines = [`${p.label || w.script}${how.length ? ` (${how.join(" · ")})` : ""}:`];
        for (const b of p.items) {
          scenesCount += 1;
          let line = `[${b.time}]${b.stage ? ` (${b.stage})` : ""} ${oneLine(b.text)}`;
          if (b.note.trim()) line += ` | ${w.note}: ${oneLine(b.note)}`;
          if (b.screen.trim()) line += ` | ${w.screen}: ${oneLine(b.screen)}`;
          lines.push(line);
          if (b.flagged) lines.push(`  ${w.cut}: ${oneLine(b.flagNote) || w.flagged}`);
        }
        sections.push(lines.join("\n"));
        break;
      }
      case "ad_preview": {
        takeAccount(p.account);
        takeTitle(p.headline);
        const lines = [`${p.label || w.ad}:`];
        const meta = [p.platform, p.account, p.format].map((x) => x.trim()).filter(Boolean);
        if (meta.length) lines.push(meta.join(" · "));
        if (p.headline.trim()) lines.push(`${w.headline}: ${oneLine(p.headline)}`);
        if (p.body.trim()) lines.push(p.body.trim());
        if (p.cta.trim()) lines.push(`${w.cta}: ${oneLine(p.cta)}`);
        if (p.art.trim()) {
          hasArtNotes = true;
          lines.push(`${w.art}: ${oneLine(p.art)}`);
        }
        sections.push(lines.join("\n"));
        break;
      }
      case "channel_draft": {
        takeTitle(p.subject);
        const text = p.text.trim();
        if (text) captions.push(text);
        const meta = [p.channelLabel, p.subject ? `${w.subject}: ${oneLine(p.subject)}` : ""].filter(Boolean);
        if (meta.length) sections.push(meta.join(" · "));
        break;
      }
      case "fields": {
        const lines = p.items.filter((x) => x.value.trim()).map((x) => `${x.label}: ${oneLine(x.value)}`);
        if (lines.length) sections.push(lines.join("\n"));
        break;
      }
      case "tags": {
        if (p.items.length) sections.push(`${w.tags}: ${p.items.join(" · ")}`);
        break;
      }
      case "ideas": {
        const chosen = p.items.filter((x) => x.selected);
        if (!chosen.length) break;
        const lines = [`${w.ideas}:`];
        for (const x of chosen) {
          takeTitle(x.title);
          selectedIdeas.push({
            id: x.id,
            title: x.title,
            format: x.format,
            ...(opt(x.thesis) ? { thesis: opt(x.thesis) } : {}),
            ...(opt(x.owner) ? { owner: opt(x.owner) } : {}),
          });
          lines.push(`· ${x.format}: ${oneLine(x.title)}${x.thesis.trim() ? ` (${oneLine(x.thesis)})` : ""}`);
        }
        sections.push(lines.join("\n"));
        break;
      }
      case "schedule_grid": {
        takeAccount(p.account);
        const chosen = p.items.filter((x) => x.selected);
        if (!chosen.length) break;
        const lines = [`${p.label || w.schedule}:`];
        for (const x of chosen) {
          takeTitle(x.title);
          selectedScheduleItems.push({
            id: x.id,
            day: x.day,
            title: x.title,
            ...(opt(x.format) ? { format: opt(x.format) } : {}),
            ...(opt(x.funnel) ? { funnel: opt(x.funnel) } : {}),
            ...(opt(x.owner) ? { owner: opt(x.owner) } : {}),
          });
          const meta = [x.format, x.owner].map((y) => y.trim()).filter(Boolean);
          lines.push(`· ${x.day}: ${oneLine(x.title)}${meta.length ? ` (${meta.join(" · ")})` : ""}`);
        }
        sections.push(lines.join("\n"));
        break;
      }
      case "art_review": {
        takeAccount(p.account);
        const v = p.activeVariant;
        takeTitle(v.title);
        const lines = [`${p.label || w.artChosen}: ${oneLine(v.label)}`];
        if (v.eyebrow?.trim()) lines.push(oneLine(v.eyebrow));
        if (v.title?.trim()) lines.push(oneLine(v.title));
        if (v.sub?.trim()) lines.push(v.sub.trim());
        if (p.pins.length) {
          hasArtNotes = true;
          lines.push(`${w.pins}:`);
          for (const pin of p.pins) lines.push(`· (${pin.x}%, ${pin.y}%) ${oneLine(pin.note)}`);
        }
        sections.push(lines.join("\n"));
        break;
      }
      default:
        break;
    }
  });

  const caption = captions.join("\n\n");
  const cleanTitle = oneLine(title);
  const generic = !cleanTitle || cleanTitle.length < 4 || GENERIC_TITLES.has(plain(cleanTitle));
  const picked = (generic ? hook || firstTitle || cleanTitle : cleanTitle) || firstTitle || w.untitled;
  const cardTitle = cut(oneLine(picked), TITLE_CHARS) || w.untitled;

  const body = [...(caption ? [`${w.caption}:\n${caption}`] : []), ...sections];
  if (accountHint) body.push(`${w.account}: ${accountHint}`);
  const description = cut(body.join("\n\n").trim(), DESCRIPTION_CHARS);

  const counts = [
    slidesCount ? w.slidesCount(slidesCount) : "",
    scenesCount ? w.scenesCount(scenesCount) : "",
    selectedIdeas.length ? w.ideasCount(selectedIdeas.length) : "",
    selectedScheduleItems.length ? w.postsCount(selectedScheduleItems.length) : "",
    hasArtNotes ? w.withArt : "",
  ].filter(Boolean);
  const summaryParts = [
    cardTitle,
    hook && hook !== cardTitle ? `${w.hook}: ${hook}` : "",
    caption ? `${w.caption}: ${oneLine(caption)}` : "",
    counts.join(" · "),
  ].filter(Boolean);
  const summary = cut(summaryParts.join(" · "), SUMMARY_CHARS);

  return {
    title: cardTitle,
    caption,
    description,
    summary,
    slidesCount,
    scenesCount,
    hasArtNotes,
    accountHint,
    selectedScheduleItems,
    selectedIdeas,
  };
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function utcDay(text: string): Date | null {
  const m = ISO_DAY.exec(text);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A week list's name with its days ("Semana 2 · 08 a 14 dez"), unless the name already says them. */
export function formatPortalWeekLabel(
  list: { name: string; week?: { from: string; to: string } | null },
  locale: string,
): string {
  const from = list.week ? utcDay(list.week.from) : null;
  const to = list.week ? utcDay(list.week.to) : null;
  if (!from || !to) return list.name;
  const pt = locale.toLowerCase().startsWith("pt");
  const month = (d: Date) =>
    new Intl.DateTimeFormat(pt ? "pt-BR" : "en-US", { month: "short", timeZone: "UTC" }).format(d).replace(/\.$/, "");
  const sameMonth = from.getUTCMonth() === to.getUTCMonth() && from.getUTCFullYear() === to.getUTCFullYear();
  let range: string;
  if (pt) {
    const day = (d: Date) => String(d.getUTCDate()).padStart(2, "0");
    range = sameMonth
      ? `${day(from)} a ${day(to)} ${month(to)}`
      : `${day(from)} ${month(from)} a ${day(to)} ${month(to)}`;
  } else {
    const day = (d: Date) => String(d.getUTCDate());
    range = sameMonth
      ? `${month(from)} ${day(from)} to ${day(to)}`
      : `${month(from)} ${day(from)} to ${month(to)} ${day(to)}`;
  }
  return list.name.includes(range) ? list.name : `${list.name} · ${range}`;
}

/** The words the apps and the card use for a block's next step, in Portuguese or English. */
export function pipelineWords(locale: string) {
  const pt = locale.toLowerCase().startsWith("pt");
  if (pt)
    return {
      title: "Próximo passo",
      loading: "Pensando no próximo passo…",
      loadFailed: "Não deu para ler o próximo passo. Tente de novo.",
      retry: "Tentar de novo",
      steps: {
        idea: "Ideia",
        schedule: "Grade",
        copy: "Copy",
        script: "Roteiro",
        production: "Produção",
        edit: "Edição",
        review: "Revisão",
        portal: "Gestão",
      },
      status: { done: "Feito", current: "Agora", upcoming: "Depois" },
      approved: "Aprovado",
      approvedBy: (name: string) => `Aprovado por ${name}`,
      actions: {
        handoff_and_card: (agent?: string | null) =>
          agent ? `Criar card e passar para ${agent}` : "Criar card e passar adiante",
        create_card_only: () => "Criar card na Gestão",
        attach_to_card: () => "Anexar ao card",
        send_to_client_portal: () => "Enviar para o cliente aprovar",
        handoff_agent_only: (agent?: string | null) => (agent ? `Passar para ${agent}` : "Passar adiante"),
        batch_schedule_cards: (n?: number | null) =>
          n ? `Criar ${n} ${n === 1 ? "card" : "cards"} no cronograma` : "Criar cards no cronograma",
        revise: () => "Pedir ajustes",
        none: () => "Nada a fazer agora",
      },
      fields: {
        agent: "Quem produz",
        client: "Cliente",
        list: "Semana",
        newList: "Nova semana",
        newListName: "Nome da semana",
        card: "Card",
        existingCard: "Card que já existe",
        newCard: "Card novo",
        title: "Título",
        caption: "Legenda",
        produceOn: "Produzir em",
        postDate: "Postar em",
        note: "Recado para quem produz",
        files: "Arquivos",
        sendToClient: "Enviar para o cliente aprovar",
      },
      preview: {
        title: "O que vai no card",
        slides: (n: number) => `${n} ${n === 1 ? "lâmina" : "lâminas"}`,
        scenes: (n: number) => `${n} ${n === 1 ? "cena" : "cenas"}`,
        artNotes: "Com notas de arte",
        noCaption: "Sem legenda",
      },
      linked: {
        card: "Card na Gestão",
        open: "Abrir card",
        task: (n: number) => `Tarefa #${n}`,
        files: (n: number) => `${n} ${n === 1 ? "arquivo" : "arquivos"}`,
        doing: "Em produção",
        todo: "A fazer",
      },
      suggested: "Sugerido",
      currentWeek: "Esta semana",
      cardsInList: (n: number) => `${n} ${n === 1 ? "card" : "cards"}`,
      confirm: "Fazer agora",
      cancel: "Agora não",
      other: "Escolher outro caminho",
      working: "Fazendo…",
      done: "Feito",
      deduplicated: "Isso já tinha sido feito.",
      failed: "Não deu certo. Nada mudou, tente de novo.",
      createdCards: (n: number) => `${n} ${n === 1 ? "card criado" : "cards criados"}`,
      handedTo: (agent: string) => `Com ${agent}`,
      sentToClient: "Enviado para o cliente aprovar",
      portalOff: "A Gestão não está ligada neste workspace.",
      cannotAssign: "Você não pode passar trabalho para agentes aqui.",
      noClients: "Nenhum cliente na Gestão ainda.",
      noLists: "Nenhuma semana para este cliente ainda.",
      noAgents: "Nenhum agente pode produzir isso agora.",
      byJev: "Sugerido pelo Jev",
      card: {
        untitled: "Conteúdo aprovado",
        hook: "Gancho",
        caption: "Legenda",
        slides: "Lâminas",
        art: "Arte",
        piece: "Peça",
        script: "Roteiro",
        note: "Nota",
        screen: "Tela",
        cut: "Corte",
        flagged: "Revisar esta cena",
        ad: "Anúncio",
        headline: "Título",
        cta: "Chamada",
        subject: "Assunto",
        tags: "Tags",
        ideas: "Ideias escolhidas",
        schedule: "Cronograma",
        artChosen: "Arte escolhida",
        pins: "Ajustes marcados",
        account: "Conta",
        withArt: "com notas de arte",
        slidesCount: (n: number) => `${n} ${n === 1 ? "lâmina" : "lâminas"}`,
        scenesCount: (n: number) => `${n} ${n === 1 ? "cena" : "cenas"}`,
        ideasCount: (n: number) => `${n} ${n === 1 ? "ideia" : "ideias"}`,
        postsCount: (n: number) => `${n} ${n === 1 ? "post" : "posts"}`,
      },
    };
  return {
    title: "Next step",
    loading: "Working out the next step…",
    loadFailed: "Couldn't read the next step. Try again.",
    retry: "Try again",
    steps: {
      idea: "Idea",
      schedule: "Schedule",
      copy: "Copy",
      script: "Script",
      production: "Production",
      edit: "Edit",
      review: "Review",
      portal: "Gestão",
    },
    status: { done: "Done", current: "Now", upcoming: "Next" },
    approved: "Approved",
    approvedBy: (name: string) => `Approved by ${name}`,
    actions: {
      handoff_and_card: (agent?: string | null) =>
        agent ? `Create card and hand to ${agent}` : "Create card and hand off",
      create_card_only: () => "Create card in Gestão",
      attach_to_card: () => "Attach to card",
      send_to_client_portal: () => "Send to the client for approval",
      handoff_agent_only: (agent?: string | null) => (agent ? `Hand to ${agent}` : "Hand off"),
      batch_schedule_cards: (n?: number | null) =>
        n ? `Create ${n} ${n === 1 ? "card" : "cards"} on the schedule` : "Create cards on the schedule",
      revise: () => "Ask for changes",
      none: () => "Nothing to do now",
    },
    fields: {
      agent: "Who produces it",
      client: "Client",
      list: "Week",
      newList: "New week",
      newListName: "Week name",
      card: "Card",
      existingCard: "Existing card",
      newCard: "New card",
      title: "Title",
      caption: "Caption",
      produceOn: "Produce on",
      postDate: "Post on",
      note: "Note for the producer",
      files: "Files",
      sendToClient: "Send to the client for approval",
    },
    preview: {
      title: "What goes on the card",
      slides: (n: number) => `${n} ${n === 1 ? "slide" : "slides"}`,
      scenes: (n: number) => `${n} ${n === 1 ? "scene" : "scenes"}`,
      artNotes: "With art notes",
      noCaption: "No caption",
    },
    linked: {
      card: "Card in Gestão",
      open: "Open card",
      task: (n: number) => `Task #${n}`,
      files: (n: number) => `${n} ${n === 1 ? "file" : "files"}`,
      doing: "In production",
      todo: "To do",
    },
    suggested: "Suggested",
    currentWeek: "This week",
    cardsInList: (n: number) => `${n} ${n === 1 ? "card" : "cards"}`,
    confirm: "Do it now",
    cancel: "Not now",
    other: "Choose another way",
    working: "Working…",
    done: "Done",
    deduplicated: "That was already done.",
    failed: "That didn't work. Nothing changed, try again.",
    createdCards: (n: number) => `${n} ${n === 1 ? "card created" : "cards created"}`,
    handedTo: (agent: string) => `With ${agent}`,
    sentToClient: "Sent to the client for approval",
    portalOff: "Gestão isn't on in this workspace.",
    cannotAssign: "You can't hand work to agents here.",
    noClients: "No clients in Gestão yet.",
    noLists: "No weeks for this client yet.",
    noAgents: "No agent can produce this now.",
    byJev: "Suggested by Jev",
    card: {
      untitled: "Approved content",
      hook: "Hook",
      caption: "Caption",
      slides: "Slides",
      art: "Art",
      piece: "Piece",
      script: "Script",
      note: "Note",
      screen: "Screen",
      cut: "Cut",
      flagged: "Review this scene",
      ad: "Ad",
      headline: "Headline",
      cta: "Call to action",
      subject: "Subject",
      tags: "Tags",
      ideas: "Chosen ideas",
      schedule: "Schedule",
      artChosen: "Chosen art",
      pins: "Marked changes",
      account: "Account",
      withArt: "with art notes",
      slidesCount: (n: number) => `${n} ${n === 1 ? "slide" : "slides"}`,
      scenesCount: (n: number) => `${n} ${n === 1 ? "scene" : "scenes"}`,
      ideasCount: (n: number) => `${n} ${n === 1 ? "idea" : "ideas"}`,
      postsCount: (n: number) => `${n} ${n === 1 ? "post" : "posts"}`,
    },
  };
}

export type PipelineWords = ReturnType<typeof pipelineWords>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const listed = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);

function readExecution(raw: unknown): PersistedPipelineExecution | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id);
  const at = str(raw.at);
  const by = str(raw.by);
  if (!id || !at || !by || !listed(PIPELINE_ACTIONS, raw.action)) return null;
  const out: PersistedPipelineExecution = { id, action: raw.action, at, by };
  const clientRequestId = str(raw.clientRequestId);
  if (clientRequestId) out.clientRequestId = clientRequestId;
  for (const k of ["cardId", "client", "listId", "listName", "taskId", "agentId", "agentName", "postId"] as const)
    if (k in raw) out[k] = str(raw[k]);
  if ("taskNumber" in raw) out.taskNumber = num(raw.taskNumber);
  const filesCount = num(raw.filesCount);
  if (filesCount !== null) out.filesCount = filesCount;
  const byName = str(raw.byName);
  if (byName) out.byName = byName;
  if (Array.isArray(raw.createdCards))
    out.createdCards = raw.createdCards.filter(isRecord).flatMap((c) => {
      const cardId = str(c.cardId);
      const title = str(c.title);
      if (!cardId || title === null) return [];
      return [{ cardId, title, listName: str(c.listName), agentName: str(c.agentName) }];
    });
  return out;
}

/** A block's pipeline as the server kept it in its state, or null when there is none (or it is not well formed). */
export function readPipelineState(state: Record<string, unknown> | null | undefined): PersistedPipelineState | null {
  const raw = state?.[PIPELINE_STATE];
  if (!isRecord(raw) || !listed(CONTENT_KINDS, raw.contentKind) || !listed(PIPELINE_STAGES, raw.stage)) return null;
  const out: PersistedPipelineState = {
    contentKind: raw.contentKind,
    stage: raw.stage,
    executions: Array.isArray(raw.executions)
      ? raw.executions.map(readExecution).filter((x): x is PersistedPipelineExecution => x !== null)
      : [],
  };
  for (const k of [
    "approvedAt",
    "approvedBy",
    "approvedByName",
    "approvedLabel",
    "cardId",
    "client",
    "listId",
    "listName",
    "taskId",
    "agentId",
    "agentName",
    "postId",
    "pendingKey",
  ] as const)
    if (k in raw) out[k] = str(raw[k]);
  if ("taskNumber" in raw) out.taskNumber = num(raw.taskNumber);
  if (typeof raw.awaitingNextStep === "boolean") out.awaitingNextStep = raw.awaitingNextStep;
  if (raw.lastSource === "jev" || raw.lastSource === "llm" || raw.lastSource === "rules")
    out.lastSource = raw.lastSource;
  const confidence = num(raw.lastConfidence);
  if (confidence !== null) out.lastConfidence = confidence;
  return out;
}
