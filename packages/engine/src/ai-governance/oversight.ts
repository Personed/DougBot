/**
 * Human oversight, measured (docs/adr/doug-0152-auditable-ai-governance.md, part 2): of an agent's sensitive actions
 * each month, how many a person decided. A sensitive action is an outside action (`team_actions`: what the Tool Gateway
 * records of every external call, approved action and command that leaves the computer) or an approval a person
 * refused; a person decided it when it went through an approval (`team_actions.source = 'approval'`) or was refused by
 * one. Agents on "Nunca perguntar" are listed apart, with the written reason each needs (`agents.never_ask_reason`).
 */

import { and, type Database, eq, gte, isNotNull, isNull, schema, sql } from "@talos/db";
import { ACCESS_COLUMNS, listsAgentTo } from "../audience";
import { DEFAULT_APPROVALS_LEVEL } from "../tools/run-policy";
import { requireGovernanceReader } from "./access";

const { agents, approvals, organizationSettings, teamActions } = schema;

export interface OversightMonth {
  agentId: string;
  /** `2026-12`, in UTC. */
  month: string;
  sensitive: number;
  decidedByPerson: number;
  /** `decidedByPerson / sensitive`, 0 to 1; null with no sensitive action. */
  share: number | null;
}

export interface NeverAskAgent {
  agentId: string;
  name: string;
  handle: string;
  reason: string | null;
  /** On "Nunca perguntar" with no written reason: an exception to resolve. */
  exception: boolean;
}

export interface HumanOversight {
  months: string[];
  agents: { agentId: string; name: string; handle: string }[];
  rows: OversightMonth[];
  neverAsk: NeverAskAgent[];
}

/** The first day (UTC) of the month `back` months before `now`'s. */
export const monthStart = (now: Date, back: number) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));

export const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;

/** The last `count` months, oldest first, ending with `now`'s. */
export const lastMonths = (now: Date, count: number) =>
  Array.from({ length: count }, (_, i) => monthKey(monthStart(now, count - 1 - i)));

export const OVERSIGHT_MONTHS_MAX = 24;

/** The figures for the last `months` months (1 to 24), for the agents the caller sees in the hub. */
export async function humanOversight(
  db: Database,
  actorId: string,
  orgId: string,
  options: { months?: number } = {},
  now = new Date(),
): Promise<HumanOversight> {
  const membership = await requireGovernanceReader(db, actorId, orgId);
  const count = Math.min(Math.max(Math.trunc(options.months ?? 6), 1), OVERSIGHT_MONTHS_MAX);
  const from = monthStart(now, count - 1);
  const rows = await db
    .select({
      id: agents.id,
      name: agents.name,
      handle: agents.handle,
      approvalsLevel: agents.approvalsLevel,
      approvalsLevelOwn: agents.approvalsLevelOwn,
      neverAskReason: agents.neverAskReason,
      archivedAt: agents.archivedAt,
      ...ACCESS_COLUMNS,
    })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), isNull(agents.deletedAt)))
    .orderBy(agents.name);
  const shown = rows.filter((a) => listsAgentTo(a, actorId, membership));
  const ids = new Set(shown.map((a) => a.id));

  const month = (col: unknown) => sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM')`;
  const [acted, refused, settings] = await Promise.all([
    db
      .select({
        agentId: teamActions.agentId,
        month: month(teamActions.createdAt),
        total: sql<number>`count(*)::int`,
        approved: sql<number>`count(*) filter (where ${teamActions.source} = 'approval')::int`,
      })
      .from(teamActions)
      .where(and(eq(teamActions.orgId, orgId), gte(teamActions.createdAt, from)))
      .groupBy(teamActions.agentId, month(teamActions.createdAt)),
    db
      .select({
        agentId: approvals.agentId,
        month: month(approvals.decidedAt),
        n: sql<number>`count(*)::int`,
      })
      .from(approvals)
      .where(
        and(
          eq(approvals.orgId, orgId),
          eq(approvals.status, "refused"),
          isNotNull(approvals.decidedByUserId),
          gte(approvals.decidedAt, from),
        ),
      )
      .groupBy(approvals.agentId, month(approvals.decidedAt)),
    db
      .select({ level: organizationSettings.approvalsLevel })
      .from(organizationSettings)
      .where(eq(organizationSettings.orgId, orgId)),
  ]);
  const cells = new Map<string, OversightMonth>();
  const cell = (agentId: string, m: string) => {
    const key = `${agentId}:${m}`;
    let c = cells.get(key);
    if (!c) {
      c = { agentId, month: m, sensitive: 0, decidedByPerson: 0, share: null };
      cells.set(key, c);
    }
    return c;
  };
  for (const r of acted) {
    if (!ids.has(r.agentId)) continue;
    const c = cell(r.agentId, r.month);
    c.sensitive += r.total;
    c.decidedByPerson += r.approved;
  }
  for (const r of refused) {
    if (!ids.has(r.agentId)) continue;
    const c = cell(r.agentId, r.month);
    c.sensitive += r.n;
    c.decidedByPerson += r.n;
  }
  for (const c of cells.values()) c.share = c.sensitive ? c.decidedByPerson / c.sensitive : null;

  const workspaceLevel = settings[0]?.level ?? DEFAULT_APPROVALS_LEVEL;
  const live = shown.filter((a) => !a.archivedAt);
  const neverAsk = live
    .filter((a) => (a.approvalsLevelOwn ? a.approvalsLevel : workspaceLevel) === "never")
    .map((a) => {
      const reason = a.neverAskReason?.trim() || null;
      return { agentId: a.id, name: a.name, handle: a.handle, reason, exception: !reason };
    });
  return {
    months: lastMonths(now, count),
    agents: shown.map((a) => ({ agentId: a.id, name: a.name, handle: a.handle })),
    rows: [...cells.values()].sort((a, b) => a.month.localeCompare(b.month) || a.agentId.localeCompare(b.agentId)),
    neverAsk,
  };
}
