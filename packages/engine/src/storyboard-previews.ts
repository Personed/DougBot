import { createHash } from "node:crypto";
import { type StoryboardComposition, type StoryboardFormat, storyboardLimits } from "@talos/adapters/storyboard";
import { and, count, desc, type Executor, eq, gt, inArray, isNotNull, isNull, lt, or, schema } from "@talos/db";
import { compileBlock, viewBlock } from "@talos/ui/blocks/spec";
import { type ArtifactDeps, createFileArtifact, getArtifact } from "./artifacts";
import { assertNoBlockInDm, isBlockedDm } from "./block-checks";
import { refuseAppView } from "./block-state";
import { requireChannelAccess } from "./channels";
import { ConflictError, ForbiddenError, NotFoundError, TooManyError, ValidationError } from "./errors";
import { publishChannelEvent, publishMessageCreated } from "./events";
import { insertMessageWithRuns, messageView } from "./messages";
import { can } from "./organizations";
import { enqueue, type JobHandler } from "./outbox";
import { closedRefusal } from "./standing";
import {
  composeScienceStoryboard,
  composeStoryboard,
  sciencePart,
  storyboardPart,
  storyboardTemplate,
} from "./storyboard-composition";

const { storyboardPreviews: previews, artifacts, blockStates, channelMembers, channels, messages, threads } = schema;
type Preview = typeof previews.$inferSelect;
type Origin = { orgId: string; userId: string; sourceId: string; channelId: string; threadId: string | null };
type Selection = { version: number; part: string };
type Revision = Selection & { rev: number; digest: string };
type Request = Revision & { clientRequestId: string; format: StoryboardFormat };

export const STORYBOARD_JOB = "storyboard.render";
const pending = ["queued", "running"] as const;
const leaseMs = 120_000;
const failure = "storyboard.render_failed";
const expired = "storyboard.expired";
const forbidden = "storyboard.origin_unavailable";
const unavailable = () => new ValidationError("Preview rendering is not available here", "storyboard.unavailable");
const changed = () => new ConflictError("The storyboard changed. Review the new revision.", "storyboard.changed");
const title = (format: StoryboardFormat) => `Storyboard · ${format.toUpperCase()}`;
const mediaType = (format: StoryboardFormat) => (format === "gif" ? "image/gif" : "video/mp4");
const person = (userId: string) => ({ type: "person" as const, userId });

function fingerprint(value: object) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function checkOrigin(db: Executor, origin: Origin, intent: "publish" | "read" | "cancel" = "publish") {
  const { orgId, userId, channelId, sourceId, threadId } = origin;
  const { channel, membership } = await requireChannelAccess(db, userId, orgId, channelId);
  const closed = intent !== "read" && closedRefusal(membership.standing);
  if (closed) throw closed;
  if (channel.deletedAt || !can(membership, "upload_files") || !can(membership, "post")) throw new ForbiddenError();
  if (intent === "publish" && channel.kind === "dm") await assertNoBlockInDm(db, orgId, userId, channel.dmKey);
  const [source] = await db
    .select({
      version: artifacts.currentVersion,
      kind: artifacts.kind,
      channelId: artifacts.channelId,
      threadId: artifacts.threadId,
    })
    .from(artifacts)
    .where(and(eq(artifacts.orgId, orgId), eq(artifacts.id, sourceId), isNull(artifacts.deletedAt)));
  if (source?.kind !== "block" || source.channelId !== channelId || source.threadId !== threadId) {
    throw new NotFoundError("Storyboard not found");
  }
  if (threadId) {
    const [root] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          eq(messages.channelId, channelId),
          eq(messages.id, threadId),
          isNull(messages.threadId),
          isNull(messages.deletedAt),
        ),
      );
    if (!root) throw new NotFoundError("Storyboard thread not found");
    const [archived] = await db
      .select({ id: threads.rootMessageId })
      .from(threads)
      .where(
        and(
          eq(threads.orgId, orgId),
          eq(threads.channelId, channelId),
          eq(threads.rootMessageId, threadId),
          eq(threads.state, "archived"),
        ),
      );
    if (archived) throw new ForbiddenError("This thread is archived");
  }
  return { ...source, channelKind: channel.kind, dmKey: channel.kind === "dm" ? channel.dmKey : null };
}

async function stateOf(db: Executor, orgId: string, sourceId: string, version: number) {
  const [state] = await db
    .select({ rev: blockStates.rev, values: blockStates.state })
    .from(blockStates)
    .where(and(eq(blockStates.orgId, orgId), eq(blockStates.artifactId, sourceId), eq(blockStates.version, version)));
  return state ?? { rev: 0, values: {} };
}

