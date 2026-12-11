import {
  type BlobStore,
  firstWords,
  type PortalStatus,
  type PortalType,
  type SpeechEngine,
  speechEnginesFor,
} from "@talos/adapters";
import { and, asc, type Database, desc, eq, inArray, isNull, lt, schema, sql } from "@talos/db";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { notArchivedSql } from "./portal-archive";
import { fireRoutineEvent } from "./routines";
import { zip } from "./zip";

/**
 * The client's page of the installation's portal in the team portal's structure (docs/adr/doug-0105-client-portal-loop.md
 * §4): every post with its versions, the client's marks (drafts until sent, said aloud, with prints and links), its
 * history and the client's notices; and what the client does there: open a post, mark points, send them as one
 * request, ask a general change, approve. Everything is read and written through the link's client, never another.
 */

const { portalPosts, portalPostFiles, portalPostNotes, portalPostEvents, organizations } = schema;
type PortalNoteVoice = schema.PortalNoteVoice;
type PortalNoteAttachment = schema.PortalNoteAttachment;

export type PortalEventKind = (typeof portalPostEvents.$inferSelect)["kind"];

/** A post's history line (`portal_post_events`), written in the same transaction as what it tells. */
export async function recordPostEvent(
  db: Pick<Database, "insert">,
  event: {
    orgId: string;
    postId: string;
    client: string;
    kind: PortalEventKind;
    version: number;
    by?: string | null;
    text?: string | null;
  },
) {
  await db.insert(portalPostEvents).values({
    orgId: event.orgId,
    postId: event.postId,
    client: event.client,
    kind: event.kind,
    version: event.version,
    by: event.by?.slice(0, 120) || null,
    text: event.text?.slice(0, 2000) || null,
  });
}

/** The statuses the client decides on: sent, seen, or its new version back with them. */
const WAITING: readonly PortalStatus[] = ["sent", "seen", "adjusted"];
/** The statuses a change is being made in: the client may still approve, or add to what it asked. */
const IN_ADJUST: readonly PortalStatus[] = ["adjust_requested", "adjusting"];
/** What the client may mark on, ask a change of, or approve. */
const OPEN: readonly PortalStatus[] = [...WAITING, ...IN_ADJUST];

/** A note's limits: its words, its recording, its attachments and links. */
export const CLIENT_MARK_TEXT_MAX = 2000;
export const CLIENT_REQUEST_TEXT_MAX = 5000;
export const CLIENT_VOICE_BYTES = 6 * 1024 * 1024;
export const CLIENT_VOICE_SECONDS = 120;
export const CLIENT_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const CLIENT_MARK_ATTACHMENTS = 6;
export const CLIENT_REQUEST_ATTACHMENTS = 10;
export const CLIENT_REQUEST_LINKS = 20;
/** Drafts nobody sent go by themselves this long after the last one (doug-0105 §4). */
export const PORTAL_DRAFT_SEND_MS = 20 * 60_000;
/** A notice older than this reads as already read; the feed goes this far back. */
const NOTICE_READ_AFTER_MS = 14 * 86_400_000;
const NOTICE_WINDOW_MS = 45 * 86_400_000;

/** What the page is told about a client, read from its link (`portalClientOfToken`). */
export interface ClientRow {
  orgId: string;
  client: string;
  name: string;
  logo: string | null;
  handle?: string | null;
}

export interface ClientPageMedia {
  id: string;
  kind: "image" | "video" | "file";
  name: string;
}

export interface ClientPageMark {
  id: string;
  version: number;
  page: number | null;
  x: number | null;
  y: number | null;
  atSeconds: number | null;
  text: string;
  voice: { seconds: number; wave: number[]; transcription: PortalNoteVoice["transcription"] } | null;
  attachments: { id: string; name: string; contentType: string; size: number }[];
  links: string[];
  /** Null while it is the client's draft. */
  sentAt: string | null;
  at: string;
  /** The client's own, or the team's (`team`). */
  by: "client" | "team";
}

export interface ClientPagePost {
  id: string;
  title: string;
  type: PortalType;
  status: PortalStatus;
  caption: string;
  version: number;
  versions: { version: number; at: string; note: string | null; media: ClientPageMedia[]; cover: string | null }[];
  marks: ClientPageMark[];
  history: { id: string; kind: PortalEventKind; at: string; version: number; by: string | null; text: string | null }[];
  scheduledFor: string | null;
  publishedAt: string | null;
  postUrl: string | null;
  updatedAt: string;
  /** What the client may do on it now. */
  can: { mark: boolean; approve: boolean };
}

