import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { usagePauseRefetchMs } from "../lib/routine-view";
import { movedInAgenda } from "../lib/team-agenda";
import type { AudienceChoice } from "../lib/who-sees";
import type { RealtimeConnection } from "../realtime/connection";
import { routinesQuery } from "./boot-queries";
import { useApi } from "./context";
import { dropIssueFromLists, isIssue, issueListsOf, writeIssueIntoLists, writeIssueToOne } from "./issue-cache";
import { keys } from "./keys";
import { applyIssueEvent, refreshBoardReads } from "./queries";
import type {
  Actor,
  ApiRule,
  Issue,
  IssueActivity,
  IssueActivityEvent,
  IssueColumn,
  IssueInput,
  IssuePatch,
  IssueProjectRef,
  IssueStatus,
  McpEventSubscriptionInput,
  Routine,
  RoutineBrain,
  RoutineBrainInput,
  RoutineHook,
  RoutineInput,
  RoutinePatch,
  TaskQueueMove,
  TeamAgenda,
  WebhookProvider,
  WebhookSetup,
} from "./types";

// ── Issues ───────────────────────────────────────────────────────────────────

/** `project`: only a project's tasks (its id), or `none` for the ones with no project. The server filters. */
export const useIssues = (orgId: string, q = "", project = "") => {
  const api = useApi();
  return useQuery({
    queryKey: keys.issueList(orgId, q, project),
    queryFn: () => api.issues.list(orgId, { ...(q ? { q } : {}), ...(project ? { projectId: project } : {}) }),
    placeholderData: (prev) => prev,
    // While an agent works on an issue its steps change without an event: look again every 10 s.
    refetchInterval: (query) => (query.state.data?.some((i) => i.work && i.work.state !== "stalled") ? 10_000 : false),
  });
};

/**
 * The team's agenda on Home (owners and admins): every open, assigned task due from `from` (the person's today)
 * through `days`, and the late ones. Changes to tasks refresh it with the task list (same key root); asked again
 * every 5 minutes too, so a day that turns shows.
 */
export const useTeamAgenda = (orgId: string, from: string, days: number, enabled = true) => {
  const api = useApi();
  const agenda = api.issues.agenda;
  return useQuery({
    enabled: enabled && !!agenda,
    queryKey: keys.teamAgenda(orgId, from, days),
    queryFn: () => (agenda ? agenda(orgId, { from, days }) : Promise.reject(new Error("no agenda"))),
    placeholderData: (prev) => prev,
    refetchInterval: 5 * 60_000,
  });
};

/**
 * Moves a task in its assignee's queue on the agenda (ADR doug-0022): at once on every agenda on screen, then the
 * server's order read back. A refusal puts the order back.
 */
export function useMoveInQueue(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const root = ["org", orgId, "issues", "agenda"] as const;
  return useMutation({
    mutationFn: (move: TaskQueueMove) =>
      api.issues.moveInQueue ? api.issues.moveInQueue(orgId, move) : Promise.reject(new Error("no queue")),
    onMutate: async (move) => {
      await qc.cancelQueries({ queryKey: root });
      const before = qc.getQueriesData<TeamAgenda>({ queryKey: root });
      for (const [key, agenda] of before) {
        if (agenda) qc.setQueryData<TeamAgenda>(key, { ...agenda, tasks: movedInAgenda(agenda.tasks, move) });
      }
      return { before };
    },
    onError: (_e, _v, ctx) => {
      for (const [key, agenda] of ctx?.before ?? []) qc.setQueryData(key, agenda);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: root }),
  });
}

export const useIssue = (orgId: string, number: number, enabled = true) => {
  const api = useApi();
  return useQuery({
    enabled,
    queryKey: keys.issue(orgId, number),
    queryFn: () => api.issues.get(orgId, number),
    refetchInterval: (query) => (query.state.data?.work && query.state.data.work.state !== "stalled" ? 10_000 : false),
  });
};

/**
 * Where a task's conversation lives (ADR 0145): the one the task already carries, or, once `open`, the one the
 * server makes on first use. Null until then.
 */