type JobSummary = Pick<Preview, "id" | "status" | "format" | "artifactId" | "error">;
const summary = {
  id: previews.id,
  status: previews.status,
  format: previews.format,
  artifactId: previews.artifactId,
  error: previews.error,
};

function view(row: JobSummary) {
  return { id: row.id, status: row.status, format: row.format, artifactId: row.artifactId, error: row.error };
}

const forPerson = (userId: string, orgId: string, sourceId: string) =>
  and(eq(previews.orgId, orgId), eq(previews.userId, userId), eq(previews.sourceId, sourceId));

export async function reviewStoryboard(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  sourceId: string,
  selection: Selection,
) {
  const source = await getArtifact(deps, person(userId), orgId, sourceId, selection.version);
  if (!source.channelId || source.content.kind !== "block" || !source.content.spec) throw new NotFoundError();
  refuseAppView(source.content);
  const origin = { userId, orgId, sourceId, channelId: source.channelId, threadId: source.threadId };
  const current = await checkOrigin(deps.db, origin, "read");
  if (current.version !== selection.version) throw changed();
  const { rev, values } = await stateOf(deps.db, orgId, sourceId, selection.version);
  const { parts } = viewBlock(compileBlock(source.content.spec), values, { locale: "en", thousand: "k" });
  const timeline = storyboardPart(parts, selection.part);
  const science = timeline ? null : sciencePart(parts, selection.part);
  let composition: StoryboardComposition;
  if (timeline) composition = composeStoryboard(timeline, storyboardTemplate);
  else if (science) composition = composeScienceStoryboard(science.science, storyboardTemplate);
  else throw new NotFoundError();
  const digest = fingerprint(composition);
  return { origin, rev, digest, composition };
}

async function checkQueue(db: Executor, orgId: string) {
  const [total] = await db.select({ n: count() }).from(previews).where(inArray(previews.status, pending));
  const [org] = await db
    .select({ n: count() })
    .from(previews)
    .where(and(eq(previews.orgId, orgId), inArray(previews.status, pending)));
  if ((org?.n ?? 0) >= 4 || (total?.n ?? 0) >= 32) {
    throw new TooManyError("There are too many previews waiting", "storyboard.busy");
  }
}

function queue(db: Executor, row: Pick<Preview, "orgId" | "id">, key: string) {
  return enqueue(db, { orgId: row.orgId, kind: STORYBOARD_JOB, payload: { id: row.id }, dedupeKey: key });
}

export async function requestStoryboard(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  sourceId: string,
  input: Request,
) {
  if (!deps.storyboard) throw unavailable();
  const digest = fingerprint([sourceId, input.version, input.part, input.rev, input.digest, input.format]);
  const lookup = and(
    eq(previews.orgId, orgId),
    eq(previews.userId, userId),
    eq(previews.clientRequestId, input.clientRequestId),
  );
  async function existing(db: Executor) {
    const [earlier] = await db
      .select({
        ...summary,
        digest: previews.digest,
        channelId: previews.channelId,
        threadId: previews.threadId,
        orgId: previews.orgId,
        userId: previews.userId,
        sourceId: previews.sourceId,
      })
      .from(previews)
      .where(lookup);
    if (!earlier) return null;
    if (earlier.digest !== digest)
      throw new ConflictError("This request ID was already used", "storyboard.request_conflict");
    await checkOrigin(db, earlier, "read");
    return earlier;
  }
  const earlier = await existing(deps.db);
  if (earlier) return view(earlier);
  const review = await reviewStoryboard(deps, userId, orgId, sourceId, input);
  if (review.rev !== input.rev || review.digest !== input.digest) throw changed();
  return deps.db.transaction(async (tx) => {
    const earlier = await existing(tx);
    if (earlier) return view(earlier);
    const source = await checkOrigin(tx, review.origin);
    const state = await stateOf(tx, orgId, sourceId, input.version);
    if (source.version !== input.version || state.rev !== input.rev) throw changed();
    await checkQueue(tx, orgId);
    const [row] = await tx
      .insert(previews)
      .values({
        ...review.origin,
        version: input.version,
        part: input.part,
        rev: input.rev,
        format: input.format,
        clientRequestId: input.clientRequestId,
        digest,
        composition: { ...review.composition },
      })
      .returning();
    if (!row) throw new Error("storyboard request not saved");
    await queue(tx, row, `storyboard:${row.id}`);
    return view(row);
  });
}

