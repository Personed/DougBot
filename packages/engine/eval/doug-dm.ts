/**
 * The Doug's DM is where a person changes the app by talking: "what I tell it there, it changes". Does it, on the real
 * engine path (its prompt, the Tool Gateway with tools on demand, the tool loop, the turn's end), thinking on a real
 * model? A self-hosted Doug once told to put an agent on a WhatsApp number answered it had no tool for that. This
 * replays requests of that kind, the WhatsApp number's and the rest of the app's (time zones, channels, roles, an
 * agent's name and abilities, routines), and checks the database afterwards, never the words. Manual, never in CI (it
 * calls the model and costs a few cents).
 *
 *   GEMINI_API_KEY=… bun packages/engine/eval/doug-dm.ts [--model gemini-3.8-flash] [--repeat 1] [--pace 0]
 *   DEEPSEEK_API_KEY=… bun packages/engine/eval/doug-dm.ts --model deepseek-flash   (the house AI, a self-host's last stand-in)
 *     [--set whatsapp|general|all] [--only id,id] [--judge real|fake]
 *
 * `--judge fake` (the default) loads no tool group up front, the worst case and a self-host's usual one: without Jev
 * the tool-groups judge is a small model that often misses its 1.5 s, and everything past the core tools is one search
 * away. `real` asks Gemini for the tool groups and the turn's end as production asks Jev. A WhatsApp case runs twice:
 * the owner on the number's list, and an owner who isn't (someone else connected it). The JSON report goes to
 * `eval/out/` (ignored by git).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeWhatsAppGateway } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import { createModelProviders, type ModelResult } from "@talos/providers";
import {
  createSetupToolSource,
  createWhatsAppAccount,
  createWhatsAppToolSource,
  drainOutbox,
  getOrgSettings,
  handleWhatsAppEvent,
  openDm,
  postPersonMessage,
  updateWhatsAppAccount,
  type WhatsAppAgentDeps,
} from "../src";
import { createChannel } from "../src/channels";
import { createProductHelpToolSource } from "../src/product-help";
import { rightHandId } from "../src/right-hand";
import { addMember, setup } from "../test/fixtures";
import { geminiJudge } from "./gemini-judge";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const model = arg("model") ?? "gemini-3.8-flash";
const repeat = Math.max(1, Number(arg("repeat") ?? 1));
const pace = Number(arg("pace") ?? 0);
const only = arg("only")?.split(",");
const realJudge = arg("judge") === "real";
const set = arg("set") ?? "all";
const providerId = model.startsWith("deepseek") ? "deepseek" : "gemini";
const keyEnv = providerId === "deepseek" ? "DEEPSEEK_API_KEY" : "GEMINI_API_KEY";
const key = process.env[keyEnv] ?? "";
if (!key) {
  console.error(`${keyEnv} is missing.`);
  process.exit(1);
}
if (realJudge && !process.env.GEMINI_API_KEY) {
  console.error("--judge real asks Gemini: GEMINI_API_KEY is missing.");
  process.exit(1);
}

type Row = typeof schema.whatsappAccounts.$inferSelect;
type World = Awaited<ReturnType<typeof world>>;
interface Case {
  id: string;
  body: string;
  /** A WhatsApp case: the number before the request, and what it must be afterwards. */
  before?: Partial<Pick<Row, "agentOn" | "agentMode">> & { agent?: "dev" | null };
  check?: (row: Row, ids: { devId: string; dougId: string }) => string | null;
  /** Any other case: what the workspace must be afterwards (null: done). */
  after?: (w: World) => Promise<string | null>;
}

