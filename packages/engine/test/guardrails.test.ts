import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  addChannelMember,
  createAgent,
  orgStanding,
  postPersonMessage,
  recordAudit,
  requestReset,
  resetWorkspace,
  setOrgStanding,
} from "../src";
import {
  agentPauseSchema,
  canAccessGovernance,
  checkGuardrailPause,
  DEFAULT_GUARDRAILS,
  domainMatches,
  formatGuardrailPauseMessage,
  GUARDRAIL_AUDIT_ACTIONS,
  GUARDRAIL_REFUSALS,
  getGovernanceOverview,
  getGuardrailsConfig,
  guardrailsPolicyPatchSchema,
  normalizeGuardrails,
  setAgentPaused,
  setWorkspacePause,
  updateGuardrailPolicies,
  workspacePauseSchema,
} from "../src/guardrails";
import { addMember, everyoneWithout, type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const fx = () => f as Fixture;

const auditOf = async (action: string) =>
  fx()
    .db.select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, fx().org.id), eq(schema.auditLog.action, action)));

const runsOf = async (agentId: string) =>
  fx().db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agentId));

async function addInfra() {
  return createAgent(
    fx().db,
    fx().owner.id,
    fx().org.id,
    {
      name: "Infra",
      handle: "infra",
      role: "Infrastructure",
      instructions: "Runbooks.",
      credentialId: fx().credential.id,
    },
    { model: "claude-sonnet-5-5" },
  );
}

/** One queued run for each of `@dev` and `@infra`, with infra's made a background (routine) run. */
async function queuedRuns() {
  const infra = await addInfra();
  await addChannelMember(fx().db, fx().owner.id, fx().org.id, fx().general.id, { agentId: infra.id });
  await postPersonMessage({ db: fx().db, pubsub: fx().pubsub }, fx().owner.id, fx().org.id, fx().general.id, {
    body: "@dev oi",
  });
  await postPersonMessage({ db: fx().db, pubsub: fx().pubsub }, fx().owner.id, fx().org.id, fx().general.id, {
    body: "@infra oi",
  });
  const [infraRun] = await runsOf(infra.id);
  expect(infraRun?.status).toBe("queued");
  await fx()
    .db.update(schema.agentRuns)
    .set({ background: true })
    .where(eq(schema.agentRuns.id, infraRun?.id ?? ""));
  return infra;
}

