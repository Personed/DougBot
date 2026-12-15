import { afterEach, expect, test } from "bun:test";
import type { StoryboardComposition, StoryboardRenderer } from "@talos/adapters/storyboard";
import { and, eq, schema } from "@talos/db";
import { compileBlock, parseBlockSpec, viewBlock } from "@talos/ui/blocks/spec";
import { createArtifact, getArtifact } from "../src/artifacts";
import { setBlockState } from "../src/block-state";
import { createOrganization } from "../src/organizations";
import { composeStoryboard, storyboardPart, storyboardTemplate } from "../src/storyboard-composition";
import {
  changeStoryboard,
  latestStoryboard,
  requestStoryboard,
  reviewStoryboard,
  STORYBOARD_JOB,
  storyboardJob,
} from "../src/storyboard-previews";
import { type Fixture, setup } from "./fixtures";

const { storyboardPreviews, outbox, messages, channels, organizations, artifacts } = schema;
const selection = { version: 1, part: "parts.0" };
const sample = "Café: “bom dia”! 100%\n'É sério' — sim.";
const specOf = (ranges: string[]) => ({
  data: { caption: sample },
  parts: [
    {
      type: "timeline",
      reviewable: true,
      items: ranges.map((time, i) => ({ time, text: i === 0 ? "{caption}" : `Cena ${i + 1}` })),
    },
  ],
});
const read = (ranges: string[]) => {
  const { parts } = viewBlock(compileBlock(parseBlockSpec(specOf(ranges))), {}, { locale: "en", thousand: "k" });
  const timeline = storyboardPart(parts, selection.part);
  if (!timeline) throw new Error("missing timeline");
  return timeline;
};
const fakeBytes = Uint8Array.from(Buffer.from("GIF89a\x01\x00\x01\x00"));

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

async function source(renderer: StoryboardRenderer, { thread = false } = {}) {
  f = await setup();
  const { db, org, owner, general, artifactDeps } = f;
  const actor = { type: "person" as const, userId: owner.id };
  const deps = { ...artifactDeps, storyboard: renderer };
  const [root] = thread
    ? await db
        .insert(messages)
        .values({
          orgId: org.id,
          channelId: general.id,
          authorType: "person",
          authorUserId: owner.id,
          body: "Roteiro",
        })
        .returning()
    : [];
  const artifact = await createArtifact(deps, actor, org.id, {
    title: "Story",
    channelId: general.id,
    threadId: root?.id ?? null,
    content: { kind: "block", spec: specOf(["0–2", "2–4"]) },
  });
  const review = () => reviewStoryboard(deps, owner.id, org.id, artifact.id, selection);
  const input = async () => {
    const { digest, rev } = await review();
    return { ...selection, digest, rev, clientRequestId: crypto.randomUUID(), format: "gif" as const };
  };
  const request = (data: Awaited<ReturnType<typeof input>>) =>
    requestStoryboard(deps, owner.id, org.id, artifact.id, data);
  const latest = () => latestStoryboard(deps, owner.id, org.id, artifact.id, selection);
  const change = (id: string, action: "retry" | "cancel") =>
    changeStoryboard(deps, owner.id, org.id, artifact.id, id, action);
  const run = async () => {
    const rows = await db.select().from(outbox).where(eq(outbox.kind, STORYBOARD_JOB)).orderBy(outbox.id);
    const job = rows.at(-1);
    if (!job) throw new Error("missing outbox job");
    await storyboardJob(deps)(job, { finalAttempt: false });
  };
  return { deps, db, org, owner, general, actor, artifact, root, input, request, latest, change, run };
}

test("preserves order and literal captions through 12 scenes and 60 seconds", () => {
  const single = composeStoryboard(read(["0–1"]), storyboardTemplate);
  expect(single.scenes).toEqual([
    { position: 0, title: "", caption: sample, seconds: 1, transition: "cut", asset: null },
  ]);
  const ranges = Array.from({ length: 12 }, (_, i) => `${i * 5}–${(i + 1) * 5}`);
  const atLimit = composeStoryboard(read(ranges), storyboardTemplate);
  expect(atLimit.seconds).toBe(60);
  expect(atLimit.scenes.map((s) => [s.position, s.seconds])).toEqual(ranges.map((_, i) => [i, 5]));
  expect(() => composeStoryboard(read([...ranges, "60–61"]), storyboardTemplate)).toThrow();
  expect(() => composeStoryboard(read(["0–61"]), storyboardTemplate)).toThrow();
});

test("rejects ambiguous times, unavailable media, unsupported templates and oversized captions", () => {
  for (const ranges of [["0"], ["0–-1"], ["0–NaN"], ["0–Infinity"], ["0–0"], ["0–2", "3–4"]]) {
    expect(() => composeStoryboard(read(ranges), storyboardTemplate)).toThrow(/consecutive positive/);
  }
  const one = read(["0–5"]);
  expect(() => composeStoryboard(one, { id: storyboardTemplate.id, version: 2 })).toThrow(/Unknown/);
  expect(() => composeStoryboard({ ...one, previewUrl: "https://example.test/media" }, storyboardTemplate)).toThrow(
    /External/,
  );
  const [scene] = one.items;
  if (!scene) throw new Error("missing scene");
  expect(() =>
    composeStoryboard({ ...one, items: [{ ...scene, text: "a\n".repeat(25) }] }, storyboardTemplate),
  ).toThrow(/captions do not fit/);
});

