import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { userTopic } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  ASK_PERSON_TOOL,
  addRunStep,
  answerTabCall,
  type BrowserLink,
  type BrowserReply,
  contactForPlan,
  createAskUserToolSource,
  createBrowserHandoffToolSource,
  createBrowserToolSource,
  createPersonBrowserToolSource,
  createToolGateway,
  createVaultItem,
  createVaultToolSource,
  createWebTaskToolSource,
  ensureRightHand,
  grantScopes,
  insertMessage,
  type Judge,
  type MachineCaller,
  type MachineStatus,
  openPersonAgentDm,
  RIGHT_HAND,
  setTabLink,
  type ToolContext,
  toolDenyScope,
  VAULT_CONTACT_HINT,
  type VaultAccess,
  type VaultContactFields,
  type VaultRun,
  type WebTaskDeps,
} from "../src";
import { VAULT_LIST_TOOL } from "../src/tools/scopes";
import { pairMachine } from "./machine-fixtures";
import { runAskedBy, type VaultFixture, vaultSetup } from "./vault-fixtures";

/**
 * Vault contacts filled into forms before anyone is asked (ADR 0144 §12): the agent's browser, the person's own and
 * the Doug's `web_task`; who may use which contact; and the question held once until the Vault was looked at.
 */

setDefaultTimeout(30_000);

let v: VaultFixture;
afterEach(async () => {
  const current = v;
  v = undefined as unknown as VaultFixture;
  await current?.f.close();
});

const CONTACT: VaultContactFields = {
  fullName: "Ana Souza",
  email: "ana@acme.example",
  postalCode: "13010-000",
  country: "Brasil",
};

const noJudge: Judge = { name: "none", ask: () => Promise.reject(new Error("no judge in this test")) };

/** A sign-up form on one page, which keeps what is written in it. */
function fakeForm() {
  const values: Record<string, string> = { e1: "", e2: "", e3: "", e4: "", e5: "Argentina", e8: "" };
  const field = (role: string, label: string, ref: string) =>
    `- ${role} "${label}" [ref=${ref}]${values[ref] ? `: ${values[ref]}` : ""}`;
  const snapshot = () =>
    [
      field("textbox", "Nome completo", "e1"),
      field("textbox", "E-mail", "e2"),
      field("textbox", "Telefone", "e3"),
      field("textbox", "CEP", "e4"),
      field("combobox", "País", "e5"),
      '  - option "Argentina" [ref=e6]',
      '  - option "Brazil" [ref=e7]',
      field("textbox", "Senha", "e8"),
      '- button "Pagar" [ref=e9]',
    ].join("\n");
  const url = "https://shop.example/signup";
  const commands: string[] = [];
  const act = (command: string, args: string[]) => {
    commands.push([command, ...args].join(" "));
    const ref = args[0]?.replace(/^@/, "") ?? "";
    if (command === "fill" || command === "select") values[ref] = args[1] ?? "";
    return command === "snapshot" ? { snapshot: snapshot(), origin: url, refs: {} } : {};
  };
  /** What was done to the page, without the settling and the looks. */
  const done = () => commands.filter((c) => !/^(snapshot|eval|wait|get)\b/.test(c));
  return { values, snapshot, url, act, done };
}

/** The tool call context of a run. */
async function contextOf(run: VaultRun): Promise<ToolContext> {
  const [row] = await v.f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.runId));
  if (!row) throw new Error("no run");
  await v.f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.runId));
  return {
    db: v.f.db,
    ...run,
    channelId: row.channelId,
    threadRootId: row.threadRootId,
    triggerMessageId: row.triggerMessageId,
  };
}

const run = async (userId: string, agentId = v.dev.id) => contextOf(await runAskedBy(v, agentId, userId));

const team = (access: Partial<VaultAccess> = {}): VaultAccess => ({
  everyone: true,
  roleIds: [],
  userIds: [],
  allAgents: true,
  agentIds: [],
  ...access,
});

const saveContact = (
  userId: string,
  title: string,
  scope: "personal" | "team",
  contact: VaultContactFields = CONTACT,
  access?: VaultAccess,
) =>
  createVaultItem(v.deps, userId, v.f.org.id, {
    kind: "contact",
    scope,
    title,
    contact,
    ...(access ? { access } : {}),
  });

const uses = (runId: string) => v.f.db.select().from(schema.vaultUses).where(eq(schema.vaultUses.runId, runId));

