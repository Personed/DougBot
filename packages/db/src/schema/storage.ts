import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "../sqlite-core";
import { agents } from "./agents";
import { users } from "./auth";
import { channels } from "./chat";
import { organizations } from "./tenancy";
import { routines } from "./work";

/**
 * Platform blob storage in Postgres: the fallback when the deployment has
 * neither a bucket (S3_*) nor a folder on disk (FILES_DIR). Keys start with
 * `orgs/{org_id}/` or `org-logos/{org_id}/` (the row carries that org and is
 * deleted with it) or `avatars/{user_id}/` (a person's photo, shown in every
 * org they are in, so org_id is null). Content is base64 (artifacts are
 * small; big files belong in a bucket).
 */
export const blobs = pgTable(
  "blobs",
  {
    key: text().primaryKey(),
    orgId: uuid().references(() => organizations.id, { onDelete: "cascade" }),
    contentType: text().notNull(),
    size: integer().notNull(),
    content: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId)],
);

/**
 * `s3` = the org's own S3-compatible bucket. `google_drive` and `onedrive` stay in the type unused: no native storage
 * there is planned, those services connect through Conectores (ADR 0107).
 */
export const storageKindEnum = pgEnum("storage_kind", ["s3", "google_drive", "onedrive"]);
/**
 * `tested`: passed the probe, waiting to be switched on; `failed`: the probe
 * failed; `active`: where new files go (one per org; none = platform storage);
 * `inactive`: replaced, still read for the files written to it.
 */
export const storageStatusEnum = pgEnum("storage_status", ["tested", "failed", "active", "inactive"]);

/**
 * An organization's own storage. Rows are never edited after the probe: new
 * settings are a new row, so every stored object keeps pointing at the
 * settings it was written with. The secret is envelope-encrypted like
 * provider keys and bound to (org_id, id); only hints come back.
 */
export const storageConfigs = pgTable(
  "storage_configs",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: storageKindEnum().notNull(),
    /** `s3`: `{ endpoint, region, bucket, prefix, pathStyle, accessKeyId }` (no secret). */
    options: jsonb().$type<Record<string, unknown>>().notNull(),
    secretCiphertext: text(),
    wrappedDataKey: text(),
    kekId: text(),
    accessKeyHint: text().notNull().default(""),
    secretHint: text().notNull().default(""),
    /** SHA-256 of the settings and keys, to match a save with the test that passed. */
    fingerprint: text().notNull(),
    status: storageStatusEnum().notNull(),
    lastError: text(),
    verifiedAt: timestamp({ withTimezone: true }),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index().on(t.orgId, t.status),
    uniqueIndex("storage_configs_one_active").on(t.orgId).where(sql`${t.status} = 'active'`),
  ],
);

export const storageMigrationStatusEnum = pgEnum("storage_migration_status", ["running", "failed", "done"]);

/**
 * Copying an org's existing objects to its current storage (admin-started
 * job `storage.migrate`). Resumable: objects already at the target are
 * skipped, and `cursor` remembers how far it got.
 */
export const storageMigrations = pgTable(
  "storage_migrations",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Target; null = platform storage. */
    toStorageConfigId: uuid(),
    status: storageMigrationStatusEnum().notNull().default("running"),
    copied: integer().notNull().default(0),
    total: integer().notNull().default(0),
    /** Last artifact version id copied (ids are time-ordered). */
    cursor: uuid(),
    error: text(),
    startedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.orgId, t.createdAt)],
);

