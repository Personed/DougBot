import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ApprovalPortal,
  ApprovalPortalError,
  PORTAL_CARD_STATES,
  PORTAL_FILE_BYTES,
  PORTAL_TYPES,
  type PortalCard,
  type PortalCardInput,
  type PortalClientColor,
  type PortalItem,
  type PortalJob,
  type PortalState,
  type PortalStatus,
  type PortalType,
  type PubSub,
  takesNewVersion,
  type VideoCopies,
} from "@talos/adapters";
import { and, type Database, desc, eq, gte, inArray, isNull, lte, or, schema, sql } from "@talos/db";
import {
  getPortalClient,
  listPortalClients,
  type PortalClientNaming,
  portalClientNaming,
  upsertPortalClient,
} from "./approval-portal-clients";
import {
  cardStage,
  labelIdsByName,
  memberIdsByName,
  myPortalWork,
  type PlanCard,
  planTool,
  portalPlan,
  type ReviewsOf,
} from "./approval-portal-plan";
import { type CardReview, cardReviews } from "./approval-portal-reviews";
import { cancelPortalTask, portalHere, syncPortalTaskForItem } from "./approval-portal-tasks";
import {
  type ArtifactActor,
  type ArtifactDeps,
  artifactFile,
  createFileArtifact,
  storedFileOfArtifact,
} from "./artifacts";
import { ValidationError } from "./errors";
import { postKey } from "./file-reader";
import { can, getMembership, type Membership } from "./organizations";
import { collectPortalCardAttachments, findArchivedPortalCard, formatAttachmentLines } from "./portal-attachments";
import { safeDeleteCard } from "./portal-card-backup";
import { parsePortalCardRef, sendAuthorizationForRun } from "./portal-card-links";
import { cardDayRefusal } from "./portal-list-weeks";
import { tellNewVersionUp } from "./portal-loop";
import { isPortalVideoName, unlinkCardIfConsumed, verifyPortalPost } from "./portal-send-verify";
import { personBehindCall } from "./requester";
import { reviewGate, reviewGateRefusal } from "./review-gate";
import { replyThreadOf } from "./runs";
import { stepOutcomeOf } from "./step-outcome";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import { untrustedBlock } from "./untrusted";

/**
 * The approval portal inside the workspace (ADR 9001): the team's board of what it makes for each client, and the
 * one way a post goes up for the client's approval. Two cards are the team's own (`todo`, `doing`); from the send on,
 * a post is the portal's and its column follows what the client does there. The send is code from end to end: a
 * person's button and an agent's tool both end in `sendForApproval`, and no model sits between them and the portal.
 */

/** The board's columns, in order. `posted` is the board's second tab. */
export const PORTAL_COLUMNS = ["todo", "doing", "approval", "adjusting", "approved", "scheduled", "posted"] as const;
export type PortalColumn = (typeof PORTAL_COLUMNS)[number];

/**
 * Whose move it is: the client's (`approval`), the team's (`adjusting`, and `approved`: it waits for the team to
 * schedule it), nobody's (`scheduled`, `posted`).
 */
const COLUMN_OF: Record<PortalStatus, PortalColumn> = {
  sent: "approval",
  seen: "approval",
  adjusted: "approval",
  adjust_requested: "adjusting",
  adjusting: "adjusting",
  approved: "approved",
  scheduled: "scheduled",
  published: "posted",
};

export const portalColumnOf = (item: Pick<PortalItem, "status">): PortalColumn => COLUMN_OF[item.status];

/**
 * Posts the client approved that nobody released yet, across every client, the longest waiting first: what waits for
 * a person of the team to schedule it by hand (ADR 9001, addendum 2026-11-17). Home shows them under "Waiting on you".
 */
export async function portalToSchedule(portal: ApprovalPortal): Promise<PortalItem[]> {
  return (await portal.items())
    .filter((item) => item.status === "approved" && !item.released)
    .sort((a, b) => (a.updatedAt ?? "").localeCompare(b.updatedAt ?? "") || a.id.localeCompare(b.id));
}

export interface PortalClientSummary {
  client: string;
  counts: Record<PortalColumn, number>;
  /** Everything not posted yet. */
  open: number;
  /** The next date among what is scheduled, if any. */
  next: string | null;
  /** The colour the team gave it; null: none, the apps draw its mark in a hue of its name. */
  color: PortalClientColor | null;
  /** Its logo's stored file (`portalLogoPath` makes its address); null: none. */
  logo: string | null;
}

/** A team's card on the board, with what the team decided of it in Review (ADR 9001, addendum 2026-11-18). */
export type BoardCard = PortalCard & { review: CardReview | null };

export interface PortalBoard {
  client: string;
  state: PortalState;
  /**
   * The team's cards by their own stage. One the team approved in Review is still in its stage here (an app from
   * before reads it there) and carries `review`: the apps draw it under Approved, ready to go up.
   */
  cards: { todo: BoardCard[]; doing: BoardCard[] };
  items: {
    approval: PortalItem[];
    adjusting: PortalItem[];
    approved: PortalItem[];
    scheduled: PortalItem[];
    posted: PortalItem[];
  };
}

const emptyCounts = (): Record<PortalColumn, number> => ({
  todo: 0,
  doing: 0,
  approval: 0,
  adjusting: 0,
  approved: 0,
  scheduled: 0,
  posted: 0,
});

/**
 * Every client with its counts per column, the ones with the most open work first. A card not sent yet counts where
 * the team's review puts it (`cardStage`): approved by the team, under Approved. A client is listed once the portal
 * has anything of it (a post, a card, even one delivered or on a shelf, a colour or a logo), so one with nothing
 * open right now still shows, with its zeros (ADR 9001 §21).
 */
export async function portalOverview(
  portal: ApprovalPortal,
  reviewsOf: ReviewsOf = async () => new Map(),
  /** Clients and projects made in the app, listed even while they have nothing yet. */
  made: Iterable<string> = [],
): Promise<PortalClientSummary[]> {
  const [items, cards, looks] = await Promise.all([portal.items(), portal.cards(), portal.clientLooks()]);
  const reviews = await reviewsOf(cards);
  const byClient = new Map<string, PortalClientSummary>();
  const of = (client: string) => {
    let summary = byClient.get(client);
    if (!summary) {
      summary = {
        client,
        counts: emptyCounts(),
        open: 0,
        next: null,
        color: looks.colors[client] ?? null,
        logo: looks.logos[client] ?? null,
      };
      byClient.set(client, summary);
    }
    return summary;
  };
  for (const item of items) {
    const summary = of(item.client);
    const column = portalColumnOf(item);
    summary.counts[column] += 1;
    if (column === "scheduled" && item.scheduledFor && (!summary.next || item.scheduledFor < summary.next)) {
      summary.next = item.scheduledFor;
    }
  }
  // A card that was sent is counted as its post, in the portal's column. A client's material is nobody's work, and
  // its finance too (ADR 9001 §21).
  for (const card of cards) {
    const summary = of(card.client);
    if (card.item || card.done || card.material || card.finance) continue;
    summary.counts[cardStage(card, undefined, reviews.get(card.id) ?? null)] += 1;
  }
  for (const client of [...Object.keys(looks.colors), ...Object.keys(looks.logos), ...made]) of(client);
  for (const summary of byClient.values()) {
    summary.open = PORTAL_COLUMNS.reduce((sum, c) => sum + (c === "posted" ? 0 : summary.counts[c]), 0);
  }
  return [...byClient.values()].sort((a, b) => b.open - a.open || a.client.localeCompare(b.client));
}