/** A machine that serves the browser, showing one fake form. */
async function computer(form: ReturnType<typeof fakeForm>) {
  const paired = await pairMachine({ db: v.f.db, pubsub: v.f.pubsub }, v.f.owner.id, v.f.org.id, { name: "MacBook" });
  await v.f.db.update(schema.agents).set({ machineId: paired.machineId }).where(eq(schema.agents.id, v.dev.id));
  await grantScopes(v.f.db, v.f.org.id, v.dev.id, [
    { connectionId: null, scope: "browser:use" },
    { connectionId: null, scope: "vault:read" },
  ]);
  const hub: MachineCaller = {
    async status(id): Promise<MachineStatus | null> {
      if (id !== paired.machineId) return null;
      return {
        id,
        orgId: v.f.org.id,
        name: "MacBook",
        online: true,
        execAllowed: true,
        os: "linux",
        protocol: 12,
        executors: { browser: { available: true, version: "0.39.1" } },
        paused: null,
        access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true } },
      };
    },
    async call(_id, request) {
      const r = request as { op: string; command?: string; args?: string[] };
      return { success: true, data: r.op === "browser.act" ? form.act(r.command ?? "", r.args ?? []) : {} } as never;
    },
  };
  return hub;
}

const gatewayOf = (sources: Parameters<typeof createToolGateway>[0]["sources"]) => {
  const gateway = createToolGateway({ sources });
  return async (ctx: ToolContext, name: string, input: Record<string, unknown>) =>
    gateway.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
};

const output = (r: Awaited<ReturnType<ReturnType<typeof gatewayOf>>>) => {
  if (r.type !== "result") throw new Error(`not a result: ${JSON.stringify(r)}`);
  return r.output;
};

test("browser_do fill_contact writes what the Vault holds, says what is missing and records the use", async () => {
  v = await vaultSetup();
  const form = fakeForm();
  const hub = await computer(form);
  const contact = await saveContact(v.ana.id, "Ana's details", "personal");
  const call = gatewayOf([createBrowserToolSource({ machines: { hub }, vault: v.deps })]);
  const ctx = await run(v.ana.id);

  const out = output(
    await call(ctx, "browser_do", {
      steps: [
        { do: "open", url: form.url },
        { do: "fill_contact", contact: contact.id },
      ],
    }),
  );
  expect(out.isError).toBeUndefined();
  expect(form.done()).toEqual([
    `open ${form.url}`,
    "select @e5 Brazil",
    "fill @e4 13010-000",
    "fill @e1 Ana Souza",
    "fill @e2 ana@acme.example",
  ]);
  // Never the password, never the button.
  expect(form.values.e8).toBe("");
  const said = out.content.split("<page_content")[0] as string;
  expect(said).toContain(
    "Filled from the Vault: name (textbox e1), email (textbox e2), postal code (CEP) (textbox e4), country (combobox e5).",
  );
  expect(said).toContain("this Vault contact holds nothing for phone (textbox e3)");
  expect(said).not.toContain("ana@acme.example");
  // Neither the trail on the message nor the result's data carries a value.
  expect(JSON.stringify(out.data)).not.toContain("ana@acme.example");

  expect(await uses(ctx.runId)).toMatchObject([
    { itemId: contact.id, action: "fill", onBehalfOfUserId: v.ana.id, origin: "https://shop.example" },
  ]);
  const [audit] = await v.f.db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, v.f.org.id), eq(schema.auditLog.action, "vault.item_used")));
  expect(audit?.details).toMatchObject({ kind: "contact", use: "fill", origin: "https://shop.example" });
  expect(JSON.stringify(audit?.details)).not.toContain("ana@acme.example");

  // Someone else's run: the same words as for a contact that doesn't exist, and nothing runs.
  const before = form.done().length;
  const other = await run(v.bruno.id);
  const refused = output(
    await call(other, "browser_do", {
      steps: [
        { do: "open", url: form.url },
        { do: "fill_contact", contact: contact.id },
      ],
    }),
  );
  expect(refused.isError).toBe(true);
  expect(refused.content).toStartWith("No Vault contact like that is shared with you");
  expect(form.done()).toHaveLength(before);
  expect(await uses(other.runId)).toEqual([]);
});

