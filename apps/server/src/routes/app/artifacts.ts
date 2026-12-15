import { createRoute, z } from "@hono/zod-openapi";
import { and, eq, schema } from "@talos/db";
import {
  ARTIFACT_LIMITS,
  ARTIFACT_PAGE_MAX,
  type ArtifactDeps,
  type ArtifactView,
  addFileVersion,
  artifactDownload,
  artifactFile,
  artifactFileRange,
  artifactPicture,
  artifactsMadeByDay,
  artifactThumbnail,
  attachmentDisposition,
  countArtifacts,
  countByFolder,
  createArtifact,
  createFileArtifact,
  deleteArtifact,
  FILE_BATCH_MAX,
  fileArtifacts,
  getArtifact,
  keepBlock,
  knownTimeZone,
  listArtifacts,
  listArtifactVersions,
  listDeletedArtifacts,
  purgeArtifactNow,
  requireLiveFile,
  restoreArtifact,
  setDraft,
  setFileSharing,
  updateArtifact,
  withPersonFacts,
} from "@talos/engine/artifacts";
import {
  BLOCK_STATE_KEYS,
  DRAW_OPTIONS,
  drawBlock,
  editBlockDiagram,
  expandBlockDiagram,
  getBlockState,
  setBlockState,
  simulateBlockDiagram,
} from "@talos/engine/block-state";
import { answerChoices, BLOCK_REPLY_CHARS, getChoices, getPoll, replyToBlock, votePoll } from "@talos/engine/blocks";
import {
  activateDiagramFlow,
  currentDiagramFlowProposal,
  proposeDiagramFlow,
} from "@talos/engine/diagram-flow-proposals";
import { createFolder, deleteFolder, listFolders, updateFolder } from "@talos/engine/drive-folders";
import { ValidationError } from "@talos/engine/errors";
import { openFileConversation } from "@talos/engine/live/conversation";
import { generationOfArtifact } from "@talos/engine/media-generation";
import { MAX_MESSAGE_LENGTH } from "@talos/engine/messages";
import { pressBlockButton } from "@talos/engine/push-actions";
import { requireVideoReview } from "@talos/engine/video-reviews";
import type { Context } from "hono";
import { rangedResponse } from "../../http/byte-range";
import { apiError, errorResponse } from "../../http/errors";
import { BadUpload, readStreamedUpload, type StreamedUpload, UploadTooLarge } from "../../http/multipart-stream";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  hookConfig,
  json,
  MULTIPART_SLACK_BYTES,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";
import { exportLive, exportsLive } from "./live-engine";

const tags = ["Drive"];
const DiagramInput = z.strictObject({
  version: z.number().int().min(1),
  rev: z.number().int().min(0),
  name: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/),
  nodes: z
    .array(
      z.strictObject({
        id: z.string().max(24),
        op: z.string().max(40),
        minimum: z.number().int().min(1).max(100_000).optional(),
      }),
    )
    .min(1)
    .max(12),
  branches: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,23}$/), z.boolean()),
  sample: z.strictObject({
    sku: z.string().max(32),
    quantity: z.number().int().min(1).max(100_000),
    stock: z.record(z.string().max(32), z.number().int().min(0).max(100_000)),
  }),
});
const Kind = z.enum([
  "document",
  "table",
  "diff",
  "html",
  "diagram",
  "file",
  "block",
  "poll",
  "choices",
  "spreadsheet",
  "slides",
  "canvas",
]);
const Author = z.object({ type: z.enum(["agent", "person"]), id: z.string() });

/** A comma-separated list in a query string, each item read by `item` (at most 50). */
const csv = <T>(description: string, item: z.ZodType<T, string>) =>
  z
    .string()
    .max(4000)
    .optional()
    .transform((v) =>
      v
        ?.split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    )
    .pipe(z.array(item).max(50).optional())
    .openapi({ description, type: "string" });
const AuthorKey = z
  .string()
  .regex(/^(agent|person):[\w-]{1,100}$/)
  .transform((v) => {
    const [type, id] = v.split(":") as ["agent" | "person", string];
    return { type, id };
  });

/** What people send as a file's content; the document stays first (`Content` returns it as a live file's). */
const textContents = [
  z.object({ kind: z.literal("document"), markdown: z.string() }),
  z.object({ kind: z.literal("table"), columns: z.array(z.string()), rows: z.array(z.array(z.string())) }),
  z.object({ kind: z.literal("diff"), files: z.array(z.object({ path: z.string(), patch: z.string() })) }),
  z.object({ kind: z.literal("diagram"), mermaid: z.string() }),
  z.object({ kind: z.literal("html"), html: z.string() }),
] as const;

/** What people send to create or edit: never a `file` (those are uploads). */
const ContentInput = z.discriminatedUnion("kind", [...textContents]).openapi("ArtifactContentInput");

const FileContent = z
  .object({
    kind: z.literal("file"),
    name: z.string().openapi({ description: "Original file name." }),
    contentType: z.string(),
    size: z.number().openapi({ description: "Bytes." }),
    sha256: z.string(),
    text: z.string().optional().openapi({ description: "Small UTF-8 text files only (≤ 40k characters)." }),
    width: z.number().int().optional().openapi({ description: "A picture's width in pixels, when known." }),
    height: z.number().int().optional().openapi({ description: "A picture's height in pixels, when known." }),
  })
  .openapi("ArtifactFileContent", {
    description: "An uploaded file as is: metadata only; the bytes come from the download link.",
  });

/** A live file's preview (`@talos/live`'s, typed there): what the apps draw on its card. */
function livePreview(what: string) {
  return z.any().openapi({ type: "object", description: `What its card draws: ${what}.` });
}

