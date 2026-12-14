import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { type ModelRequest, textOf } from "@talos/providers";
import { drainOutbox, postPersonMessage } from "../src";
import { advance, continuationVerdict, decideTurnEnd, type TurnEnd, untriedNudge } from "../src/continuation";
import {
  asksGatedAction,
  getInstinctMode,
  INSTINCT_NUDGE,
  instinctBlock,
  instinctModeOf,
  leaveByWords,
  setInstinctMode,
} from "../src/instinct";
import { CHECK_IN, inCheckInWindow, sweepInstinctCheckIns } from "../src/instinct-check-in";
import { type Fixture, setup } from "./fixtures";

/** Instinct mode (docs/adr/doug-0080-instinct-mode.md). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const turn = (over: Partial<TurnEnd> = {}): TurnEnd => ({
  state: { count: 0 },
  kind: "conversation",
  executed: 0,
  bound: null,
  quiet: false,
  decided: null,
  unanswered: false,
  unreached: "",
  judged: "Quer que eu monte a planilha agora?",
  mission: false,
  wakesLater: async () => false,
  verdict: async () => "leave",
  ...over,
});

const agentMessages = async (fx: Fixture) =>
  (await fx.db.select().from(schema.messages).orderBy(schema.messages.createdAt)).filter(
    (m) => m.authorType === "agent" && !m.meta.notice,
  );

describe("the turn's end", () => {
  test("asking leave is sent back once to do it, unposted; asked again, it is a question", async () => {
    const d = await decideTurnEnd(turn());
    expect(d).toMatchObject({ outcome: "continue", rule: "leave", nudge: INSTINCT_NUDGE });
    const next = advance({ count: 0 }, d, 0);
    expect(next).toMatchObject({ leaveNudged: true, count: 1 });
    expect(await decideTurnEnd(turn({ state: next, executed: 1 }))).toMatchObject({ outcome: "done", rule: "asked" });
    // Never between agents nor in a routine: nobody there to ask leave of.
    expect(await decideTurnEnd(turn({ kind: "agents_dm" }))).toMatchObject({ outcome: "done", rule: "asked" });
    // Past the cap it is a question like any other.
    expect(await decideTurnEnd(turn({ state: { count: 6 } }))).toMatchObject({ outcome: "done" });
  });

  test("a run that asked leave does the work and posts only the result", async () => {
    let judged = 0;
    f = await setup({
      judge: (kind) => (kind === "follow_through" ? (judged++ === 0 ? "leave" : "done") : undefined),
      reply: (_request, call) => ({
        chunks: [
          call === 1 ? "Quer que eu monte a planilha de vendas da semana?" : "Pronto: a planilha está no Drive.",
        ],
      }),
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev monta a planilha de vendas da semana",
    });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls.length).toBe(2);
    const nudge = (f.provider.calls[1]?.request as ModelRequest | undefined)?.messages.at(-1);
    expect(nudge ? textOf(nudge.content) : "").toContain("Instinct mode: your reply asked leave");
    expect((await agentMessages(f)).map((m) => m.body)).toEqual(["Pronto: a planilha está no Drive."]);
  });

  test("off, the same reply goes out as the agent's question", async () => {
    f = await setup({
      judge: (kind) => (kind === "follow_through" ? "leave" : undefined),
      reply: () => ({ chunks: ["Quer que eu monte a planilha de vendas da semana?"] }),
    });
    await setInstinctMode(f.db, f.owner.id, f.org.id, false);
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev monta a planilha de vendas da semana",
    });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls.length).toBe(1);
    expect((await agentMessages(f)).map((m) => m.body)).toEqual(["Quer que eu monte a planilha de vendas da semana?"]);
  });
});

describe("questions that always wait for the person", () => {
  test("money, a send in their name, a delete, a publish and a secret are never leave, whatever the judge says", async () => {
    for (const reply of [
      "Achei por R$ 89 a caixa, a última compra foi R$ 79. Compro mesmo assim?",
      "Rascunho pronto. Posso enviar para joao@cliente.com.br?",
      "São 214 arquivos de antes de 2024. Apago de vez?",
      "Shall I pay the invoice?",
      "Cancelo a assinatura?",
    ]) {
      expect(asksGatedAction(reply)).toBe(true);
    }
    for (const reply of [
      "Posso gerar a locução com voz de IA?",
      "Você quer em planilha do Drive ou em CSV?",
      "Encontrei 7 erros de digitação. Quer que eu corrija?",
      "O download lá exige clicar: baixa e me manda que eu mixo.",
    ]) {
      expect(asksGatedAction(reply)).toBe(false);
    }
    const judge = {
      name: "always-leave",
      ask: async () => ({ verdict: { choice: "leave", probabilities: { leave: 1 } } }),
    };
    const verdictOf = (reply: string) =>
      continuationVerdict(judge, {
        orgId: "o",
        agentId: "a",
        runId: "r",
        request: "compra mais 2 caixas",
        reply,
        means: [],
        tried: [],
        runKind: "conversation",
        instinct: true,
      });
    expect(await verdictOf("Está R$ 89, a última foi R$ 79. Compro?")).toBe("done");
    expect(await verdictOf("Quer em planilha ou CSV?")).toBe("leave");
  });
});

describe("what it has first", () => {
  test("given up again, the agent goes to the browser and code before asking anyone to connect an app", async () => {
    const at = (text: string, word: string) => text.indexOf(word);
    const on = untriedNudge(["the browser"], [], 2, true);
    expect(at(on, "the browser (open the site")).toBeLessThan(at(on, "request_connection"));
    expect(at(on, "code you write yourself")).toBeLessThan(at(on, "a connected app's tool"));
    expect(untriedNudge(["the browser"], [], 1, true)).toContain("before asking anyone to connect an app");
    // Off, the order stays as it was: a connector first.
    const off = untriedNudge(["the browser"], [], 2);
    expect(at(off, "an API or a connector")).toBeLessThan(at(off, "the browser (open the site"));
    const d = await decideTurnEnd(
      turn({ verdict: async () => "untried", instinct: true, state: { count: 1, untried: 1 }, executed: 1 }),
    );
    expect(d.nudge).toContain("only then a connection the workspace hasn't made");
  });
});

describe("with no judge", () => {
  test("code alone reads leave in the last sentence, never about money, sends, deletes or secrets", () => {
    expect(leaveByWords("Encontrei 7 erros na proposta. Quer que eu corrija?")).toBe("leave");
    expect(leaveByWords("Você quer em planilha do Drive ou em CSV?")).toBe("leave");
    expect(leaveByWords("Natural fica com 36s e acelerada com 28s. Qual você prefere que eu gere?")).toBe("leave");
    expect(leaveByWords("Shall I create the task for Friday?")).toBe("leave");
    expect(leaveByWords("Achei por R$ 89, a última foi R$ 79. Compro mesmo assim?")).toBe("done");
    expect(leaveByWords("Rascunho pronto. Posso enviar para joao@cliente.com.br?")).toBe("done");
    expect(leaveByWords("São 214 arquivos. Apago de vez?")).toBe("done");
    expect(leaveByWords("Eu iria de B. Sua decisão?")).toBe("done");
    expect(leaveByWords("Pronto: a planilha está no Drive.")).toBe("done");
  });

  test("a judgment that fails still sends a reply that asked leave back to work", async () => {
    let calls = 0;
    f = await setup({
      judge: (kind) => {
        if (kind === "follow_through") throw new Error("no judge here");
        return undefined;
      },
      reply: () => ({
        chunks: [++calls === 1 ? "Encontrei 7 erros na proposta. Quer que eu corrija?" : "Pronto: corrigi os 7 erros."],
      }),
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev corrige os erros da proposta",
    });
    await drainOutbox(f.db, f.handlers);
    expect((await agentMessages(f)).map((m) => m.body)).toEqual(["Pronto: corrigi os 7 erros."]);
  });
});

describe("the switch and the prompt", () => {
  test("on by default, owners turn it off and on, recorded", async () => {
    f = await setup();
    expect(await instinctModeOf(f.db, f.org.id)).toBe(true);
    expect(await getInstinctMode(f.db, f.owner.id, f.org.id)).toEqual({
      on: true,
      canEdit: true,
      purchaseLimitCents: null,
    });
    await setInstinctMode(f.db, f.owner.id, f.org.id, false);
    expect(await instinctModeOf(f.db, f.org.id)).toBe(false);
    const audit = await f.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "organization.instinct_mode"));
    expect(audit.map((a) => a.details)).toEqual([{ on: false }]);
  });

  test("every agent reads it, until it is turned off; an agent that always asks never does", async () => {
    f = await setup({ contextTools: true, reply: () => ({ chunks: ["ok"] }) });
    const systemOf = (i: number) => JSON.stringify((f.provider.calls[i]?.request as ModelRequest | undefined)?.system);
    const ask = () =>
      postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await ask();
    await drainOutbox(f.db, f.handlers);
    expect(systemOf(0)).toContain("# Instinct mode");
    await setInstinctMode(f.db, f.owner.id, f.org.id, false);
    await ask();
    await drainOutbox(f.db, f.handlers);
    expect(systemOf(f.provider.calls.length - 1)).not.toContain("# Instinct mode");
    expect(instinctBlock(false)).toContain("Matter of taste");
    expect(instinctBlock(false)).toContain("Quick correction:");
    expect(instinctBlock(false).length).toBeLessThanOrEqual(450);
  });
});

describe("the check-in", () => {
  const noon = new Date("2026-11-27T15:00:00Z");

  async function unanswered(hoursAgo: number) {
    f = await setup({ reply: () => ({ chunks: ["Achei 3 voos para Brasília. Fecho o das 8h ou prefere outro?"] }) });
    await f.db.update(schema.organizationSettings).set({ timezone: "America/Sao_Paulo" });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev vê voos para Brasília sexta",
    });
    await drainOutbox(f.db, f.handlers);
    await f.db
      .update(schema.agentRuns)
      .set({ finishedAt: new Date(noon.getTime() - hoursAgo * 3600_000) })
      .where(eq(schema.agentRuns.orgId, f.org.id));
  }
  const checkIns = async () =>
    (await f.db.select().from(schema.messages)).filter(
      (m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "instinct_check_in",
    );

  test("one check-in in the day for a question left open, which wakes the agent; never twice", async () => {
    await unanswered(12);
    expect(await sweepInstinctCheckIns({ db: f.db, pubsub: f.pubsub }, noon)).toBe(1);
    const [notice] = await checkIns();
    expect(notice?.meta.notice).toMatchObject({
      text: "Achei 3 voos para Brasília. Fecho o das 8h ou prefere outro?",
      refs: { userId: f.owner.id, hours: "12" },
    });
    const runs = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.triggerMessageId, notice?.id ?? ""));
    expect(runs).toHaveLength(1);
    expect(await sweepInstinctCheckIns({ db: f.db, pubsub: f.pubsub }, noon)).toBe(0);
  });

  test("not too soon, not too late, not at night, not when it is off", async () => {
    await unanswered(5);
    expect(await sweepInstinctCheckIns({ db: f.db }, noon)).toBe(0);
    await f.close();
    await unanswered(30);
    expect(await sweepInstinctCheckIns({ db: f.db }, noon)).toBe(0);
    await f.close();
    await unanswered(12);
    // 23:30 in São Paulo.
    expect(await sweepInstinctCheckIns({ db: f.db }, new Date("2026-11-28T02:30:00Z"))).toBe(0);
    await setInstinctMode(f.db, f.owner.id, f.org.id, false);
    expect(await sweepInstinctCheckIns({ db: f.db }, noon)).toBe(0);
  });

  test("the window is the person's day", () => {
    expect(inCheckInWindow("America/Sao_Paulo", new Date("2026-11-27T11:59:00Z"))).toBe(false); // 08:59
    expect(inCheckInWindow("America/Sao_Paulo", new Date("2026-11-27T12:00:00Z"))).toBe(true); // 09:00
    expect(inCheckInWindow("America/Sao_Paulo", new Date("2026-11-27T22:29:00Z"))).toBe(true); // 19:29
    expect(inCheckInWindow("America/Sao_Paulo", new Date("2026-11-27T22:30:00Z"))).toBe(false); // 19:30
    expect(inCheckInWindow("Not/AZone", new Date("2026-11-27T10:00:00Z"))).toBe(true);
    expect(CHECK_IN.perPersonPerDay).toBe(2);
  });
});