export interface ClientPageNotice {
  id: string;
  kind: "new_post" | "request_received" | "new_version" | "published";
  postId: string;
  version: number;
  at: string;
  read: boolean;
}

export interface ClientPageData {
  team: { name: string };
  client: { name: string; handle: string; logo: boolean };
  posts: ClientPagePost[];
  notices: ClientPageNotice[];
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** The Instagram handle the preview shows: the client's own, else its name in one lowercase word. */
export const clientHandleOf = (row: ClientRow) =>
  row.handle?.replace(/^@/, "").trim() ||
  row.name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9._]/g, "") ||
  row.client;

const NOTICE_OF: Partial<Record<PortalEventKind, ClientPageNotice["kind"]>> = {
  sent: "new_post",
  adjust_requested: "request_received",
  new_version: "new_version",
  published: "published",
};

/**
 * Everything the client's page draws, read through its link: the team's name, the client, every post of it with its
 * versions, marks and history, and the notices of the last weeks. Drafts are the client's own and show only here.
 */
export async function clientPageData(db: Database, row: ClientRow, now = new Date()): Promise<ClientPageData> {
  const [org] = await db
    .select({ name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, row.orgId));
  const posts = await db
    .select()
    .from(portalPosts)
    .where(and(eq(portalPosts.orgId, row.orgId), eq(portalPosts.client, row.client), notArchivedSql))
    .orderBy(desc(portalPosts.updatedAt));
  const ids = posts.map((p) => p.id);
  const [files, notes, events] = ids.length
    ? await Promise.all([
        db
          .select()
          .from(portalPostFiles)
          .where(and(eq(portalPostFiles.orgId, row.orgId), inArray(portalPostFiles.postId, ids)))
          .orderBy(asc(portalPostFiles.version), asc(portalPostFiles.role), asc(portalPostFiles.position)),
        db
          .select()
          .from(portalPostNotes)
          .where(and(eq(portalPostNotes.orgId, row.orgId), inArray(portalPostNotes.postId, ids)))
          .orderBy(asc(portalPostNotes.at)),
        db
          .select()
          .from(portalPostEvents)
          .where(and(eq(portalPostEvents.orgId, row.orgId), inArray(portalPostEvents.postId, ids)))
          .orderBy(desc(portalPostEvents.at)),
      ])
    : [[], [], []];

  const shown: ClientPagePost[] = posts.map((post) => {
    const mine = files.filter((f) => f.postId === post.id);
    const versionNumbers = [...new Set(mine.map((f) => f.version))].sort((a, b) => a - b);
    const versions = versionNumbers.map((version) => {
      const of = mine.filter((f) => f.version === version);
      const media = of
        .filter((f) => f.role === "media")
        .map((f) => ({
          id: f.id,
          kind: f.contentType.startsWith("video/")
            ? ("video" as const)
            : f.contentType.startsWith("image/")
              ? ("image" as const)
              : ("file" as const),
          name: f.name,
        }));
      const made = of.reduce((min, f) => (f.createdAt < min ? f.createdAt : min), of[0]?.createdAt ?? post.createdAt);
      const note = events.find((e) => e.postId === post.id && e.kind === "new_version" && e.version === version);
      return {
        version,
        at: made.toISOString(),
        note: note?.text ?? null,
        media,
        cover: of.find((f) => f.role === "cover")?.id ?? null,
      };
    });
    const history = events
      .filter((e) => e.postId === post.id)
      .map((e) => ({ id: e.id, kind: e.kind, at: e.at.toISOString(), version: e.version, by: e.by, text: e.text }));
    // A post from before the history was kept still says when it went up.
    if (!history.some((h) => h.kind === "sent")) {
      history.push({
        id: `${post.id}:sent`,
        kind: "sent",
        at: post.createdAt.toISOString(),
        version: 1,
        by: null,
        text: null,
      });
    }
    const marks = notes
      .filter((n) => n.postId === post.id && n.kind !== "approve")
      .map(
        (n): ClientPageMark => ({
          id: n.id,
          version: n.version,
          page: n.page,
          x: n.x,
          y: n.y,
          atSeconds: n.atSeconds,
          text: n.text,
          voice: n.voice
            ? { seconds: n.voice.seconds, wave: n.voice.wave, transcription: n.voice.transcription }
            : null,
          attachments: n.attachments.map((a) => ({
            id: a.id,
            name: a.name,
            contentType: a.contentType,
            size: a.size,
          })),
          links: n.links,
          sentAt: n.draft ? null : n.at.toISOString(),
          at: n.at.toISOString(),
          by: "client",
        }),
      );
    return {
      id: post.id,
      title: post.title,
      type: post.type,
      status: post.status,
      caption: post.caption,
      version: post.version,
      versions,
      marks,
      history,
      scheduledFor: iso(post.scheduledFor),
      publishedAt: iso(post.publishedAt),
      postUrl: post.postUrl,
      updatedAt: post.updatedAt.toISOString(),
      can: { mark: OPEN.includes(post.status), approve: OPEN.includes(post.status) },
    };
  });

  const since = now.getTime() - NOTICE_WINDOW_MS;
  const firstSent = new Set<string>();
  const notices: ClientPageNotice[] = [];
  // Oldest first, so a post's first send is the one that reads "new post"; shown newest first.
  for (const e of [...events].reverse()) {
    const kind = NOTICE_OF[e.kind];
    if (!kind) continue;
    if (e.kind === "sent") {
      if (firstSent.has(e.postId)) continue;
      firstSent.add(e.postId);
    }
    if (e.at.getTime() < since) continue;
    notices.push({
      id: e.id,
      kind,
      postId: e.postId,
      version: e.version,
      at: e.at.toISOString(),
      read: Boolean(e.clientReadAt) || now.getTime() - e.at.getTime() > NOTICE_READ_AFTER_MS,
    });
  }
  notices.reverse();

  return {
    team: { name: org?.name ?? "" },
    client: { name: row.name, handle: clientHandleOf(row), logo: Boolean(row.logo) },
    posts: shown,
    notices,
  };
}

