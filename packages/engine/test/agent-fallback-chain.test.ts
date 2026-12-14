import { afterEach, describe, expect, test } from "bun:test";
import { createFakeWhatsAppGateway, MACHINE_PROTOCOL_VERSION, noPlatformCredentials } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { ProviderError } from "@talos/providers";
import {
  answerWhatsAppChat,
  apiFailureKey,
  type Brain,
  clearPlanLimits,
  clearProviderFailures,
  clearUnlocked,
  createCredential,
  createJobHandlers,
  createWhatsAppAccount,
  drainOutbox,
  enableAccountStandIns,
  forgetSpentModels,
  getAgentBrain,
  handleWhatsAppEvent,
  listMessages,
  listWhatsAppMessages,
  type MachineStatus,
  notePlanLimit,
  postPersonMessage,
  removeCredentialCopies,
  setAgentBrain,
  setStandInOrder,
  syncMachineAccounts,
  updateWhatsAppAccount,
  ValidationError,
  WHATSAPP_AGENT_JOB,
} from "../src";
import {
  adaptMessagesForProvider,
  FALLBACK_SLOT_KINDS,
  loadAgentFallbacks,
  resolveApiSlotTarget,
  resolvePlanSlotTarget,
} from "../src/brains/fallback-chain";
import { customFallbackHealth, noteProviderFailure } from "../src/brains/select";
import { wakeParkedOnAiChange } from "../src/outage-wake";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  enableAccountStandIns(false);
  clearPlanLimits();
  clearProviderFailures();
  clearUnlocked();
  forgetSpentModels();
  const fx = f;
  f = undefined;
  await fx?.close();
});

const statusOf = (machineId: string): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "Box",
  online: true,
  execAllowed: true,
  os: "linux",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: {
    claude: { version: "2.1.318", loggedIn: true },
    codex: { version: "0.118.0" },
    detectedAt: new Date().toISOString(),
  },
});

