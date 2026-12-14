import { and, type Executor, eq, inArray, schema } from "@talos/db";
import { isConnectionWaitId } from "./connection-check";
import { isDeviceWaitId } from "./device-waits";
import type { StoredTranscript } from "./run-resume";
import type { AgentRun } from "./runs";
import { isSignatureWaitId } from "./signatures/wait";

const { agentConsultations, agentQuestions, agentRuns, browserHandoffs } = schema;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether a run waits on something a new message can't move, so the message gets a run of its own and the waiting
 * task stays as it was (docs/adr/doug-0152-task-scoped-cards.md: a card holds its task, never the conversation).
 *
 * - Always: an approval, a secret, a mission's own wait (a blocking decision, a review), long work paused near a limit
 *   (ADR 0118). Text never decides those; the card does, or the person's own yes or no in words through another run's
 *   `decide_approvals` (docs/adr/doug-0162-approvals-in-words.md), which is why their message gets a run of its own.
 * - A person's message (`from`): also any card a person answers on the card itself: a question (`ask_user`), help in
 *   the browser or on the computer, a device (`wait_for_device`), an app to connect (`request_connection`). Unless it
 *   quotes this run (`quoted`: the card, or another message of the run), the person is asking something else; their
 *   quote of a handoff, a device or a connection card still reaches it (`onMessageWhileWaiting`). A question is
 *   answered on its card or by quoting it (`insertMessageWithRuns`), so a message that reaches its run here is never
 *   its answer.
 * - Without `from` (an agent's message, a notice): the waits a message moves take it (a handoff, a device, a
 *   connection), and a question to everyone too; one for one person holds.
 *
 * Another agent's answer (`ask_agent`) is no card: a run waiting only on it takes messages (it reads them now and the
 * answer comes later). Parked waiting for its computer, a run takes them too (a message makes it look again).
 * `transcript` left out: read here when it matters (only for `waiting_input`).
 */
export async function holdsMessages(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "status"> & { transcript?: AgentRun["transcript"] },
  from?: string | null,
  quoted = false,
): Promise<boolean> {
  if (run.status === "waiting_approval") return true;
  if (run.status !== "waiting_input") return false;
  let transcript = run.transcript;
  if (transcript === undefined) {
    const [row] = await db
      .select({ transcript: agentRuns.transcript })
      .from(agentRuns)
      .where(and(eq(agentRuns.id, run.id), eq(agentRuns.orgId, run.orgId)));
    transcript = row?.transcript ?? null;
  }
  const t = transcript as StoredTranscript | null;
  // Long work paused near a limit (ADR 0118): a person's message gets a quick run of its own, so the reserve left
  // goes to replies, not to the long job.
  if (t?.waitingForBrain?.code === "usage_pause") return true;
  // Parked waiting for its computer: a message makes it look again (`steering.ts`).
  if (t?.waitingForBrain) return false;
  const calls = (t?.pending?.calls ?? []).filter((c) => !c.result);
  if (calls.some((c) => c.approvalId || c.secretRequestId)) return true;
  /** A person's message that isn't about this task: every card of it holds. */
  const elsewhere = Boolean(from) && !quoted;
  const asked = from ? calls.flatMap((c) => (c.questionId ? [c.questionId] : [])) : [];
  if (asked.length > 0) {
    const open = await db
      .select({ forUserId: agentQuestions.requestedForUserId })
      .from(agentQuestions)
      .where(
        and(eq(agentQuestions.orgId, run.orgId), inArray(agentQuestions.id, asked), eq(agentQuestions.status, "open")),
      );
    if (open.length > 0) return true;
  }
  // A call's `waitId` (not a question's): a device, a connection, a signature, a browser handoff, an `ask_agent` consultation, else
  // a mission's own wait.
  const waits = calls.flatMap((c) => (!c.questionId && c.waitId ? [c.waitId] : []));
  const outside = (id: string) => isDeviceWaitId(id) || isConnectionWaitId(id) || isSignatureWaitId(id);
  if (elsewhere && waits.some(outside)) return true;
  const waitIds = waits.filter((id) => !outside(id));
  if (waitIds.length === 0) return false;
  const handoffIds = waitIds.filter((id) => UUID.test(id));
  const [consulted, handoffs] = await Promise.all([
    db
      .select({ waitId: agentConsultations.waitId })
      .from(agentConsultations)
      .where(
        and(
          eq(agentConsultations.orgId, run.orgId),
          eq(agentConsultations.askerRunId, run.id),
          inArray(agentConsultations.waitId, waitIds),
        ),
      ),
    handoffIds.length > 0
      ? db
          .select({ id: browserHandoffs.id })
          .from(browserHandoffs)
          .where(and(eq(browserHandoffs.orgId, run.orgId), inArray(browserHandoffs.id, handoffIds)))
      : Promise.resolve([] as { id: string }[]),
  ]);
  if (elsewhere && handoffs.length > 0) return true;
  const known = new Set([...consulted.map((c) => c.waitId), ...handoffs.map((h) => h.id)]);
  return waitIds.some((id) => !known.has(id));
}