export function useTaskConversation(orgId: string, issue: Pick<Issue, "id" | "conversation">, open: boolean) {
  const api = useApi();
  const made = useQuery({
    queryKey: [...keys.issueActivity(orgId, issue.id), "conversation"],
    queryFn: () => api.issues.conversation(orgId, issue.id),
    enabled: open && !issue.conversation,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return issue.conversation ?? made.data ?? null;
}

export const useIssueActivity = (orgId: string, id: string | undefined) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.issueActivity(orgId, id ?? ""),
    queryFn: () => api.issues.activity(orgId, id ?? ""),
    enabled: Boolean(id),
  });
};

/**
 * A live event while a task is open: a comment or an event on it (`issue.comment`) goes into its activity once, and
 * an event also refreshes the task itself (status, assignee, a linked PR). `false`: not about this task.
 */
export function applyIssueActivityEvent(
  qc: ReturnType<typeof useQueryClient>,
  orgId: string,
  issueId: string,
  event: { type: string },
): boolean {
  if (event.type !== "issue.comment" || !("issueId" in event) || !("activity" in event)) return false;
  const { issueId: id, activity } = event as IssueActivityEvent;
  if (id !== issueId) return false;
  qc.setQueryData<IssueActivity[]>(keys.issueActivity(orgId, issueId), (list) =>
    !list || list.some((a) => a.id === activity.id) ? list : [...list, activity],
  );
  if (activity.kind === "event") void qc.invalidateQueries({ queryKey: [...keys.issues(orgId), "one"] });
  return true;
}

/**
 * A task's activity live while it is open: comments and events come on the task's channel, or as org broadcasts
 * for a task with none. What was missed while the connection was down comes back on reconnect.
 */
export function useIssueLive(
  orgId: string,
  connection: RealtimeConnection | null,
  issue: { id: string; channelId: string | null } | undefined,
) {
  const qc = useQueryClient();
  const issueId = issue?.id;
  const channelId = issue?.channelId ?? null;
  useEffect(() => {
    if (!connection || !issueId) return;
    const take = (event: { type: string }) => {
      applyIssueEvent(qc, orgId, event);
      applyIssueActivityEvent(qc, orgId, issueId, event);
    };
    const offOrg = connection.onUserEvent(take);
    const offChannel = channelId ? connection.subscribe(channelId, take) : undefined;
    const offReconnect = connection.onReconnect(() => {
      void qc.invalidateQueries({ queryKey: keys.issueActivity(orgId, issueId) });
    });
    return () => {
      offOrg();
      offChannel?.();
      offReconnect();
    };
  }, [connection, orgId, qc, issueId, channelId]);
}

/**
 * "Criar tarefa" on a message (ADR doug-0018): the task holds the message's thread as its conversation. A thread that
 * already is a task's gives that task back. The board and the thread (its "Tarefa #N") refetch.
 */
export function useTaskFromMessage(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) => api.issues.fromMessage(orgId, messageId),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: keys.issues(orgId) });
      void qc.invalidateQueries({ queryKey: keys.threads(orgId) });
    },
  });
}

