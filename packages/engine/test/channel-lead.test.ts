import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import { systemText } from "@talos/providers";
import {
  addChannelMember,
  approvalsLine,
  buildRunContext,
  CHANNEL_LEAD_PROMPT,
  channelLeadModeOf,
  createAgent,
  createChannel,
  createFakeJudge,
  createJevRouterStrategy,
  createToolGateway,
  DEFAULT_PICKS_PER_HOUR,
  DEFAULT_ROUTER_POLICY,
  decidedByOf,
  effectiveApprovalsLevel,
  enableCaches,
  insertMessage,
  LEAD_STRATEGY,
  openAgentDm,
  openPersonAgentDm,
  postPersonMessage,
  type RouterStrategy,
  resolveChannelLead,
  rightHandId,
  routeMessage,
  runAuthority,
  setChannelLeadMode,
  type ToolSource,
} from "../src";
import { addMember, everyoneWithout, type Fixture, makeAdmin, setup } from "./fixtures";

let f: Fixture;

beforeEach(async () => {
  f = await setup({ rightHand: true });
});

afterEach(async () => {
  enableCaches(false);
  await f.close();
});

async function getDougId(): Promise<string> {
  const id = await rightHandId(f.db, f.org.id);
  if (!id) throw new Error("missing right hand");
  return id;
}