export async function latestStoryboard(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  sourceId: string,
  selection: Selection,
) {
  const [row] = await deps.db
    .select({
      ...summary,
      channelId: previews.channelId,
      threadId: previews.threadId,
    })
    .from(previews)
    .where(
      and(
        forPerson(userId, orgId, sourceId),
        eq(previews.version, selection.version),
        eq(previews.part, selection.part),
      ),
    )
    .orderBy(desc(previews.createdAt), desc(previews.id))
    .limit(1);
  if (!row) {
    const source = await getArtifact(deps, person(userId), orgId, sourceId, selection.version);
    const [dm] = source.channelId
      ? await deps.db
          .select({ key: channels.dmKey })
          .from(channels)
          .innerJoin(
            channelMembers,
            and(
              eq(channelMembers.orgId, orgId),
              eq(channelMembers.channelId, channels.id),
              eq(channelMembers.userId, userId),
            ),
          )
          .where(and(eq(channels.orgId, orgId), eq(channels.id, source.channelId), eq(channels.kind, "dm")))
      : [];
    const blocked = await isBlockedDm(deps.db, orgId, userId, dm?.key ?? null);
    return { available: !!deps.storyboard, stale: source.version !== selection.version, blocked, job: null };
  }
  const source = await checkOrigin(deps.db, { ...row, orgId, userId, sourceId }, "read");
  const blocked = await isBlockedDm(deps.db, orgId, userId, source.dmKey);
  return { available: !!deps.storyboard, stale: source.version !== selection.version, blocked, job: view(row) };
}

export async function changeStoryboard(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  sourceId: string,
  id: string,
  action: "cancel" | "retry",
) {
  return deps.db.transaction(async (tx) => {
    const scope = and(forPerson(userId, orgId, sourceId), eq(previews.id, id));
    const [row] = await tx
      .select({
        ...summary,
        orgId: previews.orgId,
        channelId: previews.channelId,
        threadId: previews.threadId,
        restartable: isNotNull(previews.composition),
      })
      .from(previews)
      .where(scope);
    if (!row) throw new NotFoundError();
    await checkOrigin(tx, { ...row, userId, sourceId }, action === "cancel" ? "cancel" : "publish");
    if (action === "cancel") {
      if (row.status !== "queued" && row.status !== "running" && row.status !== "failed") return view(row);
      const [saved] = await tx
        .update(previews)
        .set({
          status: "canceled",
          staged: null,
          composition: null,
          error: null,
          updatedAt: new Date(),
        })
        .where(scope)
        .returning(summary);
      return view(saved ?? row);
    }
    if (row.status !== "failed") return view(row);
    if (!deps.storyboard) throw unavailable();
    if (!row.restartable) throw changed();
    await checkQueue(tx, orgId);
    const [saved] = await tx
      .update(previews)
      .set({
        status: "queued",
        error: null,
        attempt: null,
        leaseUntil: null,
        updatedAt: new Date(),
      })
      .where(scope)
      .returning({ ...summary, orgId: previews.orgId });
    if (!saved) throw new NotFoundError();
    await queue(tx, saved, `storyboard:${row.id}:${Bun.randomUUIDv7()}`);
    return view(saved);
  });
}

const scopeOf = (orgId: string, id: string) => and(eq(previews.orgId, orgId), eq(previews.id, id));