export function useIssueAction(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      action:
        | { type: "create"; input: IssueInput }
        | { type: "update"; id: string; patch: IssuePatch }
        | { type: "delete"; id: string }
        | { type: "criterion"; id: string; criterionId: string; done: boolean }
        | { type: "comment"; id: string; text: string; attachmentIds?: string[] }
        | { type: "ask"; id: string; agentId: string }
        | { type: "audience"; id: string; audience: AudienceChoice },
    ): Promise<unknown> => {
      switch (action.type) {
        case "create":
          return api.issues.create(orgId, action.input);
        case "update":
          return api.issues.update(orgId, action.id, action.patch);
        case "delete":
          return api.issues.delete(orgId, action.id);
        case "criterion":
          return api.issues.setCriterion(orgId, action.id, action.criterionId, action.done);
        case "comment":
          return api.issues.comment(orgId, action.id, action.text, action.attachmentIds);
        case "ask":
          return api.issues.askAgent(orgId, action.id, action.agentId);
        case "audience":
          return api.issues.setAudience(orgId, action.id, action.audience);
      }
    },
    // A change to the task's own fields (status, priority, title, a date) shows on the open task at once, put back if
    // the server refuses: the chip waited for the answer and the refetch of every task query before it moved. A delete
    // is the same on the board: the card goes on the press, and a refused delete puts it back where it was.
    onMutate: async (action) => {
      if (action.type === "delete") {
        const lists = issueListsOf(orgId);
        await qc.cancelQueries(lists);
        const before = qc.getQueriesData<Issue[]>(lists);
        qc.setQueriesData<Issue[]>(lists, (list) => list?.filter((i) => i.id !== action.id));
        return { before };
      }
      if (action.type !== "update") return undefined;
      const one = ["org", orgId, "issues", "one"] as const;
      await qc.cancelQueries({ queryKey: one });
      const before = qc.getQueriesData<Issue>({ queryKey: one });
      for (const [key, issue] of before) {
        if (issue?.id === action.id) qc.setQueryData<Issue>(key, patchedIssue(issue, action.patch));
      }
      return { before };
    },
    onError: (_e, _action, ctx) => {
      for (const [key, issue] of ctx?.before ?? []) qc.setQueryData(key, issue);
    },
    // The answer is the task as the server has it: into the lists, at once. A new task's card takes its place before
    // the board's next read; a task just deleted leaves every list. The lists then only go stale, not read.
    onSuccess: (data, action) => {
      if (action.type === "delete") dropIssueFromLists(qc, orgId, action.id);
      else if (isIssue(data)) {
        writeIssueIntoLists(qc, orgId, data);
        writeIssueToOne(qc, orgId, data);
      }
    },
    onSettled: (_data, _error, action) => {
      refreshBoardReads(qc, orgId, true);
      // Who sees it changed: the list this person may see it in is the server's answer, read now.
      if (action.type === "audience") void qc.invalidateQueries(issueListsOf(orgId));
      void qc.invalidateQueries({ queryKey: keys.calendar(orgId) });
    },
  });
}

/**
 * A task with a patch's plain fields written in (a string, a number, a flag, or cleared), only those the task already
 * has in that shape: what changes the shape (assignees as ids, labels) waits for the server's answer. Files taken off
 * (`removeFiles`) leave its `artifacts` too.
 */
export function patchedIssue(issue: Issue, patch: IssuePatch): Issue {
  const next: Record<string, unknown> = { ...issue };
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in issue)) continue;
    const now = (issue as unknown as Record<string, unknown>)[k];
    const plain = (x: unknown) => x === null || ["string", "number", "boolean"].includes(typeof x);
    if (plain(v) && plain(now)) next[k] = v;
  }
  // A file taken off leaves the Anexos at once: the activity's line waits for the server.
  if (patch.removeFiles?.length) {
    const gone = new Set(patch.removeFiles);
    next.artifacts = issue.artifacts.filter((f) => !gone.has(f.id));
  }
  return next as unknown as Issue;
}

/**
 * An agent picked for a task starts on it ("Pedir"). When it can't, the agent stays the task's, as the person picked
 * it (first among `assignees`, the ones the task has), and the call rejects with why: the caller says it with the
 * task's own words and offers to ask again, so it's silent here (no second toast).
 */
export function useStartAgentOnTask(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: async ({
      issueId,
      agentId,
      assignees = [],
    }: {
      issueId: string;
      agentId: string;
      assignees?: Actor[];
    }) => {
      try {
        return await api.issues.askAgent(orgId, issueId, agentId);
      } catch (error) {
        const others = assignees.filter((a) => !(a.type === "agent" && a.id === agentId));
        await api.issues
          .update(orgId, issueId, { assignees: [{ type: "agent", id: agentId }, ...others] })
          .catch(() => {});
        throw error;
      }
    },
    // The answer is the task with the agent on it: the board takes it at once, and reads no list for it.
    onSuccess: (data) => {
      if (!isIssue(data)) return;
      writeIssueIntoLists(qc, orgId, data);
      writeIssueToOne(qc, orgId, data);
    },
    onSettled: () => {
      refreshBoardReads(qc, orgId, true);
      void qc.invalidateQueries({ queryKey: keys.calendar(orgId) });
    },
  });
}

