import { afterEach, describe, expect, test } from "bun:test";
import { channelTopic } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  addRunStep,
  createLiveFile,
  createLiveFileToolSource,
  drainOutbox,
  fileCommentLine,
  fileCommentOf,
  NotFoundError,
  openFileConversation,
  postPersonMessage,
  setFileComment,
  settleRunComments,
  type ToolSource,
  ValidationError,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { liveDocsFor } from "./live-fixtures";

/**
 * Comments the agent carries out (docs/adr/doug-0152-comments-the-agent-carries-out.md): a message of a live file's
 * conversation that points at part of the file and is a comment stays open until the run it woke changes the file, or
 * a person resolves it.
 */

let f: Fixture;
afterEach(async () => {
  const open = f as Fixture | undefined;
  f = undefined as unknown as Fixture;
  await open?.close();
});

const messageOf = async (id: string) =>
  (await f.db.select().from(schema.messages).where(eq(schema.messages.id, id)))[0];

async function commentOnDocument() {
  const deps = { db: f.db, pubsub: f.pubsub };
  const byDev = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id, threadId: null };
  const doc = await createLiveFile(f.artifactDeps, byDev, f.org.id, { kind: "document", title: "Relatório" });
  const at = await openFileConversation(f.artifactDeps, f.owner.id, f.org.id, doc.id);
  const heard: unknown[] = [];
  f.pubsub.subscribe(channelTopic(at.channelId), (e) => heard.push(e));
  const sent = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
    body: "@dev deixa este parágrafo mais curto",
    threadId: at.rootId,
    liveRef: { artifactId: doc.id, selection: { label: "Trecho", text: "Vendas cresceram", block: "b1" } },
    comment: true,
  });
  return { deps, doc, at, sent, heard };
}

describe("comments on a live file the agent carries out (doug-0152)", () => {
  test("a comment is open, the agent reads it as one, and only a run that changed the file closes it", async () => {
    f = await setup({ reply: () => ({ chunks: ["Encurtei o parágrafo."] }) });
    const { deps, sent, at, heard } = await commentOnDocument();
    expect(fileCommentOf(sent.meta)).toEqual({ state: "open" });

    await drainOutbox(f.db, f.handlers);
    const request = JSON.stringify(f.provider.calls.at(-1)?.request);
    expect(request).toContain("This is a comment on the file");

    // The run only talked: the comment stays open.
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.channelId, at.channelId));
    if (!run) throw new Error("no run");
    expect(run.status).toBe("done");
    expect(fileCommentOf((await messageOf(sent.id))?.meta)?.state).toBe("open");

    // A failed edit doesn't count; a good one does.
    await addRunStep(f.db, run, "tool_result", { name: "edit_document", isError: true });
    expect(await settleRunComments(deps, run, [sent.id])).toEqual([]);
    await addRunStep(f.db, run, "tool_result", { name: "edit_document" });
    expect(await settleRunComments(deps, run, [sent.id])).toEqual([sent.id]);
    const done = fileCommentOf((await messageOf(sent.id))?.meta);
    expect(done).toMatchObject({ state: "done", doneBy: { type: "agent", id: f.agent.id } });
    expect(heard).toContainEqual(
      expect.objectContaining({ type: "message.comment", messageId: sent.id, comment: done }),
    );
    // Once done, it isn't closed twice, and the agent no longer reads it as a request.
    expect(await settleRunComments(deps, run, [sent.id])).toEqual([]);
    expect(fileCommentLine((await messageOf(sent.id))?.meta)).toBe("");
  });

  test("the run a comment woke changes the document with its tool, and the comment is done", async () => {
    let source: ToolSource | null = null;
    const lazy: ToolSource = { name: "live-files", tools: async (ctx) => (source ? source.tools(ctx) : []) };
    let docId = "";
    let edited = false;
    f = await setup({
      toolSources: [lazy],
      // The turn that has the document's tools edits it once, then says so.
      reply: (req) => {
        const offered = JSON.stringify(req.tools ?? []).includes("edit_document");
        if (!offered || edited) return { chunks: ["Encurtei."] };
        edited = true;
        return {
          chunks: [],
          toolUses: [
            { name: "edit_document", input: { file: docId, ops: [{ op: "append", markdown: "Vendas: +12%." }] } },
          ],
        };
      },
    });
    const docs = liveDocsFor(f, "a");
    source = createLiveFileToolSource({ artifacts: f.artifactDeps, live: docs });
    try {
      const deps = { db: f.db, pubsub: f.pubsub };
      const byDev = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id, threadId: null };
      const doc = await createLiveFile(f.artifactDeps, byDev, f.org.id, { kind: "document", title: "Relatório" });
      docId = doc.id;
      const at = await openFileConversation(f.artifactDeps, f.owner.id, f.org.id, doc.id);
      const sent = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
        body: "@dev acrescenta o número de vendas",
        threadId: at.rootId,
        liveRef: { artifactId: doc.id },
        comment: true,
      });
      await drainOutbox(f.db, f.handlers);
      expect(edited).toBe(true);
      expect(fileCommentOf((await messageOf(sent.id))?.meta)).toMatchObject({
        state: "done",
        doneBy: { type: "agent", id: f.agent.id },
      });
    } finally {
      source = null;
      await docs.stop();
    }
  });

  test("a person reopens and resolves it; who doesn't read the file can't", async () => {
    f = await setup();
    const { deps, sent } = await commentOnDocument();
    expect(await setFileComment(deps, f.owner.id, f.org.id, sent.id, "done")).toMatchObject({
      state: "done",
      doneBy: { type: "person", id: f.owner.id },
    });
    expect(await setFileComment(deps, f.owner.id, f.org.id, sent.id, "open")).toEqual({ state: "open" });
    expect(fileCommentOf((await messageOf(sent.id))?.meta)).toEqual({ state: "open" });

    // A message that isn't a comment.
    const plain = await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, { body: "oi" });
    await expect(setFileComment(deps, f.owner.id, f.org.id, plain.id, "done")).rejects.toBeInstanceOf(NotFoundError);
  });

  test("a comment points at part of a live file", async () => {
    f = await setup();
    await expect(
      postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
        body: "comentário solto",
        comment: true,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
