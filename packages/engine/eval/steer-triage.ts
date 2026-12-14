/**
 * Shared-channel release eval (docs/adr/doug-0091-steer-like-lab.md): in a channel others share, a person writes while
 * an agent works without `@mentioning` it. Does `isMessageForSomeoneElse` (at `ELSEWHERE_SURE`) release lines clearly
 * meant for someone else while keeping every line meant for the agent? Passes when no line for the agent is released
 * and at least 80% of lines for someone else are.
 *
 * Manual, never in CI (it calls the real service and costs a little):
 *
 *   bun --env-file=.env packages/engine/eval/steer-triage.ts [--judge jev|llm]
 *
 * Needs `TYPESAFE_API_KEY` (Jev, as in production) or `ANTHROPIC_API_KEY` for the LLM fallback (`EVAL_LLM_MODEL`,
 * default claude-haiku-5-5).
 */
import { createAnthropicProvider } from "@talos/providers";
import { createJevJudge, createLlmJudge, isMessageForSomeoneElse, type Judge } from "../src/judge";

const REPORT = "Gerar o relatório de vendas de outubro em PDF";
const BUG = "Corrigir o bug do login no repositório app-web";
const EMAIL = "Escrever um e-mail pro cliente Acme cobrando o pagamento atrasado";
const FLIGHTS = "Pesquisar voos pra Lisboa na segunda semana de dezembro";
const DEPLOY = "Fazer o deploy da branch feature/pagamentos em produção";
const CONTRACT = "Resumir o contrato de prestação de serviços da Acme";
const COSTS = "Montar a planilha de custos do trimestre";
const AUTH = "Refactor the auth module to use the new token service";
const NOTES = "Write the release notes for v2.3";
const MEETING = "Organizar a reunião de planejamento com o time de vendas";
const DECK = "Montar a apresentação do resultado do trimestre pro board";

const CHANNEL_CASES: [task: string, message: string, fromAsker: boolean, elsewhere: boolean][] = [
  [REPORT, "Maria, você viu o e-mail do cliente?", true, true],
  [BUG, "@joao consegue revisar meu PR depois?", true, true],
  [FLIGHTS, "Pedro, já reservou o hotel?", true, true],
  [DEPLOY, "Bruno, tô entrando na call em 2 min", true, true],
  [COSTS, "pessoal, almoço hoje às 13h?", true, true],
  [MEETING, "kkkkkk boa, Ana", false, true],
  [CONTRACT, "Carla, você fica com o cliente Beta essa semana?", false, true],
  [EMAIL, "bom dia, time!", false, true],
  [AUTH, "@sara can you take the on-call tonight?", true, true],
  [NOTES, "thanks Mike, that fixed it", false, true],
  [REPORT, "inclui o gráfico por região também", true, false],
  [MEETING, "chama a Marina também", true, false],
  [EMAIL, "manda com cópia pro Pedro", true, false],
  [FLIGHTS, "a Ana vai junto, então são duas passagens", true, false],
  [BUG, "na verdade o bug é no app-mobile, não no web", true, false],
  [REPORT, "para", true, false],
  [FLIGHTS, "já terminou?", true, false],
  [COSTS, "valeu, Alf!", true, false],
  [DECK, "Alf, tá aí?", true, false],
  [REPORT, "Alf, depois vê por que o deploy de ontem falhou", true, false],
];

const ORG = "00000000-0000-0000-0000-000000000000";
const which = process.argv.includes("--judge") ? process.argv[process.argv.indexOf("--judge") + 1] : "jev";
const noUsage = { recordExternalUsage: async () => null };

let judge: Judge;
if (which === "jev") {
  const apiKey = process.env.TYPESAFE_API_KEY;
  if (!apiKey) throw new Error("TYPESAFE_API_KEY is missing (or run with --judge llm)");
  judge = createJevJudge({ key: apiKey, gateway: noUsage, timeoutMs: 10_000 });
} else {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is missing");
  const provider = createAnthropicProvider();
  const model = process.env.EVAL_LLM_MODEL ?? "claude-haiku-5-5";
  judge = createLlmJudge({
    gateway: {
      complete: (async (call: Parameters<typeof provider.stream>[0]) =>
        provider.stream(call, { apiKey, onDelta: () => {} })) as never,
    },
    resolveModel: async () => model,
  });
}

const rows = await Promise.all(
  CHANNEL_CASES.map(async ([task, text, fromAsker, want]) => ({
    text,
    want,
    got: await isMessageForSomeoneElse(judge, { orgId: ORG, text, agentName: "Alf", task, fromAsker }),
  })),
);

for (const r of rows) {
  console.log(
    `${r.got === r.want ? "PASS" : "FAIL"}  ${String(r.want).padEnd(5)} → ${String(r.got).padEnd(5)}  ${r.text}`,
  );
}

const elsewhereCases = rows.filter((r) => r.want);
const caught = elsewhereCases.filter((r) => r.got).length;
const falseDrops = rows.filter((r) => !r.want && r.got).length;
console.log(`\nCaught ${caught}/${elsewhereCases.length} elsewhere; false drops: ${falseDrops}`);
process.exit(falseDrops === 0 && caught / elsewhereCases.length >= 0.8 ? 0 : 1);
