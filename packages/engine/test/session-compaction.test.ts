import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import { customModelId, systemText, textOf } from "@talos/providers";
import {
  addChannelMember,
  buildRunContext,
  compactSession,
  createCredential,
  endpointPricesFromUsd,
  insertMessage,
  listContextItems,
  listSessions,
  type OutboxJob,
  openPersonAgentDm,
  postPersonMessage,
  reopenSession,
  SESSION_COMPACT_JOB,
  sessionSummaryRows,
  setChannelOverride,
  startSession,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine, RUNNER } from "./machine-fixtures";

/**
 * "Nova sessão" clears the conversation for everyone in it and compacts the session it closes into a summary and
 * memory (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-11-21).
 */

let f = undefined as unknown as Fixture;
afterEach(async () => {
  const open = f;
  f = undefined as unknown as Fixture;
  await open?.close();
});

const tick = () => new Promise((r) => setTimeout(r, 15));

const isCompact = (req: ModelRequest) => systemText(req.system).includes("compact a finished session");
/** The ref (m1, m2…) of the session's line holding `text`. */
const refOf = (req: ModelRequest, text: string) =>
  textOf(req.messages[0]?.content ?? "")
    .split("\n")
    .find((l) => l.includes(text))
    ?.split(" ")[0] ?? "m0";

/** What the fake summary model answers: a summary, a decision, and a fact cited from the line holding `cite`. */
function compactReply(cite: string, fact: string) {
  return (req: ModelRequest) => ({
    chunks: [
      JSON.stringify({
        title: "Fornecedor e prazo",
        summary: "Ana registrou o fornecedor principal e combinou o prazo de entrega.",
        decisions: ["Comprar só do fornecedor principal"],
        open_items: ["Confirmar o frete"],
        asks: [{ who: "Ana", what: "registrar o fornecedor" }],
        items: [
          {
            kind: "fact",
            subject: "fornecedor principal",
            content: fact,
            confidence: 0.9,
            sources: [refOf(req, cite)],
          },
          { kind: "fact", subject: "sem fonte", content: "Inventado.", confidence: 0.9, sources: ["m99"] },
        ],
      }),
    ],
  });
}

/** Fixture whose summary model answers `compact`, everything else "ok"; `calls` counts the compactions asked. */
async function world(compact: (req: ModelRequest) => { chunks: string[] }) {
  const calls: ModelRequest[] = [];
  f = await setup({
    reply: (req) => {
      if (!isCompact(req)) return { chunks: ["ok"] };
      calls.push(req);
      return compact(req);
    },
  });
  return calls;
}

async function say(userId: string, channelId: string, body: string) {
  const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, channelId, { body });
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.orgId, f.org.id), eq(schema.agentRuns.triggerMessageId, message.id)));
  await tick();
  return { message, run };
}

const finish = (runId: string | undefined) =>
  f.db
    .update(schema.agentRuns)
    .set({ status: "done" })
    .where(eq(schema.agentRuns.id, runId ?? ""));

/** The compaction jobs queued, oldest first. */
const compactJobs = () =>
  f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, SESSION_COMPACT_JOB)))
    .orderBy(schema.outbox.createdAt);

/** Runs one compaction job's handler as the outbox would (`attempts`: its attempt). */
async function runJob(job: OutboxJob, options: { attempts?: number; finalAttempt?: boolean } = {}) {
  const handler = f.handlers[SESSION_COMPACT_JOB];
  if (!handler) throw new Error("no handler");
  await handler(
    { ...job, attempts: options.attempts ?? 1 },
    { finalAttempt: options.finalAttempt ?? false, owned: async () => true, failed: () => {} },
  );
}

const contextOf = async (run: typeof schema.agentRuns.$inferSelect) => {
  const c = await buildRunContext(f.db, run, f.agent, { maxMessages: 30 });
  return { messages: JSON.stringify(c.messages), system: c.system.map((b) => b.text).join("\n\n") };
};