describe("channel lead resolution (doug-0097 §2)", () => {
  test("defaults to off everywhere: no channel gets a lead until enabled", async () => {
    expect(await channelLeadModeOf(f.db, f.org.id)).toBe("off");
    const clara = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Clara", handle: "clara", role: "Copy", instructions: "Escreva." },
      { model: "claude-sonnet-5-5" },
    );
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: clara.id });
    await f.db
      .update(schema.channels)
      .set({ leadMode: "agent", leadAgentId: clara.id })
      .where(eq(schema.channels.id, f.general.id));

    expect(
      await resolveChannelLead(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        authorUserId: f.owner.id,
      }),
    ).toBeNull();
  });

  test("explicit mode resolves only explicit channel leads and degrades cleanly when held, out of office or outside audience", async () => {
    await setChannelLeadMode(f.db, f.owner.id, f.org.id, "explicit");
    const clara = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Clara", handle: "clara", role: "Copy", instructions: "Escreva." },
      { model: "claude-sonnet-5-5" },
    );
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: clara.id });
    const member = await addMember(f.db, f.org.id, "member", "Bia");

    // Inherit stays null in explicit mode.
    expect(
      await resolveChannelLead(f.db, { orgId: f.org.id, channelId: f.general.id, authorUserId: f.owner.id }),
    ).toBeNull();

    // Explicit agent resolves.
    await f.db
      .update(schema.channels)
      .set({ leadMode: "agent", leadAgentId: clara.id })
      .where(eq(schema.channels.id, f.general.id));
    expect(await resolveChannelLead(f.db, { orgId: f.org.id, channelId: f.general.id, authorUserId: member.id })).toBe(
      clara.id,
    );

    // outOfOffice -> degrades to null.
    expect(
      await resolveChannelLead(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        authorUserId: member.id,
        outOfOffice: new Set([clara.id]),
      }),
    ).toBeNull();

    // Operator hold -> degrades to null.
    await f.db.update(schema.agents).set({ operatorHoldAt: new Date() }).where(eq(schema.agents.id, clara.id));
    expect(
      await resolveChannelLead(f.db, { orgId: f.org.id, channelId: f.general.id, authorUserId: member.id }),
    ).toBeNull();
    await f.db.update(schema.agents).set({ operatorHoldAt: null }).where(eq(schema.agents.id, clara.id));

    // Outside audience -> degrades to null for member, still works for owner.
    await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, clara.id));
    expect(
      await resolveChannelLead(f.db, { orgId: f.org.id, channelId: f.general.id, authorUserId: member.id }),
    ).toBeNull();
    expect(await resolveChannelLead(f.db, { orgId: f.org.id, channelId: f.general.id, authorUserId: f.owner.id })).toBe(
      clara.id,
    );
  });

  test("doug_default obeys every privacy, channel-kind, single-agent, audience and plan_not_shared guard", async () => {
    await setChannelLeadMode(f.db, f.owner.id, f.org.id, "doug_default");
    const dougId = await getDougId();
    const clara = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Clara", handle: "clara", role: "Copy", instructions: "Escreva." },
      { model: "claude-sonnet-5-5" },
    );
    const member = await addMember(f.db, f.org.id, "member", "Carlos");

    // 1. Single-specialist public channel (#general has only @dev): no automatic Doug lead.
    expect(
      await resolveChannelLead(f.db, { orgId: f.org.id, channelId: f.general.id, authorUserId: f.owner.id }),
    ).toBeNull();

    // 2. Public multi-agent channel (add @clara to #general -> 2 specialists): Doug becomes lead!
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: clara.id });
    expect(await resolveChannelLead(f.db, { orgId: f.org.id, channelId: f.general.id, authorUserId: member.id })).toBe(
      dougId,
    );

    // 3. Channel with leadMode='none' opts out even in doug_default.
    await f.db.update(schema.channels).set({ leadMode: "none" }).where(eq(schema.channels.id, f.general.id));
    expect(
      await resolveChannelLead(f.db, { orgId: f.org.id, channelId: f.general.id, authorUserId: member.id }),
    ).toBeNull();
    await f.db.update(schema.channels).set({ leadMode: "inherit" }).where(eq(schema.channels.id, f.general.id));

    // 4. People-only public channel (0 agents): never gets Doug.
    const peopleOnly = await createChannel(f.db, f.owner.id, f.org.id, { name: "cafe", visibility: "public" });
    expect(
      await resolveChannelLead(f.db, { orgId: f.org.id, channelId: peopleOnly.id, authorUserId: f.owner.id }),
    ).toBeNull();

    // 5. Private channel without Doug as member: never gets Doug automatically.
    const priv = await createChannel(f.db, f.owner.id, f.org.id, { name: "cliente-privado", visibility: "private" });
    await addChannelMember(f.db, f.owner.id, f.org.id, priv.id, { agentId: f.agent.id });
    await addChannelMember(f.db, f.owner.id, f.org.id, priv.id, { agentId: clara.id });
    expect(
      await resolveChannelLead(f.db, { orgId: f.org.id, channelId: priv.id, authorUserId: f.owner.id }),
    ).toBeNull();

    // 6. Private channel where Doug IS an explicit member + specialists: Doug becomes lead.
    await addChannelMember(f.db, f.owner.id, f.org.id, priv.id, { agentId: dougId });
    expect(await resolveChannelLead(f.db, { orgId: f.org.id, channelId: priv.id, authorUserId: f.owner.id })).toBe(
      dougId,
    );

    // 7. DMs and task/file channels never get a lead.
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    expect(await resolveChannelLead(f.db, { orgId: f.org.id, channelId: dm.id, authorUserId: f.owner.id })).toBeNull();
    const agentDm = await openAgentDm(f.db, f.org.id, f.agent.id, clara.id);
    expect(
      await resolveChannelLead(f.db, { orgId: f.org.id, channelId: agentDm.id, authorUserId: f.owner.id }),
    ).toBeNull();
    const [taskCh] = await f.db
      .insert(schema.channels)
      .values({ orgId: f.org.id, name: "task-room-1", kind: "task", visibility: "private" })
      .returning();
    if (!taskCh) throw new Error("no task channel");
    expect(
      await resolveChannelLead(f.db, { orgId: f.org.id, channelId: taskCh.id, authorUserId: f.owner.id }),
    ).toBeNull();

    // 8. Author outside Doug's audience: null for member, still resolves for owner.
    await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, dougId));
    expect(
      await resolveChannelLead(f.db, { orgId: f.org.id, channelId: f.general.id, authorUserId: member.id }),
    ).toBeNull();
    expect(await resolveChannelLead(f.db, { orgId: f.org.id, channelId: f.general.id, authorUserId: f.owner.id })).toBe(
      dougId,
    );
    await f.db.update(schema.agents).set({ audienceMode: "everyone" }).where(eq(schema.agents.id, dougId));

    // 9. Doug with plan_not_shared (personal plan not serving others) degrades to null for member.
    const [machine] = await f.db
      .insert(schema.machines)
      .values({
        orgId: f.org.id,
        name: "mac-owner",
        kind: "connected",
        pairedByUserId: f.owner.id,
        tokenHash: "hash-test-plan",
      })
      .returning();
    if (!machine) throw new Error("no machine");
    const [acct] = await f.db
      .insert(schema.machineAccounts)
      .values({
        id: crypto.randomUUID(),
        orgId: f.org.id,
        machineId: machine.id,
        kind: "claude_code",
        label: "Owner Claude",
        createdBy: f.owner.id,
        serves: "owner",
      })
      .returning();
    if (!acct) throw new Error("no account");
    await f.db
      .update(schema.agents)
      .set({ brain: "claude_code", machineId: machine.id, brainAccountId: acct.id, planForOthers: false })
      .where(eq(schema.agents.id, dougId));
    expect(
      await resolveChannelLead(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        authorUserId: member.id,
        ai: { gateway: f.jobDeps.gateway },
      }),
    ).toBeNull();
  });
});

