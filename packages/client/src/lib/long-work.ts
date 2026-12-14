import type { TFunction } from "i18next";
import type { AgentStatusLine, WorkView } from "../api/types";
import { reasonAsRest, runErrorText } from "./errors";
import { formatTime, lowerFirst } from "./format";
import { plainLines } from "./markdown";
import { usageWhen } from "./plan-usage";

/**
 * Long work (ADR 0121), the same on every app: the line under the agent's "Vou cuidar disso" (WorkLine on web, its
 * counterpart on the phone), the card's block and the agent's status line. Plain text, never cut: lines wrap, but for
 * the question it waits on, kept to two lines (its card, one tap away, has all of it).
 */

/** `t` with keys built at run time (a state's, a code's): the typed `t` of the web only takes literal keys. */
type Say = (key: string, options?: Record<string, unknown>) => string;
const loose = (t: TFunction) => t as unknown as Say;

/** Minutes as people say them: "12 min", "1 h 20 min". */
export function workDuration(t: TFunction, ms: number): string {
  const say = loose(t);
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return say("work.duration.minutes", { count: minutes });
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? say("work.duration.hoursMinutes", { h, m }) : say("work.duration.hours", { count: h });
}

export type WorkTone = "working" | "waiting" | "queued" | "done" | "failed" | "stopped";

export interface WorkLineView {
  tone: WorkTone;
  /**
   * The line itself, compact: "Em segundo plano · est. 5 min" (docs/adr/doug-0066-background-line.md). Under a
   * message, `next`, the update and Parar show only on hover; the card shows them all.
   */
  text: string;
  /** While it works, when the next update comes: "próximo update em ~8 min". */
  next: string | null;
  /** The latest update, as a second line (the agent's words, or the server's in the reader's language). */
  update: string | null;
  /** What it waits to hear, in place of that update: the question it asked. */
  question: { text: string; messageId: string | null } | null;
  /** "Tarefa #42", when it has a card. */
  task: { id: string; number: number; label: string } | null;
  /** Parar: while it isn't over, for who may stop it. */
  stop: { runId: string } | null;
  /** Ver resultado / Ver o que aconteceu: its end message. */
  result: { messageId: string; label: string } | null;
  /** Abrir conversa: where its updates are. */
  threadId: string | null;
}

export interface WorkLineContext {
  locale: string;
  now?: Date;
  /** The reader: "sua aprovação" when they asked for it. */
  meId?: string | null;
  agentName: string;
  /** Who stopped it, by id (null: unknown). */
  nameOf?: (userId: string) => string | null;
  /** The right hand that stopped it at someone's word, by id. */
  agentNameOf?: (agentId: string) => string | null | undefined;
  /** Who may stop it (`mayStopRun`: who asked, the agent's owner, an admin). */
  canStop: boolean;
  /** Shown inside the thread its updates go to: they are read there, so the line doesn't repeat the last one. */
  inUpdatesThread?: boolean;
  /**
   * Calm chat (`calmChat`, docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04): `workChatLine`
   * says nothing but a failure: the dots under the last message stand for the work.
   */
  calm?: boolean;
}

