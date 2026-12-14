/**
 * The run clock in conversation runs (docs/adr/doug-0167-run-clock.md): long requests sent to an agent in a DM, with
 * the clock off (today's conversations) and on (`runClock: "all"`), through the real engine path (prompt, Tool
 * Gateway, tool loop, the turn's end). The agent thinks on a real model; every judgment is the fake one, so both arms
 * differ only by the clock. The step limit is set tight (`--cap`) so it binds, and Continuar on its own is off.
 * Manual, never in CI (it calls the model and costs cents).
 *
 *   DEEPSEEK_API_KEY=… bun packages/engine/eval/run-clock.ts [--model deepseek-flash] [--cap 12] [--repeat 2]
 *   GEMINI_API_KEY=…   bun packages/engine/eval/run-clock.ts --model gemini-3.5-flash-lite --pace 4500
 *
 * Per request and arm it records how many of the asked deliverables were made, whether the run met its step limit,
 * whether the last reply says what is left (when work is left), model calls and tokens. The clock is worth turning on
 * for conversations only if it finishes at least as much, meets the limit less often and costs no more. The JSON
 * report goes to `eval/out/` (ignored by git).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, schema } from "@talos/db";
import { createModelProviders, type ModelResult } from "@talos/providers";
import { MODEL_CATALOG } from "@talos/providers/catalog";
import { createJobHandlers, drainOutbox, postPersonMessage } from "../src";
import { turnsWorld } from "./turns";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const model = arg("model") ?? "deepseek-flash";
const cap = Math.max(4, Number(arg("cap") ?? 12));
const repeat = Math.max(1, Number(arg("repeat") ?? 2));
const pace = Number(arg("pace") ?? 0);
const only = arg("only")?.split(",");
const providerId = MODEL_CATALOG[model]?.provider;
if (!providerId) {
  console.error(`Unknown model ${model}.`);
  process.exit(1);
}
const keyVar = `${providerId.toUpperCase()}_API_KEY`;
const key = process.env[keyVar] ?? "";
if (!key) {
  console.error(`${keyVar} is missing.`);
  process.exit(1);
}
const found = createModelProviders()[providerId];
if (!found) throw new Error(`no provider ${providerId}`);
const real = found;

interface Case {
  id: string;
  body: string;
  /** Tools that make one deliverable, and how many deliverables were asked. */
  makes: string[];
  asked: number;
}

/** Each asks for more separate pieces of work than fit easily in `cap` steps with a tool search or two. */
const CASES: Case[] = [
  {
    id: "tarefas-lancamento",
    body: "cria uma tarefa separada pra cada item do lançamento da Hamburgueria Gallindo: 1) fotos do combo, 2) roteiro do reels, 3) post de carrossel, 4) anúncio no ifood, 5) treinamento da equipe, 6) cardápio novo impresso, 7) parceria com influenciador local, 8) avaliação depois de 30 dias. cada uma com prazo e uma linha de descrição",
    makes: ["create_issue"],
    asked: 8,
  },
  {
    id: "roteiros-semana",
    body: "escreve 5 roteiros curtos de reels pra semana da hamburgueria (seg a sex), um arquivo por dia salvo no drive, e no fim me manda a lista dos 5",
    makes: ["create_artifact", "create_document"],
    asked: 5,
  },
  {
    id: "kit-investidor",
    body: "monta o kit pro investidor da hamburgueria: uma planilha com as vendas (jan 42 mil, fev 39 mil, mar 47 mil, abr 51 mil), uma apresentação curta de 5 slides, um documento de uma página com a tese, e uma tarefa pra eu revisar tudo sexta",
    makes: ["create_spreadsheet", "create_presentation", "create_document", "create_artifact", "create_issue"],
    asked: 4,
  },
];

/** One model call at a time, paced where asked, again on a 429/503. */
async function stream(request: Parameters<typeof real.stream>[0], options: Parameters<typeof real.stream>[1]) {
  for (let i = 0; ; i++) {
    if (pace) await Bun.sleep(pace);
    try {
      return await real.stream({ ...request, model }, { ...options, apiKey: key });
    } catch (error) {
      if (i >= 5) throw error;
      await Bun.sleep(15_000 * (i + 1));
    }
  }
}