const Content = z
  .discriminatedUnion("kind", [
    // A document is a live file (ADR 0200): its card's preview, and its Markdown for the apps that show it read-only.
    z.object({
      kind: z.literal("document"),
      markdown: z.string(),
      preview: livePreview("its first blocks, how many it has and where it came from"),
    }),
    ...textContents.slice(1),
    FileContent,
    z.object({
      kind: z.literal("block"),
      // Checked by the engine (`parseBlockSpec`); typed loosely here, since the spec's own type nests too deep for zod.
      spec: z.any().optional().openapi({
        type: "object",
        description: "The block's parts, data and formulas, drawn by the apps (ADR 0113). Either this or html.",
      }),
      html: z
        .string()
        .optional()
        .openapi({ description: "The agent's own page, which runs only when a person opens it. Either this or spec." }),
      subtitle: z.string().optional(),
    }),
    z.object({
      kind: z.literal("poll"),
      question: z.string(),
      options: z.array(z.string()),
      multiple: z.boolean(),
    }),
    z.object({
      kind: z.literal("choices"),
      questions: z.array(
        z.object({
          question: z.string(),
          options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
        }),
      ),
    }),
    // Live files (ADR 0196 §7): a small preview for cards and the Drive, never the whole document (`…/live`).
    z.object({ kind: z.literal("spreadsheet"), preview: livePreview("the top-left cells of its first sheet") }),
    z.object({ kind: z.literal("slides"), preview: livePreview("its theme, how many slides and the first one") }),
    z.object({ kind: z.literal("canvas"), preview: livePreview("its bounds and its first shapes") }),
  ])
  .openapi("ArtifactContent");

/**
 * A file upload (multipart): any type, at most 2 GB (ADR 0025). Described here, read by the route itself as it
 * arrives (`readStreamedUpload`): a plain schema, so no validator holds the whole form in memory first.
 */
const multipart = (fields: Record<string, { type: "string"; format?: string; description?: string }>) => ({
  required: true,
  content: {
    "multipart/form-data": {
      schema: {
        type: "object" as const,
        required: ["file"],
        properties: {
          file: { type: "string" as const, format: "binary", description: "The file (any type, ≤ 2 GB)." },
          ...fields,
        },
      },
    },
  },
});

const Audience = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("workspace") }),
    z.object({
      kind: z.literal("channel"),
      name: z.string(),
      private: z.boolean(),
      outside: z.literal(true).optional().openapi({
        description: "I don't read the channel: the file was shared with me (ADR 0157), so it can't be opened.",
      }),
    }),
    z.object({
      kind: z.literal("dm"),
      with: Author.nullable().openapi({ description: "The other participant." }),
      gone: z.literal(true).optional().openapi({
        description: "The other side is an archived agent or a person who left: the DM can't be opened.",
      }),
      between: z.array(Author).optional().openapi({
        description: "I'm not in the DM, the file was shared with me (ADR 0157): its sides, and no `with`.",
      }),
    }),
  ])
  .openapi("ArtifactAudience", { description: "Who can see the file, from the conversation it came from." });

const Sharing = z
  .object({
    mode: z.enum(["conversation", "people", "everyone"]),
    userIds: z.array(z.string()).max(200),
    roleIds: z.array(z.string()).max(200),
  })
  .openapi("ArtifactSharing", {
    description:
      "Who sees it on top of its conversation (ADR 0157): nobody more, the people and roles listed (and administrators), or the whole workspace. A file of the Drive itself lives with its maker: `conversation` is its maker alone (and administrators).",
  });

/** Where a live file's conversation lives (ADR 0199): the chat's routes read and post to this thread. */
const FileConversationRef = z
  .object({
    channelId: z.uuid().openapi({ description: "The conversation's own channel (kind `file`): the chat's routes." }),
    rootId: z.uuid().openapi({ description: "The thread's root: replies go to it (`threadId`)." }),
  })
  .openapi("FileConversationRef");

const FileConversation = FileConversationRef.extend({
  count: z.number().int().openapi({ description: "Messages in it." }),
  lastAt: z.string().nullable(),
  participants: z.array(Author).openapi({ description: "The first ones to write, oldest first (at most 5)." }),
  working: z.boolean().openapi({ description: "An agent's turn is live in it." }),
}).openapi("FileConversation");

export const Artifact = z
  .object({
    id: z.uuid(),
    kind: Kind,
    title: z.string(),
    version: z.number(),
    channelId: z.uuid().nullable(),
    threadId: z.uuid().nullable(),
    createdBy: Author,
    updatedBy: Author,
    createdAt: z.string(),
    updatedAt: z.string(),
    canEdit: z.boolean(),
    untrusted: z.boolean().openapi({
      description:
        "HTML and files: never rendered on the app's origin (sandboxed iframe on another origin, or download).",
    }),
    inDrive: z.boolean().openapi({ description: "False for a block or a poll, which live in their conversation." }),
    canDelete: z.boolean().openapi({ description: "I may move it to the trash (and restore it)." }),
    audience: Audience,
    sharing: Sharing,
    canShare: z.boolean().openapi({
      description:
        "I may change its sharing: it lives in a conversation not everyone reads, and I read it there; or it is a file of the Drive itself, and I made it or I'm an administrator.",
    }),
    conversation: FileConversation.nullable().optional().openapi({
      description:
        "A live file's conversation (ADR 0199), once someone opened or wrote in it; null until then and for other kinds.",
    }),
    folderId: z.uuid().nullable().openapi({ description: "Its Drive folder; null: the top of the Drive." }),
    expiresAt: z.string().nullable().openapi({
      description: "A draft: it goes to the trash on its own at this time unless a new version comes first.",
    }),
  })
  .openapi("Artifact");

const DriveFolder = z
  .object({
    id: z.uuid(),
    parentId: z.uuid().nullable(),
    name: z.string(),
    createdBy: Author,
    createdAt: z.string(),
    updatedAt: z.string(),
    files: z.number().int().openapi({ description: "Files I see in it, not counting its folders'." }),
  })
  .openapi("DriveFolder", { description: "A folder of the Drive (docs/adr/doug-0036-drive-folders.md)." });
const FolderParams = OrgParams.extend({ folderId: z.uuid() });

export const Poll = z
  .object({
    id: z.string(),
    closesAt: z.string(),
    closedAt: z.string().nullable(),
    people: z.number().openapi({ description: "How many people can answer." }),
    votes: z.array(z.object({ userId: z.string(), option: z.number() })),
  })
  .openapi("Poll");