async function clientPost(db: Database, row: ClientRow, postId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(postId)) throw new NotFoundError("Post not found");
  const [post] = await db
    .select()
    .from(portalPosts)
    .where(
      and(
        eq(portalPosts.orgId, row.orgId),
        eq(portalPosts.client, row.client),
        eq(portalPosts.id, postId),
        notArchivedSql,
      ),
    );
  if (!post) throw new NotFoundError("Post not found");
  return post;
}

/**
 * The client opened a post: a post sent or back with a new version turns `seen` (once), and its notices read as read.
 * Opening the page alone marks nothing: the client saw a post when they opened it.
 */
export async function clientOpenedPost(db: Database, row: ClientRow, postId: string, by: string | null) {
  const post = await clientPost(db, row, postId);
  await db.transaction(async (tx) => {
    if (post.status === "sent" || post.status === "adjusted") {
      const [turned] = await tx
        .update(portalPosts)
        .set({ status: "seen", seenAt: new Date(), updatedAt: new Date() })
        .where(and(eq(portalPosts.id, post.id), inArray(portalPosts.status, ["sent", "adjusted"])))
        .returning({ version: portalPosts.version });
      if (turned) {
        await recordPostEvent(tx, {
          orgId: row.orgId,
          postId: post.id,
          client: row.client,
          kind: "seen",
          version: turned.version,
          by,
        });
      }
    }
    await tx
      .update(portalPostEvents)
      .set({ clientReadAt: new Date() })
      .where(and(eq(portalPostEvents.postId, post.id), isNull(portalPostEvents.clientReadAt)));
  });
}

/** The client read its notices: some by id, or all of them. */
export async function clientReadNotices(db: Database, row: ClientRow, ids: string[] | "all") {
  const mine = and(eq(portalPostEvents.orgId, row.orgId), eq(portalPostEvents.client, row.client));
  const valid = ids === "all" ? [] : ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 200);
  if (ids !== "all" && valid.length === 0) return;
  await db
    .update(portalPostEvents)
    .set({ clientReadAt: new Date() })
    .where(
      and(mine, isNull(portalPostEvents.clientReadAt), ids === "all" ? undefined : inArray(portalPostEvents.id, valid)),
    );
}

export interface ClientFile {
  name: string;
  contentType: string;
  bytes: Uint8Array;
}

/** A print or a file the client attaches: pictures, PDFs and short videos, by their type and their first bytes. */
const ATTACHMENT_TYPE = /^(image\/(png|jpeg|webp|gif|heic|heif)|application\/pdf|video\/(mp4|quicktime|webm))$/;
const looksLike = (bytes: Uint8Array, contentType: string) => {
  const head = Array.from(bytes.subarray(0, 12));
  const ascii = String.fromCharCode(...head);
  if (contentType === "image/png") return head[0] === 0x89 && ascii.slice(1, 4) === "PNG";
  if (contentType === "image/jpeg") return head[0] === 0xff && head[1] === 0xd8;
  if (contentType === "image/gif") return ascii.startsWith("GIF8");
  if (contentType === "image/webp") return ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP";
  if (contentType === "application/pdf") return ascii.startsWith("%PDF");
  if (contentType === "video/webm") return head[0] === 0x1a && head[1] === 0x45;
  // HEIC, MP4 and MOV are ISO boxes: `ftyp` at the fifth byte.
  return ascii.slice(4, 8) === "ftyp";
};
const extensionOf = (name: string) => {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return /^[a-z0-9]{1,8}$/.test(ext) ? `.${ext}` : "";
};

