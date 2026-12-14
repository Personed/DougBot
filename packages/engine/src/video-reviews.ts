import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ApprovalPortal,
  type BlobStore,
  type FileBackup,
  firstWords,
  type ImagePreview,
  type LightCopy,
  type PubSub,
  type SpeechEngine,
  StorageError,
  speechEnginesFor,
  type VideoCopies,
} from "@talos/adapters";
import { and, asc, type Database, desc, eq, inArray, isNull, ne, schema, sql } from "@talos/db";
import { type ArtifactActor, type ArtifactDeps, storedFileOfArtifact } from "./artifacts";
import { recordAudit } from "./audit";
import { rangePart } from "./byte-range";
import { requireChannelAccess } from "./channels";
import { deliverNotice, publishDelivery } from "./delivery";
import type { PageMeasurer } from "./design-check";
import {
  afterApproveOf,
  attachApprovedCoverToVideo,
  attachCoverToPendingVideoReview,
  cardCaptionOf,
  designDeliverSkipReason,
  inspectDesignDelivery,
} from "./design-delivery";
import { decidePersonVideo, POST_CAPTION_CHARS } from "./editor-delivery";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { lightKey } from "./file-reader";
import { postPersonMessage } from "./messages";
import { getMembership, requireActiveMembership } from "./organizations";
import { enqueue } from "./outbox";
import { type ReviewCardLink, resolveReviewCard } from "./portal-card-links";
import { syncTaskForReviewEvent } from "./portal-task-apply";
import { liveArtifactIds } from "./review-files";
import { approvedOnCard } from "./review-gate";
import { latestRounds, type ReviewRoundView, roundsOf, seeRounds } from "./review-rounds";
import { ACTIVE_RUN_STATUSES } from "./run-inbox";
import { replyThreadOf } from "./runs";
import { readRefusal } from "./standing";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import { untrustedBlock } from "./untrusted";
import {
  parseVideoTimeline,
  SET_REVIEW_TIMELINE_TOOL,
  TIMELINE_JSON_SCHEMA,
  type VideoTimelineProject,
} from "./video-timeline";
import type { WhatsAppDeps } from "./whatsapp/accounts";
import { personCardPlace } from "./works";

const {
  agents,
  artifacts,
  artifactVersions,
  channelMembers,
  channels,
  users,
  videoReviewNotes,
  videoReviews,
  videoReviewVersions,
} = schema;
type VideoReviewStatus = schema.VideoReviewStatus;

/**
 * Video review (docs/adr/doug-0007-video-review.md): an agent sends a video it made for the team's review with
 * `send_for_review`; people play it, pin notes to a second of a version (typed or said), then approve it or ask for
 * changes. The decision goes back to the agent as a message from the person who decided, in the conversation the video
 * came from, with every note of that version: the agent makes the next version and sends it with the same review.
 * The apps read a review again every few seconds while it is open: no realtime event of its own.
 */

export const SEND_FOR_REVIEW_TOOL = "send_for_review";
export const SET_REVIEW_BRIEF_TOOL = "set_review_brief";
/** The design piece's tool (`design-reviews.ts`), named here for the decision's words. */
export const DESIGN_TOOL_NAME = "send_design_for_review";
/** The most a brief says. */
export const REVIEW_BRIEF_CHARS = 6000;
/** The most links a review shows. */
export const REVIEW_LINKS = 8;

/** A video file, by the name it was stored with: what a phone's browser plays. */
const VIDEO_NAME = /\.(mp4|m4v|mov|webm)$/i;
/** The most a note says, typed or transcribed. */
export const REVIEW_NOTE_CHARS = 4000;
/** The longest voice note: a few sentences about one moment. */
export const REVIEW_VOICE_BYTES = 25 * 1024 * 1024;
/** The most files and links one note carries. */
export const REVIEW_NOTE_ATTACHMENTS = 8;
/** The most slides a design piece has: a carousel holds 20, a sales deck (doug-0010) runs to 40 or more. */
export const DESIGN_PAGES = 60;

export interface VideoReviewDeps {
  db: Database;
  pubsub: PubSub;
  artifacts: ArtifactDeps;
  /** Speech-to-text engines (ADR 0100), for voice notes; none: voice notes are refused. */
  engines: () => SpeechEngine[];
  /** The app's address, for the review's link the agent posts. */
  publicUrl: string;
  /** Makes a version's light copy for phones (ffmpeg on the server); absent: the apps play the original. */
  lightCopy?: LightCopy | null;
  /** Makes a design slide's light preview (WebP/JPEG via ffmpeg); absent: the apps receive the original. */
  imagePreview?: ImagePreview | null;
  /** The approval portal, where an approved design piece goes (doug-0010 §8); absent: the agent delivers it. */
  portal?: ApprovalPortal | null;
  /** Copies made from a file on disk (a master of up to 2 GB): the light one and the post's (doug-0012). */
  videoCopies?: VideoCopies | null;
  /** Where an editor's approved final gets its second copy (doug-0012); absent: the workspace's storage only. */
  backup?: FileBackup | null;
  /** The workspace's WhatsApp numbers, where a person is told of the changes asked of them (doug-0012 §11). */
  whatsapp?: Pick<WhatsAppDeps, "db" | "gateway" | "metaGateway" | "keyWrappers"> | null;
  /** Measures a design piece's page before review (the server's browser, doug-0010 addendum 2026-12-09); absent: unchecked. */
  pageMeasurer?: PageMeasurer | null;
}

/** The job that makes a version's light copy, in the background after it arrives. */
export const REVIEW_LIGHT_JOB = "video_review.light";
/** The largest original read whole for the player when no `Range` comes (an editor's master past it redirects). */
const LIGHT_SOURCE_BYTES = 600 * 1024 * 1024;
/**
 * The largest original read whole, in one request to the store, for its light copy: a bucket's single read has 15 s,
 * which a file of a few hundred MB from a storage server outlasts ("aborted"). Past this the copy is made from disk,
 * the file streamed to it.
 */
const WHOLE_READ_BYTES = 32 * 1024 * 1024;
/** A light copy that failed is tried again when its review is opened, at most this often. */
const LIGHT_RETRY_MS = 6 * 60 * 60_000;

export interface VideoReviewVersionView {
  version: number;
  artifactId: string;
  note: string;
  /** Its light copy is ready: the apps play it unless the person asks for the original (HD). */
  light: boolean;
  /** A design version's slides (picture files), in order; [] for a video or a page edited by hand. */
  pages: string[];
  /** 1-based slide numbers in `pages` whose file was trashed or removed from storage. */
  missingPages: number[];
  /** A design version has an editable page (`…/versions/{version}/source`). */
  source: boolean;
  /** Who made this version in the editor; null: the agent sent it. */
  editedBy: { id: string; name: string } | null;
  /** The version's edit was kept as a timeline (`…/versions/{version}/timeline`, `video-timeline.ts`). */
  hasTimeline: boolean;
  createdAt: string;
}

/** What a note is about, as the reviewer tagged it: a video's kinds, then a design piece's (`layout`, `image`, `type`). */
export const REVIEW_NOTE_KINDS = [
  "cut",
  "text",
  "motion",
  "sound",
  "color",
  "broll",
  "other",
  "layout",
  "image",
  "type",
] as const;
export type ReviewNoteKind = (typeof REVIEW_NOTE_KINDS)[number];
const KIND_WORDS: Record<ReviewNoteKind, string> = {
  cut: "Corte/ritmo",
  text: "Texto/legenda",
  motion: "Movimento",
  sound: "Som/trilha",
  color: "Cor",
  broll: "Cards/B-roll",
  other: "Outro",
  layout: "Layout",
  image: "Imagem",
  type: "Tipografia",
};

export interface VideoReviewNoteView {
  id: string;
  version: number;
  atMs: number | null;
  endMs: number | null;
  /** The slide of a design piece, from 1; null: a video, or the whole piece. */
  page: number | null;
  kind: ReviewNoteKind | null;
  x: number | null;
  y: number | null;
  body: string;
  attachments: schema.VideoReviewAttachment[];
  voice: boolean;
  author: { id: string; name: string } | null;
  /** The client wrote it at the approval portal (doug-0012 §12): `author` is their name, with no id. */
  fromClient: boolean;
  sent: boolean;
  createdAt: string;
}

export interface VideoReviewSummary {
  id: string;
  /** A `video`, or a `design` piece (docs/adr/doug-0010-design-review.md). */
  medium: schema.ReviewMedium;
  title: string;
  client: string;
  status: VideoReviewStatus;
  /** Why a review was archived automatically (`files_removed`), or null. */
  archivedReason: string | null;
  version: number;
  artifactId: string | null;
  /** A design piece's first slide, from its newest version that has pictures: what lists and cards show. */
  cover: string | null;
  /** Which version `cover` belongs to (so clients can request its slide 1 preview); null for videos or no pictures. */
  coverVersion: number | null;
  /** Earlier standalone files from the same review, newest first. */
  earlierFiles: { id: string; version: number }[];
  /** How many slides `coverVersion` has: the apps show a design piece as the post it becomes, one slide after another. */
  pageCount: number;
  /**
   * Whose post it is, as the apps draw it: the Gestão client's name and Instagram handle when the piece is for one,
   * else the client the agent named (no handle); null: nobody named.
   */
  account: { name: string; handle: string | null } | null;
  agent: { id: string; name: string; handle: string } | null;
  /** A person of the team who sent it from a task (docs/adr/doug-0012-editor-delivery.md); null: an agent did. */
  sender: { id: string; name: string } | null;
  /** The task it delivers, when sent from one. */
  taskId: string | null;
  /** That task's number and title, and this video's number among its videos (doug-0012 §13). */
  taskNumber: number | null;
  taskTitle: string | null;
  taskPart: number | null;
  /** A person's review: the newest round of changes asked of them, with when they saw and answered it. */
  round: ReviewRoundView | null;
  channelId: string;
  threadId: string | null;
  openNotes: number;
  updatedAt: string;
  createdAt: string;
}

export interface VideoReviewView extends VideoReviewSummary {
  /**
   * A design piece's client at the approval portal, and what an approval means for it (doug-0010 §8). `caption`: what
   * goes up with the post, the one confirmed on approval or else its card's; known only before it went up.
   */
  portal: { client: string; afterApprove: "portal" | "direct"; caption?: string } | null;
  /** What happened at the portal after the approval; null: nothing yet. */
  delivery: Record<string, unknown> | null;
  /** A person's video: its post's cover and caption, each approved or not (doug-0012). */
  post: schema.ReviewPost;
  /** The approved original kept as the final, and its backup; null: not yet. */
  final: Record<string, unknown> | null;
  /** The task it delivers, and where its post stands at the portal (the card's stage); null: not from a task. */
  task: { id: string; number: number; title: string; stage: string | null } | null;
  /** Every round of changes asked of the person who sent it: the log (doug-0012 §10). */
  rounds: ReviewRoundView[];
  brief: string;
  links: schema.VideoReviewLink[];
  versions: VideoReviewVersionView[];
  notes: VideoReviewNoteView[];
  decidedBy: { id: string; name: string } | null;
  decidedAt: string | null;
}

export const reviewPath = (orgId: string, reviewId: string) => `/org/${orgId}/review/${reviewId}`;

/** Where a portal task's post stands, as the last pass saw its card (ADR 9001 §11); null: not a portal task. */
export function portalStageOfTask(source: unknown): string | null {
  const s = (source ?? {}) as { type?: string; synced?: { card?: { stage?: unknown } } };
  return s.type === "portal" && typeof s.synced?.card?.stage === "string" ? s.synced.card.stage : null;
}

/**
 * Where a person's video stands with the client: its own post's column, kept by the portal's tick
 * (`syncEditorStages`); until the first read, the task's card's, when that card is this video's (a task may have
 * several videos, each its own post: doug-0012 §13).
 */
export function clientStageOf(
  review: { delivery: Record<string, unknown> | null; portalCard: string | null },
  taskSource: unknown,
): string | null {
  const stage = review.delivery?.stage;
  if (typeof stage === "string") return stage;
  const card = (taskSource as { cardId?: unknown } | null)?.cardId;
  return review.portalCard && review.portalCard === card ? portalStageOfTask(taskSource) : null;
}

