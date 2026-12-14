import { and, type Database, eq, isNull, schema } from "@talos/db";
import { type ArtifactActor, createFileArtifact, storedFileOfArtifact } from "./artifacts";
import { caches, cachesEnabled } from "./cache";
import { checkDesignPage, type DesignFinding, findingLines } from "./design-check";
import { DESIGN_EDITS, editDesign } from "./design-edit";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { type DesignPreviewWidth, previewKey, previewWidthOf } from "./file-reader";
import { resolveReviewCard } from "./portal-card-links";
import { syncTaskForReviewEvent } from "./portal-task-apply";
import { replyThreadOf } from "./runs";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import {
  cardBackfill,
  cleanLinks,
  cleanReviewBrief,
  cleanReviewText,
  DESIGN_PAGES,
  DESIGN_TOOL_NAME,
  REVIEW_BRIEF_SCHEMA,
  REVIEW_CARD_SCHEMA,
  REVIEW_CHANNEL_SCHEMA,
  REVIEW_LINKS_SCHEMA,
  REVIEW_PORTAL_CLIENT_SCHEMA,
  REVIEW_TASK_SCHEMA,
  requireVideoReview,
  reviewPath,
  reviewPlace,
  reviewSummaries,
  reviewVersionFile,
  type VideoReviewDeps,
  type VideoReviewSummary,
} from "./video-reviews";
import { zip } from "./zip";

const { videoReviewNotes, videoReviews, videoReviewVersions } = schema;

/*
 * Design review (docs/adr/doug-0010-design-review.md): a designer agent sends a piece (a post, a carousel, a cover)
 * for the team's review in the same Revisor as videos. A version is its slides as pictures, in order, and the page they
 * were drawn from (one HTML file with everything inlined), which people open in the editor: they move, resize, rotate,
 * rewrite and swap what is on a slide and save it as the next version. Notes sit on a slide and a point of it; the
 * decision goes back to the agent like a video's, with the page to work from.
 */

export const SEND_DESIGN_FOR_REVIEW_TOOL = DESIGN_TOOL_NAME;
/** The largest editable page: a carousel with its photos and fonts inlined. */
export const DESIGN_SOURCE_BYTES = 40 * 1024 * 1024;
/** A slide's picture, by the name it was stored with. */
const PICTURE_NAME = /\.(png|jpe?g|webp|avif|gif)$/i;
const PAGE_NAME = /\.html?$/i;

/**
 * What in a page would load from elsewhere: the page runs cut off from the network (ADR 0019), so a photo or a font
 * by address never shows. Attributes that fetch (`src`, a stylesheet's `href`, an SVG image's `href`) and CSS `url()`.
 */