describe("Nova sessão: who it clears", () => {
  test("in a DM it is the person's new session with the agent; the next run starts without the earlier messages", async () => {
    await world(compactReply("Bolt Peças", "O fornecedor principal é a Bolt Peças."));
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const before = await say(f.owner.id, dm.id, "O fornecedor é a Bolt Peças, prazo de 10 dias");
    await finish(before.run?.id);

    const started = await startSession(f.db, f.owner.id, f.org.id, dm.id);
    expect(started).toMatchObject({ current: true, startedBy: { id: f.owner.id }, summary: null });
    await tick();
    const after = await say(f.owner.id, dm.id, "Bom dia, monta o relatório");
    if (!after.run) throw new Error("no run");
    const fresh = await contextOf(after.run);
    expect(fresh.messages).toContain("monta o relatório");
    expect(fresh.messages).not.toContain("prazo de 10 dias");
  });

  test("in a channel it is one boundary for everyone, announced on their screens", async () => {
    await world(compactReply("lançar", "O lançamento é dia 12."));
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const cara = await addMember(f.db, f.org.id, "member", "Cara");
    for (const p of [bia, cara]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: p.id });
    const old = await say(bia.id, f.general.id, "@dev vamos lançar dia 12, anota");
    await finish(old.run?.id);

    const events = f.listen(f.general.id);
    await startSession(f.db, cara.id, f.org.id, f.general.id, { pubsub: f.pubsub });
    await tick();
    expect(events).toContainEqual(
      expect.objectContaining({ type: "conversation.session", change: "started", startedByUserId: cara.id }),
    );
    // Everyone reads the same current session, started by Cara.
    const [current] = await listSessions(f.db, bia.id, f.org.id, f.general.id);
    expect(current).toMatchObject({ current: true, startedBy: { id: cara.id, name: "Cara" } });

    // Bia didn't press the pencil, and her agent's next run in the channel starts fresh too.
    const next = await say(bia.id, f.general.id, "@dev e agora, o que falta?");
    if (!next.run) throw new Error("no run");
    expect((await contextOf(next.run)).messages).not.toContain("dia 12");
  });

  test("only who may write there starts one (an administrator always), refused in lay words", async () => {
    await world(compactReply("x", "x"));
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    await setChannelOverride(
      f.db,
      f.owner.id,
      f.org.id,
      f.general.id,
      { target: { type: "person", id: bia.id }, allow: [], deny: ["post"] },
      { pubsub: f.pubsub },
    );
    await expect(startSession(f.db, bia.id, f.org.id, f.general.id)).rejects.toMatchObject({
      code: "session.not_allowed",
    });
    await expect(reopenSession(f.db, bia.id, f.org.id, f.general.id, null)).rejects.toMatchObject({
      code: "session.not_allowed",
    });
    // Someone outside the conversation isn't even told it exists.
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    await expect(startSession(f.db, bia.id, f.org.id, dm.id)).rejects.toThrow();
    // The owner, denied posting too, still clears it: administrators always may.
    await setChannelOverride(
      f.db,
      f.owner.id,
      f.org.id,
      f.general.id,
      { target: { type: "person", id: f.owner.id }, allow: [], deny: ["post"] },
      { pubsub: f.pubsub },
    );
    expect(await startSession(f.db, f.owner.id, f.org.id, f.general.id)).toMatchObject({ current: true });
  });
});