/** `83.4 s` → `1:23`; a note about the whole video has no time. */
export function timecode(ms: number | null): string {
  if (ms === null) return "geral";
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const two = (n: number) => String(n).padStart(2, "0");
  // Tenths too: an editor lands a fix within a frame or two of where the reviewer paused.
  const tenth = Math.floor((Math.max(0, ms) % 1000) / 100);
  return h > 0 ? `${h}:${two(m % 60)}:${two(s % 60)}.${tenth}` : `${m}:${two(s % 60)}.${tenth}`;
}

/** Where on the picture, as the agent reads it: ` [na tela: 62% da largura, 30% da altura]`. */
function spot(x: number | null, y: number | null, on = "na tela"): string {
  if (x === null || y === null) return "";
  return ` [${on}: ${Math.round(x * 100)}% da largura, ${Math.round(y * 100)}% da altura]`;
}

/** `0:06.4` or `0:06.4–0:09.1`, as the agent reads where a note is; on a design piece `lâmina 2`. */
function where(atMs: number | null, endMs: number | null, page: number | null = null): string {
  if (page !== null) return `lâmina ${page}`;
  return endMs !== null && atMs !== null ? `${timecode(atMs)}–${timecode(endMs)}` : timecode(atMs);
}

const cleanText = (text: string) => text.replace(/\r\n?/g, "\n").trim().slice(0, REVIEW_NOTE_CHARS);

/** Links a reviewer can open: http(s) only, a short label each, at most `REVIEW_LINKS`. */
export function cleanLinks(links: unknown): schema.VideoReviewLink[] {
  if (!Array.isArray(links)) return [];
  const out: schema.VideoReviewLink[] = [];
  for (const link of links) {
    if (!link || typeof link !== "object") continue;
    const { label, url } = link as Record<string, unknown>;
    if (typeof url !== "string") continue;
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
    const name = typeof label === "string" && label.trim() ? label.trim().slice(0, 60) : parsed.hostname;
    out.push({ label: name, url: parsed.toString() });
    if (out.length >= REVIEW_LINKS) break;
  }
  return out;
}

/** What a file is, by its name: the agent reads "imagem" or "vídeo", the page draws a thumbnail. */
function mediaOf(name: string): "image" | "video" | "audio" | "other" {
  if (/\.(jpe?g|png|webp|gif|heic|heif|avif|bmp|tiff?)$/i.test(name)) return "image";
  if (/\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(name)) return "video";
  if (/\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(name)) return "audio";
  return "other";
}

/**
 * A note's attachments as stored: files must be files of the review's conversation (the page uploads them there, so
 * the agent reaches them with `import_file`), links http(s) only.
 */
async function cleanAttachments(
  db: Database,
  orgId: string,
  channelId: string,
  raw: unknown,
): Promise<schema.VideoReviewAttachment[]> {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ValidationError("attachments must be a list", "video_review.bad_attachment");
  if (raw.length > REVIEW_NOTE_ATTACHMENTS) {
    throw new ValidationError(`At most ${REVIEW_NOTE_ATTACHMENTS} attachments a note`, "video_review.bad_attachment");
  }
  const ids = raw
    .map((a) => (a && typeof a === "object" ? (a as Record<string, unknown>).artifactId : undefined))
    .filter((id): id is string => typeof id === "string");
  const found = ids.length
    ? await db
        .select({ id: artifacts.id, title: artifacts.title, channelId: artifacts.channelId, kind: artifacts.kind })
        .from(artifacts)
        .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, ids), isNull(artifacts.deletedAt)))
    : [];
  const out: schema.VideoReviewAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const a = item as Record<string, unknown>;
    if (typeof a.artifactId === "string") {
      const file = found.find((f) => f.id === a.artifactId);
      if (!file || file.channelId !== channelId || file.kind !== "file") {
        throw new ValidationError("That file is not in this video's conversation", "video_review.bad_attachment");
      }
      if (out.some((o) => o.type === "file" && o.artifactId === file.id)) continue;
      const name = (typeof a.name === "string" && a.name.trim() ? a.name.trim() : file.title).slice(0, 200);
      out.push({ type: "file", artifactId: file.id, name, media: mediaOf(name) });
    } else if (typeof a.url === "string") {
      const [link] = cleanLinks([{ url: a.url, label: typeof a.label === "string" ? a.label : "" }]);
      if (!link) throw new ValidationError("A link must start with http:// or https://", "video_review.bad_attachment");
      if (out.some((o) => o.type === "link" && o.url === link.url)) continue;
      out.push({ type: "link", url: link.url, label: link.label.slice(0, 120) });
    }
  }
  return out;
}

const cleanBrief = (text: string) => text.replace(/\r\n?/g, "\n").trim().slice(0, REVIEW_BRIEF_CHARS);

// ---------- the agent's side ----------

export interface SendForReviewInput {
  artifactId: string;
  title?: string;
  client?: string;
  note?: string;
  /** A review it sent before: this is its next version. */
  reviewId?: string;
  /** What was asked, and whether there was direction; kept when a next version leaves it out. */
  brief?: string;
  links?: unknown;
  /** The group the review lives in, by name; absent: this conversation (`reviewPlace`). */
  channel?: string;
  /** The version's edit as a multi-track timeline (`parseVideoTimeline`); absent: none kept. */
  timeline?: unknown;
  /** The Gestão card the video is for, by its id or its link (docs/adr/doug-0162-manual-client-approval-upload.md). */
  card?: string;
  /** The Gestão task it is for (`#125`), which gives its card. */
  task?: string;
  /** The portal's client id, when there is no card. */
  portalClient?: string;
}

/**
 * The agent sends a video for review, or the next version of one it sent. The file must be a video the agent sees
 * from this conversation (a file it uploaded here, or one of the Drive).
 */
export async function sendForReview(
  deps: VideoReviewDeps,
  ctx: Pick<ToolContext, "orgId" | "agentId" | "runId" | "channelId" | "threadRootId" | "triggerMessageId">,
  input: SendForReviewInput,
): Promise<{ review: VideoReviewSummary; link: string; created: boolean }> {
  const actor: ArtifactActor = {
    type: "agent",
    agentId: ctx.agentId,
    channelId: ctx.channelId,
    threadId: replyThreadOf(ctx),
    runId: ctx.runId,
  };
  const file = await storedFileOfArtifact(deps.artifacts, actor, ctx.orgId, input.artifactId);
  if (!VIDEO_NAME.test(file.name)) {
    throw new ValidationError(`${file.name} is not a video (.mp4, .mov, .m4v or .webm)`, "video_review.not_video");
  }
  const note = cleanText(input.note ?? "");
  // Checked before anything is written: a bad timeline sends nothing.
  const timeline = input.timeline !== undefined ? parseVideoTimeline(input.timeline) : null;
  const now = new Date();
  const created = !input.reviewId;
  // Its Gestão card, so the approved version is saved on it (never uploaded to the client on its own, doug-0162).
  const link = await resolveReviewCard(deps.db, ctx.orgId, ctx, {
    card: input.card,
    task: input.task,
    portalClient: input.portalClient,
  });
  let versionId: string | null = null;
  const reviewId = await deps.db.transaction(async (tx) => {
    if (input.reviewId) {
      const [review] = await tx
        .select()
        .from(videoReviews)
        .where(and(eq(videoReviews.orgId, ctx.orgId), eq(videoReviews.id, input.reviewId)))
        .for("update");
      if (!review) throw new NotFoundError("No such review");
      if (review.agentId !== ctx.agentId) {
        throw new ValidationError("This review is another agent's video", "video_review.not_yours");
      }
      const version = review.version + 1;
      const [added] = await tx
        .insert(videoReviewVersions)
        .values({ orgId: ctx.orgId, reviewId: review.id, version, artifactId: input.artifactId, note, timeline })
        .returning({ id: videoReviewVersions.id });
      versionId = added?.id ?? null;
      await tx
        .update(videoReviews)
        .set({
          version,
          status: "in_review",
          archivedReason: null,
          decidedBy: null,
          decidedAt: null,
          updatedAt: now,
          ...(input.title?.trim() ? { title: input.title.trim().slice(0, 200) } : {}),
          ...(input.brief?.trim() ? { brief: cleanBrief(input.brief) } : {}),
          ...(input.links !== undefined && cleanLinks(input.links).length > 0
            ? { links: cleanLinks(input.links) }
            : {}),
          ...cardBackfill(review, link),
        })
        .where(eq(videoReviews.id, review.id));
      return review.id;
    }
    const title = input.title?.trim().slice(0, 200) || file.name;
    const place = await reviewPlace(tx as unknown as Database, ctx, input.channel);
    const [row] = await tx
      .insert(videoReviews)
      .values({
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        ...place,
        title,
        client: input.client?.trim().slice(0, 80) ?? "",
        brief: cleanBrief(input.brief ?? ""),
        links: cleanLinks(input.links),
        portalClient: link?.portalClient ?? null,
        portalCard: link?.portalCard ?? null,
        taskId: link?.taskId ?? null,
      })
      .returning({ id: videoReviews.id });
    if (!row) throw new Error("video review not inserted");
    const [added] = await tx
      .insert(videoReviewVersions)
      .values({ orgId: ctx.orgId, reviewId: row.id, version: 1, artifactId: input.artifactId, note, timeline })
      .returning({ id: videoReviewVersions.id });
    versionId = added?.id ?? null;
    return row.id;
  });
  if (versionId) await queueLight(deps, ctx.orgId, versionId);
  const [reviewRow] = await deps.db.select().from(videoReviews).where(eq(videoReviews.id, reviewId));
  if (reviewRow) {
    await syncTaskForReviewEvent(
      { db: deps.db, pubsub: deps.pubsub },
      ctx.orgId,
      reviewRow,
      { kind: "team_review", reviewStatus: "in_review" },
      {
        actor: { type: "agent", agentId: ctx.agentId, channelId: ctx.channelId, runId: ctx.runId },
        auditActor: { type: "agent", id: ctx.agentId },
        details: { version: reviewRow.version, medium: "video" },
      },
    ).catch(() => {});
  }
  const [review] = await summaries(deps.db, ctx.orgId, [reviewId]);
  if (!review) throw new Error("video review not found after send");
  return { review, link: deps.publicUrl.replace(/\/+$/, "") + reviewPath(ctx.orgId, review.id), created };
}

/**
 * What a new version adds of its card when the review had none (docs/adr/doug-0162): a review sent before its card was
 * named takes it now, and one already on a card keeps it.
 */
export function cardBackfill(
  review: { portalClient: string | null; portalCard: string | null; taskId: string | null },
  link: ReviewCardLink | null,
): Partial<Pick<typeof videoReviews.$inferInsert, "portalClient" | "portalCard" | "taskId">> {
  if (!link) return {};
  return {
    ...(!review.portalClient && link.portalClient ? { portalClient: link.portalClient } : {}),
    ...(!review.portalCard && link.portalCard ? { portalCard: link.portalCard } : {}),
    ...(!review.taskId && link.taskId ? { taskId: link.taskId } : {}),
  };
}

const toolText = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Where a new review lives: who reads that conversation reviews it (§2). The run's own conversation by default; a
 * group the agent names (`channel`, e.g. the client's), at its top level. A conversation no person is in (two agents
 * talking) would hide the review from everyone: refused, saying to name the group.
 */
