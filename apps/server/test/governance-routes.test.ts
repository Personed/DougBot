import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { recordAudit } from "@talos/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
});
afterEach(() => t.close());

const VALID_CPF = "529.982.247-25";
const VALID_CNPJ = "11.222.333/0001-81";
const VALID_CARD = "4111 1111 1111 1111";

/** An owner (every governance key) and a plain member (none), in one workspace. */
async function setupWorkspace() {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const ownerId = ((await (await owner("/api/app/me")).json()) as { user: { id: string } }).user.id;
  const seeded = await seedOrg(owner);

  const member = browser(t);
  await signUp(member, "ana@example.com");
  const { url } = (await (
    await owner(`/api/app/organizations/${seeded.orgId}/invitations`, {
      json: { email: "ana@example.com", role: "member" },
    })
  ).json()) as { url: string };
  await member(`/api/app/invitations/${url.split("/invite/")[1]}/accept`, { json: {} });

  const api = (b: typeof owner) => (path: string, init?: Parameters<typeof owner>[1]) =>
    b(`/api/app/organizations/${seeded.orgId}${path}`, init);
  return { ...seeded, ownerId, owner: api(owner), member: api(member) };
}

type Overview = {
  config: {
    pause: { autonomy: boolean; allAgents: boolean; agentIds: string[]; reason: string | null };
    domains: { mode: string; list: string[] };
    dlp: { mode: string; detectors: Record<string, boolean>; customTerms: string[] };
  };
  canEdit: boolean;
  agentLevels: { id: string; paused: boolean }[];
  approvalRulesCount: number;
  recentEvents: { action: string }[];
};

test("governance needs a session, and a plain member gets 403 everywhere", async () => {
  const w = await setupWorkspace();
  const base = `/api/app/organizations/${w.orgId}`;
  expect((await t.app.request(`${base}/governance`)).status).toBe(401);
  expect((await t.app.request(`${base}/governance/approval-rules`)).status).toBe(401);
  expect((await t.app.request(`${base}/audit/export`)).status).toBe(401);

  expect((await w.member("/governance")).status).toBe(403);
  expect((await w.member("/governance/policies", { method: "PUT", json: { dlp: { mode: "block" } } })).status).toBe(
    403,
  );
  expect((await w.member("/governance/pause", { method: "PUT", json: { allAgents: true } })).status).toBe(403);
  expect(
    (await w.member(`/governance/agents/${w.agentId}/pause`, { method: "PUT", json: { paused: true } })).status,
  ).toBe(403);
  expect((await w.member("/governance/dlp/test", { json: { text: `CPF ${VALID_CPF}` } })).status).toBe(403);
  expect((await w.member("/audit/export")).status).toBe(403);
  expect((await w.member("/audit/export?format=json")).status).toBe(403);
  // A member decides no approvals and manages no agent: no rules listed.
  expect(await (await w.member("/governance/approval-rules")).json()).toEqual({ rules: [] });

  // Nothing the member tried changed anything.
  const overview = (await (await w.owner("/governance")).json()) as Overview;
  expect(overview.config.pause).toMatchObject({ autonomy: false, allAgents: false, agentIds: [] });
  expect(overview.config.dlp.mode).toBe("off");
});