export const BlockState = z
  .object({
    id: z.string(),
    version: z.number(),
    state: z.record(z.string(), z.unknown()),
    changes: z.record(
      z.string(),
      z.object({
        by: z.string(),
        name: z.string(),
        at: z.string(),
        drawn: z.number().optional().openapi({ description: "Drawn by the server among this many options." }),
      }),
    ),
    rev: z.number().openapi({ description: "Goes up on every change: keep the newest." }),
  })
  .openapi("BlockState");

export const Choices = z
  .object({
    id: z.string(),
    answer: z
      .object({
        userId: z.string(),
        picks: z.array(z.number()).openapi({
          description:
            "The option picked for each question, in order. One past the question's last option: a written answer (`others`).",
        }),
        messageId: z.string().nullable(),
        at: z.string(),
        others: z
          .array(z.string().nullable())
          .optional()
          .openapi({ description: "What was written for each question answered in words (null for a picked option)." }),
      })
      .nullable(),
  })
  .openapi("Choices");

/** The generation a picture or a video came from (ADR doug-0011): its id, model and how it was asked. */
const MediaGenerationFact = z
  .object({
    id: z.uuid(),
    kind: z.enum(["image", "video"]),
    model: z.string(),
    prompt: z.string(),
    quality: z.string().nullable(),
    aspect: z.string().nullable(),
    seconds: z.number().nullable(),
    credits: z.number(),
    agentId: z.uuid().nullable(),
    createdAt: z.string(),
  })
  .openapi("MediaGenerationFact");

export const ArtifactDetail = Artifact.extend({
  generation: MediaGenerationFact.nullable().optional().openapi({
    description: "The media generation that made this file, when one did.",
  }),
  shownVersion: z.number(),
  content: Content,
  versioned: z.boolean().openapi({
    description: "It keeps versions (a history, new versions): false for a snapshot such as a screenshot.",
  }),
}).openapi("ArtifactDetail");

const ArtifactParams = OrgParams.extend({ artifactId: z.uuid() });
const VersionQuery = z.object({ version: z.coerce.number().int().min(1).optional() });

/**
 * What a download may be turned into: a table's CSV, a diff's patch, a document's PDF, Word or Markdown file (ADR
 * 0200), and a live file's Office file, CSV, PDF or (a canvas) JSON (ADR 0198).
 */
const FILE_FORMATS = ["csv", "patch", "pdf", "docx", "xlsx", "pptx", "json", "md"] as const;
/** What a live file downloads as when no format is asked: what other apps open (ADR 0198); a canvas, its JSON. */
const LIVE_DOWNLOAD: Partial<Record<string, "xlsx" | "pptx">> = { spreadsheet: "xlsx", slides: "pptx" };
/** What `exportLive` writes of a live file as it stands now (ADR 0198). */
const LIVE_EXPORTS = ["xlsx", "csv", "pptx", "pdf"] as const;

/**
 * The Drive: files people and agents make (documents, tables, diffs, HTML
 * pages, diagrams, uploaded files), visible like the channel they came
 * from. Content lives in the org's storage; downloads are short-lived
 * signed links.
 */
