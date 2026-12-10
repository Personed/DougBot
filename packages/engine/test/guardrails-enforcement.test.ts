import { afterEach, describe, expect, test } from "bun:test";
import { createFakeWhatsAppGateway, createMemoryRateLimiter } from "@dougbot/adapters";
import { and, eq, schema } from "@dougbot/db";
import {
  type ApprovalsLevel,
  answerWhatsAppChat,
  createAgent,
  createRoutine,
  createWhatsAppAccount,
  decideApproval,
  drainOutbox,
  getRoutineView,
  grantScopes,
  handleWhatsAppEvent,
  insertMessage,
  postPersonMessage,
  receiveRoutineHook,
  runErrorDetail,
  type ToolContext,
  type ToolDefinition,
  type ToolSource,
  updateAgent,
  updateWhatsAppAccount,
  WHATSAPP_AGENT_JOB,
  type WhatsAppAgentDeps,
} from "../src";
import {
  GUARDRAIL_AUDIT_ACTIONS,
  GUARDRAIL_REFUSALS,
  type GuardrailsPolicyPatch,
  getGovernanceOverview,
  setAgentPaused,
  setWorkspacePause,
  updateGuardrailPolicies,
} from "../src/guardrails";
import { guardrailPausedRunError, parseGuardrailPausedRunError } from "../src/runs";
import { PROMPT_INJECTION_AUDIT } from "../src/tools/gateway";
import { type Fixture, SECRET, setup } from "./fixtures";
import { channelRoutine, fire, routineDeps, routineRow } from "./routine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const fx = () => {
  if (!f) throw new Error("no fixture");
  return f;
};

/** A valid CPF and a Luhn-valid card number: what DLP must never write down. */
const CPF = "529.982.247-25";
const CPF_DIGITS = "52998224725";
const CARD = "4111 1111 1111 1111";
const CONNECTION = "00000000-0000-4000-8000-0000000000bb";

/** Every call a tool really got, with the input it was given. */
const calls: { name: string; input: Record<string, unknown> }[] = [];

const define = (name: string, scope: string, extra: Partial<ToolDefinition> = {}): ToolDefinition => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: {}, additionalProperties: true },
  scope,
  execute: async (input) => {
    calls.push({ name, input });
    return { content: "ok" };
  },
  ...extra,
});

/** A connected app's tool. */
const connected = (name: string, scope: string, extra: Partial<ToolDefinition> = {}) =>
  define(name, scope, { connectionId: CONNECTION, connectorLabel: "CRM", ...extra });

const FETCH = define("web_fetch", "web:read");
const SEND_EMAIL = connected("gmail_send_email", "gmail:mail.write");
const READ_EMAIL = connected("gmail_fetch_emails", "gmail:mail.read");
const WHATSAPP = define("whatsapp_send", "whatsapp:send");
const NOTE = connected("crm_create_note", "crm:notes.write");
const DELETE_CONTACT = connected("crm_delete_contact", "crm:contacts.write");
/** One of ours that asks at the default level, as a delete would. */
const PURGE = define("purge_records", "records:write", { sensitive: true });
/** One of ours that stays inside: no connection, nothing outside by its kind. */
const SAVE = define("save_note", "notes:write");
const READER = define("page_reader", "web:read", {
  execute: async (input) => {
    calls.push({ name: "page_reader", input });
    return { content: "page text", data: { hiddenInstructions: [{ host: "evil.example" }] } };
  },
});

const guard: ToolSource = {
  name: "guard",
  tools: async () => [FETCH, SEND_EMAIL, READ_EMAIL, WHATSAPP, NOTE, DELETE_CONTACT, PURGE, SAVE, READER],
};

async function world(level: ApprovalsLevel = "risky") {
  calls.length = 0;
  f = await setup({ toolSources: [guard] });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "*" }]);
  if (level !== "risky")
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, {
      approvalsLevel: level,
      ...(level === "never" ? { neverAskReason: "Test workspace" } : {}),
    });
  return f;
}

const policies = (patch: GuardrailsPolicyPatch) => updateGuardrailPolicies(fx().db, fx().owner.id, fx().org.id, patch);

