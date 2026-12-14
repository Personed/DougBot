import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { schema } from "@talos/db";
import {
  buildRunContext,
  offerOpenedSessions,
  panelSessions,
  postPersonMessage,
  setTabLink,
  tabLinkOf,
  takeOpenedSession,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * Sessions side by side on several tabs (docs/adr/doug-0079-person-browser.md, addendum 2026-12-11): every open panel
 * keeps its own link, a run acts only in the tab its message came from, and a message typed in one tab's panel never
 * joins the run another tab's message started.
 */

setDefaultTimeout(30_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const TAB_A = "0b6f8f9e-1c1a-4f7e-9a39-6f2a3c1d0a01";
const TAB_B = "0b6f8f9e-1c1a-4f7e-9a39-6f2a3c1d0b02";

test("every open panel keeps its own link; a run asks for its own panel's and never another's", async () => {
  f = await setup();
  const org = f.org.id;
  const me = f.owner.id;
  const now = Date.now();
  await setTabLink(f.db, { orgId: org, userId: me, link: { linkId: TAB_A, allowed: true, mode: "auto" } }, now);
  await setTabLink(
    f.db,
    { orgId: org, userId: me, link: { linkId: TAB_B, allowed: false, mode: "approve", front: true } },
    now + 10,
  );
  // Both alive: each one by its id.
  expect((await tabLinkOf(f.db, org, me, now + 20, TAB_A))?.linkId).toBe(TAB_A);
  expect((await tabLinkOf(f.db, org, me, now + 20, TAB_B))?.linkId).toBe(TAB_B);
  // A run from elsewhere (no panel of its own) takes the panel in front.
  expect((await tabLinkOf(f.db, org, me, now + 20))?.linkId).toBe(TAB_B);
  // A beat from A again keeps B: only A's row was replaced.
  await setTabLink(f.db, { orgId: org, userId: me, link: { linkId: TAB_A, allowed: true, mode: "auto" } }, now + 30);
  expect((await tabLinkOf(f.db, org, me, now + 40, TAB_B))?.linkId).toBe(TAB_B);
  // A panel whose link is gone is gone for its run: no other tab stands in for it.
  expect(await tabLinkOf(f.db, org, me, now + 40, "0b6f8f9e-1c1a-4f7e-9a39-6f2a3c1d0c03")).toBeNull();
  // Someone else's panels are never this person's.
  expect(await tabLinkOf(f.db, org, "00000000-0000-4000-8000-000000000099", now + 40)).toBeNull();
});

test("a message typed in another tab's panel starts its own run beside the first; the same tab's joins it", async () => {
  f = await setup();
  const say = (body: string, tabLink: string) =>
    postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body, fromBrowser: true, tabLink });
  const first = await say("@dev testa o checkout em low", TAB_A);
  expect(first.meta?.tabLink).toBe(TAB_A);
  const runs = () => f.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
  expect((await runs()).length).toBe(1);

  await say("@dev testa o checkout em max", TAB_B);
  const two = await runs();
  expect(two.length).toBe(2);
  expect(new Set(two.map((r) => r.agentId)).size).toBe(1);

  // A follow-up in tab A reaches tab A's run, not a third one.
  await say("@dev e o cupom também", TAB_A);
  expect((await runs()).length).toBe(2);
});

test("a tab link is kept only on a message from the panel, and only as an id", async () => {
  f = await setup();
  const fromApp = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
    body: "@dev oi",
    tabLink: TAB_A,
  });
  expect(fromApp.meta?.tabLink).toBeUndefined();
  const junk = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
    body: "@dev oi de novo",
    fromBrowser: true,
    tabLink: "not a uuid",
  });
  expect(junk.meta?.tabLink).toBeUndefined();
});

