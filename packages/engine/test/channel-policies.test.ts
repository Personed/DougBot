import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import { systemText } from "@talos/providers";
import {
  addChannelMember,
  agentSearchChannels,
  archiveAgent,
  buildRunContext,
  channelBrowserRuleLine,
  channelBrowserVerdict,
  createAgent,
  createChannel,
  createContextToolSource,
  createWebTaskToolSource,
  ISOLATED_MEMORY_RULE,
  isChannelIsolated,
  postPersonMessage,
  removeChannelMember,
  retrieveForRun,
  rulesForPerson,
  rulesForRun,
  type ToolContext,
  twinReachOf,
} from "../src";
import { createFakeJudge } from "../src/judge";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;

beforeEach(async () => {
  f = await setup({ rightHand: true });
});

afterEach(() => f.close());

async function toolCtxFor(channelId: string, agentId: string, body: string): Promise<ToolContext> {
  const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, channelId, { body });
  const [existing] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.triggerMessageId, msg.id), eq(schema.agentRuns.agentId, agentId)));
  const run =
    existing ??
    (
      await f.db
        .insert(schema.agentRuns)
        .values({
          orgId: f.org.id,
          agentId,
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
  return {
    db: f.db,
    orgId: f.org.id,
    agentId,
    runId: run.id,
    channelId,
    threadRootId: msg.id,
    triggerMessageId: msg.id,
  };
}

describe("isolated channel memory (doug-0097 §4)", () => {
  test("remember forces channelIds and reach=here, blocks leaking to other channels/twins, and refuses editing external memory", async () => {
    const clientCh = await createChannel(f.db, f.owner.id, f.org.id, {
      name: "cliente-alfa",
      visibility: "public",
    });
    await addChannelMember(f.db, f.owner.id, f.org.id, clientCh.id, { agentId: f.agent.id });
    await f.db
      .update(schema.channels)
      .set({ isolated: true })
      .where(and(eq(schema.channels.orgId, f.org.id), eq(schema.channels.id, clientCh.id)));

    expect(await isChannelIsolated(f.db, f.org.id, clientCh.id)).toBe(true);
    expect(await isChannelIsolated(f.db, f.org.id, f.general.id)).toBe(false);

    const ctxSource = createContextToolSource(f.jobDeps.context);
    const generalCtx = await toolCtxFor(f.general.id, f.agent.id, "@dev lembra pra tudo que o deploy usa blue-green");
    const generalTools = await ctxSource.tools(generalCtx);
    const remember = generalTools.find((t) => t.name === "remember");
    const updateMemory = generalTools.find((t) => t.name === "update_memory");
    const forget = generalTools.find((t) => t.name === "forget");
    if (!remember || !updateMemory || !forget) throw new Error("missing memory tools");

    // Save a global memory outside the isolated channel.
    const globalRes = await remember.execute(
      {
        kind: "fact",
        title: "Deploy usa blue-green",
        content: "O deploy usa estrategia blue-green.",
        everywhere: true,
      },
      generalCtx,
    );
    expect(globalRes.isError).toBeFalsy();
    const [globalItem] = await f.db
      .select()
      .from(schema.contextItems)
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.title, "Deploy usa blue-green")));
    expect(globalItem).toBeDefined();
    expect(globalItem?.channelIds).toEqual([]);

    // Inside the isolated channel, saving with everywhere:true still pins channelIds=[clientCh.id] and reach='here'.
    const isoCtx = await toolCtxFor(
      clientCh.id,
      f.agent.id,
      "@dev guarda em todo lugar que o cliente Alfa usa senha rotativa no ERP",
    );
    const isoRes = await remember.execute(
      {
        kind: "fact",
        title: "Cliente Alfa ERP",
        content: "Cliente Alfa usa senha rotativa no ERP.",
        everywhere: true,
        reach: "all_workspaces",
      },
      isoCtx,
    );
    expect(isoRes.isError).toBeFalsy();
    const [isoItem] = await f.db
      .select()
      .from(schema.contextItems)
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.title, "Cliente Alfa ERP")));
    expect(isoItem).toBeDefined();
    expect(isoItem?.channelIds).toEqual([clientCh.id]);
    expect(isoItem?.reach).toBe("here");
    // Never travels to agent_twins.
    expect(isoItem ? twinReachOf(isoItem) : "missing").toBeNull();

    // Even a rule saved inside the isolated channel stays scoped to it and never leaks via rulesForRun.
    const ruleRes = await remember.execute(
      { kind: "rule", title: "Regra Alfa", content: "Sempre usar tom formal com o cliente Alfa.", everywhere: true },
      isoCtx,
    );
    expect(ruleRes.isError).toBeFalsy();
    const [isoRule] = await f.db
      .select()
      .from(schema.contextItems)
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.title, "Regra Alfa")));
    expect(isoRule?.channelIds).toEqual([clientCh.id]);
    expect(isoRule?.reach).toBe("here");

    // Another channel's search and retrieval exclude the isolated channel even though it is public.
    const searchableFromGeneral = await agentSearchChannels(f.db, f.org.id, f.agent.id, f.general.id);
    expect(searchableFromGeneral).not.toContain(clientCh.id);
    const retrievedInGeneral = await retrieveForRun(f.jobDeps.context, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      text: "cliente Alfa ERP senha rotativa",
      withOwn: true,
    });
    expect(retrievedInGeneral.text).not.toContain("Cliente Alfa");

    // Rules for a run in #general do not include the isolated channel's rule, while runs in #cliente-alfa do.
    // Omitting channelId in rulesForPerson also keeps the channel-restricted rule out.
    const [generalRun] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, generalCtx.runId));
    const [isoRun] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, isoCtx.runId));
    if (!generalRun || !isoRun) throw new Error("missing runs");
    expect((await rulesForRun(f.db, generalRun, f.agent)).text).not.toContain("tom formal com o cliente Alfa");
    expect((await rulesForRun(f.db, isoRun, f.agent)).text).toContain("tom formal com o cliente Alfa");
    expect(
      (
        await rulesForPerson(f.db, {
          orgId: f.org.id,
          agentId: f.agent.id,
          ownerUserId: f.agent.ownerUserId,
          personId: f.owner.id,
        })
      ).map((r) => r.content),
    ).not.toContain("Sempre usar tom formal com o cliente Alfa.");
    expect(
      (
        await rulesForPerson(f.db, {
          orgId: f.org.id,
          agentId: f.agent.id,
          ownerUserId: f.agent.ownerUserId,
          personId: f.owner.id,
          channelId: clientCh.id,
        })
      ).map((r) => r.content),
    ).toContain("Sempre usar tom formal com o cliente Alfa.");

    // One-way flow: global memory still flows INTO the isolated channel.
    const retrievedInIso = await retrieveForRun(f.jobDeps.context, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: clientCh.id,
      text: "deploy blue-green",
      withOwn: true,
    });
    expect(retrievedInIso.text).toContain("blue-green");

    // Editing or forgetting a global memory from inside an isolated channel is refused.
    if (!globalItem || !isoItem) throw new Error("missing items");
    const editExternal = await updateMemory.execute({ item_id: globalItem.id, content: "alterado" }, isoCtx);
    expect(editExternal.isError).toBe(true);
    expect(editExternal.content).toContain("isolated");
    const forgetExternal = await forget.execute({ item_id: globalItem.id }, isoCtx);
    expect(forgetExternal.isError).toBe(true);
    expect(forgetExternal.content).toContain("isolated");

    // Editing an item created inside the isolated channel succeeds and stays pinned there.
    const editLocal = await updateMemory.execute(
      { item_id: isoItem.id, content: "Cliente Alfa usa SSO com Okta." },
      isoCtx,
    );
    expect(editLocal.isError).toBeFalsy();
  });
});

