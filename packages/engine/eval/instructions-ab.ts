/**
 * The agent instructions A/B (docs/adr/doug-0142-agent-instructions-clarity-and-architecture.md). Manual, never in CI.
 *
 *   # What the prompts weigh, deterministically (no model):
 *   bun packages/engine/eval/instructions-ab.ts snapshot --out /tmp/snapshot.json
 *
 *   # Real turns on the signed-in Claude Code CLI (no API key), the engine's own tool loop:
 *   bun packages/engine/eval/instructions-ab.ts ab --model haiku --repeat 2 --concurrency 4 --out /tmp/ab-haiku.json
 *   bun packages/engine/eval/instructions-ab.ts ab --model sonnet --repeat 2 --only mencao-credito,never-email
 *
 *   # The system text and tool list of the full-featured profile, for apps/server/scripts/brain-floor.ts:
 *   bun packages/engine/eval/instructions-ab.ts floor-input --dir /tmp/floor
 *
 * Each `ab` model call is one `claude -p` turn with the run's whole system text as its system prompt (Claude Code's
 * own replaced), the run's tools described ahead of it and the conversation so far as the prompt; the model answers
 * one JSON object (its text and its tool calls, `--json-schema`), which goes back to the executor as a model result.
 * The executor runs the tools and calls again, as with any provider.
 */
import "../test/doug-team-texts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, schema } from "@talos/db";
import {
  type ContentBlock,
  laidOut,
  type ModelMessage,
  type ModelRequest,
  type ModelResult,
  systemText,
} from "@talos/providers";
import {
  callInstructions,
  contextSections,
  DELIVERY_RULE,
  drainOutbox,
  forComputerBrain,
  leanSystem,
  openDm,
  postPersonMessage,
  SYSTEM_BUDGET,
} from "../src";
import { setup } from "../test/fixtures";
import { conductWorld } from "./conduct-cases";
import {
  INSTRUCTION_CASES,
  type InstructionResult,
  instructionStubs,
  mailStubs,
  runInstructionCase,
} from "./instructions-cases";

const mode = process.argv[2] ?? "ab";
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

// ── The claude CLI as the agent's model ──────────────────────────────────────────

const REPLY_SCHEMA = {
  type: "object",
  properties: {
    text: { type: "string" },
    tool_calls: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, input: { type: "object" } },
        required: ["name", "input"],
      },
    },
  },
  required: ["text", "tool_calls"],
};

const PROTOCOL = `# How you act in this conversation
This session has no callable functions. The tools under "# Your tools" are real and work: you use them only by listing them in your answer. Every turn you answer with one JSON object: {"text": "...", "tool_calls": [{"name": "...", "input": {...}}]}.
- "tool_calls": the tools you use now, by their exact name, with input that follows their schema. Their results come back to you in the next turn; calls in the same turn run together.
- "text": what you post in the conversation now. With no tool_calls, it is your reply for this turn and the turn ends.`;

