import { afterEach, expect, test } from "bun:test";
import { createMemoryPubSub } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  createApprovalGrantToolSource,
  createChannel,
  DECIDE_APPROVALS_TOOL,
  GRANT_HOURS,
  grantScopes,
  insertMessage,
  type ToolContext,
  type ToolDefinition,
  type ToolSource,
} from "../src";
import { approvalsLine } from "../src/context";
import { addMember, type Fixture, setup } from "./fixtures";

/** docs/adr/doug-0162-approvals-in-words.md */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const WHY = "The client approved the week's posts: each one goes out as planned.";
const ran: string[] = [];

/** One of our own tools that asks before each call (a post that leaves the workspace). */
const POST: ToolDefinition = {
  name: "post_photo",
  description: "Posts one photo.",
  scope: "",
  sensitive: true,
  inputSchema: {
    type: "object",
    properties: { photo: { type: "string" } },
    required: ["photo"],
    additionalProperties: false,
  },
  execute: async (input) => {
    ran.push(String(input.photo));
    return { content: "posted" };
  },
};
const shop: ToolSource = { name: "posts", tools: async () => [POST] };

async function world() {
  ran.length = 0;
  f = await setup({ toolSources: [shop, createApprovalGrantToolSource({ pubsub: createMemoryPubSub() })] });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "*" }]);
}

/** A run of the agent answering `author`'s message in `channelId`. */
async function runOn(body: string, opts: { channelId?: string; author?: "owner" | "agent"; userId?: string } = {}) {
  const channelId = opts.channelId ?? f.general.id;
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author:
      opts.author === "agent"
        ? { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null }
        : { type: "person", userId: opts.userId ?? f.owner.id },
    body,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  if (!run) throw new Error("no run");
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId,
    threadRootId: run.threadRootId,
    triggerMessageId: run.triggerMessageId,
  };
  return ctx;
}

const call = async (ctx: ToolContext, name: string, input: Record<string, unknown>) => {
  if (!f.tools) throw new Error("no tools");
  return f.tools.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
};
const post = async (ctx: ToolContext, photo: string) => {
  const result = await call(ctx, POST.name, { photo, why: WHY });
  if (result.type === "approval") return "asked";
  if (result.type !== "result") return result.type;
  return result.output.isError ? result.output.content : "ran";
};
const decide = async (ctx: ToolContext, input: Record<string, unknown>) => {
  const result = await call(ctx, DECIDE_APPROVALS_TOOL, input);
  if (result.type !== "result") throw new Error(`decide_approvals: ${result.type}`);
  return result.output;
};
const statuses = async () =>
  (
    await f.db
      .select({ status: schema.approvals.status, title: schema.approvals.title })
      .from(schema.approvals)
      .where(eq(schema.approvals.orgId, f.org.id))
      .orderBy(schema.approvals.createdAt)
  ).map((a) => a.status);

test("the person's yes in words decides the cards waiting here, and with next_too the next ones run without a card", async () => {
  await world();
  const working = await runOn("posta as fotos da semana");
  expect(await post(working, "1.jpg")).toBe("asked");
  expect(await post(working, "2.jpg")).toBe("asked");

  const yes = await runOn("Aprovado! Pode postar tudo. Não me pede para aprovar um por um.");
  const out = await decide(yes, { decision: "approve", next_too: true });
  expect(out.isError).toBeFalsy();
  expect(out.content).toContain("Approved 2 waiting approvals");
  expect(out.content).toContain(`for ${GRANT_HOURS} hours`);
  expect(await statuses()).toEqual(["approved", "approved"]);
  const [decided] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.orgId, f.org.id));
  expect(decided?.decidedByUserId).toBe(f.owner.id);

  // The rest of the batch here: no card, and the audit says whose yes it ran under.
  const next = await runOn("continua");
  expect(await post(next, "3.jpg")).toBe("ran");
  expect(await post(next, "4.jpg")).toBe("ran");
  expect(ran).toEqual(["3.jpg", "4.jpg"]);
  expect(await statuses()).toHaveLength(2);
  const audits = await f.db
    .select({ details: schema.auditLog.details })
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.action, "tool.call"), eq(schema.auditLog.targetId, POST.name)));
  expect(audits.some((a) => Array.isArray((a.details as Record<string, unknown>).approvalGrants))).toBe(true);

  // Another conversation still asks.
  const other = await createChannel(f.db, f.owner.id, f.org.id, { name: "outra", visibility: "public" });
  const elsewhere = await runOn("posta lá também", { channelId: other.id });
  expect(await post(elsewhere, "5.jpg")).toBe("asked");

  // An expired yes asks again.
  await f.db.update(schema.approvalGrants).set({ expiresAt: new Date(Date.now() - 1000) });
  expect(await post(await runOn("mais uma"), "6.jpg")).toBe("asked");
});

