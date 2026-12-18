import { afterEach, expect, test } from "bun:test";
import type { StoryboardComposition, StoryboardRenderer } from "@talos/adapters/storyboard";
import { and, eq, schema } from "@talos/db";
import { compileBlock, parseBlockSpec, viewBlock } from "@talos/ui/blocks/spec";
import { createArtifact, deleteArtifact, getArtifact, listArtifacts, updateArtifact } from "../src/artifacts";
import { setBlockState } from "../src/block-state";
import { openDm } from "../src/dms";
import { createOrganization } from "../src/organizations";
import { blockPerson } from "../src/safety";
import {
  composeScienceStoryboard,
  composeStoryboard,
  sciencePart,
  storyboardPart,
  storyboardTemplate,
} from "../src/storyboard-composition";
import {
  changeStoryboard,
  latestStoryboard,
  requestStoryboard,
  reviewStoryboard,
  STORYBOARD_JOB,
  storyboardJob,
} from "../src/storyboard-previews";
import { addMember, type Fixture, setup } from "./fixtures";

const { storyboardPreviews, outbox, messages, channels, organizations, artifacts, threads } = schema;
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
const scienceSpec = () => ({
  parts: [
    {
      type: "note",
      text: "",
      science: {
        summary: "A reta tem inclinação e intercepto.",
        steps: ["Multiplique pela inclinação.", "Some o intercepto."],
        formula: "a*x+1",
        domain: { label: "x", unit: "1", min: -1, max: 1, step: 1 },
        output: { label: "y", unit: "1", precision: 1 },
        parameters: [{ name: "a", label: "Inclinação", unit: "1", min: 1, max: 4, step: 1, value: 2 }],
      },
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

async function source(
  renderer: StoryboardRenderer,
  {
    thread = false,
    dm = false,
    spec = specOf(["0–2", "2–4"]),
  }: { thread?: boolean; dm?: boolean; spec?: Record<string, unknown> } = {},
) {
  f = await setup();
  const { db, org, owner, general, agent, artifactDeps, platformBlobs } = f;
  const recipient = dm ? await addMember(db, org.id, "member", "Recipient") : null;
  const channel = recipient ? await openDm(db, owner.id, org.id, { userId: recipient.id }) : general;
  const actor = { type: "person" as const, userId: owner.id };
  const deps = {
    ...artifactDeps,
    storyboard: renderer,
    blockPilot: { science: new Set(["*"]), solid: new Set<string>() },
  };
  const [root] = thread
    ? await db
        .insert(messages)
        .values({
          orgId: org.id,
          channelId: channel.id,
          authorType: "person",
          authorUserId: owner.id,
          body: "Roteiro",
        })
        .returning()
    : [];
  const artifact = await createArtifact(deps, actor, org.id, {
    title: "Story",
    channelId: channel.id,
    threadId: root?.id ?? null,
    content: { kind: "block", spec },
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
  return {
    deps,
    db,
    org,
    owner,
    general,
    actor,
    agent,
    artifact,
    root,
    input,
    request,
    latest,
    change,
    run,
    platformBlobs,
    channel,
    recipient,
  };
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

test("accepts the studio's seconds suffix without changing scene order or length", () => {
  const composition = composeStoryboard(read(["00–03s", "03s–07s"]), storyboardTemplate);
  expect(composition.seconds).toBe(7);
  expect(composition.scenes.map(({ position, seconds }) => [position, seconds])).toEqual([
    [0, 3],
    [1, 4],
  ]);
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

test("composes a science note as bounded conceptual scenes", () => {
  const { parts } = viewBlock(compileBlock(parseBlockSpec(scienceSpec())), {}, { locale: "en", thousand: "k" });
  const note = sciencePart(parts, selection.part);
  if (!note) throw new Error("missing science note");
  const composition = composeScienceStoryboard(note.science, storyboardTemplate);
  expect(composition.seconds).toBe(20);
  expect(composition.scenes.map(({ position, title, seconds }) => [position, title, seconds])).toEqual([
    [0, "y", 4],
    [1, "Inclinação", 4],
    [2, "1/2", 4],
    [3, "2/2", 4],
    [4, "y", 4],
  ]);
  expect(composition.scenes[0]?.caption).toBe("A reta tem inclinação e intercepto.");
  expect(composition.scenes[1]?.caption).toBe("Inclinação = 2");
  expect(composition.scenes.at(-1)?.caption).toBe("y = a*x+1\nx: -1–1");
});

test("the largest valid science note still fits the preview template", () => {
  const long = "a".repeat(120);
  const names = ["a", "b", "c", "d"].map((letter) => letter.repeat(24));
  const spec = {
    parts: [
      {
        type: "note",
        text: "",
        science: {
          summary: "s".repeat(360),
          steps: Array.from({ length: 6 }, (_, i) => `passo ${i + 1}`),
          formula: `${names.join("+")}+x`,
          domain: { label: long, unit: "1", min: -1, max: 1, step: 1 },
          output: { label: long, unit: "1", precision: 1 },
          parameters: names.map((name) => ({
            name,
            label: long,
            unit: "1",
            min: 1,
            max: 4,
            step: 1,
            value: 2,
          })),
        },
      },
    ],
  };
  const { parts } = viewBlock(compileBlock(parseBlockSpec(spec)), {}, { locale: "en", thousand: "k" });
  const note = sciencePart(parts, selection.part);
  if (!note) throw new Error("missing science note");
  const composition = composeScienceStoryboard(note.science, storyboardTemplate);
  expect(composition.scenes).toHaveLength(12);
  expect(composition.seconds).toBe(48);
});

test("renders a science note through the same confirmed preview flow", async () => {
  const rendered: StoryboardComposition[] = [];
  const s = await source(
    {
      render: async (composition) => {
        rendered.push(composition);
        return fakeBytes;
      },
    },
    { spec: scienceSpec() },
  );
  const input = await s.input();
  await s.request(input);
  await s.run();
  expect((await s.latest()).job?.status).toBe("succeeded");
  expect(rendered).toHaveLength(1);
  expect(rendered[0]?.scenes).toHaveLength(5);
  expect(rendered[0]?.scenes[2]?.caption).toBe("Multiplique pela inclinação.");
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
    stale: false,
    blocked: false,
    job: null,
  });
  expect((await getArtifact(disabled, s.actor, s.org.id, s.artifact.id)).kind).toBe("block");
});

test("status distinguishes the current storyboard version from an older one", async () => {
  const s = await source({ render: async () => fakeBytes });
  const input = await s.input();
  const job = await s.request(input);
  await updateArtifact(
    s.deps,
    { type: "agent", agentId: s.agent.id, channelId: s.channel.id },
    s.org.id,
    s.artifact.id,
    {
      content: { kind: "block", spec: specOf(["0–3"]) },
    },
  );
  expect(await s.latest()).toMatchObject({ stale: true, job: { id: job.id } });
  expect(await latestStoryboard(s.deps, s.owner.id, s.org.id, s.artifact.id, { ...selection, version: 2 })).toEqual({
    available: true,
    stale: false,
    blocked: false,
    job: null,
  });
  await expect(s.request({ ...input, clientRequestId: crypto.randomUUID() })).rejects.toMatchObject({
    code: "storyboard.changed",
  });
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

test("the daily upload quota blocks publication without discarding the render", async () => {
  const s = await source({ render: async () => fakeBytes });
  const before = [...s.platformBlobs.objects.keys()];
  const job = await s.request(await s.input());
  await s.db.update(organizations).set({ limitUploadBytesPerDay: 1 }).where(eq(organizations.id, s.org.id));
  await s.run();
  expect((await s.latest()).job).toMatchObject({
    status: "failed",
    error: "storyboard.publish_failed",
    artifactId: null,
  });
  const [row] = await s.db.select().from(storyboardPreviews).where(eq(storyboardPreviews.id, job.id));
  expect(row?.staged).toBe(Buffer.from(fakeBytes).toString("base64"));
  expect([...s.platformBlobs.objects.keys()]).toEqual(before);
});

test("the queue limits each workspace to four and the installation to 32", async () => {
  const s = await source({ render: async () => fakeBytes });
  const input = await s.input();
  const first = await s.request(input);
  for (let i = 0; i < 3; i++) await s.request({ ...input, clientRequestId: crypto.randomUUID() });
  await expect(s.request({ ...input, clientRequestId: crypto.randomUUID() })).rejects.toMatchObject({
    code: "storyboard.busy",
  });
  expect(await s.request(input)).toEqual(first);

  const nextWorkspace = async (i: number) => {
    const { organization, general } = await createOrganization(s.db, s.owner.id, { name: `Studio ${i}` });
    const block = await createArtifact(s.deps, s.actor, organization.id, {
      title: "Another storyboard",
      channelId: general.id,
      content: { kind: "block", spec: specOf(["0–2"]) },
    });
    const { digest, rev } = await reviewStoryboard(s.deps, s.owner.id, organization.id, block.id, selection);
    return () =>
      requestStoryboard(s.deps, s.owner.id, organization.id, block.id, {
        ...input,
        digest,
        rev,
        clientRequestId: crypto.randomUUID(),
      });
  };
  for (let i = 1; i < 8; i++) {
    const request = await nextWorkspace(i);
    for (let j = 0; j < 4; j++) expect(await request()).toMatchObject({ status: "queued" });
  }
  const overflow = await nextWorkspace(8);
  await expect(overflow()).rejects.toMatchObject({ code: "storyboard.busy" });
  await s.change(first.id, "cancel");
  expect(await overflow()).toMatchObject({ status: "queued" });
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

test("publishes in a private DM and lists the same file only for its participants", async () => {
  const s = await source({ render: async () => fakeBytes }, { dm: true });
  const outsider = await addMember(s.db, s.org.id, "member", "Outsider");
  await s.request(await s.input());
  await s.run();
  const fileId = (await s.latest()).job?.artifactId;
  if (!fileId || !s.recipient) throw new Error("missing DM publication");
  const visible = (userId: string) => listArtifacts(s.db, { type: "person", userId }, s.org.id);
  expect((await visible(s.recipient.id)).map((file) => file.id)).toContain(fileId);
  expect((await visible(outsider.id)).map((file) => file.id)).not.toContain(fileId);
  await expect(getArtifact(s.deps, { type: "person", userId: outsider.id }, s.org.id, fileId)).rejects.toThrow();
  const [posted] = await s.db.select().from(messages).where(eq(messages.channelId, s.channel.id));
  expect(posted?.meta).toEqual({ artifacts: [{ id: fileId, version: 1 }] });
  const jobs = await s.db.select().from(outbox).where(eq(outbox.orgId, s.org.id));
  expect(jobs).toContainEqual(
    expect.objectContaining({ kind: "notifications.message", payload: { messageId: posted?.id } }),
  );
  expect(jobs.map((job) => job.kind)).not.toContain("message.posted");
});

test("blocking a DM keeps an existing preview readable but refuses a new one", async () => {
  const s = await source({ render: async () => fakeBytes }, { dm: true });
  if (!s.recipient) throw new Error("missing DM participant");
  const input = await s.input();
  await s.request(input);
  await s.run();
  const published = (await s.latest()).job;
  if (!published?.artifactId) throw new Error("missing published preview");
  await blockPerson(s.db, s.recipient.id, s.org.id, s.owner.id);
  expect(await s.latest()).toMatchObject({ blocked: true, job: published });
  expect(
    await latestStoryboard(s.deps, s.owner.id, s.org.id, s.artifact.id, { ...selection, part: "parts.1" }),
  ).toMatchObject({
    blocked: true,
    job: null,
  });
  expect(await s.request(input)).toEqual(published);
  expect((await getArtifact(s.deps, s.actor, s.org.id, published.artifactId)).id).toBe(published.artifactId);
  await expect(s.request({ ...input, clientRequestId: crypto.randomUUID() })).rejects.toMatchObject({
    code: "block.dm",
  });
});

test("publishing the attachment reopens a manually closed source thread", async () => {
  const s = await source({ render: async () => fakeBytes }, { thread: true });
  if (!s.root) throw new Error("missing thread root");
  await s.db.insert(threads).values({
    orgId: s.org.id,
    channelId: s.channel.id,
    rootMessageId: s.root.id,
    state: "closed",
    closedBy: s.owner.id,
    closedAt: new Date(),
  });
  await s.request(await s.input());
  await s.run();
  const [thread] = await s.db.select().from(threads).where(eq(threads.rootMessageId, s.root.id));
  expect(thread).toMatchObject({ state: "open", closedBy: null, closedAt: null });
});

test("a block created during rendering prevents the preview from reaching the DM", async () => {
  const s = await source(
    {
      render: async () => {
        if (!s.recipient) throw new Error("missing DM participant");
        await blockPerson(s.db, s.recipient.id, s.org.id, s.owner.id);
        return fakeBytes;
      },
    },
    { dm: true },
  );
  const job = await s.request(await s.input());
  const before = [...s.platformBlobs.objects.keys()];
  await s.run();
  const [row] = await s.db.select().from(storyboardPreviews).where(eq(storyboardPreviews.id, job.id));
  expect(row).toMatchObject({ status: "failed", error: "storyboard.origin_unavailable", artifactId: null });
  expect([...s.platformBlobs.objects.keys()]).toEqual(before);
  expect(await s.db.select().from(messages).where(eq(messages.channelId, s.channel.id))).toHaveLength(0);
});

test("a workspace scheduled for deletion during rendering stays read-only", async () => {
  const s = await source({
    render: async () => {
      await s.db
        .update(organizations)
        .set({ deletionDueAt: new Date(Date.now() + 60_000) })
        .where(eq(organizations.id, s.org.id));
      return fakeBytes;
    },
  });
  await s.request(await s.input());
  const put = s.platformBlobs.put;
  let writes = 0;
  s.platformBlobs.put = async (...args) => {
    writes++;
    await put(...args);
  };
  await s.run();
  expect(writes).toBe(0);
  expect((await s.latest()).job).toMatchObject({ status: "failed", error: "storyboard.origin_unavailable" });
  expect(await s.db.select().from(messages).where(eq(messages.channelId, s.channel.id))).toHaveLength(0);
});

test("trashing the origin after blob write rolls back publication and removes the orphan", async () => {
  const s = await source({ render: async () => fakeBytes });
  const job = await s.request(await s.input());
  const before = [...s.platformBlobs.objects.keys()];
  const put = s.platformBlobs.put;
  let writtenKey: string | undefined;
  s.platformBlobs.put = async (key, body, options) => {
    await put(key, body, options);
    writtenKey = key;
    await deleteArtifact(s.deps, s.owner.id, s.org.id, s.artifact.id);
  };
  await s.run();
  expect(writtenKey).toBeDefined();
  expect([...s.platformBlobs.objects.keys()]).toEqual(before);
  const [row] = await s.db.select().from(storyboardPreviews).where(eq(storyboardPreviews.id, job.id));
  expect(row).toMatchObject({
    status: "failed",
    error: "storyboard.origin_unavailable",
    artifactId: null,
    staged: null,
  });
  expect(await s.db.select().from(artifacts).where(eq(artifacts.kind, "file"))).toHaveLength(0);
  expect(await s.db.select().from(messages).where(eq(messages.channelId, s.channel.id))).toHaveLength(0);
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
