/**
 * Conversation-layer eval: browser hand-off reply intent on the real cheap model or Jev.
 *
 * - `handoff`: a person answers an agent's browser help request in the chat;
 *   `handoffReplyIntent` (waits.ts) tells done / failed / other.
 *
 * Manual, never in CI (it calls the real model and costs a little):
 *
 *   bun --env-file=.env packages/engine/eval/conversation.ts [--judge jev|llm]
 *
 * Needs `ANTHROPIC_API_KEY` (`EVAL_LLM_MODEL`, default claude-haiku-5-5, the
 * production cheap model) or `TYPESAFE_API_KEY` for `--judge jev`.
 */
import { createAnthropicProvider, type ModelRequest } from "@talos/providers";
import { createJevJudge, createLlmJudge, type Judge } from "../src/judge";
import { handoffReplyIntent } from "../src/waits";

const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const judgeKind = arg("--judge") ?? "llm";
const model = process.env.EVAL_LLM_MODEL ?? "claude-haiku-5-5";

interface Row {
  suite: string;
  id: string;
  pass: boolean;
  detail: string;
}
const rows: Row[] = [];
const report = (r: Row) => {
  rows.push(r);
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.suite.padEnd(8)} ${r.id.padEnd(34)} ${r.detail}`);
};

const HANDOFF_CASES: { id: string; text: string; expect: "done" | "failed" | "other" }[] = [
  { id: "done-pronto-loguei", text: "pronto, loguei", expect: "done" },
  { id: "done-ja-entrei", text: "feito! já entrei na conta do Stripe", expect: "done" },
  { id: "done-en", text: "done, you can go on", expect: "done" },
  { id: "done-captcha", text: "resolvi o captcha, pode seguir", expect: "done" },
  { id: "failed-code", text: "não consegui, pede um código que eu não tenho", expect: "failed" },
  { id: "failed-password", text: "tentei mas a senha não funciona", expect: "failed" },
  { id: "failed-en", text: "I can't, it needs my phone and I don't have it here", expect: "failed" },
  { id: "other-which-account", text: "qual conta eu uso?", expect: "other" },
  { id: "other-later", text: "espera, vou almoçar e já faço", expect: "other" },
  { id: "other-new-instruction", text: "na verdade usa a conta de teste", expect: "other" },
  { id: "other-how-long", text: "quanto tempo isso leva?", expect: "other" },
  { id: "other-hi", text: "oi", expect: "other" },
];

async function handoffSuite() {
  let judge: Judge;
  if (judgeKind === "jev") {
    const key = process.env.TYPESAFE_API_KEY;
    if (!key) throw new Error("TYPESAFE_API_KEY is missing (or run with --judge llm)");
    judge = createJevJudge({ key, gateway: { recordExternalUsage: async () => null }, timeoutMs: 10_000 });
  } else {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is missing");
    const provider = createAnthropicProvider();
    const gateway = {
      complete: (async (call: ModelRequest) => provider.stream(call, { apiKey, onDelta: () => {} })) as never,
    };
    judge = createLlmJudge({ gateway, resolveModel: async () => model });
  }
  await Promise.all(
    HANDOFF_CASES.map(async (c) => {
      const got = await handoffReplyIntent(judge, {
        orgId: "00000000-0000-0000-0000-000000000000",
        text: c.text,
        request: "Sign in to Stripe with the shop's test account",
        agentName: "Dev",
      }).catch((e: unknown) => `error: ${e instanceof Error ? e.message : String(e)}`);
      report({ suite: "handoff", id: c.id, pass: got === c.expect, detail: `${c.expect} → ${got} ("${c.text}")` });
    }),
  );
}

await handoffSuite();

const passed = rows.filter((r) => r.pass).length;
console.log(`\n${passed}/${rows.length} passed (model ${model}${judgeKind === "jev" ? ", hand-off on Jev" : ""})`);
process.exit(passed === rows.length ? 0 : 1);
