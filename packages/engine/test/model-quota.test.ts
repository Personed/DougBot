import { afterEach, expect, test } from "bun:test";
import { noPlatformCredentials } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { createGeminiProvider, type ModelRequest, PROVIDER_IDS, ProviderError } from "@talos/providers";
import type { FakeReply } from "@talos/providers/testing";
import {
  agentStatuses,
  apiFailureKey,
  cancelRun,
  clearProviderFailures,
  createCredential,
  createJobHandlers,
  createModelGateway,
  drainOutbox,
  forgetSpentModels,
  getAgentBrain,
  openPersonAgentDm,
  postPersonMessage,
  receiptsFor,
  taskManager,
  updateAgent,
} from "../src";
import { noteProviderFailure } from "../src/brains/select";
import { noteOverloadedModel, noteSpentModel } from "../src/model-quota";
import { type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  clearProviderFailures();
  forgetSpentModels();
  const fx = f;
  f = undefined;
  await fx?.close();
});

/** A provider's 429 for a model with no quota left today (docs/adr/doug-0122). */
const spent = (retryAt?: number) => {
  const error = new ProviderError("daily limit of this model reached at the provider", true, 429);
  error.quota = retryAt ? { retryAt } : {};
  return error;
};

type Reply = (model: string, request: ModelRequest) => Error | FakeReply | null;

/** The deadline for a stand-in's first output, short enough for a test to cross. */
const DEADLINE_MS = 100;
/** The same for "Automático"'s own pick, longer. */
const PICK_DEADLINE_MS = DEADLINE_MS * 5;
/** A model that takes the call and never produces anything. */
const silent = (): FakeReply => ({ chunks: [], before: new Promise(() => {}) });

async function world(model: string, reply: Reply, gemini = model.startsWith("gemini")) {
  f = await setup({ reply: (request) => reply(request.model, request) ?? { chunks: ["pronto"] } });
  const fx = f;
  const credential = gemini
    ? await createCredential(fx.db, fx.keyWrapper, fx.owner.id, fx.org.id, {
        provider: "gemini",
        label: "free",
        apiKey: "AIza-test-key",
      })
    : undefined;
  await fx.db
    .update(schema.agents)
    .set({ model, ...(credential ? { credentialId: credential.id } : {}) })
    .where(eq(schema.agents.id, fx.agent.id));
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, fx.agent.id);
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    substituteFirstOutputMs: DEADLINE_MS,
    pickFirstOutputMs: PICK_DEADLINE_MS,
  });
  const say = async (body: string) => {
    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body });
    await drainOutbox(fx.db, handlers);
  };
  const runs = () => fx.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
  const asked = () => fx.provider.calls.map((c) => c.request.model);
  return { fx, handlers, say, runs, asked };
}

test('"Automático" out of quota answers the same run with another model on the same key, and remembers', async () => {
  let first = "";
  const w = await world("auto", (model) => {
    first ||= model;
    return model === first ? spent(Date.now() + 3600_000) : null;
  });
  await w.say("oi");
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked()).toHaveLength(2);
  expect(w.asked()[1]).not.toBe(first);
  expect(new Set(w.fx.provider.calls.map((c) => c.apiKey)).size).toBe(1);
  const usage = await w.fx.db.select().from(schema.usageRecords);
  expect(usage.some((u) => u.model === w.asked()[1] && u.agentId === w.fx.agent.id)).toBe(true);
  await w.say("e agora?");
  expect(w.asked().slice(2)).not.toContain(first);
});

test('"Automático" on a model the provider says is overloaded (a long 503) answers at once with another of the key', async () => {
  let first = "";
  const w = await world("auto", (model) => {
    first ||= model;
    return model === first ? new ProviderError("The model is overloaded. Please try again later.", true, 503) : null;
  });
  await w.say("oi");
  // No park, no waiting note: the same run answers on a sibling, on the same key.
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked()).toHaveLength(2);
  expect(w.asked()[1]).not.toBe(first);
  expect(new Set(w.fx.provider.calls.map((c) => c.apiKey)).size).toBe(1);
  // The next run skips the overloaded model while it is held.
  await w.say("e agora?");
  expect(w.asked().slice(2)).not.toContain(first);
});