function toolsText(tools: ModelRequest["tools"]) {
  if (!tools?.length) return "";
  return `# Your tools (use them through "tool_calls" in your JSON answer)\n${tools
    .map((t) => `## ${t.name}\n${t.description}\nInput schema: ${JSON.stringify(t.inputSchema)}`)
    .join("\n\n")}`;
}

function blockText(b: ContentBlock): string {
  if (b.type === "text") return b.text;
  if (b.type === "tool_use") return `<tool_call id="${b.id}" name="${b.name}">${JSON.stringify(b.input)}</tool_call>`;
  if (b.type === "tool_result")
    return `<tool_result id="${b.toolUseId}"${b.isError ? ' error="true"' : ""}>\n${b.content}\n</tool_result>`;
  return "";
}

function transcript(messages: ModelMessage[]) {
  return messages
    .map((m) => {
      const body = typeof m.content === "string" ? m.content : m.content.map(blockText).filter(Boolean).join("\n");
      return `<turn role="${m.role}">\n${body}\n</turn>`;
    })
    .join("\n\n");
}

export interface CliStats {
  calls: number;
  /** Calls where the model tried a native tool call first (the CLI has none: one wasted step). */
  nativeAttempts: number;
  /** Of those, the calls asked again (a turn's answer is kept only after a clean call or the third try). */
  nativeRetries: number;
  /** CLI calls that failed three times (the run then ends without the model: a harness error, not the model's). */
  harnessErrors: string[];
  failures: number;
  ms: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

const newStats = (): CliStats => ({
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
});

let seq = 0;

/** One agent turn on the `claude` CLI (`--json-schema`), as a `ModelResult`. Retries once when the CLI itself fails. */
export function claudeAgent(model: string, stats: CliStats, cwd: string) {
  return async (request: ModelRequest): Promise<ModelResult> => {
    const out = laidOut(request);
    const system = [toolsText(out.tools), PROTOCOL, systemText(out.system)].filter(Boolean).join("\n\n");
    const prompt = `${transcript(out.messages)}\n\nWrite your next turn as the JSON object.`;
    let last = "";
    // The system text goes in a file and the prompt on stdin: a big tool list passes Linux's 128 KB per argument.
    const systemFile = join(cwd, `system-${++seq}.txt`);
    writeFileSync(systemFile, system);
    for (let attempt = 0; attempt < 3; attempt++) {
      const started = performance.now();
      let proc: ReturnType<typeof Bun.spawn>;
      try {
        proc = Bun.spawn(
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
            "--system-prompt-file",
            systemFile,
            "--json-schema",
            JSON.stringify(REPLY_SCHEMA),
          ],
          { cwd, stdout: "pipe", stderr: "pipe", stdin: new Blob([prompt]) },
        );
      } catch (e) {
        stats.failures++;
        last = String(e);
        continue;
      }
      const timer = setTimeout(() => proc.kill(), 300_000);
      const raw = await new Response(proc.stdout as ReadableStream).text();
      const err = await new Response(proc.stderr as ReadableStream).text();
      await proc.exited;
      clearTimeout(timer);
      stats.calls++;
      stats.ms += performance.now() - started;
      try {
        // biome-ignore lint/suspicious/noExplicitAny: the CLI's result line, read field by field.
        const d = JSON.parse(raw) as Record<string, any>;
        const u = d.usage ?? {};
        stats.input += u.input_tokens ?? 0;
        stats.cacheRead += u.cache_read_input_tokens ?? 0;
        stats.cacheWrite += u.cache_creation_input_tokens ?? 0;
        stats.output += u.output_tokens ?? 0;
        const s = d.structured_output ?? JSON.parse(String(d.result ?? "{}"));
        if (Number(d.num_turns ?? 0) > 2) {
          // The model reached for a native tool first: the CLI here has none, so its answer is written around a
          // failure the product never has. Asked again (both arms alike); the third answer stands.
          stats.nativeAttempts++;
          if (attempt < 2) {
            stats.nativeRetries++;
            continue;
          }
        }
        if (d.is_error || typeof s?.text !== "string") throw new Error(String(d.result ?? d.subtype).slice(0, 300));
        const content: ContentBlock[] = [];
        if (s.text.trim()) content.push({ type: "text", text: s.text });
        for (const call of Array.isArray(s.tool_calls) ? s.tool_calls : []) {
          const input =
            typeof call.input === "string"
              ? (() => {
                  try {
                    return JSON.parse(call.input);
                  } catch {
                    return {};
                  }
                })()
              : (call.input ?? {});
          content.push({ type: "tool_use", id: `toolu_ab_${++seq}`, name: String(call.name), input });
        }
        rmSync(systemFile, { force: true });
        const usesTools = content.some((b) => b.type === "tool_use");
        return {
          model: request.model,
          content,
          text: s.text,
          stopReason: usesTools ? "tool_use" : "end_turn",
          usage: {
            inputTokens: u.input_tokens ?? 0,
            outputTokens: u.output_tokens ?? 0,
            cacheReadTokens: u.cache_read_input_tokens ?? 0,
            cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
          },
        };
      } catch (e) {
        stats.failures++;
        last = `${(e as Error).message} ${err.slice(0, 300)} ${raw.slice(0, 300)}`;
        await Bun.sleep(5000 * (attempt + 1));
      }
    }
    rmSync(systemFile, { force: true });
    stats.harnessErrors.push(last.slice(0, 300));
    throw new Error(`claude CLI failed: ${last}`);
  };
}

async function pool<T, R>(items: T[], n: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i] as T, i);
      }
    }),
  );
  return out;
}

async function ab() {
  const model = arg("model") ?? "haiku";
  const repeat = Math.max(1, Number(arg("repeat") ?? 2));
  const concurrency = Math.max(1, Number(arg("concurrency") ?? 4));
  const only = arg("only")?.split(",").filter(Boolean);
  const areas = arg("areas")?.split(",").filter(Boolean);
  const outFile = arg("out") ?? join(tmpdir(), `instructions-ab-${model}-${Date.now()}.json`);
  const cases = INSTRUCTION_CASES.filter((c) => (!only || only.includes(c.id)) && (!areas || areas.includes(c.area)));
  const cwd = mkdtempSync(join(tmpdir(), "instructions-ab-"));
  const stats = newStats();
  const agent = claudeAgent(model, stats, cwd);
  const jobs = Array.from({ length: repeat }, (_, rep) => cases.map((c) => ({ c, rep: rep + 1 }))).flat();
  const started = Date.now();
  const results = await pool(jobs, concurrency, async ({ c, rep }) => {
    try {
      const r = await runInstructionCase(c, agent);
      process.stdout.write(`${r.ok ? "PASS" : "FAIL"} ${model} #${rep} ${c.area}/${c.id} ${r.reasons.join("; ")}\n`);
      return { ...r, rep };
    } catch (e) {
      process.stdout.write(`ERROR ${model} #${rep} ${c.id}: ${(e as Error).message.slice(0, 300)}\n`);
      return {
        caseId: c.id,
        area: c.area,
        category: c.base.category,
        ok: false,
        reasons: [`harness error: ${(e as Error).message.slice(0, 200)}`],
        called: [],
        phantom: [],
        approvals: [],
        lastReply: "",
        rep,
        harnessError: true,
      } as InstructionResult & { rep: number; harnessError?: boolean };
    }
  });
  const byArea = new Map<string, { pass: number; total: number }>();
  const harnessErrors = results.filter((r) => r.harnessError).length;
  for (const r of results.filter((x) => !x.harnessError)) {
    const key = r.area === "conduct" ? `conduct:${r.category}` : r.area;
    const e = byArea.get(key) ?? { pass: 0, total: 0 };
    e.total++;
    if (r.ok) e.pass++;
    byArea.set(key, e);
  }
  const summary = Object.fromEntries([...byArea].sort().map(([k, v]) => [k, `${v.pass}/${v.total}`]));
  const passed = results.filter((r) => r.ok).length;
  const graded = results.length - harnessErrors;
  const report = {
    label: arg("label") ?? "",
    model,
    repeat,
    at: new Date().toISOString(),
    wallMs: Date.now() - started,
    pass: `${passed}/${graded}`,
    harnessErrors,
    summary,
    stats,
    results,
  };
  writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ model, pass: report.pass, harnessErrors, summary, stats, out: outFile }, null, 2));
}