test("queues simultaneous repeats once, rejects a reused key, freezes captions and publishes one attachment to the same thread", async () => {
  const rendered: StoryboardComposition[] = [];
  const s = await source(
    {
      render: async (c) => {
        rendered.push(c);
        return fakeBytes;
      },
    },
    { thread: true },
  );
  const input = await s.input();
  const [a, b] = await Promise.all([s.request(input), s.request(input)]);
  expect(a.id).toBe(b.id);
  expect(await s.db.select().from(outbox).where(eq(outbox.kind, STORYBOARD_JOB))).toHaveLength(1);
  await expect(
    requestStoryboard(s.deps, s.owner.id, s.org.id, s.artifact.id, { ...input, format: "mp4" }),
  ).rejects.toMatchObject({
    code: "storyboard.request_conflict",
  });
  await setBlockState(s.deps, s.owner.id, s.org.id, s.artifact.id, {
    version: 1,
    values: { caption: "Em outra revisão" },
  });
  await s.run();
  await s.run();
  expect(rendered).toHaveLength(1);
  expect(rendered[0]?.seconds).toBe(4);
  expect(rendered[0]?.scenes[0]?.caption).toBe(sample);
  const job = (await s.latest()).job;
  expect(job?.status).toBe("succeeded");
  if (!job?.artifactId || !s.root) throw new Error("missing publication");
  const file = await getArtifact(s.deps, s.actor, s.org.id, job.artifactId);
  expect(file).toMatchObject({ inDrive: true, threadId: s.root?.id, sharing: { mode: "conversation" } });
  const rows = await s.db.select().from(messages).where(eq(messages.threadId, s.root.id));
  expect(rows).toHaveLength(1);
  expect(rows[0]?.meta).toEqual({ artifacts: [{ id: file.id, version: 1 }] });
  const other = await createOrganization(s.db, s.owner.id, { name: "Another studio" });
  await expect(getArtifact(s.deps, s.actor, other.organization.id, file.id)).rejects.toMatchObject({
    code: "not_found",
  });
});

test("stale review conflicts before queuing and disabling rendering keeps the original script", async () => {
  const s = await source({ render: async () => fakeBytes });
  const input = await s.input();
  await setBlockState(s.deps, s.owner.id, s.org.id, s.artifact.id, {
    version: 1,
    values: { caption: "Revisado" },
  });
  await expect(s.request(input)).rejects.toMatchObject({ code: "storyboard.changed" });
  expect(await s.db.select().from(outbox).where(eq(outbox.kind, STORYBOARD_JOB))).toHaveLength(0);
  const disabled = { ...s.deps, storyboard: null };
  expect(await latestStoryboard(disabled, s.owner.id, s.org.id, s.artifact.id, selection)).toEqual({
    available: false,
    job: null,
  });
  expect((await getArtifact(disabled, s.actor, s.org.id, s.artifact.id)).kind).toBe("block");
});

test("a quota failure can retry publication of the staged output without a second render", async () => {
  let calls = 0;
  const s = await source({
    render: async () => {
      calls++;
      return fakeBytes;
    },
  });
  const job = await s.request(await s.input());
  await s.db.update(organizations).set({ limitStorageBytes: 1 }).where(eq(organizations.id, s.org.id));
  await s.run();
  expect((await s.latest()).job).toMatchObject({
    status: "failed",
    error: "storyboard.publish_failed",
    artifactId: null,
  });
  expect(await s.db.select().from(artifacts).where(eq(artifacts.kind, "file"))).toHaveLength(0);
  await s.db.update(organizations).set({ limitStorageBytes: null }).where(eq(organizations.id, s.org.id));
  await s.change(job.id, "retry");
  await s.run();
  expect((await s.latest()).job?.status).toBe("succeeded");
  expect(calls).toBe(1);
});

test("recovers a staged render after the previous worker's lease expired", async () => {
  const s = await source({
    render: async () => {
      throw new Error("must not render again");
    },
  });
  const job = await s.request(await s.input());
  await s.db
    .update(storyboardPreviews)
    .set({
      status: "running",
      attempt: crypto.randomUUID(),
      leaseUntil: new Date(Date.now() - 1),
      staged: Buffer.from(fakeBytes).toString("base64"),
    })
    .where(eq(storyboardPreviews.id, job.id));
  await s.run();
  expect((await s.latest()).job).toMatchObject({ id: job.id, status: "succeeded" });
  expect(await s.db.select().from(artifacts).where(eq(artifacts.kind, "file"))).toHaveLength(1);
});

test("cancel and loss of conversation access while rendering leave no artifact", async () => {
  for (const cancel of [true, false]) {
    let begin = () => {};
    let release = () => {};
    const started = new Promise<void>((r) => {
      begin = r;
    });
    const released = new Promise<void>((r) => {
      release = r;
    });
    const s = await source({
      render: async () => {
        begin();
        await released;
        return fakeBytes;
      },
    });
    const job = await s.request(await s.input());
    const processing = s.run();
    await started;
    if (cancel) await s.change(job.id, "cancel");
    else await s.db.update(channels).set({ archivedAt: new Date() }).where(eq(channels.id, s.general.id));
    release();
    await processing;
    const [row] = await s.db.select().from(storyboardPreviews).where(eq(storyboardPreviews.id, job.id));
    expect(row).toMatchObject({ status: cancel ? "canceled" : "failed", staged: null, artifactId: null });
    expect(
      await s.db
        .select()
        .from(artifacts)
        .where(and(eq(artifacts.orgId, s.org.id), eq(artifacts.kind, "file"))),
    ).toHaveLength(0);
    await f?.close();
    f = undefined;
  }
});
