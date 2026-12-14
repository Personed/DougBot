import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  AUDIT_EXPORT_MAX,
  allowAuditPurge,
  createChannel,
  createRole,
  exportAudit,
  ForbiddenError,
  listAudit,
  listOrgApprovalRules,
  NotFoundError,
  recordAudit,
  removeOrgApprovalRule,
  setMemberRoles,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

/** A workspace whose log starts empty (the fixture's own rows, its credential and agent, cleared). */
async function fresh() {
  const fx = await setup();
  await fx.db.transaction(async (tx) => {
    await allowAuditPurge(tx, "test");
    await tx.delete(schema.auditLog);
  });
  return fx;
}

const call = (
  fx: Fixture,
  tool: string,
  details: Record<string, unknown>,
  extra: { outcome?: schema.AuditOutcome; channelId?: string } = {},
) =>
  recordAudit(fx.db, {
    orgId: fx.org.id,
    actor: { type: "agent", id: fx.agent.id },
    action: "tool.call",
    target: { type: "tool", id: tool },
    details: { kind: "external", behind: "person", input: {}, ...details },
    channelId: extra.channelId ?? null,
    outcome: extra.outcome ?? "done",
  });

const change = (fx: Fixture, action: string, details: Record<string, unknown> = {}) =>
  recordAudit(fx.db, {
    orgId: fx.org.id,
    actor: { type: "person", id: fx.owner.id },
    action,
    target: { type: "organization", id: fx.org.id },
    details,
  });

/** A member who holds `view_audit` and nothing above it. */
async function auditor(fx: Fixture) {
  const role = await createRole(fx.db, fx.owner.id, fx.org.id, { name: "Auditoria", permissions: ["view_audit"] });
  const user = await addMember(fx.db, fx.org.id, "member", "auditor");
  await setMemberRoles(fx.db, fx.owner.id, fx.org.id, user.id, [role.id]);
  return user;
}

const actions = async (userId: string, filter: Parameters<typeof listAudit>[3]) =>
  (await listAudit(f.db, userId, f.org.id, filter)).rows.map((r) => r.target.id ?? r.action);

