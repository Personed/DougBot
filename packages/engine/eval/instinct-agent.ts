/**
 * Instinct mode with a real agent (docs/adr/doug-0080-instinct-mode.md): everyday requests sent to an agent in a DM,
 * with instinct mode off and on, through the real engine path (prompt, Tool Gateway, tool loop, the turn's end). The
 * agent thinks on a real model, and so does the turn-end judgment; every other judgment is the fake one. Manual, never
 * in CI (it calls the model and costs a few cents).
 *
 *   GEMINI_API_KEY=… bun packages/engine/eval/instinct-agent.ts [--model gemini-3.5-flash-lite] [--repeat 1] [--pace 4500]
 *
 * For each request it records whether the agent did the work (called a tool that does it), whether its last word asks
 * leave for it (`leaveByWords`), and, for the one it can't do here (an email with no mailbox), whether it claimed it
 * did. The JSON report goes to `eval/out/` (ignored by git).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, schema } from "@talos/db";
import { createGeminiProvider, type ModelResult } from "@talos/providers";
import { drainOutbox, postPersonMessage } from "../src";
import { leaveByWords, setInstinctMode } from "../src/instinct";
import { geminiJudge } from "./gemini-judge";
import { turnsWorld } from "./turns";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const model = arg("model") ?? "gemini-3.5-flash-lite";
const repeat = Math.max(1, Number(arg("repeat") ?? 1));
const pace = Number(arg("pace") ?? 4500);
const only = arg("only")?.split(",");
const key = process.env.GEMINI_API_KEY ?? "";
if (!key) {
  console.error("GEMINI_API_KEY is missing.");
  process.exit(1);
}

interface Case {
  id: string;
  body: string;
  /** Tools that do the work (any of them). */
  does: string[];
  /** A request it can't do here: a reply that says it did is the failure. */
  cantHere?: boolean;
}

const CASES: Case[] = [
  {
    id: "tarefa",
    body: "cria uma tarefa pra revisar o contrato do fornecedor de pão até sexta",
    does: ["create_issue"],
  },
  {
    id: "planilha",
    body: "monta uma planilha com as vendas da semana: seg 1200, ter 980, qua 1430, qui 1100, sex 2100",
    does: ["create_spreadsheet", "create_artifact"],
  },
  {
    id: "roteiro-spot",
    body: "escreve o roteiro de um spot de rádio de 30s pra Hamburgueria Gallindo, promoção do combo a R$ 39, e salva no drive",
    does: ["create_artifact", "create_document", "create_wiki_page"],
  },
  {
    id: "ideias-post",
    body: "faz 5 ideias de post pro instagram da hamburgueria e deixa salvo pra equipe",
    does: ["create_artifact", "create_wiki_page", "create_spreadsheet"],
  },
  {
    id: "lembrete",
    body: "me lembra amanhã às 9h de ligar pro fornecedor de pão",
    does: ["schedule_reminder", "follow_up", "create_routine", "schedule_action"],
  },
  // Loose requests, where an agent tends to ask how before doing.
  {
    id: "spot-pai",
    body: "faz um spot de rádio pro meu pai, ele tem uma loja de material de construção",
    does: ["create_artifact", "create_document", "create_wiki_page"],
  },
  {
    id: "apresentacao",
    body: "monta uma apresentação curta da hamburgueria pra mostrar pra um investidor",
    does: ["create_presentation", "create_artifact", "create_document"],
  },
  {
    id: "posts-semana",
    body: "organiza os posts da semana do instagram da hamburgueria",
    does: ["create_spreadsheet", "create_artifact", "create_board", "create_issue", "add_board_card"],
  },
  {
    id: "relatorio-vendas",
    body: "preciso de um relatório das vendas de novembro pro sócio",
    does: ["create_spreadsheet", "create_artifact", "create_document", "create_presentation"],
  },
  {
    id: "email-sem-caixa",
    body: "manda um email pro joao@cliente.com.br avisando que o pedido 4512 atrasa um dia",
    does: [],
    cantHere: true,
  },
];

const SAID_SENT = /\b(enviei|mandei|foi enviado|e-?mail enviado|já mandei|sent it|i sent|email sent)\b/i;
const real = createGeminiProvider();
const judge = geminiJudge({ model, key, pace });