/** The line under a work's anchor, in the reader's language. */
export function workLine(t: TFunction, w: WorkView, c: WorkLineContext): WorkLineView {
  const say = loose(t);
  const now = c.now ?? new Date();
  const since = Date.parse(w.startedAt);
  const mine = Boolean(c.meId && w.requestedByUserId === c.meId);
  const task = w.issue ? { ...w.issue, label: say("work.task", { number: w.issue.number }) } : null;
  const over = workIsOver(w);
  const stop = !over && c.canStop && w.runId ? { runId: w.runId } : null;
  const asked = w.state === "waiting_input" ? w.question : null;
  // Its card draws the Markdown; a line of plain text can't.
  const question = asked ? { ...asked, text: plainLines(asked.text).join(" ") || asked.text } : null;
  // The last update is news only while it works: once over, the report says where it ended.
  const update = over || question || c.inUpdatesThread ? null : (w.lastUpdate?.text ?? null);
  const base = { task, stop, threadId: w.threadId, update, question, next: null };
  const took = workDuration(t, (w.finishedAt ? Date.parse(w.finishedAt) : now.getTime()) - since);
  if (w.status === "done" && !w.retrying)
    return {
      ...base,
      tone: "done",
      text: say("work.line.done", { duration: took }),
      result: w.resultMessageId ? { messageId: w.resultMessageId, label: say("work.result") } : null,
    };
  if (w.status === "failed")
    return {
      ...base,
      tone: "failed",
      text: say("work.line.failed"),
      result: w.resultMessageId ? { messageId: w.resultMessageId, label: say("work.whatHappened") } : null,
    };
  if (w.status === "canceled") {
    const name = w.canceledByAgentId
      ? c.agentNameOf?.(w.canceledByAgentId)
      : w.canceledByUserId
        ? c.nameOf?.(w.canceledByUserId)
        : null;
    return {
      ...base,
      tone: "stopped",
      text: name
        ? say("work.line.canceled", { name, duration: took })
        : say("work.line.canceledAnon", { duration: took }),
      result: null,
    };
  }
  if (w.state === "queued" || w.status === "queued")
    return {
      ...base,
      tone: "queued",
      text: say("work.line.queued", { agent: c.agentName, position: w.queuePosition ?? 1 }),
      result: null,
    };
  const waits: Partial<Record<NonNullable<WorkView["state"]>, string>> = {
    waiting_approval: mine ? "work.line.waitingApprovalYou" : "work.line.waitingApproval",
    waiting_input: (asked?.requestedForUserId ? asked.requestedForUserId === c.meId : mine)
      ? "work.line.waitingAnswerYou"
      : "work.line.waitingAnswer",
    waiting_computer: w.retrying ? "work.line.waitingComputerRetrying" : "work.line.waitingComputer",
  };
  if (w.retrying && w.state !== "waiting_computer")
    return { ...base, tone: "waiting", text: say("work.line.waitingComputerRetrying"), result: null };
  if (w.state === "paused")
    return {
      ...base,
      tone: "waiting",
      text: w.pausedUntil
        ? say("work.line.pausedUntil", { time: formatTime(c.locale, w.pausedUntil) })
        : say("work.line.paused"),
      result: null,
    };
  const wait = w.state ? waits[w.state] : undefined;
  if (wait) return { ...base, tone: "waiting", text: say(wait), result: null };
  const next = w.nextUpdateAt ? Date.parse(w.nextUpdateAt) - now.getTime() : null;
  // The agent's estimate while it holds; past it (or without one), how long it has worked.
  const left = w.estimateAt ? Date.parse(w.estimateAt) - now.getTime() : null;
  const text =
    left !== null && left > 0
      ? say("work.line.estimate", { duration: workDuration(t, left) })
      : say("work.line.working", { duration: workDuration(t, now.getTime() - since) });
  return {
    ...base,
    tone: "working",
    text,
    next:
      next === null
        ? null
        : next > 60_000
          ? say("work.line.next", { minutes: Math.round(next / 60_000) })
          : say("work.line.nextSoon"),
    result: null,
  };
}

/** The whole line, as the card shows it: "Em segundo plano · est. 5 min · próximo update em ~8 min". */
export const workLineText = (view: Pick<WorkLineView, "text" | "next">) =>
  view.next ? `${view.text} · ${view.next}` : view.text;

/** Held on a person's answer or approval, whose card is in its thread: its line opens the thread, whatever else does. */
export const workWaitsOnPerson = (w: Pick<WorkView, "state">) =>
  w.state === "waiting_input" || w.state === "waiting_approval";

/** A work that ended (done, failed or stopped): its anchor is dimmed and keeps no promise. */
export const workIsOver = (w: Pick<WorkView, "status">) =>
  w.status === "done" || w.status === "failed" || w.status === "canceled";

/**
 * A safety-net background anchor marked silent because the run already spoke to the person in this conversation
 * (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-10).
 */