/** Where a client's note files are kept: the workspace's own folder, a fixed prefix and an id, never the file's name. */
export const portalNoteKey = (orgId: string, id: string, name = "") =>
  `orgs/${orgId}/portal/notes/${id}${extensionOf(name)}`;

async function keepAttachments(blobs: BlobStore, orgId: string, files: ClientFile[]) {
  const kept: PortalNoteAttachment[] = [];
  for (const file of files) {
    const contentType = file.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!ATTACHMENT_TYPE.test(contentType) || !looksLike(file.bytes, contentType)) {
      throw new ValidationError(`"${file.name}": this kind of file isn't taken`, "portal.bad_file");
    }
    if (file.bytes.byteLength > CLIENT_ATTACHMENT_BYTES) {
      throw new ValidationError(`"${file.name}" is larger than 10 MB`, "portal.file_too_large");
    }
    const id = Bun.randomUUIDv7();
    const name = file.name.replace(/[\\/\r\n\t]/g, "_").slice(0, 160) || "file";
    const key = portalNoteKey(orgId, id, name);
    await blobs.put(key, file.bytes, { contentType });
    kept.push({ id, name, contentType, size: file.bytes.byteLength, key });
  }
  return kept;
}

export interface ClientMarkInput {
  version: number;
  page?: number | null;
  x?: number | null;
  y?: number | null;
  atSeconds?: number | null;
  text?: string;
  voice?: { bytes: Uint8Array; contentType: string; seconds: number; wave: number[] } | null;
  files?: ClientFile[];
  links?: string[];
  by?: string | null;
}

export interface ClientMarkDeps {
  db: Database;
  blobs: BlobStore;
  /** The server's speech-to-text chain; none: a voice note is kept untranscribed. */
  speech?: () => SpeechEngine[];
}

const fraction = (v: number | null | undefined) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;

/** A link as the team reads it: an `https://` address, a bare domain taking one. Anything else is refused. */
export function cleanLink(raw: string) {
  const text = raw.trim();
  if (!text) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.hostname.includes(".")) return null;
    return url.toString().slice(0, 600);
  } catch {
    return null;
  }
}

/**
 * A point the client marked on a post, kept as a draft until it is sent with the others (`sendClientMarks`): a spot of a
 * slide, a second of a video, or nowhere in particular. It holds words, a voice note (transcribed now, while the client
 * waits a moment), prints and links: at least one of them.
 */
