import {
  isT3CodeToolName,
  type PubSub,
  T3_CODE_LIMITS,
  T3_CODE_PROTOCOL,
  type T3CodeCallReply,
  type T3CodeStatusReply,
  type T3CodeToolName,
} from "@talos/adapters";
import { getAgentCached } from "../agents";
import { recordAudit } from "../audit";
import { ToolOffError } from "../errors";
import { callWhenBack, type MachineCaller, MachineRequestError } from "../machine-hub";
import { MachineOfflineError, MachinePausedError } from "../machines";
import { personBehindCall } from "../requester";
import { isRightHand } from "../right-hand";
import { machineScope, toolMachineId } from "../right-hand-seats";
import { SANDBOX_SCOPE } from "../sandbox-scope";
import { grantedScopeKeys, grantKey, toolAllowScope } from "../tools/scopes";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { untrustedBlock } from "../untrusted";
import { authorizedT3Accounts } from "./accounts";
import { isT3CoderAgent } from "./eligible";

const T3_TOOL_NAMES = [
  "t3_status",
  "t3_capabilities",
  "t3_ensure_project",
  "t3_launch_thread",
  "t3_send_thread",
  "t3_wait_thread",
  "t3_read_thread",
  "t3_interrupt_thread",
  "t3_call",
] as const;

/** Whether `name` is one of the `t3_*` tools this source lists (ADR doug-0137). */
export const isT3Tool = (name: string) => (T3_TOOL_NAMES as readonly string[]).includes(name);

/** Read-only T3 Code MCP tools that never mutate repos, threads, or external PRs. */
export const T3_READONLY_MCP_TOOLS = new Set<string>([
  "orchestrator_capabilities",
  "t3_environment_read",
  "t3_project_list",
  "t3_project_read",
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_search",
  "t3_worktree_list",
  "pull_request_read",
  "pull_request_list",
  "ci_logs",
]);

/** T3 Code MCP tools whose outputs contain repository/log/thread content framed as untrusted data. */
const T3_UNTRUSTED_MCP_TOOLS = new Set<string>([
  "t3_thread_read",
  "t3_thread_list",
  "t3_thread_search",
  "t3_pending_request",
  "pull_request_read",
  "pull_request_list",
  "ci_logs",
]);

const RUN_CODE_DEPENDENCY = { name: "run_code", scope: SANDBOX_SCOPE } as const;
const MAX_WAIT_MS = 180_000;
const DEFAULT_WAIT_MS = 60_000;
const RUNNER_CALL_BUFFER_MS = 15_000;
const UNTRUSTED_CAP = 32_000;

export interface T3CodeToolSourceDeps {
  machines?: MachineCaller;
  pubsub?: PubSub;
}

interface ResolvedTarget {
  hub: MachineCaller;
  machineId: string;
  machineName: string;
  agentScope: Awaited<ReturnType<typeof machineScope>>;
  requesterUserId: string | null;
  accounts: Awaited<ReturnType<typeof authorizedT3Accounts>>;
}

