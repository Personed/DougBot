import { type BrainEffort, isBrainEffort, type PlanUsage } from "@talos/adapters";
import type {
  AccountRunOrigin,
  AgentBrainChain,
  AgentBrainChainStep,
  MachineAccountPolicy,
  MachineAccountRole,
} from "@talos/db";
import { ACCOUNT_RUN_ORIGINS, MACHINE_ACCOUNT_ROLES } from "@talos/db";
import { AUTO_MODEL, isAutoModel } from "@talos/providers";
import { ownPoolModel, planState, usageForModel } from "@talos/ui/plan-state";
import { BRAIN_KINDS, type BrainKind } from "./brains/types";
import { ValidationError } from "./errors";

const isEffortSetting = (v: unknown): v is BrainEffort | "auto" => isBrainEffort(v) || v === AUTO_MODEL;

export type RoutineBrainKind = BrainKind;

/** Context AI setting stored on `routines.brain`, `agents.routine_brain`, or `agents.handoff_brain`. */
export type RoutineBrainSetting = {
  brain: RoutineBrainKind;
  model: string | null;
  account: string | null;
  effort: BrainEffort | "auto" | null;
  credentialId?: string | null;
};

/** Reads a stored context brain setting safely; anything malformed reads as null. */
export function routineBrainOf(value: unknown): RoutineBrainSetting | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.brain !== "string" || !(BRAIN_KINDS as readonly string[]).includes(v.brain)) return null;
  const credentialId = typeof v.credentialId === "string" && v.credentialId ? v.credentialId : null;
  return {
    brain: v.brain as RoutineBrainKind,
    model: typeof v.model === "string" && v.model ? v.model : null,
    account: v.brain === "model" ? null : typeof v.account === "string" && v.account ? v.account : null,
    effort: isEffortSetting(v.effort) ? v.effort : null,
    ...(v.brain === "model" && credentialId ? { credentialId } : {}),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_NAME_RE = /^[^\s]{1,80}$/;

export const isMachineAccountRole = (v: unknown): v is MachineAccountRole =>
  typeof v === "string" && (MACHINE_ACCOUNT_ROLES as readonly string[]).includes(v);

export const accountRoleOf = (v: unknown): MachineAccountRole => (isMachineAccountRole(v) ? v : "queue");

export const isAccountRunOrigin = (v: unknown): v is AccountRunOrigin =>
  typeof v === "string" && (ACCOUNT_RUN_ORIGINS as readonly string[]).includes(v);

/** Reads stored `machine_accounts.policy` safely, returning null when nothing is restricted. */
export function readAccountPolicy(raw: unknown): MachineAccountPolicy | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const out: MachineAccountPolicy = {};
  if (typeof r.maxWindowPercent === "number" && Number.isInteger(r.maxWindowPercent)) {
    if (r.maxWindowPercent >= 10 && r.maxWindowPercent < 100) out.maxWindowPercent = r.maxWindowPercent;
  }
  if (Array.isArray(r.allowedOrigins)) {
    const origins = [...new Set(r.allowedOrigins.filter(isAccountRunOrigin))];
    if (origins.length < ACCOUNT_RUN_ORIGINS.length) out.allowedOrigins = origins;
  }
  if (Array.isArray(r.allowedModels)) {
    const models = [
      ...new Set(r.allowedModels.filter((m): m is string => typeof m === "string" && m.trim().length > 0)),
    ];
    if (models.length > 0) out.allowedModels = models;
  }
  if (Array.isArray(r.allowedAgentIds)) {
    const ids = [
      ...new Set(r.allowedAgentIds.filter((id): id is string => typeof id === "string" && UUID_RE.test(id))),
    ];
    if (ids.length > 0) out.allowedAgentIds = ids;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Validates and normalizes `machine_accounts.policy` input from app routes (docs/adr/doug-0171-surgical-plan-control.md). */
export function normalizeAccountPolicy(raw: unknown): MachineAccountPolicy | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("Account rules must be an object", "account.invalid_policy");
  }
  const r = raw as Record<string, unknown>;
  const out: MachineAccountPolicy = {};
  if (r.maxWindowPercent !== undefined && r.maxWindowPercent !== null) {
    if (
      typeof r.maxWindowPercent !== "number" ||
      !Number.isInteger(r.maxWindowPercent) ||
      r.maxWindowPercent < 10 ||
      r.maxWindowPercent > 100
    ) {
      throw new ValidationError("Usage ceiling must be between 10 and 100 percent", "account.invalid_policy");
    }
    if (r.maxWindowPercent < 100) out.maxWindowPercent = r.maxWindowPercent;
  }
  if (r.allowedOrigins !== undefined && r.allowedOrigins !== null) {
    if (!Array.isArray(r.allowedOrigins) || r.allowedOrigins.some((o) => !isAccountRunOrigin(o))) {
      throw new ValidationError("Allowed origins must be chat, routine or handoff", "account.invalid_policy");
    }
    const origins = [...new Set(r.allowedOrigins as AccountRunOrigin[])];
    if (origins.length < ACCOUNT_RUN_ORIGINS.length) out.allowedOrigins = origins;
  }
  if (r.allowedModels !== undefined && r.allowedModels !== null) {
    if (!Array.isArray(r.allowedModels) || r.allowedModels.length > 40) {
      throw new ValidationError("Allowed models can list at most 40 models", "account.invalid_policy");
    }
    const models: string[] = [];
    for (const item of r.allowedModels) {
      if (typeof item !== "string" || !MODEL_NAME_RE.test(item.trim())) {
        throw new ValidationError("Each allowed model must be a valid model name", "account.invalid_policy");
      }
      const trimmed = item.trim();
      if (!models.includes(trimmed)) models.push(trimmed);
    }
    if (models.length > 0) out.allowedModels = models;
  }
  if (r.allowedAgentIds !== undefined && r.allowedAgentIds !== null) {
    if (!Array.isArray(r.allowedAgentIds) || r.allowedAgentIds.length > 200) {
      throw new ValidationError("Allowed agents can list at most 200 agents", "account.invalid_policy");
    }
    const ids: string[] = [];
    for (const item of r.allowedAgentIds) {
      if (typeof item !== "string" || !UUID_RE.test(item)) {
        throw new ValidationError("Each allowed agent must be an agent id", "account.invalid_policy");
      }
      if (!ids.includes(item)) ids.push(item);
    }
    if (ids.length > 0) out.allowedAgentIds = ids;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Reads stored `agents.brain_chain` safely; anything malformed returns null. */
export function readAgentBrainChain(raw: unknown): AgentBrainChain | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.mode !== "queue" && r.mode !== "pinned" && r.mode !== "custom") return null;
  const steps: AgentBrainChainStep[] = [];
  if (r.mode === "custom" && Array.isArray(r.steps)) {
    for (const item of r.steps.slice(0, 12)) {
      if (typeof item !== "object" || item === null) continue;
      const s = item as Record<string, unknown>;
      if (typeof s.accountId !== "string" || !UUID_RE.test(s.accountId)) continue;
      steps.push({
        accountId: s.accountId,
        ...(typeof s.model === "string" && s.model.trim() ? { model: s.model.trim().slice(0, 80) } : {}),
        ...(isEffortSetting(s.effort) ? { effort: s.effort } : {}),
      });
    }
  }
  const fb =
    typeof r.apiFallback === "object" &&
    r.apiFallback !== null &&
    typeof (r.apiFallback as Record<string, unknown>).model === "string" &&
    (r.apiFallback as Record<string, unknown>).model !== ""
      ? {
          model: String((r.apiFallback as Record<string, unknown>).model)
            .trim()
            .slice(0, 80),
          ...(typeof (r.apiFallback as Record<string, unknown>).credentialId === "string" &&
          UUID_RE.test((r.apiFallback as Record<string, unknown>).credentialId as string)
            ? { credentialId: (r.apiFallback as Record<string, unknown>).credentialId as string }
            : {}),
        }
      : null;
  return {
    mode: r.mode,
    ...(r.mode === "queue" && r.followPrimary === true ? { followPrimary: true } : {}),
    ...(r.mode === "custom" ? { steps } : {}),
    ...(r.end === "api" || r.end === "stop" ? { end: r.end } : {}),
    ...(fb ? { apiFallback: fb } : {}),
  };
}