export function outsideReferences(html: string): string[] {
  const found = new Set<string>();
  // `%23` is `#` written inside a data: URL (an SVG's own filter or gradient); an extension's leftover tag loads nothing
  // in the editor's frame and harms nothing.
  const local = (ref: string) =>
    /^(data:|blob:|#|%23|about:|chrome-extension:|moz-extension:)/i.test(ref.trim()) || ref.trim() === "";
  const patterns = [
    /<(?:img|script|source|video|audio|iframe|embed|input)\b[^>]*?\ssrc\s*=\s*["']([^"']*)["']/gi,
    /<link\b[^>]*?\shref\s*=\s*["']([^"']*)["']/gi,
    /<(?:image|use|feImage)\b[^>]*?\s(?:xlink:)?href\s*=\s*["']([^"']*)["']/gi,
    /url\(\s*["']?([^"')]*)["']?\s*\)/gi,
    /@import\s+["']([^"']+)["']/gi,
  ];
  for (const pattern of patterns) {
    for (const match of html.matchAll(pattern)) {
      const ref = match[1] ?? "";
      if (!local(ref)) found.add(ref.length > 80 ? `${ref.slice(0, 77)}...` : ref);
    }
  }
  return [...found];
}

export interface SendDesignInput {
  /** The slides, in order: picture files the agent sees from here. */
  pages: string[];
  /** The page the slides were drawn from, everything inlined; absent: pictures only (nothing to edit). */
  sourceArtifactId?: string;
  title?: string;
  client?: string;
  note?: string;
  /** A design review it sent before: this is its next version. */
  reviewId?: string;
  brief?: string;
  links?: unknown;
  /** The group the review lives in, by name; absent: this conversation (`reviewPlace`). */
  channel?: string;
  /** The portal task the piece is for (`#125`): it gives the portal's client and card (doug-0010 §8). */
  task?: string;
  /** The portal's client id, when there is no task (`aurora`). */
  portalClient?: string;
  /** The Gestão card the piece is for, by its id or its link (docs/adr/doug-0162-manual-client-approval-upload.md). */
  card?: string;
  /** What the check already found on this very page (an edit made here measured it): it isn't measured again. */
  checked?: DesignFinding[];
}

/** The agent sends a design piece for review, or its next version. */
export async function sendDesignForReview(
  deps: VideoReviewDeps,
  ctx: Pick<ToolContext, "orgId" | "agentId" | "runId" | "channelId" | "threadRootId" | "triggerMessageId">,
  input: SendDesignInput,
): Promise<{ review: VideoReviewSummary; link: string; created: boolean; findings: DesignFinding[] }> {
  const actor: ArtifactActor = {
    type: "agent",
    agentId: ctx.agentId,
    channelId: ctx.channelId,
    threadId: replyThreadOf(ctx),
    runId: ctx.runId,
  };
  const pages = [...new Set(input.pages)];
  if (pages.length === 0) throw new ValidationError("Send at least one slide", "video_review.no_pages");
  if (pages.length > DESIGN_PAGES) {
    throw new ValidationError(`At most ${DESIGN_PAGES} slides a piece`, "video_review.too_many_pages");
  }
  for (const id of pages) {
    const file = await storedFileOfArtifact(deps.artifacts, actor, ctx.orgId, id);
    if (!PICTURE_NAME.test(file.name)) {
      throw new ValidationError(`${file.name} is not a picture (.png, .jpg, .webp)`, "video_review.not_picture");
    }
  }
  const html = input.sourceArtifactId ? await checkSource(deps, actor, ctx.orgId, input.sourceArtifactId) : null;
  // The page as drawn (doug-0010, addendum 2026-12-09): what is plainly broken stays with the agent; the rest goes
  // back with the link.
  const findings =
    html === null ? [] : (input.checked ?? (await checkDesignPage(deps.pageMeasurer, html, pages.length)) ?? []);
  if (findings.some((f) => f.level === "fix")) {
    throw new ValidationError(
      `The piece has things to fix before the team sees it:\n${findingLines(findings)}\nFix them in the page, render the slides again and send it. Something on purpose (a word bleeding off the edge, a ghost word) is marked data-check="off" on its element.`,
      "video_review.design_check",
    );
  }

  const note = cleanReviewText(input.note ?? "");
  const now = new Date();
  const created = !input.reviewId;
  // Its Gestão card, so the approved slides and cover are saved on it, never uploaded to the client on their own.
  const link = await resolveReviewCard(deps.db, ctx.orgId, ctx, {
    card: input.card,
    task: input.task,
    portalClient: input.portalClient,
  });
  const version = {
    artifactId: pages[0] as string,
    note,
    pages: pages.map((artifactId) => ({ artifactId })),
    sourceArtifactId: input.sourceArtifactId ?? null,
  };
  const reviewId = await deps.db.transaction(async (tx) => {
    if (input.reviewId) {
      const [review] = await tx
        .select()
        .from(videoReviews)
        .where(and(eq(videoReviews.orgId, ctx.orgId), eq(videoReviews.id, input.reviewId)))
        .for("update");
      if (!review) throw new NotFoundError("No such review");
      if (review.agentId !== ctx.agentId) {
        throw new ValidationError("This review is another agent's piece", "video_review.not_yours");
      }
      if (review.medium !== "design") {
        throw new ValidationError("This review is a video: use send_for_review", "video_review.wrong_medium");
      }
      const next = review.version + 1;
      await tx.insert(videoReviewVersions).values({ orgId: ctx.orgId, reviewId: review.id, version: next, ...version });
      await tx
        .update(videoReviews)
        .set({
          version: next,
          status: "in_review",
          archivedReason: null,
          decidedBy: null,
          decidedAt: null,
          updatedAt: now,
          ...(input.title?.trim() ? { title: input.title.trim().slice(0, 200) } : {}),
          ...(input.brief?.trim() ? { brief: cleanReviewBrief(input.brief) } : {}),
          ...cardBackfill(review, link),
          ...(input.links !== undefined && cleanLinks(input.links).length > 0
            ? { links: cleanLinks(input.links) }
            : {}),
        })
        .where(eq(videoReviews.id, review.id));
      return review.id;
    }
    const place = await reviewPlace(tx as unknown as Database, ctx, input.channel);
    const [row] = await tx
      .insert(videoReviews)
      .values({
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        ...place,
        medium: "design",
        portalClient: link?.portalClient ?? null,
        portalCard: link?.portalCard ?? null,
        taskId: link?.taskId ?? null,
        title: input.title?.trim().slice(0, 200) || "Peça",
        client: input.client?.trim().slice(0, 80) ?? "",
        brief: cleanReviewBrief(input.brief ?? ""),
        links: cleanLinks(input.links),
      })
      .returning({ id: videoReviews.id });
    if (!row) throw new Error("design review not inserted");
    await tx.insert(videoReviewVersions).values({ orgId: ctx.orgId, reviewId: row.id, version: 1, ...version });
    return row.id;
  });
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
        details: { version: reviewRow.version, medium: "design" },
      },
    ).catch(() => {});
  }
  const [review] = await reviewSummaries(deps.db, ctx.orgId, [reviewId]);
  if (!review) throw new Error("design review not found after send");
  return {
    review,
    link: deps.publicUrl.replace(/\/+$/, "") + reviewPath(ctx.orgId, review.id),
    created,
    findings,
  };
}

