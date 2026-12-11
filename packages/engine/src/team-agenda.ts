import { and, type Database, eq, inArray, isNull, lte, or, schema } from "@talos/db";
import { ForbiddenError, ValidationError } from "./errors";
import { can, requireActiveMembership } from "./organizations";
import { CREATION_ISSUE_STATUSES } from "./portal-task-sync";
import { queueJoin, queueOrder } from "./task-queue";

const { issues, issueAssignees, issueProjects } = schema;

/** How many days ahead the agenda may reach, today included. */
export const TEAM_AGENDA_DAYS_MAX = 14;
/** Open tasks read at most: a team's next two weeks fit many times over. */
const TASKS_MAX = 500;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface TeamAgendaTask {
  id: string;
  number: number;
  title: string;
  status: "todo" | "in_progress" | "in_review";
  priority: "low" | "normal" | "high";
  /** `YYYY-MM-DD`; before `from` when it is late; null when it has no date. */
  dueDate: string | null;
  assignee: { type: "person" | "agent"; id: string };
  project: { name: string; color: string } | null;
  blocked: boolean;
}

export interface TeamAgenda {
  from: string;
  to: string;
  /** Creation work only (`todo` and `in_progress`): what each assignee still has to make or adjust. */
  tasks: TeamAgendaTask[];
  /** Work already made and waiting in internal review, client approval, or scheduling (`in_review`). */
  inReview: TeamAgendaTask[];
}

/** `from` plus `days - 1`, as a calendar date (no time zone: the day the person asked for). */
export function agendaEnd(from: string, days: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * What each person and agent of the workspace has to CREATE from `from` (the asker's today) through the next `days`,
 * and what is already late: every `todo` and `in_progress` task with an assignee that is in progress (with or without
 * a date), due by the last day, or with no date at all. Tasks already in `in_review` (internal review, client approval,
 * approved/scheduled) are returned separately in `inReview` so they never count as creation work to do today
 * (docs/adr/doug-0102-portal-task-status-sync.md). Owners and administrators only, who see every task (ADR 0151).
 */
export async function teamAgenda(
  db: Database,
  userId: string,
  orgId: string,
  query: { from: string; days?: number },
): Promise<TeamAgenda> {
  const membership = await requireActiveMembership(db, userId, orgId);
  if (!can(membership, "administrator")) throw new ForbiddenError();
  if (!DAY.test(query.from) || Number.isNaN(Date.parse(`${query.from}T00:00:00Z`))) {
    throw new ValidationError("from must be a date (YYYY-MM-DD)");
  }
  const days = Math.min(TEAM_AGENDA_DAYS_MAX, Math.max(1, Math.trunc(query.days ?? 7)));
  const to = agendaEnd(query.from, days);
  const selectFields = {
    id: issues.id,
    number: issues.number,
    title: issues.title,
    status: issues.status,
    priority: issues.priority,
    dueDate: issues.dueDate,
    assigneeType: issueAssignees.assigneeType,
    assigneeId: issueAssignees.assigneeId,
    blocked: issues.blocked,
    projectName: issueProjects.name,
    projectColor: issueProjects.color,
  };
  const [rows, reviewRows] = await Promise.all([
    db
      .select(selectFields)
      .from(issues)
      // One row per task and assignee: a task with several shows in each one's lane, at their own place (ADR 0188).
      .innerJoin(issueAssignees, queueJoin)
      .leftJoin(issueProjects, eq(issueProjects.id, issues.projectId))
      .where(
        and(
          eq(issues.orgId, orgId),
          inArray(issues.status, [...CREATION_ISSUE_STATUSES]),
          inArray(issueAssignees.assigneeType, ["person", "agent"]),
          or(lte(issues.dueDate, to), isNull(issues.dueDate), eq(issues.status, "in_progress")),
        ),
      )
      .orderBy(...queueOrder())
      .limit(TASKS_MAX),
    db
      .select(selectFields)
      .from(issues)
      .innerJoin(issueAssignees, queueJoin)
      .leftJoin(issueProjects, eq(issueProjects.id, issues.projectId))
      .where(
        and(
          eq(issues.orgId, orgId),
          eq(issues.status, "in_review"),
          inArray(issueAssignees.assigneeType, ["person", "agent"]),
        ),
      )
      .orderBy(...queueOrder())
      .limit(TASKS_MAX),
  ]);
  const mapRow = (r: (typeof rows)[number]): TeamAgendaTask => ({
    id: r.id,
    number: r.number,
    title: r.title,
    status: r.status as TeamAgendaTask["status"],
    priority: r.priority,
    dueDate: r.dueDate,
    assignee: { type: r.assigneeType as "person" | "agent", id: r.assigneeId },
    project: r.projectName ? { name: r.projectName, color: r.projectColor ?? "graphite" } : null,
    blocked: r.blocked !== null,
  });
  return {
    from: query.from,
    to,
    tasks: rows.map(mapRow),
    inReview: reviewRows.map(mapRow),
  };
}
