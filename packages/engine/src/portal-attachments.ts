import type { ApprovalPortal, PortalCard } from "@dougbot/adapters";
import {
  and,
  type Database,
  desc,
  type Executor,
  eq,
  inArray,
  isNull,
  or,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@dougbot/db";
import { UUID } from "./authority";
import { formatBytes } from "./format";

const {
  artifacts,
  artifactVersions,
  channels,
  issues,
  portalCardArchives,
  portalCards,
  portalLists,
  videoReviewNotes,
  videoReviews,
  videoReviewVersions,
} = schema;

/** One attachment found on a portal card, review, or task, enriched with Drive metadata when available. */
export interface WorkAttachment {
  id: string;
  name: string;
  contentType: string | null;
  size: number | null;
  deleted: boolean;
  origins: string[];
}

/** A deleted or archived non-finance portal card kept for reading and attachment recovery. */
export interface ArchivedPortalCard {
  card: PortalCard;
  archivedAt: Date | null;
  archivedBy: string | null;
  source: "archive" | "task";
}

interface SyncedPortalSource {
  type?: string;
  client?: string;
  cardId?: string;
  synced?: {
    card?: {
      title?: string;
      kind?: string;
      stage?: string;
      item?: string;
      date?: string | null;
      list?: string | null;
      order?: number;
      labels?: string[];
      members?: string[];
      files?: { id: string; name: string }[];
    };
  };
}

/**
 * Whether the `issues` row `alias` is open to the workspace (not restricted, and either not tied to a conversation or
 * tied to a public channel). Private tasks (restricted, DM, or private channel) stay false.
 */
export function workspaceOpenTaskSql(alias: string): SQL {
  const t = sql.raw(alias);
  return sql`(not ${t}.restricted and (${t}.channel_id is null
    or exists (select 1 from ${channels} oc where oc.id = ${t}.channel_id
      and oc.kind = 'channel' and oc.visibility = 'public')))`;
}

/**
 * Every Drive file the team's own work carries in `orgId`, as a subquery of one text column, `id` (one pass over each
 * table, no outer row): a non-finance card of the embedded portal, live or kept after it was deleted
 * (`portal_card_archives`), a task the whole workspace sees (its attachments, and the files of the portal card it was
 * made from), and a review, which every member sees (doug-0014: versions, sources, slides, cover, notes' files).
 * Never a client's finance, nor a task limited to some people or tied to a private conversation.
 */
function teamWorkFilesSql(orgId: string): SQL {
  const org = sql`${orgId}::uuid`;
  // A jsonb value that isn't a list holds nothing (`jsonb_array_elements` would refuse it).
  const items = (column: SQL) =>
    sql`jsonb_array_elements(case when jsonb_typeof(${column}) = 'array' then ${column} else '[]'::jsonb end)`;
  return sql`(
    select f.item->>'id' as id
      from ${portalCards} tw_pc
      cross join lateral ${items(sql`tw_pc.files`)} as f(item)
     where tw_pc.org_id = ${org}
       and (tw_pc.list is null or not exists (
         select 1 from ${portalLists} tw_pl where tw_pl.id = tw_pc.list and tw_pl.kind = 'finance'))
    union all
    select f.item->>'id'
      from ${portalCardArchives} tw_pa
      cross join lateral ${items(sql`tw_pa.files`)} as f(item)
     where tw_pa.org_id = ${org} and coalesce(tw_pa.snapshot->>'finance', 'false') <> 'true'
    union all
    select a.id::text
      from ${issues} tw_ia
      cross join lateral unnest(tw_ia.artifact_ids) as a(id)
     where tw_ia.org_id = ${org} and ${workspaceOpenTaskSql("tw_ia")}
    union all
    select f.item->>'id'
      from ${issues} tw_ip
      cross join lateral ${items(sql`tw_ip.source->'synced'->'card'->'files'`)} as f(item)
     where tw_ip.org_id = ${org} and tw_ip.source->>'type' = 'portal' and ${workspaceOpenTaskSql("tw_ip")}
    union all
    select tw_rv.artifact_id::text from ${videoReviewVersions} tw_rv where tw_rv.org_id = ${org}
    union all
    select tw_rv.source_artifact_id::text from ${videoReviewVersions} tw_rv
     where tw_rv.org_id = ${org} and tw_rv.source_artifact_id is not null
    union all
    select p.item->>'artifactId'
      from ${videoReviewVersions} tw_rp
      cross join lateral ${items(sql`tw_rp.pages`)} as p(item)
     where tw_rp.org_id = ${org}
    union all
    select tw_r.post->>'cover' from ${videoReviews} tw_r where tw_r.org_id = ${org}
    union all
    select n.item->>'artifactId'
      from ${videoReviewNotes} tw_rn
      cross join lateral ${items(sql`tw_rn.attachments`)} as n(item)
     where tw_rn.org_id = ${org}
  )`;
}

/** The conversations of the tasks the whole workspace sees, as a subquery of one text column, `id`. */
function teamWorkConversationsSql(orgId: string): SQL {
  return sql`(
    select tw_ic.conversation_channel_id::text as id
      from ${issues} tw_ic
     where tw_ic.org_id = ${orgId}::uuid and tw_ic.conversation_channel_id is not null
       and ${workspaceOpenTaskSql("tw_ic")}
  )`;
}

/** What the team's own work carries in a workspace (`teamWorkScope`): its files, and the conversations made for it. */
export interface TeamWorkScope {
  /** Every Drive file attached to team work. */
  files: ReadonlySet<string>;
  /** The conversations of the tasks the whole workspace sees: whatever is made in one is team work too. */
  conversations: ReadonlySet<string>;
}

/**
 * What the team's own work carries in `orgId`, read once (two statements) so a listing of the Drive asks the database
 * for it a single time, never once per file (`teamWorkAttachmentSql`, `listArtifacts`). Ids only, and only well-formed
 * ones.
 */
export async function teamWorkScope(db: Database, orgId: string): Promise<TeamWorkScope> {
  const [files, conversations] = await Promise.all([
    db.execute(sql`select distinct t.id from ${teamWorkFilesSql(orgId)} t where t.id is not null`),
    db.execute(sql`select distinct t.id from ${teamWorkConversationsSql(orgId)} t`),
  ]);
  const ids = (result: unknown) =>
    new Set(rowsOf<{ id: string | null }>(result).flatMap((r) => (r.id && UUID.test(r.id) ? [r.id] : [])));
  return { files: ids(files), conversations: ids(conversations) };
}

/**
 * The condition, over `artifacts`, that a file is team work (`scope` read once by `teamWorkScope`), or undefined when
 * the team's work carries nothing. The ids go to the database as one array each, read as a set once per statement: a
 * condition checked row by row against the tables (an `exists` per file) is what a large Drive can't afford.
 */
export function teamWorkAttachmentSql(scope: TeamWorkScope): SQL | undefined {
  const list = (ids: ReadonlySet<string>) => `{${[...ids].join(",")}}`;
  const parts: SQL[] = [];
  if (scope.files.size > 0) parts.push(sql`${artifacts.id} in (select unnest(${list(scope.files)}::uuid[]))`);
  if (scope.conversations.size > 0) {
    parts.push(sql`${artifacts.channelId} in (select unnest(${list(scope.conversations)}::uuid[]))`);
  }
  return parts.length > 0 ? or(...parts) : undefined;
}

/**
 * Whether `artifactId` is attached to team-visible work that the database keeps in `orgId`: a non-finance card of the
 * embedded portal, live or archived/deleted, a workspace-open task, or a team review. A card of a bridge portal is
 * outside the database: `onPortalCard` (`artifacts.ts`) says so. Used by `canRead` and `shareArtifact` (through
 * `onTeamWork`) so every agent and member of the workspace can open, download (`import_file`) and share attachments of
 * portal cards and workspace tasks without exposing private DMs, private channels, private tasks or finance cards.
 * The same rule as `teamWorkScope`, asked of one file.
 */
export async function isTeamWorkAttachment(
  db: Database,
  orgId: string,
  artifactId: string,
  artifactChannelId: string | null,
): Promise<boolean> {
  if (!UUID.test(artifactId)) return false;
  const [row] = rowsOf<{ yes: boolean | string }>(
    await db.execute(sql`select (
      exists (select 1 from ${teamWorkFilesSql(orgId)} t where t.id = ${artifactId}::text)
      or (${artifactChannelId ?? null}::text is not null
        and exists (select 1 from ${teamWorkConversationsSql(orgId)} t where t.id = ${artifactChannelId ?? null}::text))
    ) as yes`),
  );
  return row?.yes === true || (row?.yes as unknown) === 1 || row?.yes === "t";
}

/** Saves a snapshot of a non-finance portal card before deletion so its metadata and attachments remain readable. */
export async function archivePortalCard(
  db: Executor,
  orgId: string,
  card: PortalCard,
  archivedBy?: string | null,
): Promise<void> {
  if (card.finance) return;
  await db
    .insert(portalCardArchives)
    .values({
      orgId,
      cardId: card.id,
      client: card.client,
      title: card.title,
      type: card.type,
      item: card.item,
      task: card.task,
      files: card.files,
      snapshot: card as unknown as Record<string, unknown>,
      archivedBy: archivedBy ?? null,
      archivedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [portalCardArchives.orgId, portalCardArchives.cardId],
      set: {
        client: card.client,
        title: card.title,
        type: card.type,
        item: card.item,
        task: card.task,
        files: card.files,
        snapshot: card as unknown as Record<string, unknown>,
        archivedBy: archivedBy ?? null,
        archivedAt: new Date(),
      },
    });
}

const VALID_TYPES = new Set<PortalCard["type"]>(["reel", "carousel", "image", "story"]);
const asPortalType = (v: unknown): PortalCard["type"] =>
  VALID_TYPES.has(v as PortalCard["type"]) ? (v as PortalCard["type"]) : "image";

/** Looks up a deleted/archived portal card by card id or portal item id (first in archive, else from its synced task). */
export async function findArchivedPortalCard(
  db: Database,
  orgId: string,
  ref: string,
): Promise<ArchivedPortalCard | null> {
  const [archived] = await db
    .select()
    .from(portalCardArchives)
    .where(
      and(
        eq(portalCardArchives.orgId, orgId),
        or(eq(portalCardArchives.cardId, ref), eq(portalCardArchives.item, ref)),
      ),
    )
    .orderBy(desc(portalCardArchives.archivedAt))
    .limit(1);
  if (archived) {
    const snap = archived.snapshot as Partial<PortalCard> | null;
    if (snap?.finance) return null;
    const card: PortalCard = {
      id: archived.cardId,
      client: archived.client,
      title: archived.title,
      type: asPortalType(archived.type),
      state: snap?.state === "doing" ? "doing" : "todo",
      caption: typeof snap?.caption === "string" ? snap.caption : "",
      date: typeof snap?.date === "string" ? snap.date : null,
      editor: typeof snap?.editor === "string" ? snap.editor : null,
      owner: typeof snap?.owner === "string" ? snap.owner : null,
      note: typeof snap?.note === "string" ? snap.note : "",
      files: Array.isArray(archived.files) ? archived.files : [],
      produceOn: typeof snap?.produceOn === "string" ? snap.produceOn : null,
      list: typeof snap?.list === "string" ? snap.list : null,
      order: typeof snap?.order === "number" ? snap.order : 0,
      description: typeof snap?.description === "string" ? snap.description : "",
      labels: Array.isArray(snap?.labels) ? snap.labels : [],
      members: Array.isArray(snap?.members) ? snap.members : [],
      checklist: Array.isArray(snap?.checklist) ? snap.checklist : [],
      comments: Array.isArray(snap?.comments) ? snap.comments : [],
      item: archived.item,
      task: archived.task,
      done: snap?.done === true,
      material: snap?.material === true,
      finance: false,
      createdAt: typeof snap?.createdAt === "number" ? snap.createdAt : archived.archivedAt.getTime(),
      updatedAt: typeof snap?.updatedAt === "number" ? snap.updatedAt : archived.archivedAt.getTime(),
    };
    return { card, archivedAt: archived.archivedAt, archivedBy: archived.archivedBy, source: "archive" };
  }

  // Fallback for cards deleted before `portal_card_archives` or directly at the bridge: reconstruct from the task row,
  // only a task the whole workspace sees (never one limited to some people or tied to a private conversation).
  const [task] = await db
    .select()
    .from(issues)
    .where(
      and(
        eq(issues.orgId, orgId),
        workspaceOpenTaskSql("issues"),
        sql`${issues.source}->>'type' = 'portal'`,
        sql`(${issues.source}->>'cardId' = ${ref}
          or ${issues.source}->>'cardId' = ${`merged:${ref}`}
          or ${issues.source}->'synced'->'card'->>'item' = ${ref})`,
      ),
    )
    .orderBy(desc(issues.updatedAt))
    .limit(1);
  if (!task) return null;
  const src = (task.source ?? {}) as SyncedPortalSource;
  const synced = src.synced?.card;
  const cardId = (src.cardId ?? ref).replace(/^merged:/, "");
  const files = Array.isArray(synced?.files)
    ? synced.files.filter((f): f is { id: string; name: string } => typeof f?.id === "string" && Boolean(f.id))
    : [];
  const card: PortalCard = {
    id: cardId,
    client: src.client ?? "",
    title: synced?.title || task.title,
    type: asPortalType(synced?.kind),
    state: task.status === "in_progress" ? "doing" : "todo",
    caption: "",
    date: synced?.date ?? null,
    editor: null,
    owner: null,
    note: "",
    files,
    produceOn: task.dueDate,
    list: synced?.list ?? null,
    order: synced?.order ?? 0,
    description: task.description,
    labels: synced?.labels ?? [],
    members: synced?.members ?? [],
    checklist: [],
    comments: [],
    item: synced?.item ?? null,
    task: task.id,
    done: task.status === "done",
    material: false,
    finance: false,
    createdAt: task.createdAt.getTime(),
    updatedAt: task.updatedAt.getTime(),
  };
  return { card, archivedAt: task.updatedAt, archivedBy: null, source: "task" };
}

/** Enriches a deduplicated map of attachment ids -> { name, origins } with Drive metadata (filename, mime, size). */
async function enrichAttachments(
  db: Database,
  orgId: string,
  found: Map<string, { name: string; origins: string[] }>,
): Promise<WorkAttachment[]> {
  const ids = [...found.keys()].filter((id) => UUID.test(id));
  if (ids.length === 0) {
    return [...found.entries()].map(([id, info]) => ({
      id,
      name: info.name || id,
      contentType: null,
      size: null,
      deleted: false,
      origins: info.origins,
    }));
  }
  const [artRows, verRows] = await Promise.all([
    db
      .select({
        id: artifacts.id,
        title: artifacts.title,
        currentVersion: artifacts.currentVersion,
        deletedAt: artifacts.deletedAt,
      })
      .from(artifacts)
      .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, ids))),
    db
      .select({
        artifactId: artifactVersions.artifactId,
        version: artifactVersions.version,
        fileName: artifactVersions.fileName,
        contentType: artifactVersions.contentType,
        size: artifactVersions.size,
      })
      .from(artifactVersions)
      .where(and(eq(artifactVersions.orgId, orgId), inArray(artifactVersions.artifactId, ids))),
  ]);
  const artById = new Map(artRows.map((a) => [a.id, a]));
  const verByKey = new Map(verRows.map((v) => [`${v.artifactId}:${v.version}`, v]));
  return [...found.entries()].map(([id, info]) => {
    const a = artById.get(id);
    const v = a ? verByKey.get(`${id}:${a.currentVersion}`) : undefined;
    return {
      id,
      name: v?.fileName || a?.title || info.name || id,
      contentType: v?.contentType ?? null,
      size: v?.size ?? null,
      deleted: Boolean(a?.deletedAt),
      origins: info.origins,
    };
  });
}