/** One client's board. Dated posts by date, the rest by the last change. */
export async function portalBoard(
  portal: ApprovalPortal,
  client: string,
  reviewsOf: ReviewsOf = async () => new Map(),
): Promise<PortalBoard> {
  const [items, cards] = await Promise.all([portal.items(), portal.cards(client)]);
  const reviews = await reviewsOf(cards);
  const board: PortalBoard = {
    client,
    // Read after the posts: it says how fresh that very read was.
    state: await portal.state(),
    cards: { todo: [], doing: [] },
    items: { approval: [], adjusting: [], approved: [], scheduled: [], posted: [] },
  };
  for (const card of cards) {
    if (card.item || card.done || card.material || card.finance) continue;
    board.cards[card.state].push({ ...card, review: reviews.get(card.id) ?? null });
  }
  for (const item of items) {
    if (item.client !== client) continue;
    board.items[portalColumnOf(item) as keyof PortalBoard["items"]].push(item);
  }
  const byDate = (a: PortalItem, b: PortalItem) =>
    (a.scheduledFor ?? "9999").localeCompare(b.scheduledFor ?? "9999") ||
    (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
  board.items.approved.sort(byDate);
  board.items.scheduled.sort(byDate);
  board.items.posted.sort((a, b) =>
    (b.publishedAt ?? b.scheduledFor ?? "").localeCompare(a.publishedAt ?? a.scheduledFor ?? ""),
  );
  return board;
}

export interface SendForApproval {
  client: string;
  type: PortalType;
  /** Drive files (artifact ids), in the carousel's order. */
  artifactIds: string[];
  coverArtifactId?: string;
  title?: string;
  caption?: string;
  editor?: string;
  card?: string;
  /** The post this send is a new version of, when the sender knows it (`PortalSend.replaces`). */
  replaces?: string;
  key?: string;
  by?: string;
}

/** A send takes this many files: a carousel's most. */
export const PORTAL_SEND_FILES = 20;

/** A Drive file ready to go to the portal: already in memory, or opened as a stream on upload. */
export type PortalReadFile =
  | { name: string; bytes: Uint8Array }
  | { name: string; size: number; open: () => Promise<ReadableStream<Uint8Array> | Uint8Array> };

const portalFileSize = (file: PortalReadFile) => ("bytes" in file ? file.bytes.byteLength : file.size);

async function uploadPortalFile(portal: ApprovalPortal, file: PortalReadFile): Promise<string> {
  if ("bytes" in file) return portal.upload(file.name, file.bytes);
  const opened = await file.open();
  if (opened instanceof Uint8Array) return portal.upload(file.name, opened);
  if (portal.uploadStream) return portal.uploadStream(file.name, opened, file.size);
  return portal.upload(file.name, new Uint8Array(await new Response(opened).arrayBuffer()));
}

/**
 * Who made a post's files (docs/adr/doug-0105-client-portal-loop.md §1): the handle of the agent that made the first
 * of them, in the post's order. A send that names no editor takes it, so the post's task goes to the agent that made
 * the art and a change the client asks for reaches it at once, whoever sent the post (the agent that talks to the
 * client, a person). Null when no file was made by an agent of the workspace.
 */
export async function portalAuthorOf(db: Database, orgId: string, artifactIds: readonly string[]) {
  const ids = artifactIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (ids.length === 0) return null;
  const made = await db
    .select({ id: schema.artifacts.id, handle: schema.agents.handle })
    .from(schema.artifacts)
    .innerJoin(
      schema.agents,
      and(
        eq(schema.agents.orgId, orgId),
        sql`${schema.agents.id}::text = ${schema.artifacts.createdById}`,
        isNull(schema.agents.archivedAt),
      ),
    )
    .where(
      and(
        eq(schema.artifacts.orgId, orgId),
        eq(schema.artifacts.createdByType, "agent"),
        inArray(schema.artifacts.id, ids),
      ),
    );
  const byId = new Map(made.map((m) => [m.id, m.handle]));
  for (const id of ids) {
    const handle = byId.get(id);
    if (handle) return handle;
  }
  return null;
}

/**
 * Sends Drive files to the portal for the client's approval. `read` is the caller's own reader (a person's or an
 * agent's), so each file passes that caller's access check before a byte leaves. The send goes on in the bridge: the
 * job answered here says how it ended (`ApprovalPortal.job`).
 */
export async function sendForApproval(
  portal: ApprovalPortal,
  read: (artifactId: string) => Promise<PortalReadFile>,
  input: SendForApproval,
): Promise<PortalJob> {
  if (!input.artifactIds.length) throw new ValidationError("Nothing to send: pick at least one file");
  if (input.artifactIds.length > PORTAL_SEND_FILES) {
    throw new ValidationError(`A send takes at most ${PORTAL_SEND_FILES} files`);
  }
  if (input.type === "reel" && input.artifactIds.length !== 1) {
    throw new ValidationError("A reel is one video. Its cover goes as the cover, not as a second file");
  }
  // Every file is checked before the first goes up: a file the caller can't open or one over the size cap stops the
  // send with nothing uploaded.
  const files: PortalReadFile[] = [];
  for (const id of input.artifactIds) files.push(await read(id));
  if (input.type === "reel" && !isPortalVideoName(files[0]?.name ?? "")) {
    throw new ValidationError(
      "A reel needs a video file (.mp4, .mov, .m4v, .webm or .mkv). Send its cover in cover_artifact_id, not as the reel file",
    );
  }
  const cover = input.coverArtifactId ? await read(input.coverArtifactId) : null;
  for (const file of cover ? [...files, cover] : files) {
    if (portalFileSize(file) === 0) throw new ValidationError(`"${file.name}" is empty`);
    if (portalFileSize(file) > PORTAL_FILE_BYTES) throw new ValidationError(`"${file.name}" is too large to send`);
  }
  // A send that finishes a card and says no caption takes the card's: the caption is written on the card (ADR 9001
  // §11), and a post that went up without it reached the client with none.
  let caption = input.caption?.trim() || undefined;
  let cardBeforeItem: string | null = null;
  if (input.card) {
    const cards = await portal.cards(input.client).catch(() => []);
    const before = cards.find((c) => c.id === input.card);
    cardBeforeItem = before?.item ?? null;
    if (!caption) caption = before?.caption.trim() || undefined;
  }
  const uploaded = [];
  for (const file of files) uploaded.push(await uploadPortalFile(portal, file));
  const uploadedCover = cover ? await uploadPortalFile(portal, cover) : undefined;
  let job: PortalJob;
  try {
    job = await portal.send({
      client: input.client,
      type: input.type,
      files: uploaded,
      cover: uploadedCover,
      title: input.title?.trim() || undefined,
      caption,
      editor: input.editor,
      card: input.card,
      replaces: input.replaces,
      key: input.key,
      by: input.by,
    });
  } catch (error) {
    let createdItem = error instanceof ApprovalPortalError ? error.item : null;
    const createdLink = error instanceof ApprovalPortalError ? error.link : null;
    if (!createdItem && input.card && !cardBeforeItem) {
      const afterCards = await portal.cards(input.client).catch(() => []);
      createdItem = afterCards.find((c) => c.id === input.card)?.item ?? null;
    }
    if (createdItem) {
      await unlinkCardIfConsumed(portal, input.client, input.card, createdItem, input.by);
      let removed = false;
      try {
        await portal.deleteItem(input.client, createdItem, input.by);
        removed = true;
      } catch {
        removed = false;
      }
      if (removed) {
        if (error instanceof ApprovalPortalError && error.item) {
          throw new ApprovalPortalError(error.status, error.message);
        }
        throw error;
      }
      const status = error instanceof ApprovalPortalError ? error.status : 502;
      const baseMsg = error instanceof Error ? error.message : String(error);
      const suffix = ` (item ${createdItem}${createdLink ? `, ${createdLink}` : ""} was created at the portal)`;
      throw new ApprovalPortalError(status, baseMsg.includes(createdItem) ? baseMsg : `${baseMsg}${suffix}`, {
        item: createdItem,
        link: createdLink,
      });
    }
    throw error;
  }
  // Before considering a card consumed, confirm the post landed at the portal with all files intact.
  if (job.state === "done" && job.item) {
    const verified = await verifyPortalPost(portal, {
      client: input.client,
      item: job.item,
      type: input.type,
      expectedFiles: files.length,
      hasCover: Boolean(cover),
    });
    if (!verified.ok) {
      await unlinkCardIfConsumed(portal, input.client, input.card, job.item, input.by);
      throw new ApprovalPortalError(502, verified.reason);
    }
  } else if (job.state === "failed") {
    await unlinkCardIfConsumed(portal, input.client, input.card, job.item, input.by);
    const cleaned = await cleanupFailedSend(portal, input.client, job, input.by);
    job = cleaned.job;
  }
  if (input.card && job.state !== "failed") {
    const sentRefs = [
      ...input.artifactIds.map((id, i) => ({ id, name: files[i]?.name ?? id })),
      ...(input.coverArtifactId && cover ? [{ id: input.coverArtifactId, name: cover.name }] : []),
    ];
    await keepSentFiles(portal, input.client, input.card, sentRefs, input.by).catch(() => undefined);
  }
  return job;
}

/**
 * A failed send that already created an item on the portal must not leave a duplicate or broken post waiting for the
 * client: delete it immediately, and if deletion fails, preserve `item` and `link` on the returned job so every caller
 * reports the created id instead of blindly retrying.
 */
export async function cleanupFailedSend(
  portal: Pick<ApprovalPortal, "deleteItem">,
  client: string,
  job: PortalJob,
  by?: string,
): Promise<{ job: PortalJob; removedItem: string | null }> {
  if (job.state !== "failed" || !job.item) return { job, removedItem: null };
  try {
    await portal.deleteItem(client || job.client, job.item, by);
    return { job: { ...job, item: null, link: null }, removedItem: job.item };
  } catch {
    return { job, removedItem: null };
  }
}

/**
 * The Drive files a card went up with stay on it (`PortalCard.files`: "Files of this workspace's Drive that go up with
 * it"): the post keeps its own copies at the portal, which a member's app can't open, so the card's first file is how
 * the overview pictures the post (`PipelineEntry.file`, "Última resposta", docs/adr/doug-0055-redesign-vidro.md). The
 * post's files lead, in its order, and what else the card held follows (as a new version's files take the old ones'
 * place, `sendNewVersion`). Best effort: the send already happened, and a card that can't take them only goes without
 * a picture.
 */
async function keepSentFiles(
  portal: ApprovalPortal,
  client: string,
  cardId: string,
  sent: { id: string; name: string }[],
  by?: string,
) {
  const card = (await portal.cards(client)).find((c) => c.id === cardId);
  if (!card) return;
  const files = [...sent, ...card.files.filter((f) => !sent.some((s) => s.id === f.id))];
  if (files.some((f, i) => card.files[i]?.id !== f.id)) await portal.updateCard(card.id, { files }, by);
}

export interface SendNewVersion {
  client: string;
  /** The post's id at the portal. */
  item: string;
  /** Drive files (artifact ids): the whole post again, in the carousel's order. */
  artifactIds: string[];
  /** What changed. */
  note?: string;
  /** The team's own replacement of a post the client has not decided on (doug-0110). */
  replace?: boolean;
  key?: string;
  by?: string;
}

/**
 * Puts the new version of a post the client sent back at the portal (ADR 9001 §17). Code from end to end, like the
 * first send: the files pass the caller's own reader, all are read before the first goes up, and the version is the
 * client's to approve the moment the bridge has it. Nobody of the team is asked in between.
 */
export async function sendNewVersion(
  portal: ApprovalPortal,
  read: (artifactId: string) => Promise<PortalReadFile>,
  input: SendNewVersion,
): Promise<PortalJob> {
  if (!input.artifactIds.length) throw new ValidationError("Nothing to send: pick at least one file");
  if (input.artifactIds.length > PORTAL_SEND_FILES) {
    throw new ValidationError(`A version takes at most ${PORTAL_SEND_FILES} files`);
  }
  const post = (await portal.items()).find((item) => item.client === input.client && item.id === input.item);
  if (!post) throw new ValidationError(`No post ${input.item} of ${input.client} at the portal`);
  if (post.status === "adjusted" && !input.replace) {
    throw new ValidationError("This post's new version is already with the client: nothing to send again");
  }
  if (!takesNewVersion(post.status, input.replace)) {
    throw new ValidationError(
      input.replace
        ? `Only a post the client has not decided on can be replaced. This one is ${post.status}`
        : `A new version only goes up on a post the client asked a change on. This one is ${post.status}. When a person of the team asked for the replacement, call again with \`replace\``,
    );
  }
  if (post.type === "reel" && input.artifactIds.length !== 1) {
    throw new ValidationError("A reel's new version is one video");
  }
  const files: PortalReadFile[] = [];
  for (const id of input.artifactIds) files.push(await read(id));
  for (const file of files) {
    if (portalFileSize(file) > PORTAL_FILE_BYTES) throw new ValidationError(`"${file.name}" is too large to send`);
  }
  const uploaded = [];
  for (const file of files) uploaded.push(await uploadPortalFile(portal, file));
  const job = await portal.newVersion(input.client, input.item, {
    files: uploaded,
    note: input.note?.trim() || undefined,
    ...(input.replace ? { replace: true } : {}),
    key: input.key,
    by: input.by,
  });
  // The card keeps the post's new files first while preserving any existing files (never dropping prior files).
  const card = (await portal.cards(input.client).catch(() => [])).find((c) => c.item === input.item);
  if (card && job.state !== "failed") {
    const sent = input.artifactIds.map((id, i) => ({ id, name: files[i]?.name ?? "" }));
    const kept = [...sent, ...card.files.filter((f) => !sent.some((s) => s.id === f.id))];
    await portal.updateCard(card.id, { files: kept }, input.by).catch(() => {});
  }
  return job;
}

/** The reason a team approval keeps at most. */
export const TEAM_APPROVAL_NOTE = 500;

export interface ApproveForClient {
  client: string;
  item: string;
  /** Why the team approves in the client's place (the client went quiet, said yes elsewhere). */
  note?: string;
  /** Who approved (a user id), for the bridge's log and the card's comment. */
  by: string;
  /** Their name, written on the card's comment. */
  byName: string;
}

/**
 * The team approves a post in its client's place (ADR 9001 §19): an administrator's last resort when the client
 * stopped answering at the portal. Only a post waiting on the client (`approval`: sent, seen, or its new version
 * sent) can be: it turns `approved` at the portal, which keeps the change in the post's history, and from there it
 * is the same as a client's approval (the workspace's watch sees it change, the card's task follows, what the client
 * set for "after approve" runs). The card it came from says who approved it and why.
 */
export async function approveForClient(portal: ApprovalPortal, input: ApproveForClient): Promise<PortalItem> {
  const post = (await portal.items()).find((item) => item.client === input.client && item.id === input.item);
  if (!post) throw new ValidationError(`No post ${input.item} of ${input.client} at the portal`);
  if (portalColumnOf(post) !== "approval") {
    throw new ValidationError(
      `Only a post waiting on the client's approval can be approved. This one is ${post.status}`,
    );
  }
  const note = input.note?.trim().slice(0, TEAM_APPROVAL_NOTE) ?? "";
  await portal.editItem(input.client, input.item, { status: "approved" }, input.by);
  const card = (await portal.cards(input.client).catch(() => [])).find((c) => c.item === input.item);
  if (card) {
    const said = `Aprovado pela equipe no lugar do cliente, por ${input.byName}.${note ? ` Motivo: ${note}` : ""}`;
    await portal.comment(card.id, said, input.by).catch(() => {});
  }
  return { ...post, status: "approved" };
}

/**
 * A video past this goes to the portal as its post copy, never as the editor's export (docs/adr/doug-0012-editor-
 * delivery.md, the copy the review's send already makes): a 282 MB master of a 72 s reel didn't get through a send,
 * and the client watches it on a phone. What is smaller is light already and goes as it is.
 */
export const PORTAL_VIDEO_COPY_FROM = 50 * 1024 * 1024;
const PORTAL_VIDEO = /\.(mp4|m4v|mov|webm|mkv|avi)$/i;

/** Where a file's bytes are, as `storedFileOfArtifact` says. */
interface StoredPortalFile {
  name: string;
  storageConfigId: string | null;
  blobKey: string;
  size: number;
}

/**
 * A file as it goes to the portal: a video past `PORTAL_VIDEO_COPY_FROM` as its post copy (H.264 up to 1080p, AAC, its
 * index at the front: `postCopyArgs`), kept beside its bytes (`postKey`) so a second send of it is at once, and made
 * from a file on this server's disk, never the master whole in memory. With no ffmpeg, or a copy that fails, the
 * original goes when the portal takes its size.
 */
export async function portalFileBytes(
  deps: ArtifactDeps,
  orgId: string,
  stored: StoredPortalFile,
  copies?: VideoCopies | null,
): Promise<{ name: string; bytes: Uint8Array }> {
  const store = await deps.blobs.forConfig(orgId, stored.storageConfigId);
  if (PORTAL_VIDEO.test(stored.name) && stored.size > PORTAL_VIDEO_COPY_FROM) {
    const name = `${stored.name.replace(PORTAL_VIDEO, "") || "video"}.mp4`;
    const kept = await store.get(postKey(stored.blobKey)).catch(() => null);
    if (kept) return { name, bytes: kept.body };
    if (copies) {
      const dir = await mkdtemp(join(tmpdir(), "portal-"));
      try {
        const input = join(dir, "in");
        const stream = store.stream ? await store.stream(stored.blobKey) : null;
        if (stream) await Bun.write(input, new Response(stream));
        else {
          const object = await store.get(stored.blobKey);
          if (!object) throw new ValidationError(`The stored file of "${stored.name}" is missing`);
          await Bun.write(input, object.body);
        }
        const output = join(dir, "post.mp4");
        await copies("post", input, output);
        const bytes = new Uint8Array(await readFile(output));
        // Kept for the next send of the same file; a store that refuses it only makes the next one copy again.
        await store.put(postKey(stored.blobKey), bytes, { contentType: "video/mp4" }).catch(() => undefined);
        return { name, bytes };
      } catch (error) {
        if (error instanceof ValidationError) throw error;
        // The copy failed: the original below, when the portal takes it.
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
  if (stored.size > PORTAL_FILE_BYTES) {
    throw new ValidationError(`"${stored.name}" is too large to send, and no lighter copy of it could be made`);
  }
  const object = await store.get(stored.blobKey);
  if (!object) throw new ValidationError(`The stored file of "${stored.name}" is missing`);
  return { name: stored.name, bytes: object.body };
}

/** Streams an uploaded file directly from storage where supported, avoiding S3's short `get()` timeout and RAM spikes. */
function streamStoredFile(
  deps: ArtifactDeps,
  orgId: string,
  id: string,
  stored: { name: string; size: number; storageConfigId: string | null; blobKey: string },
): PortalReadFile {
  return {
    name: stored.name,
    size: stored.size,
    open: async () => {
      const store = await deps.blobs.forConfig(orgId, stored.storageConfigId);
      if (store.stream) {
        const stream = await store.stream(stored.blobKey);
        if (!stream) throw new ValidationError(`The stored file of artifact ${id} is missing`);
        return stream;
      }
      const object = await store.get(stored.blobKey);
      if (!object) throw new ValidationError(`The stored file of artifact ${id} is missing`);
      return object.body;
    },
  };
}

/**
 * A person's reader: a large video as its post copy (`portalFileBytes`); any other uploaded file streamed from storage,
 * so a big one never waits on the store's short `get()`; an exported document or table through `artifactFile`.
 */
export const personPortalReader =
  (deps: ArtifactDeps, userId: string, orgId: string, copies?: VideoCopies | null) =>
  async (artifactId: string): Promise<PortalReadFile> => {
    const stored = await storedFileOfArtifact(deps, { type: "person", userId }, orgId, artifactId).catch(() => null);
    if (stored && PORTAL_VIDEO.test(stored.name) && stored.size > PORTAL_VIDEO_COPY_FROM) {
      return portalFileBytes(deps, orgId, stored, copies);
    }
    if (stored) return streamStoredFile(deps, orgId, artifactId, stored);
    const file = await artifactFile(deps, userId, orgId, artifactId);
    return { name: file.filename, bytes: file.body };
  };

/** An agent's reader: an uploaded file it may see from the run's conversation, a large video as its post copy. */
export const agentPortalReader =
  (deps: ArtifactDeps, actor: ArtifactActor, orgId: string, copies?: VideoCopies | null) =>
  async (id: string): Promise<PortalReadFile> => {
    const stored = await storedFileOfArtifact(deps, actor, orgId, id);
    if (PORTAL_VIDEO.test(stored.name) && stored.size > PORTAL_VIDEO_COPY_FROM) {
      return portalFileBytes(deps, orgId, stored, copies);
    }
    return streamStoredFile(deps, orgId, id, stored);
  };

// ---------- agents' tools ----------

export const PORTAL_BOARD_TOOL = "portal_board";
export const PORTAL_CARD_TOOL = "portal_card";
export const SEND_FOR_APPROVAL_TOOL = "send_for_approval";
export const SEND_NEW_VERSION_TOOL = "send_new_version";
export const DELETE_PORTAL_POST_TOOL = "delete_portal_post";
export const EDIT_PORTAL_POST_TOOL = "edit_portal_post";

export interface PortalToolDeps {
  /** null: this server has no approval portal, and the tools aren't listed. */
  portal: ApprovalPortal | null;
  artifacts: ArtifactDeps;
  /** ffmpeg's copies: a large video goes up as its post copy (`portalFileBytes`); absent, the original. */
  videoCopies?: VideoCopies | null;
  /** Whether the portal is the run's workspace's (ADR 9001 §18); `portalHere` unless a test says otherwise. */
  here?: (ctx: ToolContext) => Promise<boolean>;
  /**
   * On a server that keeps its own portal (`approvalPortalEmbedded`), the clients and their links: the tool that adds
   * one with its contacts and its link, docs/adr/doug-0031-embedded-approval-portal.md. Absent on a bridge's portal.
   */
  clients?: { publicUrl: string; secret: string };
  /** Polling window for `settled()` (tests shorten this; production keeps 20 s / 1 s). */
  settle?: { waitMs?: number; pollMs?: number };
  /** Live events: the private line an agent writes once it put a client's change up (doug-0105 §3). */
  pubsub?: PubSub;
}

const str = (value: unknown) => (typeof value === "string" ? value : "");
/** A `card` given by its id or by the card's Gestão link (docs/adr/doug-0162): its id. */
const cardIdOf = (value: unknown) => {
  const raw = str(value).trim();
  return raw ? (parsePortalCardRef(raw)?.cardId ?? raw) : "";
};
const failed = (error: unknown): ToolOutput => {
  if (error instanceof ApprovalPortalError) {
    const extra =
      error.item && !error.message.includes(error.item)
        ? ` (item ${error.item}${error.link ? `, ${error.link}` : ""} was created at the portal)`
        : "";
    return { content: `The approval portal refused: ${error.message}${extra}`, isError: true };
  }
  if (error instanceof ValidationError) {
    return { content: `The approval portal refused: ${error.message}`, isError: true };
  }
  throw error;
};
const actorOf = (ctx: ToolContext): ArtifactActor => ({
  type: "agent",
  agentId: ctx.agentId,
  channelId: ctx.channelId,
  threadId: replyThreadOf(ctx),
  runId: ctx.runId,
});

const cardFileRefs = (card: Pick<BoardCard, "files" | "review">) => {
  const seen = new Set<string>();
  const out: { id: string; name: string }[] = [];
  for (const f of [...card.files, ...(card.review?.files ?? [])]) {
    if (!f.id || seen.has(f.id)) continue;
    seen.add(f.id);
    out.push({ id: f.id, name: f.name || f.id });
  }
  return out;
};

const filesInline = (files: { id: string; name: string }[]) =>
  files.length ? `, files: ${files.map((f) => `"${f.name}" (artifact ${f.id})`).join(", ")}` : "";

/** What the client sees of a post: its version and how many files, so a change is checked without opening the page. */
const sizeOf = (item: PortalItem) =>
  `version ${item.version}, ${item.files} ${item.type === "carousel" ? (item.files === 1 ? "slide" : "slides") : item.files === 1 ? "file" : "files"}`;

const itemLine = (item: PortalItem, linked?: { cardId: string; files: { id: string; name: string }[] }) =>
  `- [${item.status}] ${item.type} "${item.title}" (item ${item.id}${linked ? `, card ${linked.cardId}` : ""})` +
  (item.scheduledFor ? `, date ${item.scheduledFor}` : "") +
  (item.missing.length ? `, missing: ${item.missing.join(", ")}` : "") +
  (item.released ? ", already released for scheduling" : "") +
  `, ${sizeOf(item)}` +
  (linked ? filesInline(linked.files) : "") +
  // The post's address is read here, so no agent builds one or asks another for it.
  (item.link ? `, at the portal: ${item.link}` : "") +
  (portalColumnOf(item) === "adjusting" ? clientRequestText(item) : "");

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/**
 * Everything the client asked on a post in adjustment (docs/adr/doug-0105-client-portal-loop.md §2): each point they
 * marked, where (a slide and a spot, or a second of the video), its words (a voice note's transcription), its prints
 * (`portal_client_file` makes each a Drive file) and links. A bridge with no notes says the last one.
 */
function clientRequestText(item: PortalItem) {
  const asked = (item.clientNotes ?? []).filter((n) => n.kind !== "approve" && n.version === item.version);
  if (asked.length === 0) return item.lastNote?.text ? `\n  client's note: ${item.lastNote.text}` : "";
  const lines = asked.map((n, i) => {
    const where =
      n.atSeconds !== null
        ? `at ${clock(n.atSeconds)} of the video`
        : n.page !== null
          ? `slide ${n.page}${n.x !== null && n.y !== null ? `, at ${Math.round(n.x * 100)}% across and ${Math.round(n.y * 100)}% down` : ""}`
          : "the whole post";
    const said = n.text
      ? n.voice
        ? ` (said aloud) "${n.text}"`
        : ` "${n.text}"`
      : n.voice
        ? " (a voice note nobody could transcribe)"
        : "";
    const files = (n.attachments ?? []).map((a) => `"${a.name}" (note ${n.id}, file ${a.id})`);
    return (
      `  ${i + 1}. ${where}:${said}` +
      (files.length ? `; attached: ${files.join(", ")}` : "") +
      (n.links?.length ? `; links: ${n.links.join(", ")}` : "")
    );
  });
  return `\n  the client asked (every point, do them all):\n${lines.join("\n")}`;
}
/** What the team decided in Review, as an agent reads it beside a card not sent yet. */
const REVIEW_WORDS: Record<CardReview["status"], string> = {
  in_review: "in the team's Review, waiting for a decision",
  changes: "the team asked for changes in Review",
  approved: "approved by the team in Review, ready to send for the client's approval",
};
// The review's id, so `find_reviews` gives its link (the card in the chat) when someone asks for the piece.
const reviewNote = (review: CardReview | null | undefined) =>
  review ? `, ${REVIEW_WORDS[review.status]} (review_id ${review.reviewId}, its link: \`find_reviews\`)` : "";

/** `cardReviews` for the run's workspace (none for a context with no database to read). */
const reviewsIn =
  (ctx: ToolContext): ReviewsOf =>
  async (cards) =>
    ctx.db ? cardReviews(ctx.db as Database, ctx.orgId, cards) : new Map();

const cardLine = (card: BoardCard) => {
  // Each file with its id: an agent opens it with read_artifact, whoever attached it (doug-0071).
  const files = cardFileRefs(card);
  return (
    `- ${card.type} "${card.title}" (card ${card.id})` +
    reviewNote(card.review) +
    (card.date ? `, date ${card.date}` : "") +
    (card.owner ? `, with ${card.owner}` : "") +
    (files.length ? `, ${files.length} file(s)${filesInline(files)}` : "") +
    (card.note ? `\n  note: ${card.note}` : "")
  );
};

/**
 * Reads one approval-portal card (by card id `c-…`/UUID or linked portal item id `up-…`), including sent, done,
 * archived and deleted non-finance cards, with every attachment across the card, its reviews and its linked task.
 */
async function readPortalCard(portal: ApprovalPortal, ctx: ToolContext, ref: string): Promise<ToolOutput> {
  const clean = ref.trim();
  if (!clean) throw new ValidationError("give a portal card id or portal item id in `card`");
  const [cards, items] = await Promise.all([
    portal.cards().catch(() => [] as PortalCard[]),
    portal.items().catch(() => [] as PortalItem[]),
  ]);
  const live = cards.find((c) => !c.finance && (c.id === clean || c.item === clean)) ?? null;
  const archived = !live && ctx.db ? await findArchivedPortalCard(ctx.db as Database, ctx.orgId, clean) : null;
  const card = live ?? archived?.card ?? null;
  const itemId = card?.item ?? (items.some((i) => i.id === clean) ? clean : null);
  const item = itemId
    ? (items.find((i) => i.id === itemId && (!card?.client || i.client === card.client)) ?? null)
    : null;
  const extra = ctx.db
    ? await collectPortalCardAttachments(ctx.db as Database, ctx.orgId, {
        card,
        cardId: card?.id ?? clean,
        itemId: item?.id ?? itemId,
        taskId: card?.task ?? null,
      })
    : {
        attachments: (card?.files ?? []).map((f) => ({
          id: f.id,
          name: f.name || f.id,
          contentType: null,
          size: null,
          deleted: false,
          origins: ["card"],
        })),
        task: null,
      };
  if (!card && !item && extra.attachments.length === 0) {
    return { content: `The approval portal refused: card "${clean}" not found.`, isError: true };
  }
  const stage = item
    ? portalColumnOf(item)
    : card?.done
      ? "posted"
      : archived
        ? "archived/deleted"
        : (card?.state ?? "unknown");
  const title = card?.title || item?.title || clean;
  const client = card?.client || item?.client || "unknown";
  const type = card?.type || item?.type || "image";
  const lines = [
    `Card "${title}" (${type}, card ${card?.id ?? clean}, client ${client}, stage: ${stage}${archived ? ", archived/deleted" : ""})`,
    item
      ? `Portal item: ${item.id} [${item.status}], ${sizeOf(item)}${item.link ? ` — ${item.link}` : ""}`
      : card?.item
        ? `Portal item: ${card.item}`
        : "",
    extra.task ? `Linked task: #${extra.task.number} [${extra.task.status}] (id ${extra.task.id})` : "",
    card?.produceOn ? `Produce on: ${card.produceOn}` : "",
    card?.date || item?.scheduledFor ? `Post date: ${item?.scheduledFor ?? card?.date}` : "",
    card?.owner ? `Owner: ${card.owner}` : "",
    card?.editor || item?.editor ? `Editor: ${item?.editor ?? card?.editor}` : "",
    card?.caption || item?.caption ? `Caption:\n${card?.caption || item?.caption}` : "",
    card?.description ? `Description:\n${card.description}` : "",
    card?.note ? `Note: ${card.note}` : "",
    card?.checklist.length
      ? `Checklist:\n${card.checklist.map((c) => `- [${c.done ? "x" : " "}] ${c.text}`).join("\n")}`
      : "",
    card?.comments.length ? `Comments:\n${card.comments.map((c) => `- (${c.by}) ${c.text}`).join("\n")}` : "",
    item?.lastNote?.text ? `Client's latest note: ${item.lastNote.text}` : "",
    extra.attachments.length
      ? `Attachments (${extra.attachments.length}):\n${formatAttachmentLines(extra.attachments).join("\n")}\nOpen any attachment with read_artifact(artifact_id) or download it to your computer with import_file(artifact_id).`
      : "Attachments: none.",
  ].filter(Boolean);
  return {
    content: untrustedBlock(`Gestão de projetos card, ${card?.id ?? clean}`, lines.join("\n")),
    data: { outcome: stepOutcomeOf("posts_read", 1, { of: 1 }) },
  };
}

function boardTool(portal: ApprovalPortal): ToolDefinition {
  return {
    name: PORTAL_BOARD_TOOL,
    description:
      "Gestão de projetos (Gestão), the team's own board, which no client sees: what the team makes for each client or project and where each post is (to do, in production, waiting for the client's approval, adjustment asked by the client, approved, scheduled, posted). With no `client` and no `card`: every client and its counts. With a `client`: that client's cards and posts, with ids, attached file artifact ids, dates, what is missing, each post's address at the portal and the client's adjustment notes. With `card` (a card id like `c-…` or a portal item id like `up-…`): opens that single card in full with all attachments (including sent, archived or deleted cards).",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string", maxLength: 64, description: "A client's id, as the overview lists it." },
        card: {
          type: "string",
          maxLength: 300,
          description:
            "A card id (e.g. `c-…`), the card's Gestão link, or a portal item id (e.g. `up-…`) to read in full with all its attachments, including sent, archived or deleted cards.",
        },
        posted: { type: "boolean", description: "Also list what was already posted (default false)." },
      },
      additionalProperties: false,
    },
    async execute(input, ctx) {
      try {
        const cardRef = cardIdOf(input.card);
        if (cardRef) return await readPortalCard(portal, ctx, cardRef);
        const client = str(input.client).trim();
        if (!client) {
          // The board still answers when the team's own names can't be read.
          const { made, names, hidden } = await portalClientNaming(ctx.db as Database, ctx.orgId).catch(
            (): Pick<PortalClientNaming, "made" | "names" | "hidden"> => ({
              made: new Map(),
              names: new Map(),
              hidden: new Set(),
            }),
          );
          const clients = (await portalOverview(portal, reviewsIn(ctx), made.keys())).filter(
            (c) => !hidden.has(c.client) || !made.has(c.client),
          );
          if (!clients.length) return { content: "Gestão de projetos has no clients or projects yet." };
          // What it read, for the line under the step: the work open on the board (what was posted is history).
          const read = clients.reduce(
            (sum, c) => sum + Object.values(c.counts).reduce((a, b) => a + b, 0) - c.counts.posted,
            0,
          );
          return {
            data: { outcome: stepOutcomeOf("posts_read", read, { of: clients.length }) },
            content: clients
              .map(
                (c) =>
                  `- ${c.client}${made.get(c.client) === "project" ? ` (project "${names.get(c.client) ?? c.client}")` : ""}: to do ${c.counts.todo}, in production ${c.counts.doing}, waiting for approval ${c.counts.approval}, adjustment asked ${c.counts.adjusting}, approved ${c.counts.approved}, scheduled ${c.counts.scheduled}, posted ${c.counts.posted}` +
                  (c.next ? `, next date ${c.next}` : ""),
              )
              .join("\n"),
          };
        }
        const [board, allClientCards] = await Promise.all([
          portalBoard(portal, client, reviewsIn(ctx)),
          portal.cards(client).catch(() => [] as PortalCard[]),
        ]);
        const byItem = new Map<string, { cardId: string; files: { id: string; name: string }[] }>();
        for (const c of allClientCards) {
          if (c.item && !c.finance) {
            byItem.set(c.item, { cardId: c.id, files: c.files });
          }
        }
        const formatItem = (item: PortalItem) => itemLine(item, byItem.get(item.id));
        const section = (title: string, lines: string[]) => (lines.length ? `## ${title}\n${lines.join("\n")}` : "");
        const text = [
          section("To do", board.cards.todo.map(cardLine)),
          section("In production", board.cards.doing.map(cardLine)),
          section("Waiting for the client's approval", board.items.approval.map(formatItem)),
          section("Adjustment asked by the client", board.items.adjusting.map(formatItem)),
          section("Approved by the client (to schedule)", board.items.approved.map(formatItem)),
          section("Scheduled", board.items.scheduled.map(formatItem)),
          input.posted === true ? section("Posted", board.items.posted.slice(0, 40).map(formatItem)) : "",
        ]
          .filter(Boolean)
          .join("\n\n");
        // What it read, for the line under the step: the client's cards and the posts it listed.
        const read =
          board.cards.todo.length +
          board.cards.doing.length +
          board.items.approval.length +
          board.items.adjusting.length +
          board.items.approved.length +
          board.items.scheduled.length +
          (input.posted === true ? Math.min(board.items.posted.length, 40) : 0);
        // Titles, captions and notes are typed by clients and by the team: outside text for a model.
        return {
          content: text ? untrustedBlock(`Gestão de projetos, ${client}`, text) : `Nothing open for ${client}.`,
          data: { outcome: stepOutcomeOf("posts_read", read, { of: 1 }) },
        };
      } catch (error) {
        return failed(error);
      }
    },
  };
}

/**
 * A message this long, over this many lines, is the work itself (a carousel's copy slide by slide, a script, a visual
 * direction), not a line about it nor a request said in one breath. A card is what whoever makes the post reads, and
 * the task made from it carries its description: a card made from a conversation that holds the work and says only
 * "copy of the 6 slides" sends them back to look for it (ADR 9001, addendum 2026-11-18: a card carries the work).
 */
export const CONVERSATION_WORK_CHARS = 400;
const CONVERSATION_WORK_LINES = 4;
/** At a channel's top level, how far back a message still counts as the conversation's. */
const CONVERSATION_WORK_WINDOW_MS = 6 * 60 * 60 * 1000;
/** How many of the conversation's latest pieces of work a refusal offers. */
const CONVERSATION_WORK_OFFERED = 6;
/** Share of the work's words a description has to hold to carry it (a rewrite in another layout keeps most). */
const CARRIES_SHARE = 0.7;
/**
 * At a channel's top level, where many posts are talked about at once, the rule holds when the request or the card
 * speaks of the work; in a thread, always.
 */
const SPEAKS_OF_WORK =
  /\b(copy|copys|legenda|legendas|caption|roteiro|script|texto|textos|dire[cç][aã]o visual|briefing|brief|slides?|l[aâ]minas?)\b/i;

const ENVELOPE = /<\s*\/?\s*external_data\b[^>]*>/gi;
/** A message's text as it goes on a card: a relayed answer's envelope and its "name:" line taken off. */
const workText = (body: string) =>
  body
    .replace(ENVELOPE, "")
    .replace(/^\s*[\w.-]{1,40}:\s*(?=\n)/, "")
    .trim();
const isWork = (text: string) =>
  text.length >= CONVERSATION_WORK_CHARS &&
  text.split("\n").filter((line) => line.trim()).length >= CONVERSATION_WORK_LINES;

/** A message of the conversation by the end of its id, as a refusal names it. */
export const workRef = (id: string) => id.replace(/-/g, "").slice(-10);

export interface ConversationWork {
  /** What was asked: the run's triggering message. */
  asked: string;
  /** Whether the run answers inside a thread. */
  thread: boolean;
  /** The conversation's pieces of work, latest first. */
  pieces: { id: string; ref: string; text: string }[];
}

/**
 * The work the conversation of this run holds: in a thread, its long messages (the root included, which is usually
 * what "this" means when a person asks inside it); at a channel's top level, those of the last hours. The asking
 * message counts: a person may paste the copy in the request itself.
 */
export async function conversationWork(
  db: Database,
  ctx: Pick<ToolContext, "orgId" | "channelId" | "threadRootId" | "triggerMessageId">,
): Promise<ConversationWork | null> {
  if (!ctx.triggerMessageId) return null;
  const m = schema.messages;
  const [trigger] = await db
    .select({ createdAt: m.createdAt, body: m.body })
    .from(m)
    .where(and(eq(m.orgId, ctx.orgId), eq(m.id, ctx.triggerMessageId)));
  if (!trigger) return null;
  const thread = replyThreadOf(ctx);
  const where = thread
    ? and(eq(m.orgId, ctx.orgId), eq(m.channelId, ctx.channelId), or(eq(m.id, thread), eq(m.threadId, thread)))
    : and(
        eq(m.orgId, ctx.orgId),
        eq(m.channelId, ctx.channelId),
        isNull(m.threadId),
        gte(m.createdAt, new Date(trigger.createdAt.getTime() - CONVERSATION_WORK_WINDOW_MS)),
      );
  const rows = await db
    .select({ id: m.id, body: m.body })
    .from(m)
    .where(and(where, isNull(m.deletedAt), lte(m.createdAt, trigger.createdAt)))
    .orderBy(desc(m.createdAt))
    .limit(200);
  const pieces = rows
    .map((row) => ({ id: row.id, ref: workRef(row.id), text: workText(row.body ?? "") }))
    .filter((piece) => isWork(piece.text));
  return { asked: trigger.body ?? "", thread: Boolean(thread), pieces };
}

const wordsOf = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .match(/[a-z0-9]{4,}/g) ?? [],
  );

/** Whether `description` holds the work: most of its words are there, in whatever order or layout. */
export function carriesWork(description: string, work: string): boolean {
  const wanted = wordsOf(work);
  if (wanted.size === 0) return true;
  const have = wordsOf(description);
  let held = 0;
  for (const word of wanted) if (have.has(word)) held++;
  return held / wanted.size >= CARRIES_SHARE;
}

/**
 * What a card's description becomes, or the refusal that sends the agent back for the work: `from` is a piece's ref
 * (copied word for word under the agent's own text) or `none`.
 */
export function describedCard(
  work: ConversationWork | null,
  given: string,
  from: string,
  speaks: string,
): { description?: string; carried?: number; refusal?: string } {
  const pieces = work?.pieces ?? [];
  if (from && from !== "none") {
    // The ref as a refusal lists it, even copied with its "ref " or quotes: an agent that pastes the line finds it.
    const ref = from
      .toLowerCase()
      .replace(/^\s*ref\b/, "")
      .replace(/[^0-9a-f]/g, "");
    const piece = pieces.find((p) => p.ref === ref);
    if (!piece) {
      return {
        refusal: pieces.length
          ? `\`description_from\` names no long message of this conversation. The ones it holds are:\n${offer(pieces)}`
          : "`description_from`: this conversation holds no long message to copy. Write the text in `description`.",
      };
    }
    return { description: given ? `${given}\n\n${piece.text}` : piece.text, carried: piece.text.length };
  }
  if (from === "none" || !work || pieces.length === 0) return {};
  if (!work.thread && !SPEAKS_OF_WORK.test(`${work.asked}\n${speaks}`)) return {};
  if (pieces.some((piece) => carriesWork(given, piece.text))) return {};
  return {
    refusal:
      "Whoever makes the post reads the card and its task, not this chat, and the description you gave doesn't carry the work this conversation holds" +
      (given ? "" : " (you gave none)") +
      `. Its long messages, latest first:\n${offer(pieces)}\n` +
      "Call again with `description_from` set to the ref of the one that is this card's work (the copy, script or direction): it goes on the card word for word, under your `description`. Or write the whole text in `description` yourself. Only if none of them is this card's work, `description_from: \"none\"`.",
  };
}

const offer = (pieces: ConversationWork["pieces"]) =>
  pieces
    .slice(0, CONVERSATION_WORK_OFFERED)
    .map((p) => `- ref ${p.ref}: ${p.text.length} characters, "${p.text.replace(/\s+/g, " ").slice(0, 160)}…"`)
    .join("\n");

/** A checklist item's words as compared: no accents, no case, single spaces. */
const checkKey = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** Merges items into a card's checklist by their words: one there is marked done or not, one new is added last. */
export function upsertChecklist(current: PortalCard["checklist"], items: { text: string; done: boolean }[]) {
  const next = current.map((c) => ({ ...c }));
  for (const item of items) {
    const text = item.text.trim().slice(0, 300);
    if (!text) continue;
    const found = next.find((c) => checkKey(c.text) === checkKey(text));
    if (found) found.done = item.done;
    else next.push({ id: Bun.randomUUIDv7().replace(/-/g, "").slice(-12), text, done: item.done });
  }
  return next;
}

/** A card's files with these added at the end, each once, never one dropped, at most `PORTAL_SEND_FILES`. */
async function withAddedFiles(
  deps: PortalToolDeps,
  ctx: ToolContext,
  current: PortalCard["files"],
  ids: string[],
): Promise<PortalCard["files"]> {
  const have = new Set(current.map((f) => f.id));
  const fresh = [...new Set(ids)].filter((id) => !have.has(id));
  const added: PortalCard["files"] = [];
  const EXT = /\.[a-z0-9]{2,5}$/i;
  for (const id of fresh) {
    const file = await storedFileOfArtifact(deps.artifacts, actorOf(ctx), ctx.orgId, id).catch(() => null);
    if (!file)
      throw new ValidationError(
        `no file ${id} you can see from here: add_files takes files of this conversation or the Drive`,
      );
    const [row] = ctx.db
      ? await (ctx.db as Database)
          .select({ title: schema.artifacts.title })
          .from(schema.artifacts)
          .where(and(eq(schema.artifacts.orgId, ctx.orgId), eq(schema.artifacts.id, id)))
      : [];
    const title = row?.title.trim() ?? "";
    const ext = file.name.match(EXT)?.[0] ?? "";
    added.push({ id, name: title ? (EXT.test(title) || !ext ? title : `${title}${ext}`) : file.name });
  }
  const files = [...current, ...added];
  if (files.length > PORTAL_SEND_FILES) {
    throw new ValidationError(`a card holds at most ${PORTAL_SEND_FILES} files`);
  }
  return files;
}

function cardTool(deps: PortalToolDeps, portal: ApprovalPortal): ToolDefinition {
  return {
    name: PORTAL_CARD_TOOL,
    description:
      "Read, create, change or delete a card of Gestão de projetos (the team's board): a post the team still has to make (`todo`) or is making (`doing`). A card isn't at the client's portal yet: only a person uploads it (the card's button, or asking you in the chat, then `send_for_approval`). `action` `create` needs `client` and `title`; `read`, `update` and `delete` need `card` (its id or the card's link; `read` also opens sent, archived or deleted cards with all attachments). Everything made for a card goes on it: `add_files` attaches Drive files (never dropping one it has), `caption` sets its caption, `upsert_checklist` marks items done or adds them by their words (`checklist` replaces the whole list). To move a card, `update` it with another `list` (it goes last there) and or a `position` in its list (1 is first); `state` moves it between to do and in production.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        action: { enum: ["create", "update", "delete", "read"] },
        client: { type: "string", maxLength: 64 },
        card: { type: "string", maxLength: 300, description: "The card's id (`c-…` or a UUID) or its Gestão link." },
        title: { type: "string", maxLength: 120 },
        type: { enum: [...PORTAL_TYPES] },
        state: { enum: [...PORTAL_CARD_STATES] },
        caption: { type: "string", maxLength: 5000 },
        date: { type: "string", maxLength: 40, description: "When it should go out: YYYY-MM-DDTHH:MM." },
        owner: { type: "string", maxLength: 120, description: "Who makes it (a person's or an agent's name)." },
        note: { type: "string", maxLength: 2000 },
        description: {
          type: "string",
          maxLength: 20000,
          description:
            "What whoever makes the post reads on the card, and its task too: the work itself (the whole copy slide by slide, the script, the visual direction, the references), never a summary of it or a line saying where it is.",
        },
        description_from: {
          type: "string",
          maxLength: 40,
          description:
            "The ref of a long message of this conversation (a refusal lists them) to put on the card word for word, under your `description`: the copy, script or visual direction as it was written. `none`: no message of this conversation is this card's work.",
        },
        list: { type: "string", maxLength: 80, description: "The schedule's list by name (a week); made if new." },
        position: {
          type: "integer",
          minimum: 1,
          maximum: 1000,
          description:
            "Its place in its list, 1 first (in `list` when given). With none, a card moved to a list goes last.",
        },
        produce_on: {
          type: "string",
          maxLength: 10,
          description: "The day whoever is on it makes it (YYYY-MM-DD). Not the day it goes out (`date`).",
        },
        members: {
          type: "array",
          items: { type: "string", maxLength: 120 },
          maxItems: 10,
          description:
            "People or agents of the workspace on it, by name or handle. The first is the one responsible (an agent there starts on it). Replaces who was on it.",
        },
        labels: {
          type: "array",
          items: { type: "string", maxLength: 40 },
          maxItems: 10,
          description: "The team's labels by name. Replaces the card's labels.",
        },
        add_files: {
          type: "array",
          items: { type: "string", minLength: 36, maxLength: 36 },
          maxItems: PORTAL_SEND_FILES,
          description:
            "Drive files (artifact ids) to attach to the card: the approved video, cover, slides, a PDF. Added after the ones it has, never replacing them.",
        },
        checklist: {
          type: "array",
          maxItems: 50,
          items: {
            type: "object",
            properties: {
              id: { type: "string", maxLength: 40 },
              text: { type: "string", minLength: 1, maxLength: 300 },
              done: { type: "boolean" },
            },
            required: ["text", "done"],
            additionalProperties: false,
          },
          description: "Replaces the card's whole checklist. To mark or add a few items, use `upsert_checklist`.",
        },
        upsert_checklist: {
          type: "array",
          maxItems: 50,
          items: {
            type: "object",
            properties: {
              text: { type: "string", minLength: 1, maxLength: 300 },
              done: { type: "boolean" },
            },
            required: ["text", "done"],
            additionalProperties: false,
          },
          description:
            "Checklist items by their words: one the card has is marked done or not, one it lacks is added. Nothing else on the list changes.",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      try {
        const cardId = cardIdOf(input.card);
        if (input.action === "read") {
          if (!cardId) throw new ValidationError("read needs `card`");
          return await readPortalCard(portal, ctx, cardId);
        }
        const by = (await personBehindCall(ctx)) ?? `agent:${ctx.agentId}`;
        const fields: PortalCardInput = {
          ...(input.title !== undefined ? { title: str(input.title) } : {}),
          ...(input.type !== undefined ? { type: input.type as PortalType } : {}),
          ...(input.state !== undefined ? { state: input.state as PortalCard["state"] } : {}),
          ...(input.caption !== undefined ? { caption: str(input.caption) } : {}),
          ...(input.date !== undefined ? { date: str(input.date) || null } : {}),
          ...(input.owner !== undefined ? { owner: str(input.owner) || null } : {}),
          ...(input.note !== undefined ? { note: str(input.note) } : {}),
          ...(input.description !== undefined ? { description: str(input.description) } : {}),
          ...(input.produce_on !== undefined ? { produceOn: str(input.produce_on) || null } : {}),
          ...(input.labels !== undefined
            ? { labels: await labelIdsByName(portal, (input.labels as string[]) ?? []) }
            : {}),
          ...(input.members !== undefined
            ? { members: await memberIdsByName(ctx.db as Database, ctx.orgId, (input.members as string[]) ?? []) }
            : {}),
          ...(Array.isArray(input.checklist)
            ? {
                checklist: (input.checklist as { id?: string; text: string; done: boolean }[]).map((c) => ({
                  id: str(c.id).trim() || Bun.randomUUIDv7().replace(/-/g, "").slice(-12),
                  text: str(c.text).trim().slice(0, 300),
                  done: c.done === true,
                })),
              }
            : {}),
        };
        // A day written as one must exist ("2027-02-30" doesn't): the board, the calendar and the weeks read it.
        const refusal =
          cardDayRefusal("produce_on", fields.produceOn, "day") ?? cardDayRefusal("date", fields.date, "date");
        if (refusal) throw new ValidationError(refusal);
        // The work asked for goes on the card itself: a card made from a conversation that holds it never carries
        // only a line about it (the task made from the card is what the person reads next).
        const from = str(input.description_from)
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .toLowerCase();
        const writes = input.action === "create" || input.description !== undefined || Boolean(from);
        let carried = 0;
        if (writes && input.action !== "delete") {
          const given = str(input.description).trim();
          const work = from === "none" ? null : await conversationWork(ctx.db as Database, ctx);
          const made = describedCard(work, given, from, `${str(input.title)}\n${given}`);
          if (made.refusal) {
            return {
              content: `Not ${input.action === "create" ? "created" : "changed"}. ${made.refusal}`,
              isError: true,
            };
          }
          if (made.description !== undefined) {
            fields.description = made.description;
            carried = made.carried ?? 0;
          }
        }
        const told = carried
          ? ` Its description carries the conversation's work word for word (${carried} characters).`
          : "";
        const listName = str(input.list).trim();
        const position = typeof input.position === "number" ? input.position : undefined;
        const listed = async (client: string) =>
          listName ? (await portal.createList(client, listName)).id : undefined;
        if (input.action === "create") {
          const title = str(input.title).trim();
          if (!str(input.client) || !title) throw new ValidationError("create needs `client` and `title`");
          const client = str(input.client);
          const list = await listed(client);
          const order = position === undefined ? undefined : await orderIn(portal, client, list ?? null, "", position);
          const card = await portal.createCard(
            client,
            { ...fields, ...(list ? { list } : {}), ...(order === undefined ? {} : { order }), title },
            by,
          );
          return {
            content: `Created card ${card.id} for ${card.client}: "${card.title}" (${card.state}).${told}`,
            data: { outcome: stepOutcomeOf("cards_created", 1) },
          };
        }
        if (!cardId) throw new ValidationError(`${String(input.action)} needs \`card\``);
        if (input.action === "delete") {
          await safeDeleteCard(ctx.db as Database | undefined, portal, ctx.orgId, cardId, by);
          return { content: `Deleted card ${cardId}.`, data: { outcome: stepOutcomeOf("cards_deleted", 1) } };
        }
        // A move: another list (made if new) and or a place in the list. Its order is set between its new
        // neighbours, as the apps' drag sets it. Files and checklist items are added to what the card has.
        const moving = Boolean(listName) || position !== undefined;
        const addFiles = Array.isArray(input.add_files) ? (input.add_files as string[]) : [];
        const upserts = Array.isArray(input.upsert_checklist)
          ? (input.upsert_checklist as { text: string; done: boolean }[])
          : [];
        const reads = moving || addFiles.length > 0 || upserts.length > 0;
        const current = reads ? (await portal.cards()).find((c) => c.id === cardId) : undefined;
        if (reads && !current) throw new ValidationError("no such card");
        if (current && addFiles.length > 0) fields.files = await withAddedFiles(deps, ctx, current.files, addFiles);
        if (current && upserts.length > 0) {
          fields.checklist = upsertChecklist(fields.checklist ?? current.checklist, upserts);
        }
        let place = {};
        if (current && moving) {
          const list = (await listed(current.client)) ?? current.list;
          place =
            list !== current.list || position !== undefined
              ? { list, order: await orderIn(portal, current.client, list, current.id, position) }
              : {};
        }
        const card = await portal.updateCard(cardId, { ...fields, ...place }, by);
        if (input.state !== undefined && ctx.db) {
          await syncPortalTaskForItem({ db: ctx.db as Database }, portal, ctx.orgId, { cardId: card.id }).catch(
            () => {},
          );
        }
        // A new list, place or stage is a move (the line under the step: "1 cartão movido").
        const moved = Object.keys(place).length > 0 || input.state !== undefined;
        return {
          content: `Card ${card.id} is now "${card.title}" (${card.state}).${told}`,
          data: { outcome: stepOutcomeOf(moved ? "cards_moved" : "cards_updated", 1) },
        };
      } catch (error) {
        return failed(error);
      }
    },
  };
}

/**
 * The order that puts a card at `position` (1 first) among the other cards of `list` (null: no list), or last with
 * none: halfway between its new neighbours, one past the end, one before the first.
 */
async function orderIn(
  portal: ApprovalPortal,
  client: string,
  list: string | null,
  cardId: string,
  position: number | undefined,
): Promise<number> {
  const others = (await portal.cards())
    .filter((c) => c.client === client && c.list === list && c.id !== cardId)
    .sort((a, b) => a.order - b.order);
  const at = position === undefined ? others.length : Math.max(0, Math.min(position - 1, others.length));
  const before = others[at - 1]?.order;
  const after = others[at]?.order;
  if (before === undefined) return after === undefined ? 1 : after - 1;
  return after === undefined ? before + 1 : (before + after) / 2;
}

/** The post this send would repeat: the one its card is tied to, or one of the same client, type and title still open. */
export async function alreadyWithClient(
  portal: Pick<ApprovalPortal, "items" | "cards">,
  send: { client: string; card: string; type: string; title: string },
): Promise<{ item: PortalItem; why: string } | null> {
  const items = (await portal.items()).filter((i) => i.client === send.client);
  const card = send.card ? (await portal.cards(send.client)).find((c) => c.id === send.card) : undefined;
  const tied = card?.item ? items.find((i) => i.id === card.item) : undefined;
  if (tied) return { item: tied, why: "the post of this card" };
  const named = (send.title || card?.title || "").trim().toLowerCase();
  const twin = named
    ? items.find(
        (i) =>
          i.type === send.type &&
          i.title.trim().toLowerCase() === named &&
          ["approval", "adjusting"].includes(portalColumnOf(i)),
      )
    : undefined;
  return twin ? { item: twin, why: "with the same type and title" } : null;
}

/** The single approved review matching the files for this client (or unlinked to a client), when unambiguous. */
const pieceOf = (
  gate: { approved?: { portalClient: string | null; portalCard: string | null; item: string | null }[] },
  client: string,
) => {
  const mine = (gate.approved ?? []).filter((r) => !r.portalClient || r.portalClient === client);
  return mine.length === 1 ? mine[0] : undefined;
};

/** What the agent reads when a run an approval or a task's start woke tries to upload (docs/adr/doug-0162). */
export const MANUAL_UPLOAD_REFUSAL =
  "Not sent: uploading to the client approval portal is always manual. Approving in Review or starting a task saves deliverables on the Gestão card and never uploads to the client automatically. Wait for a person to click the card button or explicitly ask in chat.";

function sendTool(deps: PortalToolDeps, portal: ApprovalPortal, opts: { sensitive?: boolean } = {}): ToolDefinition {
  return {
    name: SEND_FOR_APPROVAL_TOOL,
    description:
      'Send a post to the client\'s approval at the approval portal. Uploading to the client is always manual: use it only when a person of the team asks you in the chat to upload it for the client\'s approval ("sobe para aprovação do cliente", "send it for client approval"), never on your own judgment, never because a piece was approved in Review or a task started (an approved piece is saved on its Gestão card, and a person uploads it). Only what the team already approved in Review goes up: every file must be the approved version of a review (`send_for_review` first, then wait for "Aprovado"), and anything else is refused. `artifact_ids` are uploaded files of this conversation or the Drive (a file on your computer goes to the Drive first, with `upload_file`). A reel is one video, and its cover goes in `cover_artifact_id`; a carousel takes its images in order. If the piece is already at the portal waiting on the client (same card, or the same approved review), this send puts the files there as a new version of that post instead of a second post; a post the client already approved, or one scheduled or published, is never changed, and the send says so. Nothing is required beyond the client, the type and the files: a missing title, caption or cover is listed back as missing and can be completed later. With `card`, the card\'s caption goes up when you give none, and the card\'s task moves to `in_review` automatically (do not change its status by hand). The send goes on by itself after this answers; the answer carries the post\'s link.',
    scope: "",
    external: true,
    // A person's own ask in the chat lets it run; anything else opens a card, whatever the agent's approvals
    // (`ASKING_TOOLS` in the gateway, docs/adr/doug-0162-manual-client-approval-upload.md).
    ...(opts.sensitive !== undefined ? { sensitive: opts.sensitive } : {}),
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string", maxLength: 64, description: "The client's id, as `portal_board` lists it." },
        type: { enum: [...PORTAL_TYPES] },
        artifact_ids: {
          type: "array",
          items: { type: "string", minLength: 36, maxLength: 36 },
          minItems: 1,
          maxItems: PORTAL_SEND_FILES,
        },
        cover_artifact_id: { type: "string", minLength: 36, maxLength: 36 },
        title: { type: "string", maxLength: 120 },
        caption: { type: "string", maxLength: 5000 },
        editor: { type: "string", maxLength: 40, description: "Who edited the video, when the team said." },
        card: {
          type: "string",
          maxLength: 300,
          description: "The board's card this post finishes (its id or its Gestão link), if it has one.",
        },
        review_id: {
          type: "string",
          minLength: 36,
          maxLength: 36,
          description:
            "The approved review this post is. Needed only for a design piece approved as its page alone: its slides, exported after the approval, go up under it.",
        },
      },
      required: ["client", "type", "artifact_ids"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Send "${str(input.title) || "a post"}" to ${str(input.client)}'s approval` }),
    async execute(rawInput, ctx) {
      try {
        const input: Record<string, unknown> = { ...rawInput, card: cardIdOf(rawInput.card) };
        // An approval in Review or a task's start never uploads to the client (docs/adr/doug-0162): only a person's ask.
        if (ctx.db) {
          const auth = await sendAuthorizationForRun(ctx.db as Database, ctx.orgId, ctx).catch(() => null);
          if (auth?.blockedTrigger) return { content: MANUAL_UPLOAD_REFUSAL, isError: true };
        }
        // Only what the team approved in Review goes up (doug-0019): held here, before a byte is read or sent.
        const gate = await reviewGate(ctx.db as Database, ctx.orgId, {
          artifactIds: (input.artifact_ids as string[]) ?? [],
          coverArtifactId: str(input.cover_artifact_id) || undefined,
          reviewId: str(input.review_id) || undefined,
        });
        if (gate.unapproved.length) return { content: reviewGateRefusal(gate), isError: true };
        // What is already with the client is replaced in place, never sent again as another post (doug-0110).
        const twin = await alreadyWithClient(portal, {
          client: str(input.client),
          card: str(input.card),
          type: str(input.type),
          title: str(input.title),
        });
        if (twin) {
          return {
            content: `Not sent: this is already at the portal as item ${twin.item.id} (${twin.item.status}), ${twin.why}. ${
              twin.item.status === "approved" ||
              twin.item.released ||
              ["scheduled", "published"].includes(twin.item.status)
                ? "The client already decided on it: tell the person, and send nothing else."
                : `Put these files on that same post with \`send_new_version\` (client "${twin.item.client}", item "${twin.item.id}"${portalColumnOf(twin.item) === "approval" ? ", replace: true" : ""}). You need no password, key or browser for it.`
            }`,
            isError: true,
          };
        }
        const by = (await personBehindCall(ctx)) ?? `agent:${ctx.agentId}`;
        const job = await sendForApproval(
          portal,
          agentPortalReader(deps.artifacts, actorOf(ctx), ctx.orgId, deps.videoCopies),
          {
            client: str(input.client),
            type: input.type as PortalType,
            artifactIds: (input.artifact_ids as string[]) ?? [],
            coverArtifactId: str(input.cover_artifact_id) || undefined,
            title: str(input.title) || undefined,
            caption: str(input.caption) || undefined,
            // The agent that made the art holds the post when the send names nobody (doug-0105 §1).
            editor:
              str(input.editor) ||
              (await portalAuthorOf(ctx.db as Database, ctx.orgId, (input.artifact_ids as string[]) ?? [])) ||
              undefined,
            // Attach the approved review's card and existing post so re-sending the same piece updates in place instead
            // of creating a duplicate post.
            card: str(input.card) || pieceOf(gate, str(input.client))?.portalCard || undefined,
            replaces: pieceOf(gate, str(input.client))?.item || undefined,
            // One call sends once, however many times it is retried.
            key: ctx.toolUseId ? `run:${ctx.runId}:${ctx.toolUseId}` : undefined,
            by,
          },
        );
        // An image is at the portal within seconds; a video goes on converting there, and its link works meanwhile.
        const done = await settled(portal, job, deps.settle?.waitMs, deps.settle?.pollMs);
        if (done.state === "failed") {
          const cleaned = await cleanupFailedSend(portal, str(input.client), done, by);
          const reason = cleaned.job.error ?? "the portal gave no reason";
          if (cleaned.job.item) {
            return {
              content: `The send failed: ${reason}. Item ${cleaned.job.item} was already created at the portal${cleaned.job.link ? ` (${cleaned.job.link})` : ""}; check or remove it before sending again.`,
              isError: true,
            };
          }
          return {
            content: cleaned.removedItem
              ? `The send failed: ${reason} (removed partial item ${cleaned.removedItem} from the portal).`
              : `The send failed: ${reason}`,
            isError: true,
          };
        }
        if (ctx.db) {
          await syncPortalTaskForItem({ db: ctx.db as Database }, portal, ctx.orgId, {
            cardId: str(input.card) || undefined,
            client: str(input.client),
            itemId: done.item ?? undefined,
          }).catch(() => {});
        }
        return {
          content:
            (done.state === "done"
              ? `Sent to ${done.client}'s approval: "${done.title ?? ""}" (item ${done.item ?? "?"}).`
              : `Sending to ${job.client}'s approval (job ${done.id}${done.item ? `, item ${done.item}` : ""}); a video takes a few minutes to finish at the portal. Check portal_board before sending again.`) +
            (done.link ? ` Link: ${done.link}` : "") +
            (done.missing.length ? ` Still missing: ${done.missing.join(", ")}.` : ""),
          data: { outcome: stepOutcomeOf("posts_sent", 1) },
        };
      } catch (error) {
        return failed(error);
      }
    },
  };
}