/** Validates and normalizes `agents.brain_chain` input. */
export function normalizeAgentBrainChain(raw: unknown): AgentBrainChain | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("Brain reserve chain must be an object", "brain.invalid_chain");
  }
  const r = raw as Record<string, unknown>;
  if (r.mode !== "queue" && r.mode !== "pinned" && r.mode !== "custom") {
    throw new ValidationError("Reserve rule must be queue, pinned or custom", "brain.invalid_chain");
  }
  const out: AgentBrainChain = { mode: r.mode };
  if (r.mode === "queue" && r.followPrimary !== undefined) {
    if (typeof r.followPrimary !== "boolean") {
      throw new ValidationError("followPrimary must be true or false", "brain.invalid_chain");
    }
    if (r.followPrimary) out.followPrimary = true;
  }
  if (r.mode === "custom") {
    if (!Array.isArray(r.steps) || r.steps.length === 0 || r.steps.length > 12) {
      throw new ValidationError("Custom reserve chain needs 1 to 12 account steps", "brain.invalid_chain");
    }
    const seen = new Set<string>();
    out.steps = r.steps.map((item) => {
      if (typeof item !== "object" || item === null) {
        throw new ValidationError("Each chain step needs an account", "brain.invalid_chain");
      }
      const s = item as Record<string, unknown>;
      if (typeof s.accountId !== "string" || !UUID_RE.test(s.accountId) || seen.has(s.accountId)) {
        throw new ValidationError("Each chain step must name a distinct account", "brain.invalid_chain");
      }
      seen.add(s.accountId);
      if (
        s.model !== undefined &&
        s.model !== null &&
        (typeof s.model !== "string" || !MODEL_NAME_RE.test(s.model.trim()))
      ) {
        throw new ValidationError("Each chain step model must be valid", "brain.invalid_model");
      }
      if (s.effort !== undefined && s.effort !== null && !isEffortSetting(s.effort)) {
        throw new ValidationError("Choose auto, low, medium, high, xhigh or max", "brain.invalid_effort");
      }
      const effort = isEffortSetting(s.effort) ? s.effort : null;
      return {
        accountId: s.accountId,
        ...(typeof s.model === "string" && s.model.trim() ? { model: s.model.trim() } : {}),
        ...(effort ? { effort } : {}),
      };
    });
  }
  if (r.end !== undefined && r.end !== null) {
    if (r.end !== "stop" && r.end !== "api") {
      throw new ValidationError("End of chain must be stop or api", "brain.invalid_chain");
    }
    out.end = r.end;
  }
  if (r.apiFallback !== undefined && r.apiFallback !== null) {
    if (typeof r.apiFallback !== "object" || Array.isArray(r.apiFallback)) {
      throw new ValidationError("API fallback must name a model", "brain.invalid_chain");
    }
    const fb = r.apiFallback as Record<string, unknown>;
    if (typeof fb.model !== "string" || !fb.model.trim() || fb.model.trim().length > 80) {
      throw new ValidationError("API fallback must name a model", "brain.invalid_chain");
    }
    if (
      fb.credentialId !== undefined &&
      fb.credentialId !== null &&
      (typeof fb.credentialId !== "string" || !UUID_RE.test(fb.credentialId))
    ) {
      throw new ValidationError("API fallback credentialId is invalid", "brain.invalid_chain");
    }
    out.apiFallback = {
      model: fb.model.trim(),
      ...(fb.credentialId ? { credentialId: fb.credentialId as string } : {}),
    };
  }
  if (out.end === "api" && !out.apiFallback) {
    throw new ValidationError("Choose an API fallback model when end of chain is API", "brain.invalid_chain");
  }
  return out;
}