export async function addClientMark(deps: ClientMarkDeps, row: ClientRow, postId: string, input: ClientMarkInput) {
  const post = await clientPost(deps.db, row, postId);
  if (!OPEN.includes(post.status)) throw new ConflictError("This post can't take changes now", "portal.closed");
  if (input.version !== post.version) {
    throw new ConflictError("This post has a new version: reload the page", "portal.version_changed");
  }
  const text = (input.text ?? "").trim().slice(0, CLIENT_MARK_TEXT_MAX);
  const files = input.files ?? [];
  if (files.length > CLIENT_MARK_ATTACHMENTS) {
    throw new ValidationError(`At most ${CLIENT_MARK_ATTACHMENTS} files on one mark`, "portal.too_many_files");
  }
  const links = (input.links ?? [])
    .map(cleanLink)
    .filter((l): l is string => Boolean(l))
    .slice(0, CLIENT_REQUEST_LINKS);
  if (!text && !input.voice && files.length === 0 && links.length === 0) {
    throw new ValidationError("Write the change, record it or attach a file", "portal.empty_mark");
  }
  let voice: PortalNoteVoice | null = null;
  let said = "";
  if (input.voice) {
    const audio = input.voice;
    if (audio.bytes.byteLength === 0) throw new ValidationError("The recording is empty", "portal.empty_voice");
    if (audio.bytes.byteLength > CLIENT_VOICE_BYTES) {
      throw new ValidationError("The recording is too long", "portal.voice_too_long");
    }
    const contentType =
      audio.contentType
        .split(";")[0]
        ?.trim()
        .replace(/^video\//, "audio/") || "audio/mp4";
    if (!/^audio\/(mp4|m4a|x-m4a|webm|ogg|mpeg|aac|wav)$/.test(contentType)) {
      throw new ValidationError("This recording's format isn't taken", "portal.bad_voice");
    }
    const id = Bun.randomUUIDv7();
    const key = portalNoteKey(row.orgId, id, contentType.includes("webm") ? "a.webm" : "a.m4a");
    await deps.blobs.put(key, audio.bytes, { contentType });
    const engines = await speechEnginesFor(deps.speech?.() ?? [], row.orgId);
    let transcription: PortalNoteVoice["transcription"] = "failed";
    if (engines.length > 0) {
      const words = await firstWords(
        engines,
        { audio: audio.bytes, contentType, language: null, terms: [], orgId: row.orgId },
        20_000,
      ).catch(() => null);
      said = words?.text?.trim() ?? "";
      if (said) transcription = "done";
    }
    voice = {
      key,
      contentType,
      seconds: Math.max(0, Math.min(CLIENT_VOICE_SECONDS, Math.round(audio.seconds * 10) / 10)),
      wave: audio.wave
        .slice(0, 64)
        .map((h) => (Number.isFinite(h) ? Math.round(Math.min(1, Math.max(0, h)) * 100) / 100 : 0)),
      transcription,
    };
  }
  const attachments = await keepAttachments(deps.blobs, row.orgId, files);
  const page = typeof input.page === "number" && Number.isInteger(input.page) ? Math.min(1000, input.page) : null;
  const atSeconds =
    typeof input.atSeconds === "number" && Number.isFinite(input.atSeconds)
      ? Math.max(0, Math.round(input.atSeconds * 100) / 100)
      : null;
  const [made] = await deps.db
    .insert(portalPostNotes)
    .values({
      orgId: row.orgId,
      postId: post.id,
      version: post.version,
      atSeconds,
      page,
      x: fraction(input.x),
      y: fraction(input.y),
      // A voice note's words are its transcription; words the client also typed come first.
      text: [text, said].filter(Boolean).join("\n\n").slice(0, CLIENT_REQUEST_TEXT_MAX),
      by: input.by?.slice(0, 120) || null,
      kind: "adjust",
      draft: true,
      voice,
      attachments,
      links,
    })
    .returning();
  if (!made) throw new Error("The mark could not be kept");
  return made;
}

/** Takes back a mark the client hasn't sent: a sent one is the team's already. */
export async function removeClientMark(deps: { db: Database; blobs: BlobStore }, row: ClientRow, noteId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(noteId)) throw new NotFoundError("Mark not found");
  const [gone] = await deps.db
    .delete(portalPostNotes)
    .where(
      and(
        eq(portalPostNotes.orgId, row.orgId),
        eq(portalPostNotes.id, noteId),
        eq(portalPostNotes.draft, true),
        inArray(
          portalPostNotes.postId,
          deps.db
            .select({ id: portalPosts.id })
            .from(portalPosts)
            .where(and(eq(portalPosts.orgId, row.orgId), eq(portalPosts.client, row.client), notArchivedSql)),
        ),
      ),
    )
    .returning();
  if (!gone) throw new ConflictError("This change was already sent", "portal.mark_sent");
  for (const key of [gone.voice?.key, ...gone.attachments.map((a) => a.key)]) {
    if (key) await deps.blobs.delete(key).catch(() => undefined);
  }
}

/**
 * Sends the client's drafts on a post's version as one request: they stop being drafts, and a post waiting on the
 * client turns `adjust_requested` (one already being changed keeps its status, and the agent on it reads what was
 * added). The workspace's watch carries it to the agent that holds the post at once.
 */