test("a fixed model on an overloaded provider doesn't change by itself", async () => {
  const w = await world("gemini-3.8-flash", () => new ProviderError("The model is overloaded.", true, 503));
  await w.say("oi");
  expect(new Set(w.asked())).toEqual(new Set(["gemini-3.8-flash"]));
});

test("a fixed model never changes: it waits for the reset, says until when, and a new AI wakes it at once", async () => {
  const until = Date.now() + 16 * 3600_000;
  const w = await world("claude-sonnet-5-5", (model) => (model === "claude-sonnet-5-5" ? spent(until) : null));
  await w.say("oi");
  let [run] = await w.runs();
  expect(run?.status).toBe("waiting_input");
  const notes = await w.fx.db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, w.fx.agent.id));
  expect(notes[0]?.meta).toMatchObject({
    bodyCode: "provider_wait_daily_quota",
    bodyParams: { model: "Claude Sonnet 5.5", until: new Date(until).toISOString() },
  });
  // The receipt says a spent quota with its renewal, not a provider that is down.
  const [asked] = await w.fx.db.select().from(schema.messages).where(eq(schema.messages.authorUserId, w.fx.owner.id));
  if (!asked) throw new Error("no message");
  const receipt = (await receiptsFor(w.fx.db, w.fx.org.id, [asked])).get(asked.id);
  expect(receipt?.handled[0]).toMatchObject({ outage: true, quota: { until: new Date(until).toISOString() } });
  // So does everything beside the conversation: the agent's line, its work in lists and the task manager.
  const quota = { until: new Date(until).toISOString() };
  const mine = async () =>
    (await agentStatuses(w.fx.db, w.fx.owner.id, w.fx.org.id)).find((s) => s.agentId === w.fx.agent.id);
  expect((await mine())?.status).toMatchObject({ kind: "provider_down", quota });
  expect((await mine())?.work).toMatchObject({ state: "outage", quota });
  const [task] = (await taskManager(w.fx.db, w.fx.owner.id, w.fx.org.id)).tasks;
  expect(task?.work).toMatchObject({ state: "outage", quota });
  // A new message asks once more, even with the renewal known: refused, it waits again.
  await w.say("oi?");
  expect(w.asked()).toEqual(["claude-sonnet-5-5", "claude-sonnet-5-5"]);
  expect((await w.runs()).map((r) => r.status)).toEqual(["waiting_input"]);
  await updateAgent(w.fx.db, w.fx.owner.id, w.fx.org.id, w.fx.agent.id, { model: "claude-haiku-5-5" });
  await drainOutbox(w.fx.db, w.handlers);
  [run] = await w.runs();
  expect(run?.status).toBe("done");
  expect(w.asked().at(-1)).toBe("claude-haiku-5-5");
  // What was written during the wait reaches the model with the first message, and nothing is left unread.
  const woken = JSON.stringify(w.fx.provider.calls.at(-1)?.request.messages);
  expect(woken).toContain('[ana]: oi"');
  expect(woken).toContain("[ana]: oi?");
  expect(run?.pendingMessageIds).toEqual([]);
});

test("a new message tries a parked run once, and Parar cancels it", async () => {
  const w = await world("claude-sonnet-5-5", () => spent());
  await w.say("oi");
  expect(w.asked()).toHaveLength(1);
  await w.say("oi?");
  expect(w.asked()).toHaveLength(2);
  const [run] = await w.runs();
  expect(run?.status).toBe("waiting_input");
  await cancelRun({ db: w.fx.db, pubsub: w.fx.pubsub }, w.fx.owner.id, w.fx.org.id, run?.id ?? "");
  expect((await w.runs())[0]?.status).toBe("canceled");
  // The wait's note no longer promises an answer that won't come.
  const [note] = await w.fx.db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, w.fx.agent.id));
  expect(note?.meta).toMatchObject({ bodyCode: "provider_wait_stopped" });
  expect(note?.meta).not.toHaveProperty("retrying");
  await drainOutbox(w.fx.db, w.handlers);
  expect(w.asked()).toHaveLength(2);
});

