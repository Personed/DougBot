import type { Query, QueryClient } from "@tanstack/react-query";
import { keys } from "./keys";
import type { Issue } from "./types";

/**
 * The task lists of a workspace this app holds (its board's own read and every search of it): the ones a change writes
 * into, so a task that changed shows at once instead of after a read of every task in the workspace.
 */
export const issueListsOf = (orgId: string) => ({
  queryKey: keys.issues(orgId),
  predicate: (q: Query) => q.queryKey[3] === "list",
});

/**
 * Whether a board's list takes a task: the whole workspace's and the task's own project's do, another project's and
 * the no-project one don't. A search's list is the server's answer (a new title may not match it): `null`, unknown.
 */
function boardTakes(key: readonly unknown[], issue: Issue): boolean | null {
  const q = key[4];
  if (typeof q === "string" && q) return null;
  const project = key[5];
  if (typeof project !== "string" || !project) return true;
  return project === "none" ? !issue.project : issue.project?.id === project;
}

/** Whether a board's list would show a task it doesn't hold yet (a search's is the server's: no). */
export const listTakes = (key: readonly unknown[], issue: Issue) => boardTakes(key, issue) === true;

/** Whether an answer or an event carries a task's whole view (and not, say, a comment of its conversation). */
export function isIssue(value: unknown): value is Issue {
  if (!value || typeof value !== "object") return false;
  const i = value as Record<string, unknown>;
  return typeof i.id === "string" && typeof i.number === "number" && typeof i.status === "string";
}

/**
 * A task as the server has it now, written into every list that holds it (into a board it belongs in, for a task just
 * created): one change shows on the board at once, and the board does not read every task of the workspace to see it. A
 * task that left a project's board (it went to another project) leaves that list, as the next read of it would.
 */
export function writeIssueIntoLists(qc: QueryClient, orgId: string, issue: Issue) {
  for (const [key, list] of qc.getQueriesData<Issue[]>(issueListsOf(orgId))) {
    if (!list) continue;
    const at = list.findIndex((i) => i.id === issue.id);
    if (at < 0) {
      if (listTakes(key, issue)) qc.setQueryData(key, [issue, ...list]);
      continue;
    }
    if (boardTakes(key, issue) === false) {
      qc.setQueryData(
        key,
        list.filter((i) => i.id !== issue.id),
      );
      continue;
    }
    if (list[at] === issue) continue;
    const next = [...list];
    next[at] = issue;
    qc.setQueryData(key, next);
  }
}

/** A deleted task leaves every list it was in. */
export function dropIssueFromLists(qc: QueryClient, orgId: string, id: string) {
  for (const [key, list] of qc.getQueriesData<Issue[]>(issueListsOf(orgId))) {
    if (list?.some((i) => i.id === id))
      qc.setQueryData(
        key,
        list.filter((i) => i.id !== id),
      );
  }
}

/**
 * A task's own read (its page's, its dialog's) as the server has it now: the parts of a detail the list doesn't carry
 * (its sub-issues) stay, as a patch of its fields leaves them.
 */
export function writeIssueToOne(qc: QueryClient, orgId: string, issue: Issue) {
  qc.setQueriesData<Issue>({ queryKey: keys.issues(orgId), predicate: (q) => q.queryKey[3] === "one" }, (old) =>
    old && old.id === issue.id ? { ...old, ...issue } : old,
  );
}
