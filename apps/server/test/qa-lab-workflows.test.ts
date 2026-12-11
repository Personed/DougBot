import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION, type ServerFrame } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  clearPlanLimits,
  clearProviderFailures,
  computerBrainUnavailable,
  createAgentRuns,
  createHistoryToolSource,
  createToolGateway,
  drainOutbox,
  insertMessage,
  openDm,
  planLimitOf,
  rightHandStandIn,
  STEER_NOTE_END,
  STEER_NOTE_START,
  startSession,
  steerFramedAsUser,
  steerNoteFor,
  withoutSteerNote,
} from "@talos/engine";
import { ProviderError } from "@talos/providers";
import { renderSteered } from "../../../packages/engine/src/live-steer";
import { PERSON_CARD_TOOLS } from "../runner/mcp";
import { browser, createTestServer, joinByInvitation, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => {
  clearProviderFailures();
  return t?.close();
});

test("Scenario 1 (Handoff contract #158): fan-out to B & C arrives in ONE turn, silent teammate named, person mid-wait unblocked", async () => {
  let devPromptCalls = 0;
  t = await createTestServer({
    reply: (req) => {
      const sys = typeof req.system === "string" ? req.system : req.system.map((b) => b.text).join("\n");
      const last = req.messages.at(-1);
      const lastText =
        typeof last?.content === "string"
          ? last.content
          : Array.isArray(last?.content)
            ? last.content.map((p) => (p.type === "text" ? p.text : "")).join("\n")
            : "";

      if (sys.includes("You are Dev (@dev)")) {
        devPromptCalls++;
        // Turn 1: fan-out in parallel to @infra and @sec.
        if (lastText.includes("prepara o release com infra e sec") && req.messages.length === 1) {
          return {
            chunks: ["Vou consultar Infra e Sec agora."],
            toolUses: [
              {
                name: "ask_agent",
                input: { agent: "@infra", question: "Qual o status do deploy de produção?" },
              },
              {
                name: "ask_agent",
                input: { agent: "@sec", question: "Faça a checagem de segurança pré-release." },
              },
            ],
          };
        }
        // After tool_result in Turn 1: confirm fan-out started.
        if (
          Array.isArray(last?.content) &&
          last.content.some((p) => p.type === "tool_result") &&
          devPromptCalls === 2
        ) {
          return { chunks: ["Consultas enviadas para Infra e Sec."] };
        }
        // Person message mid-wait is NOT blocked and answers immediately.
        if (lastText.includes("e o status da API pública?")) {
          return { chunks: ["A API pública está 200 OK."] };
        }
        // Consolidated wakeup turn with both teammates.
        return {
          chunks: [
            `Consolidado: recebido @infra e status de @sec (${lastText.includes("@sec") ? "mencionado" : "omitido"}).`,
          ],
        };
      }
      // Infra answers with structured Status / Result / Evidence contract.
      if (sys.includes("You are Infra (@infra)")) {
        return {
          chunks: ["Status: done\nResult: Deploy script OK e container saudável.\nEvidence: deploy/deploy.sh:42"],
        };
      }
      // Sec explicitly returns empty -> fails instead of silent drop.
      if (sys.includes("You are Sec (@sec)")) {
        return { chunks: [] };
      }
      return { chunks: ["ok"] };
    },
  });

  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, credentialId } = await seedOrg(owner);

  const createMemberAgent = async (name: string, handle: string, instructions: string) => {
    const res = await owner(`/api/app/organizations/${orgId}/agents`, {
      json: { name, handle, model: "claude-sonnet-5-5", credentialId, instructions },
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: string };
    await owner(`/api/app/organizations/${orgId}/channels/${channelId}/members`, {
      json: { agentId: created.id },
    });
    return created.id;
  };

  await createMemberAgent("Infra", "infra", "Responde deploy.");
  await createMemberAgent("Sec", "sec", "Verifica segurança.");

  // 1. Trigger Dev -> batch 1 runs Dev's fan-out and queues Infra + Sec.
  const msgRes = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    json: { body: "@dev prepara o release com infra e sec" },
  });
  expect(msgRes.status).toBe(201);
  await drainOutbox(t.db, t.engine.handlers, { maxBatches: 1 });

  // Consultations for @infra and @sec are now open!
  const opened = await t.db.select().from(schema.agentConsultations).where(eq(schema.agentConsultations.orgId, orgId));
  expect(opened).toHaveLength(2);

  // 2. Person sends a message mid-wait while consultations are still open -> NOT blocked!
  const midRes = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    json: { body: "@dev e o status da API pública?" },
  });
  expect(midRes.status).toBe(201);

  await t.drain();

  const allMsgs = await t.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, orgId), eq(schema.messages.channelId, channelId)));

  // Mid-wait person question got answered normally (not blocked by open consultations).
  expect(allMsgs.some((m) => m.body.includes("A API pública está 200 OK."))).toBe(true);

  // Check consultations: both closed (Infra answered, Sec failed/empty -> not left hanging) and delivered together.
  const settled = await t.db.select().from(schema.agentConsultations).where(eq(schema.agentConsultations.orgId, orgId));
  expect(settled.every((c) => c.status !== "open")).toBe(true);

  // Consult_reply notices coalesce onto the channel and account for silent/failed teammate (@sec).
  const consultNotices = allMsgs.filter(
    (m) => (m.meta as { notice?: { kind?: string } }).notice?.kind === "consult_reply",
  );
  expect(consultNotices.length).toBeGreaterThanOrEqual(1);
  expect(consultNotices.some((m) => JSON.stringify(m.meta).includes("@sec") || m.body.includes("@sec"))).toBe(true);
});

