import { actingFor } from "./audit-chain";
/**
 * Daily and monthly usage caps in USD or tokens, per workspace and per agent.
 *
 * Adapted from milind-soni/OpenMausBot (Apache-2.0):
 *   - docs/usage-caps.md
 *   - server/usage-caps.ts
 *   - server/usage-caps-config.ts
 *   - server/host/usage-cap-gate.ts
 *
 * Configuration, usage totals, and 80%/100% warning marks are persisted in
 * PostgreSQL (`organization_settings.usage_caps`, `usage_records`, and `outbox`),
 * requiring no external store or separate state file.
 */

import type { PubSub } from "@talos/adapters";
import { and, type Database, type Executor, eq, gte, inArray, isNull, schema, sql } from "@talos/db";
import { z } from "zod";
import { getAgent } from "./agents";
import { recordAudit } from "./audit";
import { caches } from "./cache";
import { ForbiddenError, NotFoundError, UsageCapExceededError, ValidationError } from "./errors";
import { notify } from "./notifications";
import { can, requirePermission } from "./organizations";
import { enqueue } from "./outbox";
import { maySql } from "./permissions";
import { monthStartUtc } from "./usage";
import { WEB_USAGE_PROVIDER } from "./web-tools";

const { agents, organizationMembers, organizationSettings, organizations, outbox, usageRecords } = schema;

/** Percentage at which a quiet amber warning bar and single structured log line fire. */
export const USAGE_CAP_WARN_PERCENT = 80;
/** Default warning threshold when no custom `alertPercents` are configured. */
export const DEFAULT_USAGE_CAP_ALERT_PERCENTS: readonly number[] = [USAGE_CAP_WARN_PERCENT];
/** Maximum number of custom alert thresholds per workspace. */
export const MAX_USAGE_CAP_ALERT_PERCENTS = 5;
/** Outbox job kind delivering 100% cap notices and custom threshold alert notices to workspace owners/admins. */
export const USAGE_CAP_JOB = "usage.cap_reached";
/** Run error code stored when a run cannot start because a usage cap was reached. */
export const USAGE_CAP_ERROR = "usage_cap" as const;

export const MAX_CAP_USD = 1_000_000;
export const MAX_CAP_TOKENS = 1_000_000_000_000;

export type UsageCapStops = "unattended" | "everything";
export type UsageCapPeriod = "day" | "month";
export type UsageCapUnit = "usd" | "tokens";
export type UsageCapScope = "workspace" | "agent";

export interface UsageCapLimits {
  dailyUsd?: number;
  monthlyUsd?: number;
  dailyTokens?: number;
  monthlyTokens?: number;
}

export interface UsageCapsConfig {
  stops: UsageCapStops;
  workspace: UsageCapLimits;
  agents: Record<string, UsageCapLimits>;
  /** Sorted unique integers in 1..99 (max 5). Omitted means default `[80]` (silent amber warn). */
  alertPercents?: number[];
}

export interface UsageCapState {
  /** Stable key identifying this cap slot, e.g. `workspace:dailyUsd` or `agent:<id>:monthlyTokens`. */
  id: string;
  scope: UsageCapScope;
  agentId: string | null;
  period: UsageCapPeriod;
  /** UTC day (`YYYY-MM-DD`) or month (`YYYY-MM`). */
  periodKey: string;
  unit: UsageCapUnit;
  used: number;
  limit: number;
  percent: number;
  warn: boolean;
  reached: boolean;
  resetsAt: string;
}

export interface UsageCapLog {
  warn(message: string, data?: Record<string, unknown>): void;
}

export interface CapUsageBucket {
  dayUsd: number;
  monthUsd: number;
  dayTokens: number;
  monthTokens: number;
}

export interface OrgUsageCapTotals {
  workspace: CapUsageBucket;
  agents: Map<string, CapUsageBucket>;
}

export interface UsageCapsView {
  stops: UsageCapStops;
  money: boolean;
  canEdit: boolean;
  alertPercents: number[];
  workspace: UsageCapLimits;
  agents: Record<string, UsageCapLimits>;
  totals: {
    today: { usd?: number; tokens: number };
    month: { usd?: number; tokens: number };
  };
  agentTotals: Record<string, { today: { usd?: number; tokens: number }; month: { usd?: number; tokens: number } }>;
  states: UsageCapState[];
  blockedUnattended: UsageCapState | null;
  blockedEverything: UsageCapState | null;
}

export interface AgentUsageCapsView {
  agentId: string;
  stops: UsageCapStops;
  money: boolean;
  canEdit: boolean;
  alertPercents: number[];
  limits: UsageCapLimits;
  totals: {
    today: { usd?: number; tokens: number };
    month: { usd?: number; tokens: number };
  };
  states: UsageCapState[];
  workspaceBlocking: UsageCapState | null;
  blockedUnattended: UsageCapState | null;
  blockedEverything: UsageCapState | null;
}

export const usageCapAlertPercentsSchema = z.array(z.number().int().min(1).max(99)).max(MAX_USAGE_CAP_ALERT_PERCENTS);