export function artifactRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  /**
   * An upload read as it arrives (`readStreamedUpload`): the file goes to disk, counted and hashed, so up to
   * `ARTIFACT_LIMITS.fileBytes` never sits whole in memory, and a request that states no length is held to the same
   * size. `use` gets its fields and file; the file on disk goes once it returns, stored or refused.
   */
  const withUpload = async <R>(
    c: Context,
    use: (fields: Record<string, string>, file: NonNullable<StreamedUpload["file"]>) => Promise<R>,
  ) => {
    const maxMb = ARTIFACT_LIMITS.fileBytes / 1024 / 1024;
    let upload: StreamedUpload;
    try {
      upload = await readStreamedUpload(c.req.raw, {
        maxFileBytes: ARTIFACT_LIMITS.fileBytes,
        fieldBytes: MULTIPART_SLACK_BYTES,
      });
    } catch (error) {
      if (error instanceof UploadTooLarge) {
        return apiError(c, 413, "artifact.file_too_large", `The file is too large (max ${maxMb} MB)`, { maxMb });
      }
      if (error instanceof BadUpload) throw new ValidationError(error.message, "artifact.file_required");
      throw error;
    }
    try {
      if (!upload.file) throw new ValidationError("send the file in the field file", "artifact.file_required");
      return await use(upload.fields, upload.file);
    } finally {
      await upload.discard();
    }
  };
  /** A short text field of an upload, checked like the schema says. */
  const field = (fields: Record<string, string>, name: string, max: number, uuid = false) => {
    const value = fields[name];
    if (value === undefined || value === "") return undefined;
    if (value.length > max || (uuid && !z.uuid().safeParse(value).success)) {
      throw new ValidationError(`${name} is not valid`);
    }
    return value;
  };
  const artifacts = (): ArtifactDeps => {
    const a = deps.extras?.artifacts;
    if (!a) throw new Error("artifacts are not configured on this server");
    return a;
  };
  const liveDeps = () => {
    const a = deps.extras?.liveDeps;
    if (!a) throw new Error("live files are not configured on this server");
    return a;
  };
  const person = (userId: string) => ({ type: "person" as const, userId });
  /** One file with what the viewer may do with it and who can see it. */
  const withFacts = async <T extends ArtifactView>(userId: string, orgId: string, a: T) => {
    const [out] = await withPersonFacts(db, userId, orgId, [a]);
    if (!out) throw new Error("withPersonFacts returned nothing for one file");
    return out;
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/artifacts",
      tags,
      security,
      summary: "Files you can see, newest update first",
      request: {
        params: OrgParams,
        query: z.object({
          q: z.string().max(200).optional(),
          kind: Kind.optional(),
          kinds: csv("Comma-separated kinds: any of them.", Kind),
          channelId: z.uuid().optional(),
          channelIds: csv("Comma-separated channel or DM ids: in any of them.", z.uuid()),
          authorType: z.enum(["agent", "person"]).optional(),
          authorId: z.string().optional(),
          /** With `authorType`/`authorId`: made or changed by them (any version), not only made. */
          changed: z.literal("1").optional(),
          authors: csv(
            "Comma-separated `agent:<id>` or `person:<id>`: made or last changed by any of them.",
            AuthorKey,
          ),
          who: z.enum(["agents", "people"]).optional().openapi({ description: "Made by an agent or by a person." }),
          folderId: z
            .union([z.uuid(), z.literal("root")])
            .optional()
            .openapi({ description: "In this Drive folder; `root`: in no folder. Absent: anywhere." }),
          deep: z
            .literal("1")
            .optional()
            .openapi({ description: "With `folderId`: also in the folders under it (with `root`: anywhere)." }),
          drafts: z.literal("1").optional().openapi({ description: "Only drafts." }),
          sort: z.enum(["recent", "name", "kind"]).optional(),
          cursor: z
            .string()
            .regex(/^\d{1,7}$/)
            .optional()
            .openapi({ description: "`nextCursor` of the page before." }),
          limit: z.coerce.number().int().min(1).max(ARTIFACT_PAGE_MAX).optional(),
        }),
      },
      responses: {
        200: json(
          z.object({
            artifacts: z.array(Artifact),
            nextCursor: z.string().nullable().openapi({ description: "Where the next page starts; null at the end." }),
            counts: z
              .record(z.string(), z.number().int())
              .optional()
              .openapi({ description: "First page only: how many files per kind for these filters, kinds left out." }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const userId = c.get("user").id;
      const query = c.req.valid("query");
      const author = query.authorType && query.authorId ? { type: query.authorType, id: query.authorId } : undefined;
      const filters = {
        q: query.q,
        kind: query.kind,
        kinds: query.kinds,
        channelId: query.channelId,
        channelIds: query.channelIds,
        authors: query.authors,
        who: query.who,
        ...(query.changed ? { changedBy: author } : { author }),
        ...(query.folderId
          ? { folder: { id: query.folderId === "root" ? null : query.folderId, deep: query.deep === "1" } }
          : {}),
        drafts: query.drafts === "1",
      };
      const limit = query.limit ?? 100;
      const offset = Number(query.cursor ?? 0);
      const rows = await listArtifacts(db, person(userId), orgId, {
        ...filters,
        sort: query.sort,
        limit: limit + 1,
        offset,
      });
      const page = rows.slice(0, limit);
      return c.json(
        {
          artifacts: await withPersonFacts(db, userId, orgId, page),
          nextCursor: rows.length > limit ? String(offset + limit) : null,
          ...(query.cursor ? {} : { counts: await countArtifacts(db, person(userId), orgId, filters) }),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/artifacts/week",
      tags,
      security,
      summary: "How many files you see were made on each of the last seven days, in your time zone",
      request: {
        params: OrgParams,
        query: z.object({
          who: z.enum(["agents", "people"]).optional().openapi({ description: "Made by an agent or by a person." }),
          tz: z.string().max(64).openapi({
            description:
              "The person's IANA time zone (`America/Sao_Paulo`, `EST5EDT`, `Japan`): whose days are counted. A name Postgres knows, never an offset like `+05:30`.",
          }),
        }),
      },
      responses: {
        200: json(
          z.object({
            days: z.array(z.number().int()).openapi({ description: "Seven counts, oldest day first and today last." }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { who, tz } = c.req.valid("query");
      if (!(await knownTimeZone(db, tz)))
        throw new ValidationError("an IANA time zone name, never an offset", "artifact.time_zone");
      const days = await artifactsMadeByDay(db, person(c.get("user").id), orgId, { who, timeZone: tz });
      return c.json({ days }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts",
      tags,
      security,
      summary: "Create a file (in the Drive, or in a channel you belong to)",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            title: z.string().min(1).max(200),
            channelId: z.uuid().nullable().optional(),
            content: ContentInput,
          }),
        ),
      },
      responses: { 201: json(ArtifactDetail, "Created"), ...errors },
    }),
    async (c) => {
      const userId = c.get("user").id;
      const { orgId } = c.req.valid("param");
      const created = await createArtifact(artifacts(), person(userId), orgId, c.req.valid("json"));
      return c.json(await withFacts(userId, orgId, created), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/files",
      tags,
      security,
      summary: "Upload a file as is (any type, ≤ 2 GB) to the Drive, or to a channel you belong to",
      request: {
        params: OrgParams,
        body: multipart({
          title: { type: "string", description: "Default: the file name (at most 200 characters)." },
          channelId: { type: "string", format: "uuid" },
          threadId: { type: "string", format: "uuid" },
          reviewId: {
            type: "string",
            format: "uuid",
            description:
              "A note's attachment: the file goes to that review's conversation, which every member may add to (docs/adr/doug-0014-review-for-everyone.md); `channelId` and `threadId` are ignored.",
          },
        }),
      },
      responses: { 201: json(ArtifactDetail, "Created"), 413: errorResponse("The file is too large"), ...errors },
    }),
    async (c) => {
      const userId = c.get("user").id;
      const { orgId } = c.req.valid("param");
      return withUpload(c, async (fields, file) => {
        const reviewId = field(fields, "reviewId", 36, true);
        const review = reviewId ? await requireVideoReview(artifacts().db, userId, orgId, reviewId) : null;
        const created = await createFileArtifact(artifacts(), person(userId), orgId, {
          name: file.name,
          contentType: file.contentType,
          spooled: file,
          title: field(fields, "title", 200)?.trim() || file.name,
          ...(review
            ? { channelId: review.channelId, threadId: review.threadId, placed: true }
            : {
                channelId: field(fields, "channelId", 36, true) ?? null,
                threadId: field(fields, "threadId", 36, true) ?? null,
              }),
        });
        return c.json(await withFacts(userId, orgId, created), 201);
      });
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/files",
      tags,
      security,
      summary: "Upload a new version of a file (any type, ≤ 2 GB)",
      request: {
        params: ArtifactParams,
        body: multipart({ note: { type: "string", description: "At most 500 characters." } }),
      },
      responses: { 200: json(ArtifactDetail), 413: errorResponse("The file is too large"), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const userId = c.get("user").id;
      return withUpload(c, async (fields, file) => {
        const saved = await addFileVersion(artifacts(), person(userId), orgId, artifactId, {
          name: file.name,
          contentType: file.contentType,
          spooled: file,
          note: field(fields, "note", 500) ?? null,
        });
        return c.json(await withFacts(userId, orgId, saved), 200);
      });
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/artifacts/{artifactId}",
      tags,
      security,
      summary: "A file at a version (default: latest), with content",
      request: { params: ArtifactParams, query: VersionQuery },
      responses: { 200: json(ArtifactDetail), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const { version } = c.req.valid("query");
      const userId = c.get("user").id;
      const found = await withFacts(
        userId,
        orgId,
        await getArtifact(artifacts(), person(userId), orgId, artifactId, version),
      );
      const generation = found.content.kind === "file" ? await generationOfArtifact(db, orgId, artifactId) : null;
      return c.json({ ...found, ...(generation ? { generation } : {}) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/conversation",
      tags,
      security,
      summary:
        "Open a live file's conversation (made on first use): its channel and thread root, for the chat's routes",
      description:
        "Whoever reads the file reads and writes there (ADR 0199). 404 for a file you don't read or in the trash, 400 `artifact.no_conversation` for a kind without one.",
      request: { params: ArtifactParams },
      responses: { 200: json(FileConversationRef), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(await openFileConversation(artifacts(), c.get("user").id, orgId, artifactId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/artifacts/{artifactId}/versions",
      tags,
      security,
      summary: "Versions, newest first, with who made each and why",
      request: { params: ArtifactParams },
      responses: {
        200: json(
          z.object({
            versions: z.array(
              z.object({ version: z.number(), author: Author, note: z.string().nullable(), createdAt: z.string() }),
            ),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const versions = await listArtifactVersions(artifacts(), person(c.get("user").id), orgId, artifactId);
      return c.json({ versions }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/versions",
      tags,
      security,
      summary: "Save a new version (documents and tables; files: upload to …/files); a stale baseVersion is 409",
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            content: ContentInput,
            note: z.string().max(500).nullable().optional(),
            baseVersion: z.number().int().min(1),
            title: z.string().min(1).max(200).optional(),
          }),
        ),
      },
      responses: { 200: json(ArtifactDetail), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const userId = c.get("user").id;
      const saved = await updateArtifact(artifacts(), person(userId), orgId, artifactId, c.req.valid("json"));
      return c.json(await withFacts(userId, orgId, saved), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/artifacts/{artifactId}/download",
      tags,
      security,
      summary: "A short-lived download link (signed by the bucket, or served by us)",
      request: { params: ArtifactParams, query: VersionQuery },
      responses: { 200: json(z.object({ url: z.string(), expiresAt: z.string() })), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const { version } = c.req.valid("query");
      return c.json(await artifactDownload(artifacts(), c.get("user").id, orgId, artifactId, version), 200);
    },
  );

  /**
   * A live file (ADR 0196) as it stands now, as an Office file, a CSV or a PDF (`exportLive`, ADR 0198): the format
   * asked, else its kind's own. Null for any other file, a canvas's own JSON and a version, which `artifactFile`
   * writes (as it does every export where the engine writes none itself). Who doesn't read the file gets "not found"
   * here too.
   */
  const liveExport = async (userId: string, orgId: string, artifactId: string, asked: string | undefined) => {
    if (asked === "patch" || asked === "docx" || asked === "json" || !exportsLive()) return null;
    if (!z.uuid().safeParse(orgId).success || !z.uuid().safeParse(artifactId).success) return null;
    const [row] = await db
      .select({ kind: schema.artifacts.kind })
      .from(schema.artifacts)
      .where(and(eq(schema.artifacts.id, artifactId), eq(schema.artifacts.orgId, orgId)));
    const kind = row?.kind as string | undefined;
    if (kind !== "spreadsheet" && kind !== "slides" && kind !== "canvas") return null;
    const format = LIVE_EXPORTS.find((f) => f === asked) ?? LIVE_DOWNLOAD[kind];
    if (!format) return null;
    await requireLiveFile(artifacts(), person(userId), orgId, artifactId);
    return exportLive(liveDeps(), userId, orgId, artifactId, format);
  };

  // The bytes, always as an attachment (HTML and uploaded files are never rendered on our origin). A live file
  // downloads as an Office file, a CSV or a PDF of how it stands now (ADR 0198).
  app.get("/organizations/:orgId/artifacts/:artifactId/file", async (c) => {
    const version = c.req.query("version");
    const asked = FILE_FORMATS.find((f) => f === c.req.query("format"));
    const userId = c.get("user").id;
    const orgId = c.req.param("orgId");
    const artifactId = c.req.param("artifactId");
    const exported = version ? null : await liveExport(userId, orgId, artifactId, asked);
    const headers = (contentType: string, filename: string) => ({
      "content-type": contentType,
      "content-disposition": attachmentDisposition(filename),
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      // no-transform: no proxy rewrites the bytes (Cloudflare's email obfuscation edits text/html).
      "cache-control": "private, no-store, no-transform",
      "accept-ranges": "bytes",
    });
    // An uploaded file's part (a video playing): only those bytes from the store, never the whole file each time.
    const range = c.req.header("range");
    const part =
      exported || asked
        ? null
        : await artifactFileRange(
            artifacts(),
            userId,
            orgId,
            artifactId,
            { version: version ? Number(version) : undefined },
            range,
          );
    if (part && "bad" in part) {
      return new Response(null, {
        status: 416,
        headers: { "accept-ranges": "bytes", "content-range": `bytes */${part.size}` },
      });
    }
    if (part && "stream" in part) {
      const shown = headers(part.contentType, part.filename);
      if (!part.part) {
        return new Response(part.stream, { headers: { ...shown, "content-length": String(part.size) } });
      }
      const { start, end } = part.part;
      return new Response(part.stream, {
        status: 206,
        headers: {
          ...shown,
          "content-length": String(end - start + 1),
          "content-range": `bytes ${start}-${end}/${part.size}`,
        },
      });
    }
    if (part) {
      return new Response(part.body as Uint8Array<ArrayBuffer>, {
        status: 206,
        headers: {
          ...headers(part.contentType, part.filename),
          "content-length": String(part.body.length),
          "content-range": `bytes ${part.part.start}-${part.part.start + part.body.length - 1}/${part.size}`,
        },
      });
    }
    const file =
      exported ??
      (await artifactFile(artifacts(), userId, orgId, artifactId, {
        version: version ? Number(version) : undefined,
        format: asked,
      }));
    // In parts when asked (a video starts at once and jumps without the whole file first).
    return rangedResponse(file.body, c.req.header("range"), {
      "content-type": file.contentType,
      "content-disposition": attachmentDisposition(file.filename),
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
      // no-transform: no proxy rewrites the bytes (Cloudflare's email obfuscation edits text/html).
      "cache-control": "private, no-store, no-transform",
    });
  });

  // An uploaded picture's light copy (a WebP at most 640 px for a tile, 2048 px for the viewer): a version never
  // changes, so the browser keeps it. Shown in an <img>: its own type, never sniffed, never a page.
  app.get("/organizations/:orgId/artifacts/:artifactId/picture", async (c) => {
    const version = Number(c.req.query("version")) || undefined;
    // A list's thumbnail (`thumb`, a decision row's 52-point square at 3x): a picture's copy or a video's first frame,
    // the latest version, kept a while; 404 when the file has neither, and the app keeps its icon.
    // `poster`: the same at a tile's size, a video's first frame shown before it plays (the phone's tasks and chats).
    const asked = c.req.query("size");
    if (asked === "thumb" || asked === "poster") {
      const thumb = await artifactThumbnail(
        artifacts(),
        c.get("user").id,
        c.req.param("orgId"),
        c.req.param("artifactId"),
        asked === "poster" ? "tile" : "thumb",
      );
      if (!thumb) return apiError(c, 404, "artifact.no_thumbnail", "This file has no picture to show");
      return new Response(thumb.body, {
        headers: {
          "content-type": thumb.contentType,
          "x-content-type-options": "nosniff",
          "content-security-policy": "sandbox",
          "cache-control": "private, max-age=300",
        },
      });
    }
    const size = c.req.query("size") === "view" ? "view" : "tile";
    const picture = await artifactPicture(
      artifacts(),
      c.get("user").id,
      c.req.param("orgId"),
      c.req.param("artifactId"),
      {
        version,
        size,
      },
    );
    return new Response(picture.body, {
      headers: {
        "content-type": picture.contentType,
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox",
        "cache-control": version ? "private, max-age=31536000, immutable" : "private, no-cache",
      },
    });
  });

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/artifacts/{artifactId}/sharing",
      tags,
      security,
      summary:
        "Who sees a file on top of its conversation (Compartilhar); whoever reads it there may change it, a Drive file's maker and administrators",
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            mode: z.enum(["conversation", "people", "everyone"]),
            userIds: z.array(z.string()).max(200).optional(),
            roleIds: z.array(z.string()).max(200).optional(),
          }),
        ),
      },
      responses: { 200: json(Artifact), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const userId = c.get("user").id;
      const saved = await setFileSharing(artifacts(), userId, orgId, artifactId, c.req.valid("json"));
      return c.json(await withFacts(userId, orgId, saved), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/keep",
      tags,
      security,
      summary: "Keep a block in the Drive (it lives only in its conversation until then)",
      request: { params: ArtifactParams },
      responses: { 200: json(Artifact), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const userId = c.get("user").id;
      return c.json(await withFacts(userId, orgId, await keepBlock(artifacts(), userId, orgId, artifactId)), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/reply",
      tags,
      security,
      summary: "Send a block's answer to the agent that made it, as the person's own message",
      description: "The apps show this exact text beside the button, outside the block, before it goes.",
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            text: z.string().min(1).max(BLOCK_REPLY_CHARS),
            clientId: z.string().max(64).nullable().optional(),
          }),
        ),
      },
      responses: {
        201: json(z.object({ id: z.string() })),
        ...errors,
        429: errorResponse("Too many messages (`rate_limited`)"),
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      const limit = await deps.adapters.rateLimiter.consume(`post:${user.id}`, { limit: 30, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      const message = await replyToBlock(
        {
          ...artifacts(),
          pubsub: deps.adapters.pubsub,
          judge: deps.extras?.context?.judge,
        },
        user.id,
        orgId,
        artifactId,
        c.req.valid("json"),
      );
      deps.wakeWorkers?.();
      return c.json({ id: message.id }, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/blocks/{artifactId}/press",
      tags,
      security,
      summary: "Press a live block's button away from the block (a notification's button)",
      description:
        "Runs the button as it shows now, as the person, through the same calls a tap in the block makes: its values, its draw, its message to the agent (docs/adr/doug-0021-lock-screen.md). `clientId` keeps a press that arrives twice from sending twice. A button with a server action (`act`) is refused here: it runs at `…/blocks/{artifactId}/acts/{act}`.",
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            version: z.number().int().min(1),
            key: z.string().min(1).max(64),
            clientId: z.string().max(64).nullable().optional(),
          }),
        ),
      },
      responses: {
        200: json(z.object({ messageId: z.string().nullable(), changed: z.boolean() })),
        ...errors,
        429: errorResponse("Too many presses (`rate_limited`)"),
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      const limit = await deps.adapters.rateLimiter.consume(`post:${user.id}`, { limit: 30, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      const press = await pressBlockButton(
        {
          ...artifacts(),
          pubsub: deps.adapters.pubsub,
          judge: deps.extras?.context?.judge,
        },
        user.id,
        orgId,
        artifactId,
        c.req.valid("json"),
      );
      if (press.messageId) deps.wakeWorkers?.();
      return c.json(press, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/blocks/{artifactId}/state",
      tags,
      security,
      summary: "What a live block shows, the same for everyone in its conversation (ADR 0113)",
      request: { params: ArtifactParams, query: z.object({ version: z.coerce.number().int().min(1) }) },
      responses: { 200: json(BlockState), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const { version } = c.req.valid("query");
      return c.json(await getBlockState(artifacts(), c.get("user").id, orgId, artifactId, version), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/blocks/{artifactId}/state",
      tags,
      security,
      summary: "Set values in a live block, for everyone who sees it",
      description: "Merged into the block's state; everyone in the conversation gets `block.state`.",
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            version: z.number().int().min(1),
            expectedRev: z.number().int().min(0).optional(),
            clientRequestId: z.string().uuid().optional(),
            values: z.record(z.string().max(64), z.unknown()).refine((v) => Object.keys(v).length <= BLOCK_STATE_KEYS),
          }),
        ),
      },
      responses: { 200: json(BlockState), ...errors, 429: errorResponse("Too many changes (`rate_limited`)") },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      const limit = await deps.adapters.rateLimiter.consume(`block:${user.id}`, { limit: 60, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      return c.json(await setBlockState(artifacts(), user.id, orgId, artifactId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/blocks/{artifactId}/diagram",
      tags,
      security,
      summary: "Edit a compact diagram or open its collaborative canvas",
      request: {
        params: ArtifactParams,
        body: body(
          z
            .object({
              version: z.number().int().min(1),
              name: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/),
              change: z
                .discriminatedUnion("type", [
                  z.object({
                    type: z.literal("node"),
                    id: z.string().max(24),
                    expected: z.number().int().min(0),
                    x: z.number().min(0).max(100).optional(),
                    y: z.number().min(0).max(100).optional(),
                    label: z.string().trim().min(1).max(80).optional(),
                    remove: z.literal(true).optional(),
                  }),
                  z.object({
                    type: z.literal("edge"),
                    id: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/),
                    expected: z.number().int().min(0),
                    from: z.string().max(24).optional(),
                    to: z.string().max(24).optional(),
                    label: z.string().trim().min(1).max(80).optional(),
                    remove: z.literal(true).optional(),
                  }),
                ])
                .optional(),
            })
            .strict(),
        ),
      },
      responses: {
        200: json(z.object({ block: BlockState, canvasId: z.uuid().optional() }), "Updated"),
        429: errorResponse("Too many changes"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const { version, name, change } = c.req.valid("json");
      const userId = c.get("user").id;
      const limit = await deps.adapters.rateLimiter.consume(`block:${userId}`, { limit: 60, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      return c.json(
        change
          ? await editBlockDiagram(artifacts(), userId, orgId, artifactId, version, name, change)
          : await expandBlockDiagram(artifacts(), userId, orgId, artifactId, version, name),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/blocks/{artifactId}/diagram/simulation",
      tags,
      security,
      summary: "Simulate a compact diagram using synthetic data only",
      request: {
        params: ArtifactParams,
        body: body(DiagramInput),
      },
      responses: {
        200: json(
          z.object({
            mode: z.literal("simulation"),
            version: z.number(),
            rev: z.number(),
            input: z.object({ sku: z.string(), quantity: z.number() }),
            steps: z.array(
              z.object({ node: z.string(), operation: z.string(), cost: z.number(), branch: z.boolean().optional() }),
            ),
            drafts: z.array(z.object({ sku: z.string(), requested: z.number(), available: z.number() })),
            cost: z.number(),
            decisions: z.array(z.string()),
          }),
        ),
        429: errorResponse("Too many simulations"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const userId = c.get("user").id;
      const limit = await deps.adapters.rateLimiter.consume(`block:${userId}`, { limit: 60, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      return c.json(await simulateBlockDiagram(artifacts(), userId, orgId, artifactId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/blocks/{artifactId}/diagram/proposals",
      tags,
      security,
      summary: "Read the caller's saved proposal for this diagram revision",
      request: {
        params: ArtifactParams,
        query: DiagramInput.pick({ name: true }).extend({
          version: z.coerce.number().int().min(1),
          rev: z.coerce.number().int().min(0),
        }),
      },
      responses: {
        200: json(
          z.object({
            proposal: z
              .object({ id: z.uuid(), approvalId: z.uuid(), graphHash: z.string(), routineId: z.uuid().nullable() })
              .nullable(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const proposal = await currentDiagramFlowProposal(
        artifacts(),
        c.get("user").id,
        orgId,
        artifactId,
        c.req.valid("query"),
      );
      return c.json({ proposal }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/blocks/{artifactId}/diagram/proposals",
      tags,
      security,
      summary: "Freeze a diagram flow and request human approval",
      request: { params: ArtifactParams, body: body(DiagramInput.extend({ stockArtifactId: z.uuid() })) },
      responses: { 201: json(z.object({ id: z.uuid(), approvalId: z.uuid(), graphHash: z.string() })), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const p = await proposeDiagramFlow(artifacts(), c.get("user").id, orgId, artifactId, c.req.valid("json"));
      return c.json({ id: p.id, approvalId: p.approvalId, graphHash: p.graphHash }, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/blocks/{artifactId}/diagram/proposals/{proposalId}/activate",
      tags,
      security,
      summary: "Activate an approved diagram flow once",
      request: { params: ArtifactParams.extend({ proposalId: z.uuid() }) },
      responses: { 200: json(z.object({ routineId: z.uuid() })), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId, proposalId } = c.req.valid("param");
      return c.json(
        await activateDiagramFlow(
          { ...artifacts(), pubsub: deps.adapters.pubsub, hooks: hookConfig(deps.config) },
          c.get("user").id,
          orgId,
          artifactId,
          proposalId,
        ),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/blocks/{artifactId}/draw",
      tags,
      security,
      summary: "Draw one of the options at random for a live block, once, the same for everyone",
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            version: z.number().int().min(1),
            name: z.string().min(1).max(64),
            options: z
              .array(z.union([z.string().max(200), z.number()]))
              .min(2)
              .max(DRAW_OPTIONS),
          }),
        ),
      },
      responses: { 200: json(BlockState), ...errors, 429: errorResponse("Too many changes (`rate_limited`)") },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      const limit = await deps.adapters.rateLimiter.consume(`block:${user.id}`, { limit: 60, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      return c.json(await drawBlock(artifacts(), user.id, orgId, artifactId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/polls/{artifactId}",
      tags,
      security,
      summary: "A vote in a conversation: who marked what, and when it closes",
      request: { params: ArtifactParams },
      responses: { 200: json(Poll), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(await getPoll(artifacts(), c.get("user").id, orgId, artifactId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/polls/{artifactId}/vote",
      tags,
      security,
      summary: "Mark options in a vote, replacing your last choice (empty takes it back)",
      request: {
        params: ArtifactParams,
        body: body(z.object({ options: z.array(z.number().int().min(0)).max(8) })),
      },
      responses: { 200: json(Poll), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(await votePoll(artifacts(), c.get("user").id, orgId, artifactId, c.req.valid("json").options), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/choices/{artifactId}",
      tags,
      security,
      summary: "A choice card in a conversation: its answer, once someone picked (ADR 0124)",
      request: { params: ArtifactParams },
      responses: { 200: json(Choices), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(await getChoices(artifacts(), c.get("user").id, orgId, artifactId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/choices/{artifactId}/answer",
      tags,
      security,
      summary:
        "Answer a choice card: one option per question, or a written answer, sent to its agent as the person's own message",
      description:
        'Once: the first answer in wins (409 `choices.answered` after that). A question answered in words ("Outra resposta") takes the pick one past its last option and the text at its place in `others`.',
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            picks: z.array(z.number().int().min(0)).min(1).max(ARTIFACT_LIMITS.choiceQuestions),
            others: z
              .array(z.string().max(MAX_MESSAGE_LENGTH).nullable())
              .max(ARTIFACT_LIMITS.choiceQuestions)
              .nullable()
              .optional(),
            clientId: z.string().max(64).nullable().optional(),
          }),
        ),
      },
      responses: {
        200: json(z.object({ choices: Choices, messageId: z.string() })),
        ...errors,
        429: errorResponse("Too many messages (`rate_limited`)"),
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      const limit = await deps.adapters.rateLimiter.consume(`post:${user.id}`, { limit: 30, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      const out = await answerChoices(
        {
          ...artifacts(),
          pubsub: deps.adapters.pubsub,
          judge: deps.extras?.context?.judge,
        },
        user.id,
        orgId,
        artifactId,
        c.req.valid("json"),
      );
      deps.wakeWorkers?.();
      return c.json({ choices: out.choices, messageId: out.message.id }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/artifacts/{artifactId}",
      tags,
      security,
      summary:
        "Delete a file (who created it, who asked the agent, the agent's owner, or an admin). Restorable for 30 days",
      request: { params: ArtifactParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      await deleteArtifact(artifacts(), c.get("user").id, orgId, artifactId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/restore",
      tags,
      security,
      summary: "Restore a deleted file (within 30 days)",
      request: { params: ArtifactParams },
      responses: { 200: json(z.object({ id: z.uuid(), title: z.string() }).passthrough()), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(await restoreArtifact(artifacts(), c.get("user").id, orgId, artifactId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/artifacts-trash",
      tags,
      security,
      summary: "Lixeira: files deleted in the last 30 days that I may restore",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            files: z.array(
              z.object({
                id: z.uuid(),
                title: z.string(),
                kind: z.string(),
                channelId: z.uuid().nullable(),
                createdBy: z.object({ type: z.enum(["person", "agent"]), id: z.string() }),
                deletedAt: z.string(),
                purgeAt: z.string().openapi({ description: "When its contents go for good." }),
              }),
            ),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ files: await listDeletedArtifacts(db, c.get("user").id, orgId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/artifacts-trash/{artifactId}",
      tags,
      security,
      summary: "Delete a file in the trash for good, now (the same people who may restore it)",
      request: { params: ArtifactParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      await purgeArtifactNow(artifacts(), c.get("user").id, orgId, artifactId);
      return c.body(null, 204);
    },
  );

  // ── Folders and drafts (docs/adr/doug-0036-drive-folders.md) ─────────────────────────────────────────────────

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/drive-folders",
      tags,
      security,
      summary: "The Drive's folders, with how many files I see in each",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            folders: z.array(DriveFolder),
            loose: z.number().int().openapi({ description: "Files I see in no folder." }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const actor = person(c.get("user").id);
      const [folders, counts] = await Promise.all([listFolders(db, actor, orgId), countByFolder(db, actor, orgId)]);
      return c.json({ folders: folders.map((f) => ({ ...f, files: counts[f.id] ?? 0 })), loose: counts[""] ?? 0 }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/drive-folders",
      tags,
      security,
      summary: "Make a folder (needs upload_files)",
      request: {
        params: OrgParams,
        body: body(z.object({ name: z.string().min(1).max(200), parentId: z.uuid().nullable().optional() })),
      },
      responses: { 201: json(DriveFolder.omit({ files: true }), "Created"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await createFolder(artifacts(), person(c.get("user").id), orgId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/drive-folders/{folderId}",
      tags,
      security,
      summary: "Rename a folder or move it under another (null: the top)",
      request: {
        params: FolderParams,
        body: body(z.object({ name: z.string().min(1).max(200).optional(), parentId: z.uuid().nullable().optional() })),
      },
      responses: { 200: json(DriveFolder.omit({ files: true })), ...errors },
    }),
    async (c) => {
      const { orgId, folderId } = c.req.valid("param");
      return c.json(
        await updateFolder(artifacts(), person(c.get("user").id), orgId, folderId, c.req.valid("json")),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/drive-folders/{folderId}",
      tags,
      security,
      summary: "Remove a folder; what is in it goes up to its parent (no file is deleted)",
      request: { params: FolderParams },
      responses: {
        200: json(
          z.object({ files: z.number().int(), folders: z.number().int() }).openapi({ description: "What moved up." }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, folderId } = c.req.valid("param");
      return c.json(await deleteFolder(artifacts(), person(c.get("user").id), orgId, folderId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/drive/file",
      tags,
      security,
      summary: "File files in a folder (null: the top of the Drive); who sees them doesn't change",
      request: {
        params: OrgParams,
        body: body(z.object({ ids: z.array(z.uuid()).min(1).max(FILE_BATCH_MAX), folderId: z.uuid().nullable() })),
      },
      responses: { 200: json(z.object({ artifacts: z.array(Artifact) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const userId = c.get("user").id;
      const { ids, folderId } = c.req.valid("json");
      const moved = await fileArtifacts(artifacts(), person(userId), orgId, ids, folderId);
      return c.json({ artifacts: await withPersonFacts(db, userId, orgId, moved) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/artifacts/{artifactId}/draft",
      tags,
      security,
      summary: "Keep a draft: it no longer goes to the trash on its own",
      request: { params: ArtifactParams },
      responses: { 200: json(Artifact), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const userId = c.get("user").id;
      return c.json(
        await withFacts(userId, orgId, await setDraft(artifacts(), person(userId), orgId, artifactId, false)),
        200,
      );
    },
  );

  return app;
}
