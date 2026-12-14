import { afterEach, expect, test } from "bun:test";
import { systemText } from "@talos/providers";
import {
  createJobHandlers,
  currentThreadSummary,
  drainOutbox,
  ensureThreadSummary,
  insertMessage,
  postPersonMessage,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/**
 * A long thread reads its newest messages whole and a summary of the rest. A summary that ends before the oldest
 * message read whole leaves the middle of the conversation out: the run brings it up to date before it thinks,
 * instead of answering on the old one (docs/adr/doug-0052-smart-routing.md, addendum 2026-11-24).
 */
test("a summary that leaves a gap before the messages read whole is rewritten before the run thinks", async () => {
  let n = 0;
  f = await setup({
    reply: (req) =>
      systemText(req.system).includes("short summaries") ? { chunks: [`Summary v${++n}`] } : { chunks: ["ok"] },
  });
  const say = (body: string, threadId?: string) =>
    insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      ...(threadId ? { threadId } : {}),
      author: { type: "person", userId: f.owner.id },
      body,
    });
  const root = await say("planning the launch of the Fermento campaign");
  await say("photos are due on the 28th", root.id);
  expect((await ensureThreadSummary(f.context, f.org.id, root.id, { force: true }))?.content).toBe("Summary v1");
  // Much more is said after it: the run reads only the newest few whole.
  for (let i = 0; i < 8; i++) await say(`detail ${i}: the budget stays at 6k`, root.id);
  const handlers = createJobHandlers({ ...f.jobDeps, contextMessages: 4 });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev what did we decide?",
    threadId: root.id,
  });
  await drainOutbox(f.db, handlers);
  const asked = f.provider.calls
    .map((c) => systemText(c.request.system))
    .find((s) => s.includes("Earlier in this thread"));
  expect(asked).toContain("Summary v2");
  expect(asked).not.toContain("Summary v1");
  expect((await currentThreadSummary(f.db, f.org.id, root.id))?.content).toBe("Summary v2");
});