export async function sendClientMarks(
  deps: { db: Database; wake?: () => void },
  row: ClientRow,
  postId: string,
  by: string | null,
  options: { auto?: boolean } = {},
) {
  const post = await clientPost(deps.db, row, postId);
  if (!OPEN.includes(post.status)) throw new ConflictError("This post can't take changes now", "portal.closed");
  const sent = await deps.db.transaction(async (tx) => {
    const turned = await tx
      .update(portalPostNotes)
      .set({ draft: false, at: new Date() })
      .where(
        and(
          eq(portalPostNotes.orgId, row.orgId),
          eq(portalPostNotes.postId, post.id),
          eq(portalPostNotes.version, post.version),
          eq(portalPostNotes.draft, true),
        ),
      )
      .returning({ id: portalPostNotes.id });
    if (turned.length === 0) return 0;
    await tx
      .update(portalPosts)
      .set({
        status: sql`case when ${portalPosts.status} = 'adjusting' then 'adjusting' else 'adjust_requested' end`,
        updatedAt: new Date(),
      })
      .where(eq(portalPosts.id, post.id));
    await recordPostEvent(tx, {
      orgId: row.orgId,
      postId: post.id,
      client: row.client,
      kind: "adjust_requested",
      version: post.version,
      by,
      text: options.auto ? "auto" : null,
    });
    return turned.length;
  });
  if (sent === 0) throw new ValidationError("There's no new change to send", "portal.nothing_to_send");
  deps.wake?.();
  await fireRoutineEvent(
    { db: deps.db },
    row.orgId,
    "portal.adjust_requested",
    {
      summary: `Client ${row.client} requested adjustments on portal post ${post.id} (v${post.version})`,
      postId: post.id,
      client: row.client,
      version: post.version,
      status: "adjust_requested",
    },
    { dedupeKey: `portal.adjust_requested:${post.id}:v${post.version}:${Date.now()}` },
  ).catch(() => 0);
  return sent;
}

/**
 * A general request, with no point marked: words, prints and links, sent at once with any drafts of the version.
 */
export async function clientGeneralRequest(
  deps: ClientMarkDeps & { wake?: () => void },
  row: ClientRow,
  postId: string,
  input: { version: number; text: string; files?: ClientFile[]; links?: string[]; by?: string | null },
) {
  if ((input.files?.length ?? 0) > CLIENT_REQUEST_ATTACHMENTS) {
    throw new ValidationError(`At most ${CLIENT_REQUEST_ATTACHMENTS} files`, "portal.too_many_files");
  }
  await addClientMark(deps, row, postId, {
    version: input.version,
    text: input.text.slice(0, CLIENT_REQUEST_TEXT_MAX),
    files: input.files,
    links: input.links,
    by: input.by,
  });
  return sendClientMarks(deps, row, postId, input.by ?? null);
}

/**
 * The client approves the version they saw: from waiting on them, or while a change they asked is being made (they
 * changed their mind, the version on screen is good). Once: a second approval is refused.
 */
export async function clientApprove(
  deps: { db: Database; wake?: () => void },
  row: ClientRow,
  postId: string,
  input: { version: number; by?: string | null; text?: string },
) {
  const post = await clientPost(deps.db, row, postId);
  if (input.version !== post.version) {
    throw new ConflictError("This post has a new version: reload the page", "portal.version_changed");
  }
  await deps.db.transaction(async (tx) => {
    const [turned] = await tx
      .update(portalPosts)
      .set({ status: "approved", updatedAt: new Date() })
      .where(and(eq(portalPosts.id, post.id), eq(portalPosts.version, post.version), inArray(portalPosts.status, OPEN)))
      .returning({ version: portalPosts.version });
    if (!turned) throw new ConflictError("This post was already answered", "portal.already_answered");
    // A draft left on an approved version goes nowhere.
    await tx.delete(portalPostNotes).where(and(eq(portalPostNotes.postId, post.id), eq(portalPostNotes.draft, true)));
    await tx.insert(portalPostNotes).values({
      orgId: row.orgId,
      postId: post.id,
      version: turned.version,
      text: (input.text ?? "").trim().slice(0, CLIENT_MARK_TEXT_MAX),
      by: input.by?.slice(0, 120) || null,
      kind: "approve",
    });
    await recordPostEvent(tx, {
      orgId: row.orgId,
      postId: post.id,
      client: row.client,
      kind: "approved",
      version: turned.version,
      by: input.by ?? null,
    });
  });
  deps.wake?.();
  await fireRoutineEvent(
    { db: deps.db },
    row.orgId,
    "portal.post_approved",
    {
      summary: `Portal post ${post.id} (v${post.version}) approved by client ${row.client}`,
      postId: post.id,
      client: row.client,
      version: post.version,
      status: "approved",
    },
    { dedupeKey: `portal.approved:${post.id}:v${post.version}` },
  ).catch(() => 0);
  return { status: "approved" as const, version: post.version };
}

