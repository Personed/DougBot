import type { Agent, AiAccounts, Credential, OrgPlanUsage, PlanUsage } from "@talos/client";
import { groupPlans } from "@talos/client/lib/ai-accounts";
import { accountName, accountOwner, connectedPlanLines, groupUsageAccounts } from "@talos/client/lib/plan-usage";
import { modelLimitOf, planOf } from "@talos/client/lib/plans";
import { providerLabel } from "@talos/client/lib/providers";
import { modelQuota, type PlanLevel, planState, planWindows } from "@talos/ui/plan-state";
import type { TFunction } from "i18next";

export const START_RING_PLACES = 5;
export const INLINE_RING_PLACES = 2;
export const RAIL_MIN_FREE = 12;

export const RING_GEOM = {
  size: 32,
  stroke: 2.25,
  spacing: 4.0,
  paceTick: 3.5,
} as const;

export const WINDOW_MINUTES: Record<string, number> = {
  five_hour: 300,
  seven_day: 10_080,
  seven_day_opus: 10_080,
  seven_day_sonnet: 10_080,
  monthly: 43_200,
};

const LENGTH_ORDER = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "monthly", "other"];

export const MAKER_ALIAS: Record<string, string> = {
  anthropic: "claude",
  claude_code: "claude",
  codex: "openai",
  antigravity: "gemini",
  moonshot: "kimi",
  zen: "opencode",
  enterprise: "gemini",
};

export interface RailAiRow {
  key: string;
  logo: string;
  provider: string | null;
  name: string;
  plan: string | null;
  usage: PlanUsage | null;
  apiKey: boolean;
  monthTokens?: number;
  equivalentUsd?: number | null;
}

export interface UsageRingGroup {
  rows: RailAiRow[];
}

export interface ApiSpendSummary {
  tokens: number;
  maxBudgetPercent: number;
  costUsd?: number;
  budgetUsd?: number;
  agentCount: number;
}

export type RailWindow = ReturnType<typeof planWindows<PlanUsage["windows"][number]>>[number];

export const leftOf = (used: number): number => Math.max(0, Math.round(100 - used));

export function ringLevel(used: number, limited = false): PlanLevel {
  const left = 100 - used;
  if (limited || left <= 0) return "limited";
  if (left < 10) return "critical";
  return left < 30 ? "almost" : "ok";
}

export function paceOf(w: { kind: string; label?: string; resetsAt?: string }, now: number): number | null {
  const mq = modelQuota(w);
  const length = WINDOW_MINUTES[w.kind] ?? (mq ? WINDOW_MINUTES[mq.kind] : undefined);
  if (!length || !w.resetsAt) return null;
  const left = (Date.parse(w.resetsAt) - now) / 60_000;
  if (!(left > 0) || left > length * 1.05) return null;
  return Math.min(100, (left / length) * 100);
}

export function paceTick(radius: number, pacePercent: number) {
  const angle = (pacePercent / 100) * 2 * Math.PI;
  const center = RING_GEOM.size / 2;
  const point = (distance: number) => ({
    x: center + distance * Math.cos(angle),
    y: center + distance * Math.sin(angle),
  });
  const inner = point(radius - RING_GEOM.paceTick / 2);
  const outer = point(radius + RING_GEOM.paceTick / 2);
  return { x1: inner.x, y1: inner.y, x2: outer.x, y2: outer.y };
}

export function resetIn(t: TFunction, iso: string | undefined, now: number): string {
  if (!iso) return "";
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const total = Math.ceil(ms / 60_000);
  const days = Math.floor(total / 1_440);
  const hours = Math.floor((total % 1_440) / 60);
  const minutes = total % 60;
  if (days > 0) return t("lab.aiUsageResetDays", { days, hours });
  if (hours > 0) return t("lab.aiUsageResetHours", { hours, minutes });
  return t("lab.aiUsageResetMinutes", { minutes });
}

export function hasModelLimits(usage: PlanUsage | null, provider: string | null, now = Date.now()): boolean {
  if (!usage?.models || !planOf(provider)?.limitsPerModel) return false;
  return Object.keys(usage.models).some((id) => modelLimitOf(usage.models, id, now) !== null);
}

export function hasRingUsage(row: RailAiRow, now = Date.now()): boolean {
  if (row.apiKey || !row.usage) return false;
  if (row.usage.limited === true) return true;
  if (planWindows(row.usage, now).length > 0) return true;
  return hasModelLimits(row.usage, row.provider, now);
}

/**
 * The windows drawn on a concentric ring, ordered longest outside (`index 0`) and shorter inside (`index 1`).
 * Falls back to the tightest model group's windows when a plan only reports model-group quotas.
 */
