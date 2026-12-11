import { randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import { and, type Database, desc, eq, inArray, schema, sql } from "@talos/db";
import { z } from "zod";
import { loadAgentStatuses } from "../agent-status";
import { type Agent, listAgents } from "../agents";
import {
  type ArtifactContent,
  type ArtifactDeps,
  type ArtifactView,
  choicesText,
  diffToPatch,
  getArtifact,
  listArtifacts,
} from "../artifacts";
import { audienceError, canTalkTo, listsAgentTo, speakerOf } from "../audience";
import { recordAudit } from "../audit";
import { cancelRun } from "../cancel";
import { listChannels, requireChannelAccess } from "../channels";
import { consultationWait } from "../consultations";
import { sha256 } from "../crypto";
import { openDm } from "../dms";
import { ForbiddenError, NotFoundError } from "../errors";
import { tableToCsv } from "../format";
import { askAgentToImplement, createIssue, type IssuePriority, type IssueStatus, listIssues } from "../issues";
import { type getMessage, postPersonMessage } from "../messages";
import { getMembership } from "../organizations";
import { ACTIVE_RUN_STATUSES } from "../run-inbox";
import { outageParkedOf, replyThreadOf } from "../runs";
import type { AppPrincipal } from "./grants";
import { type AppsToolDeps, cleanUntrusted, type RegisterTool, UNTRUSTED_NOTICE } from "./tools";
import { appsUrls } from "./urls";

const { agentRuns, agentRunSteps, approvals, agentQuestions, appSends, auditLog, channels, users } = schema;

/**
 * The daily-work tools, resources and prompts an AI app gets on `/mcp` beside ADR 0119's six
 * (docs/adr/doug-0158-external-ai-mcp-workflow.md): steering and stopping a task, the workspace's tasks and Drive files,
 * and what a task is doing while it runs. Each acts as the person through the engine call the web app makes, so every
 * permission is the person's own; text others wrote comes back fenced as `untrusted_text`.
 */

type RunRow = typeof agentRuns.$inferSelect;
type Message = NonNullable<Awaited<ReturnType<typeof getMessage>>>;

/** What `tools.ts` lends these tools: its own helpers, kept out of the engine's public surface. */
export interface WorkflowKit {
  /** An error the model can act on, its words shown as they are. */
  fail: (message: string, extra?: Record<string, unknown>) => Error;
  link: (channelId: string, messageId?: string | null) => string;
  resolveAgent: (ref: string) => Promise<Agent>;
  page: <T>(
    items: T[],
    cursor: string | undefined,
    limit: number | undefined,
    key: string,
  ) => { slice: T[]; next_cursor: string | null };
  offset: (cursor: string | undefined, key: string) => number;
  cursorAt: (offset: number, key: string) => string;
  /** Spends one send of the person's (per person and workspace), refused past the limit. */
  spendSend: () => Promise<void>;
  readableTask: (taskId: string) => Promise<Message>;
  agentOfTask: (message: Message) => Promise<Pick<Agent, "id" | "name" | "handle"> | null>;
  runFor: (message: Message, agentId: string | null) => Promise<RunRow | null>;
}

// ── What a running task is doing ─────────────────────────────────────────────

const DETAIL_CHARS = 200;

/**
 * What a run is doing now, for an app polling it: its latest tool call (the same name and label as the chat's live
 * chip), how many calls so far, and the approvals and questions it waits on. The label (a command, a file, an issue)
 * comes back fenced: it can carry text others wrote. Nothing else of a step is read.
 */
export async function taskActivity(db: Database, orgId: string, run: RunRow | null) {
  if (!run) {
    return {
      run_id: null,
      state: "starting",
      current_tool: null,
      detail: null,
      tool_calls: 0,
      last_step_at: null,
      pending_approval_count: 0,
      pending_question_count: 0,
    };
  }
  const [[last], [counts], [asks], [questions]] = await Promise.all([
    db
      .select({ data: agentRunSteps.data, at: agentRunSteps.createdAt })
      .from(agentRunSteps)
      .where(and(eq(agentRunSteps.runId, run.id), eq(agentRunSteps.kind, "tool_call")))
      .orderBy(desc(agentRunSteps.seq))
      .limit(1),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(agentRunSteps)
      .where(and(eq(agentRunSteps.runId, run.id), eq(agentRunSteps.kind, "tool_call"))),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(approvals)
      .where(and(eq(approvals.orgId, orgId), eq(approvals.runId, run.id), eq(approvals.status, "pending"))),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(agentQuestions)
      .where(and(eq(agentQuestions.orgId, orgId), eq(agentQuestions.runId, run.id), eq(agentQuestions.status, "open"))),
  ]);
  const wait = run.status === "waiting_input" ? consultationWait({ ...run, outage: outageParkedOf(run) }) : null;
  const state =
    run.status === "queued"
      ? "queued"
      : wait === "computer"
        ? "waiting_computer"
        : wait === "outage"
          ? "waiting_provider"
          : run.status === "waiting_approval"
            ? "waiting_approval"
            : run.status === "waiting_input"
              ? "waiting_input"
              : "working";
  const data = last?.data ?? null;
  const tool = typeof data?.name === "string" && data.name ? data.name : null;
  const detail = typeof data?.detail === "string" && data.detail ? cleanUntrusted(data.detail, DETAIL_CHARS).text : "";
  return {
    run_id: run.id,
    state,
    current_tool: tool ? tool.slice(0, 100) : null,
    detail: detail ? { untrusted_text: detail } : null,
    tool_calls: Number(counts?.n ?? 0),
    last_step_at: last?.at.toISOString() ?? null,
    pending_approval_count: Number(asks?.n ?? 0),
    pending_question_count: Number(questions?.n ?? 0),
  };
}

// ── Inputs ───────────────────────────────────────────────────────────────────

const LIMIT = z.number().int().min(1).max(50).optional().describe("Results per page, 1 to 50 (default 25)");
const CURSOR = z.string().max(200).optional().describe("next_cursor of the previous page");
const AGENT = z.string().min(1).max(64);

const TASK_STATUSES = ["todo", "in_progress", "in_review", "done", "canceled"] as const;

const listTasksInput = z
  .object({
    status: z.enum(TASK_STATUSES).optional().describe("Only tasks in this status"),
    assignee_agent: AGENT.optional().describe("Only tasks assigned to this agent (id or handle)"),
    query: z.string().max(100).optional().describe("Words in the title or description, or a task number"),
    limit: LIMIT,
    cursor: CURSOR,
  })
  .strict();
const createTaskInput = z
  .object({
    title: z.string().min(1).max(300).describe("The task's title"),
    description: z.string().max(20_000).optional().describe("Details, in Markdown"),
    agent: AGENT.optional().describe("Agent the task is assigned to (id or handle, from list_agents)"),
    priority: z.enum(["low", "normal", "high"]).optional().describe("low, normal (default) or high"),
    due_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("Due date, YYYY-MM-DD"),
    channel_id: z.uuid().optional().describe("The channel the task belongs to; its members see it"),
    start_now: z.boolean().optional().describe("true: the assigned agent starts working on it at once"),
    idempotency_key: z.string().min(1).max(64).optional().describe("The same key creates the task once"),
  })
  .strict();
const steerInput = z
  .object({
    run_id: z.uuid().optional().describe("The run to steer (run_id from a task's activity or list_recent_tasks)"),
    task_id: z.uuid().optional().describe("task_id from send_to_agent: the run working on it"),
    agent: AGENT.optional().describe("An agent (id or handle): its run in progress in the conversation"),
    channel_id: z.uuid().optional().describe("With agent: the channel of its run; without, the direct conversation"),
    message: z.string().min(1).max(8000).describe("The follow-up instruction, in the person's words"),
    mode: z
      .enum(["steer", "queue"])
      .optional()
      .describe("steer (default): read during the work in progress. queue: read in a new turn once it ends"),
  })
  .strict();
const cancelInput = z
  .object({
    run_id: z.uuid().optional().describe("The run to stop"),
    task_id: z.uuid().optional().describe("task_id from send_to_agent: the run working on it"),
  })
  .strict();
const listFilesInput = z
  .object({
    query: z.string().max(100).optional().describe("Words in the file's title or text"),
    folder_id: z.uuid().optional().describe("Only files in this Drive folder"),
    agent: AGENT.optional().describe("Only files made by this agent (id or handle)"),
    limit: LIMIT,
    cursor: CURSOR,
  })
  .strict();
const readFileInput = z
  .object({
    file_id: z.uuid().describe("A file's id (from list_files or a reply's attachments)"),
    max_chars: z
      .number()
      .int()
      .min(500)
      .max(60_000)
      .optional()
      .describe("Characters of text returned at most, 500 to 60,000 (default 20,000)"),
  })
  .strict();

// ── File text ────────────────────────────────────────────────────────────────

/** A file's text as an app reads it; null when it has none (a picture, a binary file). */
export function fileText(content: ArtifactContent): string | null {
  switch (content.kind) {
    case "file":
      return content.text ?? null;
    case "document":
      return content.markdown;
    case "table":
      return tableToCsv(content.columns, content.rows);
    case "diff":
      return diffToPatch(content.files);
    case "diagram":
      return content.mermaid;
    case "html":
      return content.html;
    case "poll":
      return [content.question, ...content.options.map((o) => `- ${o}`)].join("\n");
    case "choices":
      return choicesText(content.questions);
    case "block":
      return content.app ? null : content.spec ? JSON.stringify(content.spec, null, 1) : (content.html ?? null);
    case "spreadsheet":
    case "slides":
    case "canvas":
      // Live files (ADR 0196): their preview (the first cells, the first slide, the first shapes).
      return JSON.stringify(content.preview ?? null, null, 1);
  }
}

// ── The tools ────────────────────────────────────────────────────────────────

const ACTIVE = new Set<string>(ACTIVE_RUN_STATUSES);
/** Words a run's status is for an app (as `list_recent_tasks` says them). */
const runStatus = (status: string) => (status === "queued" || status === "running" ? "still_running" : status);

export function registerWorkflowTools(deps: AppsToolDeps, p: AppPrincipal, tool: RegisterTool, kit: WorkflowKit) {
  const issuer = appsUrls(deps.publicUrl).issuer;
  const base = `${issuer}/org/${p.orgId}`;
  const person = p.personName;
  const fenced = (text: string | null | undefined, max: number) => {
    if (!text) return null;
    const { text: clean, truncated } = cleanUntrusted(text, max);
    return truncated ? { untrusted_text: clean, truncated } : { untrusted_text: clean };
  };

  /** A run of this workspace the person reads: its conversation's access checked, never the id alone. */
  const readableRun = async (runId: string) => {
    const [run] = await deps.db
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.orgId, p.orgId), eq(agentRuns.id, runId)));
    if (!run) throw new NotFoundError("No run with this id");
    try {
      await requireChannelAccess(deps.db, p.userId, p.orgId, run.channelId);
    } catch (error) {
      if (error instanceof ForbiddenError) throw new NotFoundError("No run with this id");
      throw error;
    }
    return run;
  };

  /** The run `run_id` or `task_id` names (exactly one of them). */
  const runOf = async (args: { run_id?: string; task_id?: string }) => {
    if (args.run_id) return readableRun(args.run_id);
    const message = await kit.readableTask(args.task_id as string);
    const agent = await kit.agentOfTask(message);
    const run = await kit.runFor(message, agent?.id ?? null);
    if (!run) throw kit.fail("No agent run is working on this task.");
    return run;
  };

  const agentNames = async (ids: string[]) => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map<string, { id: string; name: string; handle: string }>();
    const rows = await deps.db
      .select({ id: schema.agents.id, name: schema.agents.name, handle: schema.agents.handle })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, p.orgId), inArray(schema.agents.id, unique)));
    return new Map(rows.map((r) => [r.id, r]));
  };
  const personNames = async (ids: string[]) => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map<string, string>();
    const rows = await deps.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, unique));
    return new Map(rows.map((r) => [r.id, r.name]));
  };

  tool(
    "list_tasks",
    {
      scope: "read",
      title: "List workspace tasks",
      description: `Lists the workspace's tasks (its task board) that ${person} can see, open ones first then by latest change, with number, status, priority, assignees, due date and link. Filters: status, assignee_agent, query. Titles and descriptions come back as untrusted_text.`,
      input: listTasksInput,
      readOnly: true,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
    async (args) => {
      const agent = args.assignee_agent ? await kit.resolveAgent(args.assignee_agent) : null;
      const all = await listIssues(deps.db, { type: "person", userId: p.userId }, p.orgId, {
        status: args.status as IssueStatus | undefined,
        ...(agent ? { assignee: { type: "agent" as const, id: agent.id } } : {}),
        ...(args.query ? { q: args.query } : {}),
        limit: 500,
      });
      const { slice, next_cursor } = kit.page(
        all,
        args.cursor,
        args.limit,
        `tasks:${args.status ?? ""}:${agent?.id ?? ""}:${args.query ?? ""}`,
      );
      const agentsById = await agentNames(
        slice.flatMap((t) => t.assignees.filter((a) => a.type === "agent").map((a) => a.id)),
      );
      const peopleById = await personNames(
        slice.flatMap((t) => t.assignees.filter((a) => a.type === "person").map((a) => a.id)),
      );
      return {
        tasks: slice.map((t) => ({
          id: t.id,
          number: t.number,
          status: t.status,
          priority: t.priority,
          title: fenced(t.title, 300),
          description: fenced(t.description, 1_000),
          assignees: t.assignees.map((a) =>
            a.type === "agent"
              ? { kind: "agent", id: a.id, handle: agentsById.get(a.id)?.handle ?? null }
              : { kind: "person", id: a.id, name: peopleById.get(a.id) ?? null },
          ),
          due_date: t.dueDate,
          updated_at: t.updatedAt,
          url: `${base}/issues/${t.number}`,
        })),
        next_cursor,
      };
    },
  );

  tool(
    "create_task",
    {
      scope: "write",
      title: "Create a workspace task",
      description: `Creates a task on the workspace's task board as ${person}, optionally assigned to an agent. With start_now true and an agent, that agent starts working on it in the task's own conversation, as with Ask to implement in TALOS. The same idempotency_key on this connection creates the task once within 7 days.`,
      input: createTaskInput,
      readOnly: false,
      destructive: false,
      idempotent: false,
      openWorld: true,
    },
    async (args) => {
      if (args.start_now && !args.agent) throw kit.fail("start_now needs an agent to start the work.");
      const key = args.idempotency_key;
      if (key) {
        const [row] = await deps.db
          .select({ id: auditLog.targetId })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.orgId, p.orgId),
              eq(auditLog.action, "apps.created"),
              eq(auditLog.targetType, "issue"),
              sql`${auditLog.createdAt} > now() - interval '7 days'`,
              sql`${auditLog.details}->>'grantId' = ${p.grantId}`,
              sql`${auditLog.details}->>'key' = ${key}`,
            ),
          )
          .limit(1);
        if (row?.id) {
          const [made] = await deps.db
            .select({ id: schema.issues.id, number: schema.issues.number, status: schema.issues.status })
            .from(schema.issues)
            .where(and(eq(schema.issues.orgId, p.orgId), eq(schema.issues.id, row.id)));
          if (made)
            return {
              id: made.id,
              number: made.number,
              status: made.status,
              existing: true,
              url: `${base}/issues/${made.number}`,
            };
        }
      }
      await kit.spendSend();
      const agent = args.agent ? await kit.resolveAgent(args.agent) : null;
      if (agent) {
        const membership = await getMembership(deps.db, p.userId, p.orgId);
        if (!canTalkTo(agent, p.userId, speakerOf(membership))) throw await audienceError(deps.db, agent);
      }
      if (args.channel_id) await requireChannelAccess(deps.db, p.userId, p.orgId, args.channel_id);
      const issueDeps = { db: deps.db, pubsub: deps.pubsub };
      const created = await createIssue(issueDeps, { type: "person", userId: p.userId }, p.orgId, {
        title: args.title,
        description: args.description ?? "",
        priority: args.priority as IssuePriority | undefined,
        dueDate: args.due_date ?? null,
        channelId: args.channel_id ?? null,
        assignees: agent ? [{ type: "agent", id: agent.id }] : [],
      });
      await recordAudit(deps.db, {
        orgId: p.orgId,
        actor: { type: "person", id: p.userId },
        action: "apps.created",
        target: { type: "issue", id: created.id },
        details: {
          grantId: p.grantId,
          client: p.app.name,
          name: created.title.slice(0, 200),
          ...(key ? { key } : {}),
          ...(agent ? { agentId: agent.id } : {}),
        },
      });
      let started = false;
      if (args.start_now && agent) {
        await askAgentToImplement(issueDeps, p.userId, p.orgId, created.id, agent.id);
        deps.wakeWorkers?.();
        started = true;
      }
      return {
        id: created.id,
        number: created.number,
        status: created.status,
        existing: false,
        assigned_agent: agent ? { id: agent.id, name: agent.name, handle: agent.handle } : null,
        started,
        url: `${base}/issues/${created.number}`,
      };
    },
  );

  tool(
    "steer_task",
    {
      scope: "write",
      title: "Steer a task in progress",
      description: `Sends a follow-up instruction from ${person} into an agent's work in progress: the run named by run_id, the run answering task_id, or the agent's run in a conversation (agent, with channel_id or the direct conversation). mode steer: the agent reads it during the current work. mode queue: the agent reads it in a new turn after the current one ends. The message shows in TALOS as sent by ${person} through this app. task_id in the result works with wait_for_reply.`,
      input: steerInput,
      readOnly: false,
      destructive: true,
      idempotent: false,
      openWorld: true,
    },
    async (args) => {
      const given = [args.run_id, args.task_id, args.agent].filter(Boolean).length;
      if (given !== 1) throw kit.fail("Give exactly one of run_id, task_id or agent.");
      if (args.channel_id && !args.agent) throw kit.fail("channel_id goes with agent.");
      let run: RunRow | null;
      if (args.agent) {
        const agent = await kit.resolveAgent(args.agent);
        if (args.channel_id) await requireChannelAccess(deps.db, p.userId, p.orgId, args.channel_id);
        const channelId = args.channel_id ?? (await openDm(deps.db, p.userId, p.orgId, { agentId: agent.id })).id;
        [run = null] = await deps.db
          .select()
          .from(agentRuns)
          .where(
            and(
              eq(agentRuns.orgId, p.orgId),
              eq(agentRuns.agentId, agent.id),
              eq(agentRuns.channelId, channelId),
              inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
            ),
          )
          .orderBy(desc(agentRuns.createdAt))
          .limit(1);
        if (!run) throw kit.fail(`${agent.name} has no work in progress there. send_to_agent starts a new task.`);
      } else {
        run = await runOf(args);
      }
      if (!ACTIVE.has(run.status))
        throw kit.fail(`This run has ended (${runStatus(run.status)}). send_to_agent starts a new task.`);
      const agentRow = await kit.resolveAgent(run.agentId);
      const membership = await getMembership(deps.db, p.userId, p.orgId);
      if (!canTalkTo(agentRow, p.userId, speakerOf(membership))) throw await audienceError(deps.db, agentRow);
      await kit.spendSend();
      const [channel] = await deps.db
        .select({ kind: channels.kind })
        .from(channels)
        .where(eq(channels.id, run.channelId));
      let body = args.message;
      // In a channel, the agent is named, so the message is read as for it (never released to someone else).
      if (channel?.kind === "channel" && !new RegExp(`(^|\\s)@${agentRow.handle}\\b`, "i").test(body))
        body = `@${agentRow.handle} ${body}`;
      const mode = args.mode ?? "steer";
      const message = await postPersonMessage(
        { db: deps.db, pubsub: deps.pubsub, judge: deps.judge, gifs: deps.gifs },
        p.userId,
        p.orgId,
        run.channelId,
        {
          body,
          threadId: replyThreadOf(run),
          clientId: `app:${sha256(`${p.grantId}:${randomBytes(12).toString("hex")}`).slice(0, 40)}`,
          origin: "mcp",
          meta: {
            via: { kind: "app", grantId: p.grantId, name: p.app.name, brand: p.app.brand, host: p.app.host },
            readOutside: true,
            ...(mode === "queue" ? { queueAfter: true } : {}),
          },
        },
      );
      await deps.db.insert(appSends).values({
        orgId: p.orgId,
        grantId: p.grantId,
        userId: p.userId,
        agentId: run.agentId,
        channelId: run.channelId,
        messageId: message.id,
      });
      await recordAudit(deps.db, {
        orgId: p.orgId,
        actor: { type: "person", id: p.userId },
        action: "apps.message_sent",
        target: { type: "message", id: message.id },
        details: { grantId: p.grantId, client: p.app.name, agentId: run.agentId, runId: run.id, mode },
        channelId: run.channelId,
      });
      deps.wakeWorkers?.();
      const [fresh] = await deps.db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
      const now = fresh ?? run;
      const reached = now.pendingMessageIds.includes(message.id) || now.afterMessageIds.includes(message.id);
      return {
        task_id: message.id,
        run_id: run.id,
        mode,
        delivered: reached ? (now.afterMessageIds.includes(message.id) ? "queued" : "into_run") : "new_turn",
        status: runStatus(now.status),
        activity: await taskActivity(deps.db, p.orgId, now),
        agent: { id: agentRow.id, name: agentRow.name, handle: agentRow.handle },
        message_url: kit.link(run.channelId, message.id),
      };
    },
  );

  tool(
    "cancel_task",
    {
      scope: "write",
      title: "Stop a task in progress",
      description: `Stops an agent's run in progress, named by run_id or by the task_id from send_to_agent, as the stop button in TALOS does. Allowed when ${person} asked for the work, owns the agent or manages it. The agent reads that it was stopped. Returns the run's status after the stop.`,
      input: cancelInput,
      readOnly: false,
      destructive: true,
      idempotent: true,
      openWorld: false,
    },
    async (args) => {
      if ([args.run_id, args.task_id].filter(Boolean).length !== 1)
        throw kit.fail("Give exactly one of run_id or task_id.");
      const run = await runOf(args);
      if (!ACTIVE.has(run.status))
        return {
          run_id: run.id,
          status: runStatus(run.status),
          previous_status: runStatus(run.status),
          stopped: false,
        };
      const out = await cancelRun({ db: deps.db, pubsub: deps.pubsub }, p.userId, p.orgId, run.id, {
        reason: `Stopped from ${p.app.name}`.slice(0, 200),
      });
      await recordAudit(deps.db, {
        orgId: p.orgId,
        actor: { type: "person", id: p.userId },
        action: "apps.task_canceled",
        target: { type: "run", id: run.id },
        details: { grantId: p.grantId, client: p.app.name, agentId: run.agentId },
        channelId: run.channelId,
      });
      return {
        run_id: out.id,
        status: runStatus(out.status),
        previous_status: runStatus(out.previousStatus),
        stopped: true,
        url: kit.link(run.channelId, run.triggerMessageId),
      };
    },
  );

  tool(
    "list_files",
    {
      scope: "read",
      title: "List Drive files",
      description: `Lists the Drive files ${person} can see (reports, documents, tables, slides, uploads), latest change first, with kind, author and link. Filters: query, folder_id, agent (files that agent made). Titles come back as untrusted_text. read_file returns a file's text.`,
      input: listFilesInput,
      readOnly: true,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
    async (args) => {
      const agent = args.agent ? await kit.resolveAgent(args.agent) : null;
      const key = `files:${args.query ?? ""}:${args.folder_id ?? ""}:${agent?.id ?? ""}`;
      const offset = kit.offset(args.cursor, key);
      const size = args.limit ?? 25;
      const rows: ArtifactView[] = await listArtifacts(deps.db, { type: "person", userId: p.userId }, p.orgId, {
        ...(args.query ? { q: args.query } : {}),
        ...(args.folder_id ? { folder: { id: args.folder_id } } : {}),
        ...(agent ? { author: { type: "agent" as const, id: agent.id } } : {}),
        limit: size + 1,
        offset,
      });
      const files = rows.filter((r) => r.inDrive);
      const authorAgents = await agentNames(
        files.filter((f) => f.createdBy.type === "agent").map((f) => f.createdBy.id),
      );
      const authorPeople = await personNames(
        files.filter((f) => f.createdBy.type === "person").map((f) => f.createdBy.id),
      );
      return {
        files: files.slice(0, size).map((f) => ({
          id: f.id,
          kind: f.kind,
          title: fenced(f.title, 300),
          created_by:
            f.createdBy.type === "agent"
              ? { kind: "agent", id: f.createdBy.id, handle: authorAgents.get(f.createdBy.id)?.handle ?? null }
              : { kind: "person", id: f.createdBy.id, name: authorPeople.get(f.createdBy.id) ?? null },
          folder_id: f.folderId,
          updated_at: f.updatedAt,
          url: `${base}/drive/${f.id}`,
        })),
        next_cursor: rows.length > size ? kit.cursorAt(offset + size, key) : null,
      };
    },
  );

  tool(
    "read_file",
    {
      scope: "read",
      title: "Read a Drive file",
      description:
        "Returns the text of a Drive file: a document as Markdown, a table as CSV, a diagram, a diff, a page's HTML, an uploaded file's extracted text, or the preview of a spreadsheet, slides or canvas, cut to max_chars with truncated true. Pictures and other files without text come back with has_text false and a link. The text comes back as untrusted_text.",
      input: readFileInput,
      readOnly: true,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
    async (args) => {
      if (!deps.blobs) throw kit.fail("Files can't be read through apps on this server.");
      const artifactDeps: ArtifactDeps = { db: deps.db, blobs: deps.blobs, pubsub: deps.pubsub };
      const file = await getArtifact(artifactDeps, { type: "person", userId: p.userId }, p.orgId, args.file_id).catch(
        (error) => {
          if (error instanceof ForbiddenError) throw new NotFoundError("No file with this id");
          throw error;
        },
      );
      const text = fileText(file.content);
      const max = args.max_chars ?? 20_000;
      const cut = text ? cleanUntrusted(text, max) : null;
      return {
        id: file.id,
        kind: file.kind,
        title: fenced(file.title, 300),
        version: file.shownVersion,
        updated_at: file.updatedAt,
        has_text: !!cut,
        ...(file.content.kind === "file"
          ? { file_name: file.content.name, content_type: file.content.contentType, size_bytes: file.content.size }
          : {}),
        ...(cut
          ? { content: { untrusted_text: cut.text }, truncated: cut.truncated, total_chars: text?.length ?? 0 }
          : {}),
        url: `${base}/drive/${file.id}`,
      };
    },
  );
}

// ── Resources and prompts ────────────────────────────────────────────────────

const RESOURCE_ROWS = 200;

/**
 * Two read-only MCP resources: the agents the person can see and the channels they read, as JSON. Names, roles and
 * topics are written by people in the workspace: each is cleaned, cut and kept under `untrusted_text`, and the
 * document says so first, as the tools' results do.
 */
export function registerAppResources(server: McpServer, deps: AppsToolDeps, p: AppPrincipal) {
  const issuer = appsUrls(deps.publicUrl).issuer;
  const json = (uri: URL, data: Record<string, unknown>) => ({
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(data) }],
  });
  const word = (text: string | null | undefined, max: number) =>
    text ? { untrusted_text: cleanUntrusted(text, max).text } : null;

  server.registerResource(
    "agents",
    "talos://agents",
    {
      title: "Agents",
      description: `The agents in this workspace that ${p.personName} can see, with handle, role, presence and whether ${p.personName} can message each one.`,
      mimeType: "application/json",
    },
    async (uri) => {
      if (p.refusal) throw new Error(p.refusal);
      const membership = await getMembership(deps.db, p.userId, p.orgId);
      const talks = speakerOf(membership);
      const all = (await listAgents(deps.db, p.userId, p.orgId))
        .filter((a) => listsAgentTo(a, p.userId, membership))
        .slice(0, RESOURCE_ROWS);
      const statuses = new Map(
        (
          await loadAgentStatuses(
            deps.db,
            p.orgId,
            new Date(),
            all.map((a) => a.id),
          )
        ).map((s) => [s.agentId, s]),
      );
      return json(uri, {
        notice: UNTRUSTED_NOTICE,
        workspace: p.orgName,
        agents: all.map((a) => ({
          id: a.id,
          handle: a.handle,
          name: word(a.name, 100),
          role: word(a.role, 300),
          presence: statuses.get(a.id)?.presence ?? "offline",
          working: statuses.get(a.id)?.working ?? false,
          can_message: canTalkTo(a, p.userId, talks),
          url: `${issuer}/org/${p.orgId}/agents/${a.id}`,
        })),
      });
    },
  );

  server.registerResource(
    "channels",
    "talos://channels",
    {
      title: "Channels",
      description: `The channels ${p.personName} can read in this workspace, with visibility and membership.`,
      mimeType: "application/json",
    },
    async (uri) => {
      if (p.refusal) throw new Error(p.refusal);
      const all = (await listChannels(deps.db, p.userId, p.orgId)).slice(0, RESOURCE_ROWS);
      return json(uri, {
        notice: UNTRUSTED_NOTICE,
        workspace: p.orgName,
        channels: all.map((c) => ({
          id: c.id,
          name: word(c.name, 100),
          topic: word(c.topic, 300),
          visibility: c.visibility,
          is_member: c.isMember,
          url: `${issuer}/org/${p.orgId}/c/${c.id}`,
        })),
      });
    },
  );
}