/** The board's columns; they live under the issues key, so any issue change refreshes them too. */
export const useIssueColumns = (orgId: string) => {
  const api = useApi();
  return useQuery({ queryKey: keys.issueColumns(orgId), queryFn: () => api.issues.columns(orgId) });
};

export function useIssueColumnAction(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      action:
        | { type: "add"; name: string; stage: IssueStatus; afterId?: string | null }
        | { type: "update"; columnId: string; name?: string; index?: number }
        | { type: "delete"; columnId: string; moveTo: string },
    ): Promise<IssueColumn[]> => {
      switch (action.type) {
        case "add":
          return api.issues.addColumn(orgId, { name: action.name, stage: action.stage, afterId: action.afterId });
        case "update":
          return api.issues.updateColumn(orgId, action.columnId, { name: action.name, index: action.index });
        case "delete":
          return api.issues.deleteColumn(orgId, action.columnId, action.moveTo);
      }
    },
    onSuccess: (columns) => qc.setQueryData(keys.issueColumns(orgId), columns),
    // Deleting a column moves its tasks.
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.issues(orgId) }),
  });
}

/** The tasks' projects; they live under the issues key, so their counts follow every task change. */
export const useIssueProjects = (orgId: string) => {
  const api = useApi();
  return useQuery({ queryKey: keys.issueProjects(orgId), queryFn: () => api.issues.projects(orgId) });
};

export function useIssueProjectAction(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      action:
        | { type: "create"; name: string; color: string }
        | { type: "update"; projectId: string; name?: string; color?: string; archived?: boolean }
        | { type: "delete"; projectId: string },
    ): Promise<IssueProjectRef | undefined> => {
      switch (action.type) {
        case "create":
          return api.issues.createProject(orgId, { name: action.name, color: action.color });
        case "update": {
          const { type: _type, projectId, ...patch } = action;
          return api.issues.updateProject(orgId, projectId, patch);
        }
        case "delete":
          return api.issues.deleteProject(orgId, action.projectId).then(() => undefined);
      }
    },
    // The tasks carry their project's name and colour: they read again too.
    onSettled: () => qc.invalidateQueries({ queryKey: keys.issues(orgId) }),
  });
}

// ── Routines ─────────────────────────────────────────────────────────────────

export const useRoutines = (orgId: string) => {
  const api = useApi();
  return useQuery({ ...routinesQuery(api, orgId), refetchInterval: (q) => usagePauseRefetchMs(q.state.data) });
};

const routineIndexes = new WeakMap<readonly Routine[], Map<string, Routine>>();

export function useRoutineById(orgId: string, id: string) {
  const api = useApi();
  return useQuery({
    ...routinesQuery(api, orgId),
    select: (list) => {
      let index = routineIndexes.get(list);
      if (!index) {
        index = new Map(list.map((routine) => [routine.id, routine]));
        routineIndexes.set(list, index);
      }
      return index.get(id) ?? null;
    },
  });
}

export const useRoutineRuns = (orgId: string, id: string | null) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.routineRuns(orgId, id ?? ""),
    queryFn: () => api.routines.runs(orgId, id ?? ""),
    enabled: Boolean(id),
  });
};

/** What thinks on one routine: its own AI, or its agent's (`docs/adr/doug-0085-routine-brain.md`). */
export const useRoutineBrain = (orgId: string, id: string | null, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.routineBrain(orgId, id ?? ""),
    queryFn: () => api.routines.brain(orgId, id ?? ""),
    enabled: Boolean(id) && enabled,
  });
};

/** Sets an AI of its own for a routine (`RoutineBrainInput`), or `null` to return to the agent's own AI. */
export function useSetRoutineBrain(orgId: string, id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: RoutineBrainInput | null): Promise<RoutineBrain> =>
      input === null ? api.routines.clearBrain(orgId, id) : api.routines.setBrain(orgId, id, input),
    meta: { silent: true },
    onSuccess: (next) => {
      qc.setQueryData(keys.routineBrain(orgId, id), next);
      void qc.invalidateQueries({ queryKey: keys.routines(orgId), exact: true });
    },
  });
}

/** A webhook routine's address and latest calls (ADR 0106), for who manages it. */
export const useRoutineHook = (orgId: string, id: string | null) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.routineHook(orgId, id ?? ""),
    queryFn: () => api.routines.hook(orgId, id ?? ""),
    enabled: Boolean(id),
  });
};

