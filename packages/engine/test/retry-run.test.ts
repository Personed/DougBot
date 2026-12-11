import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import {
  continueRun,
  drainOutbox,
  joinChannel,
  postPersonMessage,
  retryRun,
  type Transcript,
  withRetryChoice,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

/** Dev answers once, then the run is marked failed (a provider error at its next turn), as the failure card shows it. */
async function failedRun(models: string[] = []) {
  const fx = await setup({
    reply: (req: ModelRequest) => {
      models.push(req.model);
      return { chunks: ["Lendo os logs."] };
    },
  });
  f = fx;
  const question = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body: "@dev analisa os logs",
  });
  await drainOutbox(fx.db, fx.handlers);
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, question.id));
  if (!run?.transcript) throw new Error("no run");
  await fx.db
    .update(schema.agentRuns)
    .set({ status: "failed", error: "provider_unavailable" })
    .where(eq(schema.agentRuns.id, run.id));
  return { fx, run };
}

const deps = (fx: Fixture) => ({ db: fx.db, pubsub: fx.pubsub, gateway: fx.gateway });
const runById = async (fx: Fixture, id: string) =>
  (await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, id)))[0];

describe("trying a failed turn again", () => {
  test("a new run picks the failed work up once, from a quiet notice, audited", async () => {
    const models: string[] = [];
    const { fx, run } = await failedRun(models);
    const { runId } = await retryRun(deps(fx), fx.owner.id, fx.org.id, run.id);
    const retried = await runById(fx, runId);
    expect(retried?.agentId).toBe(run.agentId);
    expect(retried?.status).toBe("queued");
    const carried = retried?.transcript as unknown as Transcript;
    expect(JSON.stringify(carried.messages)).toContain("asked you to try again");
    expect(carried.retryWith).toBeUndefined();
    const [trigger] = await fx.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, retried?.triggerMessageId ?? ""));
    expect((trigger?.meta.notice as { kind?: string } | undefined)?.kind).toBe("run_retried");
    expect(((await runById(fx, run.id))?.transcript as { retriedRunId?: string } | undefined)?.retriedRunId).toBe(
      runId,
    );
    const audits = await fx.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, fx.org.id), eq(schema.auditLog.action, "run.retried")));
    expect(audits).toHaveLength(1);
    // Once: a second press is refused, and the new run does its work.
    await expect(retryRun(deps(fx), fx.owner.id, fx.org.id, run.id)).rejects.toMatchObject({
      code: "run.not_retryable",
    });
    await drainOutbox(fx.db, fx.handlers);
    expect((await runById(fx, runId))?.status).toBe("done");
    expect(models.length).toBe(2);
  });

  test("another model holds for that run only; the agent keeps its own", async () => {
    const models: string[] = [];
    const { fx, run } = await failedRun(models);
    const other = "claude-haiku-5-5";
    const { runId } = await retryRun(deps(fx), fx.owner.id, fx.org.id, run.id, { model: other });
    const carried = (await runById(fx, runId))?.transcript as unknown as Transcript;
    expect(carried.retryWith).toEqual({ model: other });
    await drainOutbox(fx.db, fx.handlers);
    expect(models.at(-1)).toBe(other);
    const [agent] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, run.agentId));
    expect(agent?.model).not.toBe(other);
    expect(withRetryChoice({ model: "a", brainAccountId: null as string | null }, { accountId: "x" })).toEqual({
      model: "a",
      brainAccountId: "x",
    });
  });

  test("only the run's people retry it; only the owner or managers choose its AI; a running or unknown one is refused", async () => {
    const { fx, run } = await failedRun();
    const stranger = await addMember(fx.db, fx.org.id, "member", "Bia");
    await joinChannel(fx.db, stranger.id, fx.org.id, fx.general.id).catch(() => {});
    await expect(retryRun(deps(fx), stranger.id, fx.org.id, run.id)).rejects.toMatchObject({
      code: "run.retry_forbidden",
    });
    await expect(
      retryRun(deps(fx), fx.owner.id, fx.org.id, run.id, { model: "not a model at all" }),
    ).rejects.toMatchObject({ code: "run.retry_model_unknown" });
    await expect(
      retryRun(deps(fx), fx.owner.id, fx.org.id, run.id, { model: "no-such-model-9" }),
    ).rejects.toMatchObject({ code: "run.retry_model_unknown" });
    await expect(
      retryRun(deps(fx), fx.owner.id, fx.org.id, run.id, { accountId: crypto.randomUUID() }),
    ).rejects.toMatchObject({ code: "run.retry_account_unknown" });
    await fx.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, run.id));
    await expect(retryRun(deps(fx), fx.owner.id, fx.org.id, run.id)).rejects.toMatchObject({
      code: "run.not_retryable",
    });
    await expect(retryRun(deps(fx), fx.owner.id, fx.org.id, crypto.randomUUID())).rejects.toMatchObject({
      code: "not_found",
    });
  });

  test("Continuar still continues only what it did before: a failed run with no work end is not its", async () => {
    const { fx, run } = await failedRun();
    await expect(continueRun({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, run.id)).rejects.toMatchObject({
      code: "run.not_continuable",
    });
    // …and the retry is still there for it.
    expect((await retryRun(deps(fx), fx.owner.id, fx.org.id, run.id)).runId).toBeString();
  });
});
