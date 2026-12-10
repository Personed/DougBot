import { randomBytes } from "node:crypto";
import type { BlobStoreResolver, PubSub } from "@dougbot/adapters";
import { and, desc, eq, inArray, rowsOf, schema, sql } from "@dougbot/db";
import { type ArtifactDeps, getArtifact } from "../artifacts";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { publishListChanged } from "../events";
import { can, type Membership, requirePermission } from "../organizations";
import { channelReaderSql } from "../task-access";
import { ensureStarterApps, isStarterAppId, STARTER_APPS } from "./starters";
import { extractArtifactPage } from "./sync";
import {
  LOCAL_APP_HTML_MAX_BYTES,
  LOCAL_APP_ID,
  LOCAL_APPS_MAX,
  type LocalAppDocument,
  type LocalAppVersionSummary,
  type LocalAppView,
  normalizeLocalAppName,
} from "./types";

const { agents, artifacts, channelMembers, channels, localAppRemovedStarters, localApps, localAppVersions } = schema;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface LocalAppsDeps {
  db: ArtifactDeps["db"];
  pubsub?: PubSub;
  artifacts?: ArtifactDeps;
}

type LocalAppRow = typeof localApps.$inferSelect;
type VersionMetaRow = {
  appId: string;
  rev: number;
  sourceVersion: number | null;
  uses: string[];
  createdAt: Date;
};

/** Generates an OpenMausBot-compatible mini-app ID (`la_<16 base64url chars>`). */
export function newLocalAppId(): string {
  return `la_${randomBytes(12).toString("base64url")}`;
}

const UNCONFIGURED_BLOBS: BlobStoreResolver = {
  forOrg: async () => {
    throw new Error("Blob store not configured for local-apps");
  },
  forConfig: async () => {
    throw new Error("Blob store not configured for local-apps");
  },
};

function artifactDepsOf(deps: LocalAppsDeps): ArtifactDeps {
  return deps.artifacts ?? { db: deps.db, blobs: UNCONFIGURED_BLOBS, pubsub: deps.pubsub };
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function canChangeLocalApp(membership: Membership, userId: string, row: LocalAppRow): boolean {
  if (can(membership, "administrator") || can(membership, "manage_channels") || can(membership, "manage_agents")) {
    return true;
  }
  if (row.sample) return can(membership, "post");
  return row.ownerUserId === userId;
}

interface VisibilityContext {
  userId: string;
  membership: Membership;
  channelsById: Map<string, { id: string; kind: string; visibility: string; archivedAt: Date | null }>;
  memberChannelIds: Set<string>;
  artifactsById: Map<string, { id: string; deletedAt: Date | null; share: string }>;
  specialChannelReadable: Map<string, boolean>;
}

function canSeeRow(row: LocalAppRow, ctx: VisibilityContext): boolean {
  if (row.sample) return true;
  const isAdmin = can(ctx.membership, "administrator");
  if (row.ownerUserId === ctx.userId || isAdmin) return true;
  if (row.channelId) {
    const ch = ctx.channelsById.get(row.channelId);
    if (!ch || ch.archivedAt) return false;
    if (ch.kind === "channel" && ch.visibility === "public") return true;
    if (ctx.memberChannelIds.has(ch.id)) return true;
    if (ch.kind === "task" || ch.kind === "file") {
      return ctx.specialChannelReadable.get(ch.id) === true;
    }
    return false;
  }
  const art = row.artifactId ? ctx.artifactsById.get(row.artifactId) : undefined;
  return art?.share === "everyone";
}

async function buildVisibilityContext(
  deps: LocalAppsDeps,
  orgId: string,
  userId: string,
  membership: Membership,
  rows: LocalAppRow[],
): Promise<VisibilityContext> {
  const channelIds = [...new Set(rows.flatMap((r) => (r.channelId ? [r.channelId] : [])))];
  const artifactIds = [...new Set(rows.flatMap((r) => (r.artifactId ? [r.artifactId] : [])))];

  const [channelRows, memberRows, artifactRows] = await Promise.all([
    channelIds.length > 0
      ? deps.db
          .select({
            id: channels.id,
            kind: channels.kind,
            visibility: channels.visibility,
            archivedAt: channels.archivedAt,
          })
          .from(channels)
          .where(and(eq(channels.orgId, orgId), inArray(channels.id, channelIds)))
      : Promise.resolve([]),
    channelIds.length > 0
      ? deps.db
          .select({ channelId: channelMembers.channelId })
          .from(channelMembers)
          .where(
            and(
              eq(channelMembers.orgId, orgId),
              eq(channelMembers.userId, userId),
              inArray(channelMembers.channelId, channelIds),
            ),
          )
      : Promise.resolve([]),
    artifactIds.length > 0
      ? deps.db
          .select({ id: artifacts.id, deletedAt: artifacts.deletedAt, share: artifacts.share })
          .from(artifacts)
          .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, artifactIds)))
      : Promise.resolve([]),
  ]);

  const specialIds = channelRows.filter((c) => c.kind === "task" || c.kind === "file").map((c) => c.id);
  const specialChannelReadable = new Map<string, boolean>();
  for (const chId of specialIds) {
    const [res] = rowsOf<{ ok: boolean | string }>(
      await deps.db.execute(sql`select ${channelReaderSql(sql`${chId}::uuid`, sql`${userId}::text`)} as ok`),
    );
    specialChannelReadable.set(chId, res?.ok === true || (res?.ok as unknown) === 1 || String(res?.ok) === "t");
  }

  return {
    userId,
    membership,
    channelsById: new Map(channelRows.map((c) => [c.id, c])),
    memberChannelIds: new Set(memberRows.map((m) => m.channelId)),
    artifactsById: new Map(artifactRows.map((a) => [a.id, a])),
    specialChannelReadable,
  };
}