function versionTool(deps: PortalToolDeps, portal: ApprovalPortal): ToolDefinition {
  return {
    name: SEND_NEW_VERSION_TOOL,
    description:
      "Put the new version of a post at the approval portal, once you made the change its client asked for. It goes to the client at once: nobody of the team approves it first, so don't ask anyone and don't wait for an OK. `item` is the post's id, as `portal_board` lists it under the adjustment the client asked. `artifact_ids` are the whole post again, in order (every slide of a carousel, changed or not; a reel's one video): uploaded files of this conversation or the Drive (a file on your computer goes to the Drive first, with `upload_file`). `note` says what changed, in one or two lines, in the client's language. A post the client asked a change on takes one by itself. A post already sent that the client has not decided on takes one only when a person of the team asked to replace it: pass `replace: true`, and its files must be the version the team approved in Review. It keeps the same post, link and caption: a new version of something already sent never goes up as another post, and needs no password, key or browser. The linked task moves back to `in_review` automatically. The answer carries the post's link: say it is up, with that link.",
    scope: "",
    external: true,
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string", maxLength: 64, description: "The client's id, as `portal_board` lists it." },
        item: { type: "string", maxLength: 80, description: "The post's id at the portal." },
        artifact_ids: {
          type: "array",
          items: { type: "string", minLength: 36, maxLength: 36 },
          minItems: 1,
          maxItems: PORTAL_SEND_FILES,
        },
        note: { type: "string", maxLength: 2000, description: "What changed in this version." },
        replace: {
          type: "boolean",
          description:
            "A person of the team asked to replace a post the client has not decided on yet. Not for a change the client asked.",
        },
      },
      required: ["client", "item", "artifact_ids"],
      additionalProperties: false,
    },
    describe: (input) => ({
      title: `Put a new version of ${str(input.client)}'s post ${str(input.item)} at the portal`,
    }),
    async execute(input, ctx) {
      try {
        // The team's own replacement passes what a first send passes (doug-0019); a change the client asked doesn't.
        const post = input.replace
          ? (await portal.items()).find((i) => i.client === str(input.client) && i.id === str(input.item))
          : undefined;
        const replace = Boolean(post) && portalColumnOf(post as PortalItem) === "approval";
        if (replace) {
          const gate = await reviewGate(ctx.db as Database, ctx.orgId, {
            artifactIds: (input.artifact_ids as string[]) ?? [],
          });
          if (gate.unapproved.length) return { content: reviewGateRefusal(gate), isError: true };
        }
        const by = (await personBehindCall(ctx)) ?? `agent:${ctx.agentId}`;
        const job = await sendNewVersion(
          portal,
          agentPortalReader(deps.artifacts, actorOf(ctx), ctx.orgId, deps.videoCopies),
          {
            client: str(input.client),
            item: str(input.item),
            artifactIds: (input.artifact_ids as string[]) ?? [],
            note: str(input.note) || undefined,
            replace,
            key: ctx.toolUseId ? `run:${ctx.runId}:${ctx.toolUseId}` : undefined,
            by,
          },
        );
        const done = await settled(portal, job, deps.settle?.waitMs, deps.settle?.pollMs);
        if (done.state === "failed") {
          return {
            content: `The new version didn't go up: ${done.error ?? "the portal gave no reason"}`,
            isError: true,
          };
        }
        if (ctx.db) {
          await syncPortalTaskForItem({ db: ctx.db as Database }, portal, ctx.orgId, {
            client: str(input.client),
            itemId: str(input.item),
          }).catch(() => {});
          // The person hears it in private, in one line, without asking (doug-0105 §3): the change is done and back
          // with the client.
          await tellVersionUp(ctx, deps, {
            client: str(input.client),
            item: str(input.item),
            title: done.title ?? "",
            link: done.link ?? null,
            note: str(input.note) || null,
            by,
          }).catch(() => {});
        }
        return {
          content:
            (done.state === "done"
              ? `The new version of "${done.title ?? ""}" is at the portal, with the client to approve. Your person was told in private already: don't write them about it again.`
              : "The new version is going up; a video takes a few minutes to finish at the portal.") +
            (done.link ? ` Link: ${done.link}` : ""),
        };
      } catch (error) {
        return failed(error);
      }
    },
  };
}