/** Google's 404 for a model it stopped giving new keys, and its 429 for one the free tier gives none of. */
const notOffered = () =>
  new ProviderError("provider rejected the request (404 not_found)", false, 404, undefined, "no longer available");
const noneOnTier = () => {
  const error = new ProviderError("daily limit of this model reached at the provider", true, 429);
  error.quota = { none: true };
  return error;
};

test("a fixed model the key can't answer with gives way to another of its maker, and the reply says which", async () => {
  const refused: Record<string, () => Error> = { "gemini-4-argon": notOffered, "gemini-4-neon": noneOnTier };
  const w = await world("gemini-4-argon", (model) => refused[model]?.() ?? null);
  await w.say("oi");
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked()).toEqual(["gemini-4-argon", "gemini-4-neon", "gemini-4-hydrogen"]);
  const replies = () => w.fx.db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, w.fx.agent.id));
  const standIn = { modelStandIn: { plan: "Gemini", from: "Gemini 4 Argon", to: "Gemini 4 Hydrogen" } };
  expect((await replies())[0]?.meta).toMatchObject(standIn);
  // The person's pick stays theirs; the next run goes straight to the one that answers, and still says so.
  await w.say("e agora?");
  expect(w.asked().slice(3)).toEqual(["gemini-4-hydrogen"]);
  expect((await replies()).map((m) => m.meta)).toEqual([
    expect.objectContaining(standIn),
    expect.objectContaining(standIn),
  ]);
  const [agent] = await w.fx.db.select().from(schema.agents).where(eq(schema.agents.id, w.fx.agent.id));
  expect(agent?.model).toBe("gemini-4-argon");
  // And the pickers are told which ones, so they offer neither.
  const view = await getAgentBrain({ db: w.fx.db }, w.fx.owner.id, w.fx.org.id, w.fx.agent.id);
  expect([...(view.lackedModels ?? [])].sort()).toEqual(["gemini-4-argon", "gemini-4-neon"]);
});

const overloaded = () => new ProviderError("The model is overloaded. Please try again later.", true, 503);

/** Work, not small talk: "Automático" answers it with the medium tier (Gemini 4 Hydrogen). */
const TASK = "monte um calendário de cinco posts para uma imobiliária nesta semana, com tema e legenda";
/** "Automático" on a free Gemini key. */
const freeGemini = (reply: Reply) => world("auto", reply, true);

/** What earlier 503s leave behind on the agent's key: the model aside and cooling down, `ago` ms since it failed. */
async function failedBefore(fx: Fixture, model: string, ago: number) {
  const [agent] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id));
  const key = apiFailureKey(fx.org.id, agent?.credentialId, model);
  noteOverloadedModel(key, Date.now() - ago);
  noteProviderFailure(key, "provider_unavailable", Date.now() - ago);
}

/** The free tier of the self-hosted test: the large tier's two models aren't given to the key. */
async function largeTierLacked(fx: Fixture) {
  const [agent] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id));
  for (const model of ["gemini-4-argon", "gemini-4-neon"])
    noteSpentModel(apiFailureKey(fx.org.id, agent?.credentialId, model), notOffered());
}

const agentNotes = (fx: Fixture) =>
  fx.db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, fx.agent.id));

