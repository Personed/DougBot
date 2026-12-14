import { afterEach, expect, test } from "bun:test";
import { userTopic } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  answerTabCall,
  createPersonBrowserToolSource,
  grantScopes,
  setTabLink,
  type ToolContext,
  takeOpenedSession,
} from "../src";
import { proofOf } from "../src/run-proof";
import { runAskedBy, type VaultFixture, vaultSetup } from "./vault-fixtures";

/**
 * An agent opening sessions in new tabs (docs/adr/doug-0079-person-browser.md, addendum 2026-12-11): offered only in
 * a session the person typed in the panel and not one an agent opened, shown as a card that opens them on Abrir.
 */

let v: VaultFixture;
afterEach(async () => {
  const current = v;
  v = undefined as unknown as VaultFixture;
  await current?.f.close();
});

const LINK = "0b6f8f9e-1c1a-4f7e-9a39-6f2a3c1d0a01";

async function sessionRun(rootMeta: Record<string, unknown>): Promise<ToolContext> {
  const run = await runAskedBy(v, v.dev.id, v.ana.id);
  const [row] = await v.f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.runId));
  if (!row) throw new Error("no run");
  await v.f.db
    .update(schema.messages)
    .set({ meta: { fromBrowser: true, tabLink: LINK, ...rootMeta } })
    .where(and(eq(schema.messages.orgId, v.f.org.id), eq(schema.messages.id, row.triggerMessageId)));
  await grantScopes(v.f.db, v.f.org.id, v.dev.id, [{ connectionId: null, scope: "browser:use" }]);
  await setTabLink(v.f.db, {
    orgId: v.f.org.id,
    userId: v.ana.id,
    link: { linkId: LINK, allowed: true, mode: "auto" },
  });
  return {
    db: v.f.db,
    ...run,
    channelId: row.channelId,
    threadRootId: row.threadRootId,
    triggerMessageId: row.triggerMessageId,
  };
}

const toolIn = async (ctx: ToolContext) =>
  (await createPersonBrowserToolSource({ pubsub: v.f.pubsub }).tools(ctx)).find(
    (t) => t.name === "person_browser_open_sessions",
  );

test("offered in a panel session; the card's Abrir opens them, each with a token that names this agent", async () => {
  v = await vaultSetup();
  const ctx = await sessionRun({ panelSession: true });
  const tool = await toolIn(ctx);
  expect(tool).toBeDefined();
  const asked: { op: string; sessions?: { token: string; task: string; url?: string; agent: { id: string } }[] }[] = [];
  const off = v.f.pubsub.subscribe(userTopic(v.f.org.id, v.ana.id), (event) => {
    const e = event as unknown as { type: string; id: string; call?: (typeof asked)[number] };
    if (e.type !== "tab.call" || !e.call) return;
    asked.push(e.call);
    void answerTabCall(
      { db: v.f.db, pubsub: v.f.pubsub },
      { orgId: v.f.org.id, userId: v.ana.id, id: e.id, reply: { ok: true, opened: 2 } },
    );
  });
  const out = await tool?.execute(
    {
      sessions: [
        { task: "Testa o checkout em low", url: "https://shop.example/checkout" },
        { task: "Testa o checkout em max", url: "https://shop.example/checkout" },
      ],
    },
    ctx,
  );
  off();
  expect(out?.isError).toBeUndefined();
  expect(out?.content).toContain("Opened 2 new sessions");
  // What it delivered backs the reply that says so (proof on delivery, doug-0040).
  expect(proofOf([{ name: "person_browser_open_sessions", data: out?.data ?? null }])).toEqual([
    { kind: "action", label: "Dev: Testa o checkout em low" },
    { kind: "action", label: "Dev: Testa o checkout em max" },
  ]);
  const sessions = asked[0]?.sessions ?? [];
  expect(asked[0]?.op).toBe("open_sessions");
  expect(sessions.map((s) => s.task)).toEqual(["Testa o checkout em low", "Testa o checkout em max"]);
  expect(sessions[0]?.agent.id).toBe(v.dev.id);
  const taken = await takeOpenedSession(v.f.db, {
    orgId: v.f.org.id,
    userId: v.ana.id,
    token: sessions[0]?.token ?? "",
  });
  expect(taken).toEqual({ agentId: v.dev.id, runId: ctx.runId });
});