function toView(
  row: LocalAppRow,
  versions: VersionMetaRow[],
  agentNames: Map<string, string>,
  ctx: VisibilityContext,
): LocalAppView {
  const sorted = [...versions].sort((a, b) => b.rev - a.rev);
  const latestRev = sorted[0]?.rev ?? 1;
  const pinnedExists = row.pinnedRev !== null && sorted.some((v) => v.rev === row.pinnedRev);
  const activeRev = pinnedExists && row.pinnedRev !== null ? row.pinnedRev : latestRev;
  const activeVersion = sorted.find((v) => v.rev === activeRev) ?? sorted[0];
  const channel = row.channelId ? ctx.channelsById.get(row.channelId) : undefined;
  const artifact = row.artifactId ? ctx.artifactsById.get(row.artifactId) : undefined;
  const versionSummaries: LocalAppVersionSummary[] = sorted.map((v) => ({
    rev: v.rev,
    sourceVersion: v.sourceVersion,
    uses: Array.isArray(v.uses) ? v.uses : [],
    createdAt: v.createdAt.toISOString(),
  }));

  return {
    id: row.id,
    name: row.name,
    icon: row.icon ?? null,
    sample: row.sample,
    artifactId: row.artifactId ?? null,
    channelId: row.channelId ?? null,
    threadId: row.threadId ?? null,
    agentId: row.agentId ?? null,
    agentName: row.agentId ? (agentNames.get(row.agentId) ?? null) : null,
    ownerUserId: row.ownerUserId ?? null,
    latestRev,
    activeRev,
    pinnedRev: pinnedExists ? row.pinnedRev : null,
    versions: versionSummaries,
    uses: activeVersion?.uses ?? row.manifest?.uses ?? [],
    chatExists: Boolean(channel && !channel.archivedAt),
    sourceExists: Boolean(artifact && !artifact.deletedAt),
    canChange: canChangeLocalApp(ctx.membership, ctx.userId, row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function hydrateViews(
  deps: LocalAppsDeps,
  orgId: string,
  userId: string,
  membership: Membership,
  rows: LocalAppRow[],
): Promise<LocalAppView[]> {
  if (rows.length === 0) return [];
  const ctx = await buildVisibilityContext(deps, orgId, userId, membership, rows);
  const visible = rows.filter((r) => canSeeRow(r, ctx));
  if (visible.length === 0) return [];

  const appIds = visible.map((r) => r.id);
  const agentIds = [...new Set(visible.flatMap((r) => (r.agentId ? [r.agentId] : [])))];

  const [versionRows, agentRows] = await Promise.all([
    deps.db
      .select({
        appId: localAppVersions.appId,
        rev: localAppVersions.rev,
        sourceVersion: localAppVersions.sourceVersion,
        uses: localAppVersions.uses,
        createdAt: localAppVersions.createdAt,
      })
      .from(localAppVersions)
      .where(and(eq(localAppVersions.orgId, orgId), inArray(localAppVersions.appId, appIds)))
      .orderBy(desc(localAppVersions.rev)),
    agentIds.length > 0
      ? deps.db
          .select({ id: agents.id, name: agents.name })
          .from(agents)
          .where(and(eq(agents.orgId, orgId), inArray(agents.id, agentIds)))
      : Promise.resolve([]),
  ]);

  const versionsByApp = new Map<string, VersionMetaRow[]>();
  for (const v of versionRows) {
    const list = versionsByApp.get(v.appId);
    if (list) list.push(v);
    else versionsByApp.set(v.appId, [v]);
  }
  const agentNames = new Map(agentRows.map((a) => [a.id, a.name]));

  return visible.map((row) => toView(row, versionsByApp.get(row.id) ?? [], agentNames, ctx));
}

function assertValidAppId(appId: string) {
  if (!LOCAL_APP_ID.test(appId)) {
    throw new NotFoundError("Mini-app not found", "local_app.not_found");
  }
}

/** Lists every Mini-App visible to `userId` in `orgId`, seeding starters on first visit. */
export async function listLocalApps(deps: LocalAppsDeps, userId: string, orgId: string): Promise<LocalAppView[]> {
  const membership = await requirePermission(deps.db, userId, orgId, "read");
  await ensureStarterApps(deps.db, orgId);
  const rows = await deps.db
    .select()
    .from(localApps)
    .where(eq(localApps.orgId, orgId))
    .orderBy(desc(localApps.updatedAt), desc(localApps.createdAt));
  return hydrateViews(deps, orgId, userId, membership, rows);
}

/** Reads one Mini-App visible to `userId` in `orgId`. */
export async function getLocalApp(
  deps: LocalAppsDeps,
  userId: string,
  orgId: string,
  appId: string,
): Promise<LocalAppView> {
  const membership = await requirePermission(deps.db, userId, orgId, "read");
  assertValidAppId(appId);
  if (isStarterAppId(appId)) {
    await ensureStarterApps(deps.db, orgId);
  }
  const [row] = await deps.db
    .select()
    .from(localApps)
    .where(and(eq(localApps.orgId, orgId), eq(localApps.id, appId)));
  if (!row) throw new NotFoundError("Mini-app not found", "local_app.not_found");
  const views = await hydrateViews(deps, orgId, userId, membership, [row]);
  const view = views[0];
  if (!view) throw new NotFoundError("Mini-app not found", "local_app.not_found");
  return view;
}

/**
 * Saves an HTML artifact or HTML Live Block as a workspace Mini-App.
 * Idempotent per `(orgId, artifactId)`: returns the existing Mini-App if already saved.
 */
export async function saveLocalApp(
  deps: LocalAppsDeps,
  userId: string,
  orgId: string,
  input: { artifactId: string; name?: string },
): Promise<{ app: LocalAppView; created: boolean }> {
  await requirePermission(deps.db, userId, orgId, "post");
  if (!UUID.test(input.artifactId)) {
    throw new ValidationError("Invalid artifact id", "local_app.invalid_artifact");
  }
  const artifact = await getArtifact(artifactDepsOf(deps), { type: "person", userId }, orgId, input.artifactId);
  const extracted = extractArtifactPage(artifact.content);
  if (!extracted) {
    throw new ValidationError("Only HTML pages and HTML blocks can be saved as mini-apps", "local_app.not_html");
  }
  if (utf8Bytes(extracted.html) > LOCAL_APP_HTML_MAX_BYTES) {
    throw new ValidationError("Page HTML is too large for a mini-app", "local_app.too_large");
  }

  const [existing] = await deps.db
    .select()
    .from(localApps)
    .where(and(eq(localApps.orgId, orgId), eq(localApps.artifactId, artifact.id)));
  if (existing) {
    const view = await getLocalApp(deps, userId, orgId, existing.id);
    return { app: view, created: false };
  }

  const savedRows = await deps.db
    .select({ id: localApps.id })
    .from(localApps)
    .where(and(eq(localApps.orgId, orgId), eq(localApps.sample, false)));
  if (savedRows.length >= LOCAL_APPS_MAX) {
    throw new ConflictError(`Workspace limit of ${LOCAL_APPS_MAX} mini-apps reached`, "local_app.limit");
  }

  const normalizedName = normalizeLocalAppName(input.name ?? artifact.title) || "Mini-app";
  const id = newLocalAppId();
  const agentId = artifact.createdBy.type === "agent" ? artifact.createdBy.id : null;

  await deps.db.transaction(async (tx) => {
    await tx.insert(localApps).values({
      orgId,
      id,
      name: normalizedName,
      agentId,
      channelId: artifact.channelId,
      threadId: artifact.threadId,
      artifactId: artifact.id,
      ownerUserId: userId,
      sample: false,
      manifest: { uses: extracted.uses },
    });
    await tx.insert(localAppVersions).values({
      orgId,
      appId: id,
      rev: 1,
      html: extracted.html,
      sourceVersion: artifact.version,
      uses: extracted.uses,
    });
    await recordAudit(tx, {
      orgId,
      ...actingFor(userId),
      action: "local_app.saved",
      target: { type: "local_app", id },
      details: { name: normalizedName, artifactId: artifact.id, agentId },
    });
  });

  await publishListChanged(deps.pubsub, orgId, "local_apps");
  const app = await getLocalApp(deps, userId, orgId, id);
  return { app, created: true };
}

/** Renames a Mini-App and/or pins or unpins its active revision. */
export async function updateLocalApp(
  deps: LocalAppsDeps,
  userId: string,
  orgId: string,
  appId: string,
  input: { name?: string; pinnedRev?: number | null },
): Promise<LocalAppView> {
  const membership = await requirePermission(deps.db, userId, orgId, "post");
  assertValidAppId(appId);
  const [row] = await deps.db
    .select()
    .from(localApps)
    .where(and(eq(localApps.orgId, orgId), eq(localApps.id, appId)));
  if (!row) throw new NotFoundError("Mini-app not found", "local_app.not_found");
  const ctx = await buildVisibilityContext(deps, orgId, userId, membership, [row]);
  if (!canSeeRow(row, ctx)) throw new NotFoundError("Mini-app not found", "local_app.not_found");
  if (!canChangeLocalApp(membership, userId, row)) {
    throw new ForbiddenError("Only an admin or the mini-app's creator can change it");
  }

  const patch: { name?: string; pinnedRev?: number | null; updatedAt: Date } = { updatedAt: new Date() };
  if (input.name !== undefined) {
    const clean = normalizeLocalAppName(input.name);
    if (!clean) throw new ValidationError("Mini-app name cannot be empty", "local_app.name_invalid");
    patch.name = clean;
  }
  if (input.pinnedRev !== undefined) {
    if (input.pinnedRev !== null) {
      const [ver] = await deps.db
        .select({ rev: localAppVersions.rev })
        .from(localAppVersions)
        .where(
          and(
            eq(localAppVersions.orgId, orgId),
            eq(localAppVersions.appId, appId),
            eq(localAppVersions.rev, input.pinnedRev),
          ),
        );
      if (!ver) throw new ValidationError("Version not found for this mini-app", "local_app.version_not_found");
    }
    patch.pinnedRev = input.pinnedRev;
  }

  await deps.db
    .update(localApps)
    .set(patch)
    .where(and(eq(localApps.orgId, orgId), eq(localApps.id, appId)));
  await publishListChanged(deps.pubsub, orgId, "local_apps");
  return getLocalApp(deps, userId, orgId, appId);
}

/** Removes a Mini-App. Starters removed in `orgId` are tombstoned so they are never re-seeded. */
export async function removeLocalApp(
  deps: LocalAppsDeps,
  userId: string,
  orgId: string,
  appId: string,
): Promise<{ removed: true }> {
  const membership = await requirePermission(deps.db, userId, orgId, "post");
  assertValidAppId(appId);
  const [row] = await deps.db
    .select()
    .from(localApps)
    .where(and(eq(localApps.orgId, orgId), eq(localApps.id, appId)));
  if (!row) throw new NotFoundError("Mini-app not found", "local_app.not_found");
  const ctx = await buildVisibilityContext(deps, orgId, userId, membership, [row]);
  if (!canSeeRow(row, ctx)) throw new NotFoundError("Mini-app not found", "local_app.not_found");
  if (!canChangeLocalApp(membership, userId, row)) {
    throw new ForbiddenError("Only an admin or the mini-app's creator can remove it");
  }

  await deps.db.transaction(async (tx) => {
    await tx.delete(localApps).where(and(eq(localApps.orgId, orgId), eq(localApps.id, appId)));
    if (row.sample || isStarterAppId(appId)) {
      await tx
        .insert(localAppRemovedStarters)
        .values({ orgId, starterId: appId })
        .onConflictDoNothing({ target: [localAppRemovedStarters.orgId, localAppRemovedStarters.starterId] });
    }
    await recordAudit(tx, {
      orgId,
      ...actingFor(userId),
      action: "local_app.removed",
      target: { type: "local_app", id: appId },
      details: { name: row.name, sample: row.sample },
    });
  });

  await publishListChanged(deps.pubsub, orgId, "local_apps");
  return { removed: true };
}

/** Restores a previously dismissed starter sample Mini-App in `orgId`. */
export async function restoreStarterLocalApp(
  deps: LocalAppsDeps,
  userId: string,
  orgId: string,
  starterId: string,
): Promise<LocalAppView> {
  await requirePermission(deps.db, userId, orgId, "post");
  if (!STARTER_APPS.some((s) => s.id === starterId)) {
    throw new NotFoundError("Starter mini-app not found", "local_app.not_found");
  }
  await deps.db
    .delete(localAppRemovedStarters)
    .where(and(eq(localAppRemovedStarters.orgId, orgId), eq(localAppRemovedStarters.starterId, starterId)));
  await ensureStarterApps(deps.db, orgId);
  await publishListChanged(deps.pubsub, orgId, "local_apps");
  return getLocalApp(deps, userId, orgId, starterId);
}

/** Loads the isolated HTML document + capabilities for one Mini-App (pinned/latest or explicit `rev`). */
export async function getLocalAppDocument(
  deps: LocalAppsDeps,
  userId: string,
  orgId: string,
  appId: string,
  rev?: number,
): Promise<LocalAppDocument> {
  const app = await getLocalApp(deps, userId, orgId, appId);
  const targetRev = rev ?? app.activeRev;
  const [ver] = await deps.db
    .select()
    .from(localAppVersions)
    .where(
      and(eq(localAppVersions.orgId, orgId), eq(localAppVersions.appId, appId), eq(localAppVersions.rev, targetRev)),
    );
  if (!ver) throw new NotFoundError("Mini-app version not found", "local_app.version_not_found");
  const uses = Array.isArray(ver.uses) ? ver.uses : [];
  const hasConnectors = !app.sample && uses.some((u) => u !== "state");
  const hasState = !app.sample && (uses.includes("state") || uses.length === 0);
  return {
    app,
    rev: ver.rev,
    html: ver.html,
    uses,
    can: {
      state: hasState,
      connectors: hasConnectors,
    },
  };
}