test('"Automático" out of quota asks again a model that was only overloaded instead of waiting for the renewal', async () => {
  const until = Date.now() + 16 * 3600_000;
  const w = await freeGemini((model) =>
    model === "gemini-4-hydrogen" ? spent(until) : model === "gemini-3.5-flash-lite" ? null : overloaded(),
  );
  await largeTierLacked(w.fx);
  await failedBefore(w.fx, "gemini-3.8-flash", 5 * 60_000);
  await failedBefore(w.fx, "gemini-3.5-flash-lite", 60_000);
  await w.say(TASK);
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  // The one that failed longest ago first, past its cooldown, until one answers.
  expect(w.asked()).toEqual(["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.5-flash-lite"]);
  expect((await agentNotes(w.fx)).map((m) => m.body)).toEqual(["pronto"]);
  // A stand-in of "Automático" is no news about a model the person never chose.
  expect((await agentNotes(w.fx))[0]?.meta).not.toHaveProperty("modelStandIn");
});

test('"Automático" with none free starts on the overloaded model that failed longest ago, not on a spent one', async () => {
  const w = await freeGemini((model) => (model === "gemini-3.5-flash-lite" ? null : spent()));
  await largeTierLacked(w.fx);
  const [agent] = await w.fx.db.select().from(schema.agents).where(eq(schema.agents.id, w.fx.agent.id));
  for (const model of ["gemini-4-hydrogen", "gemini-3.8-flash"])
    noteSpentModel(apiFailureKey(w.fx.org.id, agent?.credentialId, model), spent(Date.now() + 3600_000));
  await failedBefore(w.fx, "gemini-3.5-flash-lite", 60_000);
  await w.say(TASK);
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked()).toEqual(["gemini-3.5-flash-lite"]);
});

test("with other models only overloaded, a run never waits on one's quota, and a new message tries again", async () => {
  const until = Date.now() + 16 * 3600_000;
  let busy = true;
  const w = await freeGemini((model) => {
    if (model === "gemini-4-hydrogen") return spent(until);
    if (model === "gemini-4-argon") return notOffered();
    if (model === "gemini-4-neon") return noneOnTier();
    return model === "gemini-3.5-flash-lite" && !busy ? null : overloaded();
  });
  await w.say(TASK);
  let [run] = await w.runs();
  expect(run?.status).toBe("waiting_input");
  expect((await agentNotes(w.fx))[0]?.meta).toMatchObject({ bodyCode: "provider_wait_down" });
  const outage = (run?.transcript as { outage?: { at: number; quota?: unknown } } | undefined)?.outage;
  expect(outage?.quota).toBeUndefined();
  expect(outage?.at).toBeLessThan(Date.now() + 5 * 60_000);
  busy = false;
  await w.say("oi?");
  [run] = await w.runs();
  expect(run?.status).toBe("done");
  expect(w.asked().at(-1)).toBe("gemini-3.5-flash-lite");
});

test("with every model of the key out of quota it waits for the renewal, and a new message still tries", async () => {
  const until = Date.now() + 16 * 3600_000;
  let empty = true;
  const w = await freeGemini(() => (empty ? spent(until) : null));
  await w.say(TASK);
  let [run] = await w.runs();
  expect(run?.status).toBe("waiting_input");
  expect((await agentNotes(w.fx))[0]?.meta).toMatchObject({ bodyCode: "provider_wait_daily_quota_key" });
  const calls = w.asked().length;
  empty = false;
  await w.say("oi?");
  [run] = await w.runs();
  expect(run?.status).toBe("done");
  expect(w.asked()).toHaveLength(calls + 1);
});

test("with every model marked out of quota, a new message asks each until one that is back answers", async () => {
  let back = false;
  const until = Date.now() + 16 * 3600_000;
  const w = await freeGemini((model) => {
    if (model === "gemini-4-argon") return notOffered();
    if (model === "gemini-4-neon") return noneOnTier();
    return back && model === "gemini-3.5-flash-lite" ? null : spent(until);
  });
  await w.say(TASK);
  expect((await w.runs()).map((r) => r.status)).toEqual(["waiting_input"]);
  // Flash-Lite is back well before the renewal it said: one message reaches it, past the others still spent.
  back = true;
  const before = w.asked().length;
  await w.say("oi?");
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  const asked = w.asked().slice(before);
  expect(asked.at(-1)).toBe("gemini-3.5-flash-lite");
  // Each once, and never one the key doesn't offer.
  expect(new Set(asked).size).toBe(asked.length);
  expect(asked).not.toContain("gemini-4-argon");
  expect(asked).not.toContain("gemini-4-neon");
});