function asObject(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function asNonEmptyString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function clampWaitMs(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return DEFAULT_WAIT_MS;
  return Math.min(MAX_WAIT_MS, Math.max(1000, Math.round(v)));
}

function formatReplyPayload(reply: T3CodeCallReply, untrustedSource?: string): string {
  const payload = reply.text?.trim()
    ? reply.text
    : reply.data !== undefined
      ? JSON.stringify(reply.data, null, 2)
      : reply.error || (reply.ok ? "ok" : "T3 Code call failed");
  if (!untrustedSource) return payload.slice(0, T3_CODE_LIMITS.maxTextChars);
  return untrustedBlock(untrustedSource, payload, UNTRUSTED_CAP);
}

function explainT3Error(err: unknown, machineId: string, machineName: string): ToolOutput {
  if (err instanceof ToolOffError) {
    return { content: err.message, isError: true, data: { toolOff: err.toolOff } };
  }
  if (err instanceof MachineOfflineError || err instanceof MachinePausedError) {
    return { content: err.message, isError: true };
  }
  if (err instanceof MachineRequestError) {
    if (err.code === "not_allowed") {
      return {
        content: `Commands are turned off on "${machineName}". Its owner can enable Commands in Preferences -> Tools, or you can use non-machine tools.`,
        isError: true,
        data: { toolOff: { machineId, tool: "commands" } },
      };
    }
    if (err.code === "unsupported") {
      return {
        content: `${err.message} Continue with run_code / start_task on the computer instead.`,
        isError: true,
        data: { fallback: "run_code" },
      };
    }
    return { content: err.message, isError: true };
  }
  return { content: err instanceof Error ? err.message : String(err), isError: true };
}

/**
 * Provides `t3_*` engineering orchestration tools to eligible coding agents (`junin` and `isCoderRole`) when their
 * connected computer supports `T3_CODE_PROTOCOL` (`78`). Older runners cleanly omit these tools without error.
 */
export function createT3CodeToolSource(deps: T3CodeToolSourceDeps): ToolSource {
  const hub = deps.machines;

  async function resolveTarget(ctx: ToolContext): Promise<ResolvedTarget> {
    if (!hub) throw new Error("Connected computers are not available on this server.");
    const agent = await getAgentCached(ctx.db, ctx.orgId, ctx.agentId);
    if (!agent || isRightHand(agent) || !isT3CoderAgent(agent)) {
      throw new Error("T3 Code orchestration tools are only available to coding agents.");
    }
    const machineId = await toolMachineId(ctx.db, agent);
    if (!machineId) throw new Error("No computer is connected for this coding agent.");
    const status = await hub.status(machineId);
    if (!status || status.orgId !== ctx.orgId) {
      throw new Error("This agent's computer is no longer connected.");
    }
    if (!status.online) throw new MachineOfflineError(status.name, status.kind);
    if (status.protocol < T3_CODE_PROTOCOL) {
      throw new Error(
        `The runner on "${status.name}" (protocol ${status.protocol}) needs to be updated to protocol ${T3_CODE_PROTOCOL}+ for T3 Code orchestration.`,
      );
    }
    const requesterUserId = await personBehindCall(ctx);
    const [agentScope, accounts] = await Promise.all([
      machineScope(hub, ctx, machineId),
      authorizedT3Accounts(ctx.db, {
        orgId: ctx.orgId,
        machineId,
        requesterUserId,
        agentOwnerUserId: agent.ownerUserId,
      }),
    ]);
    return {
      hub,
      machineId,
      machineName: status.name,
      agentScope,
      requesterUserId,
      accounts,
    };
  }

  async function audit(
    ctx: ToolContext,
    target: ResolvedTarget,
    toolName: string,
    extra: Record<string, unknown>,
  ): Promise<void> {
    await recordAudit(ctx.db, {
      orgId: ctx.orgId,
      actor: { type: "agent", id: ctx.agentId },
      action: `t3.${toolName}`,
      target: { type: "machine", id: target.machineId },
      runId: ctx.runId || null,
      channelId: ctx.channelId || null,
      onBehalfOfUserId: target.requesterUserId,
      // Store only non-secret operational metadata (tool/thread/status); never log prompts or tokens.
      details: extra,
    }).catch(() => undefined);
  }

  async function runStatus(
    ctx: ToolContext,
    target: ResolvedTarget,
    opts: { ensureRunning?: boolean; includeCapabilities?: boolean },
  ): Promise<T3CodeStatusReply> {
    return callWhenBack(
      target.hub,
      target.machineId,
      () =>
        target.hub.call(
          target.machineId,
          {
            op: "t3.status",
            agent: target.agentScope,
            accounts: target.accounts,
            ensureRunning: opts.ensureRunning,
            includeCapabilities: opts.includeCapabilities,
          },
          { signal: ctx.signal },
        ),
      ctx.signal,
    );
  }

  async function runCall(
    ctx: ToolContext,
    target: ResolvedTarget,
    mcpTool: T3CodeToolName,
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T3CodeCallReply> {
    return callWhenBack(
      target.hub,
      target.machineId,
      () =>
        target.hub.call(
          target.machineId,
          {
            op: "t3.call",
            agent: target.agentScope,
            tool: mcpTool,
            arguments: args,
            accounts: target.accounts,
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          },
          { signal: ctx.signal },
        ),
      ctx.signal,
    );
  }

  const definitions: ToolDefinition[] = [
    {
      name: "t3_status",
      description:
        "Ensure T3 Code is running for this agent, mirror authorized TALOS AI accounts into it, and inspect synced providers/capabilities.",
      inputSchema: {
        type: "object",
        properties: {
          ensure_running: { type: "boolean", description: "Start headless t3 serve if not running (default true)." },
          include_capabilities: {
            type: "boolean",
            description: "Also fetch orchestrator_capabilities (default false).",
          },
        },
        additionalProperties: false,
      },
      scope: SANDBOX_SCOPE,
      needs: RUN_CODE_DEPENDENCY,
      looksOnly: () => true,
      describe: () => ({ title: "Check T3 Code status" }),
      async execute(input, ctx) {
        let target: ResolvedTarget | undefined;
        try {
          target = await resolveTarget(ctx);
          const status = await runStatus(ctx, target, {
            ensureRunning: input.ensure_running !== false,
            includeCapabilities: input.include_capabilities === true,
          });
          await audit(ctx, target, "t3_status", {
            installed: status.installed,
            running: status.running,
            syncedCount: status.syncedProviders.filter((p) => p.mode === "synced").length,
          });
          return {
            content: JSON.stringify(status, null, 2),
            isError: Boolean(status.error && !status.running),
            data: status as unknown as Record<string, unknown>,
          };
        } catch (err) {
          return explainT3Error(err, target?.machineId ?? "", target?.machineName ?? "computer");
        }
      },
    },
    {
      name: "t3_capabilities",
      description:
        "List available providers, providerInstanceIds, models, and runtime options synced into T3 Code from the person's TALOS accounts.",
      inputSchema: {
        type: "object",
        properties: {
          search: { type: "string", description: "Optional model or provider search string." },
        },
        additionalProperties: false,
      },
      scope: SANDBOX_SCOPE,
      needs: RUN_CODE_DEPENDENCY,
      looksOnly: () => true,
      describe: () => ({ title: "Inspect T3 Code capabilities" }),
      async execute(input, ctx) {
        let target: ResolvedTarget | undefined;
        try {
          target = await resolveTarget(ctx);
          const search = asNonEmptyString(input.search);
          const reply = await runCall(ctx, target, "orchestrator_capabilities", {
            ...(search ? { search } : {}),
          });
          await audit(ctx, target, "t3_capabilities", { ok: reply.ok, mcpTool: "orchestrator_capabilities" });
          return {
            content: JSON.stringify(
              {
                syncedProviders: reply.syncedProviders,
                capabilities: reply.data ?? reply.text,
                ...(reply.error ? { error: reply.error } : {}),
              },
              null,
              2,
            ),
            isError: !reply.ok,
            data: reply as unknown as Record<string, unknown>,
          };
        } catch (err) {
          return explainT3Error(err, target?.machineId ?? "", target?.machineName ?? "computer");
        }
      },
    },
    {
      name: "t3_ensure_project",
      description:
        "Find, register, or clone a repository as a T3 Code project before launching coding threads against it.",
      inputSchema: {
        type: "object",
        properties: {
          workspace_root: { type: "string", description: "Absolute local directory of an existing workspace/repo." },
          title: { type: "string", description: "Project display title when creating or registering." },
          clone_url: { type: "string", description: "Optional Git remote URL to clone first." },
          destination_path: { type: "string", description: "Absolute destination path when cloning." },
        },
        additionalProperties: false,
      },
      scope: SANDBOX_SCOPE,
      needs: RUN_CODE_DEPENDENCY,
      describe: (input) => ({
        title: "Ensure T3 Code project",
        detail: asNonEmptyString(input.title) ?? asNonEmptyString(input.workspace_root),
      }),
      async execute(input, ctx) {
        let target: ResolvedTarget | undefined;
        try {
          target = await resolveTarget(ctx);
          const workspaceRoot = asNonEmptyString(input.workspace_root);
          const title = asNonEmptyString(input.title);
          const cloneUrl = asNonEmptyString(input.clone_url);
          const destinationPath = asNonEmptyString(input.destination_path);

          let rootToRegister = workspaceRoot;
          if (cloneUrl) {
            if (!destinationPath) {
              return { content: "destination_path is required when clone_url is provided.", isError: true };
            }
            const cloned = await runCall(
              ctx,
              target,
              "t3_project_clone",
              { remoteUrl: cloneUrl, destinationPath },
              180_000,
            );
            if (!cloned.ok) {
              await audit(ctx, target, "t3_ensure_project", { mcpTool: "t3_project_clone", ok: false });
              return {
                content: formatReplyPayload(cloned),
                isError: true,
                data: cloned as unknown as Record<string, unknown>,
              };
            }
            rootToRegister = destinationPath;
          }

          if (rootToRegister) {
            const existingList = await runCall(ctx, target, "t3_project_list", {});
            const listObj = asObject(existingList.data);
            const projects = Array.isArray(listObj?.projects)
              ? listObj.projects
              : Array.isArray(existingList.data)
                ? existingList.data
                : [];
            const match = projects.find((p) => {
              const rec = asObject(p);
              return rec?.workspaceRoot === rootToRegister;
            });
            if (match) {
              await audit(ctx, target, "t3_ensure_project", { mcpTool: "t3_project_list", ok: true, reused: true });
              return {
                content: JSON.stringify({ reused: true, project: match }, null, 2),
                data: { reused: true, project: match },
              };
            }
          }

          if (!title && !rootToRegister) {
            const list = await runCall(ctx, target, "t3_project_list", {});
            await audit(ctx, target, "t3_ensure_project", { mcpTool: "t3_project_list", ok: list.ok });
            return {
              content: formatReplyPayload(list),
              isError: !list.ok,
              data: list as unknown as Record<string, unknown>,
            };
          }

          const created = await runCall(ctx, target, "t3_project_create", {
            title:
              title ??
              (rootToRegister ? (rootToRegister.split(/[\\/]/).filter(Boolean).pop() ?? "Project") : "Project"),
            ...(rootToRegister ? { workspaceRoot: rootToRegister, createWorkspaceRootIfMissing: true } : {}),
          });
          await audit(ctx, target, "t3_ensure_project", { mcpTool: "t3_project_create", ok: created.ok });
          return {
            content: formatReplyPayload(created),
            isError: !created.ok,
            data: created as unknown as Record<string, unknown>,
          };
        } catch (err) {
          return explainT3Error(err, target?.machineId ?? "", target?.machineName ?? "computer");
        }
      },
    },
    {
      name: "t3_launch_thread",
      description:
        "Launch an engineering or QA thread inside T3 Code (optionally pinned to a synced model tier and isolated git worktree).",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Short thread title." },
          message: {
            type: "string",
            description:
              "Self-contained engineering brief/spec, including constraints, target files, and build/test checks.",
          },
          project_id: { type: "string", description: "Target T3 Code project id." },
          model_selection: {
            type: "object",
            description: "Optional `{ provider, model, instanceId }` from t3_capabilities / t3_status.",
            additionalProperties: true,
          },
          workspace_strategy: {
            type: "object",
            description: "Optional T3 Code workspace strategy (`root`, `worktree`, or `existing_worktree`).",
            additionalProperties: true,
          },
          interaction_mode: { type: "string", enum: ["default", "plan"] },
          runtime_mode: { type: "string", enum: ["auto", "auto-accept-edits", "approval-required", "full-access"] },
          scratch: { type: "boolean", description: "Launch in an isolated Scratch folder instead of a project." },
        },
        required: ["title", "message"],
        additionalProperties: false,
      },
      scope: SANDBOX_SCOPE,
      needs: RUN_CODE_DEPENDENCY,
      describe: (input) => ({
        title: "Launch T3 Code thread",
        detail: asNonEmptyString(input.title),
      }),
      async execute(input, ctx) {
        let target: ResolvedTarget | undefined;
        try {
          target = await resolveTarget(ctx);
          const title = asNonEmptyString(input.title);
          const message = asNonEmptyString(input.message);
          if (!title || !message) {
            return { content: "Both title and message are required.", isError: true };
          }
          const projectId = asNonEmptyString(input.project_id);
          const modelSelection = asObject(input.model_selection);
          const workspaceStrategy = asObject(input.workspace_strategy);
          const interactionMode = asNonEmptyString(input.interaction_mode);
          const runtimeMode = asNonEmptyString(input.runtime_mode) ?? "auto";

          const args: Record<string, unknown> = {
            title,
            message,
            runtimeMode,
            ...(projectId ? { projectId } : {}),
            ...(modelSelection ? { modelSelection } : {}),
            ...(workspaceStrategy ? { workspaceStrategy } : {}),
            ...(interactionMode ? { interactionMode } : {}),
            ...(input.scratch === true && !projectId && !workspaceStrategy ? { scratch: true } : {}),
          };

          const reply = await runCall(ctx, target, "t3_thread_launch", args);
          const dataObj = asObject(reply.data);
          await audit(ctx, target, "t3_launch_thread", {
            mcpTool: "t3_thread_launch",
            ok: reply.ok,
            threadId: typeof dataObj?.threadId === "string" ? dataObj.threadId : undefined,
          });
          return {
            content: formatReplyPayload(reply),
            isError: !reply.ok,
            data: reply as unknown as Record<string, unknown>,
          };
        } catch (err) {
          return explainT3Error(err, target?.machineId ?? "", target?.machineName ?? "computer");
        }
      },
    },
    {
      name: "t3_send_thread",
      description: "Steer, follow up on, restart, or answer a pending user question in an active T3 Code thread.",
      inputSchema: {
        type: "object",
        properties: {
          thread_id: { type: "string", description: "Target T3 Code thread id." },
          message: { type: "string", description: "Follow-up instruction or steering directive." },
          mode: { type: "string", enum: ["auto", "steer", "queue", "restart"], default: "auto" },
          fresh_context: { type: "boolean", description: "Start fresh context inside the thread (like /clear)." },
          pending_request_id: { type: "string", description: "Pending user-question request id to answer." },
          answers: {
            type: "object",
            description: "Answer map for t3_pending_request when pending_request_id is provided.",
            additionalProperties: true,
          },
        },
        required: ["thread_id"],
        additionalProperties: false,
      },
      scope: SANDBOX_SCOPE,
      needs: RUN_CODE_DEPENDENCY,
      describe: (input) => ({
        title: input.pending_request_id ? "Answer T3 Code question" : "Send message to T3 Code thread",
        detail: `${asNonEmptyString(input.thread_id) ?? ""}${input.mode ? ` (${String(input.mode)})` : ""}`.trim(),
      }),
      async execute(input, ctx) {
        let target: ResolvedTarget | undefined;
        try {
          target = await resolveTarget(ctx);
          const threadId = asNonEmptyString(input.thread_id);
          if (!threadId) return { content: "thread_id is required.", isError: true };

          const pendingId = asNonEmptyString(input.pending_request_id);
          if (pendingId) {
            const answers = asObject(input.answers);
            if (!answers)
              return { content: "answers object is required when pending_request_id is set.", isError: true };
            const reply = await runCall(ctx, target, "t3_pending_request", {
              action: "respond",
              threadId,
              requestId: pendingId,
              answers,
            });
            await audit(ctx, target, "t3_send_thread", {
              mcpTool: "t3_pending_request",
              threadId,
              ok: reply.ok,
            });
            return {
              content: formatReplyPayload(reply),
              isError: !reply.ok,
              data: reply as unknown as Record<string, unknown>,
            };
          }

          const message = asNonEmptyString(input.message);
          if (!message) return { content: "message is required unless answering pending_request_id.", isError: true };
          const mode = asNonEmptyString(input.mode) ?? "auto";
          const reply = await runCall(ctx, target, "t3_thread_send", {
            threadId,
            message,
            mode,
            ...(input.fresh_context === true ? { freshContext: true } : {}),
          });
          await audit(ctx, target, "t3_send_thread", {
            mcpTool: "t3_thread_send",
            threadId,
            mode,
            ok: reply.ok,
          });
          return {
            content: formatReplyPayload(reply),
            isError: !reply.ok,
            data: reply as unknown as Record<string, unknown>,
          };
        } catch (err) {
          return explainT3Error(err, target?.machineId ?? "", target?.machineName ?? "computer");
        }
      },
    },
    {
      name: "t3_wait_thread",
      description:
        "Wait for a T3 Code thread run (or its delegated children) to settle, and surface any pending user questions immediately.",
      inputSchema: {
        type: "object",
        properties: {
          thread_id: { type: "string", description: "Target T3 Code thread id." },
          run_id: { type: "string", description: "Optional specific run id." },
          timeout_ms: { type: "number", description: "Wait timeout in milliseconds (clamped to 1,000-180,000)." },
          until_delegated_work_settled: {
            type: "boolean",
            description: "Wait until delegated child agents inside T3 Code also settle.",
          },
        },
        required: ["thread_id"],
        additionalProperties: false,
      },
      scope: SANDBOX_SCOPE,
      needs: RUN_CODE_DEPENDENCY,
      readsOutside: true,
      looksOnly: () => true,
      describe: (input) => ({
        title: "Wait for T3 Code thread",
        detail: asNonEmptyString(input.thread_id),
      }),
      async execute(input, ctx) {
        let target: ResolvedTarget | undefined;
        try {
          target = await resolveTarget(ctx);
          const threadId = asNonEmptyString(input.thread_id);
          if (!threadId) return { content: "thread_id is required.", isError: true };
          const waitMs = clampWaitMs(input.timeout_ms);
          const runId = asNonEmptyString(input.run_id);

          const reply = await runCall(
            ctx,
            target,
            "t3_thread_wait",
            {
              threadId,
              timeoutMs: waitMs,
              ...(runId ? { runId } : {}),
              ...(input.until_delegated_work_settled !== undefined
                ? { untilDelegatedWorkSettled: input.until_delegated_work_settled === true }
                : {}),
            },
            waitMs + RUNNER_CALL_BUFFER_MS,
          );

          const waitData = asObject(reply.data);
          const state =
            typeof waitData?.status === "string"
              ? waitData.status
              : typeof waitData?.state === "string"
                ? waitData.state
                : "";
          const stillActive =
            !reply.ok ||
            waitData?.timedOut === true ||
            state === "running" ||
            state === "waiting" ||
            state === "queued";

          let pendingPayload: unknown;
          if (stillActive) {
            const pending = await runCall(ctx, target, "t3_pending_request", {
              action: "list",
              threadId,
            }).catch(() => null);
            if (pending?.ok) pendingPayload = pending.data ?? pending.text;
          }

          await audit(ctx, target, "t3_wait_thread", {
            mcpTool: "t3_thread_wait",
            threadId,
            ok: reply.ok,
            ...(pendingPayload !== undefined ? { checkedPending: true } : {}),
          });

          const combined =
            pendingPayload !== undefined
              ? JSON.stringify({ wait: reply.data ?? reply.text, pendingRequests: pendingPayload }, null, 2)
              : formatReplyPayload(reply);

          return {
            content: untrustedBlock(`t3_thread_wait:${threadId}`, combined, UNTRUSTED_CAP),
            isError: !reply.ok,
            data: {
              ...reply,
              ...(pendingPayload !== undefined ? { pendingRequests: pendingPayload } : {}),
            } as unknown as Record<string, unknown>,
          };
        } catch (err) {
          return explainT3Error(err, target?.machineId ?? "", target?.machineName ?? "computer");
        }
      },
    },
    {
      name: "t3_read_thread",
      description: "Read a T3 Code thread's messages/activity, search threads, or list existing threads.",
      inputSchema: {
        type: "object",
        properties: {
          thread_id: { type: "string", description: "Thread id to read; omit to list or search threads." },
          view: { type: "string", enum: ["messages", "activity"] },
          limit: { type: "number" },
          project_id: { type: "string" },
          query: { type: "string", description: "Search query across threads when thread_id is omitted." },
        },
        additionalProperties: false,
      },
      scope: SANDBOX_SCOPE,
      needs: RUN_CODE_DEPENDENCY,
      readsOutside: true,
      looksOnly: () => true,
      describe: (input) => ({
        title: input.thread_id ? "Read T3 Code thread" : "List T3 Code threads",
        detail: asNonEmptyString(input.thread_id) ?? asNonEmptyString(input.query),
      }),
      async execute(input, ctx) {
        let target: ResolvedTarget | undefined;
        try {
          target = await resolveTarget(ctx);
          const threadId = asNonEmptyString(input.thread_id);
          const projectId = asNonEmptyString(input.project_id);
          const query = asNonEmptyString(input.query);
          const limit =
            typeof input.limit === "number" && Number.isFinite(input.limit)
              ? Math.min(100, Math.max(1, input.limit))
              : undefined;

          let mcpTool: T3CodeToolName = "t3_thread_list";
          let args: Record<string, unknown> = {
            ...(projectId ? { projectId } : {}),
            ...(limit ? { limit } : {}),
          };
          if (threadId) {
            mcpTool = "t3_thread_read";
            args = {
              threadId,
              ...(input.view === "activity" || input.view === "messages" ? { view: input.view } : {}),
              ...(limit ? { limit } : {}),
            };
          } else if (query) {
            mcpTool = "t3_thread_search";
            args = {
              query,
              ...(projectId ? { projectId } : {}),
              ...(limit ? { limit } : {}),
            };
          }

          const reply = await runCall(ctx, target, mcpTool, args);
          await audit(ctx, target, "t3_read_thread", { mcpTool, ...(threadId ? { threadId } : {}), ok: reply.ok });
          return {
            content: formatReplyPayload(reply, `${mcpTool}:${threadId ?? "list"}`),
            isError: !reply.ok,
            data: reply as unknown as Record<string, unknown>,
          };
        } catch (err) {
          return explainT3Error(err, target?.machineId ?? "", target?.machineName ?? "computer");
        }
      },
    },
    {
      name: "t3_interrupt_thread",
      description: "Interrupt a running T3 Code thread turn or organize (settle/archive/pin) a completed thread.",
      inputSchema: {
        type: "object",
        properties: {
          thread_id: { type: "string" },
          action: { type: "string", enum: ["interrupt", "settle", "archive", "pin"], default: "interrupt" },
          reason: { type: "string" },
        },
        required: ["thread_id"],
        additionalProperties: false,
      },
      scope: SANDBOX_SCOPE,
      needs: RUN_CODE_DEPENDENCY,
      describe: (input) => ({
        title: "Control T3 Code thread",
        detail: `${String(input.action ?? "interrupt")} ${asNonEmptyString(input.thread_id) ?? ""}`.trim(),
      }),
      async execute(input, ctx) {
        let target: ResolvedTarget | undefined;
        try {
          target = await resolveTarget(ctx);
          const threadId = asNonEmptyString(input.thread_id);
          if (!threadId) return { content: "thread_id is required.", isError: true };
          const action = asNonEmptyString(input.action) ?? "interrupt";
          const reason = asNonEmptyString(input.reason);

          const mcpTool: T3CodeToolName = action === "interrupt" ? "t3_thread_interrupt" : "t3_thread_organize";
          const args = action === "interrupt" ? { threadId, ...(reason ? { reason } : {}) } : { threadId, action };

          const reply = await runCall(ctx, target, mcpTool, args);
          await audit(ctx, target, "t3_interrupt_thread", { mcpTool, threadId, action, ok: reply.ok });
          return {
            content: formatReplyPayload(reply),
            isError: !reply.ok,
            data: reply as unknown as Record<string, unknown>,
          };
        } catch (err) {
          return explainT3Error(err, target?.machineId ?? "", target?.machineName ?? "computer");
        }
      },
    },
    {
      name: "t3_call",
      description:
        "Invoke another allowlisted T3 Code MCP tool directly (e.g. `t3_worktree_list`, `t3_thread_transfer`, `pull_request_read`, `pull_request_create`, `ci_logs`, `ci_rerun`, `t3_pending_request`).",
      inputSchema: {
        type: "object",
        properties: {
          tool: { type: "string", description: "Exact allowlisted T3 Code MCP tool name." },
          arguments: { type: "object", description: "Tool arguments object.", additionalProperties: true },
        },
        required: ["tool"],
        additionalProperties: false,
      },
      scope: SANDBOX_SCOPE,
      needs: RUN_CODE_DEPENDENCY,
      readsOutside: true,
      looksOnly: (input) => T3_READONLY_MCP_TOOLS.has(String(input.tool ?? "")),
      describe: (input) => ({
        title: "Call T3 Code tool",
        detail: asNonEmptyString(input.tool),
      }),
      async execute(input, ctx) {
        let target: ResolvedTarget | undefined;
        try {
          target = await resolveTarget(ctx);
          const toolName = asNonEmptyString(input.tool);
          if (!toolName || !isT3CodeToolName(toolName)) {
            return { content: `T3 Code tool "${String(input.tool ?? "")}" is not allowlisted.`, isError: true };
          }
          const args = asObject(input.arguments) ?? {};
          const reply = await runCall(ctx, target, toolName, args);
          await audit(ctx, target, "t3_call", { mcpTool: toolName, ok: reply.ok });
          const untrustedSource = T3_UNTRUSTED_MCP_TOOLS.has(toolName) ? toolName : undefined;
          return {
            content: formatReplyPayload(reply, untrustedSource),
            isError: !reply.ok,
            data: reply as unknown as Record<string, unknown>,
          };
        } catch (err) {
          return explainT3Error(err, target?.machineId ?? "", target?.machineName ?? "computer");
        }
      },
    },
  ];

  return {
    name: "t3_code",
    async tools(ctx) {
      if (!hub) return [];
      const agent = await getAgentCached(ctx.db, ctx.orgId, ctx.agentId);
      if (!agent || isRightHand(agent) || !isT3CoderAgent(agent)) return [];
      const keys = await grantedScopeKeys(ctx.db, ctx.orgId, ctx.agentId);
      const allowed =
        keys.has(grantKey(null, SANDBOX_SCOPE)) ||
        T3_TOOL_NAMES.some((n) => keys.has(grantKey(null, toolAllowScope(n))));
      if (!allowed) return [];
      const machineId = await toolMachineId(ctx.db, agent);
      if (!machineId) return [];
      const status = await hub.status(machineId);
      if (!status || status.orgId !== ctx.orgId || !status.online || status.protocol < T3_CODE_PROTOCOL) return [];
      return definitions;
    },
  };
}