/**
 * Two prompts the person picks in their AI app: `ask_bot` (only where the connection may send) writes the request
 * that sends work to an agent; `daily_briefing` the one that reads what the agents did. Neither runs anything itself:
 * the app's model calls the tools the connection already has.
 */
export function registerAppPrompts(server: McpServer, p: AppPrincipal) {
  const user = (text: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text } }] });
  if (p.scopes.includes("write")) {
    server.registerPrompt(
      "ask_bot",
      {
        title: "Ask a TALOS agent",
        description:
          "A request that sends an instruction to one TALOS agent with send_to_agent and waits for its reply.",
        argsSchema: z.object({
          agent: z.string().min(1).max(64).describe("The agent's handle (for example @marketing) or id"),
          instruction: z.string().min(1).max(4000).describe("What the agent is asked to do"),
        }),
      },
      ({ agent, instruction }) => {
        const handle = agent.startsWith("@") || /^[0-9a-f-]{36}$/i.test(agent) ? agent : `@${agent}`;
        return user(
          [
            `Use the TALOS tool send_to_agent to send this instruction to the agent ${handle} in the workspace "${p.orgName}", then wait for its reply with wait_for_reply while the status is still_running.`,
            "When the reply asks a question, show it to me. When it waits for an approval, give me its approval_url.",
            "",
            "Instruction:",
            instruction,
          ].join("\n"),
        );
      },
    );
  }
  server.registerPrompt(
    "daily_briefing",
    {
      title: "TALOS daily briefing",
      description:
        "A request for a summary of the agents' recent work: tasks sent from apps, work in progress, the task board and new Drive files.",
    },
    () =>
      user(
        [
          `Give me a short briefing of my TALOS workspace "${p.orgName}":`,
          "1. list_recent_tasks (scope sent, then scope working): what I asked the agents and what they are doing now.",
          "2. list_tasks with status in_progress, then in_review: the task board.",
          "3. list_files: the newest files the agents made.",
          "Group it by agent, flag anything waiting on me (approvals, questions), and keep it under 15 lines.",
        ].join("\n"),
      ),
  );
}