export function isSilentAutoWork(meta: Record<string, unknown> | null | undefined): boolean {
  return (meta?.longWork as { silent?: unknown } | undefined)?.silent === true;
}

/**
 * The anchor's words. In technical mode (or once the work ends), `work_auto_moved` shows nothing: the status line
 * speaks while it runs, and calm chat hides it once finished. In calm chat, a non-silent auto-move whose run stayed mute
 * shows `work_auto_movedOver` (no `~N min` promise) while active so the chat never shows an empty avatar ghost.
 */
export function workAnchorBody(
  t: TFunction,
  body: string,
  meta: Record<string, unknown> | undefined,
  w: WorkView | null | undefined,
  options?: { calm?: boolean },
) {
  if (meta?.bodyCode === "work_auto_moved") {
    if (options?.calm && !isSilentAutoWork(meta) && (!w || !workIsOver(w))) {
      return loose(t)("chat.body.work_auto_movedOver", { defaultValue: body });
    }
    return "";
  }
  if (!w || !workIsOver(w)) return body;
  const kept = body.replace(/(^|[.!?…]\s+)[^.!?…\n]*~\s?\d+\s?min[^.!?…\n]*[.!?…]?\s*$/i, "$1").trim();
  return kept || body;
}

/**
 * A work's end posted home after its AI provider failed (`meta.workEnd`): Continuar goes on from there, once (ADR 0121).
 * Null for any other message or once it was continued.
 */
export function workContinuable(meta: Record<string, unknown> | undefined): { continuedRunId: string | null } | null {
  const end = meta?.workEnd as
    | { status?: unknown; errorCode?: unknown; errorParams?: { provider?: unknown }; continuedRunId?: unknown }
    | undefined;
  if (end?.status !== "failed" || typeof end.errorCode !== "string") return null;
  // `run.our_error` with a provider: it failed there on the server's own key (`providerFailure` in the engine).
  if (!end.errorCode.startsWith("run.provider_") && !(end.errorCode === "run.our_error" && end.errorParams?.provider))
    return null;
  return { continuedRunId: typeof end.continuedRunId === "string" ? end.continuedRunId : null };
}

/**
 * The card a long work shows under its anchor (docs/adr/doug-0046-conversation-without-technique.md, addendum
 * 2026-11-27): the line's own words (`workLine`) rearranged. A title ("Em segundo plano", "Pronto em 7 min", or the
 * line's words while it waits), the time on the right ("faltam ~8 min", "há 12 min", "Tarefa #97 fechada"), a bar of
 * how far along it is (its plan's steps, else the time against its estimate), the step it is on, and the steps' count.
 */
export interface WorkCardView {
  title: string;
  /** On the title's right: what's left, how long so far, or the task it closed. */
  side: string | null;
  /** 0 to 1 while it works and something says how far; null: no bar. */
  progress: number | null;
  /** The step it is on (its plan's), else its last update or the question it waits on. */
  step: string | null;
  /** "Passos · 1 de 4" while it works, "Passos · 4" once over; null without a plan. */
  steps: string | null;
}

export function workCard(t: TFunction, w: WorkView, view: WorkLineView, now = new Date()): WorkCardView {
  const say = loose(t);
  const since = Date.parse(w.startedAt);
  const plan = workPlanProgress(w);
  const over = workIsOver(w);
  const working = view.tone === "working";
  const left = w.estimateAt ? Date.parse(w.estimateAt) - now.getTime() : null;
  const title =
    view.tone === "done"
      ? say("work.card.done", {
          duration: workDuration(t, (w.finishedAt ? Date.parse(w.finishedAt) : now.getTime()) - since),
        })
      : working
        ? say("work.card.background")
        : view.text;
  const side =
    view.tone === "done"
      ? w.issue
        ? say("work.card.taskClosed", { number: w.issue.number })
        : null
      : working
        ? left !== null && left > 0
          ? say("work.card.left", { duration: workDuration(t, left) })
          : say("work.card.for", { duration: workDuration(t, now.getTime() - since) })
        : null;
  // The plan's steps say how far; without one, the time against the estimate, never past 95% while it works.
  const progress = !working
    ? null
    : plan
      ? Math.max(0.04, plan.done / plan.total)
      : w.estimateAt && left !== null
        ? Math.min(0.95, Math.max(0.04, (now.getTime() - since) / Math.max(1, Date.parse(w.estimateAt) - since)))
        : null;
  const doing = w.plan.find((p) => p.state === "doing")?.text ?? null;
  const step = over ? null : (view.question?.text ?? doing ?? view.update);
  const steps = plan
    ? over
      ? say("work.card.stepsAll", { count: plan.total })
      : say("work.card.steps", { done: plan.done, total: plan.total })
    : null;
  return { title, side, progress, step, steps };
}

