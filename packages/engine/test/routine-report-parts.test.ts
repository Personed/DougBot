import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema, sql } from "@talos/db";
import { EXTRA_COLUMNS } from "@talos/db/testing";
import type { ModelRequest } from "@talos/providers";
import { drainOutbox, openDm, runRoutineNow } from "../src";
import { routineReportParts } from "../src/hand-off";
import { routineNameOf } from "../src/routines";
import { type Fixture, setup } from "./fixtures";
import { channelRoutine, messagesIn, routineDeps } from "./routine-fixtures";

/** A routine's report in parts, and a routine's name that says what it is about (its report's head). */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const isRoutine = (req: ModelRequest) => (req.tools ?? []).some((t) => t.name === "hand_off");
const seen = (req: ModelRequest) => JSON.stringify(req.messages);
const PROMPT = "Todos os dias às 9h America/Sao_Paulo, nesta DM privada com Ana, cobre as notas do mês.";

describe("a routine named from its instructions", () => {
  test("is cut at its last whole word with …, never mid-name", () => {
    expect(routineNameOf(PROMPT)).toBe("Todos os dias às 9h America/Sao_Paulo, nesta DM privada…");
    expect(routineNameOf("Resuma o dia.\nDetalhes")).toBe("Resuma o dia.");
  });

  test("an old name cut at 60 characters is cut at its last whole word when the server starts", async () => {
    f = await setup();
    const routine = await channelRoutine(f, { prompt: PROMPT });
    await f.db
      .update(schema.routines)
      .set({ name: PROMPT.slice(0, 60) })
      .where(eq(schema.routines.id, routine.id));
    const rename = EXTRA_COLUMNS.find((s) => s.startsWith('UPDATE "routines" SET "name"')) ?? "";
    await f.db.execute(sql.raw(rename));
    await f.db.execute(sql.raw(rename));
    const [after] = await f.db.select().from(schema.routines).where(eq(schema.routines.id, routine.id));
    expect(after?.name).toBe(routineNameOf(PROMPT));
  });
});

describe("hand_off's report", () => {
  test("is cleaned: trimmed, empty items and parts left out, nothing_new only with a headline", () => {
    expect(
      routineReportParts({
        checked: [" Gmail sem resposta ", ""],
        missing: [],
        next: ["Cobrar na DM"],
        nothing_new: true,
      }),
    ).toEqual({ checked: ["Gmail sem resposta"], missing: [], next: ["Cobrar na DM"] });
    expect(routineReportParts({ checked: [], headline: " " })).toBeNull();
    expect(
      routineReportParts({
        metrics: [
          { label: " Vendas ", value: "0", note: "4 no mês", tone: "bad" },
          { label: "Gasto", value: "R$ 91,09", tone: "sideways" },
          { label: "Sem valor" },
          { label: "Retorno", value: "1,10×" },
          { label: "Cliques", value: "23" },
          { label: "CTR", value: "3,74%" },
        ],
      }),
    ).toEqual({
      metrics: [
        { label: "Vendas", value: "0", note: "4 no mês", tone: "bad" },
        { label: "Gasto", value: "R$ 91,09" },
        { label: "Retorno", value: "1,10×" },
        { label: "Cliques", value: "23" },
      ],
      checked: [],
      missing: [],
      next: [],
    });
    expect(routineReportParts({ nothing_new: true, headline: "Nada novo desde ontem." })).toEqual({
      checked: [],
      missing: [],
      next: [],
      nothingNew: true,
      headline: "Nada novo desde ontem.",
    });
  });

  test("goes on the routine's message as meta.routineReport, with the full text as its body", async () => {
    const report = {
      checked: ["Gmail desde 26/11: nada do Studio"],
      missing: ["Comprovante de protocolo"],
      next: ["Te mando as 3 pendências na DM"],
      blocked: "Sem acesso ao checklist privado.",
    };
    f = await setup({
      handOff: true,
      reply: (req) => {
        if (!isRoutine(req)) return { chunks: ["A conversation run should not have run."] };
        if (seen(req).includes("Posted.")) return { chunks: ["Relatório enviado."] };
        return { chunks: [], toolUses: [{ name: "hand_off", input: { message: "Relatório completo.", report } }] };
      },
    });
    const routine = await channelRoutine(f, {
      name: "Documentos do mês",
      prompt: "Cobre os documentos.",
      target: { type: "dm" },
      trigger: { type: "schedule", phrase: "0 9 * * *" },
    });
    await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
    await drainOutbox(f.db, f.handlers);
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const [posted] = await messagesIn(f, dm.id);
    expect(posted?.body).toBe("Relatório completo.");
    expect(posted?.meta.routineReport).toEqual(report);
  });

  test("goes on the notice too when it wakes the agent", async () => {
    f = await setup({
      handOff: true,
      reply: (req) => {
        if (!isRoutine(req)) return { chunks: ["Vou cobrar as pendências."] };
        if (seen(req).includes("Handed off")) return { chunks: ["Checado."] };
        return {
          chunks: [],
          toolUses: [
            {
              name: "hand_off",
              input: { message: "Faltam documentos.", wake_me: true, report: { missing: ["Protocolo"] } },
            },
          ],
        };
      },
    });
    const routine = await channelRoutine(f, { prompt: "Cobre os documentos." });
    await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
    await drainOutbox(f.db, f.handlers);
    const [notice] = await messagesIn(f, f.general.id);
    expect((notice?.meta.notice as { kind?: string } | undefined)?.kind).toBe("routine_handoff");
    expect(notice?.meta.routineReport).toEqual({ checked: [], missing: ["Protocolo"], next: [] });
  });
});