/**
 * Who changed what (storage settings, artifacts…) and every tool call an
 * agent made that matters (`tool.call`, from the Tool Gateway). Append-only;
 * read by admins (`listAudit`). No foreign key to agents, runs or people: the
 * record outlives them.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** `person`, `agent` or `system`. */
    actorType: text().notNull(),
    actorId: text(),
    /** e.g. `storage.activated`, `artifact.version_created`, `tool.call`. */
    action: text().notNull(),
    targetType: text().notNull(),
    targetId: text(),
    details: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** An agent's: the run it happened in. */
    runId: uuid(),
    /** An agent's: the conversation it belongs to (a routine's: where it delivers). */
    channelId: uuid(),
    /** An agent's: the person behind the run (ADR 0053); null for a routine or nobody. */
    onBehalfOfUserId: text(),
    /** A tool call's: `done`, `failed`, `refused` or `pending` (waiting for a person). Null for the rest. */
    outcome: text().$type<AuditOutcome>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /**
     * The workspace's hash chain (docs/adr/doug-0152-auditable-ai-governance.md): its place from 1, the hash of the row
     * before it and its own (`audit-chain.ts`). Null only on rows written before the chain, until `chainBackfill`.
     * Made by the SQLite baseline.
     */
    seq: bigint({ mode: "number" }),
    prevHash: text(),
    hash: text(),
    /** The bulk operation it belongs to (`withAuditOperation`), folded into one line by the reader. */
    operationId: uuid(),
    /** What set the change off (`AuditCause`): a message, an approval, a routine, a run, a job, a sync or a request. */
    cause: jsonb().$type<AuditCause>(),
  },
  // The reader pages newest first by id (UUIDv7, so in time order): one index for the whole log, one per actor.
  (t) => [
    index().on(t.orgId, t.createdAt),
    index().on(t.orgId, t.id),
    index().on(t.orgId, t.actorType, t.actorId, t.id),
    uniqueIndex("audit_log_org_seq").on(t.orgId, t.seq),
    index("audit_log_operation").on(t.orgId, t.operationId),
  ],
);

export type AuditOutcome = "done" | "failed" | "refused" | "pending";

export interface AuditCause {
  type: "message" | "approval" | "routine" | "run" | "job" | "sync" | "request";
  id: string | null;
}

/**
 * A workspace's chain head signed with the server's own Ed25519 key, daily (docs/adr/doug-0152-auditable-ai-governance.md):
 * what the rows can't say about themselves, kept outside them. Made by the SQLite baseline.
 */
export const auditCheckpoints = pgTable(
  "audit_checkpoints",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    seq: bigint({ mode: "number" }).notNull(),
    hash: text().notNull(),
    signedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Base64 Ed25519 signature over `checkpointMessage` (`audit-chain.ts`). */
    signature: text().notNull(),
    /** The public key's fingerprint, so a rotated key still checks the checkpoints it signed. */
    keyId: text().notNull(),
  },
  (t) => [index().on(t.orgId, t.seq)],
);

export const artifactKindEnum = pgEnum("artifact_kind", [
  "document",
  "table",
  "diff",
  "html",
  "diagram",
  "file",
  "block",
  "poll",
  "choices",
  // Live files, edited together through `live_docs` (ADR 0196).
  "spreadsheet",
  "slides",
  "canvas",
]);

/**
 * Files people and agents make (Drive): documents, tables, diffs, HTML
 * pages, diagrams, and binary files as is (`file`, ADR 0025). Visibility comes from the channel of origin (null =
 * the whole organization), widened by `share` (ADR 0157). Content lives in the blob store, one object per
 * version (`artifact_versions`).
 */
