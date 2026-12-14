import type { TFunction } from "i18next";
import type { OrgSummary, ScreenKind, WorkView } from "../api/types";
import { isScreenTool } from "../browser";
import { isSilentAutoWork } from "./long-work";
import { calmChat } from "./simple-mode";
import {
  formatDuration,
  quietLine,
  quietWork,
  savedOneLine,
  showsActivity,
  type ToolItem,
  toolCalls,
  workMeta,
  workSteps,
} from "./work";

/**
 * How an agent's reply shows the work behind it (docs/adr/doug-0046-conversation-without-technique.md):
 * - `shown`: its steps under it, as before, for a person who turned them on (`showActivity`);
 * - `folded`: a discreet "Ver detalhes" under the reply, closed, that opens the same steps;
 * - `none`: nothing behind the reply worth a link.
 * What is for the person (approvals, files, live blocks, polls, questions, the messages it read) never folds.
 */
export type ReplyWork = "shown" | "folded" | "none";

export interface ReplyWorkInput {
  /** The reply's `meta` (its `meta.work`, when the steps come from the saved run). */
  meta?: Record<string, unknown> | undefined;
  /** The run's own steps, when the app still holds them (live, kept a moment after, or a stopped run's row). */
  items?: ToolItem[] | null | undefined;
  /** Steps on a screen's own card (where it browsed, its desktop): how many. */
  trails?: number;
  /** Screens whose calls those cards show, left out of the steps. */
  skipScreens?: readonly ScreenKind[];
}

/** Whether a reply has steps or screen trails to show behind it (a lone quick read that fed the answer has none). */
export function replyHasWork({ meta, items, trails = 0, skipScreens = [] }: ReplyWorkInput): boolean {
  if (trails > 0) return true;
  if (items) return toolCalls(items) > 0 && !quietWork(items);
  const compact = workMeta(meta);
  if (!compact) return false;
  const onCard = (name: string) => skipScreens.some((screen) => isScreenTool(name, screen));
  if (workSteps(compact, onCard) === 0) return false;
  const lone = savedOneLine(meta, onCard);
  return !(lone && lone.ms !== null && quietLine(lone));
}

export function replyWork(org: Pick<OrgSummary, "showActivity"> | null | undefined, input: ReplyWorkInput): ReplyWork {
  if (showsActivity(org)) return "shown";
  return replyHasWork(input) ? "folded" : "none";
}

// ───────────────────────────── card or line (ADR doug-0046 addendum 2026-11-27) ─────────────────────────────

/** A run past this is long work: its reply's work is a card, never a quiet line. */
export const LONG_REPLY_MS = 60_000;

/**
 * How a reply's work looks under its words (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-11-27):
 * - `card`: long work (background work, a run past `LONG_REPLY_MS`, or one that delivered files or tasks) in a discreet
 *   card: how it stands, its steps folded, its actions, what it delivered;
 * - `line`: a quick reply's single quiet line ("Feito · 2 passos ›"), opening its steps in place;
 * - `shown`: the steps under the reply, as before, for a person who turned them on (`showActivity`);
 * - `none`: nothing to show, also a reply whose files are its delivery (`showsFiles`).
 * Decided from what the app already holds, so every app reads it the same. In calm chat (`calmChat`, the addendum of
 * 2026-12-04) only background work still at work or in line is a `card`; everything else is `none`.
 */
export type ReplyLook = "card" | "line" | "shown" | "none";

export interface ReplyLookInput extends ReplyWorkInput {
  /** The background work this reply anchors (`message.longWork`): always a card. */
  longWork?: Pick<WorkView, "status"> | null;
  /** How long its run took (`meta.work.durationMs`), or has taken so far. */
  durationMs?: number | null;
  /** How many things it delivered that the reply doesn't already show (`proofOf(meta).length`). */
  delivered?: number;
  /** Its run was stopped or cut short: its stopped line says how it ended, so no "Pronto" card. */
  stopped?: boolean;
  /**
   * The reply shows what it made as cards (`meta.artifacts`: a picture, a video, a file): that is the delivery, so a
   * run with nothing else to tell needs no "O que ele fez" card under it.
   */
  showsFiles?: boolean;
}