export function storyboardJob(deps: ArtifactDeps | undefined): JobHandler {
  return async (job, ctx) => {
    if (!deps || !job.orgId || typeof job.payload.id !== "string") return;
    const scope = scopeOf(job.orgId, job.payload.id);
    const attempt = Bun.randomUUIDv7();
    const running = and(scope, eq(previews.status, "running"), eq(previews.attempt, attempt));
    const row = await deps.db.transaction(async (tx) => {
      const [row] = await tx.select().from(previews).where(scope);
      if (!row || (row.status !== "queued" && row.status !== "running")) return;
      const now = new Date();
      const active = and(eq(previews.status, "running"), gt(previews.leaseUntil, now));
      if (row.status === "running" && row.leaseUntil && row.leaseUntil > now) {
        if (!ctx.finalAttempt) throw new Error("storyboard waiting for its previous lease");
        return;
      }
      const [total] = await tx.select({ n: count() }).from(previews).where(active);
      const [org] = await tx
        .select({ n: count() })
        .from(previews)
        .where(and(active, eq(previews.orgId, row.orgId)));
      if ((total?.n ?? 0) >= 2 || (org?.n ?? 0) >= 1) {
        if (!ctx.finalAttempt) throw new Error("storyboard waiting for a render slot");
        await tx.update(previews).set({ status: "failed", error: "storyboard.busy", updatedAt: now }).where(scope);
        return;
      }
      await tx
        .update(previews)
        .set({
          status: "running",
          attempt,
          leaseUntil: new Date(now.getTime() + leaseMs),
          updatedAt: now,
        })
        .where(scope);
      return row;
    });
    if (!row) return;
    const fail = async (error: string, discard = false) => {
      await deps.db
        .update(previews)
        .set({
          status: "failed",
          error,
          updatedAt: new Date(),
          ...(discard ? { staged: null, composition: null } : {}),
        })
        .where(running);
    };
    try {
      await checkOrigin(deps.db, row);
    } catch (e) {
      if (!(e instanceof ForbiddenError || e instanceof NotFoundError)) throw e;
      await fail(forbidden, true);
      return;
    }
    if (!deps.storyboard) return fail("storyboard.unavailable");
    if (!row.composition) return fail(expired, true);
    let bytes: Uint8Array;
    if (row.staged) {
      bytes = Buffer.from(row.staged, "base64");
    } else {
      const controller = new AbortController();
      const timer = setInterval(() => {
        void deps.db
          .select({ id: previews.id })
          .from(previews)
          .where(running)
          .then(
            (rows) => {
              if (!rows.length) controller.abort();
            },
            () => controller.abort(),
          );
      }, 300);
      try {
        bytes = await deps.storyboard.render(
          row.composition as unknown as StoryboardComposition,
          row.format,
          controller.signal,
        );
        if (bytes.byteLength < 1 || bytes.byteLength >= storyboardLimits.bytes) throw new Error(failure);
      } catch {
        await fail(failure);
        return;
      } finally {
        clearInterval(timer);
      }
      if (ctx.owned && !(await ctx.owned())) return;
      const [staged] = await deps.db
        .update(previews)
        .set({
          staged: Buffer.from(bytes).toString("base64"),
          updatedAt: new Date(),
        })
        .where(running)
        .returning({ id: previews.id });
      if (!staged) return;
    }
    try {
      if (ctx.owned && !(await ctx.owned())) return;
      await checkOrigin(deps.db, row);
      const published: Partial<Awaited<ReturnType<typeof insertMessageWithRuns>>> = {};
      await createFileArtifact(deps, person(row.userId), row.orgId, {
        title: title(row.format),
        name: `storyboard.${row.format}`,
        contentType: mediaType(row.format),
        bytes,
        channelId: row.channelId,
        threadId: row.threadId,
        inTx: async (tx, artifact) => {
          const origin = await checkOrigin(tx, row);
          const [saved] = await tx
            .update(previews)
            .set({
              status: "succeeded",
              artifactId: artifact.id,
              staged: null,
              composition: null,
              error: null,
              updatedAt: new Date(),
            })
            .where(running)
            .returning({ id: previews.id });
          if (!saved) throw new ConflictError("Preview no longer running");
          Object.assign(
            published,
            await insertMessageWithRuns(
              tx,
              {
                orgId: row.orgId,
                channelId: row.channelId,
                threadId: row.threadId,
                author: person(row.userId),
                body: "",
                origin: "app",
                meta: { artifacts: [{ id: artifact.id, version: 1 }] },
              },
              { startRuns: false, deliver: false, route: false, kind: origin.channelKind },
            ),
          );
        },
      });
      if (deps.pubsub && published.message) {
        await publishMessageCreated(deps.pubsub, messageView(published.message));
        if (published.reopened && row.threadId) {
          await publishChannelEvent(deps.pubsub, {
            type: "thread.updated",
            channelId: row.channelId,
            threadId: row.threadId,
            change: "reopened",
            state: "open",
          });
        }
      }
    } catch (e) {
      if (e instanceof ForbiddenError || e instanceof NotFoundError) await fail(forbidden, true);
      else await fail("storyboard.publish_failed");
    }
  };
}

export async function pruneStoryboards(db: Executor, now = Date.now()) {
  const old = new Date(now - 24 * 3600_000);
  await db
    .update(previews)
    .set({ composition: null, staged: null, error: expired, status: "failed", updatedAt: new Date(now) })
    .where(
      and(
        lt(previews.updatedAt, old),
        inArray(previews.status, ["queued", "running", "failed"]),
        or(isNull(previews.leaseUntil), lt(previews.leaseUntil, new Date(now))),
        or(eq(previews.status, "queued"), eq(previews.status, "running"), isNotNull(previews.composition)),
      ),
    );
  await db
    .delete(previews)
    .where(
      and(
        lt(previews.updatedAt, new Date(now - 7 * 24 * 3600_000)),
        inArray(previews.status, ["canceled", "failed"]),
        isNull(previews.artifactId),
      ),
    );
}
