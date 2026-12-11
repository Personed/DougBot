import type { AgentWork } from "@talos/client";
import { WAIT_WORDS, workLine } from "@talos/client/lib/agent-work";
import { isAuto } from "@talos/client/lib/providers";
import type { WorkItem } from "@talos/client/lib/working";
import type { TFunction } from "i18next";
import type { DidLine } from "./logic";

/*
 * The light profile's and "Seu time agora"'s rules, pure (unit-tested): what an agent's day holds, how much of its
 * month is used, and one line per agent of what it is doing for the team now.
 */

/** Rows of "Hoje" at most: what it is on, then what it did. */
export const TODAY_SHOWN = 5;

/** The start of `now`'s local day. */
const dayStart = (now: number) => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

export type TodayRow = { kind: "work"; key: string; work: WorkItem } | { kind: "did"; key: string; did: DidLine };

/**
 * An agent's day: the work it is on now (its newest first), then what it did for the viewer since midnight, newest
 * first, at most `TODAY_SHOWN` in all.
 */
export function todayRows(work: readonly WorkItem[], did: readonly DidLine[], now: number): TodayRow[] {
  const from = dayStart(now);
  const rows: TodayRow[] = [
    ...work.map((w) => ({ kind: "work" as const, key: w.key, work: w })),
    ...did
      .filter((d) => Date.parse(d.at) >= from)
      .sort((a, b) => b.at.localeCompare(a.at))
      .map((d) => ({ kind: "did" as const, key: d.key, did: d })),
  ];
  return rows.slice(0, TODAY_SHOWN);
}

/**
 * "Este mês" as one share, 0–100: on a plan its busiest window's use, else the budget's (the money spent over the
 * budget where the API gives it). Null when there is nothing to measure.
 */
export function monthShare(input: {
  planUsed: number | null;
  spend: { kind: "money"; fraction: number } | { kind: "percent"; percent: number } | null;
}): number | null {
  if (input.planUsed !== null) return clamp(input.planUsed);
  if (!input.spend) return null;
  return clamp(input.spend.kind === "money" ? input.spend.fraction * 100 : input.spend.percent);
}

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/** A wait that isn't on you: another's approval or answer, its computer, its AI provider or a spent quota. */
export type HeldWork = AgentWork & { state: keyof typeof WAIT_WORDS };

/** What an agent shows in "Seu time agora". */
export type TeamNow =
  | { kind: "working"; work: WorkItem; progress: number | null }
  | { kind: "waiting"; what: string | null }
  | { kind: "held"; work: HeldWork }
  | { kind: "free" }
  | { kind: "stopped"; why: "out" | "offline" };

const heldWork = (work: AgentWork | null | undefined): HeldWork | null =>
  work && work.state in WAIT_WORDS ? (work as HeldWork) : null;

/**
 * One agent's line for the team: waiting on you first (your ok or answer, or a request of its own), then paused on
 * something else (`theirs`, the work its status says, as the web's list reads it), then at work (its newest work, a
 * bar when it has a plan), then stopped (out of office, held or without an AI), else free.
 *
 * A run in `waiting_input` is parked on anything, its AI provider and a spent quota included: it waits on you only
 * where the status says so. `theirs` undefined: an older server says nothing of it, and a parked run reads as yours.
 */
export function teamNowOf(input: {
  presence: "online" | "working" | "waiting" | "out" | "offline" | null;
  work: readonly WorkItem[];
  waiting: readonly { title: string }[];
  theirs?: AgentWork | null | undefined;
}): TeamNow {
  const stuck = input.work.find((w) => w.waiting);
  if (input.waiting.length > 0 || input.presence === "waiting" || (stuck && input.theirs === undefined))
    return { kind: "waiting", what: stuck?.what ?? input.waiting[0]?.title ?? null };
  const held = heldWork(input.theirs);
  if (held) return { kind: "held", work: held };
  const at = input.work.find((w) => !w.waiting);
  if (at) return { kind: "working", work: at, progress: progressOf(at.plan) };
  if (input.presence === "out" || input.presence === "offline") return { kind: "stopped", why: input.presence };
  return { kind: "free" };
}

/**
 * A paused agent's two lines, in the web's words: its status line ("O limite de uso da IA acabou · volta às 19:45"),
 * else the list's short word for the wait ("IA fora do ar") with how long under it.
 */
export function heldWords(
  t: TFunction,
  locale: string,
  held: HeldWork,
  said: string | null | undefined,
  now = Date.now(),
): { line: string; sub: string | null } {
  if (said) return { line: said, sub: null };
  const word = workLine(t, locale, held, { agentName: () => undefined }, now);
  return { line: word?.text ?? "", sub: word?.time ?? null };
}

/** A plan's share done, 0–1; null without one. */
export const progressOf = (plan: WorkItem["plan"]): number | null =>
  plan && plan.total > 0 ? Math.max(0, Math.min(1, plan.done / plan.total)) : null;

/** The team's order: at work or waiting on you, then paused, free, stopped; inside each, as the directory lists them. */
export const TEAM_ORDER: Record<TeamNow["kind"], number> = { waiting: 0, working: 0, held: 1, free: 2, stopped: 3 };

/** The model a key's agent thinks with, as its settings row says it: Automático by its word, never "auto". */
export const keyModelWords = (t: TFunction, model: string, labelOf: (model: string) => string | null | undefined) =>
  isAuto(model) ? t("brain.auto.label") : (labelOf(model) ?? model);