export function ringWindows(row: RailAiRow, now = Date.now()): RailWindow[] {
  if (!row.usage) return [];
  const windows = planWindows(row.usage, now);
  const own = windows.filter((w) => w.kind !== "other");
  if (own.length > 0) {
    const primary = own.filter((w) => w.kind === "five_hour" || w.kind === "seven_day" || w.kind === "monthly");
    if (primary.length >= 2) {
      return [...primary]
        .sort((a, b) => LENGTH_ORDER.indexOf(a.kind) - LENGTH_ORDER.indexOf(b.kind))
        .slice(-2)
        .reverse();
    }
    if (primary.length === 1 && own.length > 1) {
      const secondary = own.find((w) => w !== primary[0]);
      const pair = secondary ? [primary[0] as RailWindow, secondary] : [primary[0] as RailWindow];
      return pair.sort((a, b) => LENGTH_ORDER.indexOf(b.kind) - LENGTH_ORDER.indexOf(a.kind));
    }
    if (primary.length === 1) return primary;
    return own.slice(0, 2);
  }
  const first = windows[0];
  if (!first) return [];
  const firstGroup = modelQuota(first)?.group;
  if (firstGroup) {
    const groupWindows = windows.filter((w) => modelQuota(w)?.group === firstGroup);
    return [...groupWindows]
      .sort((a, b) => {
        const ak = modelQuota(a)?.kind ?? "other";
        const bk = modelQuota(b)?.kind ?? "other";
        return LENGTH_ORDER.indexOf(ak) - LENGTH_ORDER.indexOf(bk);
      })
      .slice(-2)
      .reverse();
  }
  return [first];
}

export function rowLeft(row: RailAiRow, now = Date.now()): number {
  if (!row.usage) return 100;
  const windows = planWindows(row.usage, now);
  const hasOwn = windows.some((w) => w.kind !== "other");
  if (hasOwn || row.usage.limited === true) {
    const { state, used } = planState(row.usage, now);
    return state === "limited" ? 0 : leftOf(used);
  }
  if (windows[0]) return leftOf(windows[0].used);
  return hasModelLimits(row.usage, row.provider, now) ? 0 : 100;
}

export function rowLevel(row: RailAiRow, now = Date.now()): PlanLevel {
  if (!row.usage) return "ok";
  const windows = planWindows(row.usage, now);
  const hasOwn = windows.some((w) => w.kind !== "other");
  if (hasOwn || row.usage.limited === true) {
    const { state, used } = planState(row.usage, now);
    return ringLevel(used, state === "limited");
  }
  if (windows[0]) return ringLevel(windows[0].used);
  return hasModelLimits(row.usage, row.provider, now) ? "limited" : "ok";
}

export function byMaker(rows: readonly RailAiRow[]): UsageRingGroup[] {
  const groups = new Map<string, RailAiRow[]>();
  for (const r of rows) {
    const maker = MAKER_ALIAS[r.logo.toLowerCase()] ?? r.logo.toLowerCase();
    groups.set(maker, [...(groups.get(maker) ?? []), r]);
  }
  return [...groups.values()].map((group) => ({ rows: group }));
}

export function ringPrimaryRow(ring: UsageRingGroup, now = Date.now()): RailAiRow {
  if (ring.rows.length === 1) return ring.rows[0] as RailAiRow;
  const withWindows = ring.rows.filter((r) => ringWindows(r, now).length > 0);
  const pool = withWindows.length > 0 ? withWindows : ring.rows;
  return pool.reduce((best, row) => (rowLeft(row, now) < rowLeft(best, now) ? row : best));
}

export const ringButtonLevel = (ring: UsageRingGroup, now = Date.now()): PlanLevel =>
  rowLevel(ringPrimaryRow(ring, now), now);

const LEVEL_RANK: readonly PlanLevel[] = ["ok", "almost", "critical", "limited"];

export function worstRowLevel(rows: readonly RailAiRow[], now = Date.now()): PlanLevel {
  return rows.reduce<PlanLevel>((worst, row) => {
    const level = rowLevel(row, now);
    return LEVEL_RANK.indexOf(level) > LEVEL_RANK.indexOf(worst) ? level : worst;
  }, "ok");
}

export function ringLayout(
  rows: readonly RailAiRow[],
  slots: number,
  now = Date.now(),
): { shown: UsageRingGroup[]; more: RailAiRow[] } {
  const cap = Math.max(1, slots);
  if (rows.length <= cap) return { shown: rows.map((r) => ({ rows: [r] })), more: [] };
  const makers = byMaker(rows);
  if (makers.length <= cap) return { shown: makers, more: [] };
  if (cap === 1) return { shown: [], more: [...rows] };
  const kept = new Set(
    [...makers]
      .sort((a, b) => rowLeft(ringPrimaryRow(a, now), now) - rowLeft(ringPrimaryRow(b, now), now))
      .slice(0, cap - 1),
  );
  return {
    shown: makers.filter((m) => kept.has(m)),
    more: makers.filter((m) => !kept.has(m)).flatMap((m) => m.rows),
  };
}

function keyRows(keys: readonly Credential[]): RailAiRow[] {
  const live = keys.filter((k) => !k.revokedAt && !k.copyOf);
  return live.map((k) => {
    const maker = providerLabel(k.provider);
    const twins = live.filter((o) => o.provider === k.provider).length > 1;
    const name = k.provider === "custom" ? k.label : twins && k.label !== maker ? `${maker} · ${k.label}` : maker;
    return {
      key: `key:${k.id}`,
      logo: k.provider,
      provider: k.provider,
      name,
      plan: null,
      usage: null,
      apiKey: true,
    };
  });
}

