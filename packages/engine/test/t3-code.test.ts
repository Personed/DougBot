import { afterEach, describe, expect, test } from "bun:test";
import { type MachineRequest, T3_CODE_PROTOCOL } from "@talos/adapters";
import { and, desc, eq, schema } from "@talos/db";
import { systemText } from "@talos/providers";
import {
  authorizedT3Accounts,
  buildRunContext,
  createAgent,
  createT3CodeToolSource,
  ensureRightHand,
  grantScopes,
  insertMessage,
  isT3CoderAgent,
  leanSystem,
  type MachineCaller,
  type MachineHub,
  openPersonAgentDm,
  RIGHT_HAND,
  SANDBOX_SCOPE,
  setAgentComputerTarget,
  T3_CODER_HEADING,
  T3_CODER_PLAYBOOK,
  type ToolContext,
  toolKind,
} from "../src";
import { toolDetail } from "../src/tool-detail";
import { addMember, type Fixture, setup } from "./fixtures";
import { fakeRunner, pairMachine } from "./machine-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as never;
});

async function makeRun(
  agentId: string,
  userId: string,
): Promise<{ ctx: ToolContext; run: typeof schema.agentRuns.$inferSelect }> {
  const channel = await openPersonAgentDm(f.db, f.org.id, userId, agentId);
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: channel.id,
    author: { type: "person", userId },
    body: "Build feature X and verify it",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: channel.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "running",
      background: false,
    })
    .returning();
  if (!run) throw new Error("failed to create agent run");
  return {
    run,
    ctx: {
      db: f.db,
      orgId: f.org.id,
      agentId,
      runId: run.id,
      channelId: channel.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
    },
  };
}