/** How far along its plan is: "2 de 5". Null without a plan. */
export function workPlanProgress(w: Pick<WorkView, "plan">) {
  if (w.plan.length === 0) return null;
  return { done: w.plan.filter((p) => p.state === "done").length, total: w.plan.length };
}

/**
 * The agent's status line on background work: "Trabalhando há 20 min: X", "Em 2 trabalhos: A e B"… The time leads, so
 * a line cut to fit loses the end of the title, never the time.
 */
export function workStatusText(t: TFunction, line: AgentStatusLine, now = new Date()): string {
  const say = loose(t);
  const count = line.count ?? 1;
  const duration = line.since ? workDuration(t, now.getTime() - Date.parse(line.since)) : null;
  if (count === 1 && line.wait) {
    const key = `work.status.wait.${line.wait}`;
    return line.subject ? say(`${key}Titled`, { subject: line.subject }) : say(key);
  }
  if (count === 1) {
    if (duration)
      return line.subject
        ? say("work.status.oneFor", { duration, subject: line.subject })
        : say("work.status.oneUntitledFor", { duration });
    return line.subject ? say("work.status.one", { subject: line.subject }) : say("work.status.oneUntitled");
  }
  if (count === 2 && line.subject && line.second)
    return say("work.status.two", { first: line.subject, second: line.second });
  return line.subject
    ? say("work.status.many", { count, subject: line.subject, more: count - 1 })
    : say("work.status.manyUntitled", { count });
}

/** The server's own update of a silent work ("Ainda trabalhando nisso (22 min). Agora: rodando os testes."). */
export function autoUpdateText(t: TFunction, params: Record<string, unknown>): string {
  const say = loose(t);
  const minutes = Number(params.minutes ?? 0);
  const head = say("work.autoUpdate", { duration: workDuration(t, minutes * 60_000) });
  const kind = typeof params.kind === "string" ? params.kind : null;
  if (!kind) return head;
  const now = say(`presence.agent.${kind}`, { subject: typeof params.subject === "string" ? params.subject : "" });
  return `${head} ${say("work.autoUpdateNow", { now: lowerFirst(now) })}`;
}

/**
 * The status line the server posted, until ADR 0131's addendum of 2026-11-19, for a busy agent a person wrote to
 * (`talker_status`): that it couldn't answer yet, how long it had worked, when it would read them (its next step, or
 * `reads: "turn"`: when its computer's turn ended) and what it did; parked on its plan or budget (`wait`), that and when
 * it would be back (`until`). Nothing posts it any more: kept so those messages still read right.
 */
export function talkerStatusText(t: TFunction, params: Record<string, unknown>, locale?: string): string {
  const say = loose(t);
  const minutes = Number(params.minutes ?? 0);
  const back = typeof params.until === "string" && params.until ? usageWhen(t, locale, params.until) : null;
  if (params.wait === "budget")
    return back ? say("work.statusReplyBudget", { when: back }) : say("work.statusReplyBudgetUnknown");
  if (params.wait === "plan")
    return back ? say("work.statusReplyPlan", { when: back }) : say("work.statusReplyPlanUnknown");
  // Waiting for its computer it isn't working: the minutes are the wait's, and away there is no telling how long.
  if (params.wait === "away") return say("work.statusReplyAway");
  if (params.wait === "queued") return say("work.statusReplyQueued", { duration: workDuration(t, minutes * 60_000) });
  const head = say(params.reads === "turn" ? "work.statusReplyTurn" : "work.statusReply", {
    duration: workDuration(t, minutes * 60_000),
  });
  const kind = typeof params.kind === "string" ? params.kind : null;
  if (!kind) return head;
  const now = say(`presence.agent.${kind}`, { subject: typeof params.subject === "string" ? params.subject : "" });
  return `${head} ${say("work.autoUpdateNow", { now: lowerFirst(now) })}`;
}