describe("per-agent multi-LLM fallback chain", () => {
  test("API -> API failover across providers isolates credentials and proactively skips cooled-down primary", async () => {
    const failAnthropic = true;
    let failOpenAI = false;

    f = await setup({
      platform: noPlatformCredentials,
      reply: (req) => {
        if (req.model.startsWith("claude-") && failAnthropic) {
          throw new ProviderError("anthropic overloaded", true, 503);
        }
        if (req.model.startsWith("gpt-") && failOpenAI) {
          throw new ProviderError("openai rate limited", true, 429);
        }
        return { chunks: [`answered by ${req.model}`] };
      },
    });

    const [credAnthropic] = await f.db
      .select()
      .from(schema.providerCredentials)
      .where(eq(schema.providerCredentials.orgId, f.org.id));
    if (!credAnthropic) throw new Error("expected default anthropic credential");

    const openAiKey = "sk-openai-backup-key-1234567890";
    const geminiKey = "AIzaSyGeminiBackupKey12345678901234";
    const credOpenAI = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "openai",
      label: "OpenAI Backup",
      apiKey: openAiKey,
    });
    const credGemini = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "gemini",
      label: "Gemini Fallback",
      apiKey: geminiKey,
    });

    await f.db
      .update(schema.agents)
      .set({ model: "claude-sonnet-5-5", credentialId: credAnthropic.id })
      .where(eq(schema.agents.id, f.agent.id));

    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      fallbackMode: "custom",
      fallbacks: [
        { kind: "api", provider: "openai", credentialId: credOpenAI.id, model: "gpt-6-sol", effort: "high" },
        { kind: "api", provider: "gemini", credentialId: credGemini.id, model: "gemini-4-neon" },
      ],
    });

    const handlers = createJobHandlers({ ...f.jobDeps, substituteFirstOutputMs: 250 });

    // Run 1: Anthropic fails -> falls back to OpenAI using credOpenAI (NOT credAnthropic, Bug #1!).
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev ping 1",
    });
    await drainOutbox(f.db, handlers);

    expect(f.provider.calls.map((c) => ({ model: c.request.model, apiKey: c.apiKey }))).toEqual([
      { model: "claude-sonnet-5-5", apiKey: "sk-ant-test-key-1234" },
    ]);
    expect(f.openaiProvider.calls.map((c) => ({ model: c.request.model, apiKey: c.apiKey }))).toEqual([
      { model: "gpt-6-sol", apiKey: openAiKey },
    ]);
    let msgs = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(msgs.map((m) => m.body)).toContain("answered by gpt-6-sol");

    // Run 2: With Anthropic already cooled down proactively (Bug #4), and OpenAI now failing ->
    // skips cooled-down Anthropic proactively, tries OpenAI once, then falls back cleanly to Gemini with geminiKey!
    f.provider.calls.length = 0;
    f.openaiProvider.calls.length = 0;
    failOpenAI = true;
    noteProviderFailure(apiFailureKey(f.org.id, credAnthropic.id, "claude-sonnet-5-5"), "provider_unavailable");

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev ping 2",
    });
    await drainOutbox(f.db, handlers);

    expect(f.openaiProvider.calls.map((c) => ({ model: c.request.model, apiKey: c.apiKey }))).toEqual([
      { model: "gpt-6-sol", apiKey: openAiKey },
    ]);
    expect(f.provider.calls.map((c) => ({ model: c.request.model, apiKey: c.apiKey }))).toEqual([
      { model: "gemini-4-neon", apiKey: geminiKey },
    ]);
    msgs = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(msgs.map((m) => m.body)).toContain("answered by gemini-4-neon");
  });

  test("Plan -> Plan -> API mixed chain skips workspace use_order and strictly stops after custom slots", async () => {
    f = await setup({
      platform: noPlatformCredentials,
      reply: (req) => ({ chunks: [`api:${req.model}`] }),
    });
    enableAccountStandIns(true);

    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Box",
      hostname: "box",
      os: "linux",
      arch: "x64",
      version: "0.8.0",
      protocol: MACHINE_PROTOCOL_VERSION,
      workspace: "/home/agentes/agentes",
      exec: true,
    });
    const [acctPrimary, acctCodex, acctGlobalStandIn] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await f.db.insert(schema.machineAccounts).values([
      {
        id: acctPrimary,
        orgId: f.org.id,
        machineId,
        kind: "claude_code",
        label: "Claude Primary",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
        createdAt: new Date(1000),
      },
      {
        id: acctCodex,
        orgId: f.org.id,
        machineId,
        kind: "codex",
        label: "Codex Slot 2",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
        createdAt: new Date(2000),
      },
      {
        id: acctGlobalStandIn,
        orgId: f.org.id,
        machineId,
        kind: "claude_code",
        label: "Workspace Global Standby",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
        createdAt: new Date(3000),
      },
    ]);
    await setStandInOrder(f, f.owner.id, f.org.id, [acctPrimary, acctGlobalStandIn]);

    const credOpenAI = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "openai",
      label: "OpenAI Slot 3",
      apiKey: "sk-openai-slot3-key-1234567890",
    });

    await f.db
      .update(schema.agents)
      .set({ machineId, brain: "claude_code", brainAccountId: acctPrimary, brainModel: "sonnet" })
      .where(eq(schema.agents.id, f.agent.id));

    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      fallbackMode: "custom",
      fallbacks: [
        { kind: "codex", machineId, machineAccountId: acctCodex, model: "gpt-6-sol", effort: "high" },
        { kind: "api", provider: "openai", credentialId: credOpenAI.id, model: "gpt-6-sol" },
      ],
    });

    const brainCalls: Array<{ kind: string; account?: string; model?: string; effort?: string }> = [];
    let failCodex = false;

    const claudeBrain: Brain = {
      kind: "claude_code",
      async *run(turn) {
        brainCalls.push({ kind: "claude_code", account: turn.account?.id, model: turn.model, effort: turn.effort });
        yield {
          type: "error",
          code: "rate_limited",
          message: "429 hit plan limit",
          retryable: true,
          cause: "quota",
          httpStatus: 429,
        };
      },
    };
    const codexBrain: Brain = {
      kind: "codex",
      async *run(turn) {
        brainCalls.push({ kind: "codex", account: turn.account?.id, model: turn.model, effort: turn.effort });
        if (failCodex) {
          yield {
            type: "error",
            code: "not_logged_in",
            message: "session signed out",
            retryable: true,
            cause: "auth_rejected",
          };
          return;
        }
        yield { type: "done", text: "Completed by Codex slot 2" };
      },
    };

    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => claudeBrain, codex: () => codexBrain },
      machines: { status: async () => statusOf(machineId) },
    });

    // Run 1: Claude fails -> skips global Claude stand-in, moves strictly to #2 Codex (acctCodex, effort high).
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev task one",
    });
    await drainOutbox(f.db, handlers);

    expect(brainCalls).toEqual([
      { kind: "claude_code", account: acctPrimary, model: "sonnet", effort: undefined },
      { kind: "codex", account: acctCodex, model: "gpt-6-sol", effort: "high" },
    ]);
    expect(brainCalls.some((c) => c.account === acctGlobalStandIn)).toBe(false);
    expect(f.provider.calls).toHaveLength(0);

    // Run 2: Claude hit limit AND Codex signed out -> moves cleanly from Plan -> #3 OpenAI API slot!
    brainCalls.length = 0;
    failCodex = true;
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev task two",
    });
    await drainOutbox(f.db, handlers);

    expect(brainCalls.some((c) => c.account === acctGlobalStandIn)).toBe(false);
    expect(f.openaiProvider.calls.length).toBeGreaterThanOrEqual(1);
    expect(f.openaiProvider.calls.at(-1)?.request.model).toBe("gpt-6-sol");
    const msgs = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(msgs.some((m) => m.body.includes("api:gpt-6-sol"))).toBe(true);

    // Run 3: Remove slot #3 so custom list only has exhausted plan slots -> stops without spilling to global standby or API!
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      fallbackMode: "custom",
      fallbacks: [{ kind: "codex", machineId, machineAccountId: acctCodex, model: "gpt-6-sol" }],
    });
    notePlanLimit(machineId, "claude_code", undefined, Date.now(), acctPrimary);
    f.provider.calls.length = 0;
    f.openaiProvider.calls.length = 0;
    brainCalls.length = 0;

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev task three",
    });
    await drainOutbox(f.db, handlers);

    expect(brainCalls.some((c) => c.account === acctGlobalStandIn)).toBe(false);
    expect(f.provider.calls).toHaveLength(0);
    expect(f.openaiProvider.calls).toHaveLength(0);
  });

  test("API -> Plan failover recovers onto connected computer plan", async () => {
    f = await setup({
      platform: noPlatformCredentials,
      reply: () => {
        throw new ProviderError("anthropic outage", true, 503);
      },
    });
    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Mac",
      hostname: "mac",
      os: "darwin",
      arch: "arm64",
      version: "0.8.0",
      protocol: MACHINE_PROTOCOL_VERSION,
      workspace: "/Users/a/agentes",
      exec: true,
    });
    const claudeAcctId = crypto.randomUUID();
    await f.db.insert(schema.machineAccounts).values({
      id: claudeAcctId,
      orgId: f.org.id,
      machineId,
      kind: "claude_code",
      label: "Claude Plan Backup",
      status: "active",
      shared: true,
      createdBy: f.owner.id,
      createdAt: new Date(1000),
    });

    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      brain: "model",
      fallbackMode: "custom",
      fallbacks: [{ kind: "claude_code", machineId, machineAccountId: claudeAcctId, model: "sonnet", effort: "high" }],
    });

    const seenPlans: Array<{ account?: string; model?: string; effort?: string }> = [];
    const handlers = createJobHandlers({
      ...f.jobDeps,
      machines: { status: async () => statusOf(machineId) },
      brains: {
        claude_code: () => ({
          kind: "claude_code",
          async *run(turn) {
            seenPlans.push({ account: turn.account?.id, model: turn.model, effort: turn.effort });
            yield { type: "done", text: "Rescued by Claude Code plan" };
          },
        }),
      },
    });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev switch from API to plan",
    });
    await drainOutbox(f.db, handlers);

    expect(seenPlans).toEqual([{ account: claudeAcctId, model: "sonnet", effort: "high" }]);
    const msgs = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(msgs.some((m) => m.body === "Rescued by Claude Code plan")).toBe(true);
  });

  test("pinned mode syncs brainAccountPinned and blocks automatic standby switches", async () => {
    f = await setup();
    enableAccountStandIns(true);
    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Box",
      hostname: "box",
      os: "linux",
      arch: "x64",
      version: "0.8.0",
      protocol: MACHINE_PROTOCOL_VERSION,
      workspace: "/home/agentes/agentes",
      exec: true,
    });
    const [acctA, acctB] = [crypto.randomUUID(), crypto.randomUUID()];
    await f.db.insert(schema.machineAccounts).values([
      {
        id: acctA,
        orgId: f.org.id,
        machineId,
        kind: "claude_code",
        label: "Main",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
        createdAt: new Date(1000),
      },
      {
        id: acctB,
        orgId: f.org.id,
        machineId,
        kind: "claude_code",
        label: "Standby",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
        createdAt: new Date(2000),
      },
    ]);
    await setStandInOrder(f, f.owner.id, f.org.id, [acctA, acctB]);
    await f.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.id, f.agent.id));

    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      brain: "claude_code",
      account: acctA,
      fallbackMode: "pinned",
    });
    const [rowAfterPin] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(rowAfterPin?.fallbackMode).toBe("pinned");
    expect(rowAfterPin?.brainAccountPinned).toBe(true);

    // Legacy accountPinned: false unpins back to "inherit", whereas accountPinned: false does NOT overwrite "custom".
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      accountPinned: false,
    });
    let view = await getAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id);
    expect(view.fallbackMode).toBe("inherit");
    expect(view.accountPinned).toBe(false);

    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      fallbackMode: "custom",
      fallbacks: [{ kind: "claude_code", machineId, machineAccountId: acctB }],
    });
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      accountPinned: false,
    });
    view = await getAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id);
    expect(view.fallbackMode).toBe("custom");
    expect(view.fallbacks).toHaveLength(1);

    // Now set back to pinned and trigger limit: acctB must NOT run.
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      fallbackMode: "pinned",
    });
    const attempted: string[] = [];
    const handlers = createJobHandlers({
      ...f.jobDeps,
      machines: { status: async () => statusOf(machineId) },
      brains: {
        claude_code: () => ({
          kind: "claude_code",
          async *run(turn) {
            attempted.push(turn.account?.id ?? "own");
            yield {
              type: "error",
              code: "rate_limited",
              message: "429",
              retryable: true,
              cause: "quota",
              httpStatus: 429,
            };
          },
        }),
      },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev wait" });
    await drainOutbox(f.db, handlers);
    expect(attempted).toEqual([acctA]);
  });

  test("Bug #3 ('auto' model resolution in API slot) and Bug #5 (adaptMessagesForProvider cross-provider sanitation)", async () => {
    f = await setup();
    const credOpenAI = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "openai",
      label: "OpenAI",
      apiKey: "sk-openai-auto-1234567890",
    });
    const resolved = await resolveApiSlotTarget(
      f.db,
      f.org.id,
      {
        position: 0,
        kind: "api",
        provider: "openai",
        credentialId: credOpenAI.id,
        model: "auto",
        effort: null,
      },
      "medium",
    );
    expect(resolved).not.toBeNull();
    expect(resolved?.model).not.toBe("auto");
    expect(resolved?.provider).toBe("openai");
    expect(resolved?.credentialId).toBe(credOpenAI.id);

    // Bug #5: cross-provider adaptation strips foreign opaque blocks, drops unanswered tool_use, converts foreign
    // answered tool_use/tool_result to neutral text for Gemini, and strips images for text-only providers.
    const adaptedGemini = adaptMessagesForProvider(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "Check logs" },
            {
              type: "tool_result",
              toolUseId: "tool_img",
              content: "screenshot",
              images: [{ mediaType: "image/png", data: "AAAA" }],
            },
          ],
        },
        {
          role: "assistant",
          content: [
            { type: "opaque", provider: "anthropic", data: { thinking: "secret", signature: "sig123" } },
            { type: "tool_use", id: "tool_ok", name: "bash", input: { cmd: "ls" } },
            { type: "tool_use", id: "tool_unanswered", name: "read", input: { path: "foo" } },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", toolUseId: "tool_ok", content: "file.txt" }],
        },
      ],
      "anthropic",
      "gemini",
      "gemini-4-neon",
    );
    const flatGemini = JSON.stringify(adaptedGemini);
    expect(flatGemini).not.toContain("sig123");
    expect(flatGemini).not.toContain("tool_unanswered");
    expect(flatGemini).not.toContain('"type":"tool_use"');
    expect(flatGemini).toContain("[Previous tool call: bash");
    expect(flatGemini).toContain("[Previous tool result: file.txt]");

    const adaptedDeepSeek = adaptMessagesForProvider(
      [
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              toolUseId: "tool_ds_img",
              content: "photo attached",
              images: [{ mediaType: "image/png", data: "BBBB" }],
            },
          ],
        },
      ],
      "openai",
      "deepseek",
      "deepseek-v4",
    );
    expect(JSON.stringify(adaptedDeepSeek)).not.toContain('"images"');
    expect(JSON.stringify(adaptedDeepSeek)).not.toContain("BBBB");
  });

  test("WhatsApp agent respects custom fallback order and pinned mode", async () => {
    const gateway = createFakeWhatsAppGateway();
    const seen: string[] = [];
    const failAnthropic = true;

    f = await setup({
      platform: noPlatformCredentials,
      reply: (req) => {
        seen.push(req.model);
        if (req.model.startsWith("claude-") && failAnthropic) {
          throw new ProviderError("anthropic outage", true, 503);
        }
        return { chunks: [JSON.stringify({ action: "reply", messages: [`from:${req.model}`], note: "" })] };
      },
    });
    const credOpenAI = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "openai",
      label: "WA OpenAI",
      apiKey: "sk-openai-wa-123456789012",
    });
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      fallbackMode: "custom",
      fallbacks: [{ kind: "api", provider: "openai", credentialId: credOpenAI.id, model: "gpt-6-sol" }],
    });

    const deps = {
      db: f.db,
      gateway,
      keyWrappers: [f.keyWrapper],
      pubsub: f.pubsub,
      hookBase: "http://agentes:3000",
      models: f.gateway,
      machines: null,
      sleep: async () => {},
    };
    const wa = await createWhatsAppAccount(deps, f.owner.id, f.org.id, { label: "Support" });
    const secret = gateway.last("connect")?.webhookUrl.split("/").at(-1) as string;
    await handleWhatsAppEvent(deps, secret, {
      event: "Connected",
      data: { status: "open", jid: "5511999991111@s.whatsapp.net", pushName: "Bot" },
      instanceId: "instance-1",
    });
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, wa.id, { agentId: f.agent.id, agentOn: true });

    const chatJid = "5511888887777@s.whatsapp.net";
    await handleWhatsAppEvent(deps, secret, {
      event: "Message",
      instanceId: "instance-1",
      data: {
        Info: {
          Chat: chatJid,
          Sender: chatJid,
          IsFromMe: false,
          ID: "WAM1",
          PushName: "Client",
          Timestamp: new Date().toISOString(),
        },
        Message: { conversation: "hello" },
      },
    });
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, WHATSAPP_AGENT_JOB));
    const job1 = jobs.at(-1);
    if (!job1) throw new Error("expected WhatsApp agent job");
    await answerWhatsAppChat(deps, {
      chatId: String(job1.payload.chatId),
      messageId: String(job1.payload.messageId),
    });

    expect(seen).toContain("gpt-6-sol");
    expect(gateway.calls.filter((c) => c.op === "send").map((c) => c.text)).toContain("from:gpt-6-sol");
    const waMsgs = await listWhatsAppMessages(deps, f.owner.id, f.org.id, wa.id, String(job1.payload.chatId));
    expect(waMsgs.messages.some((m) => m.body.includes("from:gpt-6-sol"))).toBe(true);

    // Now switch agent to pinned mode: primary fails -> must NOT fall back to OpenAI.
    seen.length = 0;
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      fallbackMode: "pinned",
    });
    await handleWhatsAppEvent(deps, secret, {
      event: "Message",
      instanceId: "instance-1",
      data: {
        Info: {
          Chat: chatJid,
          Sender: chatJid,
          IsFromMe: false,
          ID: "WAM2",
          PushName: "Client",
          Timestamp: new Date(Date.now() + 10).toISOString(),
        },
        Message: { conversation: "hello again" },
      },
    });
    const jobsAfter = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, WHATSAPP_AGENT_JOB));
    const job2 = jobsAfter.at(-1);
    if (!job2) throw new Error("expected second WhatsApp agent job");
    await answerWhatsAppChat(deps, {
      chatId: String(job2.payload.chatId),
      messageId: String(job2.payload.messageId),
    });
    expect(seen.some((m) => m.startsWith("gpt-"))).toBe(false);
  });

  test("Validation rules (system_mode, duplicate, limit), migrations (removeCredentialCopies, foldSameLogins), and wakeParkedOnAiChange", async () => {
    f = await setup();

    // 1) System mode computer rejection
    const { machineId: sysMachineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Shared Server",
      hostname: "sys",
      os: "linux",
      arch: "x64",
      version: "0.9.0",
      protocol: MACHINE_PROTOCOL_VERSION,
      workspace: "/srv/agentes",
      exec: true,
    });
    await f.db
      .update(schema.machines)
      .set({ executors: { mode: "system", claude: { version: "2.1.0" } } })
      .where(eq(schema.machines.id, sysMachineId));
    await expect(
      setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
        fallbackMode: "custom",
        fallbacks: [{ kind: "claude_code", machineId: sysMachineId }],
      }),
    ).rejects.toMatchObject({ code: "brain.fallback_system_mode" });

    // 2) Duplicate rejection & max 7 limit
    const cred1 = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "openai",
      label: "Key One",
      apiKey: "sk-openai-same-key-12345678",
    });
    await expect(
      setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
        fallbackMode: "custom",
        fallbacks: [
          { kind: "api", provider: "openai", credentialId: cred1.id, model: "gpt-6-sol" },
          { kind: "api", provider: "openai", credentialId: cred1.id, model: "gpt-6-sol" },
        ],
      }),
    ).rejects.toMatchObject({ code: "brain.fallback_duplicate" });

    await expect(
      setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
        fallbackMode: "custom",
        fallbacks: Array.from({ length: 8 }, (_, i) => ({
          kind: "api" as const,
          provider: "openai",
          model: `model-${i}`,
        })),
      }),
    ).rejects.toThrow(ValidationError);

    // 3) removeCredentialCopies migrates agent_ai_fallbacks.credentialId
    const credCopy = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
      provider: "openai",
      label: "Key Copy",
      apiKey: "sk-openai-same-key-12345678",
    });
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      fallbackMode: "custom",
      fallbacks: [{ kind: "api", provider: "openai", credentialId: credCopy.id, model: "gpt-6-sol" }],
    });
    await removeCredentialCopies(f.db, [f.keyWrapper], f.owner.id, f.org.id, cred1.id);
    const afterCredDedup = await loadAgentFallbacks(f.db, f.org.id, f.agent.id);
    expect(afterCredDedup[0]?.credentialId).toBe(cred1.id);

    // 4) foldSameLogins via syncMachineAccounts migrates agent_ai_fallbacks.machineAccountId
    const { machineId: macId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Mac",
      hostname: "mac",
      os: "darwin",
      arch: "arm64",
      version: "0.9.0",
      protocol: MACHINE_PROTOCOL_VERSION,
      workspace: "/Users/a/agentes",
      exec: true,
    });
    const [keptAcctId, dupAcctId] = [crypto.randomUUID(), crypto.randomUUID()];
    await f.db.insert(schema.machineAccounts).values([
      {
        id: keptAcctId,
        orgId: f.org.id,
        machineId: macId,
        kind: "antigravity",
        label: "Gemini Main",
        email: "same@example.com",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
        createdAt: new Date(1000),
      },
      {
        id: dupAcctId,
        orgId: f.org.id,
        machineId: macId,
        kind: "antigravity",
        label: "Gemini Duplicate",
        email: "same@example.com",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
        createdAt: new Date(2000),
      },
    ]);
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      fallbackMode: "custom",
      fallbacks: [{ kind: "antigravity", machineId: macId, machineAccountId: dupAcctId }],
    });
    await syncMachineAccounts({ db: f.db, pubsub: f.pubsub }, f.org.id, macId, [
      { id: keptAcctId, kind: "antigravity", loggedIn: true, email: "same@example.com", shared: true },
      { id: dupAcctId, kind: "antigravity", loggedIn: true, email: "same@example.com", shared: true },
    ]);
    const afterAcctFold = await loadAgentFallbacks(f.db, f.org.id, f.agent.id);
    expect(afterAcctFold[0]?.machineAccountId).toBe(keptAcctId);

    // 5) wakeParkedOnAiChange clears customFallbackTried and activeFallbackSlotKey on parked runs
    const parkedMsg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev park check",
    });
    const [parkedRun] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.triggerMessageId, parkedMsg.id));
    if (!parkedRun) throw new Error("expected queued run for wakeParkedOnAiChange");
    await f.db
      .update(schema.agentRuns)
      .set({
        status: "waiting_input",
        transcript: {
          outage: { since: Date.now(), n: 1, waitId: crypto.randomUUID() },
          customFallbackTried: ["api:openai:default:gpt-6-sol"],
          activeFallbackSlotKey: "api:openai:default:gpt-6-sol",
          messages: [],
        },
      })
      .where(eq(schema.agentRuns.id, parkedRun.id));
    await wakeParkedOnAiChange(f.db, f.org.id, [f.agent.id]);
    const [woken] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, parkedRun.id));
    const tx = woken?.transcript as Record<string, unknown> | null;
    expect(tx?.customFallbackTried).toBeUndefined();
    expect(tx?.activeFallbackSlotKey).toBeUndefined();
  });

  test("supports devin fallback slots only with a connected account", async () => {
    expect(FALLBACK_SLOT_KINDS).toContain("devin");
    f = await setup();
    const { machineId: macId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Work Mac",
      hostname: "work-mac",
      os: "darwin",
      arch: "arm64",
      version: "0.9.0",
      protocol: MACHINE_PROTOCOL_VERSION,
      workspace: "/Users/a/agentes",
      exec: true,
    });
    const devinAcctId = crypto.randomUUID();
    await f.db.insert(schema.machineAccounts).values({
      id: devinAcctId,
      orgId: f.org.id,
      machineId: macId,
      kind: "devin",
      label: "Devin Work",
      status: "active",
      shared: true,
      createdBy: f.owner.id,
      createdAt: new Date(1000),
    });

    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      fallbackMode: "custom",
      fallbacks: [{ kind: "devin", machineId: macId, machineAccountId: null }],
    });
    const ownView = await getAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id);
    expect(ownView.fallbacks[0]?.ready).toBe(false);
    expect(ownView.fallbacks[0]?.unavailableReason).toBe("not_signed_in");
    const ownTarget = await resolvePlanSlotTarget(
      { db: f.db, health: customFallbackHealth },
      f.agent,
      {
        position: 0,
        kind: "devin",
        machineId: macId,
        machineAccountId: null,
        model: null,
        effort: null,
        provider: null,
        credentialId: null,
      },
      { skipOfflineCheck: true },
    );
    expect(ownTarget).toBeNull();

    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
      fallbackMode: "custom",
      fallbacks: [{ kind: "devin", machineId: macId, machineAccountId: devinAcctId }],
    });
    const acctView = await getAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id);
    expect(acctView.fallbacks[0]?.ready).toBe(true);
    expect(acctView.fallbacks[0]?.unavailableReason).toBeNull();
    const acctTarget = await resolvePlanSlotTarget(
      { db: f.db, health: customFallbackHealth },
      f.agent,
      {
        position: 0,
        kind: "devin",
        machineId: macId,
        machineAccountId: devinAcctId,
        model: null,
        effort: null,
        provider: null,
        credentialId: null,
      },
      { skipOfflineCheck: true },
    );
    expect(acctTarget?.kind).toBe("devin");
    expect(acctTarget?.account?.id).toBe(devinAcctId);
  });
});