describe("per-channel browser policy (doug-0097 §4)", () => {
  test("enforces members/agent/none in verdict and web_task, and fails closed on member removal or archive", async () => {
    const clara = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Clara", handle: "clara", role: "Pesquisa", instructions: "Pesquise." },
      { model: "claude-sonnet-5-5" },
    );
    const ch = await createChannel(f.db, f.owner.id, f.org.id, { name: "pesquisa", visibility: "public" });
    await addChannelMember(f.db, f.owner.id, f.org.id, ch.id, { agentId: f.agent.id });
    await addChannelMember(f.db, f.owner.id, f.org.id, ch.id, { agentId: clara.id });

    // Default: members -> allowed for everyone.
    expect(await channelBrowserVerdict(f.db, f.org.id, ch.id, f.agent.id)).toEqual({ allowed: true });

    // Restrict browser to @clara.
    await f.db
      .update(schema.channels)
      .set({ browserMode: "agent", browserAgentId: clara.id })
      .where(eq(schema.channels.id, ch.id));

    expect(await channelBrowserVerdict(f.db, f.org.id, ch.id, clara.id)).toEqual({ allowed: true });
    const denied = await channelBrowserVerdict(f.db, f.org.id, ch.id, f.agent.id);
    expect(denied.allowed).toBe(false);
    if (!denied.allowed) {
      expect(denied.reason).toBe("other_agent");
      expect(denied.text).toContain("@clara");
      expect(denied.text).toContain("tell_agent");
    }

    // web_task also enforces the channel browser rule (prevents bypassing via server browser).
    const [rightHand] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, "right_hand")));
    if (!rightHand) throw new Error("missing right hand");
    let browserOpened = false;
    const webTaskSource = createWebTaskToolSource({
      gateway: {
        stream: f.jobDeps.gateway.stream,
        navigatorReady: async () => true,
      },
      judge: createFakeJudge(),
      models: ["mercury"],
      serverBrowser: {
        link: () => {
          browserOpened = true;
          throw new Error("should never open browser when channel policy denies");
        },
      },
    });
    const dougCtx = await toolCtxFor(ch.id, rightHand.id, "@doug abre o site");
    const tools = await webTaskSource.tools(dougCtx);
    const webTask = tools.find((t) => t.name === "web_task");
    if (!webTask) throw new Error("missing web_task");
    const webRes = await webTask.execute({ task: "Check homepage", url: "https://example.com" }, dougCtx);
    expect(webRes.isError).toBe(true);
    expect(webRes.content).toContain("@clara");
    expect(browserOpened).toBe(false);

    // Fail-closed: removing @clara from the channel atomically sets browserMode='none' and browserAgentId=null.
    await removeChannelMember(f.db, f.owner.id, f.org.id, ch.id, { agentId: clara.id });
    const [afterRemove] = await f.db.select().from(schema.channels).where(eq(schema.channels.id, ch.id));
    expect(afterRemove?.browserMode).toBe("none");
    expect(afterRemove?.browserAgentId).toBeNull();
    const afterVerdict = await channelBrowserVerdict(f.db, f.org.id, ch.id, f.agent.id);
    expect(afterVerdict.allowed).toBe(false);
    if (!afterVerdict.allowed) expect(afterVerdict.reason).toBe("none");

    // Re-add @clara, designate her again, then archive her -> also fails closed to 'none'.
    await addChannelMember(f.db, f.owner.id, f.org.id, ch.id, { agentId: clara.id });
    await f.db
      .update(schema.channels)
      .set({ browserMode: "agent", browserAgentId: clara.id })
      .where(eq(schema.channels.id, ch.id));
    await archiveAgent(f.db, f.owner.id, f.org.id, clara.id);
    const [afterArchive] = await f.db.select().from(schema.channels).where(eq(schema.channels.id, ch.id));
    expect(afterArchive?.browserMode).toBe("none");
    expect(afterArchive?.browserAgentId).toBeNull();
  });

  test("isolated and browser rules live in per-turn blocks and never mutate cached sessionPrompt", async () => {
    const ch = await createChannel(f.db, f.owner.id, f.org.id, { name: "cliente-beta", visibility: "public" });
    await addChannelMember(f.db, f.owner.id, f.org.id, ch.id, { agentId: f.agent.id });
    const ctx1 = await toolCtxFor(ch.id, f.agent.id, "@dev oi");
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, ctx1.runId));
    if (!run) throw new Error("no run");

    const before = await buildRunContext(f.db, run, f.agent, { maxMessages: 20 });
    expect(systemText(before.system)).not.toContain(ISOLATED_MEMORY_RULE);

    await f.db
      .update(schema.channels)
      .set({ isolated: true, browserMode: "none" })
      .where(eq(schema.channels.id, ch.id));

    const after = await buildRunContext(f.db, run, f.agent, { maxMessages: 20 });
    // Stable session prompt prefix is byte-for-byte identical.
    expect(after.sessionPrompt).toEqual(before.sessionPrompt);
    // New rules appear in the per-turn "# Where you are" block.
    const whereBlock = after.system.find((b) => b.text.startsWith("# Where you are"));
    expect((whereBlock as { turn?: boolean } | undefined)?.turn).toBe(true);
    expect(whereBlock?.text).toContain(ISOLATED_MEMORY_RULE);
    const ruleLine = await channelBrowserRuleLine(f.db, f.org.id, ch.id, f.agent.id);
    expect(ruleLine).toBeTruthy();
    expect(whereBlock?.text).toContain(ruleLine ?? "");
  });
});