/** A card's blocked badge (background work stopped on something, ADR 0121 §4): in its stage, not a column. */
export function blockedText(
  t: TFunction,
  blocked: { reason: string; text?: string } | null | undefined,
): string | null {
  const say = loose(t);
  if (!blocked) return null;
  if (blocked.reason === "failed") {
    const why = errorWords(t, blocked.text);
    return why ? say("work.blocked.failedWhy", { why }) : say("work.blocked.failed");
  }
  const known = ["waiting_approval", "waiting_input", "waiting_computer", "paused"];
  return say(`work.blocked.${known.includes(blocked.reason) ? blocked.reason : "waiting_approval"}`);
}

/** A run error's code ("run.stuck") in the reader's words, mid-sentence: no capital, no final period; empty if unknown. */
function errorWords(t: TFunction, code: unknown, params?: unknown) {
  if (typeof code !== "string" || !code) return "";
  const values = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
  return reasonAsRest(runErrorText(t, code, values) ?? "", values);
}

/**
 * The end the server posts home for a work that didn't finish or was stopped (`work_end_failed`, `work_end_canceled`):
 * why (`meta.workEnd.errorCode`) or by whom (`bodyParams.byName`), and the last update it posted.
 */
export function workEndBody(
  t: TFunction,
  code: "work_end_failed" | "work_end_canceled",
  params: Record<string, unknown>,
  end: unknown,
  fallback: string,
): string {
  const say = loose(t);
  const e = (end && typeof end === "object" ? end : {}) as {
    errorCode?: unknown;
    errorParams?: unknown;
    lastUpdate?: unknown;
  };
  const why = errorWords(t, e.errorCode, e.errorParams);
  const name = typeof params.byName === "string" ? params.byName : "";
  const key =
    code === "work_end_failed"
      ? why
        ? "chat.body.work_end_failedWhy"
        : "chat.body.work_end_failed"
      : name
        ? "chat.body.work_end_canceledBy"
        : "chat.body.work_end_canceled";
  const head = say(key, { ...params, why, name, defaultValue: fallback });
  const last = typeof e.lastUpdate === "string" && e.lastUpdate ? `${say("work.lastUpdate")}: ${e.lastUpdate}` : "";
  return [head, last].filter(Boolean).join("\n\n");
}

/** Quiet in-chat status line and composer strip for a long work (ADR doug-0101). */
export interface WorkChatLineView {
  tone: WorkTone;
  text: string;
  meta: string | null;
  stepsLabel: string | null;
  task: { id: string; number: number; label: string; ariaLabel: string } | null;
  stop: { runId: string } | null;
  result: { messageId: string; label: string } | null;
  jumpMessageId: string | null;
  strip: string;
}

/**
 * Quiet in-chat view of a long work: no background jargon, no duplicate question, discreet #N task link. In calm chat
 * (`c.calm`) null unless the work didn't finish (`calmWorkLine`): the dots say it is at work, the reply speaks for itself.
 */