export const artifacts = pgTable(
  "artifacts",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: artifactKindEnum().notNull(),
    title: text().notNull(),
    channelId: uuid(),
    threadId: uuid(),
    /** `html` is always untrusted: the app renders it only in a sandboxed iframe on another origin. */
    untrusted: boolean().notNull().default(false),
    /** Listed in the Drive and found by search. False for what lives in a conversation (ADR 0113): blocks and polls. */
    inDrive: boolean().notNull().default(true),
    /** Text for search (first part of the latest version). */
    excerpt: text().notNull().default(""),
    /**
     * Who sees it past its conversation (ADR 0157): `conversation` adds nobody, `people` adds `shareUserIds`, whoever
     * holds one of `shareRoleIds` and administrators, `everyone` the whole workspace.
     */
    share: text().$type<"conversation" | "people" | "everyone">().notNull().default("conversation"),
    shareUserIds: text().array().notNull().default(sql`'{}'::text[]`),
    shareRoleIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    currentVersion: integer().notNull().default(1),
    /**
     * A live file's conversation (ADR 0199): a channel of kind `file` and the thread root in it, made on first use. No
     * foreign key to the root (`messages` is partitioned).
     */
    conversationChannelId: uuid().references((): AnyPgColumn => channels.id, { onDelete: "set null" }),
    conversationRootId: uuid(),
    createdByType: text().notNull(),
    createdById: text().notNull(),
    updatedByType: text().notNull(),
    updatedById: text().notNull(),
    deletedAt: timestamp({ withTimezone: true }),
    /**
     * The Drive folder it is filed in (docs/adr/doug-0036-drive-folders.md); null: the top of the Drive. Filing never
     * changes who sees it. Created by the SQLite baseline.
     */
    folderId: uuid().references((): AnyPgColumn => driveFolders.id, { onDelete: "set null" }),
    /**
     * A draft: past this time with no new version it goes to the trash on its own (`trashExpiredDrafts`); null: kept.
     * Created by the SQLite baseline.
     */
    expiresAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.updatedAt), index().on(t.channelId), uniqueIndex().on(t.conversationChannelId)],
);

/**
 * A folder of the Drive (docs/adr/doug-0036-drive-folders.md): a name under a parent (null: the top), made by a person
 * or an agent. Every member and agent of the workspace sees the folders; the files in one keep their own audience.
 * Created by the SQLite baseline, outside the numbered migrations.
 */
export const driveFolders = pgTable(
  "drive_folders",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    parentId: uuid().references((): AnyPgColumn => driveFolders.id, { onDelete: "set null" }),
    name: text().notNull(),
    createdByType: text().$type<"agent" | "person">().notNull(),
    createdById: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("drive_folders_org").on(t.orgId, t.parentId)],
);

/** One saved version of an artifact: where its bytes are, who made it and why. */
export const artifactVersions = pgTable(
  "artifact_versions",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid().notNull(),
    artifactId: uuid()
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    version: integer().notNull(),
    /** The storage it was written to (null = platform). Never changes except by a migration. */
    storageConfigId: uuid(),
    blobKey: text().notNull(),
    contentType: text().notNull(),
    size: integer().notNull(),
    sha256: text().notNull(),
    /** `file` versions: the original file name (`report.pdf`). */
    fileName: text(),
    /** A picture's own size, from its header when it was stored: drawn in its proportions before it loads. */
    width: integer(),
    height: integer(),
    note: text(),
    authorType: text().notNull(),
    authorId: text().notNull(),
    runId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique().on(t.artifactId, t.version), index().on(t.orgId, t.storageConfigId)],
);

/**
 * A one-time upload of a file from an agent's computer to the Drive
 * (`upload_file`, ADR 0025): pending until the machine pushes the bytes
 * (`PUT /api/machines/uploads/{id}`), then `done` with the artifact and
 * version it became. Expires after 10 minutes.
 */
export const artifactUploads = pgTable(
  "artifact_uploads",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    runId: uuid(),
    /** The run's channel and thread: completion acts as the agent there. */
    channelId: uuid().notNull(),
    threadId: uuid(),
    /** `machine:<machine id>`. */
    computer: text().notNull(),
    /** Only this machine may complete it. */
    machineId: uuid(),
    /** Workspace-relative path on the computer. */
    path: text().notNull(),
    title: text(),
    note: text(),
    /** Set: the upload is a new version of this `file` artifact. */
    targetArtifactId: uuid(),
    /** `pending`, `storing` (bytes arrived, being saved), `done` or `failed`. */
    status: text().notNull().default("pending"),
    maxBytes: integer().notNull(),
    artifactId: uuid(),
    version: integer(),
    error: text(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index().on(t.orgId, t.createdAt),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
  ],
);

