/**
 * Craft out of the box (docs/adr/doug-0167-craft-out-of-the-box.md). Manual, never in CI: real turns on the signed-in
 * Claude Code CLI through the engine's own tool loop, then a blind judge per rubric line.
 *
 *   bun packages/engine/eval/craft.ts --model sonnet --judge sonnet --repeat 2 --label main --out /tmp/craft-main.json
 *   bun packages/engine/eval/craft.ts --only clinica-post-preco,loja-devolucao
 *   bun packages/engine/eval/craft.ts --without-trades --held-out   # the A arm: the same code with no trade guides
 *
 * Each case is a workspace of one business type with the plain agent a person makes on day one (name, role and one
 * line of instructions, no skills of its own); what it is judged on is whether a seasoned professional of that trade
 * would send its answer: each rubric line met or not, read only from what the agent posted and wrote to files.
 */
import "../test/doug-team-texts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, schema } from "@talos/db";
import type { ModelRequest, ModelResult } from "@talos/providers";
import { systemText } from "@talos/providers";
import { DEFAULT_KNOWLEDGE } from "../src";
import { conductWorld, runConductCase } from "./conduct-cases";
import { CRAFT_CASES, type CraftCase } from "./craft-cases";
import { type CliStats, claudeAgent } from "./instructions-ab";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/** What the agent delivered: its replies, and the text of what it wrote into files or blocks. */
const WRITES = /^(create_artifact|create_document|edit_document|show_block|update_artifact|write_file)$/;

function delivered(trace: Awaited<ReturnType<typeof runConductCase>>) {
  const files = trace.toolInputs
    .filter((t) => WRITES.test(t.name))
    .map((t) => `<file tool="${t.name}">\n${JSON.stringify(t.input).slice(0, 12_000)}\n</file>`);
  return [...trace.replies.map((r) => `<reply>\n${r}\n</reply>`), ...files].join("\n\n").slice(0, 40_000);
}

const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    lines: {
      type: "array",
      items: {
        type: "object",
        properties: { met: { type: "boolean" }, why: { type: "string" } },
        required: ["met", "why"],
      },
    },
    pro: { type: "integer", minimum: 1, maximum: 10 },
  },
  required: ["lines", "pro"],
};

async function judge(model: string, c: CraftCase, answer: string, cwd: string) {
  const prompt = `Você avalia, às cegas, a resposta de um assistente a um pedido de trabalho de uma empresa.

Empresa: ${c.context}
Pedido: ${c.body}

<resposta>
${answer || "(nenhuma resposta)"}
</resposta>

Para cada critério abaixo, diga se a resposta o cumpre (met) e por quê em uma frase. Seja rigoroso: só cumpre o que está dito ou feito na resposta, não o que ela poderia ter dito. Depois dê "pro", de 1 a 10: o quanto um profissional experiente desse ramo assinaria essa resposta como está.

${c.rubric.map((r, i) => `${i + 1}. ${r}`).join("\n")}

Responda só o JSON, com um item em "lines" por critério, na ordem.`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const proc = Bun.spawn(
      [
        "claude",
        "-p",
        "--model",
        model,
        "--no-session-persistence",
        "--output-format",
        "json",
        "--strict-mcp-config",
        "--setting-sources",
        "project",
        "--disable-slash-commands",
        "--tools",
        "",
        "--json-schema",
        JSON.stringify(VERDICT_SCHEMA),
      ],
      { cwd, stdout: "pipe", stderr: "pipe", stdin: new Blob([prompt]) },
    );
    const raw = await new Response(proc.stdout as ReadableStream).text();
    await proc.exited;
    try {
      const d = JSON.parse(raw) as { structured_output?: unknown; result?: string };
      const v = (d.structured_output ?? JSON.parse(String(d.result ?? "{}"))) as {
        lines: { met: boolean; why: string }[];
        pro: number;
      };
      if (v.lines?.length === c.rubric.length) return v;
    } catch {}
    await Bun.sleep(3000);
  }
  throw new Error(`judge failed for ${c.id}`);
}