describe("right hand shared-channel approvals guard (doug-0097 §3)", () => {
  test("Doug on never drops to risky in a shared channel for non-owner without approve_actions, in gateway AND prompt", async () => {
    const dougId = await getDougId();
    // Ensure plain members don't inherit approve_actions from the base role.
    await everyoneWithout(f.db, f.org.id, "approve_actions");
    const member = await addMember(f.db, f.org.id, "member", "Regular");
    const approver = await addMember(f.db, f.org.id, "admin", "Approver");
    await makeAdmin(f.db, f.org.id, approver.id);
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: member.id });
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: approver.id });

    // Put Doug on "Nunca perguntar" (never) and test both a sensitive tool and an internal non-sensitive tool.
    await f.db
      .update(schema.agents)
      .set({ approvalsLevel: "never", approvalsLevelOwn: true })
      .where(eq(schema.agents.id, dougId));

    let sensitiveExecuted = 0;
    let internalExecuted = 0;
    const extSource: ToolSource = {
      name: "ext",
      tools: async () => [
        {
          name: "close_issues",
          description: "Bulk close issues (sensitive)",
          scope: "issues:write",
          sensitive: true,
          inputSchema: {
            type: "object",
            properties: { to: { type: "string" } },
            required: ["to"],
            additionalProperties: false,
          },
          async execute() {
            sensitiveExecuted++;
            return { content: "closed" };
          },
        },
        {
          name: "create_issue",
          description: "Create an internal issue",
          scope: "issues:write",
          inputSchema: {
            type: "object",
            properties: { title: { type: "string" } },
            required: ["title"],
            additionalProperties: false,
          },
          async execute() {
            internalExecuted++;
            return { content: "created" };
          },
        },
      ],
    };
    const gw = createToolGateway({ sources: [extSource] });

    async function makeRunFor(userId: string, channelId: string) {
      const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, channelId, {
        body: "@doug manda esse email",
      });
      const [existing] = await f.db
        .select()
        .from(schema.agentRuns)
        .where(and(eq(schema.agentRuns.triggerMessageId, msg.id), eq(schema.agentRuns.agentId, dougId)));
      const run =
        existing ??
        (
          await f.db
            .insert(schema.agentRuns)
            .values({
              orgId: f.org.id,
              agentId: dougId,
              channelId,
              threadRootId: msg.id,
              triggerMessageId: msg.id,
              trigger: "mention",
              hop: 0,
              status: "running",
            })
            .returning()
        )[0];
      if (!run) throw new Error("no run");
      return run;
    }

    const [dougRow] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, dougId));
    if (!dougRow) throw new Error("no doug");

    // 1. Regular member in shared channel -> drops to risky, tool opens approval card, prompt says risky!
    const memberRun = await makeRunFor(member.id, f.general.id);
    const memberAuth = await runAuthority(f.db, memberRun);
    expect(
      await effectiveApprovalsLevel(f.db, { orgId: f.org.id, agentId: dougId, channelId: f.general.id }, memberAuth),
    ).toBe("risky");
    const memberCall = await gw.invoke(
      {
        db: f.db,
        orgId: f.org.id,
        agentId: dougId,
        runId: memberRun.id,
        channelId: f.general.id,
        threadRootId: memberRun.threadRootId,
        triggerMessageId: memberRun.triggerMessageId,
        toolUseId: "call-1",
      },
      {
        toolUseId: "call-1",
        name: "close_issues",
        input: {
          to: "client@example.com",
          why: "The channel member asked to close these issues now.",
        },
      },
    );
    expect(memberCall.type).toBe("approval");
    expect(sensitiveExecuted).toBe(0);
    // Internal non-sensitive work still flows without a card at risky!
    const internalCall = await gw.invoke(
      {
        db: f.db,
        orgId: f.org.id,
        agentId: dougId,
        runId: memberRun.id,
        channelId: f.general.id,
        threadRootId: memberRun.threadRootId,
        triggerMessageId: memberRun.triggerMessageId,
        toolUseId: "call-1b",
      },
      { toolUseId: "call-1b", name: "create_issue", input: { title: "Follow up" } },
    );
    expect(internalCall.type).toBe("result");
    expect(internalExecuted).toBe(1);
    const memberCtx = await buildRunContext(f.db, memberRun, dougRow, { maxMessages: 20, toolsAvailable: true });
    expect(systemText(memberCtx.system)).toContain(approvalsLine("risky", false));
    expect(systemText(memberCtx.system)).not.toContain(approvalsLine("never", false));

    // 2. Owner in shared channel -> stays never, executes directly without card, prompt says never!
    const ownerRun = await makeRunFor(f.owner.id, f.general.id);
    const ownerAuth = await runAuthority(f.db, ownerRun);
    expect(
      await effectiveApprovalsLevel(f.db, { orgId: f.org.id, agentId: dougId, channelId: f.general.id }, ownerAuth),
    ).toBe("never");
    const ownerCall = await gw.invoke(
      {
        db: f.db,
        orgId: f.org.id,
        agentId: dougId,
        runId: ownerRun.id,
        channelId: f.general.id,
        threadRootId: ownerRun.threadRootId,
        triggerMessageId: ownerRun.triggerMessageId,
        toolUseId: "call-2",
      },
      { toolUseId: "call-2", name: "close_issues", input: { to: "client@example.com" } },
    );
    expect(ownerCall.type).toBe("result");
    expect(sensitiveExecuted).toBe(1);
    const ownerCtx = await buildRunContext(f.db, ownerRun, dougRow, { maxMessages: 20, toolsAvailable: true });
    expect(systemText(ownerCtx.system)).toContain(approvalsLine("never", false));

    // 3. Approver (holds approve_actions) in shared channel -> stays never!
    const approverRun = await makeRunFor(approver.id, f.general.id);
    const approverAuth = await runAuthority(f.db, approverRun);
    expect(
      await effectiveApprovalsLevel(f.db, { orgId: f.org.id, agentId: dougId, channelId: f.general.id }, approverAuth),
    ).toBe("never");

    // 4. DM with owner -> stays never!
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, dougId);
    const dmRun = await makeRunFor(f.owner.id, dm.id);
    const dmAuth = await runAuthority(f.db, dmRun);
    expect(await effectiveApprovalsLevel(f.db, { orgId: f.org.id, agentId: dougId, channelId: dm.id }, dmAuth)).toBe(
      "never",
    );
  });
});

