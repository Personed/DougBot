/**
 * Live blocks as data (ADR 0113): what an agent describes, checked the same way by the server (before the block is
 * shown, so the agent hears what is wrong and fixes it) and the apps (which draw it with their own components). A
 * block is parts (sliders, choices, numbers, charts, tables, cards, buttons) over a shared state, with formulas in
 * our own language (`expr.ts`) for whatever follows from it. Nothing in it runs code: the apps draw what
 * `viewBlock` returns, and the agent's words only ever reach the screen as text.
 */

import { validateWidgetSpec, type WidgetSpec } from "../widgets/spec";
import {
  currentDiagram,
  DIAGRAM_LIMITS,
  DIAGRAM_STATE_PREFIX,
  type DiagramReading,
  type DiagramSpec,
  diagramBytes,
  diagramCanvasKey,
  diagramReading,
  parseDiagram,
} from "./diagram";

export {
  currentDiagram,
  DIAGRAM_STATE_PREFIX,
  type DiagramNodeEdit,
  diagramCanvasKey,
  diagramEdgesKey,
  diagramNodeEdit,
  diagramNodeKey,
  diagramReading,
} from "./diagram";

import {
  createBudget,
  type EvalOptions,
  type Expr,
  evalExpr,
  namesIn,
  parseExpr,
  toNumber,
  toText,
  truthy,
  type Value,
} from "./expr";
import { PIPELINE_STATE } from "./pipeline";
import { parseScience, type ScienceSpec, scienceFallback } from "./science";
import { parseSolid, type SolidSpec, solidFallback } from "./solid";

export type { Value } from "./expr";

/** Find the visible result by its original spec path, not by its position among the visible siblings. */
export function blockWidgetAt(
  parts: readonly BlockViewPart[],
  path: string,
): { title: string; spec: WidgetSpec } | null {
  for (const part of parts) {
    if (part.kind === "stats") {
      const item = part.items.find((item) => item.key === path);
      if (item) return blockWidgetText(item.label, item.text);
    }
    if (part.key === path) {
      if (part.kind === "result") return blockWidgetText(part.label, part.text);
      if (part.kind === "chart" && part.chart !== "pie") {
        const { label, labels, values, unit } = part;
        const checked = validateWidgetSpec({ kind: part.chart === "bar" ? "bars" : "line", labels, values, unit });
        if (!checked.ok || (checked.spec.kind !== "bars" && checked.spec.kind !== "line")) return null;
        const { spec } = checked;
        // Widget labels and units are clipped by default; don't change what a pinned series represents.
        if ((spec.unit ?? "") !== unit || labels.some((label, i) => spec.labels[i] !== label)) return null;
        return { title: label, spec };
      }
      return null;
    }
    if ("parts" in part && path.startsWith(`${part.key}.`)) return blockWidgetAt(part.parts, path);
  }
  return null;
}

function blockWidgetText(title: string, text: string): { title: string; spec: WidgetSpec } | null {
  if (!text || text === "–") return null;
  const checked = validateWidgetSpec({ kind: "text", items: [text] });
  return checked.ok && checked.spec.kind === "text" && checked.spec.items[0] === text
    ? { title, spec: checked.spec }
    : null;
}

// A content block's next step (its kind, its stage, what approving it leads to), read the same way everywhere.
export type {
  CompiledPortalCardContent,
  ContentClassification,
  ContentKind,
  PersistedPipelineExecution,
  PersistedPipelineState,
  PipelineAction,
  PipelineStage,
  PipelineStepView,
  PipelineWords,
  PortalType,
} from "./pipeline";
export {
  buildPipelineSteps,
  CONTENT_KINDS,
  classifyContentBlock,
  compileBlockForPortalCard,
  formatPortalWeekLabel,
  isApprovalAction,
  PIPELINE_ACTIONS,
  PIPELINE_STAGES,
  PIPELINE_STATE,
  pipelineWords,
  readPipelineState,
} from "./pipeline";
export type { ScienceSpec } from "./science";
export {
  SCIENCE_PLOT,
  sampleScience,
  scienceAxis,
  scienceParameterValue,
  sciencePlot,
  sciencePlotRange,
  scienceTableText,
} from "./science";
export {
  SOLID_VIEWS,
  type SolidDimensions,
  type SolidSpec,
  type SolidView,
  solidDefaults,
  solidFace,
  solidVolume,
} from "./solid";

/** How a number is written: `brl` 1200 → "R$ 1.200", `mil` 12 → "R$ 12 mil", `pct` 12.5 → "12,5%", `int` 1200 → "1.200". */
export const BLOCK_FORMATS = ["brl", "mil", "pct", "int", "number"] as const;
export type BlockFormat = (typeof BLOCK_FORMATS)[number];

export const BLOCK_LIMITS = {
  parts: 120,
  depth: 5,
  options: 12,
  items: 40,
  buttons: 6,
  columns: 8,
  rows: 200,
  compute: 40,
  label: 120,
  text: 1500,
  /** Data and starting values together, as JSON. */
  dataBytes: 60_000,
  chartPoints: 24,
  sendChars: 2000,
  tags: 8,
  slides: 20,
  scenes: 40,
  fields: 20,
  events: 20,
  /** Editing styles on one card of video templates. */
  videoTemplates: 12,
  /** Post ideas in a batch ideation deck (`ideas`). */
  ideas: 12,
  /** Hook angles to switch live on a creative piece (`hooks`). */
  hooks: 5,
  /** Days and posts in a weekly planner + 3x3 feed preview (`schedule_grid`). */
  scheduleDays: 7,
  scheduleItems: 12,
  /** Art-direction variants and spatial feedback pins (`art_review`). */
  artVariants: 6,
  artPins: 12,
  /** Formula metrics inside an ad preview or A/B comparison card. */
  metrics: 4,
  /** Pre-set tone variations in a channel draft card. */
  tones: 4,
  /** Post-meeting action items and owners/dates (`meeting_actions`). */
  meetingItems: 15,
  /** Modular deliverables in a live scope/proposal builder (`scope_builder`). */
  scopeItems: 12,
  /** Go-live readiness items (`checklist`). */
  checklistItems: 20,
  /** Swipe-file references and trend signals (`references`). */
  references: 12,
} as const;

/** A value's name: what a formula can read (the server's rule for a block's state, without the hyphen). */
export const BLOCK_NAME = /^[A-Za-z_]\w{0,63}$/;

/** A formula (text) or a fixed value. */
type Formula = string | number | boolean;

interface PartBase {
  /** Shown only while this formula is true. */
  when?: string;
}

export type BlockPart = PartBase &
  (
    | { type: "heading" | "text"; text: string }
    | { type: "note"; text: string; science?: ScienceSpec; solid?: SolidSpec }
    | { type: "list"; items: string[] }
    | ({ type: "diagram" } & DiagramSpec)
    | {
        type: "slider";
        name: string;
        label: string;
        min: number;
        max: number;
        step?: number;
        value?: number;
        format?: BlockFormat;
        unit?: string;
      }
    | { type: "choice"; name: string; label?: string; options: string[]; value?: string | null }
    | {
        type: "field";
        name: string;
        label: string;
        input?: "text" | "number" | "date" | "textarea";
        placeholder?: string;
        value?: string | number;
      }
    | { type: "switch"; name: string; label: string; value?: boolean }
    | StatPart
    | { type: "stats"; items: StatPart[] }
    | { type: "result"; label: string; value: Formula; format?: BlockFormat; unit?: string }
    | {
        type: "progress";
        label?: string;
        value: Formula;
        max?: Formula;
        format?: BlockFormat;
        unit?: string;
      }
    | {
        type: "chart";
        chart: "bar" | "line" | "pie";
        label?: string;
        /** A formula giving a list of `{label, value}`. */
        data?: string;
        /** Or the points one by one, each value a formula. */
        items?: { label: string; value: Formula }[];
        unit?: string;
      }
    | {
        type: "table";
        columns: { label: string; key: string; format?: BlockFormat }[];
        /** A formula giving a list of records, or the records themselves. */
        rows: string | Record<string, Value>[];
      }
    | { type: "more"; label?: string; parts: BlockPart[] }
    | { type: "row"; parts: BlockPart[] }
    | {
        type: "card";
        label?: string;
        sub?: string;
        /** With `value`, the card is a choice: a click sets `name` to `value`. */
        name?: string;
        value?: string;
        selected?: boolean;
        parts?: BlockPart[];
      }
    | { type: "actions"; align?: "end" | "center" | "start"; buttons: BlockButton[] }
    // Pieces of copy (a post, a carousel, a script): words to read and reuse, drawn the way the work looks.
    | { type: "tags"; items: string[] }
    | { type: "hook"; label?: string; text: string; mark?: string }
    | {
        type: "hooks";
        name: string;
        label?: string;
        collaborative?: boolean;
        items: HookOption[];
      }
    | {
        type: "ideas";
        name?: string;
        label?: string;
        note?: string;
        collaborative?: boolean;
        items: IdeaItem[];
        actions?: boolean;
        developLabel?: string;
        scheduleLabel?: string | false;
      }
    | {
        type: "slides";
        label?: string;
        editable?: boolean;
        preview?: "instagram";
        account?: string;
        name?: string;
        items: SlidePart[];
      }
    | { type: "poster"; eyebrow?: string; title: string; mark?: string; sub?: string; button?: string; art?: string }
    | { type: "fields"; items: { label: string; value: string }[] }
    | { type: "copy"; label?: string; text: string; editable?: boolean; preview?: "instagram"; name?: string }
    | {
        type: "timeline";
        label?: string;
        name?: string;
        pace?: string;
        style?: string;
        teleprompter?: boolean;
        reviewable?: boolean;
        durationSec?: number;
        previewUrl?: string;
        items: SceneItem[];
      }
    | {
        type: "schedule_grid";
        name?: string;
        label?: string;
        account?: string;
        days?: string[];
        published?: { title: string; format?: string; tone?: string }[];
        items: ScheduleGridItem[];
        commitLabel?: string;
        commitSay?: string;
      }
    | {
        type: "art_review";
        name?: string;
        label?: string;
        account?: string;
        ratio?: ArtAspectRatio;
        safeZone?: boolean;
        variants: ArtVariantItem[];
        approveLabel?: string;
        approveSay?: string;
        reviseLabel?: string;
        reviseSay?: string;
      }
    | {
        type: "ad_preview";
        label?: string;
        platform?: AdPlatform;
        account: string;
        badge?: string;
        headline: string;
        body?: string;
        cta?: string;
        format?: string;
        art?: string;
        metrics?: MetricSpec[];
      }
    | {
        type: "channel_draft";
        name?: string;
        channel: DraftChannel;
        from?: string;
        to?: string;
        subject?: string;
        attachment?: string;
        tones?: ChannelToneItem[];
        text: string;
        editable?: boolean;
        approveLabel?: string;
        approveSay?: string;
      }
    | {
        type: "meeting_actions";
        name?: string;
        label?: string;
        duration?: string;
        decisions?: string[];
        owners?: string[];
        dates?: string[];
        items: MeetingActionItem[];
        commitLabel?: string;
        commitSay?: string;
      }
    | {
        type: "scope_builder";
        name: string;
        costName?: string;
        label?: string;
        currency?: "brl" | "usd" | "eur";
        items: ScopeModuleItem[];
      }
    | {
        type: "compare";
        name?: string;
        label?: string;
        left: CompareSide;
        right: CompareSide;
        selectable?: boolean;
        chooseLabel?: string;
        chooseSay?: string;
      }
    | {
        type: "checklist";
        name?: string;
        label?: string;
        items: ChecklistItem[];
        readyLabel?: string;
        readySay?: string;
        nudgeLabel?: string;
        nudgeSay?: string;
      }
    | {
        type: "references";
        name?: string;
        label?: string;
        items: ReferenceItem[];
        useLabel?: string;
        useSay?: string;
      }
    // A sector card's pieces (docs/adr/doug-0020-doug-sector-cards.md): where it comes from, and a day's events.
    | { type: "source"; service: SourceService; title: string; count?: string }
    | { type: "agenda"; items: AgendaItem[]; note?: string; link?: { label: string; open: BlockOpen } }
    // Editing styles to pick from, each with its moving preview (the engine's `present_video_templates`).
    | {
        type: "video_templates";
        label?: string;
        prompt?: string;
        /** The id of the style the agent recommends: one of the items. */
        recommended?: string;
        /** Whether the card offers to send a reference video (on unless false). */
        allowReference?: boolean;
        items: VideoTemplateCard[];
      }
  );

/**
 * The services a card's header can name, each drawn with its own mark by the apps. `other` draws a neutral one.
 */
export const SOURCE_SERVICES = [
  "whatsapp",
  "calendar",
  "proposals",
  "approvals",
  "tasks",
  "review",
  "portal",
  "mail",
  "other",
] as const;
export type SourceService = (typeof SOURCE_SERVICES)[number];

/** An event's color, as a name: the apps pick the shade for the theme. */
export const AGENDA_TONES = ["blue", "green", "orange", "red", "purple", "yellow", "teal", "gray"] as const;
export type AgendaTone = (typeof AGENDA_TONES)[number];

/** One event of a day: when it starts (as written, "10:00"), its title, a line under it, and its color. */
export interface AgendaItem {
  time: string;
  title: string;
  /** "10:00 – 10:30 · Google Meet". */
  sub?: string;
  tone?: AgendaTone;
}

/**
 * A place in the app a button opens (docs/adr/doug-0020-doug-sector-cards.md): the apps map each to their own screen,
 * so the same card opens the same thing on the web and the phone. `link` is an outside address (https only).
 */
export const BLOCK_OPEN_PLACES = [
  "whatsapp",
  "proposals",
  "approvals",
  "tasks",
  "task",
  "review",
  "portal",
  "calendar",
  "link",
] as const;
export type BlockOpenPlace = (typeof BLOCK_OPEN_PLACES)[number];
export interface BlockOpen {
  place: BlockOpenPlace;
  /** The thing in that place: a number's id (whatsapp), a task's number, a review's id. */
  id?: string;
  /** Inside it: a WhatsApp conversation's id. */
  sub?: string;
  /** `link` only: the address. */
  href?: string;
}

/**
 * Where a block keeps which of its server actions ran (`act` buttons): `{ [act]: "done" }`, written by the server
 * only. Its name starts with an underscore, which no input of an agent's block uses.
 */
export const ACTED_STATE = "_acted";

/** One slide of a carousel: a short tag ("Capa", "CTA") marks the ones that matter. */
export interface SlidePart {
  tag?: string;
  title: string;
  text?: string;
  /** Art direction note for designers (`Rosa`), shown in studio mode and kept off feed preview. */
  art?: string;
}

/** One post idea in a strategist's pre-production batch deck (`ideas`). */
export interface IdeaItem {
  id: string;
  format: string;
  funnel?: string;
  title: string;
  thesis?: string;
  signal?: string;
  owner?: string;
  selected?: boolean;
}

/** One hook angle option in a live `hooks` switcher. */
export interface HookOption {
  angle: string;
  text: string;
  recommended?: boolean;
}

/** Sparse per-slide edits stored in shared block state when `slides.editable` is true. */
export interface SlideEdit {
  title?: string;
  text?: string;
  art?: string;
}

/** Result of checking where Instagram folds a feed caption under "… mais". */
export interface InstagramFold {
  preview: string;
  rest: string;
  truncated: boolean;
  firstLineLen: number;
  fitsHook: boolean;
}

export const DRAFT_CHANNELS = ["email", "linkedin", "whatsapp", "instagram", "slack"] as const;
export type DraftChannel = (typeof DRAFT_CHANNELS)[number];

export const AD_PLATFORMS = ["meta", "instagram", "google", "linkedin"] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];

export const ART_RATIOS = ["4:5", "9:16", "1:1"] as const;
export type ArtAspectRatio = (typeof ART_RATIOS)[number];

export const ART_TONES = ["dark", "light", "warm", "accent"] as const;
export type ArtVariantTone = (typeof ART_TONES)[number];

export const CHECKLIST_STATUSES = ["done", "pending", "blocked"] as const;
export type ChecklistStatus = (typeof CHECKLIST_STATUSES)[number];

/** One day-slotted creative item in `schedule_grid`. */
export interface ScheduleGridItem {
  id: string;
  day: string;
  title: string;
  format?: string;
  funnel?: string;
  owner?: string;
  selected?: boolean;
}

/** One visual option on Rosa's `art_review` proofing board. */
export interface ArtVariantItem {
  id: string;
  label: string;
  image?: string;
  eyebrow?: string;
  title?: string;
  sub?: string;
  tone?: ArtVariantTone;
}

/** Spatial adjustment pin left on an art proof (`art_review`). */
export interface ArtPin {
  x: number;
  y: number;
  note: string;
}

/** Formula-backed metric row used in `ad_preview` and `compare`. */
export interface MetricSpec {
  label: string;
  value: Formula;
  format?: BlockFormat;
  unit?: string;
}

/** One tone preset inside `channel_draft`. */
export interface ChannelToneItem {
  label: string;
  text: string;
  subject?: string;
}

/** One actionable task extracted from a call (`meeting_actions`). */
export interface MeetingActionItem {
  id: string;
  text: string;
  owner?: string;
  due?: string;
  selected?: boolean;
}

/** One toggleable deliverable inside `scope_builder`. */
export interface ScopeModuleItem {
  id: string;
  title: string;
  desc?: string;
  price: number;
  cost?: number;
  selected?: boolean;
}

/** One side of a `compare` A/B or before/after card. */
export interface CompareSide {
  id?: string;
  badge?: string;
  title: string;
  body?: string;
  tone?: "muted" | "accent";
  metrics?: MetricSpec[];
}

/** One readiness check in `checklist`. */
export interface ChecklistItem {
  id: string;
  text: string;
  owner?: string;
  status?: ChecklistStatus;
  note?: string;
}

/** One swipe-file reference or trend link in `references`. */
export interface ReferenceItem {
  id: string;
  source: string;
  title: string;
  format?: string;
  insight?: string;
  url?: string;
  saved?: boolean;
}

/** One teammate vote summary attached to collaborative `hooks` or `ideas`. */
export interface StudioVoter {
  id: string;
  name: string;
  initials: string;
}

/** Localized UI strings for creative-studio blocks (`copyStudioWords`), shared by Web and Mobile. */
export interface CopyStudioWords {
  all: string;
  selectedCount: (selected: number, total: number) => string;
  developButton: (count: number) => string;
  scheduleButton: string;
  developSay: (items: { format: string; title: string; owner: string }[]) => string;
  scheduleSay: (items: { format: string; title: string; owner: string }[]) => string;
  anglesCount: (count: number) => string;
  recommended: string;
  studioMode: string;
  feedMode: string;
  storyboardMode: string;
  teleprompterMode: string;
  artPrefix: string;
  edit: string;
  doneEditing: string;
  reset: string;
  edited: string;
  editSlideHint: string;
  slideTitleLabel: string;
  slideTextLabel: string;
  slideArtLabel: string;
  moreFold: string;
  hookFitsFold: string;
  hookOverFold: (chars: number) => string;
  copyScript: string;
  editsSummaryPrefix: string;
  slideLabel: (n: number) => string;
  captionEdited: string;
  thesisLabel: string;
  scheduleMode: string;
  feedGridMode: string;
  moveDay: string;
  selectedCountSimple: (count: number) => string;
  scheduleCommitDefault: (count: number) => string;
  scheduleCommitSay: (items: { day: string; format: string; title: string }[]) => string;
  newCoverTag: string;
  publishedTag: string;
  coversHint: string;
  ratio45: string;
  ratio916: string;
  ratio11: string;
  showSafeZone: string;
  hideSafeZone: string;
  safeZoneTop: string;
  safeZoneRight: string;
  safeZoneBottom: string;
  tapPinHint: string;
  clearPins: string;
  noPinsHint: string;
  askRevision: (count: number) => string;
  approveArt: string;
  artReviseSay: (variant: string, pins: ArtPin[]) => string;
  artApproveSay: (variant: string) => string;
  quickPins: string[];
  cutPlay: string;
  cutPause: string;
  burnedCaptionsOn: string;
  burnedCaptionsOff: string;
  sceneOk: string;
  sceneFlag: string;
  flaggedPrefix: string;
  voteCount: (n: number) => string;
  majorityPrefix: (label: string, n: number) => string;
  yourVote: string;
  channelLabels: Record<DraftChannel, string>;
  fromLabel: string;
  toLabel: string;
  draftBadge: string;
  subjectLabel: string;
  attachmentPrefix: string;
  tonePrefix: string;
  approveSend: string;
  channelDraftSay: (channel: DraftChannel, subject: string, text: string) => string;
  decisionsLabel: string;
  createTasksCount: (count: number) => string;
  noTaskSelected: string;
  meetingCommitSay: (items: { text: string; owner: string; due: string }[]) => string;
  subtotalLabel: string;
  includedModules: (count: number) => string;
  optionALabel: string;
  optionBLabel: string;
  chooseOption: (label: string) => string;
  compareChooseSay: (side: string, title: string) => string;
  readyBadge: (done: number, total: number) => string;
  statusDone: string;
  statusPending: string;
  statusBlocked: string;
  nudgePending: (count: number) => string;
  approveLaunch: string;
  checklistReadySay: string;
  checklistNudgeSay: (items: { text: string; owner: string; status: ChecklistStatus }[]) => string;
  saveRef: string;
  savedRef: string;
  savedRefsCount: (count: number) => string;
  applyRefs: (count: number) => string;
  referencesUseSay: (items: { source: string; title: string }[]) => string;
  openLinkLabel: string;
  adSponsored: string;
  adLearnMore: string;
}

