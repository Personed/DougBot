import type { PubSub } from "@talos/adapters";
import { and, type Executor, eq, inArray, isNull, schema, sql } from "@talos/db";
import { currentHandles } from "./agents";
import { LATER_JOB } from "./brakes";
import { stopRun } from "./cancel";
import { INBOX_JOB } from "./dispatch";
import { agentDmKey, isAgentOnlyDm, openAgentDm } from "./dms";
import { ConflictError } from "./errors";
import { insertMessage } from "./messages";
import { isRoutineRoomKey } from "./routine-brief";
import type { AgentRun } from "./runs";
import { noAgentText } from "./team";
import type { ToolDefinition, ToolOutput, ToolSource } from "./tools/types";

const { agentConsultations, agentRunSteps, agentRuns, agents, channels, messages, outbox } = schema;

export const INTERRUPT_AGENT_TOOL = "interrupt_agent";

const ACTIVE_RUN_STATUSES = ["running", "waiting_approval", "waiting_input"] as const;
const WAKE_JOBS = [INBOX_JOB, LATER_JOB] as const;

export type OwnershipRefusal =
  | "channel_or_person_turn"
  | "routine_turn"
  | "person_turn"
  | "other_agent_turn"
  | "shared_run";

const refuse = (content: string, data?: Record<string, unknown>): ToolOutput => ({
  content,
  isError: true,
  ...(data ? { data } : {}),
});

/**
 * Checks whether `run` is strictly and exclusively owned by `callerAgentId` (docs/adr/doug-0090-agent-handoff-contract.md):
 * - Runs in the agent-only DM between `callerAgentId` and `run.agentId` (never a public/private channel, person DM, or routine room).
 * - Not a background run and trigger is an agent message authored by `callerAgentId` without `meta.routine`.
 * - Every open consultation targeting `run.id` belongs to `callerAgentId`.
 * - No message queued on or read by `run` (`pendingMessageIds`, `afterMessageIds`, `steeredMessageIds`) belongs to a
 *   person, a routine, or any third agent.
 */
export async function isRunOwnedSolelyBy(
  db: Executor,
  run: Pick<
    AgentRun,
    | "id"
    | "orgId"
    | "agentId"
    | "channelId"
    | "background"
    | "triggerMessageId"
    | "pendingMessageIds"
    | "afterMessageIds"
  >,
  callerAgentId: string,
): Promise<{ owned: true } | { owned: false; reason: OwnershipRefusal }> {
  if (run.background) return { owned: false, reason: "routine_turn" };

  const [channel] = await db
    .select({ kind: channels.kind, dmKey: channels.dmKey })
    .from(channels)
    .where(and(eq(channels.orgId, run.orgId), eq(channels.id, run.channelId)));
  if (
    !channel ||
    !isAgentOnlyDm(channel) ||
    isRoutineRoomKey(channel.dmKey) ||
    channel.dmKey !== agentDmKey(callerAgentId, run.agentId)
  ) {
    return { owned: false, reason: "channel_or_person_turn" };
  }

  const [trigger] = await db
    .select({
      authorType: messages.authorType,
      authorAgentId: messages.authorAgentId,
      meta: messages.meta,
    })
    .from(messages)
    .where(and(eq(messages.orgId, run.orgId), eq(messages.id, run.triggerMessageId)));
  if (!trigger) return { owned: false, reason: "other_agent_turn" };
  if (trigger.meta?.routine) return { owned: false, reason: "routine_turn" };
  if (trigger.authorType === "person") return { owned: false, reason: "person_turn" };
  if (trigger.authorType !== "agent" || trigger.authorAgentId !== callerAgentId) {
    return { owned: false, reason: "other_agent_turn" };
  }

  const openConsultations = await db
    .select({ askerAgentId: agentConsultations.askerAgentId })
    .from(agentConsultations)
    .where(
      and(
        eq(agentConsultations.orgId, run.orgId),
        eq(agentConsultations.targetRunId, run.id),
        eq(agentConsultations.status, "open"),
      ),
    );
  if (openConsultations.some((c) => c.askerAgentId !== callerAgentId)) {
    return { owned: false, reason: "shared_run" };
  }

  const steeredSteps = await db
    .select({ data: agentRunSteps.data })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.orgId, run.orgId),
        eq(agentRunSteps.runId, run.id),
        eq(agentRunSteps.kind, "context"),
        sql`${agentRunSteps.data} ? 'steeredMessageIds'`,
      ),
    );
  const inspectedIds = new Set<string>([...(run.pendingMessageIds ?? []), ...(run.afterMessageIds ?? [])]);
  for (const s of steeredSteps) {
    const ids = (s.data as { steeredMessageIds?: unknown }).steeredMessageIds;
    if (Array.isArray(ids)) {
      for (const id of ids) if (typeof id === "string") inspectedIds.add(id);
    }
  }
  inspectedIds.delete(run.triggerMessageId);

  if (inspectedIds.size > 0) {
    const extra = await db
      .select({
        authorType: messages.authorType,
        authorAgentId: messages.authorAgentId,
        meta: messages.meta,
      })
      .from(messages)
      .where(and(eq(messages.orgId, run.orgId), inArray(messages.id, [...inspectedIds])));
    for (const m of extra) {
      if (m.meta?.routine) return { owned: false, reason: "routine_turn" };
      if (m.authorType === "person") return { owned: false, reason: "person_turn" };
      if (m.authorType === "agent" && m.authorAgentId !== callerAgentId && m.authorAgentId !== run.agentId) {
        return { owned: false, reason: "shared_run" };
      }
    }
  }

  return { owned: true };
}