describe("normalizing", () => {
  test("null, {} and garbage read as the defaults", () => {
    expect(normalizeGuardrails(null)).toEqual(DEFAULT_GUARDRAILS);
    expect(normalizeGuardrails({})).toEqual(DEFAULT_GUARDRAILS);
    expect(normalizeGuardrails("x")).toEqual(DEFAULT_GUARDRAILS);
    expect(normalizeGuardrails({ pause: 3, dlp: { mode: "nope", detectors: { cpf: "yes" } } })).toEqual(
      DEFAULT_GUARDRAILS,
    );
  });

  test("partial config keeps what is valid, cleans lists and drops the rest", () => {
    const c = normalizeGuardrails({
      pause: { autonomy: true, agentIds: ["a", "a", 3, ""], reason: "  incident  " },
      domains: { mode: "allowlist", list: ["HTTPS://Acme.com/path?x=1", "acme.com", "*.Example.org", "bad domain"] },
      outbound: { emailDomains: ["ana@Acme.com.br"], whatsappNumbers: ["+55 (11) 98888-7777", "x"] },
      requireApproval: { categories: ["deploy", "nope", "deploy"], tools: [" gh_merge ", "gh_merge"] },
      dlp: { mode: "redact", detectors: { email: true }, customTerms: ["Projeto X", "projeto x", ""] },
    });
    expect(c.pause).toMatchObject({ autonomy: true, allAgents: false, agentIds: ["a"], reason: "incident" });
    expect(c.domains).toEqual({ mode: "allowlist", list: ["acme.com", "*.example.org"] });
    expect(c.outbound.emailDomains).toEqual(["acme.com.br"]);
    expect(c.outbound.whatsappNumbers).toEqual(["5511988887777"]);
    expect(c.requireApproval).toEqual({
      categories: ["deploy"],
      tools: ["gh_merge"],
      overrideNeverAsk: false,
      codeExecScope: "all",
    });
    expect(
      normalizeGuardrails({ requireApproval: { categories: ["code_exec"], codeExecScope: "host_and_risky" } })
        .requireApproval.codeExecScope,
    ).toBe("host_and_risky");
    expect(
      normalizeGuardrails({ requireApproval: { categories: ["code_exec"], codeExecScope: "unknown" } }).requireApproval
        .codeExecScope,
    ).toBe("all");
    expect(c.dlp).toMatchObject({ mode: "redact", customTerms: ["Projeto X"], scope: "outbound" });
    expect(c.dlp.detectors).toEqual({ ...DEFAULT_GUARDRAILS.dlp.detectors, email: true });
  });

  test("domains match their subdomains; a wildcard only its subdomains", () => {
    expect(domainMatches("api.acme.com", "acme.com")).toBe(true);
    expect(domainMatches("acme.com", "acme.com")).toBe(true);
    expect(domainMatches("notacme.com", "acme.com")).toBe(false);
    expect(domainMatches("a.example.org", "*.example.org")).toBe(true);
    expect(domainMatches("example.org", "*.example.org")).toBe(false);
  });

  test("the schemas hold their limits", () => {
    const many = (n: number, make: (i: number) => string) => Array.from({ length: n }, (_, i) => make(i));
    expect(guardrailsPolicyPatchSchema.safeParse({ domains: { list: many(100, (i) => `d${i}.com`) } }).success).toBe(
      true,
    );
    expect(guardrailsPolicyPatchSchema.safeParse({ domains: { list: many(101, (i) => `d${i}.com`) } }).success).toBe(
      false,
    );
    expect(guardrailsPolicyPatchSchema.safeParse({ domains: { list: ["not a domain"] } }).success).toBe(false);
    expect(
      guardrailsPolicyPatchSchema.safeParse({ requireApproval: { tools: many(51, (i) => `t${i}`) } }).success,
    ).toBe(false);
    expect(guardrailsPolicyPatchSchema.safeParse({ dlp: { customTerms: ["x".repeat(81)] } }).success).toBe(false);
    expect(guardrailsPolicyPatchSchema.safeParse({ dlp: { customTerms: many(51, (i) => `t${i}`) } }).success).toBe(
      false,
    );
    expect(
      guardrailsPolicyPatchSchema.safeParse({ requireApproval: { codeExecScope: "host_and_risky" } }).success,
    ).toBe(true);
    expect(guardrailsPolicyPatchSchema.safeParse({ requireApproval: { codeExecScope: "bogus" } }).success).toBe(false);
    expect(guardrailsPolicyPatchSchema.safeParse({ pause: { allAgents: true } }).success).toBe(false);
    expect(workspacePauseSchema.safeParse({ reason: "x".repeat(301) }).success).toBe(false);
    expect(agentPauseSchema.safeParse({ paused: true, reason: "ok" }).success).toBe(true);
  });
});

describe("policies", () => {
  test("an administrator changes them, the pause stays, the audit keeps counts and the cache drops", async () => {
    f = await setup();
    await setWorkspacePause(fx().db, fx().owner.id, fx().org.id, { autonomy: true, reason: "incident" });
    expect((await getGuardrailsConfig(fx().db, fx().org.id)).pause.autonomy).toBe(true);
    const next = await updateGuardrailPolicies(fx().db, fx().owner.id, fx().org.id, {
      domains: { mode: "denylist", list: ["https://evil.example/x", "evil.example"] },
      dlp: { mode: "block", customTerms: ["Segredo"], detectors: { email: true } },
    });
    expect(next.domains).toEqual({ mode: "denylist", list: ["evil.example"] });
    expect(next.dlp).toMatchObject({ mode: "block", customTerms: ["Segredo"], scope: "outbound" });
    expect(next.dlp.detectors.email).toBe(true);
    expect(next.dlp.detectors.cpf).toBe(true);
    expect(next.pause).toMatchObject({ autonomy: true, reason: "incident" });
    expect(await getGuardrailsConfig(fx().db, fx().org.id)).toEqual(next);

    const [audit] = await auditOf(GUARDRAIL_AUDIT_ACTIONS.policiesUpdated);
    expect(audit?.targetType).toBe("organization");
    expect(JSON.stringify(audit?.details)).not.toContain("Segredo");
    expect(audit?.details).toMatchObject({ after: { dlp: { mode: "block", customTerms: 1 } } });

    // A later patch leaves the sections it doesn't name.
    const again = await updateGuardrailPolicies(fx().db, fx().owner.id, fx().org.id, {
      outbound: { whatsappMode: "allowlist", whatsappNumbers: ["+55 11"] },
    });
    expect(again.domains.mode).toBe("denylist");
    expect(again.outbound).toMatchObject({ whatsappMode: "allowlist", whatsappNumbers: ["5511"] });
  });

  test("a plain member is refused; invalid input is a validation error", async () => {
    f = await setup();
    const bia = await addMember(fx().db, fx().org.id, "member", "bia");
    expect(
      await updateGuardrailPolicies(fx().db, bia.id, fx().org.id, { domains: { mode: "denylist" } }).catch(
        (e) => e.code,
      ),
    ).toBe("forbidden");
    expect(await setWorkspacePause(fx().db, bia.id, fx().org.id, { allAgents: true }).catch((e) => e.code)).toBe(
      "forbidden",
    );
    expect(
      await updateGuardrailPolicies(fx().db, fx().owner.id, fx().org.id, {
        domains: { list: ["not a domain"] },
      }).catch((e) => e.code),
    ).toBe("guardrails.invalid");
  });
});

