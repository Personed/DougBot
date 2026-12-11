import { afterEach, expect, test } from "bun:test";
import { userTopic } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  answerTabCall,
  createPersonBrowserToolSource,
  grantScopes,
  setTabLink,
  type ToolContext,
  tabReplyOf,
} from "../src";
import { runAskedBy, type VaultFixture, vaultSetup } from "./vault-fixtures";

/**
 * Handing the tab to the person (docs/adr/doug-0079-person-browser.md, addendum 2026-12-07): at a sign-in, a code or a
 * captcha the agent calls `person_browser_hand_over`; the panel shows its message with Continuar and the call waits
 * for their tap.
 */

let v: VaultFixture;
afterEach(async () => {
  const current = v;
  v = undefined as unknown as VaultFixture;
  await current?.f.close();
});

async function personRun(): Promise<ToolContext> {
  const run = await runAskedBy(v, v.dev.id, v.ana.id);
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

/** The panel's side: answers each `handoff` call with `done`, and keeps what it was asked. */
function panel(done: boolean) {
  const asked: { op: string; message?: string }[] = [];
  const off = v.f.pubsub.subscribe(userTopic(v.f.org.id, v.ana.id), (event) => {
    const e = event as unknown as { type: string; id: string; call?: { op: string; message?: string } };
    if (e.type !== "tab.call" || !e.call) return;
    asked.push(e.call);
    void answerTabCall(
      { db: v.f.db, pubsub: v.f.pubsub },
      { orgId: v.f.org.id, userId: v.ana.id, id: e.id, reply: { ok: true, done } },
    );
  });
  return { asked, off };
}

async function handOver(message: string) {
  await grantScopes(v.f.db, v.f.org.id, v.dev.id, [{ connectionId: null, scope: "browser:use" }]);
  await setTabLink(v.f.db, {
    orgId: v.f.org.id,
    userId: v.ana.id,
    link: { linkId: "l1", allowed: true, mode: "approve" },
  });
  const ctx = await personRun();
  const tool = (await createPersonBrowserToolSource({ pubsub: v.f.pubsub }).tools(ctx)).find(
    (t) => t.name === "person_browser_hand_over",
  );
  expect(tool).toBeDefined();
  return tool?.execute({ message }, ctx);
}

test("the person taps Continuar: the agent is told the tab is its own again", async () => {
  v = await vaultSetup();
  const p = panel(true);
  const out = await handOver("  Entre na sua conta e toque em Continuar  ");
  p.off();
  expect(p.asked).toMatchObject([{ op: "handoff", message: "Entre na sua conta e toque em Continuar" }]);
  expect(out?.isError).toBeUndefined();
  expect(out?.content).toContain("They tapped Continuar");
});

test("the person says not now: the agent asks in the chat", async () => {
  v = await vaultSetup();
  const p = panel(false);
  const out = await handOver("Digite o código que chegou no seu celular");
  p.off();
  expect(out?.content).toContain("can't do it now");
});

test("a message is required, and the panel's answer keeps `done`", async () => {
  v = await vaultSetup();
  const out = await handOver("   ");
  expect(out?.isError).toBe(true);
  expect(tabReplyOf({ ok: true, done: true })).toEqual({ ok: true, done: true });
  expect(tabReplyOf({ ok: true, done: "yes" })).toEqual({ ok: true });
});