test('a stand-in of "Automático" that says nothing in time is cut off, and the next one answers', async () => {
  const signals = new Map<string, AbortSignal | undefined>();
  const w = await freeGemini((model, request) => {
    signals.set(model, request.signal);
    if (model === "gemini-4-hydrogen") return overloaded();
    return model === "gemini-3.8-flash" ? silent() : null;
  });
  await w.say(TASK);
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked()).toEqual(["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.5-flash-lite"]);
  // The silent stream itself was aborted, and only it.
  expect(signals.get("gemini-3.8-flash")?.aborted).toBe(true);
  expect(signals.get("gemini-3.5-flash-lite")?.aborted ?? false).toBe(false);
  expect((await agentNotes(w.fx)).map((m) => m.body)).toEqual(["pronto"]);
  // The next run doesn't wait on the silent one again.
  await w.say(`${TASK}, de novo`);
  expect(w.asked().slice(3)).not.toContain("gemini-3.8-flash");
});

test("with no model left after a silent stand-in, the run waits and says so with the way out", async () => {
  const signals: (AbortSignal | undefined)[] = [];
  const w = await freeGemini((model, request) => {
    if (model === "gemini-4-hydrogen") return overloaded();
    signals.push(request.signal);
    return silent();
  });
  await largeTierLacked(w.fx);
  await w.say(TASK);
  expect((await w.runs()).map((r) => r.status)).toEqual(["waiting_input"]);
  expect(w.asked()).toEqual(["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.5-flash-lite"]);
  expect(signals.map((s) => s?.aborted)).toEqual([true, true]);
  expect((await agentNotes(w.fx)).map((m) => m.meta)).toEqual([
    expect.objectContaining({ bodyCode: "provider_wait_down" }),
  ]);
});

test('"Automático"\'s own pick that says nothing for its longer deadline is cut off, and another answers', async () => {
  const w = await freeGemini((model) => (model === "gemini-4-hydrogen" ? silent() : null));
  await w.say(TASK);
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked()).toEqual(["gemini-4-hydrogen", "gemini-3.8-flash"]);
});

test("a pick slower than a stand-in may be, and a model a person fixed, are never cut for it", async () => {
  const slow = (): FakeReply => ({ chunks: ["pronto"], before: Bun.sleep(DEADLINE_MS * 3) });
  // "Automático"'s own pick, slow to start but within its longer deadline.
  let w = await freeGemini(() => slow());
  await w.say(TASK);
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked()).toEqual(["gemini-4-hydrogen"]);
  await f?.close();
  // A model a person fixed, past both deadlines.
  w = await world("gemini-3.8-flash", () => ({ chunks: ["pronto"], before: Bun.sleep(PICK_DEADLINE_MS + 100) }));
  await w.say(TASK);
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked()).toEqual(["gemini-3.8-flash"]);
  await f?.close();
  // A stand-in that started in time and takes long to finish.
  w = await freeGemini((model) =>
    model === "gemini-4-hydrogen" ? overloaded() : { chunks: ["pron", "to"], hold: Bun.sleep(DEADLINE_MS * 3) },
  );
  await w.say(TASK);
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked()).toEqual(["gemini-4-hydrogen", "gemini-3.8-flash"]);
});