describe("the kill switch", () => {
  test("autonomy stops only work nobody waits on; allAgents everything; agentIds one agent", async () => {
    f = await setup();
    const org = fx().org.id;
    const agentId = fx().agent.id;
    expect(await checkGuardrailPause(fx().db, org, { agentId, personWaiting: false })).toBeNull();

    await setWorkspacePause(fx().db, fx().owner.id, org, { autonomy: true, reason: "incident" });
    expect(await checkGuardrailPause(fx().db, org, { agentId, personWaiting: true })).toBeNull();
    const autonomy = await checkGuardrailPause(fx().db, org, { agentId, personWaiting: false });
    expect(autonomy).toEqual({ scope: "autonomy", reason: "incident" });
    expect(formatGuardrailPauseMessage(autonomy ?? { scope: "all", reason: null })).toContain("incident");

    await setWorkspacePause(fx().db, fx().owner.id, org, { autonomy: false });
    expect((await getGuardrailsConfig(fx().db, org)).pause.reason).toBeNull();

    await setAgentPaused(fx().db, fx().owner.id, org, agentId, { paused: true });
    expect(await checkGuardrailPause(fx().db, org, { agentId, personWaiting: true })).toEqual({
      scope: "agent",
      reason: null,
    });
    expect(await checkGuardrailPause(fx().db, org, { agentId: "other", personWaiting: false })).toBeNull();

    await setWorkspacePause(fx().db, fx().owner.id, org, { allAgents: true });
    expect(await checkGuardrailPause(fx().db, org, { personWaiting: true })).toEqual({ scope: "all", reason: null });

    const [pausedAudit] = await auditOf(GUARDRAIL_AUDIT_ACTIONS.agentPauseChanged);
    expect(pausedAudit).toMatchObject({ targetType: "agent", targetId: agentId, details: { from: false, to: true } });

    await setAgentPaused(fx().db, fx().owner.id, org, agentId, { paused: false });
    expect((await getGuardrailsConfig(fx().db, org)).pause.agentIds).toEqual([]);
  });

  test("an agent's pause: who manages it; a deleted or unknown agent is not found", async () => {
    f = await setup();
    const bia = await addMember(fx().db, fx().org.id, "member", "bia");
    expect(
      await setAgentPaused(fx().db, bia.id, fx().org.id, fx().agent.id, { paused: true }).catch((e) => e.code),
    ).toBe("guardrails.agent_pause_forbidden");
    expect(
      await setAgentPaused(fx().db, fx().owner.id, fx().org.id, crypto.randomUUID(), { paused: true }).catch(
        (e) => e.code,
      ),
    ).toBe("not_found");
  });

  test("cancelRunning stops what the pause covers: autonomy only background work, allAgents the rest", async () => {
    f = await setup();
    const infra = await queuedRuns();
    const autonomy = await setWorkspacePause(fx().db, fx().owner.id, fx().org.id, {
      autonomy: true,
      cancelRunning: true,
    });
    expect(autonomy.canceledRuns).toBe(1);
    expect((await runsOf(infra.id))[0]?.status).toBe("canceled");
    expect((await runsOf(fx().agent.id))[0]?.status).toBe("queued");

    const all = await setWorkspacePause(fx().db, fx().owner.id, fx().org.id, { allAgents: true, cancelRunning: true });
    expect(all.canceledRuns).toBe(1);
    expect((await runsOf(fx().agent.id))[0]?.status).toBe("canceled");
  });

  test("cancelRunning on one agent stops only its runs", async () => {
    f = await setup();
    const infra = await queuedRuns();
    const done = await setAgentPaused(fx().db, fx().owner.id, fx().org.id, fx().agent.id, {
      paused: true,
      cancelRunning: true,
    });
    expect(done.canceledRuns).toBe(1);
    expect((await runsOf(fx().agent.id))[0]?.status).toBe("canceled");
    expect((await runsOf(infra.id))[0]?.status).toBe("queued");
  });

  test("never touches the workspace's standing: an operator's hold stays through pause and resume", async () => {
    f = await setup();
    await setOrgStanding({ db: fx().db }, fx().org.id, {
      state: "hold",
      reason: "legal_hold",
      note: null,
      notice: "shown",
    });
    const held = await orgStanding(fx().db, fx().org.id);
    expect(held.state).toBe("hold");
    // A held workspace refuses changes from its people; its owner's pause, when it gets through, leaves the hold.
    await setWorkspacePause(fx().db, fx().owner.id, fx().org.id, { allAgents: true }).catch(() => null);
    await setWorkspacePause(fx().db, fx().owner.id, fx().org.id, { allAgents: false }).catch(() => null);
    const [row] = await fx()
      .db.select({ state: schema.organizations.standing, reason: schema.organizations.standingReason })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, fx().org.id));
    expect(row).toEqual({ state: "hold", reason: "legal_hold" });

    // Lifted by the operator, the workspace's own pause is still its own.
    await setOrgStanding({ db: fx().db }, fx().org.id, { state: "active", reason: null, note: null, notice: "shown" });
    await setWorkspacePause(fx().db, fx().owner.id, fx().org.id, { allAgents: true });
    const [after] = await fx()
      .db.select({ state: schema.organizations.standing })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, fx().org.id));
    expect(after?.state).toBe("active");
    expect((await getGuardrailsConfig(fx().db, fx().org.id)).pause.allAgents).toBe(true);
  });

  test("a workspace reset keeps the policies and clears the agents paused by id", async () => {
    f = await setup();
    await updateGuardrailPolicies(fx().db, fx().owner.id, fx().org.id, {
      domains: { mode: "denylist", list: ["evil.example"] },
      dlp: { mode: "audit" },
    });
    await setAgentPaused(fx().db, fx().owner.id, fx().org.id, fx().agent.id, { paused: true });
    await setWorkspacePause(fx().db, fx().owner.id, fx().org.id, { autonomy: true, reason: "incident" });
    await requestReset(fx().db, fx().owner.id, fx().org.id);
    const deps = {
      db: fx().db,
      pubsub: fx().pubsub,
      artifacts: fx().artifactDeps,
      blobs: fx().artifactDeps.blobs,
    };
    expect(await resetWorkspace(deps, fx().org.id)).toBe(true);
    const [row] = await fx()
      .db.select({ guardrails: schema.organizationSettings.guardrails })
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.orgId, fx().org.id));
    const after = normalizeGuardrails(row?.guardrails);
    expect(after.pause.agentIds).toEqual([]);
    expect(after.pause).toMatchObject({ autonomy: true, reason: "incident" });
    expect(after.domains).toEqual({ mode: "denylist", list: ["evil.example"] });
    expect(after.dlp.mode).toBe("audit");
  });
});