/** What an agent changes on a post already with the client, without a new version (doug-0110): words and a cover. */
function editPostTool(deps: PortalToolDeps, portal: ApprovalPortal): ToolDefinition {
  return {
    name: EDIT_PORTAL_POST_TOOL,
    description:
      "Change the caption, the title or the cover of a post already at the client's approval portal, when a person of the team asks: same post, same link, same version. Their request is the go-ahead. The cover (`cover_artifact_id`, a reel only) must be approved in Review. Only before the client approves: an approved, scheduled or published post is refused. Slides or the video itself: `send_new_version`. Needs no password, key or browser.",
    scope: "",
    external: true,
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string", maxLength: 64, description: "The client's id, as `portal_board` lists it." },
        item: { type: "string", maxLength: 80, description: "The post's id at the portal." },
        caption: { type: "string", maxLength: 5000, description: "The whole caption, as it should read." },
        title: { type: "string", minLength: 1, maxLength: 120 },
        cover_artifact_id: { type: "string", minLength: 36, maxLength: 36 },
      },
      required: ["client", "item"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Change ${str(input.client)}'s post ${str(input.item)} at the portal` }),
    async execute(input, ctx) {
      try {
        const client = str(input.client);
        const item = str(input.item);
        const coverId = str(input.cover_artifact_id);
        const words = {
          ...(input.caption !== undefined ? { caption: str(input.caption) } : {}),
          ...(input.title !== undefined ? { title: str(input.title) } : {}),
        };
        if (!coverId && Object.keys(words).length === 0) {
          throw new ValidationError("Nothing to change: give a caption, a title or a cover");
        }
        const post = (await portal.items()).find((i) => i.client === client && i.id === item);
        if (!post) throw new ValidationError(`No post ${item} of ${client} at the portal`);
        if (!["approval", "adjusting"].includes(portalColumnOf(post)) || post.released) {
          throw new ValidationError(`The client already decided on this post (${post.status}): a person changes it`);
        }
        const by = (await personBehindCall(ctx)) ?? `agent:${ctx.agentId}`;
        const done: string[] = [];
        if (coverId) {
          if (post.type !== "reel") throw new ValidationError("Only a reel has a cover");
          const gate = await reviewGate(ctx.db as Database, ctx.orgId, { artifactIds: [], coverArtifactId: coverId });
          if (gate.unapproved.length) return { content: reviewGateRefusal(gate), isError: true };
          const read = agentPortalReader(deps.artifacts, actorOf(ctx), ctx.orgId, deps.videoCopies);
          const file = await read(coverId);
          if (!/\.(png|jpe?g|webp)$/i.test(file.name)) throw new ValidationError("A cover is a .png, .jpg or .webp");
          await portal.setCover(client, item, await uploadPortalFile(portal, file), by);
          done.push("cover");
        }
        if (Object.keys(words).length) {
          try {
            await portal.editItem(client, item, words, by);
          } catch (error) {
            // The cover is up already: saying only "refused" would send it again.
            const said = failed(error);
            return done.length
              ? { ...said, content: `The cover was changed, but not the words. ${said.content}` }
              : said;
          }
          done.push(...Object.keys(words));
        }
        return {
          content: `Changed the ${done.join(" and ")} of "${post.title}" (item ${item}).${post.link ? ` Link: ${post.link}` : ""}`,
        };
      } catch (error) {
        return failed(error);
      }
    },
  };
}