const INSTAGRAM_FOLD_CHARS = 125;

/** Where Instagram folds a feed caption behind "… mais" (~125 characters or after the second line). */
export function instagramCaptionFold(text: string): InstagramFold {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  const lines = normalized.split("\n");
  const firstLine = lines[0] ?? "";
  const firstLineLen = firstLine.length;
  if (!normalized) {
    return { preview: "", rest: "", truncated: false, firstLineLen: 0, fitsHook: true };
  }
  let cutAt = normalized.length;
  if (lines.length > 2) {
    const afterSecondLine = `${lines[0]}\n${lines[1]}`.length;
    cutAt = Math.min(cutAt, afterSecondLine);
  }
  if (cutAt > INSTAGRAM_FOLD_CHARS) {
    const slice = normalized.slice(0, INSTAGRAM_FOLD_CHARS);
    const lastSpace = slice.lastIndexOf(" ");
    cutAt = lastSpace > Math.floor(INSTAGRAM_FOLD_CHARS * 0.5) ? lastSpace : INSTAGRAM_FOLD_CHARS;
  }
  const truncated = cutAt < normalized.length;
  const preview = truncated ? normalized.slice(0, cutAt).trimEnd() : normalized;
  const rest = truncated ? normalized.slice(cutAt).trimStart() : "";
  const fitsHook = firstLineLen > 0 ? firstLineLen <= INSTAGRAM_FOLD_CHARS : !truncated;
  return { preview, rest, truncated, firstLineLen, fitsHook };
}

/**
 * Words for CHESS's creative studio blocks in the reader's language (Portuguese or English). Kept free of semicolons
 * and em dashes (`ui-polish` rule 21).
 */
export function copyStudioWords(locale: string): CopyStudioWords {
  const pt = locale.toLowerCase().startsWith("pt");
  const joinIdeas = (items: { format: string; title: string; owner: string }[]) =>
    items.map((x) => `[${x.format}] "${x.title}"${x.owner ? ` (${x.owner})` : ""}`).join(" | ");
  return {
    all: pt ? "Todas" : "All",
    selectedCount: (selected, total) =>
      pt ? `${selected} de ${total} selecionadas` : `${selected} of ${total} selected`,
    developButton: (count) =>
      pt
        ? count === 1
          ? "Desenvolver 1 pauta selecionada"
          : `Desenvolver ${count} pautas selecionadas`
        : count === 1
          ? "Develop 1 selected idea"
          : `Develop ${count} selected ideas`,
    scheduleButton: pt ? "+ Jogar no Cronograma" : "+ Add to Schedule",
    developSay: (items) => {
      const list = joinIdeas(items);
      return pt
        ? items.length === 1
          ? `Desenvolver esta pauta com tese, 3 ganchos, copy completa e direção de arte: ${list}`
          : `Desenvolver estas ${items.length} pautas com tese, 3 ganchos, copy completa e direção de arte: ${list}`
        : items.length === 1
          ? `Develop this idea with thesis, 3 hooks, full copy and art direction: ${list}`
          : `Develop these ${items.length} ideas with thesis, 3 hooks, full copy and art direction: ${list}`;
    },
    scheduleSay: (items) => {
      const list = joinIdeas(items);
      return pt
        ? `Salvar ${items.length === 1 ? "esta pauta" : `estas ${items.length} pautas`} no Cronograma (Gestão, etapa Ideia): ${list}`
        : `Save ${items.length === 1 ? "this idea" : `these ${items.length} ideas`} to the Schedule (Projects, Idea stage): ${list}`;
    },
    anglesCount: (count) => (pt ? `${count} ângulos` : `${count} angles`),
    recommended: pt ? "Recomendado" : "Recommended",
    studioMode: pt ? "Modo Estúdio" : "Studio mode",
    feedMode: pt ? "Preview Feed" : "Feed preview",
    storyboardMode: pt ? "Storyboard" : "Storyboard",
    teleprompterMode: pt ? "Modo Teleprompter" : "Teleprompter",
    artPrefix: pt ? "Arte" : "Art",
    edit: pt ? "Editar" : "Edit",
    doneEditing: pt ? "Concluir" : "Done",
    reset: pt ? "Restaurar" : "Reset",
    edited: pt ? "Editada" : "Edited",
    editSlideHint: pt
      ? "Clique em qualquer lâmina para editar texto ou direção de arte."
      : "Click any slide to edit copy or art direction.",
    slideTitleLabel: pt ? "Título na lâmina" : "Slide headline",
    slideTextLabel: pt ? "Texto de apoio" : "Supporting copy",
    slideArtLabel: pt ? "Direção visual (Rosa)" : "Art direction",
    moreFold: pt ? "… mais" : "… more",
    hookFitsFold: pt ? 'Gancho inteiro visível antes do "… mais"' : 'Full hook visible before "… more"',
    hookOverFold: (chars) =>
      pt
        ? `1ª linha com ${chars} caracteres: parte do gancho fica após "… mais"`
        : `First line is ${chars} chars: part of hook falls after "… more"`,
    copyScript: pt ? "Copiar fala" : "Copy script",
    editsSummaryPrefix: pt ? "Edições aplicadas no bloco" : "Inline block edits",
    slideLabel: (n) => (pt ? `Lâmina ${String(n).padStart(2, "0")}` : `Slide ${String(n).padStart(2, "0")}`),
    captionEdited: pt ? "Legenda editada" : "Caption edited",
    thesisLabel: pt ? "Tese" : "Thesis",
    scheduleMode: pt ? "Grade Semanal" : "Weekly grid",
    feedGridMode: pt ? "Raio-X 3x3" : "3x3 grid",
    moveDay: pt ? "Mover dia" : "Shift day",
    selectedCountSimple: (count) => (pt ? `${count} selecionados` : `${count} selected`),
    scheduleCommitDefault: (count) =>
      pt
        ? count === 1
          ? "Jogar 1 post no Cronograma"
          : `Jogar ${count} posts no Cronograma`
        : count === 1
          ? "Add 1 post to Schedule"
          : `Add ${count} posts to Schedule`,
    scheduleCommitSay: (items) => {
      const list = items.map((x) => `[${x.day}] ${x.format ? `${x.format}: ` : ""}"${x.title}"`).join(" | ");
      return pt ? `Agendar grade da semana no Cronograma: ${list}` : `Schedule weekly lineup in Calendar: ${list}`;
    },
    newCoverTag: pt ? "NOVA" : "NEW",
    publishedTag: pt ? "Publicado" : "Published",
    coversHint: pt
      ? "Toque em uma capa nova para alternar a ordem no topo do feed"
      : "Tap a new cover to cycle top-row order",
    ratio45: "Feed 4:5",
    ratio916: "Reels 9:16",
    ratio11: "1:1",
    showSafeZone: pt ? "Mostrar Safe Zone" : "Show Safe Zone",
    hideSafeZone: pt ? "Ocultar Safe Zone" : "Hide Safe Zone",
    safeZoneTop: pt ? "Topo HUD" : "Top HUD",
    safeZoneRight: pt ? "Botões" : "Actions",
    safeZoneBottom: pt ? "Legenda + barra" : "Caption bar",
    tapPinHint: pt ? "Toque na arte para marcar pinos de ajuste" : "Tap art to drop revision pins",
    clearPins: pt ? "Limpar pinos" : "Clear pins",
    noPinsHint: pt ? "Nenhum pino marcado ainda" : "No pins dropped yet",
    askRevision: (count) => (pt ? `Pedir ajustes (${count})` : `Request fixes (${count})`),
    approveArt: pt ? "Aprovar arte" : "Approve art",
    artReviseSay: (variant, pins) => {
      const list = pins.map((p, i) => `#${i + 1} (${p.x}%, ${p.y}%): ${p.note}`).join(" | ");
      return pt
        ? `Ajustes na arte "${variant}": ${list || "revisar direção visual"}`
        : `Revisions for "${variant}": ${list || "review art direction"}`;
    },
    artApproveSay: (variant) => (pt ? `Arte aprovada na direção "${variant}".` : `Art approved on "${variant}".`),
    quickPins: pt
      ? ["Subir headline 12%", "Escurecer fundo", "Aumentar contraste"]
      : ["Raise headline 12%", "Darken backdrop", "Boost contrast"],
    cutPlay: pt ? "Reproduzir corte" : "Play cut",
    cutPause: pt ? "Pausar" : "Pause",
    burnedCaptionsOn: pt ? "Legenda queimada: ON" : "Burned captions: ON",
    burnedCaptionsOff: pt ? "Legenda queimada: OFF" : "Burned captions: OFF",
    sceneOk: "OK",
    sceneFlag: pt ? "Ajustar" : "Flag",
    flaggedPrefix: pt ? "Ajustes no corte" : "Cut flags",
    voteCount: (n) => (pt ? `${n} voto${n === 1 ? "" : "s"}` : `${n} vote${n === 1 ? "" : "s"}`),
    majorityPrefix: (label, n) => (pt ? `Maioria: ${label} (${n})` : `Majority: ${label} (${n})`),
    yourVote: pt ? "Seu voto" : "Your vote",
    channelLabels: {
      email: "E-mail",
      linkedin: "LinkedIn",
      whatsapp: "WhatsApp",
      instagram: "Instagram",
      slack: "Slack",
    },
    fromLabel: pt ? "De" : "From",
    toLabel: pt ? "Para" : "To",
    draftBadge: pt ? "Rascunho" : "Draft",
    subjectLabel: pt ? "Assunto" : "Subject",
    attachmentPrefix: pt ? "Anexo" : "Attachment",
    tonePrefix: pt ? "Tom" : "Tone",
    approveSend: pt ? "Aprovar e enviar agora" : "Approve and send now",
    channelDraftSay: (channel, subject, text) =>
      pt
        ? `Aprovado envio em ${channel}${subject ? ` [${subject}]` : ""}: ${text}`
        : `Approved ${channel} send${subject ? ` [${subject}]` : ""}: ${text}`,
    decisionsLabel: pt ? "Decisões fechadas" : "Agreed decisions",
    createTasksCount: (count) =>
      pt
        ? count === 1
          ? "Criar 1 tarefa e enviar follow-up"
          : `Criar ${count} tarefas e enviar follow-up`
        : count === 1
          ? "Create 1 task and send follow-up"
          : `Create ${count} tasks and send follow-up`,
    noTaskSelected: pt ? "Marque ao menos 1 ação" : "Select at least 1 action",
    meetingCommitSay: (items) => {
      const list = items.map((x) => `${x.text} (${x.owner || "?"}, ${x.due || "?"})`).join(" | ");
      return pt ? `Criar tarefas no Gestão e enviar follow-up: ${list}` : `Create tasks and send follow-up: ${list}`;
    },
    subtotalLabel: pt ? "Subtotal selecionado" : "Selected subtotal",
    includedModules: (count) =>
      pt
        ? count === 1
          ? "1 módulo incluído"
          : `${count} módulos incluídos`
        : count === 1
          ? "1 module included"
          : `${count} modules included`,
    optionALabel: pt ? "Opção A" : "Option A",
    optionBLabel: pt ? "Opção B" : "Option B",
    chooseOption: (label) => (pt ? `Escolher ${label}` : `Choose ${label}`),
    compareChooseSay: (side, title) =>
      pt ? `Opção escolhida (${side}): "${title}"` : `Chosen option (${side}): "${title}"`,
    readyBadge: (done, total) => (pt ? `${done}/${total} prontos` : `${done}/${total} ready`),
    statusDone: pt ? "Pronto" : "Done",
    statusPending: pt ? "Pendente" : "Pending",
    statusBlocked: pt ? "Travado" : "Blocked",
    nudgePending: (count) =>
      pt ? `Cobrar ${count} pendência${count === 1 ? "" : "s"}` : `Nudge ${count} open item${count === 1 ? "" : "s"}`,
    approveLaunch: pt ? "Liberar publicação" : "Approve launch",
    checklistReadySay: pt
      ? "Checklist 100% pronto. Pode liberar publicação."
      : "Checklist 100% complete. Cleared to launch.",
    checklistNudgeSay: (items) => {
      const list = items.map((x) => `${x.text}${x.owner ? ` (@${x.owner})` : ""} [${x.status}]`).join(" | ");
      return pt ? `Pendências do checklist: ${list}` : `Open checklist items: ${list}`;
    },
    saveRef: pt ? "Guardar" : "Save",
    savedRef: pt ? "Salva" : "Saved",
    savedRefsCount: (count) => (pt ? `${count} salvas` : `${count} saved`),
    applyRefs: (count) => (pt ? `Usar ${count} referências no briefing` : `Use ${count} references in brief`),
    referencesUseSay: (items) => {
      const list = items.map((x) => `[${x.source}] ${x.title}`).join(" | ");
      return pt
        ? `Aplicar estas referências no próximo criativo: ${list}`
        : `Apply these references to the next piece: ${list}`;
    },
    openLinkLabel: pt ? "Abrir" : "Open",
    adSponsored: pt ? "Patrocinado" : "Sponsored",
    adLearnMore: pt ? "Saiba mais" : "Learn more",
  };
}

/** One editing style on a card of video templates: its preview is one of the app's own files, never an address. */
export interface VideoTemplateCard {
  id: string;
  name: string;
  summary?: string;
  aspect: VideoTemplateAspect;
  /** Only `/video-templates/<name>.gif` or `.webp`, served by the web app (`VIDEO_TEMPLATE_PREVIEW`). */
  previewUrl: string;
  tags?: string[];
}

export const VIDEO_TEMPLATE_ASPECTS = ["9:16", "16:9"] as const;
export type VideoTemplateAspect = (typeof VIDEO_TEMPLATE_ASPECTS)[number];
/** A style's id: what the person's answer names back to the agent. */
export const VIDEO_TEMPLATE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/**
 * The only previews a card shows: a file of the app's own folder, so no block reaches another server, runs a script
 * or climbs out of the folder.
 */
export const VIDEO_TEMPLATE_PREVIEW = /^\/video-templates\/[a-z0-9-]+\.(?:gif|webp)$/;

/** One beat of a script: when, what is said or seen, a note on the shot, and the words on screen. */
export interface SceneItem {
  time: string;
  stage?: string;
  text: string;
  note?: string;
  screen?: string;
}

type PartOf<T extends BlockPart["type"]> = Extract<BlockPart, { type: T }>;

export interface StatPart extends PartBase {
  type: "stat";
  label: string;
  value: Formula;
  format?: BlockFormat;
  unit?: string;
  /** A small line under the number; `{name}` works in it. */
  sub?: string;
  /** A formula giving "up" or "down": the small line turns green or red. */
  tone?: string;
}

export interface BlockButton {
  label: string;
  /**
   * An action the server holds for this block under this name (docs/adr/doug-0020-doug-sector-cards.md): the press
   * asks the server to run it, once. Only cards the server makes carry one; `show_block` refuses it.
   */
  act?: string;
  /** A place in the app it opens. */
  open?: BlockOpen;
  /** The main action of its row, drawn as such. */
  primary?: boolean;
  /** A message the person sends to the agent with one press ("Aprovar", "Outra versão"), `{name}` filled in. */
  say?: string;
  /** Values it sets, each a formula read when it is pressed. */
  set?: Record<string, Formula>;
  /** A random pick the server makes for everyone among `options` (a list, or a formula giving one). */
  draw?: { name: string; options: string[] | string };
  when?: string;
}

export interface BlockSend {
  label: string;
  /** What the person sends, `{name}` and `{name:format}` filled in. */
  text: string;
  /** Values that must be filled (or true) first. */
  needs?: string[];
  /** Why the button waits, while it does. */
  hint?: string;
}

export interface BlockSpec {
  /** Fixed data the formulas read: lists, prices, names. */
  data?: Record<string, Value>;
  /** Starting values of the shared state that no input holds (a step, a pick). */
  state?: Record<string, Value>;
  /** Values that follow from the others, in order: each formula reads the ones above it. */
  compute?: Record<string, string>;
  parts: BlockPart[];
  send?: BlockSend;
}

const PART_TYPES = new Set([
  "source",
  "agenda",
  "heading",
  "text",
  "note",
  "list",
  "diagram",
  "slider",
  "choice",
  "field",
  "switch",
  "stat",
  "stats",
  "result",
  "progress",
  "chart",
  "table",
  "more",
  "row",
  "card",
  "actions",
  "tags",
  "hook",
  "hooks",
  "ideas",
  "slides",
  "poster",
  "fields",
  "copy",
  "timeline",
  "video_templates",
  "schedule_grid",
  "art_review",
  "ad_preview",
  "channel_draft",
  "meeting_actions",
  "scope_builder",
  "compare",
  "checklist",
  "references",
]);

export class BlockSpecError extends Error {
  override name = "BlockSpecError";
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A block as the agent sent it, checked and cleaned: every part known, every name valid, every formula parsed and
 * reading only names the block has. Throws `BlockSpecError` saying where (`parts[2].value: …`), for the agent to fix.
 */
export function parseBlockSpec(raw: unknown, { reserveServerState = false } = {}): BlockSpec {
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      throw new BlockSpecError("spec is not valid JSON");
    }
  }
  if (!isObject(raw)) throw new BlockSpecError("spec must be an object with parts");
  const c = new Checker(reserveServerState);
  return c.spec(raw);
}

/** Collects names and formulas while it cleans a spec, then checks every formula reads only known names. */
class Checker {
  private parts = 0;
  private diagramBytes = 0;
  private diagramNames = new Set<string>();
  /** Whether a button holds a server action: its block keeps `ACTED_STATE`. */
  acts = false;
  private inputs = new Map<string, string>();
  private science = false;
  private solid = false;
  private implicit = new Set<string>();
  private formulas: { at: string; expr: Expr; extra?: ReadonlySet<string> }[] = [];

  constructor(private readonly reserveServerState: boolean) {}

  spec(raw: Record<string, unknown>): BlockSpec {
    const out: BlockSpec = { parts: [] };
    const data = this.values(raw.data, "data");
    const state = this.values(raw.state, "state");
    if (JSON.stringify({ data, state }).length > BLOCK_LIMITS.dataBytes) throw new BlockSpecError("data is too large");
    if (data) out.data = data;
    if (state) out.state = state;
    const declared = new Set<string>();
    const declare = (name: string, at: string) => {
      if (declared.has(name)) throw new BlockSpecError(`${at}: the name "${name}" is used twice`);
      declared.add(name);
    };
    for (const k of Object.keys(data ?? {})) declare(k, "data");
    for (const k of Object.keys(state ?? {})) declare(k, "state");
    if (!Array.isArray(raw.parts) || raw.parts.length === 0) throw new BlockSpecError("parts must be a list of parts");
    out.parts = this.partList(raw.parts, "parts", 1);
    for (const [name, at] of this.inputs) {
      if (declared.has(name)) throw new BlockSpecError(`${at}: the name "${name}" is used twice`);
      declared.add(name);
    }
    if (this.acts) {
      if (declared.has(ACTED_STATE)) throw new BlockSpecError(`"${ACTED_STATE}" is the server's name`);
      declared.add(ACTED_STATE);
    }
    for (const name of this.implicit) {
      // A button or a card sets state; fixed data never changes.
      if (data && Object.hasOwn(data, name))
        throw new BlockSpecError(`"${name}" is in data, which no button or card can set`);
      declared.add(name);
    }
    // Names a formula may read: everything above, then each computed value once it is computed.
    const known = new Set(declared);
    if (raw.compute !== undefined) {
      if (!isObject(raw.compute)) throw new BlockSpecError("compute must be an object of name: formula");
      const entries = Object.entries(raw.compute);
      if (entries.length > BLOCK_LIMITS.compute) throw new BlockSpecError("compute has too many values");
      const compute: Record<string, string> = {};
      for (const [name, f] of entries) {
        const at = `compute.${name}`;
        this.writableName(name, at);
        if (declared.has(name)) throw new BlockSpecError(`${at}: the name "${name}" is used twice`);
        const src = typeof f === "number" || typeof f === "boolean" ? String(f) : f;
        if (typeof src !== "string") throw new BlockSpecError(`${at}: must be a formula`);
        const expr = this.parse(src, at);
        this.reads(expr, known, at);
        compute[name] = src;
        declared.add(name);
        known.add(name);
      }
      out.compute = compute;
    }
    if (raw.send !== undefined) out.send = this.send(raw.send);
    for (const f of this.formulas) this.reads(f.expr, f.extra ? new Set([...known, ...f.extra]) : known, f.at);
    return out;
  }