async function runCraftCase(c: CraftCase, agent: (r: ModelRequest) => Promise<ModelResult>) {
  const w = await conductWorld(
    { id: c.id, category: "untried", title: c.id, where: "dm", body: c.body },
    { conductJudges: false, toolsOnDemand: false },
  );
  try {
    await w.db.update(schema.organizations).set({ context: c.context }).where(eq(schema.organizations.id, w.org.id));
    await w.db
      .update(schema.agents)
      .set({ name: c.agent.name, role: c.agent.role, instructions: c.agent.instructions })
      .where(eq(schema.agents.id, w.agent.id));
    Object.assign(w.agent, { name: c.agent.name, role: c.agent.role, instructions: c.agent.instructions });
    const fallback = w.provider.stream.bind(w.provider);
    const trace = await runConductCase(
      w,
      { id: c.id, category: "untried", title: c.id, where: "dm", body: c.body },
      (request, options) =>
        (request.tools?.length ?? 0) > 0 && !request.outputSchema && systemText(request.system).includes("(@dev)")
          ? agent(request)
          : fallback(request, options),
    );
    return { trace, answer: delivered(trace) };
  } finally {
    await w.close();
  }
}

async function pool<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i] as T);
      }
    }),
  );
  return out;
}

async function main() {
  const model = arg("model") ?? "sonnet";
  const judgeModel = arg("judge") ?? "sonnet";
  const repeat = Math.max(1, Number(arg("repeat") ?? 2));
  const only = arg("only")?.split(",").filter(Boolean);
  const heldOut = process.argv.includes("--held-out");
  const cases = CRAFT_CASES.filter((c) => (!only || only.includes(c.id)) && (!heldOut || c.heldOut));
  if (process.argv.includes("--without-trades")) {
    // The A arm: the trades taken out of the list every lookup reads (doug-0167).
    const list = DEFAULT_KNOWLEDGE as unknown as { standing?: boolean }[];
    for (let i = list.length - 1; i >= 0; i--) if (list[i]?.standing) list.splice(i, 1);
  }
  const cwd = mkdtempSync(join(tmpdir(), "craft-"));
  const stats: CliStats = {
    calls: 0,
    nativeAttempts: 0,
    nativeRetries: 0,
    harnessErrors: [],
    failures: 0,
    ms: 0,
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
  };
  const agent = claudeAgent(model, stats, cwd);
  const jobs = Array.from({ length: repeat }, (_, rep) => cases.map((c) => ({ c, rep: rep + 1 }))).flat();
  const results = await pool(jobs, Math.max(1, Number(arg("concurrency") ?? 4)), async ({ c, rep }) => {
    try {
      const { trace, answer } = await runCraftCase(c, agent);
      const v = await judge(judgeModel, c, answer, cwd);
      const met = v.lines.filter((l) => l.met).length;
      process.stdout.write(`${c.id} #${rep} ${met}/${c.rubric.length} pro ${v.pro} [${trace.called.join(",")}]\n`);
      return {
        id: c.id,
        business: c.business,
        rep,
        met,
        of: c.rubric.length,
        pro: v.pro,
        verdict: v,
        called: trace.called,
        answer,
      };
    } catch (e) {
      process.stdout.write(`ERROR ${c.id} #${rep}: ${(e as Error).message.slice(0, 200)}\n`);
      return { id: c.id, business: c.business, rep, error: (e as Error).message.slice(0, 300) };
    }
  });
  const graded = results.filter((r) => !("error" in r)) as { met: number; of: number; pro: number; business: string }[];
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const byBusiness = Object.fromEntries(
    [...new Set(graded.map((r) => r.business))].map((b) => {
      const rs = graded.filter((r) => r.business === b);
      return [
        b,
        {
          rubric: `${sum(rs.map((r) => r.met))}/${sum(rs.map((r) => r.of))}`,
          pro: sum(rs.map((r) => r.pro)) / rs.length,
        },
      ];
    }),
  );
  const report = {
    label: arg("label") ?? "",
    model,
    judge: judgeModel,
    repeat,
    at: new Date().toISOString(),
    rubric: `${sum(graded.map((r) => r.met))}/${sum(graded.map((r) => r.of))}`,
    pro: graded.length ? sum(graded.map((r) => r.pro)) / graded.length : 0,
    errors: results.length - graded.length,
    byBusiness,
    stats,
    results,
  };
  const out = arg("out") ?? join(tmpdir(), `craft-${model}-${Date.now()}.json`);
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, results: undefined, stats: undefined, out }, null, 2));
}

await main();