function addEntry(
  found: Map<string, { name: string; origins: string[] }>,
  id: string | null | undefined,
  name: string | null | undefined,
  origin: string,
) {
  if (!id) return;
  const existing = found.get(id);
  if (existing) {
    if (!existing.name && name) existing.name = name;
    if (!existing.origins.includes(origin)) existing.origins.push(origin);
  } else {
    found.set(id, { name: name ?? "", origins: [origin] });
  }
}

/** Collects all attachments across a portal card (live or archived), its reviews (any delivery state), and its task. */
export async function collectPortalCardAttachments(
  db: Database,
  orgId: string,
  input: {
    card?: PortalCard | null;
    cardId?: string | null;
    itemId?: string | null;
    taskId?: string | null;
    allowRestrictedTask?: boolean;
  },
): Promise<{
  attachments: WorkAttachment[];
  task: { id: string; number: number; status: string } | null;
}> {
  const found = new Map<string, { name: string; origins: string[] }>();
  const cardId = input.card?.id ?? input.cardId ?? null;
  const itemId = input.card?.item ?? input.itemId ?? null;

  for (const f of input.card?.files ?? []) {
    addEntry(found, f.id, f.name, "card");
  }

  // Locate the linked task (even if canceled/done) to collect task files, conversation uploads, and synced card files.
  // Unless the caller already opened this very task (`allowRestrictedTask`), only one the whole workspace sees.
  const unrestricted = input.allowRestrictedTask ? undefined : workspaceOpenTaskSql("issues");
  let taskRow: typeof issues.$inferSelect | undefined;
  const candidateTaskId = input.taskId ?? input.card?.task ?? null;
  if (candidateTaskId && UUID.test(candidateTaskId)) {
    [taskRow] = await db
      .select()
      .from(issues)
      .where(and(eq(issues.orgId, orgId), eq(issues.id, candidateTaskId), unrestricted))
      .limit(1);
  }
  if (!taskRow && (cardId || itemId)) {
    const conds: SQL[] = [];
    if (cardId) {
      conds.push(sql`${issues.source}->>'cardId' = ${cardId}`);
      conds.push(sql`${issues.source}->>'cardId' = ${`merged:${cardId}`}`);
    }
    if (itemId) conds.push(sql`${issues.source}->'synced'->'card'->>'item' = ${itemId}`);
    [taskRow] = await db
      .select()
      .from(issues)
      .where(and(eq(issues.orgId, orgId), unrestricted, sql`${issues.source}->>'type' = 'portal'`, or(...conds)))
      .orderBy(desc(issues.updatedAt))
      .limit(1);
  }

  if (taskRow) {
    const src = (taskRow.source ?? {}) as SyncedPortalSource;
    for (const f of src.synced?.card?.files ?? []) {
      if (f?.id) addEntry(found, f.id, f.name, "card (synced)");
    }
    for (const id of taskRow.artifactIds) {
      addEntry(found, id, "", `task #${taskRow.number}`);
    }
    if (taskRow.conversationChannelId) {
      const convFiles = await db
        .select({ id: artifacts.id, title: artifacts.title })
        .from(artifacts)
        .where(
          and(
            eq(artifacts.orgId, orgId),
            eq(artifacts.channelId, taskRow.conversationChannelId),
            isNull(artifacts.deletedAt),
          ),
        );
      for (const f of convFiles) addEntry(found, f.id, f.title, `task #${taskRow.number} conversation`);
    }
  }

  // Collect ALL reviews tied to this card, its task, or its portal item (including already delivered reviews).
  const reviewConds: SQL[] = [];
  if (cardId) reviewConds.push(eq(videoReviews.portalCard, cardId));
  if (taskRow) {
    reviewConds.push(eq(videoReviews.taskId, taskRow.id));
    if (taskRow.conversationChannelId) reviewConds.push(eq(videoReviews.channelId, taskRow.conversationChannelId));
  }
  if (itemId) reviewConds.push(sql`${videoReviews.delivery}->>'item' = ${itemId}`);

  if (reviewConds.length > 0) {
    const reviews = await db
      .select({
        id: videoReviews.id,
        medium: videoReviews.medium,
        status: videoReviews.status,
        version: videoReviews.version,
        post: videoReviews.post,
      })
      .from(videoReviews)
      .where(and(eq(videoReviews.orgId, orgId), or(...reviewConds)))
      .orderBy(desc(videoReviews.updatedAt));

    if (reviews.length > 0) {
      const reviewIds = reviews.map((r) => r.id);
      const [versions, notes] = await Promise.all([
        db
          .select({
            reviewId: videoReviewVersions.reviewId,
            version: videoReviewVersions.version,
            artifactId: videoReviewVersions.artifactId,
            sourceArtifactId: videoReviewVersions.sourceArtifactId,
            pages: videoReviewVersions.pages,
          })
          .from(videoReviewVersions)
          .where(and(eq(videoReviewVersions.orgId, orgId), inArray(videoReviewVersions.reviewId, reviewIds)))
          .orderBy(desc(videoReviewVersions.version)),
        db
          .select({
            reviewId: videoReviewNotes.reviewId,
            attachments: videoReviewNotes.attachments,
          })
          .from(videoReviewNotes)
          .where(and(eq(videoReviewNotes.orgId, orgId), inArray(videoReviewNotes.reviewId, reviewIds))),
      ]);
      const byReview = new Map(reviews.map((r) => [r.id, r]));
      for (const v of versions) {
        const rev = byReview.get(v.reviewId);
        const tag = rev ? `${rev.medium} review V${v.version} (${rev.status})` : `review V${v.version}`;
        if (v.pages?.length) {
          for (const p of v.pages) addEntry(found, p.artifactId, "", tag);
        } else {
          addEntry(found, v.artifactId, "", tag);
        }
        if (v.sourceArtifactId) addEntry(found, v.sourceArtifactId, "", `${tag} source`);
      }
      for (const r of reviews) {
        if (r.post?.cover) addEntry(found, r.post.cover, "", `${r.medium} review cover`);
      }
      for (const n of notes) {
        for (const att of n.attachments ?? []) {
          if (att.type === "file") addEntry(found, att.artifactId, att.name, "review note");
        }
      }
    }
  }

  return {
    attachments: await enrichAttachments(db, orgId, found),
    task: taskRow ? { id: taskRow.id, number: taskRow.number, status: taskRow.status } : null,
  };
}