/** An MCP event routine's subscriptions (doug-0159), refreshed every 15 s while shown: whether each one listens. */
export const useRoutineMcpEvents = (orgId: string, id: string | null) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.routineMcpEvents(orgId, id ?? ""),
    queryFn: () => api.routines.mcpEvents(orgId, id ?? ""),
    enabled: Boolean(id),
    refetchInterval: 15_000,
  });
};

/** Add, change, remove or reconnect one of a routine's MCP event subscriptions. */
export function useRoutineMcpEventAction(orgId: string, id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (
      action:
        | { kind: "add"; input: McpEventSubscriptionInput }
        | { kind: "update"; subscriptionId: string; patch: Partial<McpEventSubscriptionInput> }
        | { kind: "remove"; subscriptionId: string }
        | { kind: "reconnect"; subscriptionId: string },
    ): Promise<void> => {
      if (action.kind === "add") await api.routines.addMcpEvent(orgId, id, action.input);
      else if (action.kind === "update")
        await api.routines.updateMcpEvent(orgId, id, action.subscriptionId, action.patch);
      else if (action.kind === "remove") await api.routines.removeMcpEvent(orgId, id, action.subscriptionId);
      else await api.routines.reconnectMcpEvent(orgId, id, action.subscriptionId);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.routineMcpEvents(orgId, id) }),
  });
}

/**
 * A new address, a new signing secret (its `secret` shown once) or none, and Testar ("Ligar e testar" on a routine
 * turned off, since a test needs it on).
 */
export function useRoutineHookAction(orgId: string, id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (
      action: "address" | "secret" | "unsign" | "test" | "onAndTest",
    ): Promise<{ hook: RoutineHook; secret?: string; runId?: string | null }> => {
      if (action === "address") return { hook: await api.routines.newHookAddress(orgId, id) };
      if (action === "secret") return api.routines.newHookSecret(orgId, id);
      if (action === "unsign") return { hook: await api.routines.removeHookSecret(orgId, id) };
      if (action === "onAndTest") await api.routines.setActive(orgId, id, true);
      return api.routines.testHook(orgId, id);
    },
    onSuccess: ({ hook }) => qc.setQueryData(keys.routineHook(orgId, id), hook),
    // The list carries the address too, and a test starts a run (both under the routines' key).
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.routines(orgId) }),
  });
}

/**
 * Whether GitHub's or Sentry's webhook works here (`null`: not asked). `waiting`: asked again every few seconds, while
 * Testar waits for its first call.
 */
export const useWebhookSetup = (orgId: string, provider: WebhookProvider | null, waiting = false) => {
  const api = useApi();
  const qc = useQueryClient();
  return useQuery({
    queryKey: keys.webhookSetup(orgId, provider ?? ""),
    queryFn: async () => {
      const before = qc.getQueryData<WebhookSetup>(keys.webhookSetup(orgId, provider ?? ""));
      const setup = await api.routines.webhookSetup(orgId, provider ?? "github");
      // Its first good call moves the routines waiting on it out of "needs webhook" on the same screen.
      if (before && !before.receivedAt && setup.receivedAt) {
        void qc.invalidateQueries({ queryKey: keys.routines(orgId), exact: true });
      }
      return setup;
    },
    enabled: provider !== null,
    refetchInterval: waiting ? 3000 : false,
    // The person is likely on GitHub's or Sentry's tab saving the webhook while Testar waits.
    refetchIntervalInBackground: waiting,
  });
};

/** Makes the webhook, pastes the service's secret or adds it to a GitHub repository; the routines' states follow. */
export function useWebhookSetupAction(orgId: string, provider: WebhookProvider) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      action: { type: "ensure" } | { type: "secret"; secret: string } | { type: "repo"; repo: string },
    ): Promise<WebhookSetup> =>
      action.type === "ensure"
        ? api.routines.ensureWebhook(orgId, provider)
        : action.type === "secret"
          ? api.routines.setWebhookSecret(orgId, provider, action.secret)
          : api.routines.addWebhookToRepo(orgId, action.repo),
    onSuccess: (setup) => {
      qc.setQueryData(keys.webhookSetup(orgId, provider), setup);
      if (setup.receivedAt) void qc.invalidateQueries({ queryKey: keys.routines(orgId), exact: true });
    },
  });
}