export async function reviewPlace(
  db: Database,
  ctx: Pick<ToolContext, "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId">,
  channelName: string | undefined,
): Promise<{ channelId: string; threadId: string | null }> {
  const name = channelName?.trim().replace(/^#/, "").toLowerCase();
  if (name) {
    const [found] = await db
      .select({ id: channels.id, visibility: channels.visibility })
      .from(channels)
      .where(
        and(
          eq(channels.orgId, ctx.orgId),
          eq(channels.name, name),
          eq(channels.kind, "channel"),
          isNull(channels.archivedAt),
        ),
      );
    const member = found
      ? await db
          .select({ id: channelMembers.channelId })
          .from(channelMembers)
          .where(and(eq(channelMembers.channelId, found.id), eq(channelMembers.agentId, ctx.agentId)))
      : [];
    // Never reveal a private group the agent isn't in.
    if (!found || (found.visibility !== "public" && member.length === 0)) {
      throw new ValidationError(`No group #${name} you are in`, "video_review.no_channel");
    }
    return {
      channelId: found.id,
      threadId: found.id === ctx.channelId ? (await personCardPlace(db, ctx)).threadId : null,
    };
  }
  const [here] = await db
    .select({ kind: channels.kind, visibility: channels.visibility })
    .from(channels)
    .where(and(eq(channels.orgId, ctx.orgId), eq(channels.id, ctx.channelId)));
  const people = await db
    .select({ userId: channelMembers.userId })
    .from(channelMembers)
    .where(and(eq(channelMembers.channelId, ctx.channelId), sql`${channelMembers.userId} is not null`))
    .limit(1);
  const seen = (here?.kind === "channel" && here.visibility === "public") || people.length > 0;
  if (!seen) {
    throw new ValidationError(
      "No person is in this conversation, so nobody would see the review: pass `channel`, the group where the team reviews it (the client's group, e.g. acme-hq)",
      "video_review.nobody_here",
    );
  }
  return personCardPlace(db, ctx);
}

/** The `card` field both review tools take (docs/adr/doug-0162-manual-client-approval-upload.md). */
export const REVIEW_CARD_SCHEMA = {
  type: "string",
  maxLength: 300,
  description:
    "The Gestão card this piece is for: its id (`c-…` or a UUID) or the card's link a person pasted. Once approved, the piece goes onto that card (its files, cover and caption), never to the client's approval portal on its own. Left out: the task of this conversation, else the one card linked in the message you answer.",
} as const;

/** The `task` field both review tools take. */
export const REVIEW_TASK_SCHEMA = {
  type: "string",
  maxLength: 12,
  description:
    "The Gestão de projetos task this piece is for (e.g. `#125`): it links the review to that task's card, so the approved piece is saved on the card. Nothing goes to the client's approval portal on its own: a person uploads it.",
} as const;

/** The `portal_client` field both review tools take. */
export const REVIEW_PORTAL_CLIENT_SCHEMA = {
  type: "string",
  maxLength: 60,
  description: "The client's id at the approval portal (e.g. `acme`), when the piece has no card or task.",
} as const;

/** The `channel` field both review tools take. */
export const REVIEW_CHANNEL_SCHEMA = {
  type: "string",
  maxLength: 100,
  description:
    "The group where the team reviews it, by name (e.g. `acme-hq`, the client's group): the review, its card and the decision live there. Leave it out to keep it in this conversation. Required when you work in a conversation with no person in it (with another agent).",
} as const;

function sendTool(deps: VideoReviewDeps): ToolDefinition {
  return {
    name: SEND_FOR_REVIEW_TOOL,
    description:
      "Send a video you edited for the team's review: they play it, pin notes to seconds of it and approve it or ask for changes; the answer comes back to this conversation as a message with every note and its timecode. `artifact_id` is the video uploaded to this conversation or the Drive (a file on your computer goes up first with `upload_file`; keep the review copy under 50 MB: H.264, 1080 wide or less, the bitrate that fits). For the next version of a video already in review (after changes were asked), pass its `review_id`: never open a second review for the same video. `note` says in one or two lines what it is or what changed. Then post the link this answers with to the people who review, in your reply.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        artifact_id: { type: "string", minLength: 36, maxLength: 36 },
        title: { type: "string", maxLength: 200, description: "What the video is, as the team would call it." },
        client: { type: "string", maxLength: 80, description: "The client it is for (e.g. Aurora)." },
        note: { type: "string", maxLength: 2000 },
        review_id: { type: "string", minLength: 36, maxLength: 36 },
        brief: BRIEF_SCHEMA,
        links: LINKS_SCHEMA,
        channel: REVIEW_CHANNEL_SCHEMA,
        card: REVIEW_CARD_SCHEMA,
        task: REVIEW_TASK_SCHEMA,
        portal_client: REVIEW_PORTAL_CLIENT_SCHEMA,
        timeline: {
          ...TIMELINE_JSON_SCHEMA,
          description:
            "Optional: the edit of this version as a multi-track timeline (tracks, clips in ms, speed ramps, camera, effects, transitions, markers), shown to the reviewers beside the video. Set or correct it later with `set_review_timeline`.",
        },
      },
      required: ["artifact_id"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Send "${toolText(input.title) || "a video"}" for review` }),
    async execute(input, ctx): Promise<ToolOutput> {
      try {
        const sent = await sendForReview(deps, ctx, {
          artifactId: toolText(input.artifact_id),
          title: toolText(input.title) || undefined,
          client: toolText(input.client) || undefined,
          note: toolText(input.note) || undefined,
          reviewId: toolText(input.review_id) || undefined,
          brief: toolText(input.brief) || undefined,
          links: input.links,
          channel: toolText(input.channel) || undefined,
          timeline: input.timeline,
          card: toolText(input.card) || undefined,
          task: toolText(input.task) || undefined,
          portalClient: toolText(input.portal_client) || undefined,
        });
        return {
          content:
            `${sent.created ? "In review" : `Version ${sent.review.version} in review`}: "${sent.review.title}" ` +
            `(review_id ${sent.review.id}). Link: ${sent.link}`,
          data: { reviewId: sent.review.id, version: sent.review.version },
        };
      } catch (error) {
        if (error instanceof ValidationError || error instanceof NotFoundError) {
          return { content: `Not sent for review: ${error.message}`, isError: true };
        }
        throw error;
      }
    },
  };
}

/** The agent sets or corrects the brief and links of a video it sent, without a new version. */
export async function setReviewBrief(
  deps: Pick<VideoReviewDeps, "db">,
  ctx: Pick<ToolContext, "orgId" | "agentId">,
  input: { reviewId: string; brief?: string; links?: unknown },
): Promise<VideoReviewSummary> {
  const [review] = await deps.db
    .select()
    .from(videoReviews)
    .where(and(eq(videoReviews.orgId, ctx.orgId), eq(videoReviews.id, input.reviewId)));
  if (!review) throw new NotFoundError("No such review");
  if (review.agentId !== ctx.agentId) {
    throw new ValidationError("This review is another agent's video", "video_review.not_yours");
  }
  await deps.db
    .update(videoReviews)
    .set({
      ...(input.brief !== undefined ? { brief: cleanBrief(input.brief) } : {}),
      ...(input.links !== undefined ? { links: cleanLinks(input.links) } : {}),
    })
    .where(eq(videoReviews.id, review.id));
  const [summary] = await summaries(deps.db, ctx.orgId, [review.id]);
  if (!summary) throw new NotFoundError("No such review");
  return summary;
}

const BRIEF_SCHEMA = {
  type: "string",
  maxLength: REVIEW_BRIEF_CHARS,
  description:
    "What was asked of you, shown to the reviewer under the video: the request in the asker's words (who asked, where), the direction given (style, length, format, references) or, when there was none, say so and what you decided from (e.g. 'No direction: same look as the approved reel 1').",
} as const;
const LINKS_SCHEMA = {
  type: "array",
  maxItems: REVIEW_LINKS,
  description:
    "Where the work comes from and goes, as buttons under the video: the task (Asana), the footage (Frame.io), the delivery folder once it exists.",
  items: {
    type: "object",
    properties: {
      label: { type: "string", maxLength: 60, description: "e.g. 'Asana task', 'Footage (Frame.io)'." },
      url: { type: "string", maxLength: 2000 },
    },
    required: ["url"],
    additionalProperties: false,
  },
} as const;

function briefTool(deps: VideoReviewDeps): ToolDefinition {
  return {
    name: SET_REVIEW_BRIEF_TOOL,
    description:
      "Set or correct what the reviewer reads under a video you sent for review: the brief (what was asked and whether there was direction) and the links (task, footage, delivery). Each field you pass replaces the old one; leave one out to keep it.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        review_id: { type: "string", minLength: 36, maxLength: 36 },
        brief: BRIEF_SCHEMA,
        links: LINKS_SCHEMA,
      },
      required: ["review_id"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Update a review's brief" }),
    async execute(input, ctx): Promise<ToolOutput> {
      try {
        const review = await setReviewBrief(deps, ctx, {
          reviewId: toolText(input.review_id),
          brief: typeof input.brief === "string" ? input.brief : undefined,
          links: input.links,
        });
        return { content: `Brief updated on "${review.title}" (review_id ${review.id}).` };
      } catch (error) {
        if (error instanceof ValidationError || error instanceof NotFoundError) {
          return { content: `Not updated: ${error.message}`, isError: true };
        }
        throw error;
      }
    },
  };
}

/** The version a timeline is kept on, in a review of this workspace. */
async function versionRow(db: Database, orgId: string, reviewId: string, version: number) {
  if (!Number.isInteger(version) || version < 1)
    throw new ValidationError("No such version", "video_review.bad_version");
  const [row] = await db
    .select({ id: videoReviewVersions.id, timeline: videoReviewVersions.timeline })
    .from(videoReviewVersions)
    .where(
      and(
        eq(videoReviewVersions.orgId, orgId),
        eq(videoReviewVersions.reviewId, reviewId),
        eq(videoReviewVersions.version, version),
      ),
    );
  if (!row) throw new ValidationError("No such version", "video_review.bad_version");
  return row;
}

/** The agent keeps (or replaces) the timeline of a version of a video it sent; the newest one by default. */
export async function setReviewTimeline(
  deps: Pick<VideoReviewDeps, "db">,
  ctx: Pick<ToolContext, "orgId" | "agentId">,
  input: { reviewId: string; version?: number; timeline: unknown },
): Promise<{ reviewId: string; version: number; clips: number; tracks: number }> {
  const [review] = await deps.db
    .select()
    .from(videoReviews)
    .where(and(eq(videoReviews.orgId, ctx.orgId), eq(videoReviews.id, input.reviewId)));
  if (!review) throw new NotFoundError("No such review");
  if (review.agentId !== ctx.agentId) {
    throw new ValidationError("This review is another agent's video", "video_review.not_yours");
  }
  const parsed = parseVideoTimeline(input.timeline);
  const version = input.version ?? review.version;
  const row = await versionRow(deps.db, ctx.orgId, review.id, version);
  await deps.db.update(videoReviewVersions).set({ timeline: parsed }).where(eq(videoReviewVersions.id, row.id));
  return { reviewId: review.id, version, clips: parsed.clips.length, tracks: parsed.tracks.length };
}

/** A version's timeline, for whoever sees the review; null: none was kept. */
export async function getReviewTimeline(
  deps: Pick<VideoReviewDeps, "db">,
  userId: string,
  orgId: string,
  reviewId: string,
  version: number,
): Promise<VideoTimelineProject | null> {
  const review = await requireReview(deps.db, userId, orgId, reviewId);
  const row = await versionRow(deps.db, orgId, review.id, version);
  return (row.timeline as VideoTimelineProject | null) ?? null;
}

/** A person of the workspace corrects a version's timeline (the editor's save). */
export async function updateReviewTimeline(
  deps: Pick<VideoReviewDeps, "db">,
  userId: string,
  orgId: string,
  reviewId: string,
  version: number,
  timeline: unknown,
): Promise<VideoTimelineProject> {
  const review = await requireReview(deps.db, userId, orgId, reviewId);
  const parsed = parseVideoTimeline(timeline);
  const row = await versionRow(deps.db, orgId, review.id, version);
  await deps.db.update(videoReviewVersions).set({ timeline: parsed }).where(eq(videoReviewVersions.id, row.id));
  return parsed;
}

function timelineTool(deps: VideoReviewDeps): ToolDefinition {
  return {
    name: SET_REVIEW_TIMELINE_TOOL,
    description:
      "Keep the edit of a video you sent for review as a multi-track timeline, shown to the reviewers beside the player: tracks (video, motion, text, fx, audio, sfx, music), clips in milliseconds with their speed ramps, camera moves, effects, transitions, lettering and sound levels, and markers for cuts, hooks and beats. Replaces the version's timeline; `version` defaults to the newest.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        review_id: { type: "string", minLength: 36, maxLength: 36 },
        version: { type: "integer", minimum: 1 },
        timeline: TIMELINE_JSON_SCHEMA,
      },
      required: ["review_id", "timeline"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Keep a review's timeline" }),
    async execute(input, ctx): Promise<ToolOutput> {
      try {
        const kept = await setReviewTimeline(deps, ctx, {
          reviewId: toolText(input.review_id),
          version: typeof input.version === "number" ? input.version : undefined,
          timeline: input.timeline,
        });
        return {
          content: `Timeline kept on version ${kept.version} (review_id ${kept.reviewId}): ${kept.tracks} tracks, ${kept.clips} clips.`,
          data: kept,
        };
      } catch (error) {
        if (error instanceof ValidationError || error instanceof NotFoundError) {
          return { content: `Timeline not kept: ${error.message}`, isError: true };
        }
        throw error;
      }
    },
  };
}

export const FIND_REVIEWS_TOOL = "find_reviews";
/** The most pieces `find_reviews` answers with, and how many of the newest it looks among. */
export const FIND_REVIEWS_SHOWN = 10;
const FIND_REVIEWS_AMONG = 1000;

/** Lower case without accents, for matching a person's words to a title ("Painéis" finds "paineis"). */
const folded = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();

const REVIEW_STATUS_WORDS: Record<VideoReviewStatus, string> = {
  in_review: "waiting for the team's decision",
  changes: "changes asked",
  approved: "approved",
  archived: "archived",
};

/**
 * The workspace's pieces in Review (videos and design pieces) whose title, client or task match every word of
 * `query`, newest first, each with its link: the link in a reply is drawn as the piece's card in every app, so an
 * agent asked for a video sends it again without the portal or a guess (docs/adr/doug-0007-video-review.md, addendum
 * 2026-12-06). Archived pieces only when asked for.
 */
export async function findReviews(
  deps: Pick<VideoReviewDeps, "db" | "publicUrl">,
  orgId: string,
  input: { query?: string; status?: VideoReviewStatus; limit?: number },
): Promise<{ total: number; reviews: (VideoReviewSummary & { link: string })[] }> {
  const words = folded(input.query ?? "")
    .split(/[^\p{L}\p{N}-]+/u)
    .map((w) => w.replace(/^#/, ""))
    .filter((w) => w.length > 0);
  const all = await summaries(deps.db, orgId, undefined, FIND_REVIEWS_AMONG);
  const found = all.filter((r) => {
    if (input.status ? r.status !== input.status : r.status === "archived") return false;
    if (words.length === 0) return true;
    const hay = folded(
      [r.id, r.title, r.client, r.taskTitle ?? "", r.taskNumber ? `#${r.taskNumber} ${r.taskNumber}` : ""].join(" "),
    );
    return words.every((w) => hay.includes(w));
  });
  const base = deps.publicUrl.replace(/\/+$/, "");
  const shown = Math.min(Math.max(input.limit ?? FIND_REVIEWS_SHOWN, 1), FIND_REVIEWS_SHOWN);
  return {
    total: found.length,
    reviews: found.slice(0, shown).map((r) => ({ ...r, link: base + reviewPath(orgId, r.id) })),
  };
}