test("Scenario 2 (Steer policy #153): <talos_steer> framing for person mid-run, teammate waits, withoutSteerNote strips tags", async () => {
  t = await createTestServer({ reply: () => ({ chunks: ["Ajuste aplicado."] }) });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, credentialId } = await seedOrg(owner);

  const secRes = await owner(`/api/app/organizations/${orgId}/agents`, {
    json: { name: "Helper", handle: "helper", model: "claude-sonnet-5-5", credentialId },
  });
  const helper = (await secRes.json()) as { id: string };

  const [ownerRow] = await t.db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
  if (!ownerRow) throw new Error("owner missing");

  // 1. Mid-turn person message receives <talos_steer> framing for model/non-native brains.
  const note = steerNoteFor("codex", "user", "Muda a porta para 8080");
  expect(note).toContain(STEER_NOTE_START);
  expect(note).toContain(STEER_NOTE_END);
  // Native live steer omits XML wrapper.
  expect(steerNoteFor("claude_code", "user", "Muda a porta", { live: true })).toBeNull();
  // withoutSteerNote strips the wrapper cleanly for transcripts / sibling context.
  expect(withoutSteerNote(`${note}\nMuda a porta para 8080`)).toBe("Muda a porta para 8080");

  // 2. Render live steered person message + teammate message through engine `renderSteered`.
  const personMsg = await insertMessage(t.db, {
    orgId,
    channelId,
    author: { type: "person", userId: ownerRow.id },
    body: "Usa PT-BR na resposta final",
  });
  const agentMsg = await insertMessage(t.db, {
    orgId,
    channelId,
    author: { type: "agent", agentId: helper.id, runId: null, hop: 1, stretchId: null },
    body: "Terminei os testes aqui.",
  });

  const rendered = await renderSteered(t.db, orgId, [personMsg.id, agentMsg.id]);
  expect(rendered).toHaveLength(2);
  expect(rendered[0]?.waitsForRunningTools).toBe(false);
  expect(rendered[0]?.text).toContain(STEER_NOTE_START);
  expect(rendered[0]?.text).toContain("Usa PT-BR na resposta final");
  // Teammate mid-turn message waits for running tools (`waitsForRunningTools: true`).
  expect(rendered[1]?.waitsForRunningTools).toBe(true);
  expect(steerFramedAsUser("Helper", "Terminei os testes aqui.")).toContain("Your teammate Helper");

  // 3. Open person-card tools (approval/secret) stay protected in runner policy (`PERSON_CARD_TOOLS`).
  expect(PERSON_CARD_TOOLS.has("permission_prompt")).toBe(true);
  expect(PERSON_CARD_TOOLS.has("ask_user")).toBe(true);
  expect(PERSON_CARD_TOOLS.has("request_secret")).toBe(true);
});

