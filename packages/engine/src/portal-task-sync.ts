import type { PortalStatus } from "@talos/adapters";
import type { PortalColumn } from "./approval-portal";
import type { CardReviewStatus } from "./approval-portal-reviews";
import type { IssueStatus } from "./issues";

/**
 * Pure, table-driven rules that keep workspace tasks (`issues`) in step with the approval portal and team reviews
 * (docs/adr/doug-0102-portal-task-status-sync.md).
 *
 * No database or model calls live here: every status transition is decided deterministically from the mapping tables
 * and safety guards below so both live hooks and the one-off backfill follow the exact same rules.
 */

/**
 * Target task status for each portal board stage (`PortalColumn`).
 *
 * Note on `approved` and `scheduled`: `issue_status` has five values (`todo`, `in_progress`, `in_review`, `done`,
 * `canceled`) with no dedicated `approved` or `scheduled` state. Both map to `in_review` so the task stays out of
 * creation-work queues ("o que fazer hoje") and remains visible for scheduling until it is actually published (`posted`
 * → `done`).
 *
 * Inferred rule on `adjusting`: when the client requests changes, the task reopens to `in_progress` so it returns to
 * the assignee's active creation work.
 */
export const PORTAL_STAGE_STATUS: Record<PortalColumn, IssueStatus> = {
  todo: "todo",
  doing: "in_progress",
  approval: "in_review",
  adjusting: "in_progress",
  approved: "in_review",
  scheduled: "in_review",
  posted: "done",
};

/** Target task status for each raw approval-portal post status (`PortalStatus`). */
export const PORTAL_POST_STATUS_STATUS: Record<PortalStatus, IssueStatus> = {
  sent: "in_review",
  seen: "in_review",
  adjusted: "in_review",
  adjust_requested: "in_progress",
  adjusting: "in_progress",
  approved: "in_review",
  scheduled: "in_review",
  published: "done",
};

/** Target task status for each internal team Review state (`CardReviewStatus`). */
export const REVIEW_STAGE_STATUS: Record<CardReviewStatus, IssueStatus> = {
  in_review: "in_review",
  changes: "in_progress",
  approved: "in_review",
};

/**
 * Task statuses that represent creation work ("o que fazer hoje"): only work still to create or revise.
 * `in_review`, `done`, and `canceled` are excluded from creation queues.
 */
export const CREATION_ISSUE_STATUSES = ["todo", "in_progress"] as const;

export function isCreationIssueStatus(status: IssueStatus): status is (typeof CREATION_ISSUE_STATUSES)[number] {
  return status === "todo" || status === "in_progress";
}

/** Portal board stages that represent creation work still owned by the creator. */
export const CREATION_PORTAL_STAGES: readonly PortalColumn[] = ["todo", "doing", "adjusting"];

/**
 * Whether a portal card is still creation work for its assignee: once the post is with the client, approved,
 * scheduled, posted, OR sitting in internal team Review (`in_review` or `approved`), the piece has already been made
 * and leaves "o que fazer hoje" unless changes are requested (`changes` / `adjusting`).
 */
export function isCreationPortalWork(stage: PortalColumn, reviewStatus: CardReviewStatus | null = null): boolean {
  if (!CREATION_PORTAL_STAGES.includes(stage)) return false;
  if (reviewStatus === "in_review" || reviewStatus === "approved") return false;
  return true;
}

/**
 * Window during which a recent manual status change by a person is not overwritten by a non-newer automatic sync or
 * backfill pass. A brand-new portal/review event strictly after the manual change still applies.
 */
export const MANUAL_OVERRIDE_GRACE_MS = 10 * 60_000;

export type PortalTaskSyncReason =
  | "portal_todo"
  | "portal_in_production"
  | "portal_sent_for_approval"
  | "portal_new_version_sent"
  | "portal_client_adjust_requested"
  | "portal_client_approved"
  | "portal_scheduled"
  | "portal_published"
  | "portal_card_done"
  | "portal_card_shelved"
  | "portal_card_unshelved"
  | "portal_card_finance"
  | "review_submitted"
  | "review_changes_requested"
  | "review_approved"
  | "final_deliverable_uploaded";

