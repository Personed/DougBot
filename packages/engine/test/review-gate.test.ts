import { afterEach, describe, expect, test } from "bun:test";
import { type ApprovalPortal, ApprovalPortalError, createFakeApprovalPortal, type PortalJob } from "@talos/adapters";
import {
  approvedOnCard,
  createFileArtifact,
  createPortalToolSource,
  decideVideoReview,
  reviewGate,
  SEND_FOR_APPROVAL_TOOL,
  sendForReview,
  type ToolContext,
  type VideoReviewDeps,
} from "../src";
import { type Fixture, setup } from "./fixtures";

// Nothing an agent made goes up for the client's approval before the team approves it in Review (doug-0019), and the
// approved version lands on its post's card.

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const video = (name: string) =>
  createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: name,
    name,
    bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
    contentType: "video/mp4",
    channelId: f.general.id,
  });

const ctx = () => ({
  orgId: f.org.id,
  agentId: f.agent.id,
  runId: crypto.randomUUID(),
  channelId: f.general.id,
  threadRootId: "",
  triggerMessageId: "",
});

describe("the review gate", () => {
  test("send_for_approval refuses a file still in review, and sends it once approved", async () => {
    f = await setup();
    const portal = createFakeApprovalPortal({ items: [] });
    const deps: VideoReviewDeps = {
      db: f.db,
      pubsub: f.pubsub,
      artifacts: f.artifactDeps,
      engines: () => [],
      publicUrl: "https://doug.example",
      portal,
    };
    const v1 = await video("reel.mp4");
    const loose = await video("never-reviewed.mp4");
    const sent = await sendForReview(deps, ctx(), { artifactId: v1.id, title: "Reel" });

    const tools = await createPortalToolSource({ portal, artifacts: f.artifactDeps, here: async () => true }).tools({
      ...ctx(),
      db: f.db,
    } as unknown as ToolContext);
    const send = tools.find((t) => t.name === SEND_FOR_APPROVAL_TOOL);
    if (!send) throw new Error("no send tool");
    const call = (ids: string[]) =>
      send.execute({ client: "acme", type: "reel", artifact_ids: ids }, {
        ...ctx(),
        db: f.db,
        toolUseId: crypto.randomUUID(),
      } as unknown as ToolContext);

    const waiting = await call([v1.id]);
    expect(waiting.isError).toBe(true);
    expect(waiting.content).toContain("before the team approves it in Review");
    expect(waiting.content).toContain(sent.review.id);
    expect((await call([loose.id])).isError).toBe(true);
    expect(portal.uploads.size).toBe(0);

    await decideVideoReview(deps, f.owner.id, f.org.id, sent.review.id, { decision: "approve" });
    expect((await reviewGate(f.db, f.org.id, { artifactIds: [v1.id] })).unapproved).toEqual([]);
    const ok = await call([v1.id]);
    expect(ok.isError).toBeFalsy();
    expect(portal.uploads.size).toBe(1);

    // A newer version in review: the old approved file no longer goes, and neither does the new one.
    const v2 = await video("reel-v2.mp4");
    await sendForReview(deps, ctx(), { artifactId: v2.id, reviewId: sent.review.id });
    expect((await reviewGate(f.db, f.org.id, { artifactIds: [v1.id] })).unapproved).toEqual([v1.id]);
    expect((await reviewGate(f.db, f.org.id, { artifactIds: [v2.id] })).unapproved).toEqual([v2.id]);
  });

  test("the approved video goes on its post's card, once", async () => {
    f = await setup();
    const portal = createFakeApprovalPortal({ items: [] });
    const deps: VideoReviewDeps = {
      db: f.db,
      pubsub: f.pubsub,
      artifacts: f.artifactDeps,
      engines: () => [],
      publicUrl: "https://doug.example",
      portal,
    };
    const card = await portal.createCard("acme", { title: "Cole Rd → Asbury", type: "reel" });
    const v1 = await video("reel.mp4");
    const sent = await sendForReview(deps, ctx(), { artifactId: v1.id, title: "Reel" });
    const { schema, eq } = await import("@talos/db");
    await f.db
      .update(schema.videoReviews)
      .set({ portalClient: "acme", portalCard: card.id })
      .where(eq(schema.videoReviews.id, sent.review.id));

    await decideVideoReview(deps, f.owner.id, f.org.id, sent.review.id, { decision: "approve" });
    const files = async () => (await portal.cards("acme")).find((c) => c.id === card.id)?.files ?? [];
    expect(await files()).toEqual([{ id: v1.id, name: "reel.mp4" }]);
    expect(await approvedOnCard(f.db, portal, f.org.id, sent.review.id, f.owner.id)).toEqual({
      card: card.id,
      added: 0,
    });
    expect(await files()).toHaveLength(1);
  });

  test("send_for_approval removes orphan items on async failure, returns created item id if deletion fails, and survives transient poll errors", async () => {
    f = await setup();
    const base = createFakeApprovalPortal({ items: [] });
    const deps: VideoReviewDeps = {
      db: f.db,
      pubsub: f.pubsub,
      artifacts: f.artifactDeps,
      engines: () => [],
      publicUrl: "https://doug.example",
      portal: base,
    };
    const v1 = await video("tour-casa-ipe.mp4");
    const sent = await sendForReview(deps, ctx(), { artifactId: v1.id, title: "Tour Casa Ipê" });
    await decideVideoReview(deps, f.owner.id, f.org.id, sent.review.id, { decision: "approve" });

    const runSend = async (portal: ApprovalPortal) => {
      const tools = await createPortalToolSource({
        portal,
        artifacts: f.artifactDeps,
        here: async () => true,
        settle: { waitMs: 40, pollMs: 5 },
      }).tools({ ...ctx(), db: f.db } as unknown as ToolContext);
      const send = tools.find((t) => t.name === SEND_FOR_APPROVAL_TOOL);
      if (!send) throw new Error("no send tool");
      return send.execute({ client: "aurora", type: "reel", artifact_ids: [v1.id] }, {
        ...ctx(),
        db: f.db,
        toolUseId: crypto.randomUUID(),
      } as unknown as ToolContext);
    };

    // Case A: async send fails AFTER creating an item -> send_for_approval deletes it so no orphan remains.
    const createdA: { job: PortalJob | null } = { job: null };
    const portalA: ApprovalPortal = {
      ...base,
      send: async (input) => {
        createdA.job = await base.send(input);
        return { ...createdA.job, state: "sending", item: null, link: null };
      },
      job: async () => (createdA.job ? { ...createdA.job, state: "failed", error: "ffmpeg exited 1" } : null),
    };
    const outA = await runSend(portalA);
    expect(outA.isError).toBe(true);
    expect(outA.content).toContain("ffmpeg exited 1");
    expect(await base.items()).toEqual([]);

    // Case B: async send fails AFTER creating an item and deleteItem refuses -> error returns the created item id & link.
    const createdB: { job: PortalJob | null } = { job: null };
    const portalB: ApprovalPortal = {
      ...base,
      send: async (input) => {
        createdB.job = await base.send(input);
        return { ...createdB.job, state: "sending", item: null, link: null };
      },
      job: async () => (createdB.job ? { ...createdB.job, state: "failed", error: "hls step failed" } : null),
      deleteItem: async () => {
        throw new ApprovalPortalError(502, "bridge cannot delete");
      },
    };
    const outB = await runSend(portalB);
    expect(outB.isError).toBe(true);
    expect(outB.content).toContain(createdB.job?.item ?? "missing");
    expect(outB.content).toContain(createdB.job?.link ?? "missing");
    // Clean up B's item before Case C
    if (createdB.job?.item) await base.deleteItem("aurora", createdB.job.item);

    // Case C: portal.job() throws transiently once while video converts, then finishes -> succeeds with item id, no false abort.
    const createdC: { job: PortalJob | null } = { job: null };
    let pollsC = 0;
    const portalC: ApprovalPortal = {
      ...base,
      send: async (input) => {
        createdC.job = await base.send(input);
        return { ...createdC.job, state: "sending", item: null, link: null };
      },
      job: async () => {
        pollsC++;
        if (pollsC === 1) throw new ApprovalPortalError(502, "The approval portal didn't answer");
        return createdC.job;
      },
    };
    const outC = await runSend(portalC);
    expect(outC.isError).toBeFalsy();
    expect(outC.content).toContain(createdC.job?.item ?? "missing");

    // Case D: portal.job() keeps throwing 502 while job is still running -> never hides job id as an aborted send.
    const createdD: { job: PortalJob | null } = { job: null };
    const portalD: ApprovalPortal = {
      ...base,
      send: async (input) => {
        createdD.job = await base.send(input);
        return { ...createdD.job, state: "sending", item: null, link: null };
      },
      job: async () => {
        throw new ApprovalPortalError(502, "The approval portal didn't answer");
      },
    };
    const outD = await runSend(portalD);
    expect(outD.isError).toBeFalsy();
    expect(outD.content).toContain(createdD.job?.id ?? "missing");
    expect(outD.content).toContain("portal_board");
  });
});