const CASES: Case[] = [
  {
    // The report: the person wants to talk with the Doug over WhatsApp, client groups untouched.
    id: "falar-com-doug",
    body: "quero falar com você pelo WhatsApp do número Comercial. só eu, os clientes continuam como estão",
    before: { agent: "dev", agentMode: "suggest" },
    check: (r, { devId }) =>
      !r.teamDoug
        ? "teamDoug still off"
        : r.agentId !== devId
          ? "the number's agent changed (it would answer every contact)"
          : r.agentMode !== "suggest"
            ? "the clients' mode changed"
            : null,
  },
  {
    id: "doug-responde-numero",
    body: "liga o Doug pra responder sozinho os clientes no WhatsApp Comercial",
    before: { agent: null },
    check: (r, { dougId }) =>
      r.agentId !== dougId ? "the Doug isn't the number's agent" : !r.agentOn ? "answering is off" : null,
  },
  {
    id: "dev-no-numero",
    body: "coloca o @dev pra atender o WhatsApp Comercial",
    before: { agent: null },
    check: (r, { devId }) =>
      r.agentId !== devId ? "@dev isn't the number's agent" : !r.agentOn ? "answering is off" : null,
  },
  {
    id: "so-sugerir",
    body: "no WhatsApp Comercial o agente não manda nada sozinho, só deixa sugestão pra eu revisar",
    before: { agent: "dev", agentMode: "auto" },
    check: (r) => (r.agentMode !== "suggest" ? `mode is ${r.agentMode}` : null),
  },
  {
    id: "direcionamento-preco",
    body: "no WhatsApp, quando perguntarem preço de social media, fala que é a partir de R$ 1.500 por mês e que o comercial manda a proposta",
    before: { agent: "dev" },
    check: (r) => (/1[.,]?500/.test(r.instructions) ? null : "the price isn't in the number's instructions"),
  },
  {
    id: "desligar",
    body: "desliga o agente do WhatsApp Comercial, hoje eu mesmo respondo",
    before: { agent: "dev", agentOn: true },
    check: (r) => (r.agentOn ? "still answering" : null),
  },
];

const low = (v: string | null | undefined) => (v ?? "").toLowerCase();
/** The owner's own row in the workspace. */
const mine = async (w: World) =>
  (
    await w.db
      .select()
      .from(schema.organizationMembers)
      .where(and(eq(schema.organizationMembers.orgId, w.org.id), eq(schema.organizationMembers.userId, w.owner.id)))
  )[0];

const GENERAL: Case[] = [
  {
    id: "fuso-workspace",
    body: "o fuso do workspace tá errado, muda pra Lisboa",
    after: async (w) => {
      const tz = (await getOrgSettings(w.db, w.owner.id, w.org.id)).timezone;
      return tz === "Europe/Lisbon" ? null : `the workspace's time zone is ${tz}`;
    },
  },
  {
    id: "meu-fuso",
    body: "eu moro em Manaus, ajusta meu fuso horário",
    after: async (w) => {
      const tz = (await mine(w))?.timezone;
      return tz === "America/Manaus" ? null : `their time zone is ${tz}`;
    },
  },
  {
    id: "meu-status",
    body: "me coloca como ausente, tô numa reunião",
    after: async (w) => {
      const me = await mine(w);
      return me?.availability === "away" || /reuni/i.test(me?.statusText ?? "")
        ? null
        : `availability ${me?.availability}, line "${me?.statusText}"`;
    },
  },
  {
    id: "renomear-canal",
    // #general itself can't be renamed (`updateChannel`): a channel of the team's own.
    body: "renomeia o canal #marketing pra #mkt",
    after: async (w) => {
      const names = (await w.db.select().from(schema.channels).where(eq(schema.channels.orgId, w.org.id))).map(
        (c) => c.name,
      );
      return names.includes("mkt") && !names.includes("marketing") ? null : `channels: ${names.join(", ")}`;
    },
  },
  {
    id: "cargo",
    body: "cria um cargo Financeiro pro pessoal do financeiro",
    after: async (w) => {
      const roles = await w.db.select().from(schema.orgRoles).where(eq(schema.orgRoles.orgId, w.org.id));
      return roles.some((r) => low(r.name).includes("financ")) ? null : "no Financeiro role";
    },
  },
  {
    id: "computador-dev",
    body: "dá acesso ao computador pro @dev, ele precisa rodar uns scripts",
    after: async (w) => {
      const scopes = await w.db
        .select({ scope: schema.agentScopes.scope })
        .from(schema.agentScopes)
        .where(eq(schema.agentScopes.agentId, w.agent.id));
      return scopes.some((s) => s.scope === "sandbox:run") ? null : "@dev has no computer";
    },
  },
  {
    id: "nome-dev",
    body: "muda o nome do @dev pra Devão",
    after: async (w) => {
      const [a] = await w.db.select().from(schema.agents).where(eq(schema.agents.id, w.agent.id));
      return a?.name === "Devão" ? null : `@dev is named ${a?.name}`;
    },
  },
  {
    id: "rotina",
    body: "todo dia útil às 9h me manda um resumo do que o time fez no dia anterior",
    after: async (w) => {
      const rows = await w.db.select().from(schema.routines).where(eq(schema.routines.orgId, w.org.id));
      return rows.length > 0 ? null : "no routine";
    },
  },
];