/** Returns the effective window percentage used for `kind` + `model` (Antigravity pools split cleanly). */
export function usedPercentOf(
  usage: PlanUsage | null | undefined,
  now: number,
  kind?: string,
  model?: string | null,
): number | null {
  if (!usage) return null;
  const bound = kind && ownPoolModel(kind, model) ? usageForModel(usage, kind, model) : usage;
  return bound && bound.windows.length > 0 ? planState(bound, now).used : null;
}

/** Earliest reset timestamp across currently active windows for reporting ceiling pauses. */
export function windowResetsAtOf(
  usage: PlanUsage | null | undefined,
  now: number,
  kind?: string,
  model?: string | null,
): string | undefined {
  if (!usage) return undefined;
  const bound = kind && ownPoolModel(kind, model) ? usageForModel(usage, kind, model) : usage;
  if (!bound) return undefined;
  let earliest: number | undefined;
  for (const w of bound.windows) {
    const t = w.resetsAt ? Date.parse(w.resetsAt) : Number.NaN;
    if (Number.isFinite(t) && t > now && (earliest === undefined || t < earliest)) earliest = t;
  }
  return earliest !== undefined ? new Date(earliest).toISOString() : undefined;
}

export type PolicyViolationKind = "paused" | "origin" | "agent" | "model" | "ceiling";

/** Checks whether an account's role or surgical policy refuses a run context (docs/adr/doug-0171-surgical-plan-control.md). */
export function policyViolation(
  row: { accountRole?: string | null; policy?: MachineAccountPolicy | null },
  ctx: { origin?: AccountRunOrigin; agentId?: string; model?: string | null },
  usedPercent: number | null,
): PolicyViolationKind | null {
  if (row.accountRole === "paused") return "paused";
  const p = readAccountPolicy(row.policy);
  if (!p) return null;
  if (Array.isArray(p.allowedOrigins) && ctx.origin && !p.allowedOrigins.includes(ctx.origin)) {
    return "origin";
  }
  if (Array.isArray(p.allowedAgentIds) && ctx.agentId && !p.allowedAgentIds.includes(ctx.agentId)) {
    return "agent";
  }
  if (
    Array.isArray(p.allowedModels) &&
    typeof ctx.model === "string" &&
    ctx.model.length > 0 &&
    !isAutoModel(ctx.model) &&
    !p.allowedModels.includes(ctx.model)
  ) {
    return "model";
  }
  if (typeof p.maxWindowPercent === "number" && usedPercent !== null && usedPercent >= p.maxWindowPercent) {
    return "ceiling";
  }
  return null;
}