/** The one note of a wait for a spent quota: the key's, at the provider, naming no model anywhere in it. */
async function expectKeyNote(fx: Fixture) {
  const [note, ...more] = await agentNotes(fx);
  expect(more).toEqual([]);
  expect(note?.meta.bodyCode).toStartWith("provider_wait_daily_quota_key");
  expect(note?.meta.bodyParams).toMatchObject({ provider: "Gemini" });
  expect(note?.meta.bodyParams).not.toHaveProperty("model");
  expect(note?.body).toStartWith("This key's daily quota at Gemini is used up.");
  expect(note?.body).not.toMatch(/Hydrogen|Flash|Argon|Neon/);
}

test('a spent quota\'s note never names a model "Automático" tried on its own', async () => {
  const until = Date.now() + 16 * 3600_000;
  const w = await freeGemini((model) => {
    if (model === "gemini-4-argon") return notOffered();
    return model === "gemini-4-neon" ? noneOnTier() : spent(until);
  });
  await w.say(TASK);
  expect(w.asked().at(-1)).toBe("gemini-4-neon");
  await expectKeyNote(w.fx);
});

test("nor one tried in place of a fixed model the key can't answer with", async () => {
  const until = Date.now() + 16 * 3600_000;
  const w = await world("gemini-4-argon", (model) => {
    if (model === "gemini-4-argon") return notOffered();
    return model === "gemini-4-neon" ? noneOnTier() : spent(until);
  });
  await w.say("oi");
  expect(w.asked().at(-1)).not.toBe("gemini-4-argon");
  await expectKeyNote(w.fx);
});

/** A free key's day: each medium and small model's quota spent, renewing at its own time. */
const renewals = () => {
  const hour = 3600_000;
  const now = Date.now();
  return {
    "gemini-4-hydrogen": now + 16 * hour,
    "gemini-3.8-flash": now + 5 * hour,
    "gemini-3.5-flash-lite": now + 9 * hour,
  };
};

const parkedUntil = async (w: { runs: () => Promise<(typeof schema.agentRuns.$inferSelect)[]> }) => {
  const [run] = await w.runs();
  expect(run?.status).toBe("waiting_input");
  return (run?.transcript as { outage?: { at: number } } | undefined)?.outage?.at;
};

/** Google's two ways of saying it has no such model for the key. */
const notThere = {
  "a 404": notOffered,
  "words without a 404": () =>
    new ProviderError("provider rejected the request (400)", false, 400, undefined, "The model does not exist."),
};

for (const [how, refusal] of Object.entries(notThere)) {
  test(`the last refusal being a model the key doesn't offer (${how}), the run waits for the renewal`, async () => {
    const quota: Record<string, number> = renewals();
    let back = false;
    const w = await freeGemini((model) => {
      if (back) return null;
      return model === "gemini-4-argon" ? refusal() : spent(quota[model]);
    });
    // Neon already known as not given to the key: Argon is asked last.
    const [agent] = await w.fx.db.select().from(schema.agents).where(eq(schema.agents.id, w.fx.agent.id));
    noteSpentModel(apiFailureKey(w.fx.org.id, agent?.credentialId, "gemini-4-neon"), noneOnTier());
    await w.say(TASK);
    expect(w.asked().at(-1)).toBe("gemini-4-argon");
    // The one that renews first, said in the key's note.
    expect(await parkedUntil(w)).toBe(quota["gemini-3.8-flash"]);
    const [note] = await agentNotes(w.fx);
    expect(note?.meta).toMatchObject({
      bodyCode: "provider_wait_daily_quota_key",
      bodyParams: { provider: "Gemini", until: new Date(quota["gemini-3.8-flash"] ?? 0).toISOString() },
    });
    back = true;
    await w.say("e agora?");
    expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  });
}