test("who may fill which contact: its owner, a team audience, the agents it is shared with, and See the Vault", async () => {
  v = await vaultSetup();
  const personal = await saveContact(v.ana.id, "Ana's details", "personal");
  const support = await saveContact(v.ana.id, "Support desk", "team", CONTACT, {
    ...team({ everyone: false, roleIds: [v.supportRoleId] }),
  });
  const devOnly = await saveContact(
    v.ana.id,
    "Billing",
    "team",
    CONTACT,
    team({ allAgents: false, agentIds: [v.dev.id] }),
  );
  const may = async (ctx: ToolContext, id: string) => typeof (await contactForPlan(v.deps, ctx, id)) !== "string";
  for (const agent of [v.dev.id, v.infra.id]) {
    await grantScopes(v.f.db, v.f.org.id, agent, [{ connectionId: null, scope: "vault:read" }]);
  }

  const ana = await run(v.ana.id);
  const bruno = await run(v.bruno.id);
  const dora = await run(v.dora.id);
  // Carla manages credentials: still not her colleague's own, nor a team contact outside its audience.
  const carla = await run(v.carla.id);
  expect(await may(ana, personal.id)).toBe(true);
  expect(await may(bruno, personal.id)).toBe(false);
  expect(await may(carla, personal.id)).toBe(false);
  expect(await may(bruno, support.id)).toBe(true);
  expect(await may(dora, support.id)).toBe(false);
  expect(await may(carla, support.id)).toBe(false);
  expect(await may(dora, devOnly.id)).toBe(true);
  expect(await may(await run(v.dora.id, v.infra.id), devOnly.id)).toBe(false);

  await grantScopes(v.f.db, v.f.org.id, v.dev.id, [{ connectionId: null, scope: toolDenyScope("vault_list") }]);
  expect(await contactForPlan(v.deps, await run(v.ana.id), personal.id)).toContain('"See the Vault" is off');
});

/** The Doug and a run of it on what Ana wrote, in her own DM with it or in a channel. */
async function dougRuns() {
  await ensureRightHand(v.f.db, v.f.org.id);
  const [doug] = await v.f.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, v.f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
  if (!doug) throw new Error("no right hand");
  const runIn = async (channelId: string) => {
    const trigger = await insertMessage(v.f.db, {
      orgId: v.f.org.id,
      channelId,
      author: { type: "person", userId: v.ana.id },
      body: "sign me up",
    });
    const [row] = await v.f.db
      .insert(schema.agentRuns)
      .values({
        orgId: v.f.org.id,
        agentId: doug.id,
        channelId,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        trigger: "mention",
        hop: 1,
        status: "running",
      })
      .returning();
    if (!row) throw new Error("no run");
    return contextOf({ orgId: v.f.org.id, agentId: doug.id, runId: row.id });
  };
  const dm = await openPersonAgentDm(v.f.db, v.f.org.id, v.ana.id, doug.id);
  return { doug, inDm: () => runIn(dm.id), inChannel: () => runIn(v.f.general.id) };
}

test("the right hand fills a person's own contact only in their DM with it", async () => {
  v = await vaultSetup();
  const personal = await saveContact(v.ana.id, "Ana's details", "personal");
  const shared = await saveContact(v.ana.id, "Front desk", "team", CONTACT, team());
  const d = await dougRuns();
  const dm = await d.inDm();
  const channel = await d.inChannel();
  expect(typeof (await contactForPlan(v.deps, dm, personal.id))).toBe("object");
  expect(await contactForPlan(v.deps, channel, personal.id)).toContain("No Vault contact like that");
  expect(typeof (await contactForPlan(v.deps, channel, shared.id))).toBe("object");
});

/** A navigator that answers `turns` in order, and what it was told. */
function fakeNavigator(turns: string[]) {
  const calls: { system: string; prompt: string }[] = [];
  const gateway = {
    async navigatorReady() {
      return true;
    },
    async stream(call: { system: string; messages: { content: unknown }[] }) {
      calls.push({ system: call.system, prompt: String(call.messages[0]?.content) });
      const next = turns.shift();
      if (next === undefined) throw new Error("no more turns");
      return { text: next };
    },
  } as unknown as WebTaskDeps["gateway"];
  return { gateway, calls };
}

function linkOf(form: ReturnType<typeof fakeForm>): BrowserLink {
  const act = async (c: { command: string; args: string[] }): Promise<BrowserReply> => ({
    ok: true,
    data: form.act(c.command, c.args),
  });
  return {
    act,
    async batch(list) {
      const out: BrowserReply[] = [];
      for (const c of list) out.push(await act(c));
      return out;
    },
    capture: async () => null,
  };
}