export const PORTAL_TASK_SYNC_REASONS: Record<PortalTaskSyncReason, { en: string; ptBr: string }> = {
  portal_todo: { en: "card moved to To do", ptBr: "cartão movido para A fazer" },
  portal_in_production: { en: "card moved to In production", ptBr: "cartão movido para Em produção" },
  portal_sent_for_approval: { en: "sent for client approval", ptBr: "enviado para aprovação do cliente" },
  portal_new_version_sent: { en: "new version sent to client", ptBr: "nova versão enviada para o cliente" },
  portal_client_adjust_requested: { en: "client requested adjustments", ptBr: "cliente pediu ajuste" },
  portal_client_approved: { en: "approved by client", ptBr: "aprovado pelo cliente" },
  portal_scheduled: { en: "post scheduled", ptBr: "post agendado" },
  portal_published: { en: "post published", ptBr: "post publicado" },
  portal_card_done: { en: "card marked done", ptBr: "cartão marcado como concluído" },
  portal_card_shelved: { en: "card moved to client materials", ptBr: "cartão movido para materiais do cliente" },
  portal_card_unshelved: { en: "card returned to schedule", ptBr: "cartão voltou ao cronograma" },
  portal_card_finance: { en: "card moved to finance", ptBr: "cartão movido para financeiro" },
  review_submitted: { en: "deliverable sent for team review", ptBr: "entrega enviada para revisão interna" },
  review_changes_requested: { en: "team requested changes in review", ptBr: "equipe pediu ajuste na revisão" },
  review_approved: { en: "approved in team review", ptBr: "aprovado na revisão interna" },
  final_deliverable_uploaded: { en: "final file attached to task", ptBr: "arquivo final anexado à tarefa" },
};

const STATUS_WORDS_EN: Record<IssueStatus, string> = {
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  canceled: "Canceled",
};

/** English server-side fallback for `issue_activity.text`; clients localize via `textCode` + `textParams`. */
export function autoStatusFallbackText(status: IssueStatus, reason: PortalTaskSyncReason): string {
  return `changed the status to ${STATUS_WORDS_EN[status]} (automatic: ${PORTAL_TASK_SYNC_REASONS[reason].en})`;
}

/**
 * Matches whole-token markers that identify a final deliverable upload (e.g. `reel-final.mp4`, `versao_final.mov`,
 * `entrega-final.png`, `v2-final.mp4`, `spot-master.mov`, `arte-finalizada.png`), while ignoring unrelated names such
 * as `semifinal.mp4`, `briefing.pdf`, or `financeiro.pdf`.
 */
const FINAL_FILE_MARKER =
  /(?:^|[\s._\-([\]{}])(?:final|finalizad[oa]|versao[\s._-]*final|entrega[\s._-]*final|v\d+[\s._-]*final|final[\s._-]*v\d+|master)(?:$|[\s._\-)\]{}])/i;

export function isFinalDeliverableFilename(filename: string): boolean {
  const trimmed = filename.trim();
  if (!trimmed) return false;
  // Drop only a short trailing file extension (e.g. `.mp4`, `.png`, `.jpeg`) so markers right before it match cleanly.
  const stem = trimmed.replace(/\.[a-z0-9]{1,8}$/i, "");
  const normalized = stem.normalize("NFD").replace(/\p{M}/gu, "");
  return FINAL_FILE_MARKER.test(normalized);
}

export type PortalTaskTrigger =
  | {
      kind: "portal_stage";
      stage: PortalColumn;
      fromStage?: PortalColumn | null;
      postStatus?: PortalStatus | null;
      /** Card was previously shelved in materials and just returned to the schedule. */
      unshelved?: boolean;
      material?: boolean;
      finance?: boolean;
      cardDone?: boolean;
    }
  | {
      kind: "team_review";
      reviewStatus: CardReviewStatus;
    }
  | {
      kind: "final_deliverable";
    };

export interface PortalTaskTransitionInput {
  currentStatus: IssueStatus;
  trigger: PortalTaskTrigger;
  /** Current timestamp in epoch ms; used for manual-override grace window checks. */
  nowMs?: number;
  /** Timestamp (epoch ms) of the most recent non-automatic person `status_changed` activity, if any. */
  lastManualStatusChangeAtMs?: number | null;
  /** Timestamp (epoch ms) of the triggering portal/review event, if known. */
  eventAtMs?: number | null;
  /** Grace window for protecting recent manual status moves (default: 10 minutes). */
  manualOverrideGraceMs?: number;
}

export type PortalTaskSkipReason =
  | "already_in_status"
  | "protected_done"
  | "protected_canceled"
  | "not_creation_work"
  | "manual_override_active";

export interface PortalTaskTransitionResult {
  changed: boolean;
  fromStatus: IssueStatus;
  nextStatus: IssueStatus;
  targetStatus: IssueStatus;
  reason: PortalTaskSyncReason;
  reasonEn: string;
  reasonPtBr: string;
  skipped?: PortalTaskSkipReason;
}