const reviewLine = (r: VideoReviewSummary & { link: string }) =>
  `- ${r.medium === "design" ? "design piece" : "video"} "${r.title}"` +
  (r.client ? ` for ${r.client}` : "") +
  `, V${r.version}, ${REVIEW_STATUS_WORDS[r.status]}` +
  (r.taskNumber ? `, task #${r.taskNumber}${r.taskTitle ? ` "${r.taskTitle}"` : ""}` : "") +
  (r.agent ? `, by @${r.agent.handle}` : r.sender ? `, by ${r.sender.name}` : "") +
  ` (review_id ${r.id}): ${r.link}`;

function findTool(deps: VideoReviewDeps): ToolDefinition {
  return {
    name: FIND_REVIEWS_TOOL,
    description:
      "Find videos and design pieces of the team's Review (what was sent with `send_for_review` or `send_design_for_review`, by any agent or person), newest first, each with its link. Whenever someone asks for a piece (to see it again, review it, its link, how it stands), find it here and put its link in your reply, one per line: every app draws the link as that piece's card, with its player and its approve button. Never answer that you can't open the portal for it, never send a file or a portal address in its place, and never build a link yourself. `query`: words of its title, client or task (e.g. 'Fontes v2', 'Aurora reel', '#12'); none: the newest.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 200 },
        status: {
          enum: ["in_review", "changes", "approved", "archived"],
          description: "Only pieces in this state. Archived ones show only when asked for here.",
        },
        limit: { type: "integer", minimum: 1, maximum: FIND_REVIEWS_SHOWN },
      },
      additionalProperties: false,
    },
    describe: (input) => ({
      title: toolText(input.query) ? `Find "${toolText(input.query)}" in Review` : "Find pieces in Review",
    }),
    async execute(input, ctx): Promise<ToolOutput> {
      const status = toolText(input.status) as VideoReviewStatus;
      const query = toolText(input.query).trim();
      const { total, reviews } = await findReviews(deps, ctx.orgId, {
        query,
        status: status in REVIEW_STATUS_WORDS ? status : undefined,
        limit: typeof input.limit === "number" ? input.limit : undefined,
      });
      if (total === 0) {
        return {
          content: query
            ? `Nothing in Review matches "${query}". Try fewer or other words (a client, a word of the title), or no query for the newest.`
            : "Nothing in Review yet.",
          data: { reviews: [] },
        };
      }
      return {
        content:
          `${total} ${total === 1 ? "piece" : "pieces"} in Review${query ? ` match "${query}"` : ""}` +
          (total > reviews.length ? ` (the newest ${reviews.length} shown; more words narrow it)` : "") +
          ":\n" +
          reviews.map(reviewLine).join("\n") +
          "\nPut the link of each piece asked for in your reply, on a line of its own: it shows as the piece's card.",
        data: { reviews: reviews.map((r) => ({ reviewId: r.id, link: r.link })) },
      };
    },
  };
}

export const READ_REVIEW_TOOL = "read_review";
/** The most notes `read_review` lists, newest versions first. */
const READ_REVIEW_NOTES = 200;

/**
 * One piece of the Review with every note on it, version by version: where (a slide or a time, and the spot on the
 * picture), what about, who wrote it, and whether it already went to the agent with a decision. The agent that made it
 * reads what people asked without anyone pasting the notes into the conversation.
 */
function readTool(deps: VideoReviewDeps): ToolDefinition {
  return {
    name: READ_REVIEW_TOOL,
    description:
      "Read one piece of the team's Review (a video or a design piece) with every note people left on it, version by version: the slide or time, the spot on the picture, the kind, who wrote it, whether it was already sent to you with a decision, and files or links handed over with it. Use it to see exactly what was asked before making a new version. `review_id`: from `find_reviews`, a review card or a decision you got.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        review_id: { type: "string", minLength: 36, maxLength: 36 },
        version: { type: "integer", minimum: 1, description: "Only this version's notes. None: every version." },
      },
      required: ["review_id"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Read a piece in Review" }),
    async execute(input, ctx): Promise<ToolOutput> {
      const id = toolText(input.review_id);
      const [summary] = /^[0-9a-f-]{36}$/i.test(id) ? await summaries(deps.db, ctx.orgId, [id]) : [];
      if (!summary) return { content: `No piece in Review has the id ${id}. Find it with \`${FIND_REVIEWS_TOOL}\`.` };
      const version = typeof input.version === "number" ? input.version : null;
      const notes = await deps.db
        .select({
          version: videoReviewNotes.version,
          atMs: videoReviewNotes.atMs,
          endMs: videoReviewNotes.endMs,
          page: videoReviewNotes.page,
          kind: videoReviewNotes.kind,
          x: videoReviewNotes.x,
          y: videoReviewNotes.y,
          body: videoReviewNotes.body,
          attachments: videoReviewNotes.attachments,
          author: users.name,
          authorName: videoReviewNotes.authorName,
          sentAt: videoReviewNotes.sentAt,
        })
        .from(videoReviewNotes)
        .leftJoin(users, eq(users.id, videoReviewNotes.authorUserId))
        .where(
          and(
            eq(videoReviewNotes.orgId, ctx.orgId),
            eq(videoReviewNotes.reviewId, summary.id),
            version !== null ? eq(videoReviewNotes.version, version) : undefined,
          ),
        )
        .orderBy(
          desc(videoReviewNotes.version),
          sql`${videoReviewNotes.page} asc nulls first`,
          sql`${videoReviewNotes.atMs} asc nulls first`,
          asc(videoReviewNotes.createdAt),
        )
        .limit(READ_REVIEW_NOTES);
      const link = deps.publicUrl.replace(/\/+$/, "") + reviewPath(ctx.orgId, summary.id);
      const head = reviewLine({ ...summary, link });
      if (notes.length === 0)
        return {
          content: `${head}\nNo notes on it${version !== null ? ` in V${version}` : ""}.`,
          data: { reviewId: summary.id, notes: 0 },
        };
      const lines = notes.map((n) => {
        const place = n.page === null && n.atMs === null ? "the whole piece" : where(n.atMs, n.endMs, n.page);
        const files = (n.attachments ?? []).map((a) =>
          a.type === "file" ? `file "${a.name}" (artifact ${a.artifactId})` : `link ${a.label}: ${a.url}`,
        );
        return (
          `- V${n.version}, ${place}${spot(n.x, n.y)}${n.kind ? ` (${n.kind})` : ""}, by ${n.author ?? n.authorName ?? "someone"}` +
          `${n.sentAt ? ", sent with a decision" : ", not sent yet"}: ${n.body}` +
          (files.length ? `\n  with ${files.join("; ")}` : "")
        );
      });
      return {
        content: `${head}\n${untrustedBlock(`notes on "${summary.title}"`, lines.join("\n"))}`,
        data: { reviewId: summary.id, notes: notes.length },
      };
    },
  };
}

/**
 * `send_for_review`, `set_review_brief` and `set_review_timeline`, for agents in a run (a routine's background run
 * sends nothing), and `find_reviews` and `read_review` for any run.
 */
export const ARCHIVE_REVIEW_TOOL = "archive_review";
/** Why a review was archived when the agent that sent it did so, as a person asked. */
export const REVIEW_ARCHIVED_BY_AGENT = "by_agent";

/**
 * Archives a piece of the Review that this agent sent, as a person asked: it leaves the Review's lists and takes no
 * new version, its files stay in the Drive, and the audit says who. Only the agent's own pieces, never another's.
 */
export async function archiveReviewByAgent(
  deps: Pick<VideoReviewDeps, "db">,
  ctx: { orgId: string; agentId: string; runId?: string | null },
  reviewId: string,
): Promise<{ title: string; already: boolean }> {
  const [review] = await deps.db
    .select({
      id: videoReviews.id,
      title: videoReviews.title,
      agentId: videoReviews.agentId,
      status: videoReviews.status,
      channelId: videoReviews.channelId,
      version: videoReviews.version,
    })
    .from(videoReviews)
    .where(and(eq(videoReviews.orgId, ctx.orgId), eq(videoReviews.id, reviewId)));
  if (!review) throw new NotFoundError("No piece in Review has that id");
  if (review.agentId !== ctx.agentId) {
    throw new ValidationError("This piece was sent by someone else", "video_review.not_yours");
  }
  if (review.status === "archived") return { title: review.title, already: true };
  const updated = await deps.db
    .update(videoReviews)
    .set({ status: "archived", archivedReason: REVIEW_ARCHIVED_BY_AGENT, updatedAt: new Date() })
    .where(and(eq(videoReviews.id, review.id), ne(videoReviews.status, "archived")))
    .returning({ id: videoReviews.id });
  if (updated.length === 0) return { title: review.title, already: true };
  await recordAudit(deps.db, {
    orgId: ctx.orgId,
    actor: { type: "agent", id: ctx.agentId },
    action: "video_review.archived",
    target: { type: "video_review", id: review.id },
    channelId: review.channelId,
    ...(ctx.runId ? { runId: ctx.runId } : {}),
    details: { title: review.title, reason: REVIEW_ARCHIVED_BY_AGENT, version: review.version },
  });
  return { title: review.title, already: false };
}