test("policies, the workspace pause and one agent's pause persist and show in the overview", async () => {
  const w = await setupWorkspace();

  const first = await w.owner("/governance");
  expect(first.status).toBe(200);
  const firstView = (await first.json()) as Overview;
  expect(firstView).toMatchObject({
    canEdit: true,
    canPause: true,
    config: { domains: { mode: "off", list: [] }, dlp: { mode: "off" } },
  });
  expect(firstView.agentLevels.find((a) => a.id === w.agentId)).toMatchObject({ paused: false });

  const saved = await w.owner("/governance/policies", {
    method: "PUT",
    json: {
      domains: { mode: "denylist", list: ["https://Evil.example.com/path", "*.bad.io", "evil.example.com"] },
      requireApproval: { categories: ["external_send", "delete"] },
      dlp: { mode: "block", detectors: { email: true }, customTerms: ["Projeto Fênix"] },
    },
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    domains: { mode: "denylist", list: ["evil.example.com", "*.bad.io"] },
    requireApproval: { categories: ["external_send", "delete"] },
    dlp: { mode: "block", detectors: { cpf: true, email: true }, customTerms: ["Projeto Fênix"] },
  });
  // Strict bodies: an unknown key, or the pause through the policies, is refused.
  expect((await w.owner("/governance/policies", { method: "PUT", json: { pause: { allAgents: true } } })).status).toBe(
    400,
  );
  expect((await w.owner("/governance/policies", { method: "PUT", json: { dlp: { mode: "loud" } } })).status).toBe(400);

  const paused = await w.owner("/governance/pause", {
    method: "PUT",
    json: { autonomy: true, reason: "Auditoria em curso" },
  });
  expect(paused.status).toBe(200);
  expect(await paused.json()).toMatchObject({
    canceledRuns: 0,
    config: { pause: { autonomy: true, allAgents: false, reason: "Auditoria em curso" } },
  });
  const all = await w.owner("/governance/pause", { method: "PUT", json: { allAgents: true, cancelRunning: true } });
  expect(await all.json()).toMatchObject({ config: { pause: { autonomy: true, allAgents: true } } });
  expect((await w.owner("/governance/pause", { method: "PUT", json: { reason: "x".repeat(301) } })).status).toBe(400);

  let overview = (await (await w.owner("/governance")).json()) as Overview;
  expect(overview.config.domains.mode).toBe("denylist");
  expect(overview.agentLevels.every((a) => a.paused)).toBe(true);

  const lifted = await w.owner("/governance/pause", { method: "PUT", json: { autonomy: false, allAgents: false } });
  expect(await lifted.json()).toMatchObject({ config: { pause: { autonomy: false, allAgents: false, reason: null } } });

  const one = await w.owner(`/governance/agents/${w.agentId}/pause`, { method: "PUT", json: { paused: true } });
  expect(one.status).toBe(200);
  expect(await one.json()).toMatchObject({ canceledRuns: 0, config: { pause: { agentIds: [w.agentId] } } });
  overview = (await (await w.owner("/governance")).json()) as Overview;
  expect(overview.agentLevels.find((a) => a.id === w.agentId)?.paused).toBe(true);

  const back = await w.owner(`/governance/agents/${w.agentId}/pause`, { method: "PUT", json: { paused: false } });
  expect(await back.json()).toMatchObject({ config: { pause: { agentIds: [] } } });
  expect(
    (await w.owner(`/governance/agents/${crypto.randomUUID()}/pause`, { method: "PUT", json: { paused: true } }))
      .status,
  ).toBe(404);
  expect((await w.owner("/governance/agents/not-a-uuid/pause", { method: "PUT", json: { paused: true } })).status).toBe(
    400,
  );

  // Every change is in the log, and shows among the recent events.
  overview = (await (await w.owner("/governance")).json()) as Overview;
  const actions = overview.recentEvents.map((e) => e.action);
  expect(actions).toContain("guardrails.policies_updated");
  expect(actions).toContain("guardrails.pause_changed");
  expect(actions).toContain("guardrails.agent_pause_changed");
});

test("approval rules: listed across agents and removed by id", async () => {
  const w = await setupWorkspace();
  const [rule] = await t.db
    .insert(schema.approvalRules)
    .values({ orgId: w.orgId, agentId: w.agentId, tool: "command", action: "git push", createdByUserId: w.ownerId })
    .returning({ id: schema.approvalRules.id });
  if (!rule) throw new Error("no rule");

  const listed = await w.owner("/governance/approval-rules");
  expect(listed.status).toBe(200);
  expect(await listed.json()).toMatchObject({
    rules: [
      {
        id: rule.id,
        agentId: w.agentId,
        agentName: "Dev",
        agentHandle: "dev",
        connectionId: null,
        tool: "command",
        action: "git push",
        createdByUserId: w.ownerId,
      },
    ],
  });
  expect(((await (await w.owner("/governance")).json()) as Overview).approvalRulesCount).toBe(1);

  // A member may not remove what they don't decide.
  expect((await w.member(`/governance/approval-rules/${rule.id}`, { method: "DELETE" })).status).toBe(403);

  const removed = await w.owner(`/governance/approval-rules/${rule.id}`, { method: "DELETE" });
  expect(removed.status).toBe(200);
  expect(await removed.json()).toEqual({ ok: true, agentId: w.agentId, ruleId: rule.id });
  expect(await t.db.select().from(schema.approvalRules).where(eq(schema.approvalRules.id, rule.id))).toEqual([]);
  expect((await w.owner(`/governance/approval-rules/${rule.id}`, { method: "DELETE" })).status).toBe(404);
  expect(await (await w.owner("/governance/approval-rules")).json()).toEqual({ rules: [] });
});