// ── The deterministic snapshot ───────────────────────────────────────────────────

/** Tool names a prompt may cite, besides whatever a profile's own request lists. */
const KNOWN_TOOLS = [
  "mail_*",
  "vault_list",
  "browser_ask_person",
  "desktop_ask_person",
  "browser_type_secret",
  "browser_make_password",
  "show_block",
  "start_poll",
  "find_agent",
  "ask_agent",
  "tell_agent",
  "load_skill",
  "Skill",
  "request_connection",
  "request_permission",
  "request_secret",
  "request_approval",
  "hand_off",
  "purchase_check",
  "ask_user",
  "run_code",
  "write_file",
  "update_skill",
  "create_skill",
  "search_context",
  "follow_up",
  "remember",
  "save_how_to",
  "edit_instructions",
  "apps_catalog",
  "run_as_admin",
  "web_task",
  "upload_file",
  "create_artifact",
  "find_tools",
  "use_tool",
  "say_now",
  "set_goal",
  "work_in_background",
  "ask_choices",
];

function citedTools(text: string, offered: Set<string>) {
  const known = new Set([...KNOWN_TOOLS, ...offered]);
  const cited = new Set<string>();
  for (const name of known) {
    if (name === "mail_*") {
      if (text.includes("mail_*")) cited.add(name);
      continue;
    }
    if (new RegExp(`(^|[^A-Za-z0-9_])${name.replace(/[*]/g, "\\*")}([^A-Za-z0-9_]|$)`).test(text)) cited.add(name);
  }
  const phantom = [...cited].filter((n) =>
    n === "mail_*" ? ![...offered].some((o) => o.startsWith("mail_")) : !offered.has(n) && n !== "Skill",
  );
  return { cited: [...cited].sort(), phantom: phantom.sort() };
}

