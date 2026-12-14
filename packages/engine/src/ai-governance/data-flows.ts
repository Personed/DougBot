/**
 * Data to providers (docs/adr/doug-0152-auditable-ai-governance.md, part 2): which model provider served which
 * agents each month (`usage_records`, written by the Model Gateway on every call), and the data classes those agents
 * can reach today (`loadAgentReach`). It says what could have been sent, never what was: the classes are reachable
 * data of the agents that used the provider, not a reading of what their calls held.
 */

import { and, type Database, eq, gte, isNotNull, schema, sql } from "@talos/db";
import { requireGovernanceReader } from "./access";
import { type DataClass, sortedClasses } from "./data-classes";
import { loadAgentReach } from "./inventory";
import { lastMonths, monthStart, OVERSIGHT_MONTHS_MAX } from "./oversight";

const { usageRecords } = schema;

export interface ProviderDataFlow {
  /** `2026-12`, in UTC. */
  month: string;
  provider: string;
  calls: number;
  agentIds: string[];
  /** The data classes the agents that used it can reach. */
  reachableClasses: DataClass[];
}

/** The last `months` months' flows (1 to 24), oldest month first, providers by name. */
export async function providerDataFlows(
  db: Database,
  actorId: string,
  orgId: string,
  options: { months?: number } = {},
  now = new Date(),
): Promise<{ months: string[]; flows: ProviderDataFlow[] }> {
  await requireGovernanceReader(db, actorId, orgId);
  const count = Math.min(Math.max(Math.trunc(options.months ?? 6), 1), OVERSIGHT_MONTHS_MAX);
  const month = sql<string>`to_char(${usageRecords.createdAt} at time zone 'UTC', 'YYYY-MM')`;
  const rows = await db
    .select({
      month,
      provider: usageRecords.provider,
      agentId: usageRecords.agentId,
      calls: sql<number>`count(*)::int`,
    })
    .from(usageRecords)
    .where(
      and(
        eq(usageRecords.orgId, orgId),
        isNotNull(usageRecords.agentId),
        gte(usageRecords.createdAt, monthStart(now, count - 1)),
      ),
    )
    .groupBy(month, usageRecords.provider, usageRecords.agentId);
  const agentIds = [...new Set(rows.flatMap((r) => r.agentId ?? []))];
  const reach = await loadAgentReach(db, orgId, agentIds);
  const flows = new Map<string, ProviderDataFlow>();
  for (const r of rows) {
    if (!r.agentId) continue;
    const key = `${r.month}:${r.provider}`;
    const f = flows.get(key) ?? { month: r.month, provider: r.provider, calls: 0, agentIds: [], reachableClasses: [] };
    f.calls += r.calls;
    if (!f.agentIds.includes(r.agentId)) f.agentIds.push(r.agentId);
    f.reachableClasses = sortedClasses([...f.reachableClasses, ...(reach.get(r.agentId)?.reach.classes ?? [])]);
    flows.set(key, f);
  }
  return {
    months: lastMonths(now, count),
    flows: [...flows.values()].sort((a, b) => a.month.localeCompare(b.month) || a.provider.localeCompare(b.provider)),
  };
}
