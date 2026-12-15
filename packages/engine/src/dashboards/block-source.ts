import type { PubSub } from "@talos/adapters";
import { and, type Database, eq, inArray, isNull, schema, sql } from "@talos/db";
import { compileBlock, parseBlockSpec, viewBlock } from "@talos/ui/blocks/spec";
import { blockWidgetAt } from "@talos/ui/widgets/spec";
import { getAgent } from "../agents";
import { type ArtifactDeps, getArtifact } from "../artifacts";
import { canTalkTo, speakerOf } from "../audience";
import { requireChannelAccess } from "../channels";
import { ForbiddenError, NotFoundError } from "../errors";
import { publishRoutineRuns } from "../events";
import { resolveWidgetFailed } from "../notification-producers";
import { getMembership } from "../organizations";
import { dashboardRights, requireBlockAudience, viewerOf } from "./access";
import { publishWidgetChanged, widgetEvent } from "./events";
import { trimWidgetHistory } from "./refresh-ledger";
import type { WidgetRow } from "./types";

export async function resolveBlockWidget(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  source: NonNullable<WidgetRow["blockSource"]>,
) {
  const { artifactId, version, locale, partPath } = source;
  const artifact = await getArtifact(deps, { type: "person", userId }, orgId, artifactId, version);
  const { channelId, createdBy, content } = artifact;
  if (!channelId || createdBy.type !== "agent" || content.kind !== "block" || !content.spec || content.app) {
    throw new NotFoundError("Block not found");
  }
  await requireChannelAccess(deps.db, userId, orgId, channelId);
  const { blockStates } = schema;
  const [state] = await deps.db
    .select()
    .from(blockStates)
    .where(and(eq(blockStates.orgId, orgId), eq(blockStates.artifactId, artifactId), eq(blockStates.version, version)));
  const view = viewBlock(compileBlock(parseBlockSpec(content.spec)), state?.state ?? {}, {
    locale,
    thousand: locale === "en" ? "k" : "mil",
  });
  return {
    artifact,
    agentId: createdBy.id,
    channelId,
    stateRev: state?.rev ?? 0,
    result: view.errors.length === 0 ? blockWidgetAt(view.parts, partPath) : null,
  };
}