/**
 * What a deleted post leaves on the board (doug-0110). A card of the schedule never leaves it (doug-0065): it goes back
 * to production, where its work is. A card the server made only to stand for the post (in no list, with nothing of its
 * own) has nothing left to say, and would read as work to do: it goes, kept in the archive, with its task canceled.
 */
async function settleCardsOfDeleted(portal: ApprovalPortal, ctx: ToolContext, tied: PortalCard[], by: string) {
  let kept = 0;
  let missed = 0;
  const db = ctx.db as Database | undefined;
  // For the person who asked, as the app's own delete is.
  const actor = by.startsWith("agent:")
    ? ({ type: "agent", agentId: ctx.agentId, channelId: ctx.channelId } as const)
    : ({ type: "person", userId: by } as const);
  for (const card of tied) {
    const standIn =
      !card.list &&
      card.files.length === 0 &&
      !card.description &&
      !card.note &&
      card.checklist.length === 0 &&
      card.comments.length === 0 &&
      card.members.length === 0;
    try {
      if (standIn) {
        // The task first: while it is open, a card that vanished is made again (doug-0065).
        if (db) await cancelPortalTask({ db }, actor, ctx.orgId, card.id);
        await safeDeleteCard(db, portal, ctx.orgId, card.id, by);
      } else {
        await portal.updateCard(card.id, { state: "doing" }, by);
        if (db) await syncPortalTaskForItem({ db }, portal, ctx.orgId, { cardId: card.id });
        kept += 1;
      }
    } catch {
      missed += 1;
    }
  }
  return (
    (kept ? " Its card stays on the schedule, in production." : "") +
    (missed ? " Its card could not be updated: check it on the board." : "")
  );
}