/** The editable page must be one HTML file, small enough, with nothing loaded from elsewhere: its text. */
async function checkSource(
  deps: VideoReviewDeps,
  actor: ArtifactActor,
  orgId: string,
  artifactId: string,
): Promise<string> {
  const file = await storedFileOfArtifact(deps.artifacts, actor, orgId, artifactId);
  if (!PAGE_NAME.test(file.name)) {
    throw new ValidationError(`${file.name} is not an HTML page (.html)`, "video_review.not_page");
  }
  if (file.size > DESIGN_SOURCE_BYTES) {
    throw new ValidationError("The page is larger than 40 MB: shrink its photos", "video_review.page_too_large");
  }
  const stored = await reviewVersionFile(deps, orgId, artifactId);
  const object = stored ? await stored.store.get(stored.blobKey) : null;
  if (!object) throw new NotFoundError("The page's file is missing");
  const html = new TextDecoder().decode(object.body);
  const outside = outsideReferences(html);
  if (outside.length > 0) {
    throw new ValidationError(
      `The page loads files from elsewhere, which the editor cannot show: ${outside.slice(0, 4).join(", ")}. Inline every photo, logo and font as a data: URL and upload it again.`,
      "video_review.page_not_inlined",
    );
  }
  return html;
}

const toolText = (value: unknown) => (typeof value === "string" ? value : "");