/**
 * A poll's state (ADR 0113); its question and options are the artifact's content. Open until `closesAt`, or until
 * everyone in the conversation has voted; the agent that started it (`runId`) then hears the result.
 */
export const polls = pgTable(
  "polls",
  {
    artifactId: uuid()
      .primaryKey()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    runId: uuid().notNull(),
    closesAt: timestamp({ withTimezone: true }).notNull(),
    closedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId)],
);

/** One person's choice in a poll: a row per option they marked. */
export const pollVotes = pgTable(
  "poll_votes",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    artifactId: uuid()
      .notNull()
      .references(() => polls.artifactId, { onDelete: "cascade" }),
    userId: text().notNull(),
    option: integer().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("poll_votes_choice").on(t.artifactId, t.userId, t.option), index().on(t.orgId)],
);

/**
 * A choice card's answer (ADR 0124); its questions and options are the artifact's content. One answer per card, the
 * first one in: `picks` holds the option chosen for each question, in order. The person's reply message carries it
 * to the agent.
 */
export const choiceAnswers = pgTable(
  "choice_answers",
  {
    artifactId: uuid()
      .primaryKey()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text().notNull(),
    picks: integer().array().notNull(),
    messageId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId)],
);

/**
 * What the people in a conversation set in a live block (ADR 0113): one state for everyone, per version of the block,
 * so all who look at it see the same and the agent reads it. `changes` says who last set each value and when, and
 * whether the server drew it (`drawn`: among how many options).
 */
export const blockStates = pgTable(
  "block_states",
  {
    artifactId: uuid()
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    version: integer().notNull(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    state: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    changes: jsonb().$type<Record<string, { by: string; at: string; drawn?: number }>>().notNull().default({}),
    /** Goes up on every change: an app keeps the newest it heard (a reply and a socket event can cross). */
    rev: integer().notNull().default(0),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.artifactId, t.version] }), index().on(t.orgId)],
);

export const blockStateRequests = pgTable(
  "block_state_requests",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientRequestId: uuid().notNull(),
    artifactId: uuid()
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    digest: text().notNull(),
    result: jsonb().$type<Pick<typeof blockStates.$inferSelect, "state" | "changes" | "rev">>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId, t.clientRequestId] }), index().on(t.createdAt)],
);

export const storyboardPreviews = pgTable(
  "storyboard_previews",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sourceId: uuid()
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    clientRequestId: uuid().notNull(),
    digest: text().notNull(),
    channelId: uuid()
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    threadId: uuid(),
    version: integer().notNull(),
    rev: integer().notNull(),
    part: text().notNull(),
    format: text().$type<"mp4" | "gif">().notNull(),
    composition: jsonb().$type<Record<string, unknown>>(),
    status: text().$type<"queued" | "running" | "succeeded" | "failed" | "canceled">().notNull().default("queued"),
    attempt: text(),
    leaseUntil: timestamp({ withTimezone: true }),
    staged: text(),
    artifactId: uuid().references(() => artifacts.id, { onDelete: "set null" }),
    error: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.orgId, t.userId, t.clientRequestId),
    index().on(t.orgId, t.status),
    index().on(t.status, t.leaseUntil),
    index().on(t.updatedAt),
  ],
);

export const diagramFlowProposals = pgTable(
  "diagram_flow_proposals",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    artifactId: uuid().notNull(),
    version: integer().notNull(),
    revision: integer().notNull(),
    name: text().notNull(),
    channelId: uuid().notNull(),
    threadId: uuid(),
    graphHash: text().notNull(),
    graph: jsonb().$type<Record<string, unknown>>().notNull(),
    stockArtifactId: uuid().notNull(),
    agentId: uuid().notNull(),
    requestedBy: text().notNull(),
    approvalId: uuid().notNull().unique(),
    routineId: uuid()
      .unique()
      .references(() => routines.id, { onDelete: "cascade" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.artifactId, t.name)],
);