export const usageCapLimitsSchema = z
  .object({
    dailyUsd: z.number().finite().min(0).max(MAX_CAP_USD).nullish(),
    monthlyUsd: z.number().finite().min(0).max(MAX_CAP_USD).nullish(),
    dailyTokens: z.number().int().min(0).max(MAX_CAP_TOKENS).nullish(),
    monthlyTokens: z.number().int().min(0).max(MAX_CAP_TOKENS).nullish(),
  })
  .strict();

export const usageCapsConfigSchema = z
  .object({
    stops: z.enum(["unattended", "everything"]).optional(),
    workspace: usageCapLimitsSchema.optional(),
    agents: z.record(z.string(), usageCapLimitsSchema).optional(),
    alertPercents: usageCapAlertPercentsSchema.nullish(),
  })
  .strict();

const positiveUsd = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 && v <= MAX_CAP_USD ? v : undefined;

const positiveTokens = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 && v <= MAX_CAP_TOKENS ? Math.floor(v) : undefined;

/** Drops unset or non-positive limits so `0` or omitted means no cap. */
export function normalizeUsageCapLimits(raw: unknown): UsageCapLimits {
  if (!raw || typeof raw !== "object") return {};
  const o = raw as Record<string, unknown>;
  const out: UsageCapLimits = {};
  const dailyUsd = positiveUsd(o.dailyUsd);
  const monthlyUsd = positiveUsd(o.monthlyUsd);
  const dailyTokens = positiveTokens(o.dailyTokens);
  const monthlyTokens = positiveTokens(o.monthlyTokens);
  if (dailyUsd !== undefined) out.dailyUsd = dailyUsd;
  if (monthlyUsd !== undefined) out.monthlyUsd = monthlyUsd;
  if (dailyTokens !== undefined) out.dailyTokens = dailyTokens;
  if (monthlyTokens !== undefined) out.monthlyTokens = monthlyTokens;
  return out;
}

/** Whether any of the four cap fields holds a positive limit. */
export const anyLimits = (l: UsageCapLimits | undefined): boolean =>
  !!l && ((l.dailyUsd ?? 0) > 0 || (l.monthlyUsd ?? 0) > 0 || (l.dailyTokens ?? 0) > 0 || (l.monthlyTokens ?? 0) > 0);

/** Normalizes custom alert thresholds into sorted unique integers in `1..99` (max 5); undefined if empty/unset. */
export function normalizeAlertPercents(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const unique = new Set<number>();
  for (const item of raw) {
    if (typeof item === "number" && Number.isInteger(item) && item >= 1 && item <= 99) {
      unique.add(item);
    }
  }
  if (unique.size === 0) return undefined;
  return [...unique].sort((a, b) => a - b).slice(0, MAX_USAGE_CAP_ALERT_PERCENTS);
}

/** Returns the effective sorted alert thresholds (`[80]` when none are explicitly configured). */
export function effectiveAlertPercents(config?: Pick<UsageCapsConfig, "alertPercents">): number[] {
  return config?.alertPercents && config.alertPercents.length > 0
    ? [...config.alertPercents]
    : [...DEFAULT_USAGE_CAP_ALERT_PERCENTS];
}

/** Normalizes what `organization_settings.usage_caps` stores or receives. */
export function normalizeUsageCapsConfig(raw: unknown): UsageCapsConfig {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const stops: UsageCapStops = o.stops === "everything" ? "everything" : "unattended";
  const workspace = normalizeUsageCapLimits(o.workspace);
  const agentsOut: Record<string, UsageCapLimits> = {};
  if (o.agents && typeof o.agents === "object" && !Array.isArray(o.agents)) {
    for (const [id, value] of Object.entries(o.agents as Record<string, unknown>)) {
      if (!id) continue;
      const clean = normalizeUsageCapLimits(value);
      if (anyLimits(clean)) agentsOut[id] = clean;
    }
  }
  const alertPercents = normalizeAlertPercents(o.alertPercents);
  return {
    stops,
    workspace,
    agents: agentsOut,
    ...(alertPercents ? { alertPercents } : {}),
  };
}

/** Fast check: when false, no cap exists anywhere in the workspace and hot paths skip DB reads. */
export const anyUsageCap = (config: UsageCapsConfig): boolean =>
  anyLimits(config.workspace) || Object.keys(config.agents).some((id) => anyLimits(config.agents[id]));

const emptyBucket = (): CapUsageBucket => ({ dayUsd: 0, monthUsd: 0, dayTokens: 0, monthTokens: 0 });

// ── Pure UTC period & cap math (adapted from OpenMausBot) ────────────────────

/** Start of the UTC calendar day containing `now` (`00:00:00.000Z`). */
export const dayStartUtc = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/** UTC day key `YYYY-MM-DD`. */
export const dayKeyUtc = (now: Date): string => now.toISOString().slice(0, 10);

/** UTC month key `YYYY-MM`. */
export const monthKeyUtc = (now: Date): string => now.toISOString().slice(0, 7);