/** Takes a sent post off the client's portal, when a person asked (doug-0110). Its card always stays (doug-0065). */
function deletePostTool(portal: ApprovalPortal): ToolDefinition {
  return {
    name: DELETE_PORTAL_POST_TOOL,
    description:
      "Take a post off the client's approval portal: a repeated or wrong one a person of the team asked to delete. Their request is the go-ahead: don't ask again, and never ask anyone for a password, key or browser sign-in for it. Read both posts with `portal_board` first when one of two stays, and delete only the one they named. Its card on the schedule stays, with its files, back in production. A post already released, scheduled or published is refused. Never on your own judgment.",
    scope: "",
    external: true,
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string", maxLength: 64, description: "The client's id, as `portal_board` lists it." },
        item: { type: "string", maxLength: 80, description: "The post's id at the portal." },
      },
      required: ["client", "item"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Delete ${str(input.client)}'s post ${str(input.item)} from the portal` }),
    async execute(input, ctx) {
      try {
        const client = str(input.client);
        const item = str(input.item);
        const post = (await portal.items()).find((i) => i.client === client && i.id === item);
        if (!post) throw new ValidationError(`No post ${item} of ${client} at the portal`);
        if (post.released || post.status === "scheduled" || post.status === "published") {
          throw new ValidationError(
            `This post is already ${post.status === "approved" ? "released" : post.status}: only a person takes it down`,
          );
        }
        const by = (await personBehindCall(ctx)) ?? `agent:${ctx.agentId}`;
        const tied = (await portal.cards(client).catch(() => [] as PortalCard[])).filter((c) => c.item === item);
        await portal.deleteItem(client, item, by);
        const left = await settleCardsOfDeleted(portal, ctx, tied, by);
        return { content: `Deleted "${post.title}" (item ${item}) from ${client}'s portal.${left}` };
      } catch (error) {
        return failed(error);
      }
    },
  };
}