const REFUSAL_TEXT: Record<OwnershipRefusal, string> = {
  channel_or_person_turn: "it is working in a channel or person DM rather than your delegated DM",
  routine_turn: "it is running a scheduled routine or background task",
  person_turn: "it is answering a person directly",
  other_agent_turn: "it is answering another agent",
  shared_run: "its active turn is shared with another requester or person",
};

/**
 * `interrupt_agent`: stops delegated work that the calling agent itself owns (docs/adr/doug-0090-agent-handoff-contract.md).
 * Cancels queued asks first (never touching `consult_reply` notices), then stops an active run only when
 * `isRunOwnedSolelyBy` succeeds, and records a silent `agent_interrupted` notice in the agents' DM.
 */
export function createInterruptAgentToolSource(deps: { pubsub?: PubSub } = {}): ToolSource {
  const tool: ToolDefinition = {
    name: INTERRUPT_AGENT_TOOL,
    description:
      "Stop work you delegated to another agent when it is no longer needed or superseded. Cancels your queued requests first, then stops the colleague's active turn only if it is exclusively working on your delegation (never stops a channel turn, a person's DM, a routine, or work shared with another agent). Leaves a short silent note in your DM so the colleague knows why it stopped.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        agent: { type: "string", minLength: 2, maxLength: 33, description: "The agent's handle, e.g. @infra." },
        reason: {
          type: "string",
          maxLength: 500,
          description: "Short reason explaining why the delegated work is being stopped.",
        },
      },
      required: ["agent"],
      additionalProperties: false,
    },
    describe: (input) => ({
      title: `Interrupt ${String(input.agent)}`,
      detail: typeof input.reason === "string" ? input.reason : "",
    }),
    async execute(input, ctx) {
      const { db } = ctx;
      const rawHandle = String(input.agent ?? "")
        .trim()
        .replace(/^@/, "")
        .toLowerCase();
      if (!rawHandle) return refuse("Specify the agent handle to interrupt, e.g. @infra.");
      const [handle = rawHandle] = await currentHandles(db, ctx.orgId, [rawHandle]);

      const [target] = await db
        .select()
        .from(agents)
        .where(and(eq(agents.orgId, ctx.orgId), eq(agents.handle, handle), isNull(agents.archivedAt)));
      if (!target) return refuse(await noAgentText(ctx, [handle], { viaAgent: true }));
      if (target.id === ctx.agentId) return refuse("You cannot interrupt yourself.");

      const [caller] = await db
        .select({ handle: agents.handle })
        .from(agents)
        .where(and(eq(agents.orgId, ctx.orgId), eq(agents.id, ctx.agentId)));
      const callerHandle = caller?.handle ?? "agent";
      const [callerRun] = await db
        .select({ hop: agentRuns.hop })
        .from(agentRuns)
        .where(and(eq(agentRuns.orgId, ctx.orgId), eq(agentRuns.id, ctx.runId)));

      const reasonText = typeof input.reason === "string" ? input.reason.trim().slice(0, 500) : "";
      const now = new Date();
      let cancelledQueued = 0;
      const stoppedRunIds: string[] = [];

      // Step 1: Cancel queued asks from this caller to target FIRST (never touching consult_reply notices).
      const openAsks = await db
        .select()
        .from(agentConsultations)
        .where(
          and(
            eq(agentConsultations.orgId, ctx.orgId),
            eq(agentConsultations.askerAgentId, ctx.agentId),
            eq(agentConsultations.targetAgentId, target.id),
            eq(agentConsultations.status, "open"),
          ),
        );

      for (const c of openAsks) {
        if (!c.targetRunId) {
          // Parked in outbox (`INBOX_JOB` / `LATER_JOB`) or not yet started.
          await db
            .delete(outbox)
            .where(
              and(
                eq(outbox.orgId, ctx.orgId),
                inArray(outbox.kind, [...WAKE_JOBS]),
                eq(outbox.status, "pending"),
                sql`${outbox.payload} ->> 'messageId' = ${c.messageId}`,
                sql`${outbox.payload} ->> 'agentId' = ${target.id}`,
              ),
            );
          await db
            .update(agentConsultations)
            .set({
              status: "failed",
              answer: "interrupted by requester",
              answeredAt: now,
              reportedAt: now,
            })
            .where(and(eq(agentConsultations.id, c.id), eq(agentConsultations.status, "open")));
          cancelledQueued++;
          continue;
        }

        const [targetRun] = await db
          .select()
          .from(agentRuns)
          .where(and(eq(agentRuns.orgId, ctx.orgId), eq(agentRuns.id, c.targetRunId)));
        if (!targetRun) continue;

        const inPending = targetRun.pendingMessageIds.includes(c.messageId);
        const inAfter = targetRun.afterMessageIds.includes(c.messageId);

        if (targetRun.status === "queued") {
          if (targetRun.triggerMessageId === c.messageId) {
            const ownership = await isRunOwnedSolelyBy(db, targetRun, ctx.agentId);
            if (ownership.owned) {
              // Close caller's open consultations on this queued run BEFORE stopping so no error bounces back.
              await db
                .update(agentConsultations)
                .set({
                  status: "failed",
                  answer: "interrupted by requester",
                  answeredAt: now,
                  reportedAt: now,
                })
                .where(
                  and(
                    eq(agentConsultations.orgId, ctx.orgId),
                    eq(agentConsultations.targetRunId, targetRun.id),
                    eq(agentConsultations.askerAgentId, ctx.agentId),
                    eq(agentConsultations.status, "open"),
                  ),
                );
              try {
                await stopRun({ db, pubsub: deps.pubsub }, ctx.orgId, targetRun, "dm", {
                  type: "system",
                  reason: "delegator_interrupted",
                });
              } catch (err) {
                if (!(err instanceof ConflictError)) throw err;
              }
              cancelledQueued++;
            }
          } else if (inPending || inAfter) {
            await db
              .update(agentRuns)
              .set({
                pendingMessageIds: sql`array_remove(${agentRuns.pendingMessageIds}, ${c.messageId}::uuid)`,
                afterMessageIds: sql`array_remove(${agentRuns.afterMessageIds}, ${c.messageId}::uuid)`,
                updatedAt: now,
              })
              .where(eq(agentRuns.id, targetRun.id));
            await db
              .update(agentConsultations)
              .set({
                status: "failed",
                answer: "interrupted by requester",
                answeredAt: now,
                reportedAt: now,
              })
              .where(and(eq(agentConsultations.id, c.id), eq(agentConsultations.status, "open")));
            cancelledQueued++;
          }
        } else if ((ACTIVE_RUN_STATUSES as readonly string[]).includes(targetRun.status) && (inPending || inAfter)) {
          await db
            .update(agentRuns)
            .set({
              pendingMessageIds: sql`array_remove(${agentRuns.pendingMessageIds}, ${c.messageId}::uuid)`,
              afterMessageIds: sql`array_remove(${agentRuns.afterMessageIds}, ${c.messageId}::uuid)`,
              updatedAt: now,
            })
            .where(eq(agentRuns.id, targetRun.id));
          await db
            .update(agentConsultations)
            .set({
              status: "failed",
              answer: "interrupted by requester",
              answeredAt: now,
              reportedAt: now,
            })
            .where(and(eq(agentConsultations.id, c.id), eq(agentConsultations.status, "open")));
          cancelledQueued++;
        }
      }

      // Step 2: Inspect active runs (`running`, `waiting_approval`, `waiting_input`) of target and stop only solely-owned ones.
      const activeRuns = await db
        .select()
        .from(agentRuns)
        .where(
          and(
            eq(agentRuns.orgId, ctx.orgId),
            eq(agentRuns.agentId, target.id),
            inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
          ),
        );

      const refusedReasons = new Set<OwnershipRefusal>();
      for (const r of activeRuns) {
        const ownership = await isRunOwnedSolelyBy(db, r, ctx.agentId);
        if (!ownership.owned) {
          refusedReasons.add(ownership.reason);
          continue;
        }
        // Close caller's open consultations on this run BEFORE stopping so `onConsultedRunStopped` never bounces a failure note back.
        await db
          .update(agentConsultations)
          .set({
            status: "failed",
            answer: "interrupted by requester",
            answeredAt: now,
            reportedAt: now,
          })
          .where(
            and(
              eq(agentConsultations.orgId, ctx.orgId),
              eq(agentConsultations.targetRunId, r.id),
              eq(agentConsultations.askerAgentId, ctx.agentId),
              eq(agentConsultations.status, "open"),
            ),
          );
        try {
          await stopRun({ db, pubsub: deps.pubsub }, ctx.orgId, r, "dm", {
            type: "system",
            reason: "delegator_interrupted",
          });
          stoppedRunIds.push(r.id);
        } catch (err) {
          if (!(err instanceof ConflictError)) throw err;
        }
      }

      // Step 3: Record silent `agent_interrupted` notice in the agents' DM (no wake / no new run).
      if (stoppedRunIds.length > 0 || cancelledQueued > 0) {
        const dm = await openAgentDm(db, ctx.orgId, ctx.agentId, target.id);
        await insertMessage(db, {
          orgId: ctx.orgId,
          channelId: dm.id,
          author: {
            type: "agent",
            agentId: ctx.agentId,
            runId: ctx.runId,
            hop: callerRun?.hop ?? 1,
          },
          body: reasonText ? `Interrupted by @${callerHandle}: ${reasonText}` : `Interrupted by @${callerHandle}.`,
          meta: {
            notice: {
              kind: "agent_interrupted",
              text: reasonText || "Interrupted by requester",
              from: `@${callerHandle}`,
              refs: {
                byAgentId: ctx.agentId,
                ...(reasonText ? { reason: reasonText } : {}),
                ...(stoppedRunIds.length > 0 ? { stoppedRunIds } : {}),
                ...(cancelledQueued > 0 ? { cancelledQueued } : {}),
              },
            },
          },
        });
      }

      const reasons = [...refusedReasons];
      const refusalSummary = reasons.map((r) => REFUSAL_TEXT[r]).join("; ");

      if (stoppedRunIds.length === 0 && cancelledQueued === 0) {
        if (reasons.length > 0) {
          return refuse(
            `Cannot interrupt @${handle}: ${refusalSummary}. Only work exclusively delegated by you in your DM can be interrupted.`,
            { refused: true, reasons, cancelledQueued: 0, stoppedRunIds: [] },
          );
        }
        return {
          content: `@${handle} has no active or queued work delegated by you to interrupt.`,
          data: { stoppedRunIds: [], cancelledQueued: 0 },
        };
      }

      if (stoppedRunIds.length === 0 && cancelledQueued > 0 && reasons.length > 0) {
        return {
          content: `Cancelled ${cancelledQueued} queued request(s) for @${handle}, but did not stop its active turn because ${refusalSummary}.`,
          data: { cancelledQueued, stoppedRunIds: [], activeRefused: true, reasons },
        };
      }

      const parts: string[] = [];
      if (cancelledQueued > 0) parts.push(`cancelled ${cancelledQueued} queued request(s)`);
      if (stoppedRunIds.length > 0) parts.push(`stopped ${stoppedRunIds.length} active turn(s)`);
      return {
        content: `Interrupted @${handle}: ${parts.join(" and ")}. A silent notice was recorded in your DM so @${handle} will not resume it unless you delegate again.`,
        data: { stoppedRunIds, cancelledQueued },
      };
    },
  };

  return {
    name: "agent-interrupt",
    tools: async () => [tool],
  };
}
