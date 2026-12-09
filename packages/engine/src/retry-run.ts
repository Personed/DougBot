import type { PubSub } from "@dougbot/adapters";
import { and, type Database, eq, inArray, schema } from "@dougbot/db";
import { modelProvider } from "@dougbot/providers";
import { getAgent } from "./agents";
import { managesAgent } from "./audience";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { brainOf } from "./brain-settings";
import { mayStopRun, runRequester } from "./cancel";
import { deliverNotice, publishDelivery } from "./delivery";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent } from "./events";
import type { Transcript } from "./executor";
import { assertRunRetryAllowed, type ModelGateway } from "./gateway";
import { requireActiveMembership } from "./organizations";
import { enqueue } from "./outbox";
import { ACTIVE_RUN_STATUSES } from "./run-inbox";
import { continuedTranscript } from "./run-transcript";
import { replyThreadOf } from "./runs";

const { agentRuns, agents, messages, channels, users, machineAccounts } = schema;

/** What a retry may change for its one run: the model, or the AI account of a computer brain. Never the agent. */
export interface RetryChoice {
  model?: string;
  accountId?: string;
}

/** A model name as a person or a CLI writes it: letters, digits and `.:-_/[]`, no spaces. */
const MODEL_NAME = /^[\w.:/[\]-]{1,120}$/;

/**
 * "Tentar novamente" / "Tentar em outro modelo" on a failed turn (`POST …/runs/{runId}/retry`): a new run of the same
 * agent in the same conversation picks the failed run's work up again, from its transcript plus "[Ana asked you to
 * try again.]". Same people as stopping it (`mayStopRun`); choosing another model or account is the agent's owner's
 * or its managers' (it spends their plan or key). The choice holds for that run only (`Transcript.retryWith`), the
 * agent keeps its own. Before anything starts, the Model Gateway's checks run now (`assertRunRetryAllowed`; for an API
 * model, `hasModelCredential`), so a retry nobody can pay for is refused with its reason. Once per failed run (its
 * transcript keeps `retriedRunId`), never while the agent already works in that conversation. The trigger is a quiet
 * notice (`run_retried`): a conversation's runs are unique per message and agent. Audited (`run.retried`).
 * `continueRun` is untouched: it continues stopped, step-limited or provider-cut runs; this one retries failed ones.
 */