/** A file of a client's note, read through the same client: a recording or an attachment of one of its posts. */
export async function clientNoteFile(
  deps: { db: Database; blobs: BlobStore },
  row: ClientRow,
  noteId: string,
  fileId: string,
) {
  if (!/^[0-9a-f-]{36}$/i.test(noteId)) return null;
  const [note] = await deps.db
    .select({ voice: portalPostNotes.voice, attachments: portalPostNotes.attachments })
    .from(portalPostNotes)
    .innerJoin(portalPosts, eq(portalPosts.id, portalPostNotes.postId))
    .where(
      and(
        eq(portalPostNotes.orgId, row.orgId),
        eq(portalPostNotes.id, noteId),
        eq(portalPosts.client, row.client),
        notArchivedSql,
      ),
    );
  if (!note) return null;
  const file =
    fileId === "voice" && note.voice
      ? { key: note.voice.key, contentType: note.voice.contentType, name: "voice" }
      : note.attachments.find((a) => a.id === fileId);
  if (!file) return null;
  const object = await deps.blobs.get(file.key);
  if (!object) return null;
  return { name: file.name, contentType: file.contentType, body: object.body };
}

/**
 * Drafts nobody sent go by themselves (doug-0105 §4): a post whose last draft is older than `PORTAL_DRAFT_SEND_MS` has
 * them sent as the client's request, so a change the client marked and forgot to send still reaches the team.
 */
export async function sendForgottenMarks(deps: { db: Database; wake?: () => void }, now = new Date()) {
  const before = new Date(now.getTime() - PORTAL_DRAFT_SEND_MS);
  const stale = await deps.db
    .select({
      orgId: portalPostNotes.orgId,
      postId: portalPostNotes.postId,
      last: sql<Date>`max(${portalPostNotes.at})`.mapWith((v) => new Date(v)),
      by: sql<string | null>`max(${portalPostNotes.by})`,
    })
    .from(portalPostNotes)
    .where(eq(portalPostNotes.draft, true))
    .groupBy(portalPostNotes.orgId, portalPostNotes.postId)
    .having(lt(sql`max(${portalPostNotes.at})`, before));
  let sent = 0;
  for (const one of stale) {
    const [post] = await deps.db
      .select({ client: portalPosts.client, orgId: portalPosts.orgId })
      .from(portalPosts)
      .where(and(eq(portalPosts.id, one.postId), notArchivedSql));
    if (!post) continue;
    const row: ClientRow = { orgId: post.orgId, client: post.client, name: post.client, logo: null };
    try {
      await sendClientMarks(deps, row, one.postId, one.by, { auto: true });
      sent++;
    } catch {
      // A post that left the client's hands meanwhile: its drafts stay, and go when the client opens it again.
    }
  }
  return sent;
}

/** The client's request on a post's version, every point of it, as the agent on the change reads it. */
export async function clientRequestOf(db: Database, orgId: string, postId: string, version: number) {
  return db
    .select()
    .from(portalPostNotes)
    .where(
      and(
        eq(portalPostNotes.orgId, orgId),
        eq(portalPostNotes.postId, postId),
        eq(portalPostNotes.version, version),
        eq(portalPostNotes.draft, false),
        eq(portalPostNotes.kind, "adjust"),
      ),
    )
    .orderBy(asc(portalPostNotes.at));
}

/**
 * A post's final files for the client to keep: the current version's one file as it is, or every file of a carousel in
 * one `.zip`, in the slides' order (docs/adr/doug-0105-client-portal-loop.md §4, Postados).
 */
export async function clientDownload(deps: { db: Database; blobs: BlobStore }, row: ClientRow, postId: string) {
  const post = await clientPost(deps.db, row, postId);
  const files = await deps.db
    .select()
    .from(portalPostFiles)
    .where(
      and(
        eq(portalPostFiles.postId, post.id),
        eq(portalPostFiles.version, post.version),
        eq(portalPostFiles.role, "media"),
      ),
    )
    .orderBy(asc(portalPostFiles.position));
  if (files.length === 0) throw new NotFoundError("This post has no file yet");
  const base =
    `${row.name}-${post.title}`
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .replace(/[^\w.-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 80) || "post";
  if (files.length === 1) {
    const [file] = files;
    const object = file ? await deps.blobs.get(file.blobKey) : null;
    if (!file || !object) throw new NotFoundError("The file is no longer kept");
    const ext = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".")) : "";
    return { name: `${base}-v${post.version}${ext}`, contentType: file.contentType, body: object.body };
  }
  const entries: [string, Uint8Array][] = [];
  for (const [i, file] of files.entries()) {
    const object = await deps.blobs.get(file.blobKey);
    if (!object) continue;
    const ext = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".")) : "";
    entries.push([`${String(i + 1).padStart(2, "0")}${ext}`, object.body]);
  }
  if (entries.length === 0) throw new NotFoundError("The files are no longer kept");
  // Pictures and videos are compressed already: kept as they are, so the zip is made at once.
  return {
    name: `${base}-v${post.version}.zip`,
    contentType: "application/zip",
    body: zip(entries, { store: () => true }),
  };
}