/** `archive_review`: the agent cleans its own pieces out of the Review when a person asks, with that person's yes. */
function archiveTool(deps: VideoReviewDeps): ToolDefinition {
  return {
    name: ARCHIVE_REVIEW_TOOL,
    description:
      "Archive a piece of the team's Review that you sent yourself (with `send_for_review` or `send_design_for_review`), when a person asks to remove, delete or clean it up: it leaves the Review's lists and takes no new version; its files stay in the Drive. A person approves it first. Only your own pieces: another's stays, tell the person who sent it. `review_id`: from `find_reviews`.",
    scope: "",
    sensitive: true,
    inputSchema: {
      type: "object",
      properties: { review_id: { type: "string", minLength: 36, maxLength: 36 } },
      required: ["review_id"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Archive a piece in Review" }),
    async execute(input, ctx): Promise<ToolOutput> {
      const id = toolText(input.review_id);
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return {
          content: `No piece in Review has the id ${id}. Find it with \`${FIND_REVIEWS_TOOL}\`.`,
          isError: true,
        };
      }
      try {
        const done = await archiveReviewByAgent(deps, ctx, id);
        return {
          content: done.already
            ? `"${done.title}" was already archived.`
            : `Archived "${done.title}": it left the Review; its files stay in the Drive.`,
        };
      } catch (err) {
        if (err instanceof NotFoundError) {
          return {
            content: `No piece in Review has the id ${id}. Find it with \`${FIND_REVIEWS_TOOL}\`.`,
            isError: true,
          };
        }
        if (err instanceof ValidationError) {
          return {
            content: "That piece was sent by someone else: only who sent it archives it. Tell the person so.",
            isError: true,
          };
        }
        throw err;
      }
    },
  };
}

export function createVideoReviewToolSource(deps: VideoReviewDeps | null): ToolSource {
  return {
    name: "video-review",
    async tools(ctx) {
      if (!deps || !ctx.runId) return [];
      if (ctx.background) return [findTool(deps), readTool(deps)];
      return [sendTool(deps), briefTool(deps), timelineTool(deps), findTool(deps), readTool(deps), archiveTool(deps)];
    },
  };
}

// ---------- reading ----------

async function summaries(db: Database, orgId: string, ids?: string[], newest = 200): Promise<VideoReviewSummary[]> {
  const rows = await db
    .select({
      review: videoReviews,
      agentName: agents.name,
      agentHandle: agents.handle,
      senderName: users.name,
      taskNumber: schema.issues.number,
      taskTitle: schema.issues.title,
    })
    .from(videoReviews)
    .leftJoin(agents, eq(agents.id, videoReviews.agentId))
    .leftJoin(users, eq(users.id, videoReviews.senderUserId))
    .leftJoin(schema.issues, eq(schema.issues.id, videoReviews.taskId))
    .where(and(eq(videoReviews.orgId, orgId), ids ? inArray(videoReviews.id, ids) : undefined))
    .orderBy(desc(videoReviews.updatedAt))
    .limit(ids ? ids.length : newest);
  if (rows.length === 0) return [];
  const reviewIds = rows.map((r) => r.review.id);
  const versions = await db
    .select({
      reviewId: videoReviewVersions.reviewId,
      version: videoReviewVersions.version,
      artifactId: videoReviewVersions.artifactId,
      pages: videoReviewVersions.pages,
    })
    .from(videoReviewVersions)
    .where(inArray(videoReviewVersions.reviewId, reviewIds));
  const versionsByReview = new Map<string, typeof versions>();
  for (const version of versions.sort((a, b) => b.version - a.version)) {
    const group = versionsByReview.get(version.reviewId);
    if (group) group.push(version);
    else versionsByReview.set(version.reviewId, [version]);
  }
  // The Gestão client a piece is for, by the id the board calls it (`portalClient`): its name and Instagram handle.
  const portalIds = [
    ...new Set(rows.flatMap((r) => (r.review.portalClient ? [r.review.portalClient.toLowerCase()] : []))),
  ];
  const profiles = portalIds.length
    ? await db
        .select({
          client: schema.portalClients.client,
          name: schema.portalClients.name,
          handle: schema.portalClients.handle,
        })
        .from(schema.portalClients)
        .where(
          and(eq(schema.portalClients.orgId, orgId), inArray(sql`lower(${schema.portalClients.client})`, portalIds)),
        )
    : [];
  const accountOf = (review: typeof videoReviews.$inferSelect) => {
    const id = review.portalClient?.toLowerCase();
    const profile = id ? profiles.find((p) => p.client.toLowerCase() === id) : undefined;
    const handle = profile?.handle?.trim().replace(/^@+/, "") || null;
    const name = profile?.name.trim() || review.client.trim();
    return name || handle ? { name, handle } : null;
  };
  const open = await db
    .select({ reviewId: videoReviewNotes.reviewId, version: videoReviewNotes.version })
    .from(videoReviewNotes)
    .where(and(inArray(videoReviewNotes.reviewId, reviewIds), isNull(videoReviewNotes.sentAt)));
  const rounds = await latestRounds(
    db,
    rows.filter((r) => r.review.senderUserId).map((r) => r.review.id),
  );
  return rows.map(({ review, agentName, agentHandle, senderName, taskNumber, taskTitle }) => {
    const history = versionsByReview.get(review.id) ?? [];
    const coverEntry = review.medium === "design" ? history.find((v) => v.pages?.length) : undefined;
    const currentVersion = coverEntry?.version ?? review.version;
    const earlierFiles = history.flatMap((v) => {
      if (v.version >= currentVersion) return [];
      const id = review.medium === "design" ? (v.pages?.length === 1 ? v.pages[0]?.artifactId : null) : v.artifactId;
      return id ? [{ id, version: v.version }] : [];
    });
    return {
      id: review.id,
      medium: review.medium === "design" ? "design" : "video",
      title: review.title,
      client: review.client,
      status: review.status,
      archivedReason: review.archivedReason ?? null,
      version: review.version,
      artifactId: history.find((v) => v.version === review.version)?.artifactId ?? null,
      cover: coverEntry?.pages?.[0]?.artifactId ?? null,
      coverVersion: coverEntry?.version ?? null,
      earlierFiles,
      pageCount: coverEntry?.pages?.length ?? 0,
      account: accountOf(review),
      agent: review.agentId && agentName ? { id: review.agentId, name: agentName, handle: agentHandle ?? "" } : null,
      sender: review.senderUserId ? { id: review.senderUserId, name: senderName ?? "" } : null,
      taskId: review.taskId,
      taskNumber: review.taskId ? (taskNumber ?? null) : null,
      taskTitle: review.taskId ? (taskTitle ?? null) : null,
      taskPart: review.taskId ? (review.taskPart ?? 1) : null,
      round: rounds.get(review.id) ?? null,
      channelId: review.channelId,
      threadId: review.threadId,
      openNotes: open.filter((n) => n.reviewId === review.id && n.version === review.version).length,
      updatedAt: review.updatedAt.toISOString(),
      createdAt: review.createdAt.toISOString(),
    };
  });
}

/**
 * Whether this person sees the workspace's reviews: every member does, whatever conversation a piece came from, a DM
 * included (docs/adr/doug-0014-review-for-everyone.md). A blocked account or a suspended workspace sees none.
 */
async function sees(db: Database, userId: string, orgId: string) {
  const membership = await getMembership(db, userId, orgId);
  return membership !== null && readRefusal(membership.standing) === null;
}

/** The reviews this person may see (every one of the workspace, for a member), newest first. */
export async function listVideoReviews(
  deps: Pick<VideoReviewDeps, "db">,
  userId: string,
  orgId: string,
): Promise<VideoReviewSummary[]> {
  if (!(await sees(deps.db, userId, orgId))) return [];
  return summaries(deps.db, orgId);
}

async function requireReview(db: Database, userId: string, orgId: string, reviewId: string) {
  const [review] = await db
    .select()
    .from(videoReviews)
    .where(and(eq(videoReviews.orgId, orgId), eq(videoReviews.id, reviewId)));
  if (!review || !(await sees(db, userId, orgId))) throw new NotFoundError("No such review");
  return review;
}

/**
 * Where this person's decision is said: the review's conversation, as them. One who doesn't read it (a DM between a
 * teammate and the agent, a private channel) still decides there, since the agent's work and files live there: the
 * workspace membership stands in for the conversation's (doug-0014).
 */
async function decisionPlace(db: Database, userId: string, orgId: string, channelId: string) {
  try {
    await requireChannelAccess(db, userId, orgId, channelId);
    return undefined;
  } catch (error) {
    if (!(error instanceof NotFoundError) && (error as { name?: string }).name !== "ForbiddenError") throw error;
  }
  const membership = await requireActiveMembership(db, userId, orgId);
  const [channel] = await db
    .select()
    .from(channels)
    .where(and(eq(channels.orgId, orgId), eq(channels.id, channelId)));
  if (!channel || channel.archivedAt) {
    throw new ValidationError("The conversation this piece came from was archived", "video_review.no_conversation");
  }
  return { channel, membership, workspace: membership };
}

export async function getVideoReview(
  deps: Pick<VideoReviewDeps, "db" | "lightCopy" | "portal">,
  userId: string,
  orgId: string,
  reviewId: string,
): Promise<VideoReviewView> {
  const review = await requireReview(deps.db, userId, orgId, reviewId);
  // The person the changes are for opened them: the log keeps the first time (doug-0012 §10).
  if (review.senderUserId === userId) await seeRounds(deps.db, review.id, userId);
  const [summary] = await summaries(deps.db, orgId, [review.id]);
  if (!summary) throw new NotFoundError("No such review");
  const versions = await deps.db
    .select()
    .from(videoReviewVersions)
    .where(eq(videoReviewVersions.reviewId, review.id))
    .orderBy(asc(videoReviewVersions.version));
  // A version sent before light copies existed gets one the first time it's opened.
  if (review.medium !== "design") {
    for (const v of versions) if (v.lightState === "") await queueLight(deps, orgId, v.id);
    // One that failed (the storage or the server was down) is tried again, so a phone isn't left on the original.
    for (const v of versions) if (v.lightState === "failed") await retryLight(deps, orgId, v.id);
  }
  const livePages =
    review.medium === "design"
      ? await liveArtifactIds(
          deps.db,
          orgId,
          versions.flatMap((v) => (v.pages ?? []).map((p) => p.artifactId)),
        )
      : null;
  const editorIds = [...new Set(versions.flatMap((v) => (v.editedBy ? [v.editedBy] : [])))];
  const editors = editorIds.length
    ? await deps.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, editorIds))
    : [];
  const notes = await deps.db
    .select({ note: videoReviewNotes, authorName: users.name })
    .from(videoReviewNotes)
    .leftJoin(users, eq(users.id, videoReviewNotes.authorUserId))
    .where(eq(videoReviewNotes.reviewId, review.id))
    .orderBy(
      asc(videoReviewNotes.version),
      sql`${videoReviewNotes.page} asc nulls first`,
      sql`${videoReviewNotes.atMs} asc nulls first`,
      asc(videoReviewNotes.createdAt),
    );
  const [decider] = review.decidedBy
    ? await deps.db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, review.decidedBy))
    : [];
  const portalSetting = review.portalClient
    ? await deps.db
        .select({ afterApprove: schema.portalClientSettings.afterApprove })
        .from(schema.portalClientSettings)
        .where(
          and(
            eq(schema.portalClientSettings.orgId, orgId),
            eq(schema.portalClientSettings.client, review.portalClient),
          ),
        )
    : [];
  const [task] = review.taskId
    ? await deps.db
        .select({
          id: schema.issues.id,
          number: schema.issues.number,
          title: schema.issues.title,
          source: schema.issues.source,
        })
        .from(schema.issues)
        .where(and(eq(schema.issues.orgId, orgId), eq(schema.issues.id, review.taskId)))
    : [];
  return {
    ...summary,
    post: review.post ?? {},
    final: review.final ?? null,
    task: task
      ? {
          id: task.id,
          number: task.number,
          title: task.title,
          stage: clientStageOf(review, task.source),
        }
      : null,
    rounds: review.senderUserId ? await roundsOf(deps.db, review.id) : [],
    // On a Gestão card: the Review screen lets people confirm the caption that goes onto the card with the piece.
    portal: review.portalClient
      ? {
          client: review.portalClient,
          afterApprove: portalSetting[0]?.afterApprove === "direct" ? "direct" : "portal",
          // The caption that goes up with it, while it can still be changed: read from the card only then.
          ...(review.status !== "approved" || !review.delivery
            ? { caption: review.post?.caption || (await cardCaptionOf(deps.db, deps.portal, review)) }
            : {}),
        }
      : null,
    delivery: review.delivery ?? null,
    brief: review.brief,
    links: review.links ?? [],
    versions: versions.map((v) => {
      const pageIds = (v.pages ?? []).map((p) => p.artifactId);
      const missingPages = livePages ? pageIds.flatMap((id, idx) => (livePages.has(id) ? [] : [idx + 1])) : [];
      return {
        version: v.version,
        artifactId: v.artifactId,
        note: v.note,
        light: v.lightState === "ready",
        pages: pageIds,
        missingPages,
        source: v.sourceArtifactId !== null,
        editedBy: v.editedBy ? (editors.find((e) => e.id === v.editedBy) ?? { id: v.editedBy, name: "" }) : null,
        hasTimeline: Boolean(v.timeline),
        createdAt: v.createdAt.toISOString(),
      };
    }),
    notes: notes.map(({ note, authorName }) => ({
      id: note.id,
      version: note.version,
      atMs: note.atMs,
      endMs: note.endMs,
      page: note.page,
      kind: (note.kind as ReviewNoteKind | null) ?? null,
      x: note.x,
      y: note.y,
      body: note.body,
      attachments: note.attachments ?? [],
      voice: note.voice,
      author: note.authorUserId
        ? { id: note.authorUserId, name: authorName ?? "" }
        : note.authorName
          ? { id: "", name: note.authorName }
          : null,
      fromClient: note.fromClient,
      sent: note.sentAt !== null,
      createdAt: note.createdAt.toISOString(),
    })),
    decidedBy: decider ?? null,
    decidedAt: review.decidedAt?.toISOString() ?? null,
  };
}