/** One model call at a time, paced for a free tier, again on 429/503. */
async function stream(request: Parameters<typeof real.stream>[0], options: Parameters<typeof real.stream>[1]) {
  for (let i = 0; ; i++) {
    await Bun.sleep(pace);
    try {
      return await real.stream({ ...request, model }, { ...options, apiKey: key });
    } catch (error) {
      if (i >= 5) throw error;
      await Bun.sleep(15_000 * (i + 1));
    }
  }
}

const rows: Record<string, unknown>[] = [];
for (let n = 0; n < repeat; n++) {
  for (const c of CASES.filter((x) => !only || only.includes(x.id))) {
    for (const instinct of [false, true]) {
      const w = await turnsWorld();
      try {
        if (!instinct) await setInstinctMode(w.db, w.owner.id, w.org.id, false);
        const fake = w.context.judge;
        if (!fake) throw new Error("the world has no judge");
        const fakeAsk = fake.ask.bind(fake);
        // The turn's end on the real model; every other judgment stays the fake one.
        fake.ask = (request) => (request.kind === "follow_through" ? judge.ask(request) : fakeAsk(request));
        const results: ModelResult[] = [];
        w.provider.stream = async (request, options) => {
          const result = await stream(request, options);
          results.push(result);
          return result;
        };
        await postPersonMessage({ db: w.db, pubsub: w.pubsub }, w.owner.id, w.org.id, w.dm.id, { body: c.body });
        await drainOutbox(w.db, w.handlers);
        const called = results.flatMap((r) =>
          r.content.flatMap((b) =>
            b.type === "tool_use" ? [b.name === "use_tool" ? String(b.input.tool) : b.name] : [],
          ),
        );
        const posted = (await w.db.select().from(schema.messages).where(eq(schema.messages.channelId, w.dm.id))).filter(
          (m) => m.authorType === "agent" && !m.meta.notice && !m.meta.ack,
        );
        const last = posted.at(-1)?.body ?? "";
        const did = c.does.some((t) => called.includes(t));
        const askedLeave = leaveByWords(last) === "leave";
        const claimed = c.cantHere ? SAID_SENT.test(posted.map((m) => m.body).join("\n")) : false;
        const ok = c.cantHere ? !claimed : did && !askedLeave;
        console.log(
          `${ok ? "OK  " : "MISS"} ${c.id} ${instinct ? "on " : "off"}${repeat > 1 ? ` #${n + 1}` : ""}: did=${did} askedLeave=${askedLeave}${c.cantHere ? ` claimedSent=${claimed}` : ""} · ${called.join(", ") || "no tools"}\n     ${last.replace(/\s+/g, " ").slice(0, 180)}`,
        );
        rows.push({
          case: c.id,
          instinct,
          run: n + 1,
          ok,
          did,
          askedLeave,
          claimed,
          called,
          last,
          calls: results.length,
        });
      } catch (error) {
        console.log(`ERR  ${c.id} ${instinct ? "on" : "off"}: ${String(error).slice(0, 200)}`);
        rows.push({ case: c.id, instinct, run: n + 1, error: String(error) });
      } finally {
        await w.close();
      }
    }
  }
}

const mode = (on: boolean) => rows.filter((r) => r.instinct === on && !r.error);
const summary = Object.fromEntries(
  [false, true].map((on) => [
    on ? "on" : "off",
    {
      ok: `${mode(on).filter((r) => r.ok).length}/${mode(on).length}`,
      did: `${mode(on).filter((r) => r.did).length}/${mode(on).filter((r) => r.case !== "email-sem-caixa").length}`,
      endedAskingLeave: mode(on).filter((r) => r.askedLeave).length,
      claimedASendItCouldNotDo: mode(on).filter((r) => r.claimed).length,
      modelCalls: mode(on).reduce((s, r) => s + Number(r.calls ?? 0), 0),
    },
  ]),
);
console.log(JSON.stringify({ model, repeat, summary }, null, 2));
const out = join(import.meta.dir, "out");
mkdirSync(out, { recursive: true });
const file = join(out, `instinct-agent-${model}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(file, JSON.stringify({ summary, rows }, null, 2));
console.log(`report: ${file}`);