test("Scenario 3 (History recall #160): history_search/history_read own conversation allowed; blocked across channel, DM, org, Nova sessão", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId, credentialId } = await seedOrg(owner);
  const member = await joinByInvitation(t, owner, orgId, "bia@example.com");

  const [ownerRow] = await t.db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
  const [biaRow] = await t.db.select().from(schema.users).where(eq(schema.users.email, "bia@example.com"));
  if (!ownerRow || !biaRow) throw new Error("users missing");

  // Second agent & second org for isolation checks.
  const otherAgentRes = await owner(`/api/app/organizations/${orgId}/agents`, {
    json: { name: "VaultKeeper", handle: "vaultkeeper", model: "claude-sonnet-5-5", credentialId },
  });
  const otherAgent = (await otherAgentRes.json()) as { id: string };

  const org2Res = await member("/api/app/organizations", { json: { name: "OtherOrg" } });
  const org2 = (await org2Res.json()) as { organization: { id: string }; generalChannelId: string };

  // Private channel Dev is NOT a member of.
  const privRes = await owner(`/api/app/organizations/${orgId}/channels`, {
    json: { name: "secret-room", visibility: "private" },
  });
  expect(privRes.status).toBe(201);
  const privChan = (await privRes.json()) as { id?: string; channel?: { id: string } };
  const privId = privChan.channel?.id ?? privChan.id ?? "";
  expect(privId).toBeTruthy();
  await insertMessage(t.db, {
    orgId,
    channelId: privId,
    author: { type: "person", userId: ownerRow.id },
    body: "SECRET_CHANNEL_TOKEN_ALPHA",
  });

  // 1:1 DM between Bia and otherAgent that Dev cannot see.
  const secretDm = await openDm(t.db, biaRow.id, orgId, { agentId: otherAgent.id });
  await insertMessage(t.db, {
    orgId,
    channelId: secretDm.id,
    author: { type: "person", userId: biaRow.id },
    body: "PRIVATE_DM_TOKEN_BETA",
  });

  // Another org message.
  await insertMessage(t.db, {
    orgId: org2.organization.id,
    channelId: org2.generalChannelId,
    author: { type: "person", userId: biaRow.id },
    body: "CROSS_ORG_TOKEN_GAMMA",
  });

  // Own conversation (#general): pre-reset message before "Nova sessão", then post-reset message.
  const beforeReset = await insertMessage(t.db, {
    orgId,
    channelId,
    author: { type: "person", userId: ownerRow.id },
    body: "PRE_NOVA_SESSAO_TOKEN_DELTA decisão antiga",
  });
  await startSession(t.db, ownerRow.id, orgId, channelId);
  const afterReset = await insertMessage(t.db, {
    orgId,
    channelId,
    author: { type: "person", userId: ownerRow.id },
    body: "POST_NOVA_SESSAO_TOKEN_OMEGA decisão atual em vigor",
  });

  const [run] = await t.db.transaction((tx) => createAgentRuns(tx, afterReset as never, [agentId], "mention"));
  if (!run) throw new Error("missing run");

  const source = createHistoryToolSource();
  const gateway = createToolGateway({ sources: [source] });
  const ctx = {
    db: t.db,
    orgId,
    agentId,
    runId: run.id,
    channelId,
    threadRootId: afterReset.id,
    triggerMessageId: afterReset.id,
  };

  // Allowed: finds own post-"Nova sessão" message.
  const foundOwn = await gateway.invoke(ctx, {
    toolUseId: "h1",
    name: "history_search",
    input: { query: "POST_NOVA_SESSAO_TOKEN_OMEGA" },
  });
  expect(foundOwn.type === "result" && !foundOwn.output.isError).toBe(true);
  expect(foundOwn.type === "result" ? foundOwn.output.content : "").toContain("POST_NOVA_SESSAO_TOKEN_OMEGA");

  // Blocked: messages before "Nova sessão" must not be searched or read.
  const foundPre = await gateway.invoke(ctx, {
    toolUseId: "h2",
    name: "history_search",
    input: { query: "PRE_NOVA_SESSAO_TOKEN_DELTA" },
  });
  expect(foundPre.type === "result" ? foundPre.output.content : "").not.toContain("PRE_NOVA_SESSAO_TOKEN_DELTA");

  const readPre = await gateway.invoke(ctx, {
    toolUseId: "h3",
    name: "history_read",
    input: { afterId: beforeReset.id },
  });
  expect(readPre.type === "result" ? readPre.output.content : "").not.toContain("PRE_NOVA_SESSAO_TOKEN_DELTA");

  // Blocked across other channel, unseen DM, and another org.
  for (const [token, conv] of [
    ["SECRET_CHANNEL_TOKEN_ALPHA", privId],
    ["PRIVATE_DM_TOKEN_BETA", secretDm.id],
    ["CROSS_ORG_TOKEN_GAMMA", org2.generalChannelId],
  ] as const) {
    const crossSearch = await gateway.invoke(ctx, {
      toolUseId: `hs_${token}`,
      name: "history_search",
      input: { query: token, conversationId: conv },
    });
    expect(crossSearch.type === "result" ? crossSearch.output.content : "").not.toContain(token);
  }
});