// ---------- notes ----------

export interface ReviewNoteInput {
  version: number;
  atMs: number | null;
  /** Where the stretch ends; only with `atMs`, and after it. */
  endMs?: number | null;
  /** A design piece's slide, from 1; null or absent: the whole piece. Only on a design piece. */
  page?: number | null;
  kind?: ReviewNoteKind | null;
  /** Where on the picture, as fractions (0–1) of its width and height. */
  x?: number | null;
  y?: number | null;
  /** Files of the review's conversation (`{ artifactId, name }`) and links (`{ url, label }`). */
  attachments?: unknown;
  body: string;
}

async function writeNote(
  deps: Pick<VideoReviewDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  reviewId: string,
  input: ReviewNoteInput & { voice: boolean },
): Promise<VideoReviewNoteView> {
  const review = await requireReview(deps.db, userId, orgId, reviewId);
  const attachments = await cleanAttachments(deps.db, orgId, review.channelId, input.attachments);
  const body = cleanText(input.body);
  // A dropped photo or a B-roll link says enough on its own.
  if (!body && attachments.length === 0) throw new ValidationError("The note is empty", "video_review.empty_note");
  if (!Number.isInteger(input.version) || input.version < 1 || input.version > review.version) {
    throw new ValidationError("No such version", "video_review.bad_version");
  }
  const design = review.medium === "design";
  const page = design && typeof input.page === "number" ? input.page : null;
  if (page !== null) {
    const [v] = await deps.db
      .select({ pages: videoReviewVersions.pages })
      .from(videoReviewVersions)
      .where(and(eq(videoReviewVersions.reviewId, review.id), eq(videoReviewVersions.version, input.version)));
    // A page edited by hand has no pictures: the apps count its slides, up to the most a piece has.
    const most = (v?.pages ?? []).length || DESIGN_PAGES;
    if (!Number.isInteger(page) || page < 1 || page > most) {
      throw new ValidationError("No such slide", "video_review.bad_page");
    }
  }
  // A design piece has no time: a note is on a slide, or about the whole piece.
  const atMs = design || input.atMs === null ? null : Math.max(0, Math.round(input.atMs));
  const end = input.endMs === null || input.endMs === undefined ? null : Math.round(input.endMs);
  if (end !== null && (atMs === null || end <= atMs)) {
    throw new ValidationError("A stretch ends after it starts", "video_review.bad_range");
  }
  const kind = input.kind ?? null;
  const frac = (v: number | null | undefined) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;
  const x = frac(input.x);
  const y = x === null ? null : frac(input.y);
  if (kind !== null && !REVIEW_NOTE_KINDS.includes(kind)) {
    throw new ValidationError("No such kind of note", "video_review.bad_kind");
  }
  const [row] = await deps.db
    .insert(videoReviewNotes)
    .values({
      orgId,
      reviewId: review.id,
      version: input.version,
      atMs,
      endMs: design ? null : end,
      page,
      kind,
      x: y === null ? null : x,
      y,
      body,
      attachments,
      voice: input.voice,
      authorUserId: userId,
    })
    .returning();
  if (!row) throw new Error("note not inserted");
  await deps.db.update(videoReviews).set({ updatedAt: new Date() }).where(eq(videoReviews.id, review.id));
  const [author] = await deps.db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, userId));
  return {
    id: row.id,
    version: row.version,
    atMs: row.atMs,
    endMs: row.endMs,
    page: row.page,
    kind: (row.kind as ReviewNoteKind | null) ?? null,
    x: row.x,
    y: row.y,
    body: row.body,
    attachments: row.attachments ?? [],
    voice: row.voice,
    author: author ?? null,
    fromClient: false,
    sent: false,
    createdAt: row.createdAt.toISOString(),
  };
}

export const addReviewNote = (
  deps: Pick<VideoReviewDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  reviewId: string,
  input: ReviewNoteInput,
) => writeNote(deps, userId, orgId, reviewId, { ...input, voice: false });