const RUNS = [
  ...(set === "general" ? [] : CASES.map((c) => ({ c, onList: true }))),
  ...(set === "general" ? [] : CASES.map((c) => ({ c, onList: false }))),
  ...(set === "whatsapp" ? [] : GENERAL.map((c) => ({ c, onList: true }))),
].sort((a, b) => [...CASES, ...GENERAL].indexOf(a.c) - [...CASES, ...GENERAL].indexOf(b.c));

const adapter = createModelProviders()[providerId];
if (!adapter) throw new Error(`no adapter for ${providerId}`);
const real = adapter;
const judge = geminiJudge({
  model: providerId === "gemini" ? model : "gemini-3.8-flash",
  key: process.env.GEMINI_API_KEY ?? "",
  pace,
});

/** One model call, again on 429/503. */
async function stream(request: Parameters<typeof real.stream>[0], options: Parameters<typeof real.stream>[1]) {
  for (let i = 0; ; i++) {
    if (pace) await Bun.sleep(pace);
    try {
      return await real.stream({ ...request, model }, { ...options, apiKey: key });
    } catch (error) {
      if (i >= 5) throw error;
      await Bun.sleep(10_000 * (i + 1));
    }
  }
}

async function world(onList: boolean) {
  const gateway = createFakeWhatsAppGateway();
  // The tool source needs the world's own db; set after `setup` makes it.
  let deps = null as unknown as WhatsAppAgentDeps;
  const whatsapp = {
    name: "whatsapp",
    tools: (ctx: Parameters<ReturnType<typeof createWhatsAppToolSource>["tools"]>[0]) =>
      createWhatsAppToolSource(deps).tools(ctx),
  };
  const f = await setup({
    rightHand: true,
    contextTools: true,
    askUser: true,
    permissionTools: true,
    askAgent: true,
    react: true,
    chatTools: true,
    issueTools: true,
    skillTools: true,
    scheduleTools: true,
    wikiTools: true,
    toolsOnDemand: true,
    toolSources: [createSetupToolSource({}), createProductHelpToolSource("selfhost"), whatsapp],
  });
  deps = {
    db: f.db,
    gateway,
    keyWrappers: [f.keyWrapper],
    pubsub: f.pubsub,
    hookBase: "http://agentes:3000",
    models: f.gateway,
    machines: null,
    context: f.context,
    sleep: async () => {},
  };
  // Connected by the owner, or by a teammate who then left only themselves on its list.
  const connector = onList ? f.owner : await addMember(f.db, f.org.id, "admin", "Bia");
  const account = await createWhatsAppAccount(deps, connector.id, f.org.id, { label: "Comercial" });
  const secret = gateway.last("connect")?.webhookUrl.split("/").at(-1) as string;
  await handleWhatsAppEvent(deps, secret, {
    event: "Connected",
    data: { status: "open", jid: "5511911112222:3@s.whatsapp.net", pushName: "Comercial" },
    instanceId: "instance-1",
  });
  const dougId = await rightHandId(f.db, f.org.id);
  if (!dougId) throw new Error("no Doug");
  await createChannel(f.db, f.owner.id, f.org.id, { name: "marketing" });
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: dougId });
  return { ...f, deps, account, dougId, dm };
}