/** One thing the client said on a post, as the team reads it in the post's history (doug-0105 §4, team side). */
export interface TeamPostNote {
  id: string;
  version: number;
  kind: "approve" | "adjust" | null;
  by: string | null;
  at: string;
  /** Where: a second of the video, or a slide and a spot (0 to 1); all null for the whole post. */
  atSeconds: number | null;
  page: number | null;
  x: number | null;
  y: number | null;
  /** The client's words, a voice note's transcription included. Outside text. */
  text: string;
  voice: { seconds: number; wave: number[]; transcription: PortalNoteVoice["transcription"] } | null;
  attachments: { id: string; name: string; contentType: string; size: number }[];
  links: string[];
}

/** A line of the post's history: sent, seen, a change asked, a new version, approved, scheduled, published. */
export interface TeamPostEvent {
  id: string;
  kind: PortalEventKind;
  version: number;
  /** The client's contact for what the client did; null for the team. */
  by: string | null;
  /** A new version's note, the team's words. */
  text: string | null;
  /** A change the client marked and never sent, sent by itself after `PORTAL_DRAFT_SEND_MS`. */
  auto: boolean;
  at: string;
}

/**
 * Everything the client said on a post and everything that happened to it, oldest first, for the team's board: each
 * version's points with their words, voice notes, prints and links, and the history. A client's drafts stay theirs
 * until sent, so they are never read here. Null when the workspace has no such post.
 */
export async function teamPostHistory(
  db: Database,
  orgId: string,
  client: string,
  postId: string,
): Promise<{ notes: TeamPostNote[]; events: TeamPostEvent[] } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(postId)) return null;
  const [post] = await db
    .select({ id: portalPosts.id })
    .from(portalPosts)
    .where(and(eq(portalPosts.orgId, orgId), eq(portalPosts.id, postId), eq(portalPosts.client, client)));
  if (!post) return null;
  const [notes, events] = await Promise.all([
    db
      .select()
      .from(portalPostNotes)
      .where(
        and(eq(portalPostNotes.orgId, orgId), eq(portalPostNotes.postId, post.id), eq(portalPostNotes.draft, false)),
      )
      .orderBy(asc(portalPostNotes.at)),
    db
      .select()
      .from(portalPostEvents)
      .where(and(eq(portalPostEvents.orgId, orgId), eq(portalPostEvents.postId, post.id)))
      .orderBy(asc(portalPostEvents.at)),
  ]);
  return {
    notes: notes.map((n) => ({
      id: n.id,
      version: n.version,
      kind: n.kind ?? null,
      by: n.by,
      at: n.at.toISOString(),
      atSeconds: n.atSeconds,
      page: n.page,
      x: n.x,
      y: n.y,
      text: n.text,
      voice: n.voice ? { seconds: n.voice.seconds, wave: n.voice.wave, transcription: n.voice.transcription } : null,
      attachments: n.attachments.map((a) => ({ id: a.id, name: a.name, contentType: a.contentType, size: a.size })),
      // Older notes kept their links in `files`.
      links: [...new Set([...n.links, ...n.files])],
    })),
    events: events.map((e) => {
      // `sendClientMarks` marks a request that went by itself with the word "auto" (sendForgottenMarks).
      const auto = e.kind === "adjust_requested" && e.text === "auto";
      return {
        id: e.id,
        kind: e.kind,
        version: e.version,
        by: e.by,
        text: auto ? null : e.text,
        auto,
        at: e.at.toISOString(),
      };
    }),
  };
}

/** A voice note (`fileId` "voice") or a print the client sent on a post, for the workspace's members. Never a draft. */
export async function teamNoteFile(
  deps: { db: Database; blobs: BlobStore },
  orgId: string,
  noteId: string,
  fileId: string,
) {
  if (!/^[0-9a-f-]{36}$/i.test(noteId)) return null;
  const [note] = await deps.db
    .select({ voice: portalPostNotes.voice, attachments: portalPostNotes.attachments })
    .from(portalPostNotes)
    .where(and(eq(portalPostNotes.orgId, orgId), eq(portalPostNotes.id, noteId), eq(portalPostNotes.draft, false)));
  if (!note) return null;
  const file =
    fileId === "voice" && note.voice
      ? { key: note.voice.key, contentType: note.voice.contentType, name: "voice" }
      : note.attachments.find((a) => a.id === fileId);
  if (!file) return null;
  const object = await deps.blobs.get(file.key);
  if (!object) return null;
  return { name: file.name, contentType: file.contentType, body: object.body };
}
