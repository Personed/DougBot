import { describe, expect, test } from "bun:test";
import {
  applyChannelEvent,
  emptyStreams,
  inMainTimeline,
  inThreadTimeline,
  reconcileRuns,
  runsInChannel,
} from "../src/realtime/streams";

describe("active runs on reconnect", () => {
  const base = { channelId: "c1", threadId: "m1", runId: "r1", agentId: "atlas" };
  type Event = Parameters<typeof applyChannelEvent>[1];
  const tool = (name: string | null, id: string): Event => ({ type: "agent.tool", ...base, tool: name, toolUseId: id });
  const play = (events: Event[], startAt: number) =>
    events.reduce((state, event, index) => applyChannelEvent(state, event, startAt + index), emptyStreams);

  test("restores a flat-channel run on the main timeline but not an ordinary thread reply", () => {
    const restored = reconcileRuns(emptyStreams, base.channelId, [
      { ...base, triggerMessageId: base.threadId, replyInThread: false, status: "running" },
      { ...base, runId: "r2", triggerMessageId: "reply", replyInThread: false, status: "running" },
      { ...base, runId: "r3", triggerMessageId: base.threadId, replyInThread: true, status: "running" },
    ]);
    const rows = runsInChannel(restored, base.channelId);
    expect(rows.filter((run) => inMainTimeline(run, new Set())).map((run) => run.runId)).toEqual(["r1"]);
    expect(rows.filter((run) => inThreadTimeline(run, base.threadId)).map((run) => run.runId)).toEqual(["r2", "r3"]);
  });

  test("an older active-runs read cannot restore a run that a newer read no longer lists", () => {
    const now = Date.now();
    const newest = reconcileRuns(emptyStreams, base.channelId, [], now, now - 5);
    const old = reconcileRuns(newest, base.channelId, [{ ...base, status: "running" }], now + 1, now - 20);
    expect(runsInChannel(old, base.channelId)).toEqual([]);
  });

  test("an existing row catches up with its thread move and tools during a disconnect", () => {
    const now = 1_000;
    const before = play([tool("github_list_prs", "t1"), tool(null, "t1")], now - 2);
    const call = { detail: null, connector: null, since: now };
    const active = [
      {
        ...base,
        threadId: "new-thread",
        triggerMessageId: base.threadId,
        replyInThread: true,
        status: "running" as const,
        work: [
          { ...call, id: "t1", tool: "github_list_prs", running: false },
          { ...call, id: "t2", tool: "github_list_repos", running: true },
        ],
      },
    ];
    const restored = reconcileRuns(before, base.channelId, active, now);
    const repeated = reconcileRuns(restored, base.channelId, active, now + 1);
    expect(repeated.runs.r1).toMatchObject({
      threadId: "new-thread",
      work: [
        { id: "t1", running: false },
        { id: "t2", running: true },
      ],
    });
  });

  test("a snapshot does not undo a thread move heard through the live connection", () => {
    const now = Date.now();
    const before = applyChannelEvent(emptyStreams, { type: "agent.thinking", ...base, threadId: "new-thread" }, now);
    const restored = reconcileRuns(
      before,
      base.channelId,
      [{ ...base, triggerMessageId: base.threadId, replyInThread: false, status: "running" }],
      now + 1,
      now - 10,
    );
    expect(restored.runs.r1?.threadId).toBe("new-thread");
    expect(restored.runs.r1?.replyInThread).toBeUndefined();
  });
});