/** Next UTC boundary when `period` resets: next UTC midnight (`day`) or 1st of next UTC month (`month`). */
export function capPeriodEnd(period: UsageCapPeriod, now: Date): Date {
  if (period === "day") {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  }
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/**
 * Tokens counted toward token caps: fresh input + output only (`usage_records.input_tokens`
 * already excludes `cache_read_tokens` and `cache_write_tokens` across all TALOS brains/providers).
 */
export const capTokens = (usage: { inputTokens: number; outputTokens: number }): number =>
  Math.max(0, usage.inputTokens) + Math.max(0, usage.outputTokens);

/** Percent (clamped 0–999), silent amber threshold (`warn >= 80%`), and hard stop (`used >= limit`). */
export function measureCap(limit: number, used: number, warnAtPercent = USAGE_CAP_WARN_PERCENT) {
  if (limit <= 0) return { used, limit, percent: 0, warn: false, reached: false };
  const percent = Math.min(999, Math.round((used / limit) * 100));
  return {
    used,
    limit,
    percent,
    warn: percent >= warnAtPercent,
    reached: used >= limit,
  };
}

/** Evaluates up to 4 cap slots (`dailyUsd`, `monthlyUsd`, `dailyTokens`, `monthlyTokens`) for one scope. */
export function capStatesFor(
  scope: UsageCapScope,
  agentId: string | null,
  limits: UsageCapLimits | undefined,
  totals: CapUsageBucket,
  now: Date,
  alertPercents?: readonly number[],
): UsageCapState[] {
  if (!limits) return [];
  const warnAt = alertPercents && alertPercents.length > 0 ? Math.min(...alertPercents) : USAGE_CAP_WARN_PERCENT;
  const prefix = scope === "workspace" ? "workspace" : `agent:${agentId ?? ""}`;
  const dKey = dayKeyUtc(now);
  const mKey = monthKeyUtc(now);
  const dReset = capPeriodEnd("day", now).toISOString();
  const mReset = capPeriodEnd("month", now).toISOString();
  const out: UsageCapState[] = [];
  const push = (
    slot: keyof UsageCapLimits,
    period: UsageCapPeriod,
    unit: UsageCapUnit,
    used: number,
    periodKey: string,
    resetsAt: string,
  ) => {
    const limit = limits[slot];
    if (limit === undefined || limit <= 0) return;
    const m = measureCap(limit, used, warnAt);
    out.push({
      id: `${prefix}:${slot}`,
      scope,
      agentId: scope === "agent" ? agentId : null,
      period,
      periodKey,
      unit,
      used: m.used,
      limit: m.limit,
      percent: m.percent,
      warn: m.warn,
      reached: m.reached,
      resetsAt,
    });
  };
  push("dailyUsd", "day", "usd", totals.dayUsd, dKey, dReset);
  push("monthlyUsd", "month", "usd", totals.monthUsd, mKey, mReset);
  push("dailyTokens", "day", "tokens", totals.dayTokens, dKey, dReset);
  push("monthlyTokens", "month", "tokens", totals.monthTokens, mKey, mReset);
  return out;
}

/**
 * Among all reached caps, returns the one with the **latest `resetsAt`**, because blocked
 * work cannot resume until every reached cap resets (adapted from OpenMausBot).
 */
export function blockingCap(states: readonly UsageCapState[]): UsageCapState | null {
  let chosen: UsageCapState | null = null;
  let chosenReset = -Infinity;
  for (const state of states) {
    if (!state.reached) continue;
    const ts = Date.parse(state.resetsAt);
    if (!chosen || ts > chosenReset) {
      chosen = state;
      chosenReset = ts;
    }
  }
  return chosen;
}

/** Evaluates workspace caps plus an optional target agent's caps against current totals. */
export function evaluateUsageCaps(
  config: UsageCapsConfig,
  totals: OrgUsageCapTotals,
  now: Date,
  agentId?: string | null,
): UsageCapState[] {
  const workspaceStates = capStatesFor(
    "workspace",
    null,
    config.workspace,
    totals.workspace,
    now,
    config.alertPercents,
  );
  if (!agentId) return workspaceStates;
  const agentBucket = totals.agents.get(agentId) ?? emptyBucket();
  const agentStates = capStatesFor("agent", agentId, config.agents[agentId], agentBucket, now, config.alertPercents);
  return [...workspaceStates, ...agentStates];
}

/** Formats USD or token quantities cleanly for server fallbacks and logs. */
export function formatCapAmount(unit: UsageCapUnit, value: number): string {
  if (unit === "usd") {
    return value >= 1 || value === 0
      ? `$${value.toFixed(2)}`
      : `$${value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  }
  return Math.round(value).toLocaleString("en-US");
}

/** Concise English description of a reached cap and when it resets (UI translates via codes/params). */
export function formatUsageCapMessage(cap: UsageCapState): string {
  const who = cap.scope === "workspace" ? "Workspace" : "Agent";
  const periodLabel = cap.period === "day" ? "daily" : "monthly";
  const metricLabel = cap.unit === "usd" ? "spend" : "token";
  return `${who} ${periodLabel} ${metricLabel} cap reached (${formatCapAmount(cap.unit, cap.used)} / ${formatCapAmount(cap.unit, cap.limit)}); resets ${cap.resetsAt}`;
}

/** Concise English description when a configured alert threshold (< 100%) is crossed. */
export function formatUsageCapThresholdMessage(cap: UsageCapState, threshold: number): string {
  const who = cap.scope === "workspace" ? "Workspace" : "Agent";
  const periodLabel = cap.period === "day" ? "daily" : "monthly";
  const metricLabel = cap.unit === "usd" ? "spend" : "token";
  return `${who} ${periodLabel} ${metricLabel} cap crossed ${threshold}% (${formatCapAmount(cap.unit, cap.used)} / ${formatCapAmount(cap.unit, cap.limit)}); resets ${cap.resetsAt}`;
}

/** Coded run error stored on `agent_runs.error` when blocked before turn 0. */
export const usageCapRunError = (cap: Pick<UsageCapState, "resetsAt">): string => `${USAGE_CAP_ERROR}:${cap.resetsAt}`;

/** Reads `usage_cap:<iso>` back into `{ resetsAt }` for apps. */
export function parseUsageCapRunError(error: string | null | undefined): { resetsAt?: string } | null {
  if (!error) return null;
  if (error === USAGE_CAP_ERROR) return {};
  if (!error.startsWith(`${USAGE_CAP_ERROR}:`)) return null;
  const resetsAt = error.slice(USAGE_CAP_ERROR.length + 1).trim();
  return resetsAt ? { resetsAt } : {};
}

/** Computes whole seconds until `resetsAt` (`>= 1`) for HTTP `Retry-After`. */
export function retryAfterSeconds(resetsAt: string, now = new Date()): number {
  const diffMs = Date.parse(resetsAt) - now.getTime();
  return Number.isFinite(diffMs) ? Math.max(1, Math.ceil(diffMs / 1000)) : 60;
}

/** Stable reason code stored on notifications: e.g. `workspace_daily_usd`, `agent_monthly_tokens`. */
export const capReasonCode = (cap: Pick<UsageCapState, "scope" | "period" | "unit">) =>
  `${cap.scope}_${cap.period}_${cap.unit}` as const;

// ── Config loading, DB totals & CRUD ─────────────────────────────────────────

const orgCacheKey = (orgId: string) => `${orgId}:usage-caps`;

/** Reads and caches the workspace's usage caps configuration (`{}` -> `{ stops: "unattended", ... }`). */
export async function orgUsageCaps(db: Executor, orgId: string): Promise<UsageCapsConfig> {
  return (await caches.orgs.getOrLoad(orgCacheKey(orgId), async () => {
    const [row] = await db
      .select({ usageCaps: organizationSettings.usageCaps })
      .from(organizationSettings)
      .where(eq(organizationSettings.orgId, orgId));
    return normalizeUsageCapsConfig(row?.usageCaps);
  })) as UsageCapsConfig;
}

/** Aggregates today's & this month's UTC usage across `usage_records` for the org and every agent in one query. */
export async function orgUsageCapTotals(db: Executor, orgId: string, now = new Date()): Promise<OrgUsageCapTotals> {
  const dayStartIso = dayStartUtc(now).toISOString();
  const monthStart = monthStartUtc(now);
  const rows = await db
    .select({
      agentId: usageRecords.agentId,
      dayNano: sql<string>`coalesce(sum(case when ${usageRecords.createdAt} >= ${dayStartIso}::timestamptz then ${usageRecords.costNanoUsd} else 0 end), 0)`,
      monthNano: sql<string>`coalesce(sum(${usageRecords.costNanoUsd}), 0)`,
      dayTokens: sql<string>`coalesce(sum(case when ${usageRecords.createdAt} >= ${dayStartIso}::timestamptz then ${usageRecords.inputTokens} + ${usageRecords.outputTokens} else 0 end), 0)`,
      monthTokens: sql<string>`coalesce(sum(${usageRecords.inputTokens} + ${usageRecords.outputTokens}), 0)`,
    })
    .from(usageRecords)
    .where(
      and(
        eq(usageRecords.orgId, orgId),
        gte(usageRecords.createdAt, monthStart),
        sql`${usageRecords.provider} <> ${WEB_USAGE_PROVIDER}`,
      ),
    )
    .groupBy(usageRecords.agentId);

  const workspace = emptyBucket();
  const agentMap = new Map<string, CapUsageBucket>();
  const toUsd = (nanoRaw: string) => Math.round(Number(nanoRaw)) / 1e9;
  const toTokens = (tokRaw: string) => Math.max(0, Math.round(Number(tokRaw)));

  for (const r of rows) {
    const bucket: CapUsageBucket = {
      dayUsd: toUsd(r.dayNano),
      monthUsd: toUsd(r.monthNano),
      dayTokens: toTokens(r.dayTokens),
      monthTokens: toTokens(r.monthTokens),
    };
    workspace.dayUsd = Math.round((workspace.dayUsd + bucket.dayUsd) * 1e9) / 1e9;
    workspace.monthUsd = Math.round((workspace.monthUsd + bucket.monthUsd) * 1e9) / 1e9;
    workspace.dayTokens += bucket.dayTokens;
    workspace.monthTokens += bucket.monthTokens;
    if (r.agentId) {
      agentMap.set(r.agentId, bucket);
    }
  }
  return { workspace, agents: agentMap };
}

function stripMoneyFromLimits(limits: UsageCapLimits): UsageCapLimits {
  const out: UsageCapLimits = {};
  if (limits.dailyTokens !== undefined) out.dailyTokens = limits.dailyTokens;
  if (limits.monthlyTokens !== undefined) out.monthlyTokens = limits.monthlyTokens;
  return out;
}

function stripMoneyFromStates(states: UsageCapState[]): UsageCapState[] {
  return states.filter((s) => s.unit === "tokens");
}

function formatBucketView(b: CapUsageBucket, money: boolean) {
  return {
    today: { ...(money ? { usd: b.dayUsd } : {}), tokens: b.dayTokens },
    month: { ...(money ? { usd: b.monthUsd } : {}), tokens: b.monthTokens },
  };
}

/** Settings & live status for Settings › Uso (USD fields hidden unless `view_usage`). */
export async function getUsageCapsView(
  db: Database,
  actorId: string,
  orgId: string,
  now = new Date(),
): Promise<UsageCapsView> {
  const actor = await requirePermission(db, actorId, orgId, "read");
  const money = can(actor, "view_usage");
  const canEdit = can(actor, "configure") && money;
  const [config, totals] = await Promise.all([orgUsageCaps(db, orgId), orgUsageCapTotals(db, orgId, now)]);

  const wsStates = capStatesFor("workspace", null, config.workspace, totals.workspace, now, config.alertPercents);
  const allStates: UsageCapState[] = [...wsStates];
  for (const [agentId, limits] of Object.entries(config.agents)) {
    const bucket = totals.agents.get(agentId) ?? emptyBucket();
    allStates.push(...capStatesFor("agent", agentId, limits, bucket, now, config.alertPercents));
  }

  const blockedUnattended = blockingCap(wsStates);
  const blockedEverything = config.stops === "everything" ? blockedUnattended : null;
  const agentTotals: UsageCapsView["agentTotals"] = {};
  for (const [id, bucket] of totals.agents) {
    agentTotals[id] = formatBucketView(bucket, money);
  }

  return {
    stops: config.stops,
    money,
    canEdit,
    alertPercents: effectiveAlertPercents(config),
    workspace: money ? config.workspace : stripMoneyFromLimits(config.workspace),
    agents: Object.fromEntries(
      Object.entries(config.agents).map(([id, lim]) => [id, money ? lim : stripMoneyFromLimits(lim)]),
    ),
    totals: formatBucketView(totals.workspace, money),
    agentTotals,
    states: money ? allStates : stripMoneyFromStates(allStates),
    blockedUnattended: blockedUnattended && (money || blockedUnattended.unit === "tokens") ? blockedUnattended : null,
    blockedEverything: blockedEverything && (money || blockedEverything.unit === "tokens") ? blockedEverything : null,
  };
}

/** Settings & live status for an individual agent's Uso tab. */
export async function getAgentUsageCapsView(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  now = new Date(),
): Promise<AgentUsageCapsView> {
  const actor = await requirePermission(db, actorId, orgId, "read");
  const agent = await getAgent(db, orgId, agentId);
  if (!agent) throw new NotFoundError("Agent not found");
  const money = can(actor, "view_usage");
  const canEdit = can(actor, "configure") && money;
  const [config, totals] = await Promise.all([orgUsageCaps(db, orgId), orgUsageCapTotals(db, orgId, now)]);
  const limits = config.agents[agentId] ?? {};
  const bucket = totals.agents.get(agentId) ?? emptyBucket();
  const agentStates = capStatesFor("agent", agentId, limits, bucket, now, config.alertPercents);
  const wsStates = capStatesFor("workspace", null, config.workspace, totals.workspace, now, config.alertPercents);
  const workspaceBlocking = blockingCap(wsStates);
  const blockedAll = blockingCap([...wsStates, ...agentStates]);

  const visibleBlock = blockedAll && (money || blockedAll.unit === "tokens") ? blockedAll : null;

  return {
    agentId,
    stops: config.stops,
    money,
    canEdit,
    alertPercents: effectiveAlertPercents(config),
    limits: money ? limits : stripMoneyFromLimits(limits),
    totals: formatBucketView(bucket, money),
    states: money ? agentStates : stripMoneyFromStates(agentStates),
    workspaceBlocking: workspaceBlocking && (money || workspaceBlocking.unit === "tokens") ? workspaceBlocking : null,
    blockedUnattended: visibleBlock,
    blockedEverything: config.stops === "everything" ? visibleBlock : null,
  };
}

function serializeCapsForStorage(config: UsageCapsConfig): Record<string, unknown> {
  return {
    stops: config.stops,
    workspace: config.workspace,
    agents: config.agents,
    ...(config.alertPercents ? { alertPercents: config.alertPercents } : {}),
  };
}

/** Updates workspace usage caps (and optionally agent caps). Requires `configure` + `view_usage`. */
export async function setUsageCaps(
  db: Database,
  actorId: string,
  orgId: string,
  input: unknown,
): Promise<UsageCapsView> {
  const actor = await requirePermission(db, actorId, orgId, "configure");
  if (!can(actor, "view_usage")) throw new ForbiddenError();
  const parsed = usageCapsConfigSchema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join(". "));
  }
  const current = await orgUsageCaps(db, orgId);
  const nextAgentsInput = parsed.data.agents !== undefined ? parsed.data.agents : current.agents;
  const candidateIds = Object.keys(nextAgentsInput);
  const validIds = candidateIds.length
    ? new Set(
        (
          await db
            .select({ id: agents.id })
            .from(agents)
            .where(and(eq(agents.orgId, orgId), inArray(agents.id, candidateIds), isNull(agents.deletedAt)))
        ).map((r) => r.id),
      )
    : new Set<string>();

  const nextAlertPercents =
    parsed.data.alertPercents !== undefined
      ? parsed.data.alertPercents === null
        ? undefined
        : parsed.data.alertPercents
      : current.alertPercents;

  const next = normalizeUsageCapsConfig({
    stops: parsed.data.stops ?? current.stops,
    workspace: parsed.data.workspace !== undefined ? parsed.data.workspace : current.workspace,
    agents: Object.fromEntries(Object.entries(nextAgentsInput).filter(([id]) => validIds.has(id))),
    ...(nextAlertPercents !== undefined ? { alertPercents: nextAlertPercents } : {}),
  });

  const value = serializeCapsForStorage(next);
  await db
    .insert(organizationSettings)
    .values({ orgId, usageCaps: value })
    .onConflictDoUpdate({
      target: organizationSettings.orgId,
      set: { usageCaps: value, updatedAt: new Date() },
    });
  caches.orgs.delete(orgCacheKey(orgId));
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "usage.caps_changed",
    target: { type: "organization", id: orgId },
    details: value,
  });
  return getUsageCapsView(db, actorId, orgId);
}

/** Updates usage caps for one agent. Requires `configure` + `view_usage`. */
export async function setAgentUsageCaps(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  input: unknown,
): Promise<AgentUsageCapsView> {
  const actor = await requirePermission(db, actorId, orgId, "configure");
  if (!can(actor, "view_usage")) throw new ForbiddenError();
  const agent = await getAgent(db, orgId, agentId);
  if (!agent) throw new NotFoundError("Agent not found");
  const parsed = usageCapLimitsSchema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join(". "));
  }
  const cleanLimits = normalizeUsageCapLimits(parsed.data);
  const current = await orgUsageCaps(db, orgId);
  const agentsNext = { ...current.agents };
  if (anyLimits(cleanLimits)) agentsNext[agentId] = cleanLimits;
  else delete agentsNext[agentId];

  const next = normalizeUsageCapsConfig({
    stops: current.stops,
    workspace: current.workspace,
    agents: agentsNext,
    ...(current.alertPercents ? { alertPercents: current.alertPercents } : {}),
  });
  const value = serializeCapsForStorage(next);
  await db
    .insert(organizationSettings)
    .values({ orgId, usageCaps: value })
    .onConflictDoUpdate({
      target: organizationSettings.orgId,
      set: { usageCaps: value, updatedAt: new Date() },
    });
  caches.orgs.delete(orgCacheKey(orgId));
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "usage.caps_changed",
    target: { type: "agent", id: agentId },
    details: { agentId, limits: cleanLimits },
  });
  return getAgentUsageCapsView(db, actorId, orgId, agentId);
}

// ── Gate, 80% log dedupe & 100% single notification ──────────────────────────

const fallbackLog: UsageCapLog = {
  warn: (message, data) => console.warn(message, data ?? {}),
};

/**
 * Records threshold warning marks and enqueues cap notices, deduplicated per `(orgId, capId, periodKey, limit[, threshold])`
 * via `outbox.dedupe_key`.
 *
 * - At 100% (`state.reached`): enqueues a single reached notice.
 * - With custom `alertPercents`: crossing each configured threshold enqueues a deduplicated threshold notice.
 * - Without custom `alertPercents` (default `[80]`): crossing 80% logs once silently (amber bar, no notice).
 */
export async function recordCapMarks(
  db: Executor,
  orgId: string,
  states: readonly UsageCapState[],
  stops: UsageCapStops,
  options: { now?: Date; log?: UsageCapLog; alertPercents?: readonly number[] } = {},
) {
  const now = options.now ?? new Date();
  const log = options.log ?? fallbackLog;
  const customThresholds = normalizeAlertPercents(options.alertPercents);
  for (const state of states) {
    if (state.reached) {
      const enqueued = await enqueue(db, {
        orgId,
        kind: USAGE_CAP_JOB,
        payload: {
          capId: state.id,
          scope: state.scope,
          agentId: state.agentId,
          period: state.period,
          periodKey: state.periodKey,
          unit: state.unit,
          used: state.used,
          limit: state.limit,
          percent: state.percent,
          resetsAt: state.resetsAt,
          stops,
        },
        dedupeKey: `usage_cap.reached:${orgId}:${state.id}:${state.periodKey}:${state.limit}`,
        runAt: now,
      });
      if (enqueued) {
        log.warn(
          `[usage-caps] cap reached: ${state.id} (${formatCapAmount(state.unit, state.used)} / ${formatCapAmount(state.unit, state.limit)}; resets ${state.resetsAt})`,
          {
            orgId,
            capId: state.id,
            scope: state.scope,
            agentId: state.agentId,
            period: state.period,
            periodKey: state.periodKey,
            unit: state.unit,
            used: state.used,
            limit: state.limit,
            resetsAt: state.resetsAt,
            stops,
          },
        );
      }
      continue;
    }
    if (customThresholds) {
      for (const threshold of customThresholds) {
        if (state.percent < threshold) continue;
        const enqueued = await enqueue(db, {
          orgId,
          kind: USAGE_CAP_JOB,
          payload: {
            capId: state.id,
            scope: state.scope,
            agentId: state.agentId,
            period: state.period,
            periodKey: state.periodKey,
            unit: state.unit,
            used: state.used,
            limit: state.limit,
            percent: state.percent,
            threshold,
            resetsAt: state.resetsAt,
            stops,
          },
          dedupeKey: `usage_cap.threshold:${orgId}:${state.id}:${state.periodKey}:${state.limit}:${threshold}`,
          runAt: now,
        });
        if (enqueued) {
          log.warn(
            `[usage-caps] cap crossed ${threshold}% (${state.percent}%): ${state.id} (${formatCapAmount(state.unit, state.used)} / ${formatCapAmount(state.unit, state.limit)}; resets ${state.resetsAt})`,
            {
              orgId,
              capId: state.id,
              scope: state.scope,
              agentId: state.agentId,
              period: state.period,
              periodKey: state.periodKey,
              unit: state.unit,
              used: state.used,
              limit: state.limit,
              percent: state.percent,
              threshold,
              resetsAt: state.resetsAt,
            },
          );
        }
      }
      continue;
    }
    if (state.warn) {
      const [first] = await db
        .insert(outbox)
        .values({
          orgId,
          kind: "usage_cap.warn",
          payload: {
            capId: state.id,
            scope: state.scope,
            agentId: state.agentId,
            period: state.period,
            periodKey: state.periodKey,
            unit: state.unit,
            percent: state.percent,
          },
          status: "done",
          completedAt: now,
          dedupeKey: `usage_cap.warn:${orgId}:${state.id}:${state.periodKey}:${state.limit}`,
        })
        .onConflictDoNothing()
        .returning({ id: outbox.id });
      if (first) {
        log.warn(
          `[usage-caps] cap at ${state.percent}%: ${state.id} (${formatCapAmount(state.unit, state.used)} / ${formatCapAmount(state.unit, state.limit)}; resets ${state.resetsAt})`,
          {
            orgId,
            capId: state.id,
            scope: state.scope,
            agentId: state.agentId,
            period: state.period,
            periodKey: state.periodKey,
            unit: state.unit,
            used: state.used,
            limit: state.limit,
            percent: state.percent,
            resetsAt: state.resetsAt,
          },
        );
      }
    }
  }
}

/**
 * Evaluates usage caps after usage is recorded to emit threshold/100% marks without ever throwing
 * back into the caller (the model call has already completed).
 */
export async function recordUsageCapActivity(
  db: Executor,
  orgId: string,
  agentId?: string | null,
  options: { now?: Date; log?: UsageCapLog } = {},
) {
  try {
    const config = await orgUsageCaps(db, orgId);
    if (!anyUsageCap(config)) return;
    const now = options.now ?? new Date();
    const totals = await orgUsageCapTotals(db, orgId, now);
    const states = evaluateUsageCaps(config, totals, now, agentId);
    await recordCapMarks(db, orgId, states, config.stops, { ...options, alertPercents: config.alertPercents });
  } catch {
    // Recording cap warnings is best-effort and never breaks a completed model call.
  }
}

export interface UsageCapCheckResult {
  stops: UsageCapStops;
  states: UsageCapState[];
  blocked: UsageCapState | null;
}

/**
 * Checks whether new work is allowed before starting.
 *
 * - Under `stops: "unattended"` (default), human-waiting work (`personWaiting: true`) is NEVER blocked.
 * - Under `stops: "everything"`, all new work checks workspace caps + `agentId` caps and returns the
 *   reached cap with the latest `resetsAt`.
 * - Callers gate before starting new work and between a run's turns (`executor.ts`); a turn under way is never cut.
 */
export async function checkUsageCap(
  db: Executor,
  orgId: string,
  options: { agentId?: string | null; personWaiting: boolean; now?: Date; log?: UsageCapLog },
): Promise<UsageCapCheckResult> {
  const config = await orgUsageCaps(db, orgId);
  if (!anyUsageCap(config)) return { stops: config.stops, states: [], blocked: null };
  const now = options.now ?? new Date();
  const totals = await orgUsageCapTotals(db, orgId, now);
  const states = evaluateUsageCaps(config, totals, now, options.agentId);
  const candidate = blockingCap(states);
  const blocked = options.personWaiting && config.stops !== "everything" ? null : candidate;
  if (candidate) {
    // Ensures lowering a cap below existing spend still emits its single notice on gate hit.
    await recordCapMarks(db, orgId, states, config.stops, {
      now,
      log: options.log,
      alertPercents: config.alertPercents,
    }).catch(() => {});
  }
  return { stops: config.stops, states, blocked };
}

/** Throws `UsageCapExceededError` when `checkUsageCap` finds a blocking cap. */
export async function assertUsageCapAllowed(
  db: Executor,
  orgId: string,
  options: { agentId?: string | null; personWaiting: boolean; now?: Date; log?: UsageCapLog },
) {
  const res = await checkUsageCap(db, orgId, options);
  if (res.blocked) {
    const c = res.blocked;
    throw new UsageCapExceededError(
      c.id,
      c.scope,
      c.agentId,
      c.period,
      c.unit,
      c.used,
      c.limit,
      c.resetsAt,
      formatUsageCapMessage(c),
    );
  }
}

/** Outbox job handler: delivers a single notification per `(capId, periodKey, limit[, threshold])`. */
export async function notifyUsageCapReached(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  rawPayload: Record<string, unknown>,
) {
  const capId = String(rawPayload.capId ?? "");
  const scope: UsageCapScope = rawPayload.scope === "agent" ? "agent" : "workspace";
  const agentId = typeof rawPayload.agentId === "string" && rawPayload.agentId ? rawPayload.agentId : null;
  const period: UsageCapPeriod = rawPayload.period === "month" ? "month" : "day";
  const periodKey = String(rawPayload.periodKey ?? "");
  const unit: UsageCapUnit = rawPayload.unit === "usd" ? "usd" : "tokens";
  const used = Number(rawPayload.used ?? 0);
  const limit = Number(rawPayload.limit ?? 0);
  const percent = Number(rawPayload.percent ?? 100);
  const threshold =
    typeof rawPayload.threshold === "number" &&
    Number.isInteger(rawPayload.threshold) &&
    rawPayload.threshold >= 1 &&
    rawPayload.threshold <= 99
      ? rawPayload.threshold
      : null;
  const resetsAt = String(rawPayload.resetsAt ?? "");
  const stops: UsageCapStops = rawPayload.stops === "everything" ? "everything" : "unattended";
  if (!capId || !periodKey || !(limit > 0) || !resetsAt) return;

  const [[org], [agent], deciderRows] = await Promise.all([
    deps.db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId)).limit(1),
    agentId
      ? deps.db
          .select({ name: agents.name, ownerUserId: agents.ownerUserId })
          .from(agents)
          .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)))
          .limit(1)
      : Promise.resolve([]),
    deps.db
      .select({ userId: organizationMembers.userId })
      .from(organizationMembers)
      .where(
        and(
          eq(organizationMembers.orgId, orgId),
          maySql(orgId, organizationMembers.userId, "configure"),
          maySql(orgId, organizationMembers.userId, "view_usage"),
        ),
      ),
  ]);

  const userIds = new Set(deciderRows.map((r) => r.userId));
  // Token caps are safe to share with the agent's owner even without `view_usage`; USD caps go only to `view_usage` deciders.
  if (unit === "tokens" && agent?.ownerUserId) {
    userIds.add(agent.ownerUserId);
  }
  if (userIds.size === 0) return;

  const label = scope === "agent" ? (agent?.name ?? "") : (org?.name ?? "");
  const stateSnapshot: UsageCapState = {
    id: capId,
    scope,
    agentId,
    period,
    periodKey,
    unit,
    used,
    limit,
    percent,
    warn: true,
    reached: threshold === null,
    resetsAt,
  };
  await notify(deps, {
    orgId,
    userIds,
    kind: "usage_cap",
    groupKey:
      threshold !== null
        ? `usage_cap:${capId}:${periodKey}:${limit}:${threshold}`
        : `usage_cap:${capId}:${periodKey}:${limit}`,
    actor: agentId ? { type: "agent", id: agentId } : null,
    source: {
      ...(agentId ? { agentId } : {}),
      ...(label ? { label } : {}),
    },
    latest: {
      reason: capReasonCode({ scope, period, unit }),
      statusTo: stops,
      expiresAt: resetsAt,
      percent: threshold !== null ? threshold : percent,
      ...(unit === "usd" ? { limitUsd: limit } : { limitTokens: limit }),
      ...(label ? { title: label } : {}),
      text:
        threshold !== null
          ? formatUsageCapThresholdMessage(stateSnapshot, threshold)
          : formatUsageCapMessage(stateSnapshot),
    },
  });
}