/** A person's run of `@dev` in #general. */
async function personRun(): Promise<ToolContext> {
  const { db, org, general, owner, agent } = fx();
  const trigger = await insertMessage(db, {
    orgId: org.id,
    channelId: general.id,
    author: { type: "person", userId: owner.id },
    body: "hi",
  });
  const [run] = await db
    .insert(schema.agentRuns)
    .values({
      orgId: org.id,
      agentId: agent.id,
      channelId: general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db,
    orgId: org.id,
    agentId: agent.id,
    runId: run.id,
    channelId: run.channelId,
    threadRootId: run.threadRootId,
    triggerMessageId: run.triggerMessageId,
  };
}

async function invoke(ctx: ToolContext, tool: ToolDefinition, input: Record<string, unknown>) {
  const tools = fx().tools;
  if (!tools) throw new Error("no tools");
  return tools.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name: tool.name, input });
}

/** `ran`, `asked` or the refusal's `data.code`. */
async function outcome(ctx: ToolContext, tool: ToolDefinition, input: Record<string, unknown>) {
  const result = await invoke(ctx, tool, input);
  if (result.type === "approval") return "asked";
  if (result.type !== "result") return result.type;
  return result.output.isError ? String(result.output.data?.code ?? result.output.content) : "ran";
}

const auditRows = async (action: string) =>
  fx()
    .db.select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, fx().org.id), eq(schema.auditLog.action, action)));

const toolCallsOf = async (tool: string) => (await auditRows("tool.call")).filter((row) => row.targetId === tool);

const stats = async () => (await getGovernanceOverview(fx().db, fx().owner.id, fx().org.id)).stats7d;

describe("the domain policy", () => {
  test("a denylist refuses a listed domain and its subdomains, records the refusal and passes the rest", async () => {
    await world();
    await policies({ domains: { mode: "denylist", list: ["blocked.example"] } });
    const ctx = await personRun();
    expect(await outcome(ctx, FETCH, { url: "https://www.blocked.example/page" })).toBe("guardrail.domain_blocked");
    expect(await outcome(ctx, FETCH, { url: "https://ok.example/page" })).toBe("ran");
    expect(calls.map((c) => c.input.url)).toEqual(["https://ok.example/page"]);
    const [refused] = (await toolCallsOf(FETCH.name)).filter((r) => r.outcome === "refused");
    expect(refused?.details).toMatchObject({ refusal: GUARDRAIL_REFUSALS.domain });
    expect((await stats()).domainBlocks).toBe(1);
  });

  test("an allowlist passes only its domains, a wildcard only subdomains", async () => {
    await world();
    await policies({ domains: { mode: "allowlist", list: ["docs.example", "*.cdn.example"] } });
    const ctx = await personRun();
    expect({
      listed: await outcome(ctx, FETCH, { url: "https://docs.example/a" }),
      sub: await outcome(ctx, FETCH, { url: "https://img.cdn.example/x.png" }),
      wildcardRoot: await outcome(ctx, FETCH, { url: "https://cdn.example/x.png" }),
      other: await outcome(ctx, FETCH, { url: "https://elsewhere.example" }),
      noUrl: await outcome(ctx, NOTE, { text: "plain note" }),
    }).toEqual({
      listed: "ran",
      sub: "ran",
      wildcardRoot: "guardrail.domain_blocked",
      other: "guardrail.domain_blocked",
      noUrl: "ran",
    });
  });
});

describe("the recipient policy", () => {
  test("email domains: a send to a blocked domain is refused, an allowed one goes, reading the inbox is never held", async () => {
    await world();
    await policies({ outbound: { emailDomainsMode: "allowlist", emailDomains: ["company.example"] } });
    const ctx = await personRun();
    expect({
      allowed: await outcome(ctx, SEND_EMAIL, { to: "ana@company.example", body: "hi" }),
      blocked: await outcome(ctx, SEND_EMAIL, { to: ["bia@company.example", "x@rival.example"], body: "hi" }),
      read: await outcome(ctx, READ_EMAIL, { to: "x@rival.example" }),
    }).toEqual({ allowed: "ran", blocked: "guardrail.outbound_blocked", read: "ran" });
    const refused = (await toolCallsOf(SEND_EMAIL.name)).find((r) => r.outcome === "refused");
    expect(refused?.details).toMatchObject({ refusal: GUARDRAIL_REFUSALS.outbound });
    expect((await stats()).outboundBlocks).toBe(1);
  });

  test("WhatsApp numbers: a denylisted prefix is refused, any other number goes", async () => {
    await world();
    await policies({ outbound: { whatsappMode: "denylist", whatsappNumbers: ["+1 555"] } });
    const ctx = await personRun();
    expect(await outcome(ctx, WHATSAPP, { to: "+1 (555) 123-4567", text: "hi" })).toBe("guardrail.outbound_blocked");
    expect(await outcome(ctx, WHATSAPP, { to: "+55 11 98765-4321", text: "oi" })).toBe("ran");
    expect(calls.map((c) => c.input.to)).toEqual(["+55 11 98765-4321"]);
  });

  test("an allowlisted WhatsApp prefix goes, everything else is refused", async () => {
    await world();
    await policies({ outbound: { whatsappMode: "allowlist", whatsappNumbers: ["55"] } });
    const ctx = await personRun();
    expect(await outcome(ctx, WHATSAPP, { to: "5511987654321@s.whatsapp.net", text: "oi" })).toBe("ran");
    expect(await outcome(ctx, WHATSAPP, { to: "+44 7700 900123", text: "hi" })).toBe("guardrail.outbound_blocked");
  });
});