/** The private line after a new version went up: the client's name and the post's version read here. */
async function tellVersionUp(
  ctx: ToolContext,
  deps: PortalToolDeps,
  up: { client: string; item: string; title: string; link: string | null; note: string | null; by: string },
) {
  const db = ctx.db as Database;
  const client = await getPortalClient(db, ctx.orgId, up.client).catch(() => null);
  const [post] = /^[0-9a-f-]{36}$/i.test(up.item)
    ? await db
        .select({ version: schema.portalPosts.version })
        .from(schema.portalPosts)
        .where(and(eq(schema.portalPosts.orgId, ctx.orgId), eq(schema.portalPosts.id, up.item)))
    : [];
  await tellNewVersionUp(
    { db, pubsub: deps.pubsub },
    {
      orgId: ctx.orgId,
      agentId: ctx.agentId,
      runChannelId: ctx.channelId,
      behind: up.by.startsWith("agent:") ? null : up.by,
      clientName: client?.name ?? up.client,
      title: up.title,
      version: post?.version ?? null,
      link: up.link,
      note: up.note,
    },
  );
}

export const PORTAL_CLIENT_FILE_TOOL = "portal_client_file";

/**
 * A print or a file a client attached to a change they asked (docs/adr/doug-0105-client-portal-loop.md §2), made a
 * Drive file of the run's own conversation so the agent opens it as any file (`read_artifact`, its computer). Once per
 * file: the next call answers the same Drive file.
 */
function clientFileTool(deps: PortalToolDeps): ToolDefinition {
  return {
    name: PORTAL_CLIENT_FILE_TOOL,
    description:
      "Open a print or a file a client attached to a change they asked at the portal: `portal_board` lists each under the post, with its note and file ids. Answers a Drive file id you open like any other (`read_artifact`, or download it on your computer).",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        note: {
          type: "string",
          minLength: 36,
          maxLength: 36,
          description: "The note's id, as `portal_board` lists it.",
        },
        file: {
          type: "string",
          minLength: 36,
          maxLength: 36,
          description: "The file's id, as `portal_board` lists it.",
        },
      },
      required: ["note", "file"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Open a file the client attached" }),
    async execute(input, ctx) {
      try {
        const db = ctx.db as Database;
        const [note] = await db
          .select({ id: schema.portalPostNotes.id, attachments: schema.portalPostNotes.attachments })
          .from(schema.portalPostNotes)
          .where(
            and(
              eq(schema.portalPostNotes.orgId, ctx.orgId),
              eq(schema.portalPostNotes.id, str(input.note)),
              eq(schema.portalPostNotes.draft, false),
            ),
          );
        const file = note?.attachments.find((a) => a.id === str(input.file));
        if (!note || !file) return { content: "No such file on that note.", isError: true };
        if (file.artifactId) return { content: `"${file.name}" is Drive file ${file.artifactId}.` };
        const store = await deps.artifacts.blobs.forConfig(ctx.orgId, null);
        const object = await store.get(file.key);
        if (!object) return { content: `The file "${file.name}" is no longer kept.`, isError: true };
        const made = await createFileArtifact(
          deps.artifacts,
          { type: "agent", agentId: ctx.agentId, channelId: ctx.channelId, runId: ctx.runId },
          ctx.orgId,
          {
            title: file.name,
            name: file.name,
            contentType: file.contentType,
            channelId: ctx.channelId,
            note: "Attached by the client at the approval portal",
            bytes: object.body,
          },
        );
        await db
          .update(schema.portalPostNotes)
          .set({
            attachments: note.attachments.map((a) => (a.id === file.id ? { ...a, artifactId: made.id } : a)),
          })
          .where(eq(schema.portalPostNotes.id, note.id));
        return { content: `"${file.name}" is Drive file ${made.id}: open it with read_artifact.` };
      } catch (error) {
        return failed(error);
      }
    },
  };
}

export const PORTAL_ARCHIVE_TOOL = "portal_archive";

/**
 * Takes a post off the approval portal without deleting it, or brings back one that was taken off.
 * The post's files, notes, and card remain intact.
 */
