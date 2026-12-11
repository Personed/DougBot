import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { earlierSessionOf, postPersonMessage, startSession } from "../src";
import { type Fixture, setup } from "./fixtures";

/** Which session a push's message belongs to (docs/adr/doug-0068-agent-as-cli-session.md, addendum 2026-11-27). */

let f: Fixture;
afterEach(() => f?.close());

test("a message of an earlier session names it (first by name); the current session's names none", async () => {
  f = await setup();
  const say = (body: string) =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  const before = await say("antes da sessão nova");
  expect(await earlierSessionOf(f.db, f.org.id, f.general.id, before.id)).toBeNull();

  const second = await startSession(f.db, f.owner.id, f.org.id, f.general.id);
  const during = await say("na segunda sessão");
  expect(await earlierSessionOf(f.db, f.org.id, f.general.id, before.id)).toBe("first");
  expect(await earlierSessionOf(f.db, f.org.id, f.general.id, during.id)).toBeNull();

  await startSession(f.db, f.owner.id, f.org.id, f.general.id);
  expect(await earlierSessionOf(f.db, f.org.id, f.general.id, during.id)).toBe(second?.id ?? null);

  // A reply of a run held from the session before belongs there, though posted after the boundary.
  const runId = crypto.randomUUID();
  const sessions = await f.db.select().from(schema.conversationSessions);
  const latest = sessions.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0];
  await f.db
    .update(schema.conversationSessions)
    .set({ heldRunIds: [runId] })
    .where(eq(schema.conversationSessions.id, latest?.id as string));
  const late = await say("resposta atrasada");
  await f.db.update(schema.messages).set({ agentRunId: runId }).where(eq(schema.messages.id, late.id));
  const { caches } = await import("../src/cache");
  caches.sessions.clear();
  expect(await earlierSessionOf(f.db, f.org.id, f.general.id, late.id)).toBe(second?.id ?? null);
});