test("a tier limit of 0 refusing last doesn't hide the renewal the others said", async () => {
  const quota: Record<string, number> = renewals();
  const w = await freeGemini((model) => {
    if (model === "gemini-4-argon") return notOffered();
    return model === "gemini-4-neon" ? noneOnTier() : spent(quota[model]);
  });
  await w.say(TASK);
  expect(w.asked().at(-1)).toBe("gemini-4-neon");
  expect(await parkedUntil(w)).toBe(quota["gemini-3.8-flash"]);
  expect((await agentNotes(w.fx))[0]?.meta).toMatchObject({ bodyCode: "provider_wait_daily_quota_key" });
});

test("a new message to a run of a fixed model the key doesn't offer asks one whose quota may be back", async () => {
  const quota: Record<string, number> = renewals();
  let back = false;
  const w = await world("gemini-4-argon", (model) => {
    if (model === "gemini-4-argon") return notOffered();
    if (model === "gemini-4-neon") return noneOnTier();
    return back ? null : spent(quota[model]);
  });
  await w.say("oi");
  await parkedUntil(w);
  // Still spent: the message tries every one that may answer, the soonest renewal first, and the run keeps waiting.
  const before = w.asked().length;
  await w.say("oi?");
  expect(await parkedUntil(w)).toBe(quota["gemini-3.8-flash"]);
  expect(w.asked().slice(before)).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-4-hydrogen"]);
  back = true;
  await w.say("e agora?");
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked().at(-1)).toBe("gemini-3.8-flash");
});

test("a wait that repeats the provider's words names no model in them", async () => {
  const words =
    "The model models/gemini-3.8-flash (Gemini 3.8 Flash) is in a conflicting state, retry on gemini-9-ultra-flash.";
  const w = await world("gemini-3.8-flash", () => new ProviderError("conflict", true, 409, undefined, words));
  await w.say("oi");
  // Its job's retries first, then the wait.
  const parked = async () => ((await w.runs())[0]?.transcript as { outage?: unknown } | null)?.outage;
  for (let i = 0; i < 8 && !(await parked()); i++) {
    await w.fx.db.update(schema.outbox).set({ nextAttemptAt: new Date() }).where(eq(schema.outbox.status, "pending"));
    await drainOutbox(w.fx.db, w.handlers);
  }
  const [note] = await agentNotes(w.fx);
  const said = "The model … (…) is in a conflicting state, retry on ….";
  expect(note?.meta).toMatchObject({ bodyCode: "provider_wait_said", bodyParams: { detail: said } });
  expect(JSON.stringify([note?.body, note?.meta.bodyParams])).not.toMatch(/gemini-|Flash/);
});

test('a failure the provider explained nothing about says so, with no "(provider error)" beside it', async () => {
  const w = await world("gemini-3.8-flash", () => new ProviderError("provider error", true, 409));
  await w.say("oi");
  // Its job's retries first, then the wait.
  const parked = async () => ((await w.runs())[0]?.transcript as { outage?: unknown } | null)?.outage;
  for (let i = 0; i < 8 && !(await parked()); i++) {
    await w.fx.db.update(schema.outbox).set({ nextAttemptAt: new Date() }).where(eq(schema.outbox.status, "pending"));
    await drainOutbox(w.fx.db, w.handlers);
  }
  const [note] = await agentNotes(w.fx);
  expect(note?.meta.bodyCode).toBe("provider_wait_failed");
  expect(note?.meta.bodyParams).toEqual({ provider: "Gemini" });
});

/** A reply that broke off with no HTTP status after some words, as an adapter reports it (`ProviderError.dropped`). */
const brokeOff = (words: string): FakeReply => ({
  chunks: [words],
  failMidStream: { dropped: true, inputTokens: 100 },
});

test('"Automático" whose reply breaks off with no status goes to another model at once, and only that reply is posted', async () => {
  const w = await freeGemini((model) =>
    model === "gemini-4-hydrogen" ? brokeOff("Metade de uma resposta que ficou pelo caminho") : null,
  );
  await w.say(TASK);
  // The same run, the same attempt: no job retry on the model that broke off.
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked()).toEqual(["gemini-4-hydrogen", "gemini-3.8-flash"]);
  expect((await agentNotes(w.fx)).map((m) => m.body)).toEqual(["pronto"]);
});