export async function refreshLinkedBlock(
  deps: { db: Database; artifacts?: ArtifactDeps; pubsub: PubSub },
  run: typeof schema.routineRuns.$inferSelect,
  widgetId: string,
  userId: string | null,
) {
  const { artifacts, blockStates, dashboardWidgets, dashboards, dashboardWidgetUpdates, routines, routineRuns } =
    schema;
  const updated = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ widget: dashboardWidgets, board: dashboards })
      .from(dashboardWidgets)
      .innerJoin(dashboards, eq(dashboards.id, dashboardWidgets.dashboardId))
      .where(and(eq(dashboardWidgets.orgId, run.orgId), eq(dashboardWidgets.id, widgetId)))
      .for("update");
    if (row?.widget.blockSource?.mode !== "linked") return undefined;
    const { widget, board } = row;
    const source = row.widget.blockSource;
    const [routine] = await tx
      .select()
      .from(routines)
      .where(and(eq(routines.orgId, run.orgId), eq(routines.id, run.routineId)))
      .for("update");
    const [pending] = await tx.select().from(routineRuns).where(eq(routineRuns.id, run.id)).for("update");
    if (pending?.status !== "starting" || pending.finishedAt) return null;
    const finish = (status: "reported" | "skipped" | "failed", code: string | null, at = new Date()) =>
      tx.update(routineRuns).set({ status, code, finishedAt: at }).where(eq(routineRuns.id, run.id));
    if (!routine || routine.deletedAt || board.deletedAt || widget.routineId !== routine.id) {
      await finish("skipped", "deleted");
      return null;
    }
    if (!routine.active && run.trigger !== "manual") {
      await finish("skipped", "paused");
      return null;
    }
    const [earlier] = await tx
      .select({ id: routineRuns.id })
      .from(routineRuns)
      .where(
        and(
          eq(routineRuns.routineId, routine.id),
          isNull(routineRuns.finishedAt),
          inArray(routineRuns.status, ["queued", "starting"]),
          sql`(${routineRuns.createdAt}, ${routineRuns.id}) < (${run.createdAt.toISOString()}::timestamptz, ${run.id}::uuid)`,
        ),
      )
      .limit(1);
    if (earlier) {
      await finish("skipped", "previous_running");
      return null;
    }
    if (!deps.artifacts) throw new Error("Block storage is unavailable");
    let result: Awaited<ReturnType<typeof resolveBlockWidget>>["result"] = null;
    let revoked = false;
    try {
      if (!userId) throw new ForbiddenError("The source is unavailable");
      const membership = await getMembership(tx, userId, run.orgId);
      const agent = await getAgent(tx, run.orgId, widget.agentId);
      if (
        !membership ||
        !agent ||
        agent.archivedAt ||
        !canTalkTo(agent, userId, speakerOf(membership)) ||
        !dashboardRights(board, viewerOf(membership, userId)).see ||
        routine.createdByUserId !== userId
      ) {
        throw new ForbiddenError("The source is unavailable");
      }
      const [file] = await tx
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(and(eq(artifacts.orgId, run.orgId), eq(artifacts.id, source.artifactId), isNull(artifacts.deletedAt)))
        .for("update");
      if (!file) throw new NotFoundError("Block not found");
      await requireBlockAudience(tx, board, source.artifactId);
      const stateKey = { orgId: run.orgId, artifactId: source.artifactId, version: source.version };
      await tx.insert(blockStates).values(stateKey).onConflictDoNothing();
      await tx
        .select({ rev: blockStates.rev })
        .from(blockStates)
        .where(
          and(
            eq(blockStates.orgId, run.orgId),
            eq(blockStates.artifactId, source.artifactId),
            eq(blockStates.version, source.version),
          ),
        )
        .for("update");
      const resolved = await resolveBlockWidget({ ...deps.artifacts, db: tx }, userId, run.orgId, source);
      if (resolved.agentId !== widget.agentId) throw new ForbiddenError("The source agent changed");
      if (resolved.result?.spec.kind === widget.kind) result = resolved.result;
    } catch (error) {
      if (!(error instanceof NotFoundError || error instanceof ForbiddenError)) throw error;
      revoked = true;
    }
    const now = new Date();
    const status: "ok" | "failed" = result ? "ok" : "failed";
    const code = result ? null : revoked ? "source_revoked" : "invalid_data";
    const spec = result?.spec ? { ...result.spec } : null;
    await tx
      .update(dashboardWidgets)
      .set({
        ...(spec ? { spec, refreshedAt: now } : {}),
        status,
        failureCode: code,
        failureDetail: null,
        updatedAt: now,
      })
      .where(eq(dashboardWidgets.id, widgetId));
    await tx.insert(dashboardWidgetUpdates).values({
      orgId: run.orgId,
      widgetId,
      routineRunId: run.id,
      status,
      spec,
      failureCode: code,
      createdAt: now,
    });
    await trimWidgetHistory(tx, run.orgId, widgetId);
    await tx
      .update(routines)
      .set({
        lastRunAt: now,
        updatedAt: now,
        ...(revoked ? { active: false, nextRunAt: null, pausedReason: "creator_no_access" } : {}),
      })
      .where(eq(routines.id, routine.id));
    await finish(result ? "reported" : "failed", code, now);
    return { widget, board, status, revoked };
  });
  if (updated === undefined) return false;
  if (updated) {
    if (updated.status === "ok") await resolveWidgetFailed(deps, run.orgId, widgetId).catch(() => {});
    await publishWidgetChanged(
      deps.pubsub,
      updated.board,
      widgetEvent(updated.widget, updated.revoked ? "removed" : updated.status),
    ).catch(() => {});
    await publishRoutineRuns(deps.pubsub, run.orgId, run.routineId).catch(() => {});
  }
  return true;
}