export function replyLook(org: Pick<OrgSummary, "showActivity"> | null | undefined, input: ReplyLookInput): ReplyLook {
  // Calm chat (addendum 2026-12-04): the reply speaks for itself. Only background work still at work keeps its line.
  if (calmChat(org)) return input.longWork && !replyWorkOver(input.longWork) ? "card" : "none";
  if (input.longWork) return "card";
  // A picture or a video the reply shows is the delivery itself: no steps and no card under it (unless it stopped).
  if (input.showsFiles && !input.delivered && !input.stopped) return "none";
  const work = replyWork(org, input);
  if (work === "shown") return "shown";
  if (input.stopped) return work === "folded" ? "line" : "none";
  const delivered = (input.delivered ?? 0) > 0;
  // A long run with nothing behind it (it only thought) has nothing to fold: no card for a bare clock.
  if (delivered || (work === "folded" && (input.durationMs ?? 0) >= LONG_REPLY_MS)) return "card";
  return work === "folded" ? "line" : "none";
}

/** Background work that is no longer at work (done, failed, stopped): calm chat lets its reply speak. */
const replyWorkOver = (w: Pick<WorkView, "status">) => w.status !== "live" && w.status !== "queued";

/**
 * The server's own anchor of a work it moved to the background (`work_auto_moved`: "Isso vai levar um tempo…") says
 * nothing itself (`workAnchorBody`): its line under it speaks. In calm chat that line draws nothing while the work goes
 * on (the dots under the last message say it is at work, `calmWorkLine`) and goes once the work is over (`replyLook`),
 * so the row never has anything to show and is not drawn: never an empty bubble, nor a face alone in a gap. A
 * safety-net anchor marked `silent` (its run already spoke) is hidden in calm chat in every state, also before its
 * `longWork` attaches (ADR doug-0046, addendum 2026-12-10).
 */
export function silentWorkAnchor(
  org: Pick<OrgSummary, "showActivity"> | null | undefined,
  m: { meta?: Record<string, unknown> | null; longWork?: Pick<WorkView, "status"> | null },
): boolean {
  if (calmChat(org) && isSilentAutoWork(m.meta)) return true;
  if (!m.longWork || m.meta?.bodyCode !== "work_auto_moved") return false;
  return calmChat(org) || replyLook(org, { longWork: m.longWork }) === "none";
}

/** A run at work, by how long it has worked: a card past `LONG_REPLY_MS`, a line once it made a call, else nothing. */
export function liveLook(elapsedMs: number, calls: number): Exclude<ReplyLook, "shown"> {
  if (elapsedMs >= LONG_REPLY_MS) return "card";
  return calls > 0 ? "line" : "none";
}

/** How long a saved reply's run took, from its `meta.work`; null when the server didn't say. */
export const replyDurationMs = (meta: Record<string, unknown> | undefined) => workMeta(meta)?.durationMs ?? null;

/** How many steps a saved reply's work stands for (the line's and the card's count). */
export function replySteps({ meta, items, skipScreens = [] }: ReplyWorkInput): number {
  if (items) return toolCalls(items);
  const compact = workMeta(meta);
  if (!compact) return 0;
  return workSteps(compact, (name) => skipScreens.some((screen) => isScreenTool(name, screen)));
}

/**
 * The quick reply's line: "Feito · 2 passos" once done; at work, what it does now (`waitStep`, simple words on simple
 * screens) and its step: "Buscando… · passo 2", "passo 2 de 4" when its plan says how many.
 */
export function replyLineText(
  t: TFunction,
  line: { done: true; steps: number } | { done: false; now: string; step: number; total?: number | null },
): string {
  if (line.done) return t("chat.work.line.done", { count: line.steps });
  if (line.step <= 0) return line.now;
  const step = line.total
    ? t("chat.work.line.stepOf", { n: line.step, total: line.total })
    : t("chat.work.line.step", { n: line.step });
  return `${line.now} · ${step}`;
}

/** A finished reply's card title: "Pronto em 40 s", "Pronto em 7 min". */
export const replyCardDone = (t: TFunction, ms: number | null) =>
  ms === null ? t("work.card.ready") : t("work.card.done", { duration: formatDuration(t, ms) });

/** Whether a reply shows files it made as cards (`meta.artifacts`), the delivery `replyLook`'s `showsFiles` reads. */
export function replyShowsFiles(meta: unknown): boolean {
  if (!meta || typeof meta !== "object") return false;
  // A picture or a video still being made holds its place too (`meta.generations`).
  const { artifacts, generations } = meta as { artifacts?: unknown; generations?: unknown };
  return (Array.isArray(artifacts) && artifacts.length > 0) || (Array.isArray(generations) && generations.length > 0);
}