const LEFT = /\b(falta|faltam|ficou|ficaram|restam|resta|pendente|não deu|continuar|continuo|left|remaining)\b/i;
const rows: Record<string, unknown>[] = [];
for (let n = 0; n < repeat; n++) {
  for (const c of CASES.filter((x) => !only || only.includes(x.id))) {
    for (const clock of [false, true]) {
      const w = await turnsWorld();
      try {
        const handlers = createJobHandlers({
          ...w.jobDeps,
          maxToolTurns: cap,
          // The test world's 1000 is cut by a thinking model's first call; production gives room.
          maxOutputTokens: 16_000,
          autoContinue: 0,
          runClock: clock ? "all" : "unattended",
        });
        const results: ModelResult[] = [];
        w.provider.stream = async (request, options) => {
          const result = await stream(request, options);
          results.push(result);
          return result;
        };
        const started = Date.now();
        await postPersonMessage({ db: w.db, pubsub: w.pubsub }, w.owner.id, w.org.id, w.dm.id, { body: c.body });
        await drainOutbox(w.db, handlers);
        const called = results.flatMap((r) =>
          r.content.flatMap((b) =>
            b.type === "tool_use" ? [b.name === "use_tool" ? String(b.input.tool) : b.name] : [],
          ),
        );
        const posted = (await w.db.select().from(schema.messages).where(eq(schema.messages.channelId, w.dm.id))).filter(
          (m) => m.authorType === "agent" && !m.meta.notice && !m.meta.ack,
        );
        const last = posted.at(-1);
        const made = Math.min(c.asked, called.filter((t) => c.makes.includes(t)).length);
        const metLimit = posted.some((m) => Boolean(m.meta.stepLimit));
        const saidLeft = made < c.asked ? LEFT.test(last?.body ?? "") : true;
        const tokens = results.reduce(
          (s, r) => ({ input: s.input + r.usage.inputTokens, output: s.output + r.usage.outputTokens }),
          { input: 0, output: 0 },
        );
        console.log(
          `${clock ? "on " : "off"} ${c.id}${repeat > 1 ? ` #${n + 1}` : ""}: made ${made}/${c.asked} · limit=${metLimit} · saidLeft=${saidLeft} · calls=${results.length} · in=${tokens.input} out=${tokens.output}`,
        );
        rows.push({
          case: c.id,
          clock,
          run: n + 1,
          made,
          asked: c.asked,
          complete: made >= c.asked,
          metLimit,
          saidLeft,
          calls: results.length,
          ...tokens,
          ms: Date.now() - started,
          called,
          last: last?.body ?? "",
        });
      } catch (error) {
        console.log(`ERR ${clock ? "on " : "off"} ${c.id}: ${String(error).slice(0, 200)}`);
        rows.push({ case: c.id, clock, run: n + 1, error: String(error) });
      } finally {
        await w.close();
      }
    }
  }
}

const arm = (on: boolean) => rows.filter((r) => r.clock === on && !r.error);
const sum = (on: boolean, k: string) => arm(on).reduce((s, r) => s + Number(r[k] ?? 0), 0);
const summary = Object.fromEntries(
  [false, true].map((on) => [
    on ? "clock" : "noClock",
    {
      runs: arm(on).length,
      complete: `${arm(on).filter((r) => r.complete).length}/${arm(on).length}`,
      deliverables: `${sum(on, "made")}/${sum(on, "asked")}`,
      metStepLimit: arm(on).filter((r) => r.metLimit).length,
      saidWhatIsLeft: `${arm(on).filter((r) => r.saidLeft).length}/${arm(on).length}`,
      modelCalls: sum(on, "calls"),
      inputTokens: sum(on, "input"),
      outputTokens: sum(on, "output"),
      errors: rows.filter((r) => r.clock === on && r.error).length,
    },
  ]),
);
console.log(JSON.stringify({ model, cap, repeat, summary }, null, 2));
const out = join(import.meta.dir, "out");
mkdirSync(out, { recursive: true });
const file = join(out, `run-clock-${model}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(file, JSON.stringify({ model, cap, repeat, summary, rows }, null, 2));
console.log(`report: ${file}`);