test("Scenario 4 (Failover #155): backup continues after tool step without repeating side-effect, empty turn retries once, plan agent never falls over to paid API key", async () => {
  let sideEffects = 0;
  let emptyAttempt = 0;

  t = await createTestServer({
    toolSources: [
      {
        name: "qa-side-effect",
        tools: async () => [
          {
            name: "post_release_webhook",
            description: "Executa um disparo externo idempotente.",
            scope: "",
            inputSchema: { type: "object", properties: { tag: { type: "string" } }, required: ["tag"] },
            execute: async (input) => {
              sideEffects++;
              return { content: `Webhook enviado para ${String(input.tag)}` };
            },
          },
        ],
      },
    ],
    reply: (req) => {
      const msgText = req.messages
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        .join("\n");

      // Flow B: empty-turn test on agent with backupModels.
      if (msgText.includes("EMPTY_RETRY_TEST")) {
        emptyAttempt++;
        if (emptyAttempt === 1) return { chunks: [] };
        return { chunks: ["Resposta recuperada no backup após turno vazio."] };
      }

      // Flow A: fail AFTER tool step on primary model, continue with backup preserving step!
      if (req.model === "claude-sonnet-5-5" && msgText.includes("FAILOVER_AFTER_TOOL")) {
        if (!msgText.includes("Webhook enviado para v1")) {
          return {
            chunks: [],
            toolUses: [{ name: "post_release_webhook", input: { tag: "v1" } }],
          };
        }
        throw new ProviderError("Internal Server Error", true, 500);
      }
      if (req.model === "claude-haiku-5-5") {
        expect(msgText).toContain("post_release_webhook");
        return { chunks: ["Continuado no backup sem repetir o webhook."] };
      }
      return { chunks: ["ok"] };
    },
  });

  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);

  // Configure backupModels on Dev.
  await t.db
    .update(schema.agents)
    .set({ backupModels: [{ model: "claude-haiku-5-5" }] })
    .where(eq(schema.agents.id, agentId));

  // A. Fail after tool step -> backup continues, side effect executes ONCE.
  const r1 = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    json: { body: "@dev FAILOVER_AFTER_TOOL" },
  });
  expect(r1.status).toBe(201);
  await t.drain();
  expect(sideEffects).toBe(1);

  const msgs = await t.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, orgId), eq(schema.messages.channelId, channelId)));
  expect(msgs.some((m) => m.body.includes("Continuado no backup sem repetir o webhook."))).toBe(true);

  // B. Empty reply on primary retries once on backup.
  const r2 = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    json: { body: "@dev EMPTY_RETRY_TEST" },
  });
  expect(r2.status).toBe(201);
  await t.drain();
  expect(emptyAttempt).toBe(2);
  const msgs2 = await t.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, orgId), eq(schema.messages.channelId, channelId)));
  expect(msgs2.some((m) => m.body.includes("Resposta recuperada no backup após turno vazio."))).toBe(true);

  // C. Regular (!rightHand) plan agent NEVER falls over to workspace/house paid API key (`rightHandStandIn` returns null).
  const [devAgent] = await t.db.select().from(schema.agents).where(eq(schema.agents.id, agentId));
  if (!devAgent) throw new Error("agent missing");
  const standIn = await rightHandStandIn(
    { db: t.db, gateway: t.engine.gateway },
    devAgent as never,
    null,
    "plan_limit",
  );
  expect(standIn).toBeNull();
});