test("not offered in a session an agent opened, nor outside a panel session; a bad address is refused", async () => {
  v = await vaultSetup();
  expect(
    await toolIn(await sessionRun({ panelSession: true, openedBy: { agentId: "x", runId: "y" } })),
  ).toBeUndefined();
  await v.f.close();
  v = await vaultSetup();
  expect(await toolIn(await sessionRun({}))).toBeUndefined();
  await v.f.close();
  v = await vaultSetup();
  const ctx = await sessionRun({ panelSession: true });
  const out = await (await toolIn(ctx))?.execute({ sessions: [{ task: "x", url: "javascript:alert(1)" }] }, ctx);
  expect(out?.isError).toBe(true);
});

test("only the sessions the panel opened count, and the tokens of the rest are dropped", async () => {
  v = await vaultSetup();
  const ctx = await sessionRun({ panelSession: true });
  const tool = await toolIn(ctx);
  let tokens: string[] = [];
  const off = v.f.pubsub.subscribe(userTopic(v.f.org.id, v.ana.id), (event) => {
    const e = event as unknown as { type: string; id: string; call?: { sessions?: { token: string }[] } };
    if (e.type !== "tab.call" || !e.call) return;
    tokens = (e.call.sessions ?? []).map((s) => s.token);
    // Chrome refused the first tab; the second opened.
    void answerTabCall(
      { db: v.f.db, pubsub: v.f.pubsub },
      { orgId: v.f.org.id, userId: v.ana.id, id: e.id, reply: { ok: true, opened: 1, openedAt: [1] } },
    );
  });
  const out = await tool?.execute({ sessions: [{ task: "Testa em low" }, { task: "Testa em max" }] }, ctx);
  off();
  expect(out?.content).toContain("Opened 1 new session");
  expect(proofOf([{ name: "person_browser_open_sessions", data: out?.data ?? null }])).toEqual([
    { kind: "action", label: "Dev: Testa em max" },
  ]);
  const take = (token: string) => takeOpenedSession(v.f.db, { orgId: v.f.org.id, userId: v.ana.id, token });
  expect(await take(tokens[0] ?? "")).toBeNull();
  expect(await take(tokens[1] ?? "")).toEqual({ agentId: v.dev.id, runId: ctx.runId });
});

test("an archived agent, or one the person may not talk to, is no agent to open a session with", async () => {
  v = await vaultSetup();
  const ctx = await sessionRun({ panelSession: true });
  const tool = await toolIn(ctx);
  const infra = (await v.f.db.select().from(schema.agents).where(eq(schema.agents.handle, "infra")))[0];
  if (!infra) throw new Error("no infra");
  await v.f.db
    .update(schema.agents)
    .set({ ownerUserId: v.bruno.id, audienceMode: "people", audienceUserIds: [v.bruno.id] })
    .where(eq(schema.agents.id, infra.id));
  const closed = await tool?.execute({ sessions: [{ task: "x", agent: "@infra" }] }, ctx);
  expect(closed?.isError).toBe(true);
  expect(closed?.content).toBe("No agent @infra in this workspace.");
  await v.f.db
    .update(schema.agents)
    .set({ audienceMode: "everyone", archivedAt: new Date() })
    .where(eq(schema.agents.id, infra.id));
  const archived = await tool?.execute({ sessions: [{ task: "x", agent: "@infra" }] }, ctx);
  expect(archived?.content).toBe("No agent @infra in this workspace.");
});