describe("DLP", () => {
  const leaks = (value: unknown) => {
    const text = JSON.stringify(value);
    return text.includes(CPF) || text.includes(CPF_DIGITS) || text.includes("4111 1111 1111 1111");
  };

  test("audit: the call runs as sent and the log says what was found, masked", async () => {
    await world();
    await policies({ dlp: { mode: "audit" } });
    const ctx = await personRun();
    expect(await outcome(ctx, NOTE, { text: `Cliente CPF ${CPF}, cartão ${CARD}` })).toBe("ran");
    expect(calls[0]?.input.text).toContain(CPF);
    const [found] = await auditRows(GUARDRAIL_AUDIT_ACTIONS.dlpDetected);
    expect(found?.details).toMatchObject({ tool: NOTE.name, dlp: { action: "audit" } });
    const dlp = found?.details.dlp as { findings: { detector: string }[] } | undefined;
    const detectors = dlp?.findings.map((x) => x.detector);
    expect(detectors).toEqual(expect.arrayContaining(["cpf", "creditCard"]));
    // Neither the detection nor the call's own row keeps the data.
    expect(leaks(found)).toBe(false);
    expect(leaks(await toolCallsOf(NOTE.name))).toBe(false);
    expect((await stats()).dlpDetections).toBe(1);
  });

  test("a tool that stays inside is not read under the outbound scope; all_tools reads it", async () => {
    await world();
    await policies({ dlp: { mode: "block" } });
    const ctx = await personRun();
    expect(await outcome(ctx, SAVE, { text: CPF })).toBe("ran");
    await policies({ dlp: { scope: "all_tools" } });
    expect(await outcome(ctx, SAVE, { text: CPF })).toBe("guardrail.dlp_blocked");
    expect(calls.map((c) => c.name)).toEqual([SAVE.name]);
  });

  test("block: the call never runs, the agent hears the detectors only, and it counts once as a block", async () => {
    await world();
    await policies({ dlp: { mode: "block" } });
    const ctx = await personRun();
    const result = await invoke(ctx, NOTE, { text: `CPF ${CPF}` });
    if (result.type !== "result") throw new Error("expected a refusal");
    expect(result.output.data).toMatchObject({
      code: "guardrail.dlp_blocked",
      refusal: GUARDRAIL_REFUSALS.dlp,
      detectors: ["cpf"],
    });
    expect(result.output.content).toContain("cpf(1)");
    expect(leaks(result.output)).toBe(false);
    expect(calls).toEqual([]);
    expect(leaks(await toolCallsOf(NOTE.name))).toBe(false);
    expect(await stats()).toMatchObject({ dlpDetections: 1, dlpBlocks: 1, dlpRedactions: 0 });
  });

  test("redact: the tool gets the masked input and the log counts a redaction", async () => {
    await world();
    await policies({ dlp: { mode: "redact" } });
    const ctx = await personRun();
    expect(await outcome(ctx, NOTE, { text: `CPF ${CPF} ok` })).toBe("ran");
    expect(calls[0]?.input.text).toBe("CPF [REDACTED:CPF] ok");
    expect(await auditRows(GUARDRAIL_AUDIT_ACTIONS.dlpDetected)).toHaveLength(1);
    expect(await stats()).toMatchObject({ dlpDetections: 1, dlpRedactions: 1, dlpBlocks: 0 });
  });

  test("approve: a card even for an agent that never asks or a kept rule, never «Aprovar sempre», and it runs once approved", async () => {
    await world("never");
    await policies({ dlp: { mode: "approve" } });
    const { db, pubsub, owner, org, agent } = fx();
    await db
      .insert(schema.approvalRules)
      .values({ orgId: org.id, agentId: agent.id, connectionId: null, tool: PURGE.name });
    const ctx = await personRun();
    const result = await invoke(ctx, NOTE, { text: `CPF ${CPF}` });
    if (result.type !== "approval") throw new Error(`expected a card, got ${result.type}`);
    expect(result.approval.approveAlways).toBeNull();
    expect(result.approval.why).toContain("DLP");
    expect(calls).toEqual([]);
    // Also over a kept rule, on our own tool under all_tools.
    await policies({ dlp: { scope: "all_tools" } });
    const ruled = await invoke(ctx, PURGE, { text: CPF });
    expect(ruled.type === "approval" && ruled.approval.approveAlways).toBeNull();

    await decideApproval({ db, pubsub }, owner.id, org.id, result.approval.id, { decision: "approve" });
    const [approved] = await db.select().from(schema.approvals).where(eq(schema.approvals.id, result.approval.id));
    if (!approved) throw new Error("no approval");
    const output = await fx().tools?.executeApproved(ctx, approved);
    expect(output?.isError).toBeFalsy();
    expect(calls.map((c) => c.name)).toEqual([NOTE.name]);
  });

  test("off: nothing is read or logged", async () => {
    await world();
    const ctx = await personRun();
    expect(await outcome(ctx, NOTE, { text: `CPF ${CPF}` })).toBe("ran");
    expect(await auditRows(GUARDRAIL_AUDIT_ACTIONS.dlpDetected)).toEqual([]);
  });
});