export function buildRailUsageRows({
  t,
  planUsage,
  mine,
  agents,
  meUserId,
  credentials,
  now = Date.now(),
}: {
  t: TFunction;
  planUsage: OrgPlanUsage | undefined;
  mine: AiAccounts | undefined;
  agents: readonly Pick<Agent, "name" | "ownerUserId" | "brain">[];
  meUserId: string;
  credentials: readonly Credential[];
  now?: number;
}): { rows: RailAiRow[]; ringRows: RailAiRow[]; otherRows: RailAiRow[] } {
  const grouped = planUsage ? groupUsageAccounts(planUsage.accounts, mine).filter((a) => !a.signedOut) : [];
  const baseNames = grouped.map((a) => accountName(t, a));
  const seenKeys = new Set<string>();
  const seenAccountIds = new Set<string>();
  const seenOwn = new Set<string>();

  const planRows: RailAiRow[] = grouped.map((a, idx) => {
    seenKeys.add(a.key);
    if (a.accountId) seenAccountIds.add(a.accountId);
    else seenOwn.add(`${a.machineId}:${a.kind}`);
    const base = baseNames[idx] as string;
    const twins = grouped.filter((_, j) => baseNames[j] === base);
    let name = base;
    if (twins.length > 1) {
      const sameComputer = twins.some((o) => o !== a && o.machineId === a.machineId);
      const detail = a.mine && a.email ? a.email : accountOwner(t, a);
      name =
        sameComputer && detail
          ? `${base} · ${detail}`
          : a.machineName
            ? `${base} ${t("aiAccounts.page.on", { computer: a.machineName })}`
            : detail
              ? `${base} · ${detail}`
              : base;
    }
    return {
      key: a.key,
      logo: a.provider ?? a.kind,
      provider: a.provider ?? null,
      name,
      plan: a.plan,
      usage: a.usage,
      apiKey: false,
      monthTokens: a.monthTokens,
      ...(a.equivalentUsd !== undefined ? { equivalentUsd: a.equivalentUsd } : {}),
    };
  });

  const personal = connectedPlanLines(t, mine, agents, meUserId);
  const mineAccounts = mine?.accounts ?? [];
  const planGroups = groupPlans(mineAccounts);
  const extraPlans: RailAiRow[] = [];
  for (const p of personal) {
    const ownMatched = seenOwn.has(p.key);
    const matchedGroup = planGroups.find((g) => g.key === p.key);
    const matchedAccount = matchedGroup?.logins[0] ?? mineAccounts.find((a) => a.id === p.key);
    const accountMatched =
      seenKeys.has(p.key) ||
      seenAccountIds.has(p.key) ||
      Boolean(matchedGroup?.logins.some((l) => seenAccountIds.has(l.id))) ||
      (matchedAccount !== undefined &&
        grouped.some((g) => g.machineId === matchedAccount.machineId && g.accountId === matchedAccount.id));
    if (ownMatched || accountMatched) continue;
    extraPlans.push({
      key: p.key,
      logo: p.logo,
      provider: matchedAccount?.provider ?? null,
      name: p.name,
      plan: matchedAccount?.plan ?? null,
      usage: p.usage,
      apiKey: false,
    });
  }

  const rows = [...planRows, ...extraPlans, ...keyRows(credentials)];
  const ringRows: RailAiRow[] = [];
  const otherRows: RailAiRow[] = [];
  for (const row of rows) {
    if (hasRingUsage(row, now)) ringRows.push(row);
    else otherRows.push(row);
  }
  return { rows, ringRows, otherRows };
}

export function apiSpendSummary(planUsage: OrgPlanUsage | undefined): ApiSpendSummary | null {
  if (!planUsage || planUsage.api.length === 0) return null;
  const tokens = planUsage.api.reduce((sum, a) => sum + a.tokens, 0);
  const maxBudgetPercent = planUsage.api.reduce((max, a) => Math.max(max, a.budgetPercent), 0);
  let costUsd: number | undefined;
  let budgetUsd: number | undefined;
  if (planUsage.money) {
    let cost = 0;
    let budget = 0;
    let hasMoney = false;
    for (const a of planUsage.api) {
      if (typeof a.costUsd === "number" && Number.isFinite(a.costUsd)) {
        cost += a.costUsd;
        hasMoney = true;
      }
      if (typeof a.budgetUsd === "number" && Number.isFinite(a.budgetUsd)) {
        budget += a.budgetUsd;
      }
    }
    if (hasMoney) {
      costUsd = cost;
      if (budget > 0) budgetUsd = budget;
    }
  }
  return {
    tokens,
    maxBudgetPercent,
    agentCount: planUsage.api.length,
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
  };
}

export function apiBudgetLevel(summary: ApiSpendSummary | null): PlanLevel {
  if (!summary) return "ok";
  return ringLevel(summary.maxBudgetPercent, summary.maxBudgetPercent >= 100);
}