function sendDesignTool(deps: VideoReviewDeps): ToolDefinition {
  return {
    name: SEND_DESIGN_FOR_REVIEW_TOOL,
    description:
      'Send a design piece you made (a post, a carousel, a cover, a thumbnail) for the team\'s review: they see the slides, pin notes on a point of a slide, can open the piece in the editor and fix things by hand (move, resize, rewrite, swap a photo), and approve it or ask for changes; the answer comes back to this conversation with every note, its slide and point, and the page to work from. `pages`: the slides as pictures (PNG or JPG at the final size), one file per slide, in order, uploaded here first with `upload_file` (attach: false); never one sheet with every slide side by side. `source_artifact_id`: the HTML the slides were drawn from, so people can edit it: one file, every photo, logo and font inlined as data: URLs (nothing loaded by address), each slide a `<section class="slide">` (or `data-slide`) at its final size, and each thing someone may want to move or change marked `data-layer="Name"` (title, photo, logo, button...). The page is checked as drawn before the team sees it: a text cut at the slide\'s edge or hidden in its box, text that can\'t be read on its background, or slides that don\'t match the pictures come back to you to fix (mark an element `data-check="off"` when that is on purpose, like a word bleeding off the edge), and smaller points come back with the link. For the next version after changes were asked, pass its `review_id`: never open a second review for the same piece. `note` says in a line what it is or what changed. Then post the link this answers with to the people who review, in your reply: the conversation shows it as the post itself (the client\'s profile, the slides to swipe, Aprovar and Pedir ajuste), so the slides need no other file on the reply. When someone asked you for the piece (a person or another agent), give them the link: whoever passes the piece on posts that same link.',
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        pages: {
          type: "array",
          minItems: 1,
          maxItems: DESIGN_PAGES,
          items: { type: "string", minLength: 36, maxLength: 36 },
          description: "The slides' picture files (artifact ids), in order.",
        },
        source_artifact_id: { type: "string", minLength: 36, maxLength: 36 },
        title: { type: "string", maxLength: 200, description: "What the piece is, as the team would call it." },
        client: { type: "string", maxLength: 80, description: "The client it is for." },
        note: { type: "string", maxLength: 2000 },
        review_id: { type: "string", minLength: 36, maxLength: 36 },
        brief: REVIEW_BRIEF_SCHEMA,
        links: REVIEW_LINKS_SCHEMA,
        channel: REVIEW_CHANNEL_SCHEMA,
        card: REVIEW_CARD_SCHEMA,
        task: REVIEW_TASK_SCHEMA,
        portal_client: REVIEW_PORTAL_CLIENT_SCHEMA,
      },
      required: ["pages"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Send "${toolText(input.title) || "a piece"}" for review` }),
    async execute(input, ctx): Promise<ToolOutput> {
      try {
        const sent = await sendDesignForReview(deps, ctx, {
          pages: Array.isArray(input.pages) ? input.pages.filter((p): p is string => typeof p === "string") : [],
          sourceArtifactId: toolText(input.source_artifact_id) || undefined,
          title: toolText(input.title) || undefined,
          client: toolText(input.client) || undefined,
          note: toolText(input.note) || undefined,
          reviewId: toolText(input.review_id) || undefined,
          brief: toolText(input.brief) || undefined,
          links: input.links,
          channel: toolText(input.channel) || undefined,
          task: toolText(input.task) || undefined,
          portalClient: toolText(input.portal_client) || undefined,
          card: toolText(input.card) || undefined,
        });
        return {
          content:
            `${sent.created ? "In review" : `Version ${sent.review.version} in review`}: "${sent.review.title}" ` +
            `(review_id ${sent.review.id}). Link: ${sent.link}\n` +
            "Post this link where the piece is delivered (and give it to whoever asked for it, to pass on): the conversation shows it as the post, slides and all." +
            (sent.findings.length > 0
              ? `\nWorth a look before the team does (send a next version with review_id if you change something):\n${findingLines(sent.findings)}`
              : ""),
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

const STYLE_SCHEMA = {
  type: "object",
  properties: {
    font_size: { type: "number", description: "px" },
    color: { type: "string", description: "a CSS color: #F5A524, rgb(...), white" },
    background: { type: "string", description: "the box's fill, a CSS color" },
    width: { type: "number", description: "px" },
    height: { type: "number", description: "px" },
    opacity: { type: "number", minimum: 0, maximum: 1 },
    font_weight: { type: "number", minimum: 100, maximum: 1000 },
    letter_spacing: { type: "number", description: "px" },
    line_height: { type: "number", description: "times the font size" },
    text_align: { type: "string", enum: ["left", "center", "right", "justify"] },
    rotate: { type: "number", description: "degrees" },
  },
  additionalProperties: false,
};

function editDesignTool(deps: VideoReviewDeps): ToolDefinition {
  return {
    name: "edit_design",
    description:
      'Change a piece you sent with send_design_for_review by its layers (the elements marked `data-layer`), without rewriting or rendering it: the server applies the edits to its newest version\'s page (keeping what a person fixed by hand in the editor), checks it, pictures every slide and sends it as the next version of the same review, answering with its link. Use it for the changes the team asks on a piece ("título menor", "troca a foto", "tira o selo", "duplica a lâmina 3"); for a new layout, a new slide made from scratch or another piece, change the page yourself and send it. `edits`, in order, each one of: a layer\'s change `{layer, slide?, text?, style?, move?, image?, hidden?}` (`slide` from 1, absent: every slide where that layer is; `text` replaces its words; `style` sets size, color and the rest; `move` shifts it by `{x, y}` pixels; `image` puts a picture file in it, an img\'s source or the box\'s background), `{layer, slide?, remove: true}`, or a slide\'s `{slide_action: "duplicate" | "remove" | "move", slide, to?}`. A layer not found refuses the whole call and lists each slide\'s layers. `note` says in a line what changed.',
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        review_id: { type: "string", minLength: 36, maxLength: 36 },
        edits: {
          type: "array",
          minItems: 1,
          maxItems: DESIGN_EDITS,
          items: {
            type: "object",
            properties: {
              layer: { type: "string", maxLength: 60, description: "The data-layer's name" },
              slide: { type: "integer", minimum: 1 },
              text: { type: "string", maxLength: 2000 },
              style: STYLE_SCHEMA,
              move: {
                type: "object",
                properties: { x: { type: "number" }, y: { type: "number" } },
                additionalProperties: false,
              },
              image: { type: "string", minLength: 36, maxLength: 36, description: "A picture's file id" },
              hidden: { type: "boolean" },
              remove: { type: "boolean", enum: [true] },
              slide_action: { type: "string", enum: ["duplicate", "remove", "move"] },
              to: { type: "integer", minimum: 1 },
            },
            additionalProperties: false,
          },
        },
        note: { type: "string", maxLength: 2000 },
      },
      required: ["review_id", "edits"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Edit a piece in review" }),
    async execute(input, ctx): Promise<ToolOutput> {
      try {
        const edited = await editDesign(deps, ctx, { reviewId: toolText(input.review_id), edits: input.edits });
        const sent = await sendDesignForReview(deps, ctx, {
          pages: edited.pages,
          sourceArtifactId: edited.sourceArtifactId,
          reviewId: edited.reviewId,
          note: toolText(input.note) || undefined,
          checked: edited.findings,
        });
        return {
          content:
            `Version ${sent.review.version} in review: "${sent.review.title}" (review_id ${sent.review.id}), ` +
            `${edited.pages.length} slide${edited.pages.length === 1 ? "" : "s"}. Link: ${sent.link}\n` +
            "Post this link where the piece is delivered, as with send_design_for_review." +
            (sent.findings.length > 0 ? `\nWorth a look before the team does:\n${findingLines(sent.findings)}` : ""),
          data: { reviewId: sent.review.id, version: sent.review.version },
        };
      } catch (error) {
        if (error instanceof ValidationError || error instanceof NotFoundError) {
          return { content: `Not edited: ${error.message}`, isError: true };
        }
        throw error;
      }
    },
  };
}

/**
 * `send_design_for_review`, and `edit_design` where the server's browser can edit pages, for agents in a run (a
 * routine's background run sends nothing).
 */
export function createDesignReviewToolSource(deps: VideoReviewDeps | null): ToolSource {
  return {
    name: "design-review",
    async tools(ctx) {
      if (!deps || !ctx.runId || ctx.background) return [];
      return deps.pageMeasurer?.pageWork ? [sendDesignTool(deps), editDesignTool(deps)] : [sendDesignTool(deps)];
    },
  };
}

// ---------- the person's side ----------

async function designReview(deps: Pick<VideoReviewDeps, "db">, userId: string, orgId: string, reviewId: string) {
  const review = await requireVideoReview(deps.db, userId, orgId, reviewId);
  if (review.medium !== "design") throw new NotFoundError("No such design review");
  return review;
}

async function versionRow(deps: Pick<VideoReviewDeps, "db">, reviewId: string, version: number) {
  const [v] = await deps.db
    .select()
    .from(videoReviewVersions)
    .where(and(eq(videoReviewVersions.reviewId, reviewId), eq(videoReviewVersions.version, version)));
  if (!v) throw new NotFoundError("No such version");
  return v;
}

async function bytesOf(deps: Pick<VideoReviewDeps, "db" | "artifacts">, orgId: string, artifactId: string) {
  const file = await reviewVersionFile(deps, orgId, artifactId);
  const object = file ? await file.store.get(file.blobKey) : null;
  if (!object) throw new NotFoundError("The file of this version was removed", "video_review.file_removed");
  return object;
}

/** Concurrent requests for the same slide preview share one generation and bucket read. */
const inFlightPreviews = new Map<
  string,
  Promise<{ body: Uint8Array; contentType: string; previewWidth: DesignPreviewWidth | null }>
>();

/**
 * One slide's picture, after the same check as the review itself. When `options.width` is given, serves a light
 * preview (WebP/JPEG snapped to `DESIGN_PREVIEW_WIDTHS`) cached beside the artifact version's bytes and in process
 * memory; without `width`, returns the original bytes for zoom and download.
 */
export async function designPage(
  deps: Pick<VideoReviewDeps, "db" | "artifacts" | "imagePreview">,
  userId: string,
  orgId: string,
  reviewId: string,
  version: number,
  page: number,
  options: { width?: number } = {},
): Promise<{ body: Uint8Array; contentType: string; previewWidth: DesignPreviewWidth | null }> {
  const review = await designReview(deps, userId, orgId, reviewId);
  const v = await versionRow(deps, review.id, version);
  const slide = (v.pages ?? [])[page - 1];
  if (!slide) throw new NotFoundError("No such slide");
  const file = await reviewVersionFile(deps, orgId, slide.artifactId);
  if (!file) throw new NotFoundError("The file of this version was removed", "video_review.file_removed");
  if (options.width === undefined) {
    const object = await file.store.get(file.blobKey);
    if (!object) throw new NotFoundError("The file of this version was removed", "video_review.file_removed");
    return { body: object.body, contentType: object.contentType || "image/png", previewWidth: null };
  }
  const width = previewWidthOf(options.width);
  const key = previewKey(file.blobKey, width);
  const cacheId = `${orgId}:${file.storageConfigId ?? "platform"}:${key}`;
  if (cachesEnabled()) {
    const hit = caches.designPreviews.get(cacheId);
    if (hit) return { ...hit, previewWidth: width };
  }
  const existing = inFlightPreviews.get(cacheId);
  if (existing) return existing;
  const load = (async () => {
    const cached = await file.store.get(key).catch(() => null);
    if (cached && cached.body.byteLength > 0) {
      const result = { body: cached.body, contentType: cached.contentType || "image/webp" };
      if (cachesEnabled()) caches.designPreviews.set(cacheId, result);
      return { ...result, previewWidth: width };
    }
    const object = await file.store.get(file.blobKey);
    if (!object) throw new NotFoundError("The file of this version was removed", "video_review.file_removed");
    if (deps.imagePreview) {
      const made = await deps.imagePreview(object.body, { width }).catch(() => null);
      if (made && made.body.byteLength > 0) {
        await file.store.put(key, made.body, { contentType: made.contentType }).catch(() => undefined);
        if (cachesEnabled()) caches.designPreviews.set(cacheId, made);
        return { ...made, previewWidth: width };
      }
    }
    return { body: object.body, contentType: object.contentType || "image/png", previewWidth: null };
  })().finally(() => {
    inFlightPreviews.delete(cacheId);
  });
  inFlightPreviews.set(cacheId, load);
  return load;
}

/** Packs every slide of a design version into one `.zip` archive, in order, for download. */
export async function designPagesZip(
  deps: Pick<VideoReviewDeps, "db" | "artifacts">,
  userId: string,
  orgId: string,
  reviewId: string,
  version: number,
): Promise<Uint8Array> {
  const review = await designReview(deps, userId, orgId, reviewId);
  const v = await versionRow(deps, review.id, version);
  const pages = v.pages ?? [];
  if (pages.length === 0) throw new NotFoundError("No slides");
  const entries: [string, Uint8Array][] = [];
  for (let i = 0; i < pages.length; i++) {
    const slide = pages[i];
    if (!slide) continue;
    const file = await reviewVersionFile(deps, orgId, slide.artifactId);
    if (!file) throw new NotFoundError("The file of this version was removed", "video_review.file_removed");
    const object = await file.store.get(file.blobKey);
    if (!object) throw new NotFoundError("The file of this version was removed", "video_review.file_removed");
    const type = object.contentType || "image/png";
    const ext = type.includes("jpeg") ? "jpg" : type.includes("webp") ? "webp" : type.includes("pdf") ? "pdf" : "png";
    entries.push([`${String(i + 1).padStart(2, "0")}.${ext}`, object.body]);
  }
  return zip(entries, { store: () => true });
}

/** A version's editable page, as text: the editor runs it in a frame cut off from the app and the network. */
export async function designSource(
  deps: Pick<VideoReviewDeps, "db" | "artifacts">,
  userId: string,
  orgId: string,
  reviewId: string,
  version: number,
): Promise<string> {
  const review = await designReview(deps, userId, orgId, reviewId);
  const v = await versionRow(deps, review.id, version);
  if (!v.sourceArtifactId) throw new NotFoundError("This version has no editable page");
  return new TextDecoder().decode((await bytesOf(deps, orgId, v.sourceArtifactId)).body);
}

const slug = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "peca";

/**
 * A person saves what they did in the editor as the next version: the page goes into the review's conversation as
 * their file, the version is theirs (`edited_by`), and the notes they had not sent yet move along with it, so the
 * decision still carries them. Only on the newest version while it is in review: an agent working on changes would
 * otherwise build on a page that is no longer the piece.
 */
export async function saveDesignEdit(
  deps: Pick<VideoReviewDeps, "db" | "pubsub" | "artifacts">,
  userId: string,
  orgId: string,
  reviewId: string,
  input: { baseVersion: number; html: string; note?: string },
): Promise<VideoReviewSummary> {
  const review = await designReview(deps, userId, orgId, reviewId);
  if (review.status !== "in_review") {
    throw new ConflictError("This piece is not in review now", "video_review.not_open");
  }
  if (input.baseVersion !== review.version) {
    throw new ConflictError("A newer version arrived while you edited", "video_review.stale_version");
  }
  const base = await versionRow(deps, review.id, review.version);
  if (!base.sourceArtifactId) throw new ValidationError("This version has no editable page", "video_review.no_page");
  const bytes = new TextEncoder().encode(input.html);
  if (bytes.byteLength === 0) throw new ValidationError("The page is empty", "video_review.empty_page");
  if (bytes.byteLength > DESIGN_SOURCE_BYTES) {
    throw new ValidationError("The page is larger than 40 MB: use smaller photos", "video_review.page_too_large");
  }
  const next = review.version + 1;
  const file = await createFileArtifact(deps.artifacts, { type: "person", userId }, orgId, {
    title: `${review.title} V${next}`.slice(0, 200),
    name: `${slug(review.title)}-v${next}.html`,
    contentType: "text/html",
    channelId: review.channelId,
    threadId: review.threadId,
    note: "Editada no Revisor",
    // Whoever sees the review edits it, reading its conversation or not (doug-0014).
    placed: true,
    bytes,
  });
  const note = cleanReviewText(input.note ?? "");
  await deps.db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ version: videoReviews.version, status: videoReviews.status })
      .from(videoReviews)
      .where(eq(videoReviews.id, review.id))
      .for("update");
    if (!locked || locked.version !== review.version || locked.status !== "in_review") {
      throw new ConflictError("A newer version arrived while you edited", "video_review.stale_version");
    }
    await tx.insert(videoReviewVersions).values({
      orgId,
      reviewId: review.id,
      version: next,
      artifactId: file.id,
      note,
      pages: [],
      sourceArtifactId: file.id,
      editedBy: userId,
    });
    await tx.update(videoReviews).set({ version: next, updatedAt: new Date() }).where(eq(videoReviews.id, review.id));
    await tx
      .update(videoReviewNotes)
      .set({ version: next })
      .where(
        and(
          eq(videoReviewNotes.reviewId, review.id),
          eq(videoReviewNotes.version, review.version),
          isNull(videoReviewNotes.sentAt),
        ),
      );
  });
  const [summary] = await reviewSummaries(deps.db, orgId, [review.id]);
  if (!summary) throw new NotFoundError("No such review");
  return summary;
}