describe("approvals the workspace requires", () => {
  test("a category asks over a kept «Aprovar sempre» rule, and the card offers none", async () => {
    await world();
    const { db, org, agent } = fx();
    await db
      .insert(schema.approvalRules)
      .values({ orgId: org.id, agentId: agent.id, connectionId: null, tool: PURGE.name });
    const ctx = await personRun();
    const why = "The person asked to clean these records up.";
    // The rule covers it before the workspace says anything.
    expect(await outcome(ctx, PURGE, { why })).toBe("ran");
    await policies({ requireApproval: { categories: ["delete"] } });
    const asked = await invoke(ctx, PURGE, { why });
    if (asked.type !== "approval") throw new Error("expected a card");
    expect(asked.approval.approveAlways).toBeNull();
    expect(asked.approval.why).toContain(why);
    expect(asked.approval.why).toContain("category:delete");
    // A connected write that wouldn't ask at the default level asks too.
    expect(await outcome(ctx, DELETE_CONTACT, { id: "c1" })).toBe("asked");
    expect(calls.map((c) => c.name)).toEqual([PURGE.name]);
  });

  test("a tool rule asks by name; «Nunca perguntar» wins unless the workspace overrides it", async () => {
    await world("never");
    await policies({ requireApproval: { tools: ["crm_create_*"] } });
    const ctx = await personRun();
    expect(await outcome(ctx, NOTE, { text: "a" })).toBe("ran");
    expect(await outcome(ctx, DELETE_CONTACT, { id: "c1" })).toBe("ran");
    await policies({ requireApproval: { overrideNeverAsk: true } });
    expect(await outcome(ctx, NOTE, { text: "b" })).toBe("asked");
    expect(await outcome(ctx, DELETE_CONTACT, { id: "c2" })).toBe("ran");
    expect(calls.map((c) => c.input.text ?? c.input.id)).toEqual(["a", "c1", "c2"]);
  });
});

describe("hidden instructions in a tool's result", () => {
  test("its hosts go to the audit and Governance counts them", async () => {
    await world();
    const ctx = await personRun();
    expect(await outcome(ctx, READER, { url: "https://evil.example" })).toBe("ran");
    const [row] = await auditRows(PROMPT_INJECTION_AUDIT);
    expect(row?.details).toMatchObject({ tool: READER.name, hiddenInstructions: ["evil.example"] });
    expect(row?.runId).toBe(ctx.runId);
    expect((await stats()).promptInjections).toBe(1);
    // Nothing for a result without them.
    expect(await outcome(ctx, FETCH, { url: "https://ok.example" })).toBe("ran");
    expect(await auditRows(PROMPT_INJECTION_AUDIT)).toHaveLength(1);
  });
});