test("the DLP tester finds and redacts, even while DLP is off, and writes nothing", async () => {
  const w = await setupWorkspace();
  const settingsBefore = await t.db.select().from(schema.organizationSettings);
  const auditBefore = await t.db.select().from(schema.auditLog);

  const text = `CPF ${VALID_CPF}, CNPJ ${VALID_CNPJ}, cartão ${VALID_CARD}, fim.`;
  const res = await w.owner("/governance/dlp/test", { json: { text } });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    matched: boolean;
    findings: { detector: string; count: number; samplesMasked: string[] }[];
    redacted: string;
  };
  expect(body.matched).toBe(true);
  expect(body.findings.map((f) => f.detector).sort()).toEqual(["cnpj", "cpf", "creditCard"]);
  expect(body.redacted).toBe("CPF [REDACTED:CPF], CNPJ [REDACTED:CNPJ], cartão [REDACTED:CARTAO], fim.");
  const raw = JSON.stringify(body);
  expect(raw).not.toContain(VALID_CPF);
  expect(raw).not.toContain(VALID_CNPJ);
  expect(raw).not.toContain(VALID_CARD);

  // A tried patch is laid over the saved settings: a custom term, and a detector turned off.
  const tried = (await (
    await w.owner("/governance/dlp/test", {
      json: { text: `Projeto Fênix e CPF ${VALID_CPF}`, dlp: { detectors: { cpf: false }, customTerms: ["fênix"] } },
    })
  ).json()) as { redacted: string; findings: { detector: string }[] };
  expect(tried.findings.map((f) => f.detector)).toEqual(["customTerm"]);
  expect(tried.redacted).toBe(`Projeto [REDACTED:TERMO] e CPF ${VALID_CPF}`);

  const clean = (await (await w.owner("/governance/dlp/test", { json: { text: "nada aqui" } })).json()) as {
    matched: boolean;
    redacted: string;
  };
  expect(clean).toMatchObject({ matched: false, redacted: "nada aqui" });

  expect((await w.owner("/governance/dlp/test", { json: { text: "x".repeat(50_001) } })).status).toBe(400);
  expect((await w.owner("/governance/dlp/test", { json: { text: "a", extra: true } })).status).toBe(400);

  expect(await t.db.select().from(schema.organizationSettings)).toEqual(settingsBefore);
  expect(await t.db.select().from(schema.auditLog)).toHaveLength(auditBefore.length);
});

test("the audit log's search, dates and guardrails filter, and its export as CSV and JSON", async () => {
  const w = await setupWorkspace();
  const tool = (target: string, details: Record<string, unknown>, outcome: schema.AuditOutcome = "done") =>
    recordAudit(t.db, {
      orgId: w.orgId,
      actor: { type: "agent", id: w.agentId },
      action: "tool.call",
      target: { type: "tool", id: target },
      details: { kind: "external", behind: "person", input: {}, ...details },
      outcome,
    });
  await tool("send_report", { title: "Gmail: Send the Q3 report" });
  await tool("evil_tool", { title: "=cmd|'/C calc'!A0" });
  await tool("blocked_fetch", { title: "Open evil.example.com", refusal: "guardrail_domain" }, "refused");

  type Page = { rows: { target: { id: string | null }; action: string }[] };
  const ids = async (query: string) =>
    ((await (await w.owner(`/audit?${query}`)).json()) as Page).rows.map((r) => r.target.id);

  expect(await ids("q=q3%20report")).toEqual(["send_report"]);
  expect(await ids("guardrailsOnly=true")).toEqual(["blocked_fetch"]);
  const today = new Date().toISOString().slice(0, 10);
  expect(await ids(`from=${today}&to=${today}&q=evil`)).toEqual(["blocked_fetch", "evil_tool"]);
  expect(await ids("to=2000-01-01")).toEqual([]);
  expect((await w.owner(`/audit?q=${"x".repeat(201)}`)).status).toBe(400);
  expect((await w.owner("/audit?guardrailsOnly=yes")).status).toBe(400);

  const csv = await w.owner("/audit/export?format=csv&kind=tool");
  expect(csv.status).toBe(200);
  expect(csv.headers.get("content-type")).toBe("text/csv; charset=utf-8");
  expect(csv.headers.get("content-disposition")).toBe(`attachment; filename="audit-${w.orgId.slice(0, 8)}.csv"`);
  expect(csv.headers.get("cache-control")).toBe("no-store");
  const csvText = await csv.text();
  expect(csvText).toContain("id,at,actor_type,actor_id,actor_name,action,target_type,target_id,outcome,");
  expect(csvText).toContain("send_report");
  // A title a spreadsheet would run as a formula starts with a quote.
  expect(csvText).toContain(",'=cmd|'/C calc'!A0");
  expect(csvText).not.toMatch(/,=cmd/);

  // CSV is the default; the filters apply to the file as to the page.
  const plain = await w.owner("/audit/export?guardrailsOnly=true");
  expect(plain.headers.get("content-type")).toBe("text/csv; charset=utf-8");
  const plainText = await plain.text();
  expect(plainText).toContain("blocked_fetch");
  expect(plainText).not.toContain("send_report");

  const json = await w.owner("/audit/export?format=json&q=report");
  expect(json.status).toBe(200);
  expect(json.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(json.headers.get("content-disposition")).toBe(`attachment; filename="audit-${w.orgId.slice(0, 8)}.json"`);
  expect(json.headers.get("cache-control")).toBe("no-store");
  const parsed = (await json.json()) as { count: number; exportedAt: string; rows: { target: { id: string } }[] };
  expect(parsed.count).toBe(1);
  expect(parsed.rows.map((r) => r.target.id)).toEqual(["send_report"]);
  expect(Number.isNaN(new Date(parsed.exportedAt).getTime())).toBe(false);

  expect((await w.owner("/audit/export?format=xml")).status).toBe(400);
});