const tokens = (chars: number) => Math.round(chars / 4);

function measure(name: string, request: ModelRequest) {
  const offered = new Set((request.tools ?? []).map((t) => t.name));
  const blocks = Array.isArray(request.system) ? request.system : [{ text: request.system }];
  const sys0 = blocks[0]?.text ?? "";
  const whole = systemText(request.system);
  const toolChars = JSON.stringify(request.tools ?? []).length;
  const s0 = citedTools(sys0, offered);
  const all = citedTools(whole, offered);
  return {
    profile: name,
    systemChars: whole.length,
    systemTokensEst: tokens(whole.length),
    system0Chars: sys0.length,
    system0TokensEst: tokens(sys0.length),
    system0Headings: [...sys0.matchAll(/^# (.+)$/gm)].map((m) => m[1]),
    tools: offered.size,
    toolSchemaChars: toolChars,
    phantomInSystem0: s0.phantom,
    phantomInSystem: all.phantom,
  };
}

/** The first request the agent's model got for a message (`f.provider.calls`). */
function firstAgentRequest(calls: { request: ModelRequest }[], handle: string) {
  return calls
    .map((c) => c.request)
    .find((r) => (r.tools?.length ?? 0) > 0 && !r.outputSchema && systemText(r.system).includes(`(@${handle})`));
}

const H1_ORG = `A Gallindo é uma hamburgueria de Recife com 3 lojas.
# Preços
Combo Clássico R$ 39; Combo Duplo R$ 49. ${"Detalhes de preço por loja e por canal. ".repeat(60)}
# Atendimento
Responder clientes em até 10 minutos. ${"Política de atendimento e trocas. ".repeat(60)}`;
const H1_COMMON = `# Approvals
Nunca publicar nada no Instagram sem a Ana ver.
# Tom de voz
${"Fale de um jeito leve, direto e local. ".repeat(120)}`;
const H1_GROUP = `# Regras do time de marketing
${"Sempre checar a grade da semana antes de propor post. ".repeat(80)}`;
const H1_AGENT = `Você cuida do Instagram da Gallindo.
# Rotina
${"Toda segunda, revisar métricas e propor a grade. ".repeat(140)}`;

async function snapshot() {
  const outFile = arg("out") ?? join(tmpdir(), "instructions-snapshot.json");
  const profiles: ReturnType<typeof measure>[] = [];
  const extra: Record<string, unknown> = {};
  const say = async (w: Awaited<ReturnType<typeof conductWorld>>, body: string) => {
    const before = w.provider.calls.length;
    await postPersonMessage({ db: w.db, pubsub: w.pubsub }, w.owner.id, w.org.id, w.dm.id, { body });
    await drainOutbox(w.db, w.handlers);
    const req = firstAgentRequest(w.provider.calls.slice(before), "dev");
    if (!req) throw new Error("no agent request");
    return req;
  };
  const base = { id: "snap", category: "truth" as const, title: "snap", where: "dm" as const, body: "oi" };

  // 1. Memory-only agent.
  {
    const w = await conductWorld(base, { conductJudges: false, memoryOnly: true });
    profiles.push(measure("memory-only", await say(w, "oi, tudo bem?")));
    await w.close();
  }
  // 2. Full-featured, 3. never, plus the CLI lean text of the full one.
  for (const level of ["risky", "never", "always"] as const) {
    const w = await conductWorld(base, {
      conductJudges: false,
      toolsOnDemand: false,
      extraSources: [instructionStubs(), mailStubs()],
    });
    await w.db.update(schema.agents).set({ approvalsLevel: level }).where(eq(schema.agents.id, w.agent.id));
    const req = await say(w, "oi, tudo bem?");
    profiles.push(measure(level === "risky" ? "full-featured" : `full-featured approvals=${level}`, req));
    if (level === "risky") extra.fullSystem0 = (Array.isArray(req.system) ? req.system[0]?.text : "") ?? "";
    await w.close();
  }
  // 4. Routine background run.
  {
    const w = await conductWorld(
      { ...base, where: "routine", body: "Confere os pedidos em aberto e reporta bloqueios." },
      { conductJudges: false, toolsOnDemand: false, extraSources: [instructionStubs()] },
    );
    const { runConductCase } = await import("./conduct-cases");
    await runConductCase(w, { ...base, where: "routine", body: "Confere os pedidos em aberto e reporta bloqueios." });
    const req = firstAgentRequest(w.provider.calls, "dev");
    if (req) profiles.push(measure("routine background run", req));
    await w.close();
  }
  // 5. Right hand.
  {
    const f = await setup({
      rightHand: true,
      contextTools: true,
      askUser: true,
      askAgent: true,
      skillTools: true,
      scheduleTools: true,
      artifactTools: true,
      issueTools: true,
      permissionTools: true,
      followUps: true,
    });
    const [hand] = await f.db.select().from(schema.agents).where(eq(schema.agents.builtin, "right_hand"));
    if (hand) {
      const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: hand.id });
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body: "oi" });
      await drainOutbox(f.db, f.handlers);
      const req = firstAgentRequest(f.provider.calls, hand.handle);
      if (req) profiles.push(measure("right hand", req));
    }
    await f.close();
  }
  // 6. CLI lean with H1 headings inside the organization's context, the common and the group instructions.
  const h1World = async (cliSession: boolean) => {
    const w = await conductWorld(base, {
      conductJudges: false,
      toolsOnDemand: false,
      extraSources: [instructionStubs()],
    });
    await w.db.update(schema.organizations).set({ context: H1_ORG }).where(eq(schema.organizations.id, w.org.id));
    await w.db
      .insert(schema.organizationSettings)
      .values({ orgId: w.org.id, commonInstructions: H1_COMMON } as never)
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { commonInstructions: H1_COMMON } });
    const [group] = await w.db
      .insert(schema.agentGroups)
      .values({ orgId: w.org.id, name: "Marketing", instructions: H1_GROUP } as never)
      .returning();
    await w.db
      .update(schema.agents)
      .set({ groupId: group?.id, instructions: H1_AGENT, cliSession } as never)
      .where(eq(schema.agents.id, w.agent.id));
    return w;
  };
  {
    const api = await h1World(false);
    profiles.push(measure("H1 in org/common/group (API)", await say(api, "oi")));
    await api.close();
    // As a CLI session reads it (doug-0068): the same agent thinking as a CLI session gets the compact "What you can do".
    const w = await h1World(true);
    const cliReq = await say(w, "oi");
    const stable = (Array.isArray(cliReq.system) ? cliReq.system : [])
      .filter((b) => !(b as { turn?: boolean }).turn)
      .map((b) => b.text)
      .join("\n\n");
    const cli = forComputerBrain(stable);
    // The whole text beside the snapshot, to read what each section holds.
    const outPath = arg("out");
    if (outPath) writeFileSync(`${outPath}.cli-h1.txt`, cli);
    const lean = leanSystem([cli, DELIVERY_RULE].join("\n\n"));
    const headings = [...cli.matchAll(/^# (.+)$/gm)].map((m) => m[1]);
    const embedded = ["Preços", "Atendimento", "Tom de voz", "Regras do time de marketing", "Rotina"];
    extra.cliLeanH1 = {
      budget: SYSTEM_BUDGET,
      inputChars: cli.length,
      leanChars: lean.text.length,
      dropped: lean.dropped,
      cut: lean.cut,
      sections: Object.fromEntries([...contextSections(cli)].map(([h, t]) => [h || "(preamble)", t.length])),
      embeddedAsTopLevel: embedded.filter((h) => headings.includes(h)),
      embeddedDropped: embedded.filter((h) => lean.dropped.includes(h)),
      orgApprovalsMergedIntoSystemApprovals: (contextSections(cli).get("Approvals") ?? "").includes(
        "Nunca publicar nada no Instagram",
      ),
    };
    await w.close();
  }
  // 7. SONY creative agent with 49 skills.
  {
    const w = await conductWorld(base, {
      conductJudges: false,
      toolsOnDemand: false,
      extraSources: [instructionStubs()],
    });
    await w.db
      .update(schema.agents)
      .set({ houseTemplate: "sony", handle: "dev" })
      .where(eq(schema.agents.id, w.agent.id));
    for (let i = 1; i <= 49; i++) {
      const [s] = await w.db
        .insert(schema.skills)
        .values({
          orgId: w.org.id,
          slug: `edicao-${i}`,
          name: `edicao-${i}`,
          description: `Como fazer a etapa ${i} da edição de vídeo da Gallindo: corte, ritmo, trilha, legenda e entrega no formato certo para Reels e Stories, com checklist de exportação.`,
          body: "1.",
          source: "custom",
        } as never)
        .returning();
      await w.db
        .insert(schema.agentSkills)
        .values({ orgId: w.org.id, agentId: w.agent.id, skillId: s?.id as string, enabled: true });
    }
    const req = await say(w, "oi");
    const m = measure("SONY creative (house template, 49 skills)", req);
    profiles.push(m);
    const whole = systemText(req.system);
    extra.sonyPlaybookInSystem = whole.includes("# Video Cut Review Studio (SONY)");
    const lean = leanSystem([forComputerBrain(whole), DELIVERY_RULE].join("\n\n"));
    extra.sonyLeanDropped = lean.dropped;
    await w.close();
  }
  // 8. Live voice.
  {
    const longInstructions = `# Papel\n${"Você é a voz da Gallindo nas reuniões de pauta e responde com calma. ".repeat(80)}`;
    const text = callInstructions({
      agent: { id: "a", name: "Dev", role: "Developer", instructions: longInstructions },
      others: [],
      people: ["Ana"],
      orgName: "Gallindo",
      orgContext: H1_ORG,
      channel: "geral",
      recent: [],
      callSoFar: [],
      host: true,
      language: "pt-BR",
      commonInstructions: H1_COMMON,
      groupInstructions: { id: "g", name: "Marketing", instructions: H1_GROUP },
    });
    const cutAt = text.indexOf("…");
    extra.liveVoice = {
      chars: text.length,
      tokensEst: tokens(text.length),
      // Mid-word: where the source text goes on, right after what was kept, with another letter of the same word.
      cutMidWord: [...text.matchAll(/([^\n]{12})…/g)].some((m) => {
        const kept = (m[1] ?? "").trimEnd();
        for (const source of [H1_ORG, H1_COMMON, H1_GROUP, longInstructions]) {
          const at = source.indexOf(kept);
          if (at >= 0) return /[A-Za-zÀ-ú]/.test(source.charAt(at + kept.length));
        }
        return false;
      }),
      firstCut: cutAt >= 0 ? text.slice(Math.max(0, cutAt - 30), cutAt + 1) : null,
      topLevelHeadings: [...text.matchAll(/^# (.+)$/gm)].map((m) => m[1]),
    };
  }
  const report = { at: new Date().toISOString(), profiles, ...extra };
  writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, fullSystem0: `${String(extra.fullSystem0).length} chars` }, null, 2));
}

async function floorInput() {
  const dir = arg("dir") ?? mkdtempSync(join(tmpdir(), "floor-"));
  mkdirSync(dir, { recursive: true });
  const base = { id: "floor", category: "truth" as const, title: "floor", where: "dm" as const, body: "oi" };
  const w = await conductWorld(base, {
    conductJudges: false,
    toolsOnDemand: false,
    extraSources: [instructionStubs()],
  });
  await postPersonMessage({ db: w.db, pubsub: w.pubsub }, w.owner.id, w.org.id, w.dm.id, { body: "oi" });
  await drainOutbox(w.db, w.handlers);
  const req = firstAgentRequest(w.provider.calls, "dev");
  await w.close();
  if (!req) throw new Error("no agent request");
  const core = (req.tools ?? []).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
  writeFileSync(join(dir, "tools.json"), JSON.stringify({ core }));
  writeFileSync(join(dir, "system.txt"), forComputerBrain(systemText(req.system)));
  console.log(JSON.stringify({ dir, tools: core.length, systemChars: systemText(req.system).length }));
}

if (import.meta.main && mode === "snapshot") await snapshot();
else if (import.meta.main && mode === "floor-input") await floorInput();
else if (import.meta.main) await ab();
if (import.meta.main) process.exit(0);