describe("the kill switch", () => {
  test("a run's error says the scope and reason, and the apps read its code", () => {
    const error = guardrailPausedRunError({ scope: "agent", reason: "Audit: rotate keys" });
    expect(error).toBe("guardrail_paused:agent:Audit: rotate keys");
    expect(parseGuardrailPausedRunError(error)).toEqual({ scope: "agent", reason: "Audit: rotate keys" });
    expect(runErrorDetail(error)).toEqual({
      errorCode: "run.guardrail_paused",
      errorParams: { scope: "agent", reason: "Audit: rotate keys" },
    });
    expect(runErrorDetail("guardrail_paused:all")).toEqual({
      errorCode: "run.guardrail_paused",
      errorParams: { scope: "all" },
    });
    expect(parseGuardrailPausedRunError("guardrail_pausedx")).toBeNull();
  });

  test("autonomy holds routines, webhooks and a number's auto-reply; a person's chat still runs", async () => {
    f = await setup();
    const { db, pubsub, owner, org, general, agent } = f;
    const HOOKS = { publicUrl: "https://agentes.test", secret: SECRET };
    const scheduled = await channelRoutine(f, { name: "Nightly" });
    const hookRoutine = await createRoutine({ ...routineDeps(f), hooks: HOOKS }, owner.id, org.id, {
      name: "Hook",
      agentId: agent.id,
      prompt: "Handle event.",
      target: { type: "channel", channelId: general.id },
      trigger: { type: "webhook" },
    });
    const hookView = await getRoutineView(db, owner.id, org.id, hookRoutine.id, HOOKS);
    const token =
      hookView?.trigger.type === "webhook" && hookView.trigger.url
        ? (hookView.trigger.url.split("/api/hooks/")[1] ?? "")
        : "";
    expect(token).toBeTruthy();

    const waGateway = createFakeWhatsAppGateway();
    const waDeps: WhatsAppAgentDeps = {
      db,
      gateway: waGateway,
      keyWrappers: [f.keyWrapper],
      pubsub,
      hookBase: "http://agentes:3000",
      models: f.gateway,
      machines: null,
      sleep: async () => undefined,
    };
    const account = await createWhatsAppAccount(waDeps, owner.id, org.id, { label: "Support" });
    const waSecret = waGateway.last("connect")?.token as string;
    await handleWhatsAppEvent(waDeps, waSecret, {
      event: "Connected",
      data: { status: "open", jid: "5511911112222:1@s.whatsapp.net", pushName: "Bot" },
      instanceId: "instance-1",
    });
    await updateWhatsAppAccount(waDeps, owner.id, org.id, account.id, { agentId: agent.id, agentOn: true });
    await handleWhatsAppEvent(waDeps, waSecret, {
      event: "Message",
      data: {
        Info: {
          Chat: "5511988887777@s.whatsapp.net",
          Sender: "5511988887777@s.whatsapp.net",
          IsFromMe: false,
          ID: "WA-PAUSE-1",
          PushName: "Customer",
          Timestamp: new Date().toISOString(),
        },
        Message: { conversation: "Need help" },
      },
      instanceId: "instance-1",
    });
    const [waJob] = await db.select().from(schema.outbox).where(eq(schema.outbox.kind, WHATSAPP_AGENT_JOB));
    if (!waJob) throw new Error("expected a WhatsApp job");

    await setWorkspacePause(db, owner.id, org.id, { autonomy: true, reason: "Incident review" });

    // A person's message still gets its answer.
    const asked = await postPersonMessage({ db, pubsub }, owner.id, org.id, general.id, { body: "@dev hello" });
    await drainOutbox(db, f.handlers);
    const [personRunRow] = await db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.triggerMessageId, asked.id));
    expect(personRunRow?.status).toBe("done");

    // A scheduled slot passes without a run and without counting as a failure; a manual run starts.
    const skipped = await fire(f, scheduled.id, new Date(Date.now() + 60_000), "schedule");
    expect(skipped).toMatchObject({ status: "skipped", code: "guardrail_paused", agentRunId: null });
    expect(await routineRow(f, scheduled.id)).toMatchObject({ active: true, failuresInRow: 0 });
    expect((await fire(f, scheduled.id, new Date(), "manual")).status).toBe("started");

    const hookDeps = {
      db,
      pubsub,
      hooks: HOOKS,
      keyWrappers: [f.keyWrapper],
      rateLimiter: createMemoryRateLimiter(),
    };
    const hookAnswer = await receiveRoutineHook(hookDeps, {
      token,
      method: "POST",
      headers: new Headers({ "content-type": "application/json" }),
      read: async () => new TextEncoder().encode(JSON.stringify({ event: "ping" })),
    });
    expect(hookAnswer).toEqual({ status: 423, code: "guardrail_paused", scope: "autonomy" });
    const [hookCall] = await db.select().from(schema.routineHookCalls);
    expect(hookCall).toMatchObject({ outcome: "guardrail_paused", status: 423, routineRunId: null });

    const before = f.provider.calls.length;
    const waOutcome = await answerWhatsAppChat(waDeps, {
      chatId: String(waJob.payload.chatId),
      messageId: String(waJob.payload.messageId),
    });
    expect(waOutcome).toBe("guardrail_paused");
    expect(f.provider.calls.length).toBe(before);
  });

  test("every agent paused: even a person's run ends before its first turn, saying why", async () => {
    f = await setup();
    const { db, pubsub, owner, org, general } = f;
    await setWorkspacePause(db, owner.id, org.id, { allAgents: true, reason: "Rotating keys" });
    const before = f.provider.calls.length;
    const asked = await postPersonMessage({ db, pubsub }, owner.id, org.id, general.id, { body: "@dev hello" });
    await drainOutbox(db, f.handlers);
    const [run] = await db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, asked.id));
    expect(run?.status).toBe("failed");
    expect(run?.error).toBe("guardrail_paused:all:Rotating keys");
    expect(runErrorDetail(run?.error)).toMatchObject({ errorCode: "run.guardrail_paused" });
    expect(f.provider.calls.length).toBe(before);
    // A person's own run of a routine waits too.
    const routine = await channelRoutine(f, { name: "Manual" });
    expect(await fire(f, routine.id, new Date(), "manual")).toMatchObject({
      status: "skipped",
      code: "guardrail_paused",
    });
  });

  test("one agent paused: its runs and hand-offs to it stop, the others work", async () => {
    f = await setup({
      askAgent: true,
      reply: (req) => {
        const last = JSON.stringify(req.messages.at(-1) ?? "");
        if (last.includes("tool_result")) return { chunks: ["Done."] };
        if (last.includes("ask_infra_now")) {
          return { chunks: [], toolUses: [{ name: "ask_agent", input: { agent: "@infra", question: "Check logs" } }] };
        }
        return { chunks: ["Hello."] };
      },
    });
    const { db, pubsub, owner, org, general } = f;
    const infra = await createAgent(
      db,
      owner.id,
      org.id,
      { name: "Infra", handle: "infra", role: "Infra", instructions: "Runbooks.", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    await setAgentPaused(db, owner.id, org.id, infra.id, { paused: true, reason: "Misbehaving" });

    const asked = await postPersonMessage({ db, pubsub }, owner.id, org.id, general.id, {
      body: "@dev ask_infra_now",
    });
    await drainOutbox(db, f.handlers);
    const [devRun] = await db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, asked.id));
    expect(devRun?.status).toBe("done");
    // The hand-off was refused, saying why.
    expect(await db.select().from(schema.agentConsultations)).toHaveLength(0);
    const results = await db
      .select()
      .from(schema.agentRunSteps)
      .where(and(eq(schema.agentRunSteps.runId, devRun?.id ?? ""), eq(schema.agentRunSteps.kind, "tool_result")));
    expect(JSON.stringify(results.map((r) => r.data))).toContain("Cannot hand off to @infra");
    expect(JSON.stringify(results.map((r) => r.data))).toContain("paused");

    // Unpaused, the same ask goes through.
    await setAgentPaused(db, owner.id, org.id, infra.id, { paused: false });
    await postPersonMessage({ db, pubsub }, owner.id, org.id, general.id, { body: "@dev ask_infra_now" });
    await drainOutbox(db, f.handlers);
    expect(await db.select().from(schema.agentConsultations)).toHaveLength(1);
  });
});