/** Collects all attachments of a workspace task (direct attachments, conversation uploads, reviews, portal card). */
export async function collectTaskAttachments(
  db: Database,
  orgId: string,
  issue: {
    id: string;
    number: number;
    artifacts: { id: string; title: string }[];
    source: { type: string; client?: string; cardId?: string; synced?: unknown };
    conversation: { channelId: string } | null;
  },
  portal?: ApprovalPortal | null,
): Promise<WorkAttachment[]> {
  const found = new Map<string, { name: string; origins: string[] }>();
  for (const f of issue.artifacts) addEntry(found, f.id, f.title, "task");

  const cardId = issue.source.type === "portal" ? (issue.source.cardId?.replace(/^merged:/, "") ?? null) : null;
  let liveCard: PortalCard | null = null;
  if (cardId && portal) {
    const cards = await portal.cards(issue.source.client).catch(() => [] as PortalCard[]);
    liveCard = cards.find((c) => !c.finance && c.id === cardId) ?? null;
  }
  const archived = !liveCard && cardId ? await findArchivedPortalCard(db, orgId, cardId) : null;
  const card = liveCard ?? archived?.card ?? null;

  const { attachments } = await collectPortalCardAttachments(db, orgId, {
    card,
    cardId,
    taskId: issue.id,
    allowRestrictedTask: true,
  });
  for (const a of attachments) {
    for (const o of a.origins) addEntry(found, a.id, a.name, o);
  }
  return enrichAttachments(db, orgId, found);
}

/** Formats attachment entries for tool text output (`portal_board`, `portal_work`, `list_issues`). */
export function formatAttachmentLines(attachments: WorkAttachment[]): string[] {
  return attachments.map((a) => {
    const meta = [a.contentType, a.size !== null ? formatBytes(a.size) : null, a.deleted ? "deleted" : null]
      .filter(Boolean)
      .join(", ");
    const origin = a.origins.length ? ` — ${a.origins.join(", ")}` : "";
    return `- "${a.name}" (artifact ${a.id}${meta ? `, ${meta}` : ""})${origin}`;
  });
}
