import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import { type ModelRequest, ProviderError, textOf } from "@talos/providers";
import {
  clearProviderFailures,
  createJobHandlers,
  drainOutbox,
  forgetSpentModels,
  openPersonAgentDm,
  postPersonMessage,
  turnNotes,
} from "../src";
import { wakeParkedOnAiChange } from "../src/outage-wake";
import { type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  clearProviderFailures();
  forgetSpentModels();
  const fx = f;
  f = undefined;
  await fx?.close();
});

const spentQuota = () => {
  const error = new ProviderError("daily limit of this model reached at the provider", true, 429);
  error.quota = { retryAt: Date.now() + 16 * 3600_000 };
  return error;
};

/** What the trigger's message holds in a request: what called the run and what was appended to it. */
const asked = (request: ModelRequest) => {
  const at = request.notes?.at ?? request.messages.length - 1;
  return textOf(request.messages[at]?.content ?? "");
};

for (const [wait, failure] of [
  ["a spent quota", spentQuota],
  ["a provider that is down", () => new ProviderError("could not reach provider", true)],
] as const) {
  test(`waking from ${wait}, every message written meanwhile is asked for, none read as context`, async () => {
    let down = true;
    f = await setup({ reply: () => (down ? failure() : { chunks: ["81 e 36"] }) });
    const fx = f;
    const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, fx.agent.id);
    const handlers = createJobHandlers(fx.jobDeps);
    const say = async (body: string) => {
      await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body });
      await drainOutbox(fx.db, handlers);
    };
    const run = async () => (await fx.db.select().from(schema.agentRuns))[0];
    await say("Quanto é 9x9?");
    for (let i = 0; i < 6 && (await run())?.status !== "waiting_input"; i++) {
      await fx.db
        .update(schema.outbox)
        .set({ nextAttemptAt: new Date(0) })
        .where(and(eq(schema.outbox.status, "pending"), eq(schema.outbox.kind, "agent_run.execute")));
      await drainOutbox(fx.db, handlers);
    }
    expect((await run())?.status).toBe("waiting_input");
    await say("E quanto é 6x6?");
    await say("E 7x7?");
    down = false;
    await wakeParkedOnAiChange(fx.db, fx.org.id);
    await drainOutbox(fx.db, handlers);
    expect((await run())?.status).toBe("done");
    const request = fx.provider.calls.at(-1)?.request;
    if (!request) throw new Error("no call");
    const said = asked(request);
    for (const text of ["9x9", "6x6", "7x7"]) expect(said).toContain(text);
    expect(said).toContain("3 messages above are waiting for your reply");
    // The reminder at the end of a long turn repeats them all, not the last alone.
    const memory = { turn: true, found: true, text: `# What you know\n${"m".repeat(5000)}` };
    const long = turnNotes([memory], request.notes?.at, request.messages).notes?.text ?? "";
    expect(long).toContain("## Current request");
    const repeated = long.slice(long.indexOf("## Current request"));
    for (const wanted of ["9x9", "6x6", "7x7"]) expect(repeated).toContain(wanted);
    // The note is the platform's, never part of what the person asked.
    expect(String(((await run())?.transcript as { request?: string })?.request)).not.toContain(
      "waiting for your reply",
    );
  });
}

test("a turn marked with its current message asks the ones appended to it too", () => {
  const where = { turn: true, text: "# Where you are\nA direct conversation." };
  const built = turnNotes([where], 0, [
    {
      role: "user",
      content: [
        { type: "text", text: "[Ana]: bom dia\n\n(current message) [Ana]: quanto é 9x9?" },
        { type: "text", text: "[Ana]: e 6x6?" },
      ],
    },
  ]);
  expect(built.notes?.text).toContain("these are the ones to answer");
  expect(built.notes?.text).toContain("(current message) [Ana]: quanto é 9x9?\n\n[Ana]: e 6x6?");
});