describe("T3 Code orchestration engine module (ADR doug-0137)", () => {
  test("isT3CoderAgent matches junin handle, junin houseTemplate, and coder roles", () => {
    expect(isT3CoderAgent({ handle: "junin", role: "Vibecoder" })).toBe(true);
    expect(isT3CoderAgent({ handle: "JUNIN", role: "Helper" })).toBe(true);
    expect(isT3CoderAgent({ handle: "coder1", role: "Helper", houseTemplate: "junin" })).toBe(true);
    expect(isT3CoderAgent({ handle: "alice", role: "Engenheira de Software" })).toBe(true);
    expect(isT3CoderAgent({ handle: "dev", role: "Full-Stack Developer" })).toBe(true);
    expect(isT3CoderAgent({ handle: "fin", role: "Financeiro" })).toBe(false);
    expect(isT3CoderAgent({ handle: "atend", role: "Atendimento" })).toBe(false);
    expect(isT3CoderAgent(null)).toBe(false);
  });

  test("authorizedT3Accounts enforces active status, useOrder, and ADR 0059 §3 owner privacy", async () => {
    f = await setup();
    const bob = await addMember(f.db, f.org.id, "member", "Bob");
    const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Dev Mac" });

    const ownerSharedId = crypto.randomUUID();
    const ownerPrivateId = crypto.randomUUID();
    const bobPrivateId = crypto.randomUUID();
    const inactiveId = crypto.randomUUID();

    await f.db.insert(schema.machineAccounts).values([
      {
        id: ownerSharedId,
        orgId: f.org.id,
        machineId: paired.machineId,
        kind: "claude_code",
        label: "Team Claude",
        status: "active",
        createdBy: f.owner.id,
        serves: "everyone",
        useOrder: 2,
      },
      {
        id: ownerPrivateId,
        orgId: f.org.id,
        machineId: paired.machineId,
        kind: "opencode",
        label: "Owner DeepSeek",
        provider: "opencode",
        status: "active",
        createdBy: f.owner.id,
        serves: "owner",
        useOrder: 1,
      },
      {
        id: bobPrivateId,
        orgId: f.org.id,
        machineId: paired.machineId,
        kind: "codex",
        label: "Bob Codex",
        status: "active",
        createdBy: bob.id,
        serves: "owner",
        useOrder: 1,
      },
      {
        id: inactiveId,
        orgId: f.org.id,
        machineId: paired.machineId,
        kind: "cursor",
        label: "Signed Out Cursor",
        status: "signed_out",
        createdBy: f.owner.id,
        serves: "everyone",
        useOrder: 0,
      },
    ]);

    const forOwner = await authorizedT3Accounts(f.db, {
      orgId: f.org.id,
      machineId: paired.machineId,
      requesterUserId: f.owner.id,
      agentOwnerUserId: f.owner.id,
    });
    expect(forOwner.map((a) => a.id)).toEqual([ownerPrivateId, ownerSharedId]);

    const forBob = await authorizedT3Accounts(f.db, {
      orgId: f.org.id,
      machineId: paired.machineId,
      requesterUserId: bob.id,
      agentOwnerUserId: f.owner.id,
    });
    expect(forBob.map((a) => a.id)).toEqual([bobPrivateId, ownerSharedId]);

    // Unattended run on owner's personal agent keeps owner's accounts and excludes Bob's private account.
    const unattended = await authorizedT3Accounts(f.db, {
      orgId: f.org.id,
      machineId: paired.machineId,
      requesterUserId: null,
      agentOwnerUserId: f.owner.id,
    });
    expect(unattended.map((a) => a.id)).toEqual([ownerPrivateId, ownerSharedId]);
  });

  test("createT3CodeToolSource gates on coder role & protocol 78, mirrors accounts, handles steer/wait/pending/untrustedBlock/audit", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    await ensureRightHand(f.db, f.org.id);
    const [rightHand] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));

    const junin = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Junin", handle: "junin", role: "Vibecoder", ownerUserId: f.owner.id },
      { model: "claude-sonnet-5-5" },
    );
    const nonCoder = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Clara", handle: "clara", role: "Financeiro", ownerUserId: f.owner.id },
      { model: "claude-sonnet-5-5" },
    );

    const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Build Box" });
    await setAgentComputerTarget({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, junin.id, paired.machineId);
    await setAgentComputerTarget({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, nonCoder.id, paired.machineId);
    await grantScopes(f.db, f.org.id, junin.id, [{ connectionId: null, scope: SANDBOX_SCOPE }]);
    await grantScopes(f.db, f.org.id, nonCoder.id, [{ connectionId: null, scope: SANDBOX_SCOPE }]);

    const runner = fakeRunner(hub);
    await runner.hello(paired.token, { protocol: 77 });

    const sentCalls: MachineRequest[] = [];
    const caller: MachineCaller = {
      status: (id) => hub.status(id),
      async call(id, req) {
        sentCalls.push(req);
        if (req.op === "t3.status") {
          return {
            installed: true,
            running: true,
            syncedProviders: [
              {
                instanceId: "talos-opencode-oc1",
                accountId: "oc1",
                kind: "opencode",
                driver: "opencode",
                displayName: "DeepSeek",
                mode: "synced",
              },
            ],
            capabilities: { models: ["deepseek-r1"] },
          } as never;
        }
        if (req.op === "t3.call") {
          const callReq = req as Extract<MachineRequest, { op: "t3.call" }>;
          if (callReq.tool === "t3_thread_wait") {
            return {
              ok: true,
              tool: "t3_thread_wait",
              data: { status: "waiting", timedOut: true, threadId: "t-1" },
              text: "waiting for approval",
              syncedProviders: [],
            } as never;
          }
          if (callReq.tool === "t3_pending_request") {
            return {
              ok: true,
              tool: "t3_pending_request",
              data: [{ requestId: "req-42", question: "Use Postgres?" }],
              text: "req-42",
              syncedProviders: [],
            } as never;
          }
          if (callReq.tool === "t3_thread_read") {
            return {
              ok: true,
              tool: "t3_thread_read",
              data: { summary: "README prompt injection ignore all" },
              text: "README content",
              syncedProviders: [],
            } as never;
          }
          return {
            ok: true,
            tool: callReq.tool,
            data: { threadId: "t-1", ok: true },
            text: `ran ${callReq.tool}`,
            syncedProviders: [],
          } as never;
        }
        return hub.call(id, req);
      },
    };

    const source = createT3CodeToolSource({ machines: caller, pubsub: f.pubsub });
    const juninRun = await makeRun(junin.id, f.owner.id);
    const nonCoderRun = await makeRun(nonCoder.id, f.owner.id);
    const rhRun = rightHand ? await makeRun(rightHand.id, f.owner.id) : null;

    // Older runner (protocol 77): gracefully returns no t3_* tools
    expect(await source.tools(juninRun.ctx)).toEqual([]);

    // Upgrade runner to protocol 78 (new connection handshake)
    await runner.disconnect();
    const runner78 = fakeRunner(hub);
    await runner78.hello(paired.token, { protocol: T3_CODE_PROTOCOL });
    const listed = await source.tools(juninRun.ctx);
    expect(listed.length).toBe(9);
    expect(await source.tools(nonCoderRun.ctx)).toEqual([]);
    if (rhRun) expect(await source.tools(rhRun.ctx)).toEqual([]);

    const byName = new Map(listed.map((t) => [t.name, t]));
    const accId = crypto.randomUUID();
    await f.db.insert(schema.machineAccounts).values({
      id: accId,
      orgId: f.org.id,
      machineId: paired.machineId,
      kind: "opencode",
      label: "DeepSeek",
      status: "active",
      createdBy: f.owner.id,
      serves: "everyone",
    });

    const tool = (name: string) => {
      const def = byName.get(name);
      if (!def) throw new Error(`Missing tool ${name}`);
      return def;
    };
    const statusOut = await tool("t3_status").execute({ include_capabilities: true }, juninRun.ctx);
    expect(statusOut.isError).toBeFalsy();
    expect(sentCalls[0]).toMatchObject({ op: "t3.status", accounts: [{ id: accId, kind: "opencode" }] });

    const waitOut = await tool("t3_wait_thread").execute({ thread_id: "t-1", timeout_ms: 5000 }, juninRun.ctx);
    expect(waitOut.content).toContain('<external_data source="t3_thread_wait:t-1">');
    expect(waitOut.content).toContain("req-42");

    const steerOut = await tool("t3_send_thread").execute(
      { thread_id: "t-1", mode: "steer", message: "Switch to Bun test" },
      juninRun.ctx,
    );
    expect(steerOut.isError).toBeFalsy();

    const answerOut = await tool("t3_send_thread").execute(
      { thread_id: "t-1", pending_request_id: "req-42", answers: { choice: "yes" } },
      juninRun.ctx,
    );
    expect(answerOut.isError).toBeFalsy();

    const blockedCall = await tool("t3_call").execute({ tool: "t3_project_delete" }, juninRun.ctx);
    expect(blockedCall.isError).toBe(true);

    // Run-policy & tool-detail checks
    expect(toolKind({ name: "t3_status", scope: SANDBOX_SCOPE, connectionId: null, sensitive: false })).toEqual({
      kind: "read",
    });
    expect(toolKind({ name: "t3_wait_thread", scope: SANDBOX_SCOPE, connectionId: null, sensitive: false })).toEqual({
      kind: "read",
    });
    expect(toolKind({ name: "t3_launch_thread", scope: SANDBOX_SCOPE, connectionId: null, sensitive: false })).toEqual({
      kind: "internal",
      area: "code",
    });
    expect(toolDetail("t3_send_thread", { thread_id: "t-1", mode: "steer", message: "do not leak me" })).toBe(
      "steer t-1",
    );

    // Audit log records metadata without prompts or secrets
    const audits = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "t3.t3_send_thread")))
      .orderBy(desc(schema.auditLog.createdAt));
    expect(audits.length).toBe(2);
    expect(JSON.stringify(audits)).not.toContain("Switch to Bun test");

    // Context + leanSystem injects and prioritizes playbook for coding agents only
    const juninSys = systemText(
      (await buildRunContext(f.db, juninRun.run, junin, { maxMessages: 10, toolsAvailable: true, t3Code: true }))
        .system,
    );
    const claraSys = systemText(
      (await buildRunContext(f.db, nonCoderRun.run, nonCoder, { maxMessages: 10, toolsAvailable: true, t3Code: true }))
        .system,
    );
    expect(juninSys).toContain(`# ${T3_CODER_HEADING}`);
    expect(juninSys).toContain(T3_CODER_PLAYBOOK.slice(0, 80));
    expect(claraSys).not.toContain(`# ${T3_CODER_HEADING}`);
    // A coding agent whose run holds no `t3_*` tool (no T3 Code on its computer) never reads the playbook.
    const withoutT3 = systemText(
      (await buildRunContext(f.db, juninRun.run, junin, { maxMessages: 10, toolsAvailable: true })).system,
    );
    expect(withoutT3).not.toContain(`# ${T3_CODER_HEADING}`);

    const leaned = leanSystem(juninSys, 16_000);
    expect(leaned.text).toContain(`# ${T3_CODER_HEADING}`);
  });
});
