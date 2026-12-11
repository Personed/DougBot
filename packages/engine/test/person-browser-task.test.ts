import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { createPersonBrowserToolSource, grantScopes, paymentStepOf, setTabLink, type ToolContext } from "../src";
import type { Navigator, NavigatorPlace } from "../src/web-task";
import { runAskedBy, type VaultFixture, vaultSetup } from "./vault-fixtures";

/**
 * The navigator with Jev in the person's own browser (docs/adr/doug-0079-person-browser.md, addendum 2026-12-09):
 * `person_browser_task` comes first among the person's browser tools while the navigator answers for the workspace,
 * and runs the whole task on the person's tab, never closing a dialog there on a guess.
 */

let v: VaultFixture;
afterEach(async () => {
  const current = v;
  v = undefined as unknown as VaultFixture;
  await current?.f.close();
});

async function personRun(mode: "approve" | "auto", driver?: "doug" | "agent"): Promise<ToolContext> {
  await grantScopes(v.f.db, v.f.org.id, v.dev.id, [{ connectionId: null, scope: "browser:use" }]);
  await setTabLink(v.f.db, {
    orgId: v.f.org.id,
    userId: v.ana.id,
    link: { linkId: "l1", allowed: true, mode, ...(driver ? { driver } : {}) },
  });
  const run = await runAskedBy(v, v.dev.id, v.ana.id);
  const [row] = await v.f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, run.runId));
  if (!row) throw new Error("no run");
  return {
    db: v.f.db,
    ...run,
    channelId: row.channelId,
    threadRootId: row.threadRootId,
    triggerMessageId: row.triggerMessageId,
  };
}

function fakeNavigator(ready: boolean) {
  const runs: { input: { task: string; url: string | null; contact: string | null }; place: NavigatorPlace }[] = [];
  const navigator: Navigator = {
    ready: async () => ready,
    async run(_ctx, input, place) {
      runs.push({ input, place });
      return { content: "Done. The cheapest flight is R$ 412.", data: { steps: 5 } };
    },
  };
  return { navigator, runs };
}

test("offered first while the navigator answers, with the panel's mode in its description", async () => {
  v = await vaultSetup();
  const ctx = await personRun("auto");
  const { navigator } = fakeNavigator(true);
  const tools = await createPersonBrowserToolSource({ pubsub: v.f.pubsub, navigator }).tools(ctx);
  expect(tools[0]?.name).toBe("person_browser_task");
  expect(tools[0]?.description).toContain("Automático");
});

test("not offered when the navigator doesn't answer for the workspace, nor without one", async () => {
  v = await vaultSetup();
  const ctx = await personRun("approve");
  const off = await createPersonBrowserToolSource({
    pubsub: v.f.pubsub,
    navigator: fakeNavigator(false).navigator,
  }).tools(ctx);
  expect(off.map((t) => t.name)).not.toContain("person_browser_task");
  const none = await createPersonBrowserToolSource({ pubsub: v.f.pubsub }).tools(ctx);
  expect(none.map((t) => t.name)).not.toContain("person_browser_task");
  expect(none.map((t) => t.name)).toContain("person_browser_do");
});

test("a model the person picked in the panel drives with its own steps: no navigator then", async () => {
  v = await vaultSetup();
  const ctx = await personRun("auto", "agent");
  const tools = await createPersonBrowserToolSource({
    pubsub: v.f.pubsub,
    navigator: fakeNavigator(true).navigator,
  }).tools(ctx);
  expect(tools.map((t) => t.name)).not.toContain("person_browser_task");
  expect(tools.map((t) => t.name)).toContain("person_browser_do");
});

test("runs the task on the person's tab, keeping its dialogs", async () => {
  v = await vaultSetup();
  const ctx = await personRun("approve");
  const { navigator, runs } = fakeNavigator(true);
  const tool = (await createPersonBrowserToolSource({ pubsub: v.f.pubsub, navigator }).tools(ctx)).find(
    (t) => t.name === "person_browser_task",
  );
  const out = await tool?.execute(
    { task: "  Find the cheapest flight to Recife on Dec 20  ", url: "https://example.com" },
    ctx,
  );
  expect(out?.content).toContain("R$ 412");
  expect(out?.data).toMatchObject({ personBrowser: true, steps: 5 });
  expect(runs).toHaveLength(1);
  expect(runs[0]?.input).toEqual({
    task: "Find the cheapest flight to Recife on Dec 20",
    url: "https://example.com",
    contact: null,
  });
  expect(runs[0]?.place).toMatchObject({ where: "the person's browser", dismiss: false });
  expect(runs[0]?.place.scope).toStartWith("person:");
  expect(typeof runs[0]?.place.surface).toBe("function");
});

test("refuses an empty task and an address that isn't the web", async () => {
  v = await vaultSetup();
  const ctx = await personRun("approve");
  const { navigator, runs } = fakeNavigator(true);
  const tool = (await createPersonBrowserToolSource({ pubsub: v.f.pubsub, navigator }).tools(ctx)).find(
    (t) => t.name === "person_browser_task",
  );
  expect((await tool?.execute({ task: "  " }, ctx))?.isError).toBe(true);
  expect((await tool?.execute({ task: "read it", url: "file:///etc/passwd" }, ctx))?.isError).toBe(true);
  expect(runs).toHaveLength(0);
});

test("a task that buys needs an approved purchase, as web_task's does", () => {
  expect(paymentStepOf("person_browser_task", { task: "Compre o tênis azul na loja" })).toContain("Compre");
  expect(paymentStepOf("person_browser_task", { task: "Find the price of the blue shoes" })).toBeNull();
});