test("a model a person chose whose reply breaks off is tried again, as before", async () => {
  let broke = 0;
  const w = await world("gemini-3.8-flash", () => (broke++ === 0 ? brokeOff("Metade") : null));
  await w.fx.db
    .update(schema.agents)
    .set({ backupModels: [{ model: "gemini-3.5-flash-lite" }] })
    .where(eq(schema.agents.id, w.fx.agent.id));
  await w.say("oi");
  // The job's retry, on the same model: no backup, no sibling, and nothing held against it.
  for (let i = 0; i < 4 && (await w.runs())[0]?.status !== "done"; i++) {
    await w.fx.db.update(schema.outbox).set({ nextAttemptAt: new Date() }).where(eq(schema.outbox.status, "pending"));
    await drainOutbox(w.fx.db, w.handlers);
  }
  expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
  expect(w.asked()).toEqual(["gemini-3.8-flash", "gemini-3.8-flash"]);
  expect((await agentNotes(w.fx)).map((m) => m.body)).toEqual(["pronto"]);
});

/** Google's stream over a simulated connection: the model's first words, then what `end` does to it. */
const interactions = (model: string, words: string, end: "completes" | "resets" | "errors") => {
  const event = (data: { event_type: string } & Record<string, unknown>) =>
    `event: ${data.event_type}\ndata: ${JSON.stringify(data)}\n\n`;
  const begun =
    event({ event_type: "interaction.created", interaction: { id: "v", status: "in_progress", model } }) +
    event({ event_type: "step.start", index: 0, step: { type: "model_output" } }) +
    event({ event_type: "step.delta", index: 0, delta: { type: "text", text: words } });
  const tail =
    end === "completes"
      ? event({ event_type: "interaction.completed", interaction: { id: "v", status: "completed", model } })
      : end === "errors"
        ? event({ event_type: "error", error: { code: "api_error", message: "Internal error" } })
        : "";
  let sent = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(c) {
        if (!sent) {
          sent = true;
          c.enqueue(new TextEncoder().encode(begun + tail));
        } else if (end === "resets") c.error(new TypeError("terminated", { cause: new Error("read ECONNRESET") }));
        else c.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
};

for (const how of ["resets", "errors"] as const) {
  test(`through the Gemini adapter, a stream that ${how} mid-reply sends "Automático" to a sibling that answers`, async () => {
    const asked: string[] = [];
    const w = await freeGemini(() => null);
    const transport = (async (_url: unknown, init?: RequestInit) => {
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      asked.push(model);
      return model === "gemini-4-hydrogen"
        ? interactions(model, "Metade de uma resposta", how)
        : interactions(model, "Pronto, aqui está.", "completes");
    }) as unknown as typeof fetch;
    const gateway = createModelGateway({
      db: w.fx.db,
      keyWrappers: [w.fx.keyWrapper],
      providers: {
        ...Object.fromEntries(PROVIDER_IDS.map((id) => [id, w.fx.provider])),
        gemini: createGeminiProvider({ fetch: transport }),
      },
      platformCredentials: noPlatformCredentials,
    });
    const handlers = createJobHandlers({ ...w.fx.jobDeps, gateway });
    const dm = await openPersonAgentDm(w.fx.db, w.fx.org.id, w.fx.owner.id, w.fx.agent.id);
    await postPersonMessage({ db: w.fx.db, pubsub: w.fx.pubsub }, w.fx.owner.id, w.fx.org.id, dm.id, { body: TASK });
    await drainOutbox(w.fx.db, handlers);
    expect((await w.runs()).map((r) => r.status)).toEqual(["done"]);
    expect(asked).toEqual(["gemini-4-hydrogen", "gemini-3.8-flash"]);
    expect((await agentNotes(w.fx)).map((m) => m.body)).toEqual(["Pronto, aqui está."]);
  });
}