describe("Nova sessão: compaction", () => {
  test("the closed session becomes a summary and memory seen only in its conversation; the next run reads the summary, not the messages", async () => {
    const calls = await world(compactReply("Bolt Peças", "O fornecedor principal é a Bolt Peças."));
    const caio = await addMember(f.db, f.org.id, "member", "Caio");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: caio.id });
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const before = await say(f.owner.id, dm.id, "O fornecedor é a Bolt Peças, prazo de 10 dias");
    await finish(before.run?.id);
    await startSession(f.db, f.owner.id, f.org.id, dm.id);

    // One job per closed session, keyed by the boundary; the row waits for it.
    const jobs = await compactJobs();
    expect(jobs).toHaveLength(1);
    expect((await sessionSummaryRows(f.db, f.org.id, dm.id)).map((r) => r.status)).toEqual(["pending"]);
    expect((await listSessions(f.db, f.owner.id, f.org.id, dm.id))[1]?.summary?.status).toBe("pending");

    await runJob(jobs[0] as OutboxJob);
    expect(calls).toHaveLength(1);
    const [row] = await sessionSummaryRows(f.db, f.org.id, dm.id);
    expect(row).toMatchObject({ status: "done", title: "Fornecedor e prazo", items: 1, sessionId: null });
    expect(row?.digest).toMatchObject({
      decisions: ["Comprar só do fornecedor principal"],
      openItems: ["Confirmar o frete"],
    });

    // The summary is the conversation's memory, and the cited fact went into memory: both only where the DM is, and
    // the workspace's business (never carried to the agent's copies elsewhere). The uncited one was dropped.
    const items = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.orgId, f.org.id));
    const summary = items.find((i) => i.kind === "thread_summary");
    const fact = items.find((i) => i.kind === "fact");
    expect(summary).toMatchObject({ channelIds: [dm.id], reach: "here", id: row?.itemId });
    expect(summary?.content).toContain("Confirmar o frete");
    expect(fact).toMatchObject({
      content: "O fornecedor principal é a Bolt Peças.",
      channelIds: [dm.id],
      reach: "here",
    });
    expect(fact?.evidence.map((e) => e.type)).toEqual(["human"]);
    expect(items.some((i) => i.content === "Inventado.")).toBe(false);
    // Someone who doesn't read the DM doesn't see what it learned.
    expect((await listContextItems(f.db, caio.id, f.org.id)).some((i) => i.id === fact?.id)).toBe(false);
    expect((await listContextItems(f.db, f.owner.id, f.org.id)).some((i) => i.id === fact?.id)).toBe(true);

    // "Sessões anteriores" shows it.
    const earlier = (await listSessions(f.db, f.owner.id, f.org.id, dm.id)).find((s) => !s.current);
    expect(earlier?.summary).toMatchObject({
      status: "done",
      title: "Fornecedor e prazo",
      openItems: ["Confirmar o frete"],
    });

    // The next session reads the summary, never the raw messages.
    await tick();
    const after = await say(f.owner.id, dm.id, "Qual era o prazo mesmo?");
    if (!after.run) throw new Error("no run");
    const next = await contextOf(after.run);
    expect(next.system).toContain("# Earlier sessions here");
    expect(next.system).toContain("fornecedor principal e combinou o prazo");
    expect(next.system).toContain("Confirmar o frete");
    expect(next.messages).not.toContain("prazo de 10 dias");
    expect(next.system).not.toContain("prazo de 10 dias");
  });

  test("idempotent: the job again (or a second worker) changes nothing; an empty session needs no model", async () => {
    const calls = await world(compactReply("Bolt", "O fornecedor principal é a Bolt Peças."));
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const before = await say(f.owner.id, dm.id, "O fornecedor é a Bolt Peças");
    await finish(before.run?.id);
    await startSession(f.db, f.owner.id, f.org.id, dm.id);
    const [job] = await compactJobs();
    await runJob(job as OutboxJob);
    const count = async () =>
      (await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.orgId, f.org.id))).length;
    const items = await count();
    await runJob(job as OutboxJob, { attempts: 2 });
    expect(calls).toHaveLength(1);
    expect(await count()).toBe(items);

    // A new session right away closes an empty one: done with no model call.
    await startSession(f.db, f.owner.id, f.org.id, dm.id);
    const jobs = await compactJobs();
    expect(jobs).toHaveLength(2);
    await runJob(jobs[1] as OutboxJob);
    expect(calls).toHaveLength(1);
    expect((await sessionSummaryRows(f.db, f.org.id, dm.id)).map((r) => r.status)).toEqual(["done", "empty"]);
  });

  test("a failure leaves the session closed, says failed at once and retries; a try that works makes it done", async () => {
    let answer = "not json";
    const calls = await world(() => ({ chunks: [answer] }));
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const before = await say(f.owner.id, dm.id, "Anota: reunião às 15h");
    await finish(before.run?.id);
    await startSession(f.db, f.owner.id, f.org.id, dm.id);
    const [job] = await compactJobs();
    await expect(runJob(job as OutboxJob)).rejects.toThrow();
    // Still closed: the new session is current and the agent starts fresh.
    const sessions = await listSessions(f.db, f.owner.id, f.org.id, dm.id);
    // Failed at once (the apps' quiet line, never "writing" forever), and tried again by the outbox.
    expect(sessions.map((s) => [s.current, s.summary?.status ?? null])).toEqual([
      [true, null],
      [false, "failed"],
    ]);
    // A retry that works writes it.
    answer = JSON.stringify({
      title: "Reunião",
      summary: "Ana marcou a reunião.",
      decisions: [],
      open_items: [],
      asks: [],
      items: [],
    });
    await runJob(job as OutboxJob, { attempts: 2 });
    expect((await sessionSummaryRows(f.db, f.org.id, dm.id))[0]?.status).toBe("done");
    expect(calls).toHaveLength(2);

    // One that never works says so at its last attempt.
    answer = "still not json";
    const next = await say(f.owner.id, dm.id, "Outra coisa");
    await finish(next.run?.id);
    await startSession(f.db, f.owner.id, f.org.id, dm.id);
    const jobs = await compactJobs();
    await expect(runJob(jobs[1] as OutboxJob, { attempts: 8, finalAttempt: true })).rejects.toThrow();
    expect((await sessionSummaryRows(f.db, f.org.id, dm.id)).map((r) => r.status)).toEqual(["done", "failed"]);
  });

  test("a run at work keeps working in the old session; the compaction waits for its report and keeps it", async () => {
    const calls = await world(compactReply("custa 50", "O item X custa 50."));
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const working = await say(f.owner.id, dm.id, "Pesquisa o preço do item X");
    if (!working.run) throw new Error("no run");
    const started = await startSession(f.db, f.owner.id, f.org.id, dm.id);
    expect(started?.heldRunIds).toEqual([working.run.id]);
    await tick();
    // It reports after the boundary, in the session it started in.
    await f.db.transaction((tx) =>
      insertMessage(tx, {
        orgId: f.org.id,
        channelId: dm.id,
        author: { type: "agent", agentId: f.agent.id, runId: working.run?.id ?? "", hop: 1 },
        body: "Pronto: o item X custa 50",
      }),
    );
    expect((await contextOf(working.run)).messages).toContain("Pesquisa o preço do item X");

    const [job] = await compactJobs();
    // Still at work: the job comes back later (retryable), the row waits.
    await expect(runJob(job as OutboxJob)).rejects.toMatchObject({ retryable: true });
    expect(calls).toHaveLength(0);
    await finish(working.run.id);
    await runJob(job as OutboxJob, { attempts: 2 });
    expect(textOf(calls[0]?.messages[0]?.content ?? "")).toContain("custa 50");
    expect((await sessionSummaryRows(f.db, f.org.id, dm.id))[0]).toMatchObject({ status: "done", items: 1 });

    // The new session's runs don't read the old run's report.
    const fresh = await say(f.owner.id, dm.id, "Oi de novo");
    if (!fresh.run) throw new Error("no run");
    expect((await contextOf(fresh.run)).messages).not.toContain("custa 50");
  });

  test("a run waiting on a person doesn't hold the summary: it is written right away", async () => {
    const calls = await world(compactReply("Pesquisa", "O item X está em pesquisa."));
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const waiting = await say(f.owner.id, dm.id, "Pesquisa o preço do item X");
    // It waits on someone's approval (or an answer, or a connection), maybe for days.
    await f.db
      .update(schema.agentRuns)
      .set({ status: "waiting_approval" })
      .where(eq(schema.agentRuns.id, waiting.run?.id ?? ""));
    const started = await startSession(f.db, f.owner.id, f.org.id, dm.id);
    expect(started?.heldRunIds).toEqual([waiting.run?.id ?? ""]);
    const [job] = await compactJobs();
    await runJob(job as OutboxJob);
    expect(calls).toHaveLength(1);
    expect((await sessionSummaryRows(f.db, f.org.id, dm.id))[0]?.status).toBe("done");
  });
});