test("without next_too it decides the waiting cards only; a refusal says no to them", async () => {
  await world();
  const working = await runOn("posta");
  expect(await post(working, "1.jpg")).toBe("asked");
  const yes = await runOn("pode postar essa");
  expect((await decide(yes, { decision: "approve" })).content).toContain("Approved 1 waiting approval");
  expect(await post(await runOn("e a próxima"), "2.jpg")).toBe("asked");
  const no = await runOn("não, essa não");
  expect((await decide(no, { decision: "refuse", reason: "não" })).content).toContain("Refused 1");
  expect(await statuses()).toEqual(["approved", "refused"]);
});

test("only the person's own words count: a run another agent's message started decides nothing", async () => {
  await world();
  expect(await post(await runOn("posta"), "1.jpg")).toBe("asked");
  const relayed = await runOn("aprovado", { author: "agent" });
  const out = await decide(relayed, { decision: "approve", next_too: true });
  expect(out.isError).toBe(true);
  expect(out.data?.code).toBe("approvals.not_own_words");
  expect(await statuses()).toEqual(["pending"]);
  expect(await f.db.select().from(schema.approvalGrants)).toHaveLength(0);
});

test("a member who doesn't decide the agent's approvals decides nothing and grants nothing ahead", async () => {
  await world();
  const member = await addMember(f.db, f.org.id, "member");
  expect(await post(await runOn("posta"), "1.jpg")).toBe("asked");
  const theirs = await runOn("aprovado, vai", { userId: member.id });
  const out = await decide(theirs, { decision: "approve", next_too: true, tools: [POST.name] });
  expect(out.data?.code).toBe("approvals.not_theirs");
  expect(await statuses()).toEqual(["pending"]);
  expect(await f.db.select().from(schema.approvalGrants)).toHaveLength(0);
});

test("tools approves ahead by name, here only; a grant whose person doesn't decide the agent's approvals covers nothing", async () => {
  await world();
  const yes = await runOn("pode postar todas as fotos sem me perguntar");
  const out = await decide(yes, { decision: "approve", tools: [POST.name] });
  expect(out.content).toContain("run without asking");
  expect(await post(await runOn("vai"), "1.jpg")).toBe("ran");
  // The same yes, kept by someone who doesn't decide this agent's approvals (it was handed to them, or they lost the
  // role): read fresh on every call, it covers nothing.
  const member = await addMember(f.db, f.org.id, "member");
  await f.db.update(schema.approvalGrants).set({ grantedByUserId: member.id });
  expect(await post(await runOn("mais"), "2.jpg")).toBe("asked");
});

test("a card asked after the person's message is not decided by it", async () => {
  await world();
  const yes = await runOn("aprovado");
  expect(await post(await runOn("posta"), "1.jpg")).toBe("asked");
  const out = await decide(yes, { decision: "approve" });
  expect(out.content).toContain("No approval is waiting");
  expect(await statuses()).toEqual(["pending"]);
});

test("agents read that a yes in words is decided with decide_approvals, never asked again", () => {
  const line = approvalsLine("risky", false);
  expect(line).toContain("decide_approvals");
  expect(line).toContain("never ask them to press a card they already answered in words");
});