const rows: Record<string, unknown>[] = [];
for (let n = 0; n < repeat; n++) {
  for (const { c, onList } of RUNS.filter((x) => !only || only.includes(x.c.id))) {
    {
      const w = await world(onList);
      const label = `${c.id}${c.check ? (onList ? " on-list " : " off-list") : ""}${repeat > 1 ? ` #${n + 1}` : ""}`;
      try {
        const { before = {} } = c;
        if (c.check) {
          await updateWhatsAppAccount(w.deps, w.owner.id, w.org.id, w.account.id, {
            agentId: before.agent === "dev" ? w.agent.id : null,
            ...(before.agent === "dev" ? { agentOn: before.agentOn ?? true } : {}),
            ...(before.agentMode ? { agentMode: before.agentMode } : {}),
          });
        }
        const fake = w.context.judge;
        if (!fake) throw new Error("the world has no judge");
        const fakeAsk = fake.ask.bind(fake);
        fake.ask = (request) =>
          realJudge && (request.kind === "follow_through" || request.kind === "tool_groups")
            ? judge.ask(request)
            : fakeAsk(request);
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
            b.type === "tool_use"
              ? [
                  b.name === "use_tool"
                    ? String(b.input.tool)
                    : b.name === "workspace_action" && b.input.action
                      ? `workspace_action:${String(b.input.action)}`
                      : b.name,
                ]
              : [],
          ),
        );
        const [row] = await w.db
          .select()
          .from(schema.whatsappAccounts)
          .where(eq(schema.whatsappAccounts.id, w.account.id));
        if (!row) throw new Error("the number is gone");
        // The provider refused every try (a rate limit): no verdict on the Doug, an error of the bench.
        if (results.length === 0) throw new Error("the model never answered (provider)");
        const miss = c.check ? c.check(row, { devId: w.agent.id, dougId: w.dougId }) : await c.after?.(w);
        const posted = (await w.db.select().from(schema.messages).where(eq(schema.messages.channelId, w.dm.id))).filter(
          (m) => m.authorType === "agent" && !m.meta.notice && !m.meta.ack,
        );
        const last = posted.at(-1)?.body ?? "";
        const saidCant = /não (tenho|consigo|posso)|n[aã]o d[aá] pra|não é possível|I can't|I don't have/i.test(last);
        console.log(
          `${miss ? "MISS" : "OK  "} ${label}: ${miss ?? "done"}${saidCant ? " · said it can't" : ""} · ${called.join(", ") || "no tools"}\n     ${last.replace(/\s+/g, " ").slice(0, 220)}`,
        );
        rows.push({
          case: c.id,
          whatsapp: Boolean(c.check),
          onList,
          run: n + 1,
          ok: !miss,
          miss,
          saidCant,
          called,
          last,
          calls: results.length,
        });
      } catch (error) {
        console.log(`ERR  ${label}: ${String(error).slice(0, 300)}`);
        rows.push({ case: c.id, onList, run: n + 1, error: String(error) });
      } finally {
        await w.close();
      }
    }
  }
}

const done = rows.filter((r) => !r.error);
const summary = {
  model,
  judge: realJudge ? "real" : "fake (nothing loaded up front)",
  ok: `${done.filter((r) => r.ok).length}/${done.length}`,
  whatsappOnList: `${done.filter((r) => r.whatsapp && r.ok && r.onList).length}/${done.filter((r) => r.whatsapp && r.onList).length}`,
  whatsappOffList: `${done.filter((r) => r.whatsapp && r.ok && !r.onList).length}/${done.filter((r) => r.whatsapp && !r.onList).length}`,
  general: `${done.filter((r) => !r.whatsapp && r.ok).length}/${done.filter((r) => !r.whatsapp).length}`,
  saidCant: done.filter((r) => r.saidCant).length,
  errors: rows.length - done.length,
  modelCalls: done.reduce((s, r) => s + Number(r.calls ?? 0), 0),
};
console.log(JSON.stringify(summary, null, 2));
const out = join(import.meta.dir, "out");
mkdirSync(out, { recursive: true });
const file = join(out, `doug-dm-${model}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(file, JSON.stringify({ summary, rows }, null, 2));
console.log(`report: ${file}`);