export async function retryRun(
  deps: { db: Database; pubsub?: PubSub; gateway?: Pick<ModelGateway, "hasModelCredential"> },
  userId: string,
  orgId: string,
  runId: string,
  choice: RetryChoice = {},
): Promise<{ runId: string }> {
  const { db } = deps;
  const membership = await requireActiveMembership(db, userId, orgId);
  const [row] = await db
    .select({ run: agentRuns, ownerUserId: agents.ownerUserId, requester: runRequester, channelKind: channels.kind })
    .from(agentRuns)
    .innerJoin(agents, eq(agents.id, agentRuns.agentId))
    .leftJoin(messages, and(eq(messages.id, agentRuns.triggerMessageId), eq(messages.orgId, agentRuns.orgId)))
    .leftJoin(channels, eq(channels.id, agentRuns.channelId))
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.orgId, orgId)));
  if (!row) throw new NotFoundError("Run not found");
  if (!(await mayStopRun(db, userId, membership, row)))
    throw new ForbiddenError("Only who asked, the agent's owner or an admin can try it again", "run.retry_forbidden");
  const failed = row.run;
  const carried = failed.transcript as unknown as (Transcript & { retriedRunId?: string }) | null;
  const notRetryable = () => new ConflictError("This task can't be tried again", "run.not_retryable");
  if (failed.status !== "failed" || failed.background || !carried?.messages?.length) throw notRetryable();
  if (carried.retriedRunId) throw notRetryable();

  const agent = await getAgent(db, orgId, failed.agentId);
  if (!agent) throw new NotFoundError("Agent not found");
  const model = choice.model?.trim() || undefined;
  const accountId = choice.accountId || undefined;
  if (model || accountId) {
    if (!(agent.ownerUserId === userId || managesAgent(agent, userId, membership)))
      throw new ForbiddenError("Only the agent's owner or an admin can choose its AI", "run.retry_choice_forbidden");
  }
  const kind = brainOf(agent.brain);
  if (model) {
    if (!MODEL_NAME.test(model)) throw new ValidationError("Not a model name", "run.retry_model_unknown");
    if (kind === "model" && !modelProvider(model))
      throw new ValidationError("Not a model this server knows", "run.retry_model_unknown");
  }
  if (accountId) {
    if (kind === "model") throw new ValidationError("An API agent has no AI account", "run.retry_account_unknown");
    const [account] = await db
      .select({ machineId: machineAccounts.machineId, kind: machineAccounts.kind, status: machineAccounts.status })
      .from(machineAccounts)
      .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, accountId)));
    if (!account || account.machineId !== agent.machineId || account.kind !== kind || account.status !== "active")
      throw new ValidationError("Not an AI account this agent can use", "run.retry_account_unknown");
  }
  const thinker = { ...agent, ...(model ? { model } : {}), ...(accountId ? { brainAccountId: accountId } : {}) };
  // The Model Gateway's checks, now: the workspace may work, the person and the agent have room, the key answers.
  await assertRunRetryAllowed(db, orgId, thinker, userId);
  if (kind === "model" && deps.gateway && !(await deps.gateway.hasModelCredential(thinker)))
    throw new ConflictError("No key for this model in the workspace", "run.retry_no_key");

  const [busy] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        eq(agentRuns.agentId, failed.agentId),
        eq(agentRuns.channelId, failed.channelId),
        inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
        eq(agentRuns.background, false),
        row.channelKind === "dm" ? undefined : eq(agentRuns.threadRootId, failed.threadRootId),
      ),
    )
    .limit(1);
  if (busy) throw new ConflictError("This agent is already working here", "run.agent_busy");

  const [person] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const name = person?.name ?? "A person";
  const line = `[${name} asked you to try again${model || accountId ? " with another AI" : ""}.]`;
  const transcript = continuedTranscript(carried, line);
  if (carried.request) transcript.request = carried.request;
  if (model || accountId) {
    transcript.retryWith = { ...(model ? { model } : {}), ...(accountId ? { accountId } : {}) };
    // A choice made by hand: the "Automático" pick of the failed run no longer applies.
    delete transcript.autoModel;
  }
  const threadId = replyThreadOf(failed);
  const newRunId = Bun.randomUUIDv7();
  const created = await db.transaction(async (tx) => {
    // Once per failed run, under its row's lock: two presses start one retry.
    const [locked] = await tx
      .select({ transcript: agentRuns.transcript })
      .from(agentRuns)
      .where(eq(agentRuns.id, failed.id))
      .for("update");
    if ((locked?.transcript as { retriedRunId?: unknown } | null)?.retriedRunId) return null;
    const { message } = await deliverNotice(tx, {
      orgId,
      agentId: failed.agentId,
      channelId: failed.channelId,
      threadId,
      hop: 1,
      stretchId: null,
      wake: false,
      notice: { kind: "run_retried", text: line, refs: { runId: failed.id, byUserId: userId, byName: name } },
    });
    await tx.insert(agentRuns).values({
      id: newRunId,
      orgId,
      agentId: failed.agentId,
      channelId: failed.channelId,
      threadRootId: failed.threadRootId,
      triggerMessageId: message.id,
      replyInThread: failed.replyInThread,
      trigger: failed.trigger === "router" ? "mention" : failed.trigger,
      hop: 1,
      stretchId: newRunId,
      transcript: transcript as unknown as Record<string, unknown>,
      issueId: failed.issueId,
      // Another account starts its own session; the same one picks its session up.
      brainSessionId: accountId ? null : failed.brainSessionId,
      workId: failed.workId,
    });
    await tx
      .update(agentRuns)
      .set({ transcript: { ...(locked?.transcript ?? {}), retriedRunId: newRunId } })
      .where(eq(agentRuns.id, failed.id));
    await enqueue(tx, {
      orgId,
      kind: "agent_run.execute",
      payload: { runId: newRunId },
      dedupeKey: `agent_run.execute:${newRunId}`,
      maxAttempts: 4,
    });
    await recordAudit(tx, {
      orgId,
      ...actingFor(userId),
      action: "run.retried",
      target: { type: "agent_run", id: newRunId },
      details: {
        agentId: failed.agentId,
        retries: failed.id,
        ...(model ? { model } : {}),
        ...(accountId ? { accountId } : {}),
      },
    });
    return message;
  });
  if (!created) throw notRetryable();
  // The quiet line "Ana pediu para tentar de novo" shows where the failure was.
  await publishDelivery(deps.pubsub, { message: created, runs: [] });
  const where = { channelId: failed.channelId, threadId: created.threadId ?? threadId, agentId: failed.agentId };
  await publishChannelEvent(deps.pubsub, { type: "agent.thinking", ...where, runId: newRunId });
  return { runId: newRunId };
}