test("web_task fills from the contact the Doug names, never from one the navigator picks, and reports the gap", async () => {
  v = await vaultSetup();
  const mine = await saveContact(v.ana.id, "Ana's details", "personal");
  const brunos = await saveContact(v.bruno.id, "Bruno's details", "personal", { fullName: "Bruno Lima" });
  const d = await dougRuns();
  const form = fakeForm();
  const nav = fakeNavigator([
    `{"steps":[{"do":"open","url":"${form.url}"},{"do":"fill_contact","contact":"${brunos.id}","fields":{"email":"e3"}}]}`,
    '{"done":"The form is filled, not sent."}',
  ]);
  const source = createWebTaskToolSource({
    gateway: nav.gateway,
    judge: noJudge,
    models: ["inception/mercury-2.5"],
    serverBrowser: { link: () => linkOf(form) },
    vault: v.deps,
  });
  const dm = await d.inDm();
  const [tool] = await source.tools(dm);
  const out = await tool?.execute({ task: "Fill the sign-up form", contact: mine.id }, dm);
  expect(out?.isError).toBeUndefined();
  expect(form.values).toMatchObject({ e1: "Ana Souza", e2: "ana@acme.example", e3: "", e5: "Brazil", e8: "" });
  expect(out?.content).toContain("From the Vault contact: filled name, email, postal code (CEP), country.");
  expect(out?.content).toContain("Missing in it, and asked by the form: phone. Ask the person only for these.");
  // The navigator is told it may fill, never what the contact holds.
  expect(nav.calls[0]?.system).toContain('{"do":"fill_contact"}');
  expect(`${nav.calls[0]?.system}${nav.calls[0]?.prompt}`).not.toContain("ana@acme.example");
  expect(await uses(dm.runId)).toMatchObject([{ itemId: mine.id, action: "fill", onBehalfOfUserId: v.ana.id }]);

  // Another person's contact is refused before anything opens; so is Ana's own where others read.
  for (const [ctx, id] of [
    [await d.inDm(), brunos.id],
    [await d.inChannel(), mine.id],
  ] as const) {
    const [t] = await source.tools(ctx);
    const no = await t?.execute({ task: "Fill the form", contact: id }, ctx);
    expect(no).toMatchObject({ isError: true });
    expect(no?.content).toContain("No Vault contact like that");
  }
});

test("web_task without a contact never lets the navigator fill one, and says contacts exist when it gets stuck", async () => {
  v = await vaultSetup();
  await saveContact(v.ana.id, "Ana's details", "personal");
  const d = await dougRuns();
  const form = fakeForm();
  const nav = fakeNavigator([
    `{"steps":[{"do":"open","url":"${form.url}"},{"do":"fill_contact"}]}`,
    '{"stuck":"the form asks for a name"}',
  ]);
  const source = createWebTaskToolSource({
    gateway: nav.gateway,
    judge: noJudge,
    models: ["inception/mercury-2.5"],
    serverBrowser: { link: () => linkOf(form) },
    vault: v.deps,
  });
  const dm = await d.inDm();
  const [tool] = await source.tools(dm);
  const out = await tool?.execute({ task: "Fill the sign-up form" }, dm);
  expect(form.values.e1).toBe("");
  expect(nav.calls[0]?.system).not.toContain("fill_contact");
  expect(out?.content).toContain('Look with vault_list (kind: "contact") and run web_task again with `contact`.');
});

test("the person's own browser takes fill_contact too", async () => {
  v = await vaultSetup();
  const contact = await saveContact(v.ana.id, "Ana's details", "personal");
  await grantScopes(v.f.db, v.f.org.id, v.dev.id, [
    { connectionId: null, scope: "browser:use" },
    { connectionId: null, scope: "vault:read" },
  ]);
  const form = fakeForm();
  const off = v.f.pubsub.subscribe(userTopic(v.f.org.id, v.ana.id), (event) => {
    const e = event as unknown as { type: string; id: string; call?: { op: string; action?: Record<string, unknown> } };
    if (e.type !== "tab.call" || !e.call) return;
    const a = e.call.action as { kind: string; at?: { ref: string }; text?: string; value?: string } | undefined;
    if (a?.at) form.act(a.kind, [a.at.ref, a.text ?? a.value ?? ""]);
    void answerTabCall(
      { db: v.f.db, pubsub: v.f.pubsub },
      {
        orgId: v.f.org.id,
        userId: v.ana.id,
        id: e.id,
        reply: { ok: true, look: { snapshot: form.snapshot(), url: form.url, title: "Sign up" } },
      },
    );
  });
  await setTabLink(v.f.db, {
    orgId: v.f.org.id,
    userId: v.ana.id,
    link: { linkId: "l1", allowed: true, mode: "auto" },
  });
  const source = createPersonBrowserToolSource({ pubsub: v.f.pubsub, vault: v.deps });
  const ctx = await run(v.ana.id);
  const tool = (await source.tools(ctx)).find((t) => t.name === "person_browser_do");
  const out = await tool?.execute({ steps: [{ do: "fill_contact", contact: contact.id }] }, ctx);
  off();
  expect(out?.isError).toBeUndefined();
  expect(form.values).toMatchObject({ e1: "Ana Souza", e2: "ana@acme.example", e3: "", e5: "Brazil", e8: "" });
  expect(out?.content).toContain("this Vault contact holds nothing for phone (textbox e3)");
  expect(await uses(ctx.runId)).toMatchObject([{ itemId: contact.id, action: "fill" }]);
});