describe("Nova sessão: compaction with no API key (docs/adr/doug-0056-conversation-sessions.md)", () => {
  const SUMMARY = JSON.stringify({
    title: "Reunião",
    summary: "Ana marcou a reunião das 15h.",
    decisions: ["Reunião às 15h"],
    open_items: [],
    asks: [],
    items: [],
  });

  test("no model can be called: failed at once, retried, and done once a key answers again", async () => {
    const calls = await world(() => ({ chunks: [SUMMARY] }));
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const before = await say(f.owner.id, dm.id, "Anota: reunião às 15h");
    await finish(before.run?.id);
    await startSession(f.db, f.owner.id, f.org.id, dm.id);
    const [job] = await compactJobs();
    // No key of the workspace's, no plan, no house AI: nothing to call.
    await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    const error = await runJob(job as OutboxJob).catch((e: unknown) => e);
    expect((error as Error).name).toBe("SummaryUnavailableError");
    expect((error as { retryable?: boolean }).retryable).toBe(true);
    expect(calls).toHaveLength(0);
    expect((await sessionSummaryRows(f.db, f.org.id, dm.id))[0]?.status).toBe("failed");
    // The key comes back: the next try writes it.
    await f.db.update(schema.providerCredentials).set({ revokedAt: null });
    await runJob(job as OutboxJob, { attempts: 2 });
    const [row] = await sessionSummaryRows(f.db, f.org.id, dm.id);
    expect([row?.status, row?.title, row?.lastError ?? null]).toEqual(["done", "Reunião", null]);
  });

  test("a workspace endpoint's key alone (custom, ADR 0146): its own model writes it, as the agents answer", async () => {
    const calls = await world(() => ({ chunks: [SUMMARY] }));
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const before = await say(f.owner.id, dm.id, "Anota: reunião às 15h");
    await finish(before.run?.id);
    await startSession(f.db, f.owner.id, f.org.id, dm.id);
    // The catalog's keys go: the workspace thinks only through its endpoint.
    await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    const cred = await createCredential(
      f.db,
      f.keyWrapper,
      f.owner.id,
      f.org.id,
      {
        provider: "custom",
        label: "OpenGateway",
        apiKey: "gw-key-1234567",
        endpoint: {
          style: "openai",
          baseURL: "https://gw.example/v1",
          models: [{ id: "llama-4", prices: endpointPricesFromUsd({ input: 1, output: 2 }) }],
        },
      },
      { net: { allowPrivate: false, resolveHost: async () => ["93.184.216.34"] } },
    );
    const [job] = await compactJobs();
    await runJob(job as OutboxJob);
    const [row] = await sessionSummaryRows(f.db, f.org.id, dm.id);
    expect([row?.status, row?.title]).toEqual(["done", "Reunião"]);
    expect(calls.map((c) => c.model)).toEqual([customModelId(cred.id, "llama-4")]);
  });

  test("subscriptions only: the agent's plan writes it on its computer (brain.route), no key needed", async () => {
    const calls = await world(() => ({ chunks: ["never"] }));
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const before = await say(f.owner.id, dm.id, "Anota: reunião às 15h");
    await finish(before.run?.id);
    await startSession(f.db, f.owner.id, f.org.id, dm.id);
    await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Laptop",
      ...RUNNER,
      exec: true,
    });
    await f.db
      .update(schema.agents)
      .set({ brain: "claude_code", machineId, ownerUserId: f.owner.id })
      .where(eq(schema.agents.id, f.agent.id));
    const asked: Record<string, unknown>[] = [];
    const machines = {
      status: async () => ({ online: true, paused: false, execAllowed: true, access: { tools: { claude: true } } }),
      call: async (_id: string, request: Record<string, unknown>) => {
        asked.push(request);
        return { json: JSON.parse(SUMMARY), usage: { input: 50, output: 5, cacheRead: 0, cacheWrite: 0 } };
      },
    } as unknown as NonNullable<Parameters<typeof compactSession>[0]["machines"]>;
    const [summary] = await sessionSummaryRows(f.db, f.org.id, dm.id);
    const res = await compactSession(
      { ...f.context, pubsub: f.pubsub, machines },
      { orgId: f.org.id, summaryId: summary?.id ?? "" },
    );
    expect(res.status).toBe("compacted");
    expect(asked.map((a) => [a.op, a.kind])).toEqual([["brain.route", "claude_code"]]);
    expect(String(asked[0]?.prompt)).toContain("reunião às 15h");
    expect(calls).toHaveLength(0);
    expect((await sessionSummaryRows(f.db, f.org.id, dm.id))[0]?.summary).toBe("Ana marcou a reunião das 15h.");
  });
});