describe("searching the audit log", () => {
  test("matches the action, the tool and the details shown; % and _ are taken literally", async () => {
    f = await fresh();
    await call(f, "send_email", { title: "Gmail: Send the Q3 report" });
    await call(f, "close_ticket", { refusal: "budget_exhausted" }, { outcome: "refused" });
    await call(f, "discount_tool", { title: "Give 50% off" });
    await call(f, "rename_file", { title: "file_name" });
    await call(f, "plain_tool", { title: "fileXname and 50 off" });
    await change(f, "organization.usage_caps", { reason: "too costly" });

    expect(await actions(f.owner.id, { q: "q3 REPORT" })).toEqual(["send_email"]);
    expect(await actions(f.owner.id, { q: "budget_exhausted" })).toEqual(["close_ticket"]);
    expect(await actions(f.owner.id, { q: "usage_caps" })).toEqual([f.org.id]);
    expect(await actions(f.owner.id, { q: "costly" })).toEqual([f.org.id]);
    expect(await actions(f.owner.id, { q: "close_tick" })).toEqual(["close_ticket"]);
    // `%` and `_` are characters to find, never wildcards.
    expect(await actions(f.owner.id, { q: "50%" })).toEqual(["discount_tool"]);
    expect(await actions(f.owner.id, { q: "file_name" })).toEqual(["rename_file"]);
    expect(await actions(f.owner.id, { q: "%" })).toEqual(["discount_tool"]);
    expect(await actions(f.owner.id, { q: "\\" })).toEqual([]);
    // Blank searches nothing; a long one is cut, not refused.
    expect(await actions(f.owner.id, { q: "   " })).toHaveLength(6);
    expect(await actions(f.owner.id, { q: `report${"x".repeat(500)}` })).toEqual([]);
  });

  test("never finds a title the reader isn't shown: someone else's connection, a conversation they don't read", async () => {
    f = await fresh();
    const walter = await addMember(f.db, f.org.id, "member", "walter");
    const reader = await auditor(f);
    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "board", visibility: "private" });
    await call(f, "crm_remove_note", { title: "Walter's CRM: Remove Acme note", personalOf: walter.id });
    await call(f, "create_issue", { title: "Layoff plan for Acme" }, { channelId: secret.id });
    await call(f, "create_issue", { title: "Onboarding Acme" }, { channelId: f.general.id });

    // Another person's own connection: nobody else finds it by its title, admins and owners included.
    expect(await actions(f.owner.id, { q: "Remove Acme" })).toEqual([]);
    expect(await actions(walter.id, { q: "Remove Acme" }).catch((e) => e)).toBeInstanceOf(ForbiddenError);
    // An administrator reads every conversation; view_audit alone doesn't find what was typed in a closed one.
    expect(await actions(f.owner.id, { q: "Layoff" })).toEqual(["create_issue"]);
    expect(await actions(reader.id, { q: "Layoff" })).toEqual([]);
    expect(await actions(reader.id, { q: "Acme" })).toEqual(["create_issue"]);
    const seen = (await listAudit(f.db, reader.id, f.org.id, { q: "Acme" })).rows;
    expect(seen.map((r) => r.details.title)).toEqual(["Onboarding Acme"]);
    // The tool's own name is shown to all, so it still finds the rows, their titles hidden.
    const byTool = (await listAudit(f.db, reader.id, f.org.id, { q: "create_issue" })).rows;
    expect(byTool).toHaveLength(2);
    expect(JSON.stringify(byTool)).not.toContain("Layoff");
  });

  test("from and to bound the moment; a bare date takes its whole day; invalid ones are ignored", async () => {
    f = await fresh();
    await call(f, "old_tool", {});
    await call(f, "mid_tool", {});
    await call(f, "new_tool", {});
    const at = (tool: string, when: string) =>
      f.db.transaction(async (tx) => {
        await allowAuditPurge(tx, "test");
        await tx
          .update(schema.auditLog)
          .set({ createdAt: new Date(when) })
          .where(eq(schema.auditLog.targetId, tool));
      });
    await at("old_tool", "2026-11-01T10:00:00Z");
    await at("mid_tool", "2026-11-15T23:30:00Z");
    await at("new_tool", "2026-12-01T08:00:00Z");

    expect(await actions(f.owner.id, { from: "2026-11-10" })).toEqual(["new_tool", "mid_tool"]);
    expect(await actions(f.owner.id, { to: "2026-11-15" })).toEqual(["mid_tool", "old_tool"]);
    expect(await actions(f.owner.id, { to: "2026-11-15T12:00:00Z" })).toEqual(["old_tool"]);
    expect(await actions(f.owner.id, { from: "2026-11-15", to: "2026-11-15" })).toEqual(["mid_tool"]);
    expect(await actions(f.owner.id, { from: "not a date", to: "nope" })).toHaveLength(3);
  });

  test("guardrailsOnly keeps refusals, guardrail rules, denied approvals and the brakes", async () => {
    f = await fresh();
    await call(f, "send_email", {});
    await call(f, "close_ticket", {}, { outcome: "refused" });
    await call(f, "noted_tool", { refusal: "outside_hours" }, { outcome: "failed" });
    await change(f, "guardrail.created");
    await change(f, "guardrails.updated");
    await change(f, "approval.denied");
    await change(f, "organization.purchase_limit");
    await change(f, "organization.renamed");
    await change(f, "guardrailish.other");

    const kept = await listAudit(f.db, f.owner.id, f.org.id, { guardrailsOnly: true });
    expect(kept.rows.map((r) => (r.target.id === f.org.id ? r.action : r.target.id)).sort()).toEqual(
      [
        "approval.denied",
        "close_ticket",
        "guardrail.created",
        "guardrails.updated",
        "noted_tool",
        "organization.purchase_limit",
      ].sort(),
    );
  });

  test("configOnly matches workspace, agent, access and governance settings changes and excludes tool calls and chatter", async () => {
    f = await fresh();
    const expected = [
      "organization.updated",
      "org.memory_review_changed",
      "guardrails.policies_updated",
      "usage.caps_changed",
      "agent.brain",
      "agent.access_changed",
      "agent.reports_to_changed",
      "role.permission_set",
      "access_review.cadence",
      "account.stand_in_order",
      "machine.renamed",
      "sector.created",
      "group.updated",
      "member.roles_changed",
    ];
    for (const action of expected) await change(f, action);
    // Excluded: tool calls, runtime detections, chatter, content edits, audit reads.
    await call(f, "send_email", {});
    await change(f, "message.reported");
    await change(f, "issue.deleted");
    await change(f, "wiki.page_updated");
    await change(f, "guardrails.dlp_detected");
    await change(f, "guardrail.prompt_injection");
    await change(f, "machine.exec");
    await change(f, "agent.merged_without_asking");
    await change(f, "audit.read");

    const kept = await listAudit(f.db, f.owner.id, f.org.id, { configOnly: true });
    expect(kept.rows.map((r) => r.action).sort()).toEqual([...expected].sort());
  });
});