test("a panel session is a conversation of its own: answered in its thread, joining nothing, reading only itself", async () => {
  f = await setup();
  const before = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
    body: "@dev segredo antigo XYZ",
  });
  const runs = () => f.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
  expect((await runs()).length).toBe(1);

  // Same tab, a new session: it joins neither the conversation's run nor the tab's earlier session.
  const one = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
    body: "@dev testa o checkout",
    fromBrowser: true,
    tabLink: TAB_A,
    panelSession: true,
  });
  expect(one.meta?.panelSession).toBe(true);
  const two = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
    body: "@dev testa o cupom",
    fromBrowser: true,
    tabLink: TAB_A,
    panelSession: true,
  });
  const all = await runs();
  expect(all.length).toBe(3);
  const runOf = (root: string) => all.find((r) => r.threadRootId === root);
  expect(runOf(one.id)?.replyInThread).toBe(true);
  expect(runOf(two.id)?.replyInThread).toBe(true);
  expect(runOf(before.id)?.replyInThread).toBe(false);

  // A reply in the session's thread joins that session's run.
  await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
    body: "@dev e o frete",
    threadId: one.id,
    fromBrowser: true,
    tabLink: TAB_A,
  });
  expect((await runs()).length).toBe(3);

  // The session's run reads its thread, never the conversation around it.
  const run = runOf(one.id);
  if (!run) throw new Error("no run");
  const text = JSON.stringify(await buildRunContext(f.db, run, f.agent, { maxMessages: 30 }));
  expect(text).toContain("testa o checkout");
  expect(text).not.toContain("segredo antigo XYZ");
  expect(text).not.toContain("testa o cupom");
  // Only from the panel: the app can't start one.
  const app = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
    body: "@dev oi",
    panelSession: true,
  });
  expect(app.meta?.panelSession).toBeUndefined();
});

test("the panel lists the person's sessions with their state; an agent's offer opens one session once", async () => {
  f = await setup();
  const one = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
    body: "@dev testa o checkout",
    fromBrowser: true,
    tabLink: TAB_A,
    panelSession: true,
  });
  const list = await panelSessions(f.db, { orgId: f.org.id, userId: f.owner.id });
  expect(list.map((s) => s.id)).toEqual([one.id]);
  expect(list[0]?.state).toBe("working");
  expect(list[0]?.tabLink).toBe(TAB_A);
  expect(list[0]?.agentId).toBe(f.agent.id);
  expect(await panelSessions(f.db, { orgId: f.org.id, userId: "00000000-0000-4000-8000-000000000099" })).toEqual([]);

  const [run] = await f.db.select().from(schema.agentRuns);
  const [token] = await offerOpenedSessions(f.db, {
    orgId: f.org.id,
    userId: f.owner.id,
    agentId: f.agent.id,
    runId: run?.id as string,
    count: 1,
  });
  // Someone else can't use it, nor spend it; the person's first message takes it once.
  expect(await takeOpenedSession(f.db, { orgId: f.org.id, userId: "someone-else", token: token as string })).toBeNull();
  const again = token;
  const opened = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
    body: "@dev testa em max",
    fromBrowser: true,
    tabLink: TAB_B,
    panelSession: true,
    openedSession: again,
  });
  expect(opened.meta?.openedBy).toEqual({ agentId: f.agent.id, runId: run?.id });
  expect(await takeOpenedSession(f.db, { orgId: f.org.id, userId: f.owner.id, token: again as string })).toBeNull();
  expect((await panelSessions(f.db, { orgId: f.org.id, userId: f.owner.id }))[0]?.openedByAgentId).toBe(f.agent.id);
});

test("a message typed in the app never joins a panel session's run: it is a conversation of its own", async () => {
  f = await setup();
  await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
    body: "@dev testa o checkout",
    fromBrowser: true,
    tabLink: TAB_A,
    panelSession: true,
  });
  const runs = () => f.db.select().from(schema.agentRuns);
  expect((await runs()).length).toBe(1);
  await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@dev qual o status do deploy?" });
  const two = await runs();
  expect(two.length).toBe(2);
  expect(two.filter((r) => r.status === "queued" || r.status === "running").length).toBe(2);
});

test("a session whose agent waits on an approval shows as waiting", async () => {
  f = await setup();
  const one = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
    body: "@dev manda o email",
    fromBrowser: true,
    tabLink: TAB_A,
    panelSession: true,
  });
  await f.db.update(schema.agentRuns).set({ status: "waiting_approval" });
  const [s] = await panelSessions(f.db, { orgId: f.org.id, userId: f.owner.id });
  expect(s?.id).toBe(one.id);
  expect(s?.state).toBe("waiting");
});