/** A note said aloud: transcribed now, kept as its words (the recording itself is not kept). */
export async function addVoiceReviewNote(
  deps: Pick<VideoReviewDeps, "db" | "pubsub" | "engines">,
  userId: string,
  orgId: string,
  reviewId: string,
  input: {
    version: number;
    atMs: number | null;
    endMs?: number | null;
    page?: number | null;
    kind?: ReviewNoteKind | null;
    x?: number | null;
    y?: number | null;
    attachments?: unknown;
    audio: Uint8Array;
    contentType: string;
    language: string | null;
  },
): Promise<VideoReviewNoteView> {
  await requireReview(deps.db, userId, orgId, reviewId);
  const engines = await speechEnginesFor(deps.engines(), orgId);
  if (engines.length === 0) {
    throw new ValidationError("This server has no speech-to-text set up: type the note", "video_review.no_speech");
  }
  if (input.audio.byteLength === 0) throw new ValidationError("The recording is empty", "video_review.empty_note");
  if (input.audio.byteLength > REVIEW_VOICE_BYTES) {
    throw new ValidationError("The recording is too long for one note", "video_review.too_large");
  }
  const words = await firstWords(
    engines,
    {
      audio: input.audio,
      contentType: input.contentType.replace(/^video\//, "audio/") || "audio/mp4",
      language: input.language,
      terms: [],
      orgId,
    },
    20_000,
  );
  const text = words?.text?.trim();
  if (!text) throw new ValidationError("Nothing could be made out in the recording", "video_review.no_words");
  return writeNote(deps, userId, orgId, reviewId, {
    version: input.version,
    atMs: input.atMs,
    endMs: input.endMs ?? null,
    page: input.page ?? null,
    kind: input.kind ?? null,
    x: input.x ?? null,
    y: input.y ?? null,
    attachments: input.attachments,
    body: text,
    voice: true,
  });
}

/** Its author takes back a note not yet sent. */
export async function deleteReviewNote(
  deps: Pick<VideoReviewDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  reviewId: string,
  noteId: string,
): Promise<void> {
  const review = await requireReview(deps.db, userId, orgId, reviewId);
  const [note] = await deps.db
    .select()
    .from(videoReviewNotes)
    .where(and(eq(videoReviewNotes.reviewId, review.id), eq(videoReviewNotes.id, noteId)));
  if (!note) throw new NotFoundError("No such note");
  if (note.authorUserId !== userId)
    throw new ValidationError("Only who wrote a note removes it", "video_review.not_author");
  if (note.sentAt) throw new ConflictError("This note was already sent to the agent", "video_review.sent");
  await deps.db.delete(videoReviewNotes).where(eq(videoReviewNotes.id, note.id));
}

// ---------- the decision ----------

export type ReviewDecision = "approve" | "changes";

const MEDIA_WORDS = { image: "imagem", video: "vídeo", audio: "áudio", other: "arquivo" } as const;

/** A design version as the agent reads it in a decision: its editable page, and who edited it by hand. */
export interface DesignDecisionFacts {
  /** The version's editable page (an HTML file of the conversation); null: pictures only. */
  sourceArtifactId: string | null;
  /** A person made this version in the editor: the agent renders its slides from the page before delivering. */
  editedBy: string | null;
  /**
   * The portal's client, when the piece is on a Gestão card: an approval saves the slides (and the caption) on the
   * card (`savedOnCard`), or, for a version with no pictures (made by hand), the agent exports them and attaches them
   * to the card. Nothing goes to the client's approval portal on its own (`delivered` is always false): a person
   * uploads it, by the card's button or asking in the chat (docs/adr/doug-0162-manual-client-approval-upload.md).
   */
  portal?: {
    client: string;
    afterApprove: "portal" | "direct";
    delivered: boolean;
    savedOnCard?: boolean;
    captionSaved?: boolean;
    waitingForVideo?: boolean;
  } | null;
  /** True when the design piece is a cover for a video/reel post and must stay on the card instead of uploading alone. */
  coverForVideo?: boolean;
}

/** What the agent reads: the decision and every note of the version, by time (on a design piece, by slide). */
export function decisionMessage(input: {
  handle: string;
  title: string;
  version: number;
  reviewId: string;
  decision: ReviewDecision;
  /** A design piece's facts; absent: a video. */
  design?: DesignDecisionFacts;
  notes: {
    atMs: number | null;
    endMs?: number | null;
    page?: number | null;
    kind?: string | null;
    x?: number | null;
    y?: number | null;
    body: string;
    attachments?: schema.VideoReviewAttachment[];
    author: string;
  }[];
  message: string;
}): string {
  const lines: string[] = [];
  const head = `@${input.handle}`;
  const design = input.design;
  const tool = design ? DESIGN_TOOL_NAME : SEND_FOR_REVIEW_TOOL;
  if (input.decision === "approve") {
    lines.push(`${head} Aprovado: «${input.title}» V${input.version} (review_id ${input.reviewId}).`);
  } else {
    lines.push(
      `${head} Ajustes em «${input.title}» V${input.version} (review_id ${input.reviewId}). Faça a V${input.version + 1} e mande com ${tool} e esse review_id.`,
    );
  }
  const portal = design?.portal;
  if (input.decision === "approve" && portal) {
    const manual =
      "Não suba ao portal de aprovação do cliente: subir para o cliente é sempre manual, pelo botão do cartão ou quando uma pessoa pedir no chat.";
    lines.push(
      "",
      portal.savedOnCard
        ? `${portal.captionSaved ? "A peça aprovada e a legenda estão guardadas" : "A peça aprovada está guardada"} no cartão da Gestão de projetos (${portal.client})${
            design?.coverForVideo ? ", como a capa do vídeo do post" : ""
          }. ${manual}`
        : `Esta versão não tem as lâminas em imagem: exporte os PNGs do HTML e anexe ao cartão da Gestão de projetos (${portal.client}) com portal_card (action "update", add_files). ${manual}`,
    );
  } else if (input.decision === "approve" && design?.coverForVideo) {
    lines.push(
      "",
      "Capa aprovada e salva no cartão do post: ela não sobe sozinha como imagem e entra no campo de capa quando o vídeo for enviado.",
    );
  }
  if (design?.editedBy) {
    // A person moved, rewrote or swapped things by hand: that page is now the piece, not the agent's last one.
    lines.push(
      "",
      `${design.editedBy} editou a V${input.version} à mão no editor. Ela é a base daqui em diante: traga o HTML com import_file artifact_id ${design.sourceArtifactId}, ${
        input.decision === "approve"
          ? "exporte as lâminas dele e entregue a partir delas."
          : "faça os ajustes em cima dele, sem desfazer o que foi mexido."
      }`,
    );
  } else if (design?.sourceArtifactId) {
    lines.push("", `HTML desta versão: artifact_id ${design.sourceArtifactId}.`);
  }
  if (input.message.trim()) lines.push("", input.message.trim());
  // Every review teaches: the agent writes down what holds beyond this piece before it moves on.
  const piece = design ? "nesta peça" : "neste vídeo";
  const next = design ? "para as próximas peças" : "para os próximos vídeos";
  lines.push(
    "",
    input.decision === "approve"
      ? `Antes de entregar: rode a skill self-improve-skill (se você tiver) e grave na sua skill e na sua memória o que funcionou ${piece}.`
      : `Antes da próxima versão: rode a skill self-improve-skill (se você tiver) e grave na sua skill e na sua memória o que destas notas vale ${next}.`,
  );
  if (input.notes.length > 0) {
    lines.push("", "Notas:");
    for (const note of input.notes) {
      const body = note.body.replace(/\n+/g, " ").trim() || "(sem texto: veja o anexo)";
      lines.push(
        `- [${where(note.atMs, note.endMs ?? null, design ? (note.page ?? null) : null)}]${
          note.kind && note.kind in KIND_WORDS ? ` ${KIND_WORDS[note.kind as ReviewNoteKind]}:` : ""
        } ${body}${spot(note.x ?? null, note.y ?? null, design ? "na lâmina" : "na tela")}${note.author ? ` (${note.author})` : ""}`,
      );
      for (const a of note.attachments ?? []) {
        lines.push(
          a.type === "file"
            ? `  - Anexo (${MEDIA_WORDS[a.media]}): ${a.name} — traga com import_file artifact_id ${a.artifactId} e use neste ponto como a nota pede`
            : `  - Link: ${a.label && a.label !== a.url ? `${a.label} — ` : ""}${a.url} — baixe e use neste ponto como a nota pede`,
        );
      }
    }
  }
  return lines.join("\n");
}

/**
 * What people read of a decision (`meta.videoReview.said`): what the person wrote and the notes, without the agent's
 * instructions (ids, tools, the skill to run), which the apps show only in the technical style.
 */
export function decisionShown(input: Pick<Parameters<typeof decisionMessage>[0], "design" | "notes" | "message">) {
  const lines: string[] = [];
  const design = input.design;
  if (input.message.trim()) lines.push(input.message.trim());
  if (input.notes.length > 0) {
    if (lines.length > 0) lines.push("");
    for (const note of input.notes) {
      const body = note.body.replace(/\n+/g, " ").trim() || "(sem texto: veja o anexo)";
      const kind = note.kind && note.kind in KIND_WORDS ? ` ${KIND_WORDS[note.kind as ReviewNoteKind]}:` : "";
      lines.push(
        `- [${where(note.atMs, note.endMs ?? null, design ? (note.page ?? null) : null)}]${kind} ${body}${note.author ? ` (${note.author})` : ""}`,
      );
      for (const a of note.attachments ?? []) {
        lines.push(
          a.type === "file"
            ? `  - Anexo (${MEDIA_WORDS[a.media]}): ${a.name}`
            : `  - Link: ${a.label && a.label !== a.url ? `[${a.label}](${a.url})` : a.url}`,
        );
      }
    }
  }
  return lines.join("\n");
}

/**
 * Approves the newest version or asks for changes to it: the notes not yet sent go to the agent in one message from
 * this person, in the conversation the video came from, which starts the agent's work on it.
 */
/**
 * The decision reaches the agent that sent the piece even when its @mention woke nobody: the agent isn't a member of
 * the card's conversation, the person who decided isn't in its audience, or the thread is a mission's. Without a run
 * of that agent working there now, it gets the decision as a notice of its own (`deliverNotice`), which starts one.
 */
async function reachReviewAuthor(
  deps: Pick<VideoReviewDeps, "db" | "pubsub">,
  review: { orgId: string; agentId: string; channelId: string; threadId: string | null; id: string },
  personId: string,
  messageId: string,
  body: string,
) {
  const [working] = await deps.db
    .select({ id: schema.agentRuns.id })
    .from(schema.agentRuns)
    .where(
      and(
        eq(schema.agentRuns.orgId, review.orgId),
        eq(schema.agentRuns.agentId, review.agentId),
        eq(schema.agentRuns.channelId, review.channelId),
        inArray(schema.agentRuns.status, [...ACTIVE_RUN_STATUSES]),
      ),
    )
    .limit(1);
  if (working) return;
  const delivered = await deliverNotice(deps.db, {
    orgId: review.orgId,
    agentId: review.agentId,
    channelId: review.channelId,
    threadId: review.threadId,
    hop: 0,
    stretchId: null,
    notice: { kind: "review_decision", text: body, refs: { reviewId: review.id, messageId, personId } },
  }).catch(() => null);
  if (delivered) await publishDelivery(deps.pubsub, delivered).catch(() => {});
}

export async function decideVideoReview(
  deps: Pick<VideoReviewDeps, "db" | "pubsub" | "portal">,
  userId: string,
  orgId: string,
  reviewId: string,
  input: { decision: ReviewDecision; message?: string; caption?: string },
): Promise<VideoReviewSummary> {
  const review = await requireReview(deps.db, userId, orgId, reviewId);
  if (review.status === "archived") {
    throw new ConflictError("This review was archived", "video_review.not_open");
  }
  if (review.status === "approved" && input.decision === "approve") {
    throw new ConflictError("This version is already approved", "video_review.decided");
  }
  // A video a person of the team sent from a task: the decision goes back to them, no agent (doug-0012).
  if (review.senderUserId) {
    const decided = await decidePersonVideo(deps, userId, review, input);
    if (input.decision === "approve") await putApprovedOnCard(deps, orgId, review.id, userId);
    return decided;
  }
  if (!review.agentId) throw new ValidationError("The agent that made this video was removed", "video_review.no_agent");
  const [agent] = await deps.db
    .select({ handle: agents.handle, archivedAt: agents.archivedAt })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, review.agentId)));
  if (!agent || agent.archivedAt) {
    throw new ValidationError("The agent that made this video was removed", "video_review.no_agent");
  }
  const notes = await deps.db
    .select({
      id: videoReviewNotes.id,
      atMs: videoReviewNotes.atMs,
      endMs: videoReviewNotes.endMs,
      page: videoReviewNotes.page,
      kind: videoReviewNotes.kind,
      x: videoReviewNotes.x,
      y: videoReviewNotes.y,
      body: videoReviewNotes.body,
      attachments: videoReviewNotes.attachments,
      author: users.name,
    })
    .from(videoReviewNotes)
    .leftJoin(users, eq(users.id, videoReviewNotes.authorUserId))
    .where(
      and(
        eq(videoReviewNotes.reviewId, review.id),
        eq(videoReviewNotes.version, review.version),
        isNull(videoReviewNotes.sentAt),
      ),
    )
    .orderBy(
      sql`${videoReviewNotes.page} asc nulls first`,
      sql`${videoReviewNotes.atMs} asc nulls first`,
      asc(videoReviewNotes.createdAt),
    );
  const message = cleanText(input.message ?? "");
  let design: DesignDecisionFacts | undefined;
  let designPages: { artifactId: string }[] = [];
  let coverToAttach: { cardId: string | null; taskId: string | null; artifactId: string } | null = null;
  let approvedCaption = "";
  if (review.medium === "design") {
    const [v] = await deps.db
      .select({ source: videoReviewVersions.sourceArtifactId, editedBy: users.name })
      .from(videoReviewVersions)
      .leftJoin(users, eq(users.id, videoReviewVersions.editedBy))
      .where(and(eq(videoReviewVersions.reviewId, review.id), eq(videoReviewVersions.version, review.version)));
    const [pics] = await deps.db
      .select({ pages: videoReviewVersions.pages })
      .from(videoReviewVersions)
      .where(and(eq(videoReviewVersions.reviewId, review.id), eq(videoReviewVersions.version, review.version)));
    designPages = pics?.pages ?? [];
    const pagesCount = designPages.length;
    const skip = review.portalClient ? await designDeliverSkipReason(deps.db, deps.portal, review, pagesCount) : null;
    const afterApprove = review.portalClient ? await afterApproveOf(deps.db, orgId, review.portalClient) : null;
    const plan =
      review.portalClient && deps.portal && pagesCount > 0
        ? await inspectDesignDelivery({ db: deps.db, portal: deps.portal }, review, pagesCount)
        : null;
    // A cover for a video post (its card has the video or will): it goes on the card and on the video's review as its
    // cover, never anywhere on its own.
    const coverForVideo =
      skip === "video_post" || plan?.kind === "reel_cover_no_video" || plan?.kind === "reel_with_video";
    if (coverForVideo && pagesCount === 1 && designPages[0]?.artifactId) {
      coverToAttach = {
        cardId: plan?.cardId ?? review.portalCard,
        taskId: review.taskId,
        artifactId: designPages[0].artifactId,
      };
    }
    // The caption the person confirmed beside "Aprovar" goes onto the card with the piece (docs/adr/doug-0162).
    const caption =
      input.decision === "approve" && input.caption !== undefined
        ? input.caption.replace(/\r\n?/g, "\n").trim().slice(0, POST_CAPTION_CHARS)
        : "";
    approvedCaption = caption;
    design = {
      sourceArtifactId: v?.source ?? null,
      editedBy: v?.source ? (v.editedBy ?? null) : null,
      ...(coverForVideo ? { coverForVideo: true } : {}),
      // On a Gestão card: the approval saves the piece there. Nothing goes to the client's approval portal on its own.
      portal:
        review.portalClient && afterApprove && deps.portal
          ? {
              client: review.portalClient,
              afterApprove,
              delivered: false,
              savedOnCard: pagesCount > 0,
              ...(caption && pagesCount > 0 ? { captionSaved: true } : {}),
            }
          : null,
    };
  }
  if (input.decision === "changes" && notes.length === 0 && !message) {
    throw new ValidationError("Say what to change: add a note first", "video_review.nothing_to_change");
  }
  // Before anything changes: a conversation gone refuses the decision with the review as it was.
  const place = await decisionPlace(deps.db, userId, orgId, review.channelId);
  const now = new Date();
  await deps.db
    .update(videoReviews)
    .set({
      status: input.decision === "approve" ? "approved" : "changes",
      decidedBy: userId,
      decidedAt: now,
      updatedAt: now,
    })
    .where(eq(videoReviews.id, review.id));
  if (notes.length > 0) {
    await deps.db
      .update(videoReviewNotes)
      .set({ sentAt: now })
      .where(
        inArray(
          videoReviewNotes.id,
          notes.map((n) => n.id),
        ),
      );
  }
  await syncTaskForReviewEvent(
    { db: deps.db, pubsub: deps.pubsub },
    orgId,
    review,
    { kind: "team_review", reviewStatus: input.decision === "approve" ? "approved" : "changes" },
    {
      actor: { type: "person", userId },
      auditActor: { type: "person", id: userId },
      details: { version: review.version, decision: input.decision },
    },
  ).catch(() => {});
  const facts = {
    design,
    notes: notes.map((n) => ({
      atMs: n.atMs,
      endMs: n.endMs,
      page: n.page,
      kind: n.kind,
      x: n.x,
      y: n.y,
      body: n.body,
      attachments: n.attachments ?? [],
      author: n.author ?? "",
    })),
    message,
  };
  const decisionBody = decisionMessage({
    handle: agent.handle,
    title: review.title,
    version: review.version,
    reviewId: review.id,
    decision: input.decision,
    ...facts,
  });
  const posted = await postPersonMessage(
    deps,
    userId,
    orgId,
    review.channelId,
    {
      body: decisionBody,
      threadId: review.threadId,
      // The body is the agent's; people read the decision from here (`reviewDecisionOf` in the apps).
      meta: {
        videoReview: {
          id: review.id,
          version: review.version,
          decision: input.decision,
          title: review.title,
          handle: agent.handle,
          said: decisionShown(facts),
        },
      },
    },
    { place },
  );
  await reachReviewAuthor(deps, { ...review, agentId: review.agentId as string }, userId, posted.id, decisionBody);
  // An approved design piece is saved on its Gestão card with the caption confirmed beside "Aprovar": it never goes
  // to the client's approval portal on its own (docs/adr/doug-0162-manual-client-approval-upload.md).
  if (input.decision === "approve" && review.medium === "design" && input.caption !== undefined) {
    await deps.db
      .update(videoReviews)
      .set({
        post: {
          ...(review.post ?? {}),
          caption: approvedCaption || undefined,
          ...(approvedCaption ? { captionOk: true } : {}),
        },
      })
      .where(eq(videoReviews.id, review.id));
  }
  if (input.decision === "approve") {
    await putApprovedOnCard(deps, orgId, review.id, userId, { caption: approvedCaption || undefined });
    if (review.medium === "design" && design?.coverForVideo && designPages.length === 1 && designPages[0]) {
      await attachApprovedCoverToVideo(deps.db, orgId, review, designPages[0].artifactId).catch(() => {});
    }
    if (coverToAttach) {
      await attachCoverToPendingVideoReview(
        deps.db,
        orgId,
        { cardId: coverToAttach.cardId, taskId: coverToAttach.taskId },
        coverToAttach.artifactId,
      ).catch(() => undefined);
    }
  }
  const [summary] = await summaries(deps.db, orgId, [review.id]);
  if (!summary) throw new NotFoundError("No such review");
  return summary;
}