export const useScheduleParse = (
  orgId: string,
  phrase: string,
  enabled: boolean,
  timezone?: string,
  /** A single moment is an answer too (the one-off task's box). */
  allowOnce = false,
) => {
  const api = useApi();
  return useQuery({
    queryKey: ["org", orgId, "routines", "parse", phrase, timezone ?? "", allowOnce] as const,
    queryFn: () => api.routines.parseSchedule(orgId, phrase, timezone, allowOnce ? { allowOnce } : undefined),
    enabled,
    placeholderData: (prev) => prev,
    staleTime: Number.POSITIVE_INFINITY,
  });
};

/** `POST …/routines/parse-rule`: a phrase → rule (fills the picker). */
export const useRuleParse = (orgId: string, phrase: string, enabled: boolean, timezone?: string) => {
  const api = useApi();
  return useQuery({
    queryKey: ["org", orgId, "routines", "parse-rule", phrase, timezone ?? ""] as const,
    queryFn: () => api.routines.parseRule(orgId, phrase, timezone),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
};

/** `POST …/routines/describe-rule`: the picker's sentence and next runs. */
export const useRuleDescribe = (orgId: string, rule: ApiRule | null) => {
  const api = useApi();
  const key = rule ? JSON.stringify(rule) : "";
  return useQuery({
    queryKey: ["org", orgId, "routines", "describe-rule", key] as const,
    queryFn: () => api.routines.describeRule(orgId, rule as ApiRule),
    enabled: Boolean(rule),
    placeholderData: (prev) => prev,
    staleTime: Number.POSITIVE_INFINITY,
  });
};

export function useRoutineAction(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (
      action:
        | { type: "create"; input: RoutineInput }
        | { type: "active"; id: string; active: boolean }
        | { type: "run"; id: string }
        | { type: "stop"; id: string }
        /** Continuar agora on a run paused near its plan's or budget's limit. */
        | { type: "continueUsage"; id: string }
        | { type: "update"; id: string; patch: RoutinePatch }
        | { type: "delete"; id: string }
        | { type: "duplicate"; id: string; name?: string }
        /** "Assumir rotina": I become its creator, and it runs again. */
        | { type: "takeOver"; id: string }
        /** "Adicionar agente ao canal": the agent joins the channel it delivers to, and it runs again. */
        | { type: "addAgent"; id: string; agentId: string; channelId: string },
    ): Promise<unknown> => {
      if (action.type === "create") return api.routines.create(orgId, action.input);
      if (action.type === "update") return api.routines.update(orgId, action.id, action.patch);
      if (action.type === "delete") return api.routines.remove(orgId, action.id);
      if (action.type === "duplicate") return api.routines.duplicate(orgId, action.id, action.name);
      if (action.type === "active") return api.routines.setActive(orgId, action.id, action.active);
      if (action.type === "stop") return api.routines.stop(orgId, action.id);
      if (action.type === "continueUsage") return api.routines.continueUsage(orgId, action.id);
      if (action.type === "takeOver") {
        await api.routines.takeOver(orgId, action.id);
        return api.routines.setActive(orgId, action.id, true);
      }
      if (action.type === "addAgent") {
        await api.chat.addMember(orgId, action.channelId, { agentId: action.agentId });
        return api.routines.setActive(orgId, action.id, true);
      }
      return api.routines.runNow(orgId, action.id);
    },
    // A routine just made or changed is in the list at once, before it comes back: its page reads it from there.
    onSuccess: (saved, action) => {
      if (action.type !== "create" && action.type !== "update" && action.type !== "duplicate") return;
      const routine = saved as Routine;
      qc.setQueryData<Routine[]>(keys.routines(orgId), (list) =>
        list?.some((r) => r.id === routine.id)
          ? list.map((r) => (r.id === routine.id ? routine : r))
          : list && [...list, routine],
      );
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: keys.routines(orgId) });
      void qc.invalidateQueries({ queryKey: keys.calendar(orgId) });
    },
  });
}