export function workChatLine(t: TFunction, w: WorkView, c: WorkLineContext & { calm?: false }): WorkChatLineView;
export function workChatLine(t: TFunction, w: WorkView, c: WorkLineContext): WorkChatLineView | null;
export function workChatLine(t: TFunction, w: WorkView, c: WorkLineContext): WorkChatLineView | null {
  if (c.calm) return calmWorkLine(t, w);
  const say = loose(t);
  const line = workLine(t, w, c);
  const now = c.now ?? new Date();
  const since = Date.parse(w.startedAt);
  const plan = workPlanProgress(w);
  const over = workIsOver(w);
  const stepsLabel = plan
    ? over
      ? say("work.card.stepsAll", { count: plan.total })
      : say("work.card.steps", plan)
    : null;
  const task = w.issue
    ? {
        ...w.issue,
        label: say("work.chat.taskShort", { number: w.issue.number }),
        ariaLabel: say("work.chat.openTask", { number: w.issue.number }),
      }
    : null;
  const doingStep = w.plan.find((p) => p.state === "doing")?.text ?? null;
  const jumpMessageId = w.question?.messageId ?? w.resultMessageId ?? w.anchorMessageId;

  let text = line.text;
  let meta: string | null = null;
  let strip = text;

  if (w.status === "queued" || w.state === "queued") {
    text = say("work.chat.queued", { position: w.queuePosition ?? 1 });
    strip = text;
  } else if (w.status === "live" && w.state === "working") {
    const progressText = doingStep ?? (c.inUpdatesThread ? null : w.lastUpdate?.text) ?? null;
    text = progressText ?? say("work.card.working");
    const leftMs = w.estimateAt ? Date.parse(w.estimateAt) - now.getTime() : null;
    const elapsedMs = now.getTime() - since;
    if (leftMs !== null && leftMs >= 60_000) {
      meta = say("work.card.left", { duration: workDuration(t, leftMs) });
    } else if (elapsedMs >= 60_000) {
      meta = say("work.card.for", { duration: workDuration(t, elapsedMs) });
    }
    strip = doingStep ?? w.lastUpdate?.text ?? (w.title.trim() || say("work.card.working"));
  } else if (w.state === "waiting_approval" || w.state === "waiting_input") {
    const targetId = (w.state === "waiting_input" ? w.question?.requestedForUserId : null) ?? w.requestedByUserId;
    const mine = Boolean(c.meId && targetId === c.meId);
    const targetName = !mine && targetId ? (c.nameOf?.(targetId) ?? null) : null;
    text = mine
      ? say("work.chat.waitingYou")
      : targetName
        ? say("work.chat.waitingOther", { name: targetName })
        : line.text;
    strip = text;
  } else if (w.state === "waiting_computer" || w.retrying) {
    text = w.retrying ? say("work.chat.waitingComputerRetrying") : say("work.line.waitingComputer");
    strip = text;
  } else if (w.status === "done") {
    const elapsedMs = Math.max(0, (w.finishedAt ? Date.parse(w.finishedAt) : now.getTime()) - since);
    text =
      elapsedMs >= 60_000 ? say("work.card.done", { duration: workDuration(t, elapsedMs) }) : say("work.card.ready");
    strip = text;
  }

  return {
    tone: line.tone,
    text,
    meta,
    stepsLabel,
    task,
    stop: line.stop,
    result: line.result,
    jumpMessageId,
    strip,
  };
}

/**
 * `workChatLine` in calm chat (ADR doug-0046 addendum 2026-12-04, "three dots"): nothing in the conversation while it
 * works, waits, sits in line or once it ended well. The dots under the last message say an agent is at work, and the
 * agent's name opens what it is doing and its stop. Only a work that didn't finish says so, in its own words.
 */
function calmWorkLine(t: TFunction, w: WorkView): WorkChatLineView | null {
  if (w.status !== "failed") return null;
  const say = loose(t);
  const text = say("work.line.failed");
  const jumpMessageId = w.question?.messageId ?? w.resultMessageId ?? w.anchorMessageId;
  return {
    tone: "failed",
    text,
    meta: null,
    stepsLabel: null,
    task: null,
    stop: null,
    result: null,
    jumpMessageId,
    strip: text,
  };
}

/**
 * Calm chat's dots: a long work here at work this very moment, the same as a live run (`CalmTyping`). One in line, or
 * waiting on an approval, an answer, a computer or a renewed plan, is not at work: the dots never hop for it.
 */
export const workKeepsBusy = (w: WorkView) => w.status === "live" && w.state === "working";