describe("hybrid router integration with channel lead (doug-0097 §1)", () => {
  test("routes multi-agent coordination, R5 fallback, rule:alone and @everyone(one) to lead; keeps direct @mention, single specialist and releaseFromRun untouched; suppresses chime-in", async () => {
    await setChannelLeadMode(f.db, f.owner.id, f.org.id, "doug_default");
    const dougId = await getDougId();
    const clara = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Clara", handle: "clara", role: "Copy", instructions: "Escreva textos." },
      { model: "claude-sonnet-5-5" },
    );
    const diego = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Diego", handle: "diego", role: "Design", instructions: "Crie artes." },
      { model: "claude-sonnet-5-5" },
    );
    const ch = await createChannel(f.db, f.owner.id, f.org.id, { name: "marketing", visibility: "public" });
    await addChannelMember(f.db, f.owner.id, f.org.id, ch.id, { agentId: clara.id });
    await addChannelMember(f.db, f.owner.id, f.org.id, ch.id, { agentId: diego.id });
    const walter = await addMember(f.db, f.org.id, "member", "Walter");
    await addChannelMember(f.db, f.owner.id, f.org.id, ch.id, { userId: walter.id });

    const policy = { ...DEFAULT_ROUTER_POLICY, maxHops: 3 };
    const strat = (res: Partial<Awaited<ReturnType<RouterStrategy["decide"]>>>): RouterStrategy => ({
      name: "fake",
      async decide() {
        return { agents: [], needsAgent: 0.8, ...res };
      },
    });

    // 1. Multi-agent coordination (needsCoordination >= 0.65, no addressee) -> routes solely to Doug (lead).
    const coordMsg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ch.id, {
      body: "organiza a campanha da semana com texto e arte pro lancamento",
    });
    const coordRes = await routeMessage(
      {
        db: f.db,
        strategy: strat({
          agents: [
            { agentId: clara.id, score: 0.7 },
            { agentId: diego.id, score: 0.7 },
          ],
          needsAgent: 0.9,
          needsCoordination: 0.85,
        }),
        policy,
      },
      { orgId: f.org.id, messageId: coordMsg.id },
    );
    expect(coordRes.selected).toEqual([dougId]);
    expect(coordRes.decidedBy).toEqual({ step: "rule", rule: "lead" });
    expect(decidedByOf(LEAD_STRATEGY, f.owner.id)).toEqual({ step: "rule", rule: "lead" });
    const [coordDecision] = await f.db
      .select()
      .from(schema.routingDecisions)
      .where(eq(schema.routingDecisions.messageId, coordMsg.id));
    expect(coordDecision?.strategy).toBe(LEAD_STRATEGY);
    expect(coordDecision?.reason).toStartWith("lead; coordination");

    // 2. Clear single specialist (low needsCoordination) -> goes straight to @clara (1 hop, no lead interception).
    const specMsg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ch.id, {
      body: "revisa a ortografia desse paragrafo",
    });
    const specRes = await routeMessage(
      {
        db: f.db,
        strategy: strat({
          agents: [
            { agentId: clara.id, score: 0.92 },
            { agentId: diego.id, score: 0.1 },
          ],
          needsAgent: 0.9,
          needsCoordination: 0.1,
        }),
        policy,
      },
      { orgId: f.org.id, messageId: specMsg.id },
    );
    expect(specRes.selected).toEqual([clara.id]);
    // Finish the earlier queued runs so the next direct @mention creates a fresh run instead of steering into it.
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.channelId, ch.id));

    // 3. Direct @mention -> goes immediately to @clara, never intercepted by lead.
    const mentionMsg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ch.id, {
      body: "@clara revisa esse texto",
    });
    const mentionRuns = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.triggerMessageId, mentionMsg.id));
    expect(mentionRuns.map((r) => r.agentId)).toEqual([clara.id]);

    // 4. releaseFromRun (forSomeoneElse: true) -> NEVER falls back to lead!
    const releasedMsg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ch.id, {
      body: "beleza depois a gente ve isso com o fornecedor",
    });
    const releasedRes = await routeMessage(
      {
        db: f.db,
        strategy: strat({
          agents: [{ agentId: diego.id, score: 0.2 }],
          needsAgent: 0.6,
          needsCoordination: 0.8,
        }),
        policy,
      },
      { orgId: f.org.id, messageId: releasedMsg.id },
      { except: [clara.id], forSomeoneElse: true },
    );
    expect(releasedRes.selected).toEqual([]);

    // 5. Spontaneous agent chime-in (byAgent) is suppressed when channel has an active lead.
    const agentMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: ch.id,
      author: { type: "agent", agentId: clara.id, runId: null, hop: 1, stretchId: null },
      body: "Texto pronto, falta a arte.",
    });
    const chimeRes = await routeMessage(
      {
        db: f.db,
        strategy: strat({ agents: [{ agentId: diego.id, score: 0.95 }], needsAgent: 0.9 }),
        policy,
      },
      { orgId: f.org.id, messageId: agentMsg.id },
    );
    expect(chimeRes.skipped).toBe("no_candidates");

    // 6. R5 fallback picks lead and is ignored by lastTalkedTo walk on the next message, and respects DEFAULT_PICKS_PER_HOUR.
    const soloCh = await createChannel(f.db, f.owner.id, f.org.id, { name: "operacao", visibility: "public" });
    await addChannelMember(f.db, f.owner.id, f.org.id, soloCh.id, { agentId: clara.id });
    await addChannelMember(f.db, f.owner.id, f.org.id, soloCh.id, { agentId: diego.id });
    const r5Msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, soloCh.id, {
      body: "como estamos para amanha?",
    });
    const r5Res = await routeMessage(
      {
        db: f.db,
        strategy: strat({
          agents: [
            { agentId: clara.id, score: 0.2 },
            { agentId: diego.id, score: 0.2 },
          ],
          needsAgent: 0.6,
        }),
        policy,
      },
      { orgId: f.org.id, messageId: r5Msg.id },
    );
    expect(r5Res.selected).toEqual([dougId]);
    const [r5Decision] = await f.db
      .select()
      .from(schema.routingDecisions)
      .where(eq(schema.routingDecisions.messageId, r5Msg.id));
    expect(r5Decision?.strategy).toBe(LEAD_STRATEGY);
    expect(r5Decision?.reason).toStartWith("lead; default");

    // 7. rule:alone (person alone with 2+ agents) picks lead with reason "lead; alone".
    const aloneMsg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, soloCh.id, {
      body: "bom dia pessoal",
    });
    const aloneRes = await routeMessage(
      {
        db: f.db,
        strategy: strat({
          agents: [
            { agentId: clara.id, score: 0.1 },
            { agentId: diego.id, score: 0.1 },
          ],
          needsAgent: 0.1,
        }),
        policy,
      },
      { orgId: f.org.id, messageId: aloneMsg.id },
    );
    expect(aloneRes.selected).toEqual([dougId]);
    const [aloneDecision] = await f.db
      .select()
      .from(schema.routingDecisions)
      .where(eq(schema.routingDecisions.messageId, aloneMsg.id));
    expect(aloneDecision?.strategy).toBe(LEAD_STRATEGY);
    expect(aloneDecision?.reason).toStartWith("lead; alone");

    // Hit DEFAULT_PICKS_PER_HOUR cap: subsequent lead fallbacks stop waking the lead!
    for (let i = 2; i < DEFAULT_PICKS_PER_HOUR; i++) {
      const m = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, soloCh.id, {
        body: `pergunta generica ${i}?`,
      });
      await routeMessage(
        { db: f.db, strategy: strat({ agents: [{ agentId: clara.id, score: 0.1 }], needsAgent: 0.6 }), policy },
        { orgId: f.org.id, messageId: m.id },
      );
    }
    const cappedMsg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, soloCh.id, {
      body: "mais uma pergunta generica?",
    });
    const cappedRes = await routeMessage(
      { db: f.db, strategy: strat({ agents: [{ agentId: clara.id, score: 0.1 }], needsAgent: 0.6 }), policy },
      { orgId: f.org.id, messageId: cappedMsg.id },
    );
    expect(cappedRes.selected).toEqual([]);

    // 8. @everyone with everyoneShape='one' prefers channel lead (Doug even when not a member of channel_members).
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.channelId, ch.id));
    const everyoneJudge = createFakeJudge((_kind, qid) =>
      qid === "answer" ? { choice: "one", confidence: 0.9 } : undefined,
    );
    const everyoneMsg = await postPersonMessage(
      { db: f.db, pubsub: f.pubsub, judge: everyoneJudge },
      f.owner.id,
      f.org.id,
      ch.id,
      { body: "@todos qual o status do lancamento?" },
    );
    const everyoneRuns = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.triggerMessageId, everyoneMsg.id));
    expect(everyoneRuns.map((r) => r.agentId)).toEqual([dougId]);

    // 9. CHANNEL_LEAD_PROMPT appears in per-turn "# Where you are" for the lead, never mutating sessionPrompt.
    const [dougRow] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, dougId));
    const [leadRun] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(and(eq(schema.agentRuns.triggerMessageId, coordMsg.id), eq(schema.agentRuns.agentId, dougId)));
    if (!dougRow || !leadRun) throw new Error("missing doug/leadRun");
    const ctxAsLead = await buildRunContext(f.db, leadRun, dougRow, { maxMessages: 20 });
    const whereAsLead = ctxAsLead.system.find((b) => b.text.startsWith("# Where you are"));
    expect((whereAsLead as { turn?: boolean } | undefined)?.turn).toBe(true);
    expect(whereAsLead?.text).toContain(CHANNEL_LEAD_PROMPT);

    await setChannelLeadMode(f.db, f.owner.id, f.org.id, "off");
    const ctxOff = await buildRunContext(f.db, leadRun, dougRow, { maxMessages: 20 });
    expect(ctxOff.sessionPrompt).toEqual(ctxAsLead.sessionPrompt);
    expect(systemText(ctxOff.system)).not.toContain(CHANNEL_LEAD_PROMPT);
  });

  test("Jev strategy asks needs_coordination only when channel has a lead and parses it", async () => {
    let seenQuestions: Record<string, unknown> = {};
    const strategy = createJevRouterStrategy({
      key: "test-key",
      recordUsage: async () => {},
      fetch: (async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as { questions: Record<string, unknown> };
        seenQuestions = body.questions;
        return Response.json({
          model: "jev-latest",
          answers: {
            needs_agent: { noul: 0.9 },
            needs_coordination: { noul: 0.88 },
            for_everyone: { noul: 0.1 },
            agent_0: { noul: 0.6 },
            agent_1: { noul: 0.6 },
          },
        });
      }) as unknown as typeof fetch,
    });
    const baseInput = {
      orgId: f.org.id,
      channel: { id: f.general.id, name: "general", topic: "" },
      message: { id: "m1", author: "Ana", body: "organiza isso com o time" },
      thread: [],
      candidates: [
        { agentId: "a1", handle: "clara", name: "Clara", role: "Copy", about: "Textos" },
        { agentId: "a2", handle: "diego", name: "Diego", role: "Design", about: "Artes" },
      ],
      authorUserId: f.owner.id,
    };
    await strategy.decide({ ...baseInput, hasChannelLead: false });
    expect(seenQuestions.needs_coordination).toBeUndefined();

    const out = await strategy.decide({ ...baseInput, hasChannelLead: true });
    expect(seenQuestions.needs_coordination).toBeDefined();
    expect(out.needsCoordination).toBe(0.88);
  });

  test("channelLeadModeOf caches per org and setChannelLeadMode invalidates the matching key", async () => {
    enableCaches(true);
    const dougId = await getDougId();
    const ch = await createChannel(f.db, f.owner.id, f.org.id, { name: "cache-lead", visibility: "public" });
    await addChannelMember(f.db, f.owner.id, f.org.id, ch.id, { agentId: dougId });
    await addChannelMember(f.db, f.owner.id, f.org.id, ch.id, { agentId: f.agent.id });

    // Cached as 'off' on first read.
    expect(await channelLeadModeOf(f.db, f.org.id)).toBe("off");
    expect(await resolveChannelLead(f.db, { orgId: f.org.id, channelId: ch.id, authorUserId: f.owner.id })).toBeNull();

    // Switching mode invalidates `${orgId}:channel-lead` immediately.
    await setChannelLeadMode(f.db, f.owner.id, f.org.id, "doug_default");
    expect(await channelLeadModeOf(f.db, f.org.id)).toBe("doug_default");
    const lead = await resolveChannelLead(f.db, { orgId: f.org.id, channelId: ch.id, authorUserId: f.owner.id });
    expect(lead).toBe(dougId);

    // Switching back to 'off' drops the cached mode immediately as well.
    await setChannelLeadMode(f.db, f.owner.id, f.org.id, "off");
    expect(await channelLeadModeOf(f.db, f.org.id)).toBe("off");
    expect(await resolveChannelLead(f.db, { orgId: f.org.id, channelId: ch.id, authorUserId: f.owner.id })).toBeNull();
  });
});