function targetFor(trigger: PortalTaskTrigger): { target: IssueStatus; reason: PortalTaskSyncReason } {
  if (trigger.kind === "final_deliverable") {
    return { target: "in_review", reason: "final_deliverable_uploaded" };
  }
  if (trigger.kind === "team_review") {
    const reason: PortalTaskSyncReason =
      trigger.reviewStatus === "changes"
        ? "review_changes_requested"
        : trigger.reviewStatus === "approved"
          ? "review_approved"
          : "review_submitted";
    return { target: REVIEW_STAGE_STATUS[trigger.reviewStatus], reason };
  }
  if (trigger.finance) return { target: "done", reason: "portal_card_finance" };
  if (trigger.material) return { target: "canceled", reason: "portal_card_shelved" };
  if (trigger.unshelved) return { target: PORTAL_STAGE_STATUS[trigger.stage], reason: "portal_card_unshelved" };
  if (trigger.cardDone) return { target: "done", reason: "portal_card_done" };
  const target = trigger.postStatus
    ? PORTAL_POST_STATUS_STATUS[trigger.postStatus]
    : PORTAL_STAGE_STATUS[trigger.stage];
  switch (trigger.stage) {
    case "todo":
      return { target, reason: "portal_todo" };
    case "doing":
      return { target, reason: "portal_in_production" };
    case "approval":
      return {
        target,
        reason:
          trigger.fromStage === "adjusting" || trigger.postStatus === "adjusted"
            ? "portal_new_version_sent"
            : "portal_sent_for_approval",
      };
    case "adjusting":
      return { target, reason: "portal_client_adjust_requested" };
    case "approved":
      return { target, reason: "portal_client_approved" };
    case "scheduled":
      return { target, reason: "portal_scheduled" };
    case "posted":
      return { target, reason: "portal_published" };
  }
}

/** Whether this trigger is allowed to reopen a task that is already `done`. */
function mayReopenDone(trigger: PortalTaskTrigger): boolean {
  if (trigger.kind === "portal_stage") {
    return !trigger.finance && !trigger.material && trigger.stage === "adjusting";
  }
  if (trigger.kind === "team_review") {
    return trigger.reviewStatus === "changes";
  }
  return false;
}

/**
 * Pure transition solver: given a task's current status, a portal/review/deliverable trigger, and optional manual-move
 * timestamps, decides whether the task status should move automatically and why.
 */
export function derivePortalTaskTransition(input: PortalTaskTransitionInput): PortalTaskTransitionResult {
  const { currentStatus, trigger } = input;
  const { target, reason } = targetFor(trigger);
  const words = PORTAL_TASK_SYNC_REASONS[reason];
  const base = {
    fromStatus: currentStatus,
    targetStatus: target,
    reason,
    reasonEn: words.en,
    reasonPtBr: words.ptBr,
  };

  if (target === currentStatus) {
    return { ...base, changed: false, nextStatus: currentStatus, skipped: "already_in_status" };
  }

  if (currentStatus === "canceled") {
    const unshelving = trigger.kind === "portal_stage" && trigger.unshelved === true && !trigger.material;
    if (!unshelving) {
      return { ...base, changed: false, nextStatus: currentStatus, skipped: "protected_canceled" };
    }
  }

  if (currentStatus === "done" && !mayReopenDone(trigger)) {
    return { ...base, changed: false, nextStatus: currentStatus, skipped: "protected_done" };
  }

  if (trigger.kind === "final_deliverable" && !isCreationIssueStatus(currentStatus)) {
    return { ...base, changed: false, nextStatus: currentStatus, skipped: "not_creation_work" };
  }

  const graceMs = input.manualOverrideGraceMs ?? MANUAL_OVERRIDE_GRACE_MS;
  const manualAt = input.lastManualStatusChangeAtMs ?? null;
  const nowMs = input.nowMs ?? Date.now();
  if (manualAt !== null && graceMs > 0 && nowMs - manualAt < graceMs) {
    const eventAt = input.eventAtMs ?? null;
    // A brand-new event strictly after the person's manual move still applies; an older or undated poll/backfill does not.
    const newerEvent = eventAt !== null && eventAt > manualAt;
    if (!newerEvent) {
      return { ...base, changed: false, nextStatus: currentStatus, skipped: "manual_override_active" };
    }
  }

  return { ...base, changed: true, nextStatus: target };
}