describe("the governance overview", () => {
  test("posture, agent levels, isolation, brakes, stats and recent events", async () => {
    f = await setup();
    const db = fx().db;
    const org = fx().org.id;
    await addInfra();
    await db
      .update(schema.agents)
      .set({ approvalsLevel: "never", approvalsLevelOwn: true, autonomyBrakes: { costly: "ask", maxUnrequested: 4 } })
      .where(eq(schema.agents.id, fx().agent.id));
    await db.update(schema.channels).set({ isolated: true }).where(eq(schema.channels.id, fx().general.id));
    await setAgentPaused(db, fx().owner.id, org, fx().agent.id, { paused: true });
    await updateGuardrailPolicies(db, fx().owner.id, org, { dlp: { mode: "redact" } });

    const tool = (refusal: string | null, extra: Record<string, unknown> = {}) =>
      recordAudit(db, {
        orgId: org,
        actor: { type: "agent", id: fx().agent.id },
        action: "tool.call",
        target: { type: "tool", id: "send_email" },
        details: {
          kind: "external",
          title: "Email",
          input: { to: "secret@x.com" },
          ...(refusal ? { refusal } : {}),
          ...extra,
        },
        outcome: "refused",
      });
    await tool(GUARDRAIL_REFUSALS.dlp, { dlp: { action: "block", detectors: ["cpf"] } });
    await tool(null, { dlp: { action: "redact", detectors: ["email"] } });
    await tool(GUARDRAIL_REFUSALS.domain);
    await tool(GUARDRAIL_REFUSALS.outbound);
    await tool("policy");
    await tool("prompt_injection");
    await tool("usage_cap");
    await tool("policy", { personalOf: "someone-else" });
    await recordAudit(db, {
      orgId: org,
      actor: { type: "person", id: fx().owner.id },
      action: "approval.refused",
      target: { type: "approval", id: crypto.randomUUID() },
      details: { tool: "deploy", agentId: fx().agent.id, title: "Deploy" },
    });
    await tool(GUARDRAIL_REFUSALS.domain);

    const view = await getGovernanceOverview(db, fx().owner.id, org);
    expect(view).toMatchObject({
      canEdit: true,
      canPause: true,
      canViewAudit: true,
      canManageAgents: true,
      canApproveActions: true,
      approvalsDefault: "risky",
    });
    expect(view.config.dlp.mode).toBe("redact");
    const dev = view.agentLevels.find((a) => a.id === fx().agent.id);
    expect(dev).toMatchObject({
      approvalsLevel: "never",
      approvalsLevelOwn: true,
      effectiveLevel: "never",
      paused: true,
    });
    const infra = view.agentLevels.find((a) => a.handle === "infra");
    expect(infra).toMatchObject({ effectiveLevel: "risky", paused: false });
    expect(view.isolationSummary).toMatchObject({ separateOperation: false, isolatedChannelsCount: 1 });
    expect(view.brakesSummary).toEqual([
      expect.objectContaining({ agentId: fx().agent.id, costly: "ask", maxUnrequested: 4 }),
    ]);
    expect(view.stats7d).toEqual({
      totalGuardrailEvents: 10,
      dlpDetections: 2,
      dlpBlocks: 1,
      dlpRedactions: 1,
      domainBlocks: 2,
      outboundBlocks: 1,
      promptInjections: 1,
      policyRefusals: 2,
      usageCaps: 1,
      approvalsDenied: 1,
    });
    expect(view.recentEvents.length).toBeGreaterThanOrEqual(12);
    expect(view.recentEvents.some((e) => e.kind === "config")).toBe(true);
    expect(JSON.stringify(view.recentEvents)).not.toContain("secret@x.com");
    expect(view.recentEvents.find((e) => e.kind === "policy" && e.summary.includes("own connection"))).toBeTruthy();
    expect(view.recentEvents.find((e) => e.kind === "dlp")?.actorName).toBe("Dev");

    // A week from now the events are out of the stats, still listed for 30 days.
    const later = await getGovernanceOverview(db, fx().owner.id, org, new Date(Date.now() + 8 * 24 * 3600_000));
    expect(later.stats7d.totalGuardrailEvents).toBe(0);
    expect(later.recentEvents.length).toBeGreaterThan(0);
  });

  test("only who configures, manages agents, reads the audit or approves sees it", async () => {
    f = await setup();
    const bia = await addMember(fx().db, fx().org.id, "member", "bia");
    for (const key of ["approve_actions", "view_audit", "manage_agents", "configure"])
      await everyoneWithout(fx().db, fx().org.id, key);
    expect(await getGovernanceOverview(fx().db, bia.id, fx().org.id).catch((e) => e.code)).toBe("guardrails.forbidden");
    expect(canAccessGovernance({ permissions: new Set(["view_audit"]) } as never)).toBe(true);
    expect(canAccessGovernance({ permissions: new Set(["read"]) } as never)).toBe(false);
  });
});