  private values(v: unknown, at: string): Record<string, Value> | undefined {
    if (v === undefined || v === null) return undefined;
    if (!isObject(v)) throw new BlockSpecError(`${at} must be an object of name: value`);
    for (const k of Object.keys(v)) this.writableName(k, at);
    return JSON.parse(JSON.stringify(v)) as Record<string, Value>;
  }

  private parse(src: string, at: string): Expr {
    try {
      return parseExpr(src);
    } catch (e) {
      throw new BlockSpecError(`${at}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private reads(expr: Expr, known: ReadonlySet<string>, at: string) {
    for (const name of namesIn(expr)) {
      if (!known.has(name)) throw new BlockSpecError(`${at}: there is no value "${name}"`);
    }
  }

  /** A formula to check once every name is known. */
  private formula(v: unknown, at: string, extra?: ReadonlySet<string>): Formula {
    if (typeof v === "number" || typeof v === "boolean") return v;
    if (typeof v !== "string" || !v.trim()) throw new BlockSpecError(`${at}: must be a formula or a number`);
    this.formulas.push({ at, expr: this.parse(v, at), ...(extra ? { extra } : {}) });
    return v;
  }

  private text(v: unknown, at: string, max: number = BLOCK_LIMITS.label, required = true): string {
    if (v === undefined || v === null || v === "") {
      if (required) throw new BlockSpecError(`${at} is missing`);
      return "";
    }
    if (typeof v !== "string" && typeof v !== "number") throw new BlockSpecError(`${at} must be text`);
    const s = String(v);
    if (s.length > max) throw new BlockSpecError(`${at} is too long`);
    return s;
  }

  /** Text with `{name}` in it: each name must exist. */
  private filled(v: unknown, at: string, max: number, required = true): string {
    const s = this.text(v, at, max, required);
    for (const m of s.matchAll(FILL)) this.formulas.push({ at, expr: { t: "name", name: m[1] as string } });
    return s;
  }

  private name(v: unknown, at: string): string {
    if (typeof v !== "string" || !BLOCK_NAME.test(v))
      throw new BlockSpecError(`${at}: needs a name (letters, digits, _)`);
    return v;
  }

  private optionalInput(v: unknown, at: string, partAt: string): string | undefined {
    if (v === undefined || v === null || v === "") return undefined;
    const name = this.name(v, at);
    this.input(name, partAt);
    return name;
  }

  private writableName(name: string, at: string) {
    if (!BLOCK_NAME.test(name)) throw new BlockSpecError(`${at}: "${name}" is not a valid name`);
    if (
      this.reserveServerState &&
      (name === ACTED_STATE || name === PIPELINE_STATE || name.startsWith(DIAGRAM_STATE_PREFIX))
    ) {
      throw new BlockSpecError(`${at}: "${name}" is the server's name`);
    }
  }

  private input(name: string, at: string) {
    this.writableName(name, at);
    if (this.inputs.has(name)) throw new BlockSpecError(`${at}: the name "${name}" is used twice`);
    this.inputs.set(name, at);
  }

  private format(v: unknown, at: string): BlockFormat | undefined {
    if (v === undefined || v === null || v === "") return undefined;
    if (!BLOCK_FORMATS.includes(v as BlockFormat)) {
      throw new BlockSpecError(`${at}: format is one of ${BLOCK_FORMATS.join(", ")}`);
    }
    return v as BlockFormat;
  }

  private number(v: unknown, at: string): number {
    if (typeof v !== "number" || !Number.isFinite(v)) throw new BlockSpecError(`${at} must be a number`);
    return v;
  }

  private partList(raw: unknown, at: string, depth: number): BlockPart[] {
    if (!Array.isArray(raw)) throw new BlockSpecError(`${at} must be a list of parts`);
    if (depth > BLOCK_LIMITS.depth) throw new BlockSpecError(`${at}: parts are nested too deep`);
    return raw.map((p, i) => this.part(p, `${at}[${i}]`, depth));
  }

  private part(raw: unknown, at: string, depth: number): BlockPart {
    if (++this.parts > BLOCK_LIMITS.parts) throw new BlockSpecError("this block has too many parts");
    if (!isObject(raw)) throw new BlockSpecError(`${at} must be an object with a type`);
    if (typeof raw.type !== "string" || !PART_TYPES.has(raw.type)) {
      throw new BlockSpecError(`${at}: type "${String(raw.type)}" is not a part (${[...PART_TYPES].join(", ")})`);
    }
    const type = raw.type as BlockPart["type"];
    const base: PartBase = {};
    if (raw.when !== undefined) {
      if (typeof raw.when !== "string") throw new BlockSpecError(`${at}.when must be a formula`);
      this.formula(raw.when, `${at}.when`);
      base.when = raw.when;
    }
    const L = BLOCK_LIMITS;
    switch (type) {
      case "heading":
      case "text":
        return { ...base, type, text: this.filled(raw.text, `${at}.text`, L.text) };
      case "note": {
        if (raw.solid !== undefined) {
          if (this.solid || raw.science !== undefined)
            throw new BlockSpecError(`${at}: only one solid per block and one extension per note`);
          this.solid = true;
          try {
            const solid = parseSolid(raw.solid);
            return { ...base, type, text: solidFallback(solid), solid };
          } catch (error) {
            throw new BlockSpecError(`${at}.solid: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (raw.science === undefined) return { ...base, type, text: this.filled(raw.text, `${at}.text`, L.text) };
        if (this.science) throw new BlockSpecError(`${at}: only one science note per block`);
        this.science = true;
        try {
          const science = parseScience(raw.science);
          return { ...base, type, text: scienceFallback(science).slice(0, L.text), science };
        } catch (error) {
          throw new BlockSpecError(`${at}.science: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      case "diagram": {
        const invalid = (reason: string): never => {
          throw new BlockSpecError(reason);
        };
        const diagram = parseDiagram(raw, at, invalid);
        if (this.diagramNames.has(diagram.name)) invalid(`${at}.name: duplicate diagram`);
        this.diagramNames.add(diagram.name);
        this.diagramBytes += diagramBytes(diagram);
        if (this.diagramBytes > DIAGRAM_LIMITS.partsBytes) invalid("diagrams in this block are too large");
        return { ...base, type, ...diagram };
      }
      case "list": {
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.items)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.items} lines`);
        return { ...base, type, items: raw.items.map((x, i) => this.filled(x, `${at}.items[${i}]`, L.text)) };
      }
      case "slider": {
        const name = this.name(raw.name, `${at}.name`);
        this.input(name, at);
        const min = this.number(raw.min, `${at}.min`);
        const max = this.number(raw.max, `${at}.max`);
        if (max <= min) throw new BlockSpecError(`${at}: max must be more than min`);
        const step = raw.step === undefined ? undefined : this.number(raw.step, `${at}.step`);
        if (step !== undefined && step <= 0) throw new BlockSpecError(`${at}.step must be more than 0`);
        const value = raw.value === undefined ? undefined : this.number(raw.value, `${at}.value`);
        return {
          ...base,
          type,
          name,
          label: this.text(raw.label, `${at}.label`),
          min,
          max,
          ...(step !== undefined ? { step } : {}),
          ...(value !== undefined ? { value } : {}),
          ...this.formatAndUnit(raw, at),
        };
      }
      case "choice": {
        const name = this.name(raw.name, `${at}.name`);
        this.input(name, at);
        const options = this.options(raw.options, `${at}.options`);
        let value: string | null | undefined;
        if (raw.value === null || raw.value === "") value = null;
        else if (raw.value !== undefined) {
          value = String(raw.value);
          if (!options.includes(value)) throw new BlockSpecError(`${at}.value must be one of the options`);
        }
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        return { ...base, type, name, ...(label ? { label } : {}), options, ...(value !== undefined ? { value } : {}) };
      }
      case "field": {
        const name = this.name(raw.name, `${at}.name`);
        this.input(name, at);
        const input = raw.input ?? "text";
        if (!["text", "number", "date", "textarea"].includes(input as string))
          throw new BlockSpecError(`${at}.input is text, number, date or textarea`);
        const placeholder = this.text(raw.placeholder, `${at}.placeholder`, L.label, false);
        const value =
          raw.value === undefined || raw.value === null
            ? undefined
            : typeof raw.value === "number"
              ? raw.value
              : this.text(raw.value, `${at}.value`, L.text);
        return {
          ...base,
          type,
          name,
          label: this.text(raw.label, `${at}.label`),
          input: input as "text" | "number" | "date" | "textarea",
          ...(placeholder ? { placeholder } : {}),
          ...(value !== undefined ? { value } : {}),
        };
      }
      case "switch": {
        const name = this.name(raw.name, `${at}.name`);
        this.input(name, at);
        return { ...base, type, name, label: this.text(raw.label, `${at}.label`), value: raw.value === true };
      }
      case "stat":
        return { ...base, ...this.stat(raw, at) };
      case "stats": {
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > 6)
          throw new BlockSpecError(`${at}.items must list 1 to 6 stats`);
        return {
          ...base,
          type,
          items: raw.items.map((x, i) => {
            if (!isObject(x)) throw new BlockSpecError(`${at}.items[${i}] must be a stat`);
            return this.stat(x, `${at}.items[${i}]`);
          }),
        };
      }
      case "result":
        return {
          ...base,
          type,
          label: this.text(raw.label, `${at}.label`),
          value: this.formula(raw.value, `${at}.value`),
          ...this.formatAndUnit(raw, at),
        };
      case "progress": {
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        return {
          ...base,
          type,
          ...(label ? { label } : {}),
          value: this.formula(raw.value, `${at}.value`),
          ...(raw.max !== undefined ? { max: this.formula(raw.max, `${at}.max`) } : {}),
          ...this.formatAndUnit(raw, at),
        };
      }
      case "chart": {
        const chart = raw.chart ?? "bar";
        if (chart !== "bar" && chart !== "line" && chart !== "pie")
          throw new BlockSpecError(`${at}.chart is bar, line or pie`);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        const unit = this.text(raw.unit, `${at}.unit`, 8, false);
        const out: PartOf<"chart"> = {
          ...base,
          type,
          chart: chart as "bar" | "line" | "pie",
          ...(label ? { label } : {}),
          ...(unit ? { unit } : {}),
        };
        if (typeof raw.data === "string") {
          this.formula(raw.data, `${at}.data`);
          return { ...out, data: raw.data };
        }
        if (!Array.isArray(raw.items) || raw.items.length < 1 || raw.items.length > L.chartPoints)
          throw new BlockSpecError(`${at} needs data (a formula) or 1 to ${L.chartPoints} items`);
        return {
          ...out,
          items: raw.items.map((x, i) => {
            if (!isObject(x)) throw new BlockSpecError(`${at}.items[${i}] must be {label, value}`);
            return {
              label: this.text(x.label, `${at}.items[${i}].label`),
              value: this.formula(x.value, `${at}.items[${i}].value`),
            };
          }),
        };
      }
      case "table": {
        if (!Array.isArray(raw.columns) || raw.columns.length === 0 || raw.columns.length > L.columns)
          throw new BlockSpecError(`${at}.columns must list 1 to ${L.columns} columns`);
        const columns = raw.columns.map((x, i) => {
          if (!isObject(x)) throw new BlockSpecError(`${at}.columns[${i}] must be {label, key}`);
          const format = this.format(x.format, `${at}.columns[${i}]`);
          return {
            label: this.text(x.label, `${at}.columns[${i}].label`),
            key: this.text(x.key, `${at}.columns[${i}].key`, 64),
            ...(format ? { format } : {}),
          };
        });
        let rows: string | Record<string, Value>[];
        if (typeof raw.rows === "string") {
          this.formula(raw.rows, `${at}.rows`);
          rows = raw.rows;
        } else if (Array.isArray(raw.rows) && raw.rows.length <= L.rows && raw.rows.every(isObject)) {
          rows = JSON.parse(JSON.stringify(raw.rows)) as Record<string, Value>[];
        } else throw new BlockSpecError(`${at}.rows must be a formula or up to ${L.rows} records`);
        return { ...base, type, columns, rows };
      }
      case "more": {
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        return {
          ...base,
          type,
          ...(label ? { label } : {}),
          parts: this.partList(raw.parts, `${at}.parts`, depth + 1),
        };
      }
      case "row":
        return { ...base, type, parts: this.partList(raw.parts, `${at}.parts`, depth + 1) };
      case "card": {
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        const sub = this.text(raw.sub, `${at}.sub`, L.label, false);
        const out: PartOf<"card"> = { ...base, type, ...(label ? { label } : {}), ...(sub ? { sub } : {}) };
        if (raw.name !== undefined) {
          out.name = this.name(raw.name, `${at}.name`);
          this.writableName(out.name, `${at}.name`);
          out.value = this.text(raw.value, `${at}.value`);
          this.implicit.add(out.name);
        }
        if (raw.selected === true) out.selected = true;
        if (raw.parts !== undefined) out.parts = this.partList(raw.parts, `${at}.parts`, depth + 1);
        return out;
      }
      case "actions": {
        if (!Array.isArray(raw.buttons) || raw.buttons.length === 0 || raw.buttons.length > L.buttons)
          throw new BlockSpecError(`${at}.buttons must list 1 to ${L.buttons} buttons`);
        const align = raw.align ?? "end";
        if (align !== "end" && align !== "center" && align !== "start")
          throw new BlockSpecError(`${at}.align is end, center or start`);
        return {
          ...base,
          type,
          align: align as "end" | "center" | "start",
          buttons: raw.buttons.map((b, i) => this.button(b, `${at}.buttons[${i}]`)),
        };
      }
      case "tags":
        return { ...base, type, items: this.lines(raw.items, `${at}.items`, L.tags, 40) };
      case "hook": {
        const text = this.filled(raw.text, `${at}.text`, 400);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        const mark = this.mark(raw.mark, text, `${at}.mark`);
        return { ...base, type, text, ...(label ? { label } : {}), ...(mark ? { mark } : {}) };
      }
      case "hooks": {
        const name = this.name(raw.name, `${at}.name`);
        this.input(name, at);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        if (raw.collaborative !== undefined && typeof raw.collaborative !== "boolean")
          throw new BlockSpecError(`${at}.collaborative must be true or false`);
        if (!Array.isArray(raw.items) || raw.items.length < 2 || raw.items.length > L.hooks)
          throw new BlockSpecError(`${at}.items must list 2 to ${L.hooks} hooks`);
        const seen = new Set<string>();
        const items = raw.items.map((x, i) => {
          const where = `${at}.items[${i}]`;
          if (!isObject(x)) throw new BlockSpecError(`${where} must be {angle, text}`);
          const angle = this.text(x.angle, `${where}.angle`, 48).trim();
          if (!angle) throw new BlockSpecError(`${where}.angle is missing`);
          const text = this.text(x.text, `${where}.text`, 240).trim();
          if (!text) throw new BlockSpecError(`${where}.text is missing`);
          if (seen.has(text)) throw new BlockSpecError(`${at}: hook options must differ`);
          seen.add(text);
          if (x.recommended !== undefined && typeof x.recommended !== "boolean")
            throw new BlockSpecError(`${where}.recommended must be true or false`);
          return { angle, text, ...(x.recommended === true ? { recommended: true } : {}) };
        });
        return {
          ...base,
          type,
          name,
          ...(label ? { label } : {}),
          ...(raw.collaborative === true ? { collaborative: true } : {}),
          items,
        };
      }
      case "ideas": {
        const name = this.optionalInput(raw.name, `${at}.name`, at);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        const note = this.filled(raw.note, `${at}.note`, 240, false);
        if (raw.collaborative !== undefined && typeof raw.collaborative !== "boolean")
          throw new BlockSpecError(`${at}.collaborative must be true or false`);
        if (raw.actions !== undefined && typeof raw.actions !== "boolean")
          throw new BlockSpecError(`${at}.actions must be true or false`);
        const developLabel = this.text(raw.developLabel, `${at}.developLabel`, 60, false);
        let scheduleLabel: string | false | undefined;
        if (raw.scheduleLabel === false) scheduleLabel = false;
        else if (raw.scheduleLabel !== undefined && raw.scheduleLabel !== null && raw.scheduleLabel !== "")
          scheduleLabel = this.text(raw.scheduleLabel, `${at}.scheduleLabel`, 60);
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.ideas)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.ideas} ideas`);
        const ids = new Set<string>();
        const items = raw.items.map((x, i) => {
          const where = `${at}.items[${i}]`;
          if (!isObject(x)) throw new BlockSpecError(`${where} must be {id, format, title}`);
          const id = this.uniqueId(x.id, `${where}.id`, ids);
          const format = this.text(x.format, `${where}.format`, 60).trim();
          if (!format) throw new BlockSpecError(`${where}.format is missing`);
          const funnel = this.text(x.funnel, `${where}.funnel`, 32, false);
          const thesis = this.filled(x.thesis, `${where}.thesis`, 400, false);
          const signal = this.filled(x.signal, `${where}.signal`, 120, false);
          const owner = this.text(x.owner, `${where}.owner`, 40, false);
          if (x.selected !== undefined && typeof x.selected !== "boolean")
            throw new BlockSpecError(`${where}.selected must be true or false`);
          return {
            id,
            format,
            ...(funnel ? { funnel } : {}),
            title: this.filled(x.title, `${where}.title`, 200),
            ...(thesis ? { thesis } : {}),
            ...(signal ? { signal } : {}),
            ...(owner ? { owner } : {}),
            ...(x.selected !== undefined ? { selected: x.selected } : {}),
          };
        });
        return {
          ...base,
          type,
          ...(name ? { name } : {}),
          ...(label ? { label } : {}),
          ...(note ? { note } : {}),
          ...(raw.collaborative === true ? { collaborative: true } : {}),
          ...(raw.actions !== undefined ? { actions: raw.actions } : {}),
          ...(developLabel ? { developLabel } : {}),
          ...(scheduleLabel !== undefined ? { scheduleLabel } : {}),
          items,
        };
      }
      case "slides": {
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.slides)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.slides} slides`);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        if (raw.editable !== undefined && typeof raw.editable !== "boolean")
          throw new BlockSpecError(`${at}.editable must be true or false`);
        if (raw.preview !== undefined && raw.preview !== null && raw.preview !== "" && raw.preview !== "instagram")
          throw new BlockSpecError(`${at}.preview must be instagram`);
        const account = this.text(raw.account, `${at}.account`, 60, false);
        const name = this.optionalInput(raw.name, `${at}.name`, at);
        return {
          ...base,
          type,
          ...(label ? { label } : {}),
          ...(raw.editable === true ? { editable: true } : {}),
          ...(raw.preview === "instagram" ? { preview: "instagram" as const } : {}),
          ...(account ? { account } : {}),
          ...(name ? { name } : {}),
          items: raw.items.map((x, i) => {
            const where = `${at}.items[${i}]`;
            if (!isObject(x)) throw new BlockSpecError(`${where} must be {title, text, tag}`);
            const tag = this.text(x.tag, `${where}.tag`, 24, false);
            const text = this.filled(x.text, `${where}.text`, 400, false);
            const art = this.filled(x.art, `${where}.art`, 240, false);
            return {
              ...(tag ? { tag } : {}),
              title: this.filled(x.title, `${where}.title`, 200),
              ...(text ? { text } : {}),
              ...(art ? { art } : {}),
            };
          }),
        };
      }
      case "poster": {
        const title = this.filled(raw.title, `${at}.title`, 200);
        const eyebrow = this.text(raw.eyebrow, `${at}.eyebrow`, 60, false);
        const sub = this.filled(raw.sub, `${at}.sub`, 200, false);
        const button = this.text(raw.button, `${at}.button`, 40, false);
        const art = this.filled(raw.art, `${at}.art`, 240, false);
        const mark = this.mark(raw.mark, title, `${at}.mark`);
        return {
          ...base,
          type,
          title,
          ...(eyebrow ? { eyebrow } : {}),
          ...(mark ? { mark } : {}),
          ...(sub ? { sub } : {}),
          ...(button ? { button } : {}),
          ...(art ? { art } : {}),
        };
      }
      case "fields": {
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.fields)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.fields} {label, value}`);
        return {
          ...base,
          type,
          items: raw.items.map((x, i) => {
            if (!isObject(x)) throw new BlockSpecError(`${at}.items[${i}] must be {label, value}`);
            return {
              label: this.text(x.label, `${at}.items[${i}].label`, 60),
              value: this.filled(x.value, `${at}.items[${i}].value`, L.text),
            };
          }),
        };
      }
      case "copy": {
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        if (raw.editable !== undefined && typeof raw.editable !== "boolean")
          throw new BlockSpecError(`${at}.editable must be true or false`);
        if (raw.preview !== undefined && raw.preview !== null && raw.preview !== "" && raw.preview !== "instagram")
          throw new BlockSpecError(`${at}.preview must be instagram`);
        const name = this.optionalInput(raw.name, `${at}.name`, at);
        return {
          ...base,
          type,
          ...(label ? { label } : {}),
          ...(raw.editable === true ? { editable: true } : {}),
          ...(raw.preview === "instagram" ? { preview: "instagram" as const } : {}),
          ...(name ? { name } : {}),
          text: this.filled(raw.text, `${at}.text`, 2200),
        };
      }
      case "source": {
        if (!SOURCE_SERVICES.includes(raw.service as SourceService))
          throw new BlockSpecError(`${at}.service is one of ${SOURCE_SERVICES.join(", ")}`);
        const count = this.text(raw.count, `${at}.count`, 24, false);
        return {
          ...base,
          type,
          service: raw.service as SourceService,
          title: this.text(raw.title, `${at}.title`),
          ...(count ? { count } : {}),
        };
      }
      case "agenda": {
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.events)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.events} events`);
        const note = this.text(raw.note, `${at}.note`, 200, false);
        let link: { label: string; open: BlockOpen } | undefined;
        if (raw.link !== undefined) {
          if (!isObject(raw.link)) throw new BlockSpecError(`${at}.link must be {label, open}`);
          link = {
            label: this.text(raw.link.label, `${at}.link.label`, 40),
            open: this.open(raw.link.open, `${at}.link.open`),
          };
        }
        return {
          ...base,
          type,
          items: raw.items.map((x, i) => {
            const where = `${at}.items[${i}]`;
            if (!isObject(x)) throw new BlockSpecError(`${where} must be {time, title, sub, tone}`);
            const sub = this.text(x.sub, `${where}.sub`, L.label, false);
            if (x.tone !== undefined && !AGENDA_TONES.includes(x.tone as AgendaTone))
              throw new BlockSpecError(`${where}.tone is one of ${AGENDA_TONES.join(", ")}`);
            return {
              time: this.text(x.time, `${where}.time`, 16),
              title: this.text(x.title, `${where}.title`, 200),
              ...(sub ? { sub } : {}),
              ...(x.tone ? { tone: x.tone as AgendaTone } : {}),
            };
          }),
          ...(note ? { note } : {}),
          ...(link ? { link } : {}),
        };
      }
      case "timeline": {
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.scenes)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.scenes} beats`);
        const name = this.optionalInput(raw.name, `${at}.name`, at);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        const pace = this.text(raw.pace, `${at}.pace`, 40, false);
        const style = this.filled(raw.style, `${at}.style`, 200, false);
        if (raw.teleprompter !== undefined && typeof raw.teleprompter !== "boolean")
          throw new BlockSpecError(`${at}.teleprompter must be true or false`);
        if (raw.reviewable !== undefined && typeof raw.reviewable !== "boolean")
          throw new BlockSpecError(`${at}.reviewable must be true or false`);
        const durationSec =
          raw.durationSec === undefined ? undefined : this.number(raw.durationSec, `${at}.durationSec`);
        if (durationSec !== undefined && (durationSec <= 0 || durationSec > 3600))
          throw new BlockSpecError(`${at}.durationSec must be between 1 and 3600`);
        const previewUrl = this.httpsUrl(raw.previewUrl, `${at}.previewUrl`, false);
        return {
          ...base,
          type,
          ...(name ? { name } : {}),
          ...(label ? { label } : {}),
          ...(pace ? { pace } : {}),
          ...(style ? { style } : {}),
          ...(raw.teleprompter !== undefined ? { teleprompter: raw.teleprompter } : {}),
          ...(raw.reviewable === true ? { reviewable: true } : {}),
          ...(durationSec !== undefined ? { durationSec } : {}),
          ...(previewUrl ? { previewUrl } : {}),
          items: raw.items.map((x, i) => {
            const where = `${at}.items[${i}]`;
            if (!isObject(x)) throw new BlockSpecError(`${where} must be {time, text, note, screen}`);
            const stage = this.text(x.stage, `${where}.stage`, 32, false);
            const note = this.filled(x.note, `${where}.note`, 200, false);
            const screen = this.filled(x.screen, `${where}.screen`, 120, false);
            return {
              time: this.text(x.time, `${where}.time`, 16),
              ...(stage ? { stage } : {}),
              text: this.filled(x.text, `${where}.text`, 600),
              ...(note ? { note } : {}),
              ...(screen ? { screen } : {}),
            };
          }),
        };
      }
      case "schedule_grid": {
        const name = this.optionalInput(raw.name, `${at}.name`, at);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        const account = this.text(raw.account, `${at}.account`, 60, false);
        const days = raw.days === undefined ? undefined : this.lines(raw.days, `${at}.days`, L.scheduleDays, 24);
        let published: { title: string; format?: string; tone?: string }[] | undefined;
        if (raw.published !== undefined) {
          if (!Array.isArray(raw.published) || raw.published.length > 6)
            throw new BlockSpecError(`${at}.published must list up to 6 posts`);
          published = raw.published.map((x, i) => {
            const where = `${at}.published[${i}]`;
            if (!isObject(x)) throw new BlockSpecError(`${where} must be {title}`);
            const format = this.text(x.format, `${where}.format`, 40, false);
            const tone = this.text(x.tone, `${where}.tone`, 24, false);
            return {
              title: this.text(x.title, `${where}.title`, 120),
              ...(format ? { format } : {}),
              ...(tone ? { tone } : {}),
            };
          });
        }
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.scheduleItems)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.scheduleItems} posts`);
        const ids = new Set<string>();
        const items: ScheduleGridItem[] = raw.items.map((x, i) => {
          const where = `${at}.items[${i}]`;
          if (!isObject(x)) throw new BlockSpecError(`${where} must be {id, day, title}`);
          const id = this.uniqueId(x.id, `${where}.id`, ids);
          const format = this.text(x.format, `${where}.format`, 48, false);
          const funnel = this.text(x.funnel, `${where}.funnel`, 24, false);
          const owner = this.text(x.owner, `${where}.owner`, 40, false);
          if (x.selected !== undefined && typeof x.selected !== "boolean")
            throw new BlockSpecError(`${where}.selected must be true or false`);
          return {
            id,
            day: this.text(x.day, `${where}.day`, 24),
            title: this.filled(x.title, `${where}.title`, 180),
            ...(format ? { format } : {}),
            ...(funnel ? { funnel } : {}),
            ...(owner ? { owner } : {}),
            ...(x.selected !== undefined ? { selected: x.selected } : {}),
          };
        });
        const commitLabel = this.text(raw.commitLabel, `${at}.commitLabel`, 60, false);
        const commitSay = this.filled(raw.commitSay, `${at}.commitSay`, L.sendChars, false);
        return {
          ...base,
          type,
          ...(name ? { name } : {}),
          ...(label ? { label } : {}),
          ...(account ? { account } : {}),
          ...(days ? { days } : {}),
          ...(published ? { published } : {}),
          items,
          ...(commitLabel ? { commitLabel } : {}),
          ...(commitSay ? { commitSay } : {}),
        };
      }
      case "art_review": {
        const name = this.optionalInput(raw.name, `${at}.name`, at);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        const account = this.text(raw.account, `${at}.account`, 60, false);
        let ratio: ArtAspectRatio | undefined;
        if (raw.ratio !== undefined) {
          if (!ART_RATIOS.includes(raw.ratio as ArtAspectRatio))
            throw new BlockSpecError(`${at}.ratio is one of ${ART_RATIOS.join(", ")}`);
          ratio = raw.ratio as ArtAspectRatio;
        }
        if (raw.safeZone !== undefined && typeof raw.safeZone !== "boolean")
          throw new BlockSpecError(`${at}.safeZone must be true or false`);
        if (!Array.isArray(raw.variants) || raw.variants.length === 0 || raw.variants.length > L.artVariants)
          throw new BlockSpecError(`${at}.variants must list 1 to ${L.artVariants} options`);
        const ids = new Set<string>();
        const variants: ArtVariantItem[] = raw.variants.map((x, i) => {
          const where = `${at}.variants[${i}]`;
          if (!isObject(x)) throw new BlockSpecError(`${where} must be {id, label}`);
          const id = this.uniqueId(x.id, `${where}.id`, ids);
          const image = this.httpsUrl(x.image, `${where}.image`, false);
          const eyebrow = this.text(x.eyebrow, `${where}.eyebrow`, 48, false);
          const title = this.filled(x.title, `${where}.title`, 180, false);
          const sub = this.filled(x.sub, `${where}.sub`, 240, false);
          let tone: ArtVariantTone | undefined;
          if (x.tone !== undefined) {
            if (!ART_TONES.includes(x.tone as ArtVariantTone))
              throw new BlockSpecError(`${where}.tone is one of ${ART_TONES.join(", ")}`);
            tone = x.tone as ArtVariantTone;
          }
          return {
            id,
            label: this.text(x.label, `${where}.label`, 48),
            ...(image ? { image } : {}),
            ...(eyebrow ? { eyebrow } : {}),
            ...(title ? { title } : {}),
            ...(sub ? { sub } : {}),
            ...(tone ? { tone } : {}),
          };
        });
        const approveLabel = this.text(raw.approveLabel, `${at}.approveLabel`, 48, false);
        const approveSay = this.filled(raw.approveSay, `${at}.approveSay`, L.sendChars, false);
        const reviseLabel = this.text(raw.reviseLabel, `${at}.reviseLabel`, 48, false);
        const reviseSay = this.filled(raw.reviseSay, `${at}.reviseSay`, L.sendChars, false);
        return {
          ...base,
          type,
          ...(name ? { name } : {}),
          ...(label ? { label } : {}),
          ...(account ? { account } : {}),
          ...(ratio ? { ratio } : {}),
          ...(raw.safeZone !== undefined ? { safeZone: raw.safeZone } : {}),
          variants,
          ...(approveLabel ? { approveLabel } : {}),
          ...(approveSay ? { approveSay } : {}),
          ...(reviseLabel ? { reviseLabel } : {}),
          ...(reviseSay ? { reviseSay } : {}),
        };
      }
      case "ad_preview": {
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        let platform: AdPlatform | undefined;
        if (raw.platform !== undefined) {
          if (!AD_PLATFORMS.includes(raw.platform as AdPlatform))
            throw new BlockSpecError(`${at}.platform is one of ${AD_PLATFORMS.join(", ")}`);
          platform = raw.platform as AdPlatform;
        }
        const account = this.text(raw.account, `${at}.account`, 60);
        const badge = this.text(raw.badge, `${at}.badge`, 32, false);
        const headline = this.filled(raw.headline, `${at}.headline`, 200);
        const body = this.filled(raw.body, `${at}.body`, 400, false);
        const cta = this.filled(raw.cta, `${at}.cta`, 40, false);
        const format = this.filled(raw.format, `${at}.format`, 40, false);
        const art = this.filled(raw.art, `${at}.art`, 240, false);
        const metrics = this.metricList(raw.metrics, `${at}.metrics`);
        return {
          ...base,
          type,
          ...(label ? { label } : {}),
          ...(platform ? { platform } : {}),
          account,
          ...(badge ? { badge } : {}),
          headline,
          ...(body ? { body } : {}),
          ...(cta ? { cta } : {}),
          ...(format ? { format } : {}),
          ...(art ? { art } : {}),
          ...(metrics ? { metrics } : {}),
        };
      }
      case "channel_draft": {
        const name = this.optionalInput(raw.name, `${at}.name`, at);
        if (!DRAFT_CHANNELS.includes(raw.channel as DraftChannel))
          throw new BlockSpecError(`${at}.channel is one of ${DRAFT_CHANNELS.join(", ")}`);
        const from = this.text(raw.from, `${at}.from`, 120, false);
        const to = this.text(raw.to, `${at}.to`, 120, false);
        const subject = this.filled(raw.subject, `${at}.subject`, 180, false);
        const attachment = this.text(raw.attachment, `${at}.attachment`, 80, false);
        let tones: ChannelToneItem[] | undefined;
        if (raw.tones !== undefined) {
          if (!Array.isArray(raw.tones) || raw.tones.length === 0 || raw.tones.length > L.tones)
            throw new BlockSpecError(`${at}.tones must list 1 to ${L.tones} options`);
          tones = raw.tones.map((x, i) => {
            const where = `${at}.tones[${i}]`;
            if (!isObject(x)) throw new BlockSpecError(`${where} must be {label, text}`);
            const sub = this.filled(x.subject, `${where}.subject`, 180, false);
            return {
              label: this.text(x.label, `${where}.label`, 32),
              text: this.filled(x.text, `${where}.text`, 2000),
              ...(sub ? { subject: sub } : {}),
            };
          });
        }
        if (raw.editable !== undefined && typeof raw.editable !== "boolean")
          throw new BlockSpecError(`${at}.editable must be true or false`);
        const approveLabel = this.text(raw.approveLabel, `${at}.approveLabel`, 48, false);
        const approveSay = this.filled(raw.approveSay, `${at}.approveSay`, L.sendChars, false);
        return {
          ...base,
          type,
          ...(name ? { name } : {}),
          channel: raw.channel as DraftChannel,
          ...(from ? { from } : {}),
          ...(to ? { to } : {}),
          ...(subject ? { subject } : {}),
          ...(attachment ? { attachment } : {}),
          ...(tones ? { tones } : {}),
          text: this.filled(raw.text, `${at}.text`, 2000),
          ...(raw.editable !== undefined ? { editable: raw.editable } : {}),
          ...(approveLabel ? { approveLabel } : {}),
          ...(approveSay ? { approveSay } : {}),
        };
      }
      case "meeting_actions": {
        const name = this.optionalInput(raw.name, `${at}.name`, at);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        const duration = this.text(raw.duration, `${at}.duration`, 32, false);
        const decisions =
          raw.decisions === undefined ? undefined : this.lines(raw.decisions, `${at}.decisions`, 8, 200);
        const owners = raw.owners === undefined ? undefined : this.lines(raw.owners, `${at}.owners`, 12, 40);
        const dates = raw.dates === undefined ? undefined : this.lines(raw.dates, `${at}.dates`, 8, 32);
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.meetingItems)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.meetingItems} actions`);
        const ids = new Set<string>();
        const items: MeetingActionItem[] = raw.items.map((x, i) => {
          const where = `${at}.items[${i}]`;
          if (!isObject(x)) throw new BlockSpecError(`${where} must be {id, text}`);
          const id = this.uniqueId(x.id, `${where}.id`, ids);
          const owner = this.text(x.owner, `${where}.owner`, 40, false);
          const due = this.text(x.due, `${where}.due`, 32, false);
          if (x.selected !== undefined && typeof x.selected !== "boolean")
            throw new BlockSpecError(`${where}.selected must be true or false`);
          return {
            id,
            text: this.filled(x.text, `${where}.text`, 240),
            ...(owner ? { owner } : {}),
            ...(due ? { due } : {}),
            ...(x.selected !== undefined ? { selected: x.selected } : {}),
          };
        });
        const commitLabel = this.text(raw.commitLabel, `${at}.commitLabel`, 60, false);
        const commitSay = this.filled(raw.commitSay, `${at}.commitSay`, L.sendChars, false);
        return {
          ...base,
          type,
          ...(name ? { name } : {}),
          ...(label ? { label } : {}),
          ...(duration ? { duration } : {}),
          ...(decisions ? { decisions } : {}),
          ...(owners ? { owners } : {}),
          ...(dates ? { dates } : {}),
          items,
          ...(commitLabel ? { commitLabel } : {}),
          ...(commitSay ? { commitSay } : {}),
        };
      }
      case "scope_builder": {
        const name = this.name(raw.name, `${at}.name`);
        this.input(name, at);
        let costName: string | undefined;
        if (raw.costName !== undefined && raw.costName !== null && raw.costName !== "") {
          costName = this.name(raw.costName, `${at}.costName`);
          if (costName === `${name}_count`) throw new BlockSpecError(`${at}.costName conflicts with ${name}_count`);
          this.input(costName, `${at}.costName`);
        }
        this.implicit.add(`${name}_count`);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        let currency: "brl" | "usd" | "eur" | undefined;
        if (raw.currency !== undefined) {
          if (raw.currency !== "brl" && raw.currency !== "usd" && raw.currency !== "eur")
            throw new BlockSpecError(`${at}.currency is brl, usd or eur`);
          currency = raw.currency;
        }
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.scopeItems)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.scopeItems} modules`);
        const ids = new Set<string>();
        const items: ScopeModuleItem[] = raw.items.map((x, i) => {
          const where = `${at}.items[${i}]`;
          if (!isObject(x)) throw new BlockSpecError(`${where} must be {id, title, price}`);
          const id = this.uniqueId(x.id, `${where}.id`, ids);
          const desc = this.filled(x.desc, `${where}.desc`, 200, false);
          const price = this.number(x.price, `${where}.price`);
          if (price < 0) throw new BlockSpecError(`${where}.price must be 0 or more`);
          const cost = x.cost === undefined ? undefined : this.number(x.cost, `${where}.cost`);
          if (cost !== undefined && cost < 0) throw new BlockSpecError(`${where}.cost must be 0 or more`);
          if (x.selected !== undefined && typeof x.selected !== "boolean")
            throw new BlockSpecError(`${where}.selected must be true or false`);
          return {
            id,
            title: this.text(x.title, `${where}.title`, 120),
            ...(desc ? { desc } : {}),
            price,
            ...(cost !== undefined ? { cost } : {}),
            ...(x.selected !== undefined ? { selected: x.selected } : {}),
          };
        });
        return {
          ...base,
          type,
          name,
          ...(costName ? { costName } : {}),
          ...(label ? { label } : {}),
          ...(currency ? { currency } : {}),
          items,
        };
      }
      case "compare": {
        const name = this.optionalInput(raw.name, `${at}.name`, at);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        if (raw.selectable !== undefined && typeof raw.selectable !== "boolean")
          throw new BlockSpecError(`${at}.selectable must be true or false`);
        const chooseLabel = this.text(raw.chooseLabel, `${at}.chooseLabel`, 48, false);
        const chooseSay = this.filled(raw.chooseSay, `${at}.chooseSay`, L.sendChars, false);
        return {
          ...base,
          type,
          ...(name ? { name } : {}),
          ...(label ? { label } : {}),
          left: this.compareSide(raw.left, `${at}.left`),
          right: this.compareSide(raw.right, `${at}.right`),
          ...(raw.selectable === true ? { selectable: true } : {}),
          ...(chooseLabel ? { chooseLabel } : {}),
          ...(chooseSay ? { chooseSay } : {}),
        };
      }
      case "checklist": {
        const name = this.optionalInput(raw.name, `${at}.name`, at);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.checklistItems)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.checklistItems} items`);
        const ids = new Set<string>();
        const items: ChecklistItem[] = raw.items.map((x, i) => {
          const where = `${at}.items[${i}]`;
          if (!isObject(x)) throw new BlockSpecError(`${where} must be {id, text}`);
          const id = this.uniqueId(x.id, `${where}.id`, ids);
          const owner = this.text(x.owner, `${where}.owner`, 40, false);
          const note = this.filled(x.note, `${where}.note`, 180, false);
          let status: ChecklistStatus | undefined;
          if (x.status !== undefined) {
            if (!CHECKLIST_STATUSES.includes(x.status as ChecklistStatus))
              throw new BlockSpecError(`${where}.status is one of ${CHECKLIST_STATUSES.join(", ")}`);
            status = x.status as ChecklistStatus;
          }
          return {
            id,
            text: this.filled(x.text, `${where}.text`, 200),
            ...(owner ? { owner } : {}),
            ...(status ? { status } : {}),
            ...(note ? { note } : {}),
          };
        });
        const readyLabel = this.text(raw.readyLabel, `${at}.readyLabel`, 48, false);
        const readySay = this.filled(raw.readySay, `${at}.readySay`, L.sendChars, false);
        const nudgeLabel = this.text(raw.nudgeLabel, `${at}.nudgeLabel`, 48, false);
        const nudgeSay = this.filled(raw.nudgeSay, `${at}.nudgeSay`, L.sendChars, false);
        return {
          ...base,
          type,
          ...(name ? { name } : {}),
          ...(label ? { label } : {}),
          items,
          ...(readyLabel ? { readyLabel } : {}),
          ...(readySay ? { readySay } : {}),
          ...(nudgeLabel ? { nudgeLabel } : {}),
          ...(nudgeSay ? { nudgeSay } : {}),
        };
      }
      case "references": {
        const name = this.optionalInput(raw.name, `${at}.name`, at);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.references)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.references} references`);
        const ids = new Set<string>();
        const items: ReferenceItem[] = raw.items.map((x, i) => {
          const where = `${at}.items[${i}]`;
          if (!isObject(x)) throw new BlockSpecError(`${where} must be {id, source, title}`);
          const id = this.uniqueId(x.id, `${where}.id`, ids);
          const format = this.text(x.format, `${where}.format`, 40, false);
          const insight = this.filled(x.insight, `${where}.insight`, 280, false);
          const url = this.httpsUrl(x.url, `${where}.url`, false);
          if (x.saved !== undefined && typeof x.saved !== "boolean")
            throw new BlockSpecError(`${where}.saved must be true or false`);
          return {
            id,
            source: this.text(x.source, `${where}.source`, 40),
            title: this.filled(x.title, `${where}.title`, 180),
            ...(format ? { format } : {}),
            ...(insight ? { insight } : {}),
            ...(url ? { url } : {}),
            ...(x.saved !== undefined ? { saved: x.saved } : {}),
          };
        });
        const useLabel = this.text(raw.useLabel, `${at}.useLabel`, 48, false);
        const useSay = this.filled(raw.useSay, `${at}.useSay`, L.sendChars, false);
        return {
          ...base,
          type,
          ...(name ? { name } : {}),
          ...(label ? { label } : {}),
          items,
          ...(useLabel ? { useLabel } : {}),
          ...(useSay ? { useSay } : {}),
        };
      }
      case "video_templates": {
        if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > L.videoTemplates)
          throw new BlockSpecError(`${at}.items must list 1 to ${L.videoTemplates} styles`);
        const label = this.text(raw.label, `${at}.label`, L.label, false);
        const prompt = this.text(raw.prompt, `${at}.prompt`, 400, false);
        const ids = new Set<string>();
        const items = raw.items.map((x, i) => this.videoTemplate(x, `${at}.items[${i}]`, ids));
        let recommended: string | undefined;
        if (raw.recommended !== undefined && raw.recommended !== null && raw.recommended !== "") {
          if (typeof raw.recommended !== "string" || !ids.has(raw.recommended))
            throw new BlockSpecError(`${at}.recommended must be the id of one of the items`);
          recommended = raw.recommended;
        }
        if (raw.allowReference !== undefined && typeof raw.allowReference !== "boolean")
          throw new BlockSpecError(`${at}.allowReference must be true or false`);
        return {
          ...base,
          type,
          ...(label ? { label } : {}),
          ...(prompt ? { prompt } : {}),
          ...(recommended ? { recommended } : {}),
          ...(raw.allowReference === false ? { allowReference: false } : {}),
          items,
        };
      }
    }
    throw new BlockSpecError(`${at}: unknown part`);
  }

  private videoTemplate(x: unknown, where: string, ids: Set<string>): VideoTemplateCard {
    if (!isObject(x)) throw new BlockSpecError(`${where} must be {id, name, aspect, previewUrl}`);
    if (typeof x.id !== "string" || !VIDEO_TEMPLATE_ID.test(x.id))
      throw new BlockSpecError(`${where}.id must be lowercase letters, digits and hyphens`);
    if (ids.has(x.id)) throw new BlockSpecError(`${where}.id "${x.id}" is used twice`);
    ids.add(x.id);
    if (!VIDEO_TEMPLATE_ASPECTS.includes(x.aspect as VideoTemplateAspect))
      throw new BlockSpecError(`${where}.aspect is one of ${VIDEO_TEMPLATE_ASPECTS.join(", ")}`);
    if (typeof x.previewUrl !== "string" || !VIDEO_TEMPLATE_PREVIEW.test(x.previewUrl))
      throw new BlockSpecError(`${where}.previewUrl must be /video-templates/<name>.gif or .webp`);
    const summary = this.text(x.summary, `${where}.summary`, 200, false);
    const tags = x.tags === undefined ? [] : this.lines(x.tags, `${where}.tags`, 6, 40);
    return {
      id: x.id,
      name: this.text(x.name, `${where}.name`, 80),
      ...(summary ? { summary } : {}),
      aspect: x.aspect as VideoTemplateAspect,
      previewUrl: x.previewUrl,
      ...(tags.length > 0 ? { tags } : {}),
    };
  }

  private stat(raw: Record<string, unknown>, at: string): StatPart {
    const sub = this.filled(raw.sub, `${at}.sub`, BLOCK_LIMITS.label, false);
    const out: StatPart = {
      type: "stat",
      label: this.text(raw.label, `${at}.label`),
      value: this.formula(raw.value, `${at}.value`),
      ...this.formatAndUnit(raw, at),
      ...(sub ? { sub } : {}),
    };
    if (raw.tone !== undefined) {
      if (typeof raw.tone !== "string") throw new BlockSpecError(`${at}.tone must be a formula`);
      this.formula(raw.tone, `${at}.tone`);
      out.tone = raw.tone;
    }
    if (raw.when !== undefined && typeof raw.when === "string") {
      this.formula(raw.when, `${at}.when`);
      out.when = raw.when;
    }
    return out;
  }

  private formatAndUnit(raw: Record<string, unknown>, at: string) {
    const format = this.format(raw.format, `${at}.format`);
    const unit = this.text(raw.unit, `${at}.unit`, 12, false);
    return { ...(format ? { format } : {}), ...(unit ? { unit } : {}) };
  }

  /** Short lines, each required: tags and the like. */
  private lines(v: unknown, at: string, most: number, max: number): string[] {
    if (!Array.isArray(v) || v.length === 0 || v.length > most)
      throw new BlockSpecError(`${at} must list 1 to ${most} items`);
    return v.map((x, i) => this.text(x, `${at}[${i}]`, max));
  }

  /** The words of a text to mark: they must be in it, as written. */
  private mark(v: unknown, text: string, at: string): string {
    const mark = this.text(v, at, 200, false);
    if (mark && !text.includes(mark)) throw new BlockSpecError(`${at} must be words of the text, as written`);
    return mark;
  }

  private options(v: unknown, at: string): string[] {
    const list = typeof v === "string" ? v.split("|") : v;
    if (!Array.isArray(list)) throw new BlockSpecError(`${at} must be a list of options`);
    const options = list.map((o, i) => this.text(o, `${at}[${i}]`).trim()).filter(Boolean);
    if (options.length < 2 || options.length > BLOCK_LIMITS.options)
      throw new BlockSpecError(`${at} must list 2 to ${BLOCK_LIMITS.options} options`);
    if (new Set(options).size !== options.length) throw new BlockSpecError(`${at}: options must differ`);
    return options;
  }

  private button(raw: unknown, at: string): BlockButton {
    if (!isObject(raw)) throw new BlockSpecError(`${at} must be {label, set, draw or say}`);
    const out: BlockButton = { label: this.text(raw.label, `${at}.label`, 40) };
    if (raw.set !== undefined) {
      if (!isObject(raw.set) || Object.keys(raw.set).length === 0)
        throw new BlockSpecError(`${at}.set must be an object of name: formula`);
      const set: Record<string, Formula> = {};
      for (const [name, f] of Object.entries(raw.set)) {
        this.writableName(name, `${at}.set`);
        set[name] = this.formula(f, `${at}.set.${name}`);
        this.implicit.add(name);
      }
      out.set = set;
    }
    if (raw.draw !== undefined) {
      if (!isObject(raw.draw)) throw new BlockSpecError(`${at}.draw must be {name, options}`);
      const name = this.name(raw.draw.name, `${at}.draw.name`);
      this.writableName(name, `${at}.draw.name`);
      this.implicit.add(name);
      const options =
        typeof raw.draw.options === "string"
          ? (this.formula(raw.draw.options, `${at}.draw.options`) as string)
          : this.drawOptions(raw.draw.options, `${at}.draw.options`);
      out.draw = { name, options };
    }
    if (raw.say !== undefined) {
      const say = this.filled(raw.say, `${at}.say`, BLOCK_LIMITS.sendChars);
      if (!say.trim()) throw new BlockSpecError(`${at}.say is empty`);
      out.say = say;
    }
    if (raw.act !== undefined) {
      if (typeof raw.act !== "string" || !BLOCK_NAME.test(raw.act))
        throw new BlockSpecError(`${at}.act: needs a name (letters, digits, _)`);
      out.act = raw.act;
      this.acts = true;
    }
    if (raw.open !== undefined) out.open = this.open(raw.open, `${at}.open`);
    if (raw.primary === true) out.primary = true;
    if (!out.set && !out.draw && !out.say && !out.act && !out.open)
      throw new BlockSpecError(`${at} needs set, draw, say, act or open: what it does when pressed`);
    if (raw.when !== undefined) {
      if (typeof raw.when !== "string") throw new BlockSpecError(`${at}.when must be a formula`);
      this.formula(raw.when, `${at}.when`);
      out.when = raw.when;
    }
    return out;
  }

  private uniqueId(rawId: unknown, where: string, seen: Set<string>): string {
    const id = this.text(rawId, where, 64).trim();
    if (!id) throw new BlockSpecError(`${where} is missing`);
    if (seen.has(id)) throw new BlockSpecError(`${where} "${id}" is used twice`);
    seen.add(id);
    return id;
  }

  private httpsUrl(v: unknown, at: string, required = false): string {
    const s = this.text(v, at, 2000, required);
    if (s && !/^https:\/\/[^\s]+$/.test(s)) throw new BlockSpecError(`${at} must be an https address`);
    return s;
  }

  private metricList(raw: unknown, at: string): MetricSpec[] | undefined {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > BLOCK_LIMITS.metrics)
      throw new BlockSpecError(`${at} must list 1 to ${BLOCK_LIMITS.metrics} metrics`);
    return raw.map((x, i) => {
      const where = `${at}[${i}]`;
      if (!isObject(x)) throw new BlockSpecError(`${where} must be {label, value}`);
      return {
        label: this.text(x.label, `${where}.label`, 60),
        value: this.formula(x.value, `${where}.value`),
        ...this.formatAndUnit(x, where),
      };
    });
  }

  private compareSide(raw: unknown, at: string): CompareSide {
    if (!isObject(raw)) throw new BlockSpecError(`${at} must be {title, body, metrics}`);
    const id = this.text(raw.id, `${at}.id`, 48, false);
    const badge = this.text(raw.badge, `${at}.badge`, 32, false);
    const body = this.filled(raw.body, `${at}.body`, 400, false);
    const metrics = this.metricList(raw.metrics, `${at}.metrics`);
    let tone: "muted" | "accent" | undefined;
    if (raw.tone !== undefined) {
      if (raw.tone !== "muted" && raw.tone !== "accent") throw new BlockSpecError(`${at}.tone is muted or accent`);
      tone = raw.tone;
    }
    return {
      ...(id ? { id } : {}),
      ...(badge ? { badge } : {}),
      title: this.filled(raw.title, `${at}.title`, 180),
      ...(body ? { body } : {}),
      ...(tone ? { tone } : {}),
      ...(metrics ? { metrics } : {}),
    };
  }

  /** A place in the app (`BlockOpen`): a listed place, plain ids, and an https address for `link`. */
  private open(raw: unknown, at: string): BlockOpen {
    if (!isObject(raw) || !BLOCK_OPEN_PLACES.includes(raw.place as BlockOpenPlace))
      throw new BlockSpecError(`${at}.place is one of ${BLOCK_OPEN_PLACES.join(", ")}`);
    const out: BlockOpen = { place: raw.place as BlockOpenPlace };
    const plain = (v: unknown, where: string) => {
      const s = this.text(v, where, 64, false);
      if (s && !/^[\w.:-]+$/.test(s)) throw new BlockSpecError(`${where} must be an id`);
      return s;
    };
    const id = plain(raw.id, `${at}.id`);
    const sub = plain(raw.sub, `${at}.sub`);
    if (id) out.id = id;
    if (sub) out.sub = sub;
    if (out.place === "link") out.href = this.httpsUrl(raw.href, `${at}.href`, true);
    return out;
  }

  private drawOptions(v: unknown, at: string): string[] {
    if (!Array.isArray(v) || v.length < 2 || v.length > 100)
      throw new BlockSpecError(`${at} must list 2 to 100 options`);
    return v.map((o, i) => this.text(o, `${at}[${i}]`, 200));
  }

  private send(raw: unknown): BlockSend {
    if (!isObject(raw)) throw new BlockSpecError("send must be {label, text}");
    const out: BlockSend = {
      label: this.text(raw.label, "send.label", 40),
      text: this.filled(raw.text, "send.text", BLOCK_LIMITS.sendChars),
    };
    if (raw.needs !== undefined) {
      const needs = typeof raw.needs === "string" ? raw.needs.split(/[,|]/).map((s) => s.trim()) : raw.needs;
      if (!Array.isArray(needs)) throw new BlockSpecError("send.needs must be a list of names");
      out.needs = needs.filter(Boolean).map((n, i) => {
        const name = this.name(n, `send.needs[${i}]`);
        this.formulas.push({ at: `send.needs[${i}]`, expr: { t: "name", name } });
        return name;
      });
    }
    const hint = this.text(raw.hint, "send.hint", 200, false);
    if (hint) out.hint = hint;
    return out;
  }
}

/** `{name}` and `{name:format}` in a text. */
const FILL = /\{([A-Za-z_]\w{0,63})(?::(\w+))?\}/g;

// ---------------------------------------------------------------------------------------------------------------
// Drawing: the spec and its state, as the parts the apps show.

export interface BlockWords {
  locale: string;
  /** How "thousand" is written after a `mil` value ("mil", "k"). */
  thousand: string;
}

/** A value written for a person: the formats of the kit, and "–" for nothing. */
export function formatBlockValue(
  v: Value | undefined,
  format: string | undefined,
  unit: string | undefined,
  words: BlockWords,
) {
  if (v === undefined || v === null || (typeof v === "number" && !Number.isFinite(v))) return "–";
  const num = (x: number, digits = 1) =>
    new Intl.NumberFormat(words.locale, { maximumFractionDigits: digits }).format(x);
  const asNumber = typeof v === "number" ? v : toNumber(v);
  const numeric = typeof v === "number" || (format && format !== "number" && Number.isFinite(asNumber));
  if (numeric && format && format !== "number") {
    if (format === "brl") return `R$ ${num(asNumber, 0)}`;
    if (format === "mil") return `R$ ${num(asNumber, 1)}${words.thousand === "k" ? "k" : ` ${words.thousand}`}`;
    if (format === "pct") return `${num(asNumber, 1)}%`;
    if (format === "int") return num(asNumber, 0);
  }
  if (typeof v === "number") return `${num(v)}${unit ? ` ${unit}` : ""}`;
  if (typeof v === "boolean") return v ? "✓" : "–";
  return toText(v);
}

export type BlockViewPart = { key: string } & (
  | { kind: "heading" | "text"; text: string }
  | { kind: "note"; text: string; science?: ScienceSpec; solid?: SolidSpec }
  | { kind: "list"; items: string[] }
  | { kind: "diagram"; diagram: ReturnType<typeof currentDiagram>; reading: DiagramReading; canvasId?: string }
  | {
      kind: "slider";
      name: string;
      label: string;
      min: number;
      max: number;
      step: number;
      value: number;
      shown: string;
    }
  | { kind: "choice"; name: string; label: string; options: string[]; value: string | null }
  | {
      kind: "field";
      name: string;
      label: string;
      input: "text" | "number" | "date" | "textarea";
      placeholder: string;
      value: string;
    }
  | { kind: "switch"; name: string; label: string; value: boolean }
  | { kind: "stats"; items: BlockViewStat[] }
  | {
      kind: "result";
      label: string;
      text: string;
      /** The value's name when it shows one value as it is: a draw on it rolls into place. */
      name: string | null;
    }
  | { kind: "progress"; label: string; share: number; text: string }
  | { kind: "chart"; chart: "bar" | "line" | "pie"; label: string; labels: string[]; values: number[]; unit: string }
  | { kind: "table"; columns: string[]; rows: string[][] }
  | { kind: "more"; label: string; parts: BlockViewPart[] }
  | { kind: "row"; parts: BlockViewPart[] }
  | {
      kind: "card";
      label: string;
      sub: string;
      /** A card that is a choice: pressing it sets `name` to `value`. */
      pick: { name: string; value: string } | null;
      selected: boolean;
      parts: BlockViewPart[];
    }
  | {
      kind: "actions";
      align: "end" | "center" | "start";
      buttons: BlockViewButton[];
      /** A button of the row is marked `primary`: only it leads (no other rule picks one). */
      chosen: boolean;
    }
  | { kind: "tags"; items: string[] }
  | { kind: "hook"; label: string; text: MarkedText }
  | {
      kind: "hooks";
      name: string;
      label: string;
      collaborative: boolean;
      selected: string;
      voteKey: string;
      voteMap: Record<string, { name: string; pick: string | string[] }>;
      totalVotes: number;
      majorityLabel: string;
      items: {
        letter: string;
        angle: string;
        text: string;
        recommended: boolean;
        selected: boolean;
        voters: StudioVoter[];
      }[];
      words: {
        anglesCount: string;
        recommended: string;
        yourVote: string;
        voteCount: (n: number) => string;
      };
    }
  | {
      kind: "ideas";
      stateKey: string;
      label: string;
      note: string;
      collaborative: boolean;
      voteKey: string;
      voteMap: Record<string, { name: string; pick: string | string[] }>;
      filters: string[];
      items: {
        id: string;
        format: string;
        group: string;
        funnel: string;
        title: string;
        thesis: string;
        signal: string;
        owner: string;
        selected: boolean;
        voters: StudioVoter[];
      }[];
      selectedIds: string[];
      selectedCount: number;
      showActions: boolean;
      developLabel: string;
      scheduleLabel: string | null;
      developSay: string;
      scheduleSay: string;
      words: { all: string; selectedCount: string; thesisLabel: string; voteCount: (n: number) => string };
    }
  | {
      kind: "slides";
      label: string;
      editable: boolean;
      stateKey: string;
      preview: "instagram" | null;
      account: string;
      editedCount: number;
      items: {
        tag: string;
        title: string;
        text: string;
        art: string;
        edited: boolean;
        baseTitle: string;
        baseText: string;
        baseArt: string;
      }[];
      words: {
        studioMode: string;
        feedMode: string;
        artPrefix: string;
        edit: string;
        doneEditing: string;
        reset: string;
        edited: string;
        editSlideHint: string;
        slideTitleLabel: string;
        slideTextLabel: string;
        slideArtLabel: string;
        moreFold: string;
      };
    }
  | { kind: "poster"; eyebrow: string; title: MarkedText; sub: string; button: string; art: string; artPrefix: string }
  | { kind: "fields"; items: { label: string; value: string }[] }
  | {
      kind: "copy";
      label: string;
      text: string;
      editable: boolean;
      stateKey: string;
      edited: boolean;
      baseText: string;
      preview: "instagram" | null;
      fold: (InstagramFold & { hint: string; moreLabel: string }) | null;
      words: { edit: string; doneEditing: string; reset: string; edited: string };
    }
  | {
      kind: "timeline";
      label: string;
      stateKey: string;
      pace: string;
      style: string;
      teleprompter: boolean;
      reviewable: boolean;
      durationSec: number;
      previewUrl: string;
      spokenScript: string;
      flaggedCount: number;
      items: {
        time: string;
        stage: string;
        text: string;
        note: string;
        screen: string;
        flagged: boolean;
        flagNote: string;
      }[];
      words: {
        storyboardMode: string;
        teleprompterMode: string;
        copyScript: string;
        cutPlay: string;
        cutPause: string;
        burnedCaptionsOn: string;
        burnedCaptionsOff: string;
        sceneOk: string;
        sceneFlag: string;
      };
    }
  | {
      kind: "schedule_grid";
      stateKey: string;
      label: string;
      account: string;
      days: string[];
      published: { title: string; format: string; tone: string }[];
      items: {
        id: string;
        day: string;
        title: string;
        format: string;
        funnel: string;
        owner: string;
        selected: boolean;
      }[];
      feedCovers: { id: string; day: string; title: string; format: string }[];
      selectedCount: number;
      commitLabel: string;
      commitSay: string;
      words: {
        scheduleMode: string;
        feedGridMode: string;
        moveDay: string;
        selectedCount: string;
        newCoverTag: string;
        publishedTag: string;
        coversHint: string;
      };
    }
  | {
      kind: "art_review";
      stateKey: string;
      label: string;
      account: string;
      ratio: ArtAspectRatio;
      safeZone: boolean;
      activeVariantId: string;
      activeVariant: ArtVariantItem;
      variants: ArtVariantItem[];
      pins: ArtPin[];
      approveLabel: string;
      approveSay: string;
      reviseLabel: string;
      reviseSay: string;
      words: {
        ratio45: string;
        ratio916: string;
        ratio11: string;
        showSafeZone: string;
        hideSafeZone: string;
        safeZoneTop: string;
        safeZoneRight: string;
        safeZoneBottom: string;
        tapPinHint: string;
        clearPins: string;
        noPinsHint: string;
        quickPins: string[];
      };
    }
  | {
      kind: "ad_preview";
      label: string;
      platform: AdPlatform;
      account: string;
      badge: string;
      headline: string;
      body: string;
      cta: string;
      format: string;
      art: string;
      metrics: { label: string; text: string }[];
    }
  | {
      kind: "channel_draft";
      stateKey: string;
      channel: DraftChannel;
      channelLabel: string;
      from: string;
      to: string;
      subject: string;
      baseSubject: string;
      attachment: string;
      tones: ChannelToneItem[];
      activeTone: number | null;
      text: string;
      baseText: string;
      editable: boolean;
      edited: boolean;
      approveLabel: string;
      approveSay: string;
      words: {
        fromLabel: string;
        toLabel: string;
        draftBadge: string;
        subjectLabel: string;
        attachmentPrefix: string;
        tonePrefix: string;
        edit: string;
        doneEditing: string;
        reset: string;
        edited: string;
      };
    }
  | {
      kind: "meeting_actions";
      stateKey: string;
      label: string;
      duration: string;
      decisions: string[];
      owners: string[];
      dates: string[];
      items: { id: string; text: string; owner: string; due: string; selected: boolean }[];
      selectedCount: number;
      commitLabel: string;
      commitSay: string;
      words: { decisionsLabel: string };
    }
  | {
      kind: "scope_builder";
      name: string;
      stateKey: string;
      label: string;
      currency: "brl" | "usd" | "eur";
      items: { id: string; title: string; desc: string; price: number; shownPrice: string; selected: boolean }[];
      selectedIds: string[];
      selectedCount: number;
      subtotal: number;
      shownSubtotal: string;
      words: { subtotalLabel: string; includedModules: string };
    }
  | {
      kind: "compare";
      name: string | null;
      label: string;
      selectable: boolean;
      selected: string | null;
      left: {
        id: string;
        badge: string;
        title: string;
        body: string;
        tone: "muted" | "accent";
        metrics: { label: string; text: string }[];
      };
      right: {
        id: string;
        badge: string;
        title: string;
        body: string;
        tone: "muted" | "accent";
        metrics: { label: string; text: string }[];
      };
      chooseLabel: string;
      chooseSay: string;
      words: { optionA: string; optionB: string };
    }
  | {
      kind: "checklist";
      stateKey: string;
      label: string;
      items: { id: string; text: string; owner: string; status: ChecklistStatus; note: string }[];
      doneCount: number;
      pendingCount: number;
      blockedCount: number;
      pct: number;
      allReady: boolean;
      readyLabel: string;
      readySay: string;
      nudgeLabel: string;
      nudgeSay: string;
      words: { readyBadge: string; statusDone: string; statusPending: string; statusBlocked: string };
    }
  | {
      kind: "references";
      stateKey: string;
      label: string;
      items: {
        id: string;
        source: string;
        title: string;
        format: string;
        insight: string;
        url: string;
        saved: boolean;
      }[];
      savedCount: number;
      useLabel: string;
      useSay: string;
      words: { saveRef: string; savedRef: string; savedCount: string; openLinkLabel: string };
    }
  | { kind: "source"; service: SourceService; title: string; count: string }
  | {
      kind: "agenda";
      items: { time: string; title: string; sub: string; tone: AgendaTone }[];
      note: string;
      link: { label: string; open: BlockOpen } | null;
    }
  | {
      kind: "video_templates";
      label: string;
      prompt: string;
      allowReference: boolean;
      items: BlockViewVideoTemplate[];
      /** The card's own words in the reader's language, and what its reference button sends. */
      words: VideoTemplateWords & { referenceSay: string };
    }
);

/** One style as a card draws it: the recommended one first, at most three tags, and what its button sends. */
export interface BlockViewVideoTemplate {
  id: string;
  name: string;
  summary: string;
  aspect: VideoTemplateAspect;
  previewUrl: string;
  tags: string[];
  recommended: boolean;
  /** The person's message when they pick it. */
  say: string;
}

export interface VideoTemplateWords {
  use: string;
  recommended: string;
  reference: string;
}

/**
 * A card of styles speaks the reader's language with no key of its own: Portuguese, or English for every other
 * language. Its answers are the person's own message, so they follow the reader too.
 */
export function videoTemplateWords(locale: string) {
  const pt = locale.toLowerCase().startsWith("pt");
  return {
    use: pt ? "Usar estilo" : "Use style",
    recommended: pt ? "Recomendado" : "Recommended",
    reference: pt ? "Enviar vídeo de referência" : "Send a reference video",
    referenceSay: pt
      ? "Vou enviar uma referência para você estudar o estilo."
      : "I'll send a reference for you to study the style.",
    pick: (name: string, id: string) =>
      pt ? `Quero editar no estilo ${name} (${id}).` : `I want to edit in the ${name} style (${id}).`,
  };
}

/** A text with the words to mark split out: drawn before, marked, after. */
export interface MarkedText {
  before: string;
  mark: string;
  after: string;
}

/** Splits a text at the first place its marked words appear (none, or not in it: all of it before). */
export function markText(text: string, mark: string | undefined): MarkedText {
  const at = mark ? text.indexOf(mark) : -1;
  if (!mark || at < 0) return { before: text, mark: "", after: "" };
  return { before: text.slice(0, at), mark, after: text.slice(at + mark.length) };
}

export interface BlockViewStat {
  key: string;
  label: string;
  text: string;
  sub: string;
  tone: "up" | "down" | null;
}

export interface BlockViewButton {
  key: string;
  label: string;
  /** The values it sets, read now. */
  set: Record<string, Value> | null;
  draw: { name: string; options: string[] } | null;
  /** The message it sends to the agent, filled in now. */
  say: string | null;
  /** The block's only button, or the one marked `primary`: drawn as the main action. */
  lead: boolean;
  /** Its server action's name (`act`), and whether it already ran: then the button shows it is done. */
  act: string | null;
  done: boolean;
  open: BlockOpen | null;
}

export interface BlockView {
  parts: BlockViewPart[];
  send: { label: string; text: string; ready: boolean; hint: string } | null;
  /** Every value the block holds now: data, state, inputs and what follows from them (what the agent reads too). */
  values: Record<string, Value>;
  /** What went wrong in a formula, by where it is. */
  errors: string[];
}

/** A block's formulas, parsed once. */
export interface CompiledBlock {
  spec: BlockSpec;
  expr: (src: Formula) => Expr;
  /** Every input and implicit state value, with what it starts as. */
  defaults: Record<string, Value>;
}

function toInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return (parts[0] ?? "").slice(0, 2).toUpperCase();
  return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
}

function extractVotes(state: Record<string, unknown>, voteKey: string) {
  const raw = state[voteKey];
  const voteMap: Record<string, { name: string; pick: string | string[] }> = {};
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    for (const [uid, entry] of Object.entries(raw).slice(0, 32)) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
      const e = entry as Record<string, unknown>;
      const name = typeof e.name === "string" ? e.name.trim().slice(0, 48) : uid.slice(0, 12);
      const pick = Array.isArray(e.pick)
        ? e.pick.filter((x): x is string => typeof x === "string").slice(0, 12)
        : typeof e.pick === "string"
          ? e.pick.slice(0, 240)
          : null;
      if (pick !== null) voteMap[uid] = { name: name || uid.slice(0, 8), pick };
    }
  }
  return voteMap;
}

function resolveScopeBuilder(p: PartOf<"scope_builder">, state: Record<string, unknown>) {
  const stateKey = `${p.name}_picks`;
  const rawPicks = Object.hasOwn(state, stateKey)
    ? state[stateKey]
    : Object.hasOwn(state, p.name)
      ? state[p.name]
      : undefined;
  const validIds = new Set(p.items.map((x) => x.id));
  const selectedIds = Array.isArray(rawPicks)
    ? [...new Set(rawPicks.filter((x): x is string => typeof x === "string" && validIds.has(x)))]
    : p.items.filter((x) => x.selected !== false).map((x) => x.id);
  const picked = new Set(selectedIds);
  let subtotal = 0;
  let costTotal = 0;
  for (const item of p.items) {
    if (picked.has(item.id)) {
      subtotal += item.price;
      costTotal += item.cost ?? 0;
    }
  }
  return { stateKey, selectedIds, picked, subtotal, costTotal, selectedCount: selectedIds.length };
}

function seedDerivedInputs(parts: BlockPart[], state: Record<string, unknown>, values: Record<string, Value>) {
  for (const p of parts) {
    if (p.type === "scope_builder") {
      const r = resolveScopeBuilder(p, state);
      values[p.name] = r.subtotal;
      values[`${p.name}_count`] = r.selectedCount;
      if (p.costName) values[p.costName] = r.costTotal;
    }
    if ("parts" in p && p.parts) seedDerivedInputs(p.parts, state, values);
  }
}

/** Parses each formula once, on first use. */
export function compileBlock(spec: BlockSpec): CompiledBlock {
  const cache = new Map<string, Expr>();
  const expr = (src: Formula): Expr => {
    if (typeof src !== "string") return { t: "lit", v: src };
    let e = cache.get(src);
    if (!e) {
      e = parseExpr(src);
      cache.set(src, e);
    }
    return e;
  };
  const defaults: Record<string, Value> = { ...(spec.state ?? {}) };
  const walk = (parts: BlockPart[]) => {
    for (const p of parts) {
      if (p.type === "slider") defaults[p.name] = clampStep(p.value ?? p.min, p.min, p.max, p.step);
      else if (p.type === "choice") defaults[p.name] = p.value === undefined ? (p.options[0] ?? null) : p.value;
      else if (p.type === "hooks")
        defaults[p.name] = p.items.find((x) => x.recommended)?.text ?? p.items[0]?.text ?? "";
      else if (p.type === "ideas" && p.name) defaults[p.name] = p.items.filter((x) => x.selected).map((x) => x.id);
      else if (p.type === "slides" && p.name) defaults[p.name] = {};
      else if (p.type === "copy" && p.name) defaults[p.name] = null;
      else if (p.type === "scope_builder") {
        const r = resolveScopeBuilder(p, spec.state ?? {});
        defaults[p.name] = r.subtotal;
        defaults[`${p.name}_count`] = r.selectedCount;
        if (p.costName) defaults[p.costName] = r.costTotal;
      } else if ("name" in p && p.name && !(p.name in defaults)) defaults[p.name] = null;
      else if (p.type === "field") defaults[p.name] = p.value ?? "";
      else if (p.type === "switch") defaults[p.name] = p.value === true;
      else if (p.type === "card" && p.name && !(p.name in defaults))
        defaults[p.name] = p.selected ? (p.value ?? null) : null;
      else if (p.type === "actions") {
        for (const b of p.buttons) {
          for (const n of Object.keys(b.set ?? {})) if (!(n in defaults)) defaults[n] = null;
          if (b.draw && !(b.draw.name in defaults)) defaults[b.draw.name] = null;
          if (b.act && !(ACTED_STATE in defaults)) defaults[ACTED_STATE] = {};
        }
      }
      if ("parts" in p && p.parts) walk(p.parts);
    }
  };
  walk(spec.parts);
  // A card marked selected wins over an empty start of the same name.
  const marked = (parts: BlockPart[]) => {
    for (const p of parts) {
      if (p.type === "card" && p.name && p.selected && defaults[p.name] === null) defaults[p.name] = p.value ?? null;
      if ("parts" in p && p.parts) marked(p.parts);
    }
  };
  marked(spec.parts);
  return { spec, expr, defaults };
}

const clampStep = (v: number, min: number, max: number, step = 1) => {
  const n = Math.min(max, Math.max(min, Number.isFinite(v) ? v : min));
  const snapped = min + Math.round((n - min) / step) * step;
  return Math.min(max, Number(snapped.toFixed(10)));
};

/**
 * What a block shows now, from everyone's state: each part with its values read and written out, hidden parts left
 * out, and the text the send button would send. Pure, so the web, the phone and the server draw the same thing.
 */
export function viewBlock(compiled: CompiledBlock, state: Record<string, unknown>, words: BlockWords): BlockView {
  const { spec, expr, defaults } = compiled;
  const errors: string[] = [];
  const format = (v: Value, f: string) => formatBlockValue(v, f, undefined, words);
  const options: EvalOptions = { format };
  const budget = createBudget(options);
  const values: Record<string, Value> = { ...(spec.data ?? {}) };
  for (const [k, start] of Object.entries(defaults)) {
    const v = Object.hasOwn(state, k) ? (state[k] as Value) : start;
    values[k] = v === undefined ? null : v;
  }
  seedDerivedInputs(spec.parts, state, values);
  const scope = (n: string) => (Object.hasOwn(values, n) ? values[n] : undefined);
  const read = (src: Formula, at: string): Value => {
    try {
      return evalExpr(expr(src), scope, budget);
    } catch (e) {
      errors.push(`${at}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };
  for (const [name, src] of Object.entries(spec.compute ?? {})) values[name] = read(src, `compute.${name}`);
  const fill = (text: string) =>
    text.replace(FILL, (_, name: string, f?: string) => formatBlockValue(values[name], f, undefined, words));

  const studio = copyStudioWords(words.locale);
  const edits: string[] = [];
  const stateKeyOf = (prefix: string, key: string, name?: string) => name ?? `${prefix}_${key.replace(/\./g, "_")}`;
  const stateOf = (prefix: string, key: string, name?: string) => {
    const k = stateKeyOf(prefix, key, name);
    return { k, v: Object.hasOwn(state, k) ? state[k] : name ? values[name] : undefined };
  };

  const parts = (list: BlockPart[], at: string): BlockViewPart[] => {
    const out: BlockViewPart[] = [];
    list.forEach((p, i) => {
      const key = `${at}.${i}`;
      if (p.when !== undefined && !truthy(read(p.when, `${key}.when`))) return;
      const v = part(p, key);
      if (v) out.push(v);
    });
    return out;
  };

  const stat = (p: StatPart, key: string): BlockViewStat => {
    const tone = p.tone ? toText(read(p.tone, `${key}.tone`)) : "";
    return {
      key,
      label: p.label,
      text: formatBlockValue(read(p.value, `${key}.value`), p.format, p.unit, words),
      sub: p.sub ? fill(p.sub) : "",
      tone: tone === "up" || tone === "down" ? tone : null,
    };
  };

  const part = (p: BlockPart, key: string): BlockViewPart | null => {
    switch (p.type) {
      case "heading":
      case "text":
        return { key, kind: p.type, text: fill(p.text) };
      case "note":
        if (p.science || p.solid) return { key, kind: "note", text: p.text, science: p.science, solid: p.solid };
        return { key, kind: "note", text: fill(p.text) };
      case "list":
        return { key, kind: "list", items: p.items.map(fill) };
      case "diagram": {
        const diagram = currentDiagram(p, state);
        const canvasId = state[diagramCanvasKey(p.name)];
        return {
          key,
          kind: "diagram",
          diagram,
          reading: diagramReading(diagram, words.locale),
          ...(typeof canvasId === "string" ? { canvasId } : {}),
        };
      }
      case "slider": {
        const value = clampStep(toNumber(values[p.name]), p.min, p.max, p.step);
        return {
          key,
          kind: "slider",
          name: p.name,
          label: p.label,
          min: p.min,
          max: p.max,
          step: p.step ?? 1,
          value,
          shown: formatBlockValue(value, p.format, p.unit, words),
        };
      }
      case "choice": {
        const v = values[p.name];
        const value = typeof v === "string" && p.options.includes(v) ? v : null;
        return { key, kind: "choice", name: p.name, label: p.label ?? "", options: p.options, value };
      }
      case "field":
        return {
          key,
          kind: "field",
          name: p.name,
          label: p.label,
          input: p.input ?? "text",
          placeholder: p.placeholder ?? "",
          value: toText(values[p.name]),
        };
      case "switch":
        return { key, kind: "switch", name: p.name, label: p.label, value: truthy(values[p.name]) };
      case "stat":
        return { key, kind: "stats", items: [stat(p, key)] };
      case "stats":
        return {
          key,
          kind: "stats",
          items: p.items
            .map((s, i) => ({ s, k: `${key}.${i}` }))
            .filter(({ s, k }) => s.when === undefined || truthy(read(s.when, `${k}.when`)))
            .map(({ s, k }) => stat(s, k)),
        };
      case "result": {
        const e = expr(p.value);
        return {
          key,
          kind: "result",
          label: p.label,
          text: formatBlockValue(read(p.value, `${key}.value`), p.format, p.unit, words),
          name: e.t === "name" ? e.name : null,
        };
      }
      case "progress": {
        const v = toNumber(read(p.value, `${key}.value`));
        const max = p.max === undefined ? 100 : toNumber(read(p.max, `${key}.max`));
        const share = max > 0 && Number.isFinite(v) ? Math.min(1, Math.max(0, v / max)) : 0;
        return {
          key,
          kind: "progress",
          label: p.label ?? "",
          share,
          text: formatBlockValue(v, p.format, p.unit, words),
        };
      }
      case "chart": {
        let points: { label: string; value: number }[] = [];
        if (p.data !== undefined) {
          const d = read(p.data, `${key}.data`);
          if (Array.isArray(d)) {
            points = d
              .filter((x): x is Record<string, Value> => typeof x === "object" && x !== null && !Array.isArray(x))
              .map((x) => ({ label: toText(x.label ?? null), value: toNumber(x.value ?? null) }));
          } else if (d !== null) errors.push(`${key}.data: must give a list of {label, value}`);
        } else {
          points = (p.items ?? []).map((x, i) => ({
            label: x.label,
            value: toNumber(read(x.value, `${key}.items.${i}`)),
          }));
        }
        points = points.filter((x) => Number.isFinite(x.value)).slice(0, BLOCK_LIMITS.chartPoints);
        return {
          key,
          kind: "chart",
          chart: p.chart,
          label: p.label ?? "",
          labels: points.map((x) => x.label.slice(0, 60)),
          values: points.map((x) => x.value),
          unit: p.unit ?? "",
        };
      }
      case "table": {
        const raw: Value = typeof p.rows === "string" ? read(p.rows, `${key}.rows`) : p.rows;
        const list: Value[] = Array.isArray(raw) ? raw.slice(0, BLOCK_LIMITS.rows) : [];
        if (raw !== null && !Array.isArray(raw)) errors.push(`${key}.rows: must give a list of records`);
        return {
          key,
          kind: "table",
          columns: p.columns.map((c) => c.label),
          rows: list.map((r) =>
            p.columns.map((c) => {
              const cell = typeof r === "object" && r !== null && !Array.isArray(r) ? r[c.key] : null;
              return cell === undefined || cell === null ? "" : formatBlockValue(cell, c.format, undefined, words);
            }),
          ),
        };
      }
      case "more":
        return { key, kind: "more", label: p.label ?? "", parts: parts(p.parts, key) };
      case "row":
        return { key, kind: "row", parts: parts(p.parts, key) };
      case "card": {
        const pick = p.name && p.value !== undefined ? { name: p.name, value: p.value } : null;
        const selected = pick ? toText(values[pick.name]) === pick.value : p.selected === true;
        return {
          key,
          kind: "card",
          label: p.label ?? "",
          sub: p.sub ?? "",
          pick,
          selected,
          parts: parts(p.parts ?? [], key),
        };
      }
      case "actions": {
        const buttons: BlockViewButton[] = [];
        p.buttons.forEach((b, i) => {
          const k = `${key}.${i}`;
          if (b.when !== undefined && !truthy(read(b.when, `${k}.when`))) return;
          let set: Record<string, Value> | null = null;
          if (b.set) {
            set = {};
            for (const [n, f] of Object.entries(b.set)) set[n] = read(f, `${k}.set.${n}`);
          }
          let draw: BlockViewButton["draw"] = null;
          if (b.draw) {
            const opts =
              typeof b.draw.options === "string" ? read(b.draw.options, `${k}.draw.options`) : b.draw.options;
            const list = Array.isArray(opts) ? opts.map(toText).filter(Boolean).slice(0, 100) : [];
            if (list.length >= 2) draw = { name: b.draw.name, options: list };
          }
          const say = b.say ? fill(b.say).replace(/\s+/g, " ").trim().slice(0, BLOCK_LIMITS.sendChars) : "";
          const acted = values[ACTED_STATE];
          const done =
            !!b.act && typeof acted === "object" && acted !== null && !Array.isArray(acted) && !!acted[b.act];
          buttons.push({
            key: k,
            label: b.label,
            set,
            draw,
            say: say || null,
            lead: b.primary === true,
            act: b.act ?? null,
            done,
            open: b.open ?? null,
          });
        });
        const chosen = p.buttons.some((b) => b.primary);
        return buttons.length ? { key, kind: "actions", align: p.align ?? "end", buttons, chosen } : null;
      }
      case "tags":
        return { key, kind: "tags", items: p.items };
      case "hook":
        return { key, kind: "hook", label: p.label ?? "", text: markText(fill(p.text), p.mark && fill(p.mark)) };
      case "hooks": {
        const v = values[p.name];
        const active =
          (p.items.find((x) => x.text === v) ?? p.items.find((x) => x.recommended) ?? p.items[0])?.text ?? "";
        const voteKey = `${p.name}_votes`;
        const voteMap = p.collaborative ? extractVotes(state, voteKey) : {};
        let totalVotes = 0;
        let topLabel = "";
        let topVotes = 0;
        const items = p.items.map((x, i) => {
          const letter = String.fromCharCode(65 + i);
          const voters: StudioVoter[] = [];
          if (p.collaborative) {
            for (const [uid, entry] of Object.entries(voteMap)) {
              const picks = Array.isArray(entry.pick) ? entry.pick : [entry.pick];
              if (picks.includes(x.text) || picks.includes(letter)) {
                voters.push({ id: uid, name: entry.name, initials: toInitials(entry.name) });
              }
            }
          }
          totalVotes += voters.length;
          if (voters.length > topVotes) {
            topVotes = voters.length;
            topLabel = letter;
          }
          return {
            letter,
            angle: x.angle,
            text: x.text,
            recommended: x.recommended === true,
            selected: x.text === active,
            voters,
          };
        });
        return {
          key,
          kind: "hooks",
          name: p.name,
          label: p.label ?? "",
          collaborative: p.collaborative === true,
          selected: active,
          voteKey,
          voteMap,
          totalVotes,
          majorityLabel: topVotes > 0 ? studio.majorityPrefix(topLabel, topVotes) : "",
          items,
          words: {
            anglesCount: studio.anglesCount(p.items.length),
            recommended: studio.recommended,
            yourVote: studio.yourVote,
            voteCount: studio.voteCount,
          },
        };
      }
      case "ideas": {
        const { k: stateKey, v: rawSel } = stateOf("ideas", key, p.name);
        const validIds = new Set(p.items.map((x) => x.id));
        const selectedIds = Array.isArray(rawSel)
          ? [...new Set(rawSel.filter((x): x is string => typeof x === "string" && validIds.has(x)))]
          : p.items.filter((x) => x.selected).map((x) => x.id);
        const pickedSet = new Set(selectedIds);
        const voteKey = `${stateKey}_votes`;
        const voteMap = p.collaborative ? extractVotes(state, voteKey) : {};
        const groupOf = (format: string) => format.split(/\s*[·|/\-–]\s*/)[0]?.trim() || format;
        const items = p.items.map((x) => {
          const voters: StudioVoter[] = [];
          if (p.collaborative) {
            for (const [uid, entry] of Object.entries(voteMap)) {
              const picks = Array.isArray(entry.pick) ? entry.pick : [entry.pick];
              if (picks.includes(x.id)) {
                voters.push({ id: uid, name: entry.name, initials: toInitials(entry.name) });
              }
            }
          }
          return {
            id: x.id,
            format: x.format,
            group: groupOf(x.format),
            funnel: x.funnel ?? "",
            title: fill(x.title),
            thesis: x.thesis ? fill(x.thesis) : "",
            signal: x.signal ? fill(x.signal) : "",
            owner: x.owner ?? "",
            selected: pickedSet.has(x.id),
            voters,
          };
        });
        const groups = [...new Set(items.map((x) => x.group))];
        const chosen = items.filter((x) => x.selected);
        const developSay = chosen.length > 0 ? studio.developSay(chosen).slice(0, BLOCK_LIMITS.sendChars) : "";
        const scheduleSay = chosen.length > 0 ? studio.scheduleSay(chosen).slice(0, BLOCK_LIMITS.sendChars) : "";
        return {
          key,
          kind: "ideas",
          stateKey,
          label: p.label ?? "",
          note: p.note ? fill(p.note) : "",
          collaborative: p.collaborative === true,
          voteKey,
          voteMap,
          filters: groups.length >= 2 ? groups : [],
          items,
          selectedIds,
          selectedCount: chosen.length,
          showActions: p.actions !== false,
          developLabel: p.developLabel || studio.developButton(chosen.length),
          scheduleLabel: p.scheduleLabel === false ? null : p.scheduleLabel || studio.scheduleButton,
          developSay,
          scheduleSay,
          words: {
            all: studio.all,
            selectedCount: studio.selectedCount(chosen.length, items.length),
            thesisLabel: studio.thesisLabel,
            voteCount: studio.voteCount,
          },
        };
      }
      case "slides": {
        const { k: stateKey, v: rawEdits } = stateOf("slides", key, p.name);
        const editMap =
          p.editable && typeof rawEdits === "object" && rawEdits !== null && !Array.isArray(rawEdits)
            ? (rawEdits as Record<string, unknown>)
            : null;
        let editedCount = 0;
        const items = p.items.map((x, i) => {
          const baseTitle = fill(x.title);
          const baseText = x.text ? fill(x.text) : "";
          const baseArt = x.art ? fill(x.art) : "";
          const rawSlide = editMap ? editMap[String(i)] : undefined;
          const slidePatch =
            typeof rawSlide === "object" && rawSlide !== null && !Array.isArray(rawSlide)
              ? (rawSlide as Record<string, unknown>)
              : null;
          const hasTitle = typeof slidePatch?.title === "string";
          const hasText = typeof slidePatch?.text === "string";
          const hasArt = typeof slidePatch?.art === "string";
          const title = hasTitle ? (slidePatch.title as string).slice(0, 200) : baseTitle;
          const text = hasText ? (slidePatch.text as string).slice(0, 400) : baseText;
          const art = hasArt ? (slidePatch.art as string).slice(0, 240) : baseArt;
          const edited =
            (hasTitle && title !== baseTitle) || (hasText && text !== baseText) || (hasArt && art !== baseArt);
          if (edited) {
            editedCount++;
            const summary = [
              hasTitle && title !== baseTitle ? title : null,
              hasText && text !== baseText ? text : null,
              hasArt && art !== baseArt ? `${studio.artPrefix}: ${art}` : null,
            ]
              .filter((s): s is string => !!s)
              .join(" / ")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 100);
            if (summary) edits.push(`${studio.slideLabel(i + 1)}: "${summary}"`);
          }
          return {
            tag: x.tag ?? "",
            title,
            text,
            art,
            edited,
            baseTitle,
            baseText,
            baseArt,
          };
        });
        return {
          key,
          kind: "slides",
          label: p.label ?? "",
          editable: p.editable === true,
          stateKey,
          preview: p.preview ?? null,
          account: p.account ?? "",
          editedCount,
          items,
          words: {
            studioMode: studio.studioMode,
            feedMode: studio.feedMode,
            artPrefix: studio.artPrefix,
            edit: studio.edit,
            doneEditing: studio.doneEditing,
            reset: studio.reset,
            edited: studio.edited,
            editSlideHint: studio.editSlideHint,
            slideTitleLabel: studio.slideTitleLabel,
            slideTextLabel: studio.slideTextLabel,
            slideArtLabel: studio.slideArtLabel,
            moreFold: studio.moreFold,
          },
        };
      }
      case "poster":
        return {
          key,
          kind: "poster",
          eyebrow: p.eyebrow ?? "",
          title: markText(fill(p.title), p.mark && fill(p.mark)),
          sub: p.sub ? fill(p.sub) : "",
          button: p.button ?? "",
          art: p.art ? fill(p.art) : "",
          artPrefix: studio.artPrefix,
        };
      case "fields":
        return { key, kind: "fields", items: p.items.map((x) => ({ label: x.label, value: fill(x.value) })) };
      case "copy": {
        const { k: stateKey, v: rawEdit } = stateOf("copy", key, p.name);
        const baseText = fill(p.text);
        const hasEdit = p.editable === true && typeof rawEdit === "string" && rawEdit !== baseText;
        const text = hasEdit ? rawEdit.slice(0, 2200) : baseText;
        if (hasEdit) {
          const snippet = text.replace(/\s+/g, " ").trim().slice(0, 100);
          edits.push(`${studio.captionEdited}: "${snippet}"`);
        }
        const fold =
          p.preview === "instagram"
            ? (() => {
                const f = instagramCaptionFold(text);
                return {
                  ...f,
                  hint: f.fitsHook ? studio.hookFitsFold : studio.hookOverFold(f.firstLineLen),
                  moreLabel: studio.moreFold,
                };
              })()
            : null;
        return {
          key,
          kind: "copy",
          label: p.label ?? "",
          text,
          editable: p.editable === true,
          stateKey,
          edited: hasEdit,
          baseText,
          preview: p.preview ?? null,
          fold,
          words: {
            edit: studio.edit,
            doneEditing: studio.doneEditing,
            reset: studio.reset,
            edited: studio.edited,
          },
        };
      }
      case "timeline": {
        const { k: stateKey, v: rawRev } = stateOf("tlrev", key, p.name);
        const revObj =
          p.reviewable && typeof rawRev === "object" && rawRev !== null && !Array.isArray(rawRev)
            ? (rawRev as Record<string, unknown>)
            : null;
        const flaggedRaw =
          revObj && typeof revObj.flagged === "object" && revObj.flagged !== null && !Array.isArray(revObj.flagged)
            ? (revObj.flagged as Record<string, unknown>)
            : {};
        let flaggedCount = 0;
        const flaggedScenes: string[] = [];
        const items = p.items.map((x, idx) => {
          const flagVal = p.reviewable ? flaggedRaw[String(idx)] : undefined;
          const flagged = typeof flagVal === "string" && flagVal.length > 0;
          const flagNote = flagged && flagVal !== "1" ? flagVal.slice(0, 120) : "";
          if (flagged) {
            flaggedCount++;
            flaggedScenes.push(`${x.time}${flagNote ? ` (${flagNote})` : ""}`);
          }
          return {
            time: x.time,
            stage: x.stage ?? "",
            text: fill(x.text),
            note: x.note ? fill(x.note) : "",
            screen: x.screen ? fill(x.screen) : "",
            flagged,
            flagNote,
          };
        });
        if (flaggedScenes.length > 0) edits.push(`${studio.flaggedPrefix}: ${flaggedScenes.join(", ")}`.slice(0, 140));
        return {
          key,
          kind: "timeline",
          label: p.label ?? "",
          stateKey,
          pace: p.pace ?? "",
          style: p.style ? fill(p.style) : "",
          teleprompter: p.teleprompter !== false && items.length >= 2,
          reviewable: p.reviewable === true,
          durationSec: p.durationSec ?? Math.max(12, items.length * 8),
          previewUrl: p.previewUrl ?? "",
          spokenScript: items.map((x) => x.text).join("\n\n"),
          flaggedCount,
          items,
          words: {
            storyboardMode: studio.storyboardMode,
            teleprompterMode: studio.teleprompterMode,
            copyScript: studio.copyScript,
            cutPlay: studio.cutPlay,
            cutPause: studio.cutPause,
            burnedCaptionsOn: studio.burnedCaptionsOn,
            burnedCaptionsOff: studio.burnedCaptionsOff,
            sceneOk: studio.sceneOk,
            sceneFlag: studio.sceneFlag,
          },
        };
      }
      case "schedule_grid": {
        const { k: stateKey, v: rawSched } = stateOf("sched", key, p.name);
        const schedObj =
          typeof rawSched === "object" && rawSched !== null && !Array.isArray(rawSched)
            ? (rawSched as Record<string, unknown>)
            : null;
        const validIds = new Set(p.items.map((x) => x.id));
        const selectedSet = new Set(
          Array.isArray(schedObj?.selected)
            ? schedObj.selected.filter((x): x is string => typeof x === "string" && validIds.has(x))
            : p.items.filter((x) => x.selected !== false).map((x) => x.id),
        );
        const dayOverrides =
          typeof schedObj?.days === "object" && schedObj.days !== null && !Array.isArray(schedObj.days)
            ? (schedObj.days as Record<string, unknown>)
            : {};
        const days = p.days && p.days.length > 0 ? p.days : [...new Set(p.items.map((x) => x.day))];
        const items = p.items.map((x) => {
          const ov = dayOverrides[x.id];
          const day = typeof ov === "string" && ov.trim() ? ov.slice(0, 24) : x.day;
          return {
            id: x.id,
            day,
            title: fill(x.title),
            format: x.format ?? "",
            funnel: x.funnel ?? "",
            owner: x.owner ?? "",
            selected: selectedSet.has(x.id),
          };
        });
        const chosen = items.filter((x) => x.selected);
        const orderIds = Array.isArray(schedObj?.order)
          ? schedObj.order.filter((x): x is string => typeof x === "string")
          : [];
        const chosenById = new Map(chosen.map((x) => [x.id, x]));
        const ordered: typeof chosen = [];
        for (const id of orderIds) {
          const found = chosenById.get(id);
          if (found) {
            ordered.push(found);
            chosenById.delete(id);
          }
        }
        ordered.push(...chosenById.values());
        const feedCovers = ordered.slice(0, 3).map((x) => ({ id: x.id, day: x.day, title: x.title, format: x.format }));
        const rawSay = p.commitSay ? fill(p.commitSay) : "";
        const commitSay = (
          rawSay
            ? rawSay
                .replace(/\{count\}/g, String(chosen.length))
                .replace(/\{selected\}/g, chosen.map((x) => `${x.day}: ${x.title}`).join(", "))
            : chosen.length > 0
              ? studio.scheduleCommitSay(chosen)
              : ""
        ).slice(0, BLOCK_LIMITS.sendChars);
        return {
          key,
          kind: "schedule_grid",
          stateKey,
          label: p.label ?? "",
          account: p.account ?? "",
          days,
          published: (p.published ?? []).map((x) => ({ title: x.title, format: x.format ?? "", tone: x.tone ?? "" })),
          items,
          feedCovers,
          selectedCount: chosen.length,
          commitLabel: p.commitLabel || studio.scheduleCommitDefault(chosen.length),
          commitSay,
          words: {
            scheduleMode: studio.scheduleMode,
            feedGridMode: studio.feedGridMode,
            moveDay: studio.moveDay,
            selectedCount: studio.selectedCountSimple(chosen.length),
            newCoverTag: studio.newCoverTag,
            publishedTag: studio.publishedTag,
            coversHint: studio.coversHint,
          },
        };
      }
      case "art_review": {
        const { k: stateKey, v: rawArt } = stateOf("artrev", key, p.name);
        const artObj =
          typeof rawArt === "object" && rawArt !== null && !Array.isArray(rawArt)
            ? (rawArt as Record<string, unknown>)
            : null;
        const firstVariant = p.variants[0];
        if (!firstVariant) return null;
        const activeVariant =
          (typeof artObj?.variant === "string" && p.variants.find((v) => v.id === artObj.variant)) || firstVariant;
        const ratio = ART_RATIOS.includes(artObj?.ratio as ArtAspectRatio)
          ? (artObj?.ratio as ArtAspectRatio)
          : (p.ratio ?? "4:5");
        const safeZone = typeof artObj?.safeZone === "boolean" ? artObj.safeZone : p.safeZone === true;
        const pins: ArtPin[] = Array.isArray(artObj?.pins)
          ? artObj.pins
              .filter((x): x is Record<string, unknown> => isObject(x))
              .slice(0, BLOCK_LIMITS.artPins)
              .map((x) => ({
                x: Math.max(0, Math.min(100, Math.round(toNumber(x.x as Value) || 50))),
                y: Math.max(0, Math.min(100, Math.round(toNumber(x.y as Value) || 50))),
                note: toText((x.note as Value) ?? "").slice(0, 120) || "Ajuste",
              }))
          : [];
        const variantFilled: ArtVariantItem = {
          ...activeVariant,
          title: activeVariant.title ? fill(activeVariant.title) : undefined,
          sub: activeVariant.sub ? fill(activeVariant.sub) : undefined,
        };
        const approveSay = (p.approveSay ? fill(p.approveSay) : studio.artApproveSay(variantFilled.label)).slice(
          0,
          BLOCK_LIMITS.sendChars,
        );
        const reviseSay = (p.reviseSay ? fill(p.reviseSay) : studio.artReviseSay(variantFilled.label, pins)).slice(
          0,
          BLOCK_LIMITS.sendChars,
        );
        return {
          key,
          kind: "art_review",
          stateKey,
          label: p.label ?? "",
          account: p.account ?? "",
          ratio,
          safeZone,
          activeVariantId: variantFilled.id,
          activeVariant: variantFilled,
          variants: p.variants.map((v) => ({
            ...v,
            title: v.title ? fill(v.title) : undefined,
            sub: v.sub ? fill(v.sub) : undefined,
          })),
          pins,
          approveLabel: p.approveLabel || studio.approveArt,
          approveSay,
          reviseLabel: p.reviseLabel || studio.askRevision(pins.length),
          reviseSay,
          words: {
            ratio45: studio.ratio45,
            ratio916: studio.ratio916,
            ratio11: studio.ratio11,
            showSafeZone: studio.showSafeZone,
            hideSafeZone: studio.hideSafeZone,
            safeZoneTop: studio.safeZoneTop,
            safeZoneRight: studio.safeZoneRight,
            safeZoneBottom: studio.safeZoneBottom,
            tapPinHint: studio.tapPinHint,
            clearPins: studio.clearPins,
            noPinsHint: studio.noPinsHint,
            quickPins: studio.quickPins,
          },
        };
      }
      case "ad_preview": {
        const evalMetrics = (list: MetricSpec[] | undefined, atPrefix: string) =>
          (list ?? []).map((m, idx) => ({
            label: m.label,
            text: formatBlockValue(read(m.value, `${atPrefix}.${idx}`), m.format, m.unit, words),
          }));
        return {
          key,
          kind: "ad_preview",
          label: p.label ?? "",
          platform: p.platform ?? "meta",
          account: p.account,
          badge: p.badge || studio.adSponsored,
          headline: fill(p.headline),
          body: p.body ? fill(p.body) : "",
          cta: p.cta ? fill(p.cta) : studio.adLearnMore,
          format: p.format ? fill(p.format) : "",
          art: p.art ? fill(p.art) : "",
          metrics: evalMetrics(p.metrics, `${key}.metrics`),
        };
      }
      case "channel_draft": {
        const { k: stateKey, v: rawDraft } = stateOf("draft", key, p.name);
        const draftObj =
          typeof rawDraft === "object" && rawDraft !== null && !Array.isArray(rawDraft)
            ? (rawDraft as Record<string, unknown>)
            : null;
        const baseSubject = p.subject ? fill(p.subject) : "";
        const baseText = fill(p.text);
        const activeTone =
          typeof draftObj?.tone === "number" && p.tones && draftObj.tone >= 0 && draftObj.tone < p.tones.length
            ? draftObj.tone
            : null;
        const subject =
          typeof draftObj?.subject === "string"
            ? draftObj.subject.slice(0, 180)
            : activeTone !== null && p.tones?.[activeTone]?.subject
              ? fill(p.tones[activeTone].subject)
              : baseSubject;
        const text =
          typeof draftObj?.text === "string"
            ? draftObj.text.slice(0, 2000)
            : activeTone !== null && p.tones?.[activeTone]
              ? fill(p.tones[activeTone].text)
              : baseText;
        const edited = text !== baseText || subject !== baseSubject;
        if (edited) {
          edits.push(`${studio.channelLabels[p.channel]}: "${text.replace(/\s+/g, " ").trim().slice(0, 90)}"`);
        }
        const approveSay = (
          p.approveSay ? `${fill(p.approveSay)}: ${text}` : studio.channelDraftSay(p.channel, subject, text)
        ).slice(0, BLOCK_LIMITS.sendChars);
        return {
          key,
          kind: "channel_draft",
          stateKey,
          channel: p.channel,
          channelLabel: studio.channelLabels[p.channel],
          from: p.from ?? "",
          to: p.to ?? "",
          subject,
          baseSubject,
          attachment: p.attachment ?? "",
          tones: (p.tones ?? []).map((x) => ({
            label: x.label,
            text: fill(x.text),
            ...(x.subject ? { subject: fill(x.subject) } : {}),
          })),
          activeTone,
          text,
          baseText,
          editable: p.editable !== false,
          edited,
          approveLabel: p.approveLabel || studio.approveSend,
          approveSay,
          words: {
            fromLabel: studio.fromLabel,
            toLabel: studio.toLabel,
            draftBadge: studio.draftBadge,
            subjectLabel: studio.subjectLabel,
            attachmentPrefix: studio.attachmentPrefix,
            tonePrefix: studio.tonePrefix,
            edit: studio.edit,
            doneEditing: studio.doneEditing,
            reset: studio.reset,
            edited: studio.edited,
          },
        };
      }
      case "meeting_actions": {
        const { k: stateKey, v: rawMeet } = stateOf("meet", key, p.name);
        const meetObj =
          typeof rawMeet === "object" && rawMeet !== null && !Array.isArray(rawMeet)
            ? (rawMeet as Record<string, unknown>)
            : null;
        const validIds = new Set(p.items.map((x) => x.id));
        const selectedSet = new Set(
          Array.isArray(meetObj?.selected)
            ? meetObj.selected.filter((x): x is string => typeof x === "string" && validIds.has(x))
            : p.items.filter((x) => x.selected !== false).map((x) => x.id),
        );
        const overrides =
          typeof meetObj?.overrides === "object" && meetObj.overrides !== null && !Array.isArray(meetObj.overrides)
            ? (meetObj.overrides as Record<string, unknown>)
            : {};
        const items = p.items.map((x) => {
          const ov = overrides[x.id];
          const ovObj =
            typeof ov === "object" && ov !== null && !Array.isArray(ov) ? (ov as Record<string, unknown>) : null;
          return {
            id: x.id,
            text: fill(x.text),
            owner: typeof ovObj?.owner === "string" ? ovObj.owner.slice(0, 40) : (x.owner ?? ""),
            due: typeof ovObj?.due === "string" ? ovObj.due.slice(0, 32) : (x.due ?? ""),
            selected: selectedSet.has(x.id),
          };
        });
        const chosen = items.filter((x) => x.selected);
        const pt = words.locale.toLowerCase().startsWith("pt");
        const owners = p.owners ?? [
          ...new Set(items.map((x) => x.owner).filter(Boolean)),
          ...(pt ? ["Você"] : ["You"]),
        ];
        const dates = p.dates ?? [
          ...new Set(items.map((x) => x.due).filter(Boolean)),
          ...(pt ? ["Hoje", "Amanhã", "Sex"] : ["Today", "Tomorrow", "Fri"]),
        ];
        const commitSay = (
          p.commitSay
            ? `${fill(p.commitSay)}: ${chosen.map((x) => `${x.text} (${x.owner}, ${x.due})`).join(" | ")}`
            : chosen.length > 0
              ? studio.meetingCommitSay(chosen)
              : ""
        ).slice(0, BLOCK_LIMITS.sendChars);
        return {
          key,
          kind: "meeting_actions",
          stateKey,
          label: p.label ?? "",
          duration: p.duration ?? "",
          decisions: p.decisions ?? [],
          owners: [...new Set(owners)].slice(0, 12),
          dates: [...new Set(dates)].slice(0, 8),
          items,
          selectedCount: chosen.length,
          commitLabel:
            p.commitLabel || (chosen.length > 0 ? studio.createTasksCount(chosen.length) : studio.noTaskSelected),
          commitSay,
          words: { decisionsLabel: studio.decisionsLabel },
        };
      }
      case "scope_builder": {
        const r = resolveScopeBuilder(p, state);
        const curr = p.currency ?? "brl";
        const fmtMoney = (n: number) => {
          const val = new Intl.NumberFormat(words.locale, { maximumFractionDigits: 0 }).format(n);
          return curr === "usd" ? `US$ ${val}` : curr === "eur" ? `€ ${val}` : `R$ ${val}`;
        };
        return {
          key,
          kind: "scope_builder",
          name: p.name,
          stateKey: r.stateKey,
          label: p.label ?? "",
          currency: curr,
          items: p.items.map((x) => ({
            id: x.id,
            title: x.title,
            desc: x.desc ? fill(x.desc) : "",
            price: x.price,
            shownPrice: fmtMoney(x.price),
            selected: r.picked.has(x.id),
          })),
          selectedIds: r.selectedIds,
          selectedCount: r.selectedCount,
          subtotal: r.subtotal,
          shownSubtotal: fmtMoney(r.subtotal),
          words: {
            subtotalLabel: studio.subtotalLabel,
            includedModules: studio.includedModules(r.selectedCount),
          },
        };
      }
      case "compare": {
        const evalSide = (s: CompareSide, sideKey: string, fallbackId: string) => ({
          id: s.id ?? fallbackId,
          badge: s.badge ?? (fallbackId === "left" ? studio.optionALabel : studio.optionBLabel),
          title: fill(s.title),
          body: s.body ? fill(s.body) : "",
          tone: s.tone ?? "muted",
          metrics: (s.metrics ?? []).map((m, idx) => ({
            label: m.label,
            text: formatBlockValue(read(m.value, `${sideKey}.${idx}`), m.format, m.unit, words),
          })),
        });
        const left = evalSide(p.left, `${key}.left`, "left");
        const right = evalSide(p.right, `${key}.right`, "right");
        const selectedRaw = p.name ? toText(values[p.name]) : "";
        const pickedSide = selectedRaw === right.id ? right : selectedRaw === left.id ? left : null;
        return {
          key,
          kind: "compare",
          name: p.name ?? null,
          label: p.label ?? "",
          selectable: p.selectable === true && !!p.name,
          selected: pickedSide ? pickedSide.id : null,
          left,
          right,
          chooseLabel: p.chooseLabel || (pickedSide ? studio.chooseOption(pickedSide.badge) : ""),
          chooseSay: pickedSide
            ? (p.chooseSay ? fill(p.chooseSay) : studio.compareChooseSay(pickedSide.badge, pickedSide.title)).slice(
                0,
                BLOCK_LIMITS.sendChars,
              )
            : "",
          words: { optionA: studio.optionALabel, optionB: studio.optionBLabel },
        };
      }
      case "checklist": {
        const { k: stateKey, v: rawChk } = stateOf("chk", key, p.name);
        const map =
          typeof rawChk === "object" && rawChk !== null && !Array.isArray(rawChk)
            ? (rawChk as Record<string, unknown>)
            : {};
        let doneCount = 0;
        let pendingCount = 0;
        let blockedCount = 0;
        const items = p.items.map((x) => {
          const ov = map[x.id];
          const status: ChecklistStatus = CHECKLIST_STATUSES.includes(ov as ChecklistStatus)
            ? (ov as ChecklistStatus)
            : (x.status ?? "pending");
          if (status === "done") doneCount++;
          else if (status === "blocked") blockedCount++;
          else pendingCount++;
          return {
            id: x.id,
            text: fill(x.text),
            owner: x.owner ?? "",
            status,
            note: x.note ? fill(x.note) : "",
          };
        });
        const openItems = items.filter((x) => x.status !== "done");
        const allReady = openItems.length === 0;
        const pct = items.length > 0 ? Math.round((doneCount / items.length) * 100) : 100;
        return {
          key,
          kind: "checklist",
          stateKey,
          label: p.label ?? "",
          items,
          doneCount,
          pendingCount,
          blockedCount,
          pct,
          allReady,
          readyLabel: p.readyLabel || studio.approveLaunch,
          readySay: (p.readySay ? fill(p.readySay) : studio.checklistReadySay).slice(0, BLOCK_LIMITS.sendChars),
          nudgeLabel: p.nudgeLabel || studio.nudgePending(openItems.length),
          nudgeSay: (p.nudgeSay ? fill(p.nudgeSay) : studio.checklistNudgeSay(openItems)).slice(
            0,
            BLOCK_LIMITS.sendChars,
          ),
          words: {
            readyBadge: studio.readyBadge(doneCount, items.length),
            statusDone: studio.statusDone,
            statusPending: studio.statusPending,
            statusBlocked: studio.statusBlocked,
          },
        };
      }
      case "references": {
        const { k: stateKey, v: rawRefs } = stateOf("refs", key, p.name);
        const validIds = new Set(p.items.map((x) => x.id));
        const savedSet = new Set(
          Array.isArray(rawRefs)
            ? rawRefs.filter((x): x is string => typeof x === "string" && validIds.has(x))
            : p.items.filter((x) => x.saved).map((x) => x.id),
        );
        const items = p.items.map((x) => ({
          id: x.id,
          source: x.source,
          title: fill(x.title),
          format: x.format ?? "",
          insight: x.insight ? fill(x.insight) : "",
          url: x.url ?? "",
          saved: savedSet.has(x.id),
        }));
        const chosen = items.filter((x) => x.saved);
        return {
          key,
          kind: "references",
          stateKey,
          label: p.label ?? "",
          items,
          savedCount: chosen.length,
          useLabel: p.useLabel || studio.applyRefs(chosen.length),
          useSay:
            chosen.length > 0
              ? (p.useSay ? fill(p.useSay) : studio.referencesUseSay(chosen)).slice(0, BLOCK_LIMITS.sendChars)
              : "",
          words: {
            saveRef: studio.saveRef,
            savedRef: studio.savedRef,
            savedCount: studio.savedRefsCount(chosen.length),
            openLinkLabel: studio.openLinkLabel,
          },
        };
      }
      case "source":
        return { key, kind: "source", service: p.service, title: p.title, count: p.count ?? "" };
      case "agenda":
        return {
          key,
          kind: "agenda",
          items: p.items.map((x) => ({ time: x.time, title: x.title, sub: x.sub ?? "", tone: x.tone ?? "blue" })),
          note: p.note ?? "",
          link: p.link ?? null,
        };
      case "video_templates": {
        const w = videoTemplateWords(words.locale);
        const items = p.items.map((x) => ({
          id: x.id,
          name: x.name,
          summary: x.summary ?? "",
          aspect: x.aspect,
          previewUrl: x.previewUrl,
          tags: (x.tags ?? []).slice(0, 3),
          recommended: x.id === p.recommended,
          say: w.pick(x.name, x.id),
        }));
        return {
          key,
          kind: "video_templates",
          label: p.label ?? "",
          prompt: p.prompt ?? "",
          allowReference: p.allowReference !== false,
          items: [...items.filter((x) => x.recommended), ...items.filter((x) => !x.recommended)],
          words: { use: w.use, recommended: w.recommended, reference: w.reference, referenceSay: w.referenceSay },
        };
      }
    }
    return null;
  };

  const shown = parts(spec.parts, "parts");
  // The only button showing is the block's main action, as in the kit.
  const allButtons: BlockViewButton[] = [];
  const gather = (list: BlockViewPart[]) => {
    for (const p of list) {
      if (p.kind === "actions") allButtons.push(...p.buttons);
      if ("parts" in p) gather(p.parts);
    }
  };
  gather(shown);
  if (allButtons.length === 1) (allButtons[0] as BlockViewButton).lead = true;
  const editSuffix = edits.length > 0 ? ` (${studio.editsSummaryPrefix}: ${edits.join(" | ")})` : "";
  if (editSuffix) {
    for (const b of allButtons) {
      if (b.say) b.say = `${b.say}${editSuffix}`.slice(0, BLOCK_LIMITS.sendChars);
    }
  }

  let send: BlockView["send"] = null;
  if (spec.send) {
    const baseSend = fill(spec.send.text).replace(/\s+/g, " ").trim();
    const text = (baseSend && editSuffix ? `${baseSend}${editSuffix}` : baseSend).slice(0, BLOCK_LIMITS.sendChars);
    const ready = (spec.send.needs ?? []).every((n) => truthy(values[n])) && text !== "";
    send = { label: spec.send.label, text, ready, hint: ready ? "" : (spec.send.hint ?? "") };
  }
  return { parts: shown, send, values, errors };
}

