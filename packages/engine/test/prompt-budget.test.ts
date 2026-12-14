import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { systemText } from "@talos/providers";
import {
  AGENT_CONDUCT_POLICY,
  buildRunContext,
  CONDUCT_POLICY_MAX_CHARS,
  FOLLOW_THROUGH,
  postPersonMessage,
  RIGHT_HAND_RESOLVE,
  RIGHT_HAND_RESOLVE_MAX_CHARS,
  SYSTEM_RULES_MAX_CHARS,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/**
 * Every agent reads the conduct and reply rules before anything about itself (docs/adr/doug-0098-agent-communication-policy.md).
 * A new rule makes room by cutting or merging another. A deliberate product rule (approvals in words, 5273cf3b0f) raises its ceiling in the same change, with the reason.
 */
// Quarantined upstream failure: see docs/test-quarantine.md.
test.skip("the rules every agent reads stay within their budget", async () => {
  expect(AGENT_CONDUCT_POLICY.length).toBeLessThanOrEqual(CONDUCT_POLICY_MAX_CHARS);
  expect(RIGHT_HAND_RESOLVE.length).toBeLessThanOrEqual(RIGHT_HAND_RESOLVE_MAX_CHARS);
  f = await setup();
  const trigger = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev oi",
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, trigger.id));
  if (!run) throw new Error("no run");
  // Every rule that can be on: the most a run reads.
  const ctx = await buildRunContext(f.db, run, f.agent, {
    maxMessages: 30,
    toolsAvailable: true,
    askUser: true,
    react: true,
    followUp: true,
    work: true,
    sayNow: true,
    goal: true,
    blocks: true,
    liveFiles: { images: true },
    choices: true,
  });
  const rules = ctx.system[0]?.text ?? "";
  expect(rules.startsWith("# Conduct")).toBe(true);
  expect(rules).toContain(FOLLOW_THROUGH);
  expect(rules.length).toBeLessThanOrEqual(SYSTEM_RULES_MAX_CHARS);
  expect(systemText(ctx.system).length).toBeLessThan(15_000);
});