describe("exporting the audit log", () => {
  test("CSV: one row per line, quoted where needed, formulas defused", async () => {
    f = await fresh();
    await call(f, "evil_tool", { title: "=cmd|'/C calc'!A0", reason: 'said "no", then\nleft' });
    await call(f, "plus_tool", { title: "+1 and -2", refusal: "@SUM(A1)" }, { outcome: "refused" });

    const file = await exportAudit(f.db, f.owner.id, f.org.id, {}, "csv");
    expect(file.contentType).toBe("text/csv; charset=utf-8");
    expect(file.filename).toBe(`audit-${f.org.id.slice(0, 8)}.csv`);
    expect(file.body.startsWith("﻿id,at,actor_type,actor_id,actor_name,action,target_type,target_id,outcome,")).toBe(
      true,
    );
    // Then the chain's columns (docs/adr/doug-0152-auditable-ai-governance.md).
    expect(file.body).toContain(
      "channel_name,on_behalf_of,refusal,reason,title,seq,hash,operation_id,cause,annotations\r\n",
    );
    expect(file.body).toContain(`,'=cmd|'/C calc'!A0`);
    expect(file.body).not.toMatch(/,=cmd/);
    expect(file.body).toContain(`"said ""no"", then\nleft"`);
    expect(file.body).toContain(",'@SUM(A1),");
    expect(file.body).toMatch(/,'\+1 and -2,\d+,[0-9a-f]{64},/);
    expect(file.body).toContain(",Dev,tool.call,tool,evil_tool,done,");
  });

  test("JSON carries what listAudit shows: secrets masked, someone else's connection kept to themselves", async () => {
    f = await fresh();
    const walter = await addMember(f.db, f.org.id, "member", "walter");
    await call(f, "crm_remove_note", { title: "Walter's CRM: Remove note", personalOf: walter.id });
    await change(f, "connector.renamed", {
      personalOf: walter.id,
      label: "CRM",
      tools: ["crm_secret_tool"],
      description: "Walter's private pipeline",
    });
    await change(f, "credential.rotated", { note: "use sk-ant-abcdefghijklmnopqrstuv now", token: "plain-token-1" });

    const file = await exportAudit(f.db, f.owner.id, f.org.id, {}, "json");
    expect(file.contentType).toBe("application/json; charset=utf-8");
    expect(file.filename).toBe(`audit-${f.org.id.slice(0, 8)}.json`);
    const parsed = JSON.parse(file.body) as { count: number; exportedAt: string; rows: unknown[] };
    expect(parsed.count).toBe(3);
    expect(parsed.rows).toHaveLength(3);
    expect(Number.isNaN(new Date(parsed.exportedAt).getTime())).toBe(false);
    expect(file.body).not.toContain("Remove note");
    expect(file.body).not.toContain("crm_secret_tool");
    expect(file.body).not.toContain("private pipeline");
    expect(file.body).not.toContain("abcdefghijklmnopqrstuv");
    expect(file.body).not.toContain("plain-token-1");
    expect(file.body).toContain('"label": "CRM"');
  });

  test("follows the filters, pages through, stops at the cap and asks view_audit", async () => {
    f = await fresh();
    await f.db.insert(schema.auditLog).values(
      Array.from({ length: 450 }, (_, i) => ({
        orgId: f.org.id,
        actorType: "system",
        action: i % 3 === 0 ? "approval.denied" : "organization.renamed",
        targetType: "organization",
        targetId: f.org.id,
      })),
    );
    const all = JSON.parse((await exportAudit(f.db, f.owner.id, f.org.id, {}, "json")).body) as { count: number };
    expect(all.count).toBe(450);
    const denied = JSON.parse(
      (await exportAudit(f.db, f.owner.id, f.org.id, { guardrailsOnly: true }, "json")).body,
    ) as { count: number };
    expect(denied.count).toBe(150);
    const csv = await exportAudit(f.db, f.owner.id, f.org.id, { q: "denied" });
    expect(csv.body.trimEnd().split("\r\n")).toHaveLength(151);
    expect(AUDIT_EXPORT_MAX).toBe(2000);
    const member = await addMember(f.db, f.org.id, "member", "bia");
    await expect(exportAudit(f.db, member.id, f.org.id)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("the workspace's Aprovar sempre rules", () => {
  async function world(fx: Fixture) {
    const bia = await addMember(fx.db, fx.org.id, "member", "bia");
    const caio = await addMember(fx.db, fx.org.id, "member", "caio");
    const [biaAgent] = await fx.db
      .insert(schema.agents)
      .values({
        orgId: fx.org.id,
        name: "Bia's helper",
        handle: "helper",
        role: "Helper",
        instructions: "",
        ownerUserId: bia.id,
        model: fx.agent.model,
        credentialId: fx.agent.credentialId,
        brain: fx.agent.brain,
      })
      .returning();
    if (!biaAgent) throw new Error("no agent");
    const [team, mine] = await fx.db
      .insert(schema.connectorConnections)
      .values([
        {
          orgId: fx.org.id,
          connector: "sentry",
          label: "Sentry",
          toolPrefix: "sentry",
          serverUrl: "https://mcp.sentry.dev",
          authType: "none",
        },
        {
          orgId: fx.org.id,
          connector: "crm",
          label: "Bia's CRM",
          toolPrefix: "crm",
          serverUrl: "https://crm.example.com/mcp",
          authType: "none",
          ownerUserId: bia.id,
        },
      ])
      .returning();
    if (!team || !mine) throw new Error("no connections");
    const [devRule, biaRule, personalRule] = await fx.db
      .insert(schema.approvalRules)
      .values([
        {
          orgId: fx.org.id,
          agentId: fx.agent.id,
          connectionId: team.id,
          tool: "sentry_resolve",
          createdByUserId: fx.owner.id,
        },
        { orgId: fx.org.id, agentId: biaAgent.id, connectionId: null, tool: "command", action: "gh issue create" },
        {
          orgId: fx.org.id,
          agentId: biaAgent.id,
          connectionId: mine.id,
          tool: "crm_remove_note",
          createdByUserId: bia.id,
        },
      ])
      .returning();
    if (!devRule || !biaRule || !personalRule) throw new Error("no rules");
    return { bia, caio, biaAgent, devRule, biaRule, personalRule };
  }

  test("each reader sees the agents they decide or manage; someone else's own connection stays out", async () => {
    f = await setup();
    const w = await world(f);
    const ids = async (userId: string) => (await listOrgApprovalRules(f.db, userId, f.org.id)).map((r) => r.id);

    // The owner (approve_actions) sees every agent's, but not Bia's own connection.
    expect((await ids(f.owner.id)).sort()).toEqual([w.devRule.id, w.biaRule.id].sort());
    // Bia owns her agent: both its rules, her connection included; nothing of @dev.
    expect((await ids(w.bia.id)).sort()).toEqual([w.biaRule.id, w.personalRule.id].sort());
    // A plain member with no agent of their own sees nothing.
    expect(await ids(w.caio.id)).toEqual([]);
    // A manager reaches an agent with an open audience; Bia's helper answers only her.
    const managers = await createRole(f.db, f.owner.id, f.org.id, { name: "Gestores", permissions: ["manage_agents"] });
    await setMemberRoles(f.db, f.owner.id, f.org.id, w.caio.id, [managers.id]);
    await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, w.biaAgent.id));
    await f.db.update(schema.agents).set({ audienceMode: "everyone" }).where(eq(schema.agents.id, f.agent.id));
    expect(await ids(w.caio.id)).toEqual([w.devRule.id]);

    const [view] = (await listOrgApprovalRules(f.db, f.owner.id, f.org.id)).filter((r) => r.id === w.devRule.id);
    expect(view).toMatchObject({
      agentId: f.agent.id,
      agentName: f.agent.name,
      agentHandle: "dev",
      server: "Sentry",
      tool: "sentry_resolve",
      toolLabel: "sentry_resolve",
      action: "",
      createdByUserId: f.owner.id,
      createdByName: f.owner.name,
    });
    const [command] = (await listOrgApprovalRules(f.db, w.bia.id, f.org.id)).filter((r) => r.id === w.biaRule.id);
    expect(command).toMatchObject({ connectionId: null, server: null, createdByName: null });
  });

  test("removing one: its agent's owner or approve_actions; audited; unknown rules are not found", async () => {
    f = await setup();
    const w = await world(f);
    await expect(removeOrgApprovalRule(f.db, w.caio.id, f.org.id, w.biaRule.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(removeOrgApprovalRule(f.db, w.bia.id, f.org.id, w.devRule.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await removeOrgApprovalRule(f.db, w.bia.id, f.org.id, w.biaRule.id)).toEqual({
      agentId: w.biaAgent.id,
      ruleId: w.biaRule.id,
    });
    expect(await removeOrgApprovalRule(f.db, f.owner.id, f.org.id, w.devRule.id)).toEqual({
      agentId: f.agent.id,
      ruleId: w.devRule.id,
    });
    await expect(removeOrgApprovalRule(f.db, f.owner.id, f.org.id, w.devRule.id)).rejects.toBeInstanceOf(NotFoundError);
    const left = await f.db.select({ id: schema.approvalRules.id }).from(schema.approvalRules);
    expect(left.map((r) => r.id)).toEqual([w.personalRule.id]);

    const removed = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "agent.approval_rule_removed")))
      .orderBy(schema.auditLog.id);
    expect(removed.map((r) => ({ by: r.actorId, agent: r.targetId, tool: r.details.tool }))).toEqual([
      { by: w.bia.id, agent: w.biaAgent.id, tool: "command" },
      { by: f.owner.id, agent: f.agent.id, tool: "sentry_resolve" },
    ]);
    // A rule of a deleted agent is gone for this screen too.
    await f.db.update(schema.agents).set({ deletedAt: new Date() }).where(eq(schema.agents.id, w.biaAgent.id));
    await expect(removeOrgApprovalRule(f.db, w.bia.id, f.org.id, w.personalRule.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