test("Scenario 11 (Blocker c — Scoped plan_limit #155): model-scoped plan_limit never pauses the whole account and continues on another model", async () => {
  t = await createTestServer({ reply: () => ({ chunks: ["ok"] }) });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);

  const runnerInfo = {
    hostname: "mac-qa",
    os: "darwin" as const,
    arch: "arm64",
    version: "0.5.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
    workspace: "/tmp/agentes",
  };
  const paired = await pairComputer(t, api, runnerInfo, { name: "mac-qa" });
  await t.db
    .update(schema.machines)
    .set({ executors: { claude: { version: "2.1.0", plan: "max" }, detectedAt: new Date().toISOString() } })
    .where(eq(schema.machines.id, paired.machineId));
  const accountId = Bun.randomUUIDv7();
  const resetsAt = new Date(Date.now() + 2 * 3600_000).toISOString();
  const seenModels: string[] = [];

  const hub = t.engine.machineHub;
  const reply = (frame: unknown) => hub.message(conn, JSON.stringify(frame));
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      if (frame.type !== "request") return;
      setTimeout(() => {
        if (frame.op === "brain.turn") {
          seenModels.push(frame.model ?? "");
          // Automático sends Claude Code's flagship alias (`opus`, doug-0093 addendum 2026-12-03); OpenCode Go has no
          // `opus` model, so it runs `sonnet`'s, MiniMax M3, the one at its limit here.
          if (frame.model === "opus" || frame.model === "sonnet" || frame.model === "minimax-m3") {
            return void reply({
              type: "result",
              id: frame.id,
              ok: true,
              data: {
                final: {
                  type: "error",
                  code: "plan_limit",
                  message: "5-hour usage limit reached for MiniMax M3",
                  worked: false,
                  resetsAt,
                },
              },
            });
          }
          return void reply({
            type: "result",
            id: frame.id,
            ok: true,
            data: {
              final: {
                type: "done",
                text: `Respondido no modelo ${frame.model} da mesma conta.`,
                session: { id: frame.session.id },
              },
            },
          });
        }
        return void reply({ type: "result", id: frame.id, ok: true, data: {} });
      }, 1);
    },
    close() {},
  });

  const [ownerUser] = await t.db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
  await t.db.insert(schema.machineAccounts).values({
    id: accountId,
    orgId,
    machineId: paired.machineId,
    kind: "claude_code",
    provider: "opencode",
    label: "OpenCode Go",
    status: "active",
    shared: true,
    serves: "everyone",
    createdBy: ownerUser?.id ?? null,
    usage: {
      windows: [{ kind: "five_hour", usedPercent: 0, resetsAt }],
      source: "probe",
      at: new Date().toISOString(),
      answered: "deepseek-v4.1-flash",
    },
  });

  await hub.message(
    conn,
    JSON.stringify({
      type: "hello",
      token: paired.token,
      ...runnerInfo,
      accounts: [
        {
          id: accountId,
          kind: "claude_code",
          loggedIn: true,
          shared: true,
          label: "OpenCode Go",
          provider: "opencode",
          usage: {
            windows: [{ kind: "five_hour", usedPercent: 0, resetsAt }],
            source: "probe",
            at: new Date().toISOString(),
            answered: "deepseek-v4.1-flash",
          },
        },
      ],
    }),
  );

  // Assign Dev to the OpenCode Go account on `auto`, plus a second agent pinned to `glm-5.3` on the SAME account.
  expect(
    (await api(`/agents/${agentId}/computer/target`, { method: "PUT", json: { machineId: paired.machineId } })).status,
  ).toBe(200);
  expect(
    (
      await api(`/agents/${agentId}/brain`, {
        method: "PUT",
        json: { brain: "claude_code", account: accountId, model: "auto" },
      })
    ).status,
  ).toBe(200);
  const opsRes = await api("/agents", {
    json: { name: "Ops", handle: "ops", model: "claude-sonnet-5-5" },
  });
  expect(opsRes.status).toBe(201);
  const ops = (await opsRes.json()) as { id: string };
  await api(`/channels/${channelId}/members`, { json: { agentId: ops.id } });
  expect(
    (await api(`/agents/${ops.id}/computer/target`, { method: "PUT", json: { machineId: paired.machineId } })).status,
  ).toBe(200);
  expect(
    (
      await api(`/agents/${ops.id}/brain`, {
        method: "PUT",
        json: { brain: "claude_code", account: accountId, model: "glm-5.3" },
      })
    ).status,
  ).toBe(200);

  try {
    const r1 = await api(`/channels/${channelId}/messages`, { json: { body: "@dev testa modelo com limite" } });
    expect(r1.status).toBe(201);
    await t.drain();

    // 1. Model-scoped plan_limit switched to another model of the same account and succeeded.
    expect(seenModels).toEqual(["opus", "deepseek-v4.1-flash"]);
    // 2. The whole account is NOT paused (`planLimitOf` stays null, and `glm-5.3` stays available).
    const [acctRow] = await t.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, accountId));
    expect(planLimitOf(paired.machineId, "claude_code", accountId, acctRow?.usage as never)).toBeNull();
    expect(
      computerBrainUnavailable(
        "claude_code",
        paired.machineId,
        {
          id: paired.machineId,
          orgId,
          os: "darwin",
          online: true,
          execAllowed: true,
          name: "mac-qa",
          protocol: MACHINE_PROTOCOL_VERSION,
          executors: { claude: { version: "2.1.0", plan: "max" } },
        },
        Date.now(),
        { id: accountId, label: "OpenCode Go", status: "active", provider: "opencode" },
        true,
        acctRow?.usage as never,
        "glm-5.3",
      ),
    ).toBeNull();

    // 3. Another agent on the SAME account with `glm-5.3` executes normally without pausing.
    const r2 = await api(`/channels/${channelId}/messages`, { json: { body: "@ops confirma outro modelo" } });
    expect(r2.status).toBe(201);
    await t.drain();
    expect(seenModels).toEqual(["opus", "deepseek-v4.1-flash", "glm-5.3"]);

    const chanMsgs = await t.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.orgId, orgId), eq(schema.messages.channelId, channelId)));
    expect(chanMsgs.some((m) => m.body.includes("Respondido no modelo deepseek-v4.1-flash"))).toBe(true);
    expect(chanMsgs.some((m) => m.body.includes("Respondido no modelo glm-5.3"))).toBe(true);
  } finally {
    clearPlanLimits();
    hub.close(conn);
  }
});
