import type { AgentStatusKind, AiLimit } from "@talos/client";
import type { AppHref } from "../links/logic";
import type { AgentRowState } from "./now";

/*
 * What an agent's row on Conversas says at its right, under the time (the owner's reference of 4 December 2026): the
 * action that waits on you, how far its work is, that it stopped and why, or that all is well. Only from what the app
 * already knows (what waits on you, its run's plan, its AI account's limit, its own line): nothing is made up, a
 * percentage only where a plan counts its steps. Pure, so the order is unit-tested.
 */

/** Why an agent stopped: its AI account at its limit, its AI provider down, its budget spent, its computer off. */
export type PauseReason = "limit" | "provider" | "budget" | "computer";

export type RowStatus =
  /** It waits on you: the pending action, as a small button that opens it (`label` null: the kind's word). */
  | { kind: "action"; label: string | null; wait: "approval" | "question" | "mission"; href: AppHref | null }
  /** It stopped: a tag in place of its last line. */
  | { kind: "paused"; reason: PauseReason; computer?: string }
  /** It works on something with a plan: how far, in whole percent. */
  | { kind: "progress"; percent: number }
  /** All is well: it watches over something of its own (its own line), nothing waits and nothing stopped. */
  | { kind: "ok" }
  | null;

/** The status kinds that say its AI can't answer now, and why. */
const PAUSED_KINDS: Partial<Record<AgentStatusKind, PauseReason>> = {
  out_of_plan: "limit",
  provider_down: "provider",
  out_of_budget: "budget",
};

/**
 * A pending action's word for its button: the first word of its title when it reads as one (letters only, short:
 * "Publicar instagram" → "Publicar"), else null and the button says the kind's word ("Aprovar", "Responder").
 */
export function actionWord(title: string): string | null {
  const first = title.trim().split(/\s+/)[0] ?? "";
  if (!first || first.length > 14 || !/^\p{L}+$/u.test(first)) return null;
  return first.charAt(0).toLocaleUpperCase() + first.slice(1);
}

/** The agents an AI limit alert says stopped on it. */
export const stoppedByLimit = (alerts: readonly Pick<AiLimit, "agents">[] | undefined) =>
  new Set((alerts ?? []).flatMap((a) => a.agents.map((x) => x.id)));

/**
 * The row's status, in this order: what waits on you, then what stopped it (its account's limit, its status line's
 * out-of-office, its computer), then how far its planned work is, then "OK" for an agent at rest that says what it
 * watches over in its own words. Null: the row shows its last message alone.
 */
export function rowStatus(input: {
  state: AgentRowState | undefined;
  /** It is among the agents an AI limit alert says stopped. */
  limited: boolean;
  /** Its line now (ADR 0084): its own words, or one the server picked. */
  line: { by: "self" | "auto" | "wait"; kind: AgentStatusKind | null; text: string | null; quota?: object } | null;
  /** Something of its own thinks now. */
  working: boolean;
}): RowStatus {
  const { state, limited, line, working } = input;
  if (state?.kind === "waiting") {
    const wait = state.wait === "question" || state.wait === "mission" ? state.wait : "approval";
    return {
      kind: "action",
      label: wait === "approval" ? actionWord(state.title) : null,
      wait,
      href: state.href ?? null,
    };
  }
  // A spent quota is a limit, never a provider that is down.
  const reason = limited || line?.quota ? "limit" : line?.kind ? PAUSED_KINDS[line.kind] : undefined;
  if (reason) return { kind: "paused", reason };
  if (state?.kind === "computer") return { kind: "paused", reason: "computer", computer: state.computer };
  if (state?.kind === "working") {
    const plan = state.work.plan;
    return plan && plan.total > 0
      ? { kind: "progress", percent: Math.max(0, Math.min(100, Math.round((plan.done / plan.total) * 100))) }
      : null;
  }
  if (!working && line?.by === "self" && line.text?.trim()) return { kind: "ok" };
  return null;
}