const ASK = { why: "I need this to fill in the sign-up form for you.", question: "Qual é o seu telefone?" };

test("ask_user for contact details is held once while the Vault wasn't looked at, then asked", async () => {
  v = await vaultSetup();
  await saveContact(v.ana.id, "Ana's details", "personal");
  await grantScopes(v.f.db, v.f.org.id, v.dev.id, [{ connectionId: null, scope: "vault:read" }]);
  const call = gatewayOf([createAskUserToolSource({ vault: v.deps }), createVaultToolSource(v.deps)]);

  const ctx = await run(v.ana.id);
  // A choice, a code or a preference goes through at once, and doesn't use up the one hint.
  for (const input of [
    { ...ASK, question: "Qual é o seu telefone?", choices: ["O fixo", "O celular"] },
    { ...ASK, question: "Qual o código que chegou no seu telefone?" },
    { ...ASK, question: "Qual ambiente devo usar?" },
  ]) {
    expect((await call(await run(v.ana.id), "ask_user", input)).type).toBe("question");
  }
  const held = output(await call(ctx, "ask_user", ASK));
  expect(held.content).toBe(VAULT_CONTACT_HINT);
  // The hint names the list tool by its own name (written out in contact-ask.ts, outside the import cycle).
  expect(VAULT_CONTACT_HINT).toContain(`Call ${VAULT_LIST_TOOL} (`);
  expect(held.isError).toBeUndefined();
  // Nothing was read of any contact for the hint.
  expect(await uses(ctx.runId)).toEqual([]);
  expect((await call(ctx, "ask_user", ASK)).type).toBe("question");

  // Looked first: no friction at all.
  const looked = await run(v.ana.id);
  output(await call(looked, "vault_list", { kind: "contact" }));
  expect((await call(looked, "ask_user", ASK)).type).toBe("question");
  // Even a look that listed nothing of contacts counts.
  const logins = await run(v.ana.id);
  await addRunStep(v.f.db, { id: logins.runId, orgId: v.f.org.id }, "tool_call", { name: "vault_list" });
  expect((await call(logins, "ask_user", ASK)).type).toBe("question");

  // Nobody's contact for this person, or no "See the Vault": asked at once.
  expect((await call(await run(v.bruno.id), "ask_user", ASK)).type).toBe("question");
  await grantScopes(v.f.db, v.f.org.id, v.dev.id, [{ connectionId: null, scope: toolDenyScope("vault_list") }]);
  expect((await call(await run(v.ana.id), "ask_user", ASK)).type).toBe("question");
});

test("browser_ask_person for contact details is held once the same way; a sign-in never is", async () => {
  v = await vaultSetup();
  await saveContact(v.ana.id, "Ana's details", "personal");
  const form = fakeForm();
  const hub = await computer(form);
  const call = gatewayOf([createBrowserHandoffToolSource({ machines: { hub }, vault: v.deps })]);
  const fill = { instructions: "Preencha seu nome completo e telefone no formulário" };

  const signIn = await run(v.ana.id);
  const first = output(await call(signIn, ASK_PERSON_TOOL, { instructions: "Sign in with your email and password" }));
  expect(first.data?.handoffId).toBeString();
  await v.f.db.delete(schema.browserHandoffs);

  const ctx = await run(v.ana.id);
  expect(output(await call(ctx, ASK_PERSON_TOOL, fill)).content).toBe(VAULT_CONTACT_HINT);
  // Asked again, it goes on to the person: the run waits on the handoff.
  const second = output(await call(ctx, ASK_PERSON_TOOL, fill));
  expect(second.data?.handoffId).toBeString();
});
