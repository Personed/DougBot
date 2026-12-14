import { planState } from "@talos/ui/plan-state";
import type { Agent, AgentSetup, AgentSetupResult, AgentStatus, AiAccounts, AiLimit } from "../api/types";
import { accountCardTitle, standingOf } from "./ai-panel";
import { managesAgent } from "./audience";
import { mayPickModel } from "./brain-picker";
import { AUTO } from "./providers";
import { isRightHand } from "./right-hand";

/*
 * "Sem cota agora" at the top of the Painel de IA (ADR doug-0003, addendum 2026-11-28): every agent the viewer may
 * change that is stopped at a limit (its plan's, or its month's budget), and one AI with room to move them all to, in
 * one go, through "Usar em outros agentes" (`applySetup`), which decides each agent by its own rules. Shared by the
 * web and the phone, so both list the same agents and offer the same places.
 */

/** Why an agent is stopped: its plan's limit, or its monthly budget on a key. */
export type QuotaReason = "plan" | "budget";

/** An agent stopped at a limit, as the section lists it. */
export interface StuckAgent {
  agent: Agent;
  reason: QuotaReason;
  /** The account at its limit, by its card's title and maker's mark; null: on a key, or not known. */
  account: { mark: string; title: string } | null;
  /** When it comes back; null when nobody said. */
  until: string | null;
}

const PLAN_KINDS = new Set(["out_of_plan", "waiting_plan"]);
const BUDGET_KINDS = new Set(["out_of_budget", "waiting_budget"]);

/**
 * The agents the section lists, in the directory's order: out of office (§12) or waiting on their plan or budget, or
 * stopped on an account at its limit (`…/ai-limits`), that the viewer may change (`mayPickModel`). The right hand
 * thinks with each person's own AI and is never out for a plan: never listed.
 */
export function stuckAgents(
  agents: readonly Agent[],
  statuses: readonly AgentStatus[] | undefined,
  limits: readonly AiLimit[] | undefined,
  viewerId: string | null | undefined,
  now = Date.now(),
): StuckAgent[] {
  const status = new Map((statuses ?? []).map((s) => [s.agentId, s]));
  const live = (limits ?? []).filter((l) => !(l.until && Date.parse(l.until) <= now));
  const alertOf = (id: string) => live.find((l) => l.agents.some((a) => a.id === id));
  return agents.flatMap((agent): StuckAgent[] => {
    if (isRightHand(agent) || !mayPickModel(agent, viewerId, managesAgent(agent))) return [];
    const s = status.get(agent.id);
    const kind = s?.status?.kind ?? null;
    const alert = alertOf(agent.id);
    const budget = kind !== null && BUDGET_KINDS.has(kind);
    const plan = (kind !== null && PLAN_KINDS.has(kind)) || alert !== undefined;
    // Out with a line of its own words: its brain says which limit.
    const out = s?.presence === "out" && !budget && !plan;
    if (!budget && !plan && !out) return [];
    const reason: QuotaReason = budget || (out && agent.brain?.kind === "model") ? "budget" : "plan";
    const said = (kind !== null && s?.status?.until) || alert?.until || null;
    const until = said && Date.parse(said) > now ? said : null;
    if (reason === "budget") return [{ agent, reason, account: null, until }];
    const account = alert
      ? { mark: alert.provider ?? alert.kind, title: accountCardTitle(alert) }
      : agent.brain?.account
        ? { mark: agent.brain.provider ?? agent.brain.kind, title: agent.brain.account }
        : null;
    return [{ agent, reason, account, until }];
  });
}

/** A place with room the section can move the agents to. */
export interface QuotaTarget {
  key: string;
  /** An account on a computer, a computer's own sign-in, or the workspace's key (Automático). */
  kind: "account" | "own" | "key";
  /** A `ProviderLogo` id; null for the key, whose maker Automático picks. */
  mark: string | null;
  /** "Claude Max", "Conta deste computador"; empty for the key (the screens word it). */
  title: string;
  /** Whose it is, by first name; null: nobody's, or the viewer's own. */
  owner: string | null;
  /** The computer it is on; null for the key. */
  computer: string | null;
  /** How full its tightest window is (0 to 100); the key has no quota. */
  used: number;
  setup: AgentSetup;
}

/**
 * The places with room, best first: plans before the key (a plan is already paid for), then the ones on the computer
 * most of the stuck agents think on (an agent moves only between accounts of its own computer), then the emptiest.
 * Accounts at their limit or signed out are left out. `hasKey`: the workspace has a key the agents may think with.
 */
export function quotaTargets(
  ai: Pick<AiAccounts, "accounts" | "computers"> | null | undefined,
  hasKey: boolean,
  ownTitle: (kind: string, plan: string | null) => string,
  stuck: readonly StuckAgent[] = [],
  now = Date.now(),
): QuotaTarget[] {
  const used = (usage: Parameters<typeof planState>[0] | null | undefined) => (usage ? planState(usage, now).used : 0);
  const accounts = (ai?.accounts ?? []).flatMap((a): QuotaTarget[] => {
    const standing = standingOf(a, now);
    if (standing === "limited" || standing === "signed_out") return [];
    return [
      {
        key: a.id,
        kind: "account",
        mark: a.provider ?? a.kind,
        title: accountCardTitle(a),
        owner: a.mine ? null : (a.ownerName?.split(" ")[0] ?? null),
        computer: a.computer || null,
        used: Math.round(used(a.usage)),
        setup: { brain: a.kind, machineId: a.machineId, account: a.id, model: null },
      },
    ];
  });
  const own = (ai?.computers ?? []).flatMap((c) =>
    (["claude_code", "codex", "cursor"] as const).flatMap((kind): QuotaTarget[] => {
      const o = c.own?.[kind];
      if (!o || standingOf({ usage: o.usage ?? null }, now) === "limited") return [];
      return [
        {
          key: `${c.machineId}:${kind}`,
          kind: "own",
          mark: kind,
          title: ownTitle(kind, o.plan ?? null),
          owner: null,
          computer: c.name,
          used: Math.round(used(o.usage)),
          setup: { brain: kind, machineId: c.machineId, account: null, model: null },
        },
      ];
    }),
  );
  const key: QuotaTarget[] = hasKey
    ? [
        {
          key: "key",
          kind: "key",
          mark: null,
          title: "",
          owner: null,
          computer: null,
          used: 0,
          setup: { brain: "model", model: AUTO },
        },
      ]
    : [];
  const here = (t: QuotaTarget) => stuck.filter((s) => t.computer && s.agent.brain?.computer === t.computer).length;
  const plans = [...accounts, ...own].sort((a, b) => here(b) - here(a) || a.used - b.used);
  return [...plans, ...key];
}

/**
 * Whether a place can get an agent going at all, before the server's preview says so: a key doesn't lift a spent
 * budget, which is the agent's own on any key.
 */
export const targetHelps = (target: Pick<QuotaTarget, "kind">, s: Pick<StuckAgent, "reason">) =>
  !(target.kind === "key" && s.reason === "budget");

/**
 * The agents a switch moves, from the server's preview: those that take the place whole. One that would keep its own
 * account (another person's plan, still at its limit) or already thinks so doesn't get going: left out.
 */
export const movers = (results: readonly AgentSetupResult[]) =>
  results.filter((r) => r.status === "applied" && !r.keeps).map((r) => r.agentId);