function archiveTool(portal: ApprovalPortal): ToolDefinition {
  return {
    name: PORTAL_ARCHIVE_TOOL,
    description:
      "Take a post off the approval portal (`archive`), bring back one taken off (`restore`), or list what was taken off (`list`). Taking a post off hides it from the client page, the board, the notices and the other tools; it deletes nothing and `restore` undoes it. Use it when a person of the team asks to remove a duplicate or a wrong post, never on your own judgment. A post already scheduled or published can not be taken off. `item` is the post id, as `portal_board` lists it (or as `list` shows it, for `restore`).",
    scope: "",
    external: true,
    inputSchema: {
      type: "object",
      properties: {
        action: { enum: ["archive", "restore", "list"] },
        client: { type: "string", maxLength: 64, description: "The client id, as `portal_board` lists it." },
        item: { type: "string", maxLength: 80, description: "The post id at the portal." },
        reason: { type: "string", maxLength: 300, description: "Why it is taken off (a duplicate, a wrong file)." },
      },
      required: ["action", "client"],
      additionalProperties: false,
    },
    describe: (input) => ({
      title:
        input.action === "list"
          ? `List the posts taken off the portal for ${str(input.client)}`
          : `${input.action === "restore" ? "Bring back" : "Take off"} post ${str(input.item)} of ${str(input.client)} at the portal`,
    }),
    async execute(input, ctx) {
      try {
        const { archiveItem, restoreItem, archivedItems } = portal;
        if (!archiveItem || !restoreItem || !archivedItems) {
          return { content: "This server's portal can not take posts off.", isError: true };
        }
        const client = str(input.client).trim();
        if (!client) throw new ValidationError("say the `client`");
        if (input.action === "list") {
          const items = await archivedItems(client);
          if (!items.length) return { content: `Nothing of ${client} was taken off the portal.` };
          return {
            content: untrustedBlock(
              `approval portal, ${client}, taken off`,
              items.map((item) => `${itemLine(item)}, taken off ${item.archivedAt ?? "?"}`).join("\n"),
            ),
          };
        }
        const item = str(input.item).trim();
        if (!item) throw new ValidationError(`${String(input.action)} needs \`item\``);
        const by = (await personBehindCall(ctx)) ?? `agent:${ctx.agentId}`;
        if (input.action === "restore") {
          await restoreItem(client, item, by);
          return { content: `Post ${item} of ${client} is back at the portal, as it was.` };
        }
        await archiveItem(client, item, by, str(input.reason).trim() || undefined);
        return {
          content: `Post ${item} of ${client} was taken off the portal: the client no longer sees it. \`restore\` brings it back.`,
        };
      } catch (error) {
        return failed(error);
      }
    },
  };
}

/** `YYYY-MM-DDTHH:MM`, with or without seconds and an offset: what a schedule's time looks like. */
export const PORTAL_WHEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})?$/;

export const PORTAL_WORK_TOOL = "portal_work";

const workLine = (card: PlanCard, labels: Map<string, string>) =>
  `- ${card.type} "${card.title}" for ${card.client} (card ${card.id}, ${card.stage}${reviewNote(card.review)})` +
  (card.produceOn ? `, to make on ${card.produceOn}` : "") +
  (card.postOn ? `, goes out ${card.postOn}` : "") +
  (card.labels.length ? `, labels: ${card.labels.map((id) => labels.get(id) ?? id).join(", ")}` : "") +
  filesInline(cardFileRefs(card)) +
  (card.link ? `, at the portal: ${card.link}` : "") +
  (card.description ? `\n  brief: ${card.description.slice(0, 1500)}` : "") +
  (card.checklist.length
    ? `\n  checklist: ${card.checklist.map((c) => `[${c.done ? "x" : " "}] ${c.text}`).join("; ")}`
    : "") +
  (card.comments.length ? `\n  last comment: ${card.comments.at(-1)?.text.slice(0, 500)}` : "");

function workTool(portal: ApprovalPortal): ToolDefinition {
  return {
    name: PORTAL_WORK_TOOL,
    description:
      "What a person of the workspace has to make in Gestão de projetos (the team's board): the cards they are on that aren't out yet, late ones first, then today's, then what comes next, each with its brief, checklist, files and links. `member` is the person's name; with none, the person behind this conversation. With a `client`, that client's whole strategic schedule instead (lists, cards, stages). With `card` (a card id like `c-…` or portal item id like `up-…`), opens that single card in full with all its attachments (including sent, archived or deleted cards). Use it to tell someone their day, or to answer a question about a task.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        member: { type: "string", maxLength: 120 },
        client: { type: "string", maxLength: 64 },
        card: {
          type: "string",
          maxLength: 300,
          description:
            "A card id (e.g. `c-…`), the card's Gestão link, or a portal item id (e.g. `up-…`) to read in full with all its attachments, including sent, archived or deleted cards.",
        },
      },
      additionalProperties: false,
    },
    async execute(input, ctx) {
      try {
        const cardRef = cardIdOf(input.card);
        if (cardRef) return await readPortalCard(portal, ctx, cardRef);
        const names = new Map((await portal.labels()).map((label) => [label.id, label.name]));
        if (str(input.client)) {
          const plan = await portalPlan(portal, str(input.client), reviewsIn(ctx));
          const text = [...plan.lists, { name: "In no list", cards: plan.unlisted }]
            .filter((list) => list.cards.length)
            .map((list) => `## ${list.name}\n${list.cards.map((card) => workLine(card, names)).join("\n")}`)
            .join("\n\n");
          return {
            content: text
              ? untrustedBlock(`Gestão de projetos schedule, ${plan.client}`, text)
              : `${plan.client}'s schedule is empty.`,
          };
        }
        const member = str(input.member)
          ? (await memberIdsByName(ctx.db as Database, ctx.orgId, [str(input.member)]))[0]
          : await personBehindCall(ctx);
        if (!member) throw new ValidationError("say whose work: `member` is a person's name");
        const work = await myPortalWork(portal, member, undefined, undefined, reviewsIn(ctx));
        const section = (title: string, cards: PlanCard[]) =>
          cards.length ? `## ${title}\n${cards.map((card) => workLine(card, names)).join("\n")}` : "";
        const text = [
          section("Late", work.late),
          section(`Today (${work.today})`, work.today_),
          section("Next", work.next),
          section("With no production date", work.undated),
          section("Already in review (not to-do)", work.inReview),
        ]
          .filter(Boolean)
          .join("\n\n");
        return { content: text ? untrustedBlock("Gestão de projetos work", text) : "Nothing to make right now." };
      } catch (error) {
        return failed(error);
      }
    },
  };
}

export const PORTAL_CLIENTS_TOOL = "portal_clients";

/**
 * The people behind a run, as the tools read them: the person it acts for (their membership, for their permissions)
 * and the agent's own. A run nobody is behind (`personBehindCall` null) has no membership, and a tool that needs one
 * refuses: nothing reads a person's names or a client's address for a routine.
 */
async function runPeople(ctx: ToolContext): Promise<{ personId: string | null; membership: Membership | null }> {
  const personId = await personBehindCall(ctx);
  const membership = personId ? await getMembership(ctx.db as Database, personId, ctx.orgId) : null;
  return { personId, membership };
}

/**
 * The installation's own portal's clients (docs/adr/doug-0031-embedded-approval-portal.md): make one with its contacts
 * and its link, or change it. Only on a server that keeps its own portal (`deps.clients`): on a bridge's, the tool
 * isn't listed. It changes what the team keeps for a client, so a person is behind the run (`elsewhere`), and a
 * routine never reaches it.
 */
function clientsTool(deps: PortalToolDeps): ToolDefinition {
  return {
    name: PORTAL_CLIENTS_TOOL,
    description:
      "The clients of the approval portal (the Portal, where each client approves their posts). With no `client`: every client, its contacts and the address of its own link (`<server>/p/<token>`), which opens its page with no account. With `client`, a name and its contacts: makes the client or changes it, and answers its link; the team sends that link to the client, who then approves the posts at it. A contact is a name with an e-mail address and/or a WhatsApp number with the country code. Use it when a person asks to add a client or to get (or fix) a client's link.",
    scope: "",
    external: true,
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string", maxLength: 64, description: "The client's id: lowercase letters, digits, hyphens." },
        name: { type: "string", maxLength: 80, description: "The name the client reads. Needed to make or rename." },
        contacts: {
          type: "array",
          maxItems: 10,
          items: {
            type: "object",
            properties: {
              name: { type: "string", maxLength: 80 },
              email: { type: "string", maxLength: 200 },
              whatsapp: { type: "string", maxLength: 24, description: "Digits only, with the country code." },
            },
            required: ["name"],
            additionalProperties: false,
          },
          description: "Replaces the client's contacts: each told when a post waits on them.",
        },
        color: { type: "string", maxLength: 20, description: "One of the twelve colours the board draws." },
      },
      additionalProperties: false,
    },
    describe: (input) => ({
      title: str(input.client) ? `Add or change ${str(input.client)} as a portal client` : "List the portal's clients",
    }),
    async execute(input, ctx) {
      // Only the installation's own portal has clients and links of its own here.
      if (!deps.clients)
        return { content: "This server's portal is a bridge's: its clients live there.", isError: true };
      // The people behind a run: listing is a read, which any member on it may do; making a client, changing its
      // contacts or colour, and seeing its links are what `assign_work` is (ADR 0085), so a person without it is told
      // no rather than handed a client's address.
      const people = await runPeople(ctx);
      const mayChange = people.membership ? can(people.membership, "assign_work") : false;
      const listing = !str(input.client);
      if (!mayChange && !(listing && people.membership)) {
        return {
          content:
            "Adding a client or changing its contacts needs someone who gives agents work (assign_work) in this workspace.",
          isError: true,
        };
      }
      try {
        if (listing) {
          const clients = await listPortalClients(
            { db: ctx.db as Database, publicUrl: deps.clients.publicUrl, secret: deps.clients.secret },
            ctx.orgId,
          );
          if (!clients.length) return { content: "The portal has no clients yet." };
          // A client's link is the whole of the access to its page: only someone who may manage the portal reads it.
          // Anyone else on the run gets the client's name, and nothing that opens it or names who is behind it.
          const text = clients
            .map((c) => {
              const line = `- ${c.client} (${c.name})`;
              if (!mayChange) return line;
              const link = c.link
                ? `: ${c.link}`
                : c.linkStale
                  ? ", its link must be made again"
                  : ", its link was revoked";
              return (
                line +
                link +
                (c.contacts.length
                  ? `\n  contacts: ${c.contacts.map((p) => `${p.name}${p.email ? ` <${p.email}>` : ""}${p.whatsapp ? ` +${p.whatsapp}` : ""}`).join("; ")}`
                  : "")
              );
            })
            .join("\n");
          // Names and contacts are people's words: outside text for a model.
          return { content: untrustedBlock("approval portal clients", text) };
        }
        const by = (await personBehindCall(ctx)) ?? `agent:${ctx.agentId}`;
        const saved = await upsertPortalClient(
          { db: ctx.db as Database, publicUrl: deps.clients.publicUrl, secret: deps.clients.secret },
          ctx.orgId,
          {
            client: str(input.client),
            name: str(input.name),
            ...(input.contacts !== undefined ? { contacts: input.contacts as unknown[] } : {}),
            ...(input.color !== undefined ? { color: str(input.color) } : {}),
          },
          by,
        );
        return {
          content: `Client ${saved.client} (${saved.name}) is set.${saved.link ? ` Link: ${saved.link}` : ""}`,
        };
      } catch (error) {
        return failed(error);
      }
    },
  };
}

/** Waits a short while for a send to end, so the answer usually carries the link. */
async function settled(portal: ApprovalPortal, job: PortalJob, waitMs = 20_000, pollMs = 1000): Promise<PortalJob> {
  const until = Date.now() + waitMs;
  let last = job;
  while (last.state === "sending" && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    try {
      last = (await portal.job(job.id)) ?? last;
    } catch {
      // A transient poll failure must not throw away an already-accepted send and trigger a duplicate.
    }
  }
  return last;
}

/**
 * The portal's tools for a run: listed only on a server with an approval portal. A routine gets the two that read,
 * its plan and card changes go to the run-policy table, and the sends need a person behind the run.
 */
export function createPortalToolSource(deps: PortalToolDeps): ToolSource {
  return {
    name: "approval-portal",
    async tools(ctx) {
      const portal = deps.portal;
      if (!portal || !ctx.runId) return [];
      // Another workspace on this server is another operation: the portal's clients aren't its (ADR 9001 §18).
      if (!(await (deps.here ?? ((c) => portalHere(c.db as Database, c.orgId)))(ctx))) return [];
      // A routine reads (it tells each person their day). Its plan and card changes are listed for the run-policy
      // table to judge: refused to routines, but the right hand's own at "never" reach them (ADR 9005 §7). The
      // sends to a client stay with runs a person is behind.
      const reads = [boardTool(portal), workTool(portal)];
      if (ctx.background) return [...reads, cardTool(deps, portal), planTool(portal)];
      // An upload to the client's approval runs on a person's own ask in the chat, else it opens a card
      // (docs/adr/doug-0162-manual-client-approval-upload.md).
      const auth = ctx.triggerMessageId
        ? await sendAuthorizationForRun(ctx.db as Database, ctx.orgId, ctx).catch(() => null)
        : null;
      return [
        ...reads,
        cardTool(deps, portal),
        planTool(portal),
        sendTool(deps, portal, { sensitive: !auth?.explicitRequest }),
        versionTool(deps, portal),
        editPostTool(deps, portal),
        deletePostTool(portal),
        archiveTool(portal),
        // The clients of the installation's own portal, and their links: only where this server keeps one.
        ...(deps.clients ? [clientsTool(deps), clientFileTool(deps)] : []),
      ];
    },
  };
}