/**
 * A spec checked and drawn once from its starting state: the server's last check before a block is shown. Returns
 * what went wrong (formulas that fail on the block's own data), for the agent to fix.
 */
export function dryRunBlock(spec: BlockSpec): string[] {
  try {
    return viewBlock(compileBlock(spec), {}, { locale: "en", thousand: "k" }).errors;
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
}

/** The values a person's change would set: an input's new value, clamped to what the part takes. */
export function inputValue(part: BlockViewPart, raw: unknown): Value | undefined {
  switch (part.kind) {
    case "slider":
      return clampStep(toNumber(raw as Value), part.min, part.max, part.step);
    case "choice":
      return typeof raw === "string" && part.options.includes(raw) ? raw : undefined;
    case "field":
      if (part.input === "number") {
        const s = typeof raw === "string" ? raw.trim() : String(raw ?? "");
        return s === "" ? "" : toNumber(s);
      }
      return typeof raw === "string" ? raw.slice(0, BLOCK_LIMITS.text) : undefined;
    case "switch":
      return raw === true;
    case "hooks":
      return typeof raw === "string" && part.items.some((x) => x.text === raw) ? raw : undefined;
    case "ideas": {
      if (!Array.isArray(raw)) return undefined;
      const valid = new Set(part.items.map((x) => x.id));
      return [...new Set(raw.filter((x): x is string => typeof x === "string" && valid.has(x)))];
    }
    case "scope_builder":
    case "references": {
      if (!Array.isArray(raw)) return undefined;
      const valid = new Set(part.items.map((x) => x.id));
      return [...new Set(raw.filter((x): x is string => typeof x === "string" && valid.has(x)))];
    }
    case "compare": {
      if (typeof raw !== "string") return undefined;
      return raw === part.left.id || raw === part.right.id ? raw : undefined;
    }
    default:
      return undefined;
  }
}

/** The server actions a spec's buttons name (`act`), in order: the actions its card must hold. */
export function specActs(spec: BlockSpec): string[] {
  const out: string[] = [];
  const walk = (parts: BlockPart[]) => {
    for (const p of parts) {
      if (p.type === "actions") for (const b of p.buttons) if (b.act && !out.includes(b.act)) out.push(b.act);
      if ("parts" in p && p.parts) walk(p.parts);
    }
  };
  walk(spec.parts);
  return out;
}

export type BlockCapability = "science" | "solid";

export function blockCapabilities(spec: BlockSpec): Set<BlockCapability> {
  const found = new Set<BlockCapability>();
  const walk = (parts: BlockPart[]) => {
    for (const p of parts) {
      if (p.type === "note") {
        if (p.science) found.add("science");
        if (p.solid) found.add("solid");
      }
      if ("parts" in p && p.parts) walk(p.parts);
    }
  };
  walk(spec.parts);
  return found;
}

/** The words a block shows, as plain text: what search finds when a person keeps it in the Drive. */
export function blockSpecText(spec: BlockSpec, state: Record<string, unknown> = {}): string {
  const out: string[] = [];
  const walk = (parts: BlockPart[]) => {
    for (const p of parts) {
      if ("label" in p && typeof p.label === "string") out.push(p.label);
      if ("text" in p && typeof p.text === "string") out.push(p.text);
      if (p.type === "note" && p.science) out.push(...p.science.steps);
      if (p.type === "list") out.push(...p.items);
      if (p.type === "diagram") {
        const reading = diagramReading(currentDiagram(p, state));
        out.push(p.description, ...reading.nodes.map((node) => node.text), ...reading.edges.map((edge) => edge.text));
      }
      if (p.type === "choice") out.push(...p.options);
      if (p.type === "card" && p.sub) out.push(p.sub);
      if (p.type === "stats") out.push(...p.items.map((s) => s.label));
      if (p.type === "table") out.push(...p.columns.map((c) => c.label));
      if (p.type === "actions") out.push(...p.buttons.map((b) => b.label));
      if (p.type === "tags") out.push(...p.items);
      if (p.type === "hooks") for (const x of p.items) out.push(x.angle, x.text);
      if (p.type === "ideas") {
        if (p.note) out.push(p.note);
        for (const x of p.items)
          out.push(x.format, x.title, ...[x.funnel, x.thesis, x.signal, x.owner].filter((y): y is string => !!y));
      }
      if (p.type === "slides")
        for (const x of p.items) out.push(x.title, ...[x.text, x.art].filter((y): y is string => !!y));
      if (p.type === "poster")
        out.push(p.title, ...[p.eyebrow, p.sub, p.button, p.art].filter((x): x is string => !!x));
      if (p.type === "fields") for (const x of p.items) out.push(x.label, x.value);
      if (p.type === "timeline") {
        if (p.pace) out.push(p.pace);
        if (p.style) out.push(p.style);
        for (const x of p.items) out.push(x.text, ...[x.stage, x.note, x.screen].filter((y): y is string => !!y));
      }
      if (p.type === "schedule_grid") {
        if (p.account) out.push(p.account);
        for (const x of p.items)
          out.push(x.day, x.title, ...[x.format, x.funnel, x.owner].filter((y): y is string => !!y));
      }
      if (p.type === "art_review") {
        if (p.account) out.push(p.account);
        for (const v of p.variants) out.push(v.label, ...[v.eyebrow, v.title, v.sub].filter((y): y is string => !!y));
      }
      if (p.type === "ad_preview") {
        out.push(p.account, p.headline, ...[p.badge, p.body, p.cta, p.format, p.art].filter((y): y is string => !!y));
        for (const m of p.metrics ?? []) out.push(m.label);
      }
      if (p.type === "channel_draft") {
        out.push(p.channel, p.text, ...[p.to, p.subject, p.attachment].filter((y): y is string => !!y));
        for (const t of p.tones ?? []) out.push(t.label, t.text);
      }
      if (p.type === "meeting_actions") {
        if (p.decisions) out.push(...p.decisions);
        for (const x of p.items) out.push(x.text, ...[x.owner, x.due].filter((y): y is string => !!y));
      }
      if (p.type === "scope_builder") {
        for (const x of p.items) out.push(x.title, ...[x.desc].filter((y): y is string => !!y));
      }
      if (p.type === "compare") {
        for (const side of [p.left, p.right]) {
          out.push(side.title, ...[side.badge, side.body].filter((y): y is string => !!y));
          for (const m of side.metrics ?? []) out.push(m.label);
        }
      }
      if (p.type === "checklist") {
        for (const x of p.items) out.push(x.text, ...[x.owner, x.note].filter((y): y is string => !!y));
      }
      if (p.type === "references") {
        for (const x of p.items) out.push(x.source, x.title, ...[x.format, x.insight].filter((y): y is string => !!y));
      }
      if (p.type === "source") out.push(p.title);
      if (p.type === "agenda") {
        for (const x of p.items) out.push(x.title, ...(x.sub ? [x.sub] : []));
        if (p.note) out.push(p.note);
      }
      if (p.type === "video_templates") {
        if (p.prompt) out.push(p.prompt);
        for (const x of p.items) out.push(x.name, ...(x.summary ? [x.summary] : []), ...(x.tags ?? []));
      }
      if ("parts" in p && p.parts) walk(p.parts);
    }
  };
  walk(spec.parts);
  if (spec.send) out.push(spec.send.label);
  return out.join("\n");
}

export function findDiagram(spec: BlockSpec, name: string): DiagramSpec | undefined {
  const find = (parts: BlockPart[]): DiagramSpec | undefined => {
    for (const part of parts) {
      if (part.type === "diagram" && part.name === name) return part;
      if ("parts" in part && part.parts) {
        const child = find(part.parts);
        if (child) return child;
      }
    }
  };
  return find(spec.parts);
}