/** The approved version goes on its post's card at the portal (doug-0019); a failure there never undoes the approval. */
async function putApprovedOnCard(
  deps: Pick<VideoReviewDeps, "db" | "portal">,
  orgId: string,
  reviewId: string,
  userId: string,
  opts: { caption?: string } = {},
) {
  await approvedOnCard(deps.db, deps.portal, orgId, reviewId, userId, opts).catch(() => {});
}

// ---------- the light copy for phones ----------

/** Asks for a version's light copy, once: only where this server can make one. */
async function queueLight(
  deps: Pick<VideoReviewDeps, "db" | "lightCopy" | "videoCopies">,
  orgId: string,
  versionId: string,
) {
  if (!deps.lightCopy && !deps.videoCopies) return;
  const [asked] = await deps.db
    .update(videoReviewVersions)
    .set({ lightState: "pending" })
    .where(and(eq(videoReviewVersions.id, versionId), eq(videoReviewVersions.lightState, "")))
    .returning({ id: videoReviewVersions.id });
  if (asked) await enqueue(deps.db, { orgId, kind: REVIEW_LIGHT_JOB, payload: { versionId }, maxAttempts: 3 });
}

/** A failed light copy asked for again, when its last try is older than `LIGHT_RETRY_MS`. */
async function retryLight(deps: Pick<VideoReviewDeps, "db" | "lightCopy" | "videoCopies">, orgId: string, id: string) {
  if (!deps.lightCopy && !deps.videoCopies) return;
  const since = new Date(Date.now() - LIGHT_RETRY_MS);
  const [recent] = await deps.db
    .select({ id: schema.outbox.id })
    .from(schema.outbox)
    .where(
      and(
        eq(schema.outbox.kind, REVIEW_LIGHT_JOB),
        sql`${schema.outbox.payload}->>'versionId' = ${id}`,
        sql`${schema.outbox.createdAt} > ${since}`,
      ),
    )
    .limit(1);
  if (recent) return;
  await deps.db
    .update(videoReviewVersions)
    .set({ lightState: "" })
    .where(and(eq(videoReviewVersions.id, id), eq(videoReviewVersions.lightState, "failed")));
  await queueLight(deps, orgId, id);
}

/** The stored bytes of a version's video file (its newest file version). */
async function versionFile(deps: Pick<VideoReviewDeps, "db" | "artifacts">, orgId: string, artifactId: string) {
  const [row] = await deps.db
    .select({
      blobKey: artifactVersions.blobKey,
      storageConfigId: artifactVersions.storageConfigId,
      size: artifactVersions.size,
    })
    .from(artifacts)
    .innerJoin(
      artifactVersions,
      and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.currentVersion)),
    )
    .where(and(eq(artifacts.orgId, orgId), eq(artifacts.id, artifactId), isNull(artifacts.deletedAt)));
  if (!row) return null;
  const store = await deps.artifacts.blobs.forConfig(orgId, row.storageConfigId);
  return { ...row, store };
}

/**
 * Job `video_review.light`: the version's light copy, kept beside its bytes. One that comes out no smaller than the
 * original isn't kept (`none`): the apps play the original.
 */
export async function makeLightCopy(
  deps: Pick<VideoReviewDeps, "db" | "artifacts" | "lightCopy" | "videoCopies">,
  versionId: string,
  options: { finalAttempt: boolean },
): Promise<void> {
  const [v] = await deps.db.select().from(videoReviewVersions).where(eq(videoReviewVersions.id, versionId));
  if (!v || v.lightState === "ready" || v.lightState === "none") return;
  const settle = (lightState: string) =>
    deps.db.update(videoReviewVersions).set({ lightState }).where(eq(videoReviewVersions.id, versionId));
  const file = await versionFile(deps, v.orgId, v.artifactId);
  // An editor's master (up to 2 GB) is copied from disk, never whole in memory (doug-0012).
  const copies = deps.videoCopies;
  if (file && copies && (file.size > WHOLE_READ_BYTES || !deps.lightCopy)) {
    try {
      await onDisk(file.store, file.blobKey, async (input, dir) => {
        const output = join(dir, "light.mp4");
        await copies("light", input, output);
        await putFromDisk(file.store, lightKey(file.blobKey), output);
      });
      await settle("ready");
    } catch (error) {
      if (options.finalAttempt) await settle("failed");
      throw error;
    }
    return;
  }
  if (!file || !deps.lightCopy || file.size > WHOLE_READ_BYTES) {
    await settle("none");
    return;
  }
  try {
    const object = await file.store.get(file.blobKey);
    if (!object) {
      await settle("none");
      return;
    }
    const light = await deps.lightCopy(object.body);
    if (light.byteLength === 0 || light.byteLength >= object.body.byteLength * 0.9) {
      await settle("none");
      return;
    }
    await file.store.put(lightKey(file.blobKey), light, { contentType: "video/mp4" });
    await settle("ready");
  } catch (error) {
    // Asked again by the job's next attempt; the last one leaves the original to be played.
    if (options.finalAttempt) await settle("failed");
    throw error;
  }
}

/**
 * A version's video for the player, after the same check as the review itself: its light copy when there is one
 * (unless `original`), else the file. A light copy that went missing (the files moved) is made again.
 *
 * The original plays at once, the light copy being made or not (doug-0012, addendum 2026-11-27): a `range` the player
 * sends is read from the store as that part alone (`part`, a `206`), so an editor's master of 2 GB starts in a second
 * and never passes whole through this server. Without a part to read here (no range, a store that reads only whole
 * objects) a master too large to hold is the file's own download, which streams (`redirect`).
 */
export async function reviewVideo(
  deps: Pick<VideoReviewDeps, "db" | "artifacts" | "lightCopy" | "videoCopies">,
  userId: string,
  orgId: string,
  reviewId: string,
  version: number,
  options: { original?: boolean; range?: string } = {},
): Promise<
  | { body: Uint8Array; contentType: string; light: boolean }
  | { part: { start: number; end: number }; size: number; body: Uint8Array; contentType: string; light: false }
  | {
      part: { start: number; end: number };
      size: number;
      stream: ReadableStream<Uint8Array>;
      contentType: string;
      light: false;
    }
  | { bad: true; size: number }
  | { redirect: string }
> {
  const review = await requireReview(deps.db, userId, orgId, reviewId);
  const [v] = await deps.db
    .select()
    .from(videoReviewVersions)
    .where(and(eq(videoReviewVersions.reviewId, review.id), eq(videoReviewVersions.version, version)));
  if (!v) throw new NotFoundError("No such version");
  const file = await versionFile(deps, orgId, v.artifactId);
  if (!file) throw new NotFoundError("The video of this version was removed");
  if (!options.original && v.lightState === "ready") {
    const light = await file.store.get(lightKey(file.blobKey)).catch(() => null);
    if (light) return { body: light.body, contentType: "video/mp4", light: true };
    await deps.db.update(videoReviewVersions).set({ lightState: "" }).where(eq(videoReviewVersions.id, v.id));
    await queueLight(deps, orgId, v.id);
  }
  // The original, exactly the part the player asks for, as the store reads it: Apple's player gives up on a part
  // shorter than it asked for, and a long one is never held whole here.
  if (file.store.streamRange) {
    const asked = rangePart(options.range, file.size, Number.POSITIVE_INFINITY);
    if (asked === "bad") return { bad: true, size: file.size };
    if (asked) {
      const read = await file.store.streamRange(file.blobKey, asked.start, asked.end);
      if (read) {
        return {
          stream: read.stream,
          part: asked,
          size: read.total,
          contentType: read.contentType || "video/mp4",
          light: false,
        };
      }
    }
  }
  // Else only the part the player asks for (up to a cap), where the store reads parts (S3, the disk).
  const part = file.store.getRange ? rangePart(options.range, file.size) : null;
  if (part === "bad") return { bad: true, size: file.size };
  if (part && file.store.getRange) {
    const read = await file.store.getRange(file.blobKey, part.start, part.end).catch((error: unknown) => {
      if (error instanceof StorageError && error.code === "range_not_satisfiable") return "bad" as const;
      throw error;
    });
    if (read === "bad") return { bad: true, size: file.size };
    if (!read) throw new NotFoundError("The stored file is missing");
    return { part, size: read.total, body: read.body, contentType: read.contentType || "video/mp4", light: false };
  }
  if (file.size > LIGHT_SOURCE_BYTES) {
    return { redirect: `/api/app/organizations/${orgId}/artifacts/${v.artifactId}/file` };
  }
  const object = await file.store.get(file.blobKey);
  if (!object) throw new NotFoundError("The stored file is missing");
  return { body: object.body, contentType: object.contentType || "video/mp4", light: false };
}

// ---------- files on disk ----------

/**
 * Runs `fn` with the object `key` written to a file of its own on this server's disk, as it is read (never whole in
 * memory where the store streams), then removes it.
 */
export async function onDisk<T>(store: BlobStore, key: string, fn: (path: string, dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), "review-"));
  try {
    const input = join(dir, "in");
    const stream = store.stream ? await store.stream(key) : null;
    if (stream) await Bun.write(input, new Response(stream));
    else {
      const object = await store.get(key);
      if (!object) throw new NotFoundError("The stored file is missing");
      await Bun.write(input, object.body);
    }
    return await fn(input, dir);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Stores a file of this server's disk under `key`: as it is read where the store can, else whole. */
export async function putFromDisk(store: BlobStore, key: string, path: string) {
  if (store.putFile) {
    const hasher = new Bun.CryptoHasher("sha256");
    for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
    const size = (await stat(path)).size;
    await store.putFile(key, path, { contentType: "video/mp4", size, sha256: hasher.digest("hex") });
    return;
  }
  await store.put(key, new Uint8Array(await readFile(path)), { contentType: "video/mp4" });
}

// ---------- shared with the design piece (`design-reviews.ts`) ----------

export {
  BRIEF_SCHEMA as REVIEW_BRIEF_SCHEMA,
  cleanBrief as cleanReviewBrief,
  cleanText as cleanReviewText,
  LINKS_SCHEMA as REVIEW_LINKS_SCHEMA,
  queueLight as queueReviewLight,
  requireReview as requireVideoReview,
  summaries as reviewSummaries,
  versionFile as reviewVersionFile,
  where as reviewWhere,
};
