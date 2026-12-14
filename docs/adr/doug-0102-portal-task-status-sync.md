# ADR doug-0102: Automatic Portal–Task Status Sync and Creation-Only Daily Work

Date: 2026-11-30
Status: Accepted
Extends: ADR 9001 (`docs/adr/9001-approval-portal.md`), ADR doug-0012 (`docs/adr/doug-0012-editor-delivery.md`), ADR doug-0022 (`docs/adr/doug-0022-task-queue-order.md`), ADR doug-0031 (`docs/adr/doug-0031-embedded-approval-portal.md`)

## Context

In TALOS, every approval-portal card is backed by a workspace task (`issues`, ADR 9001 §11), and team members or agents also deliver videos and designs through Review (`video_reviews`) or by attaching final files directly to tasks. Previously:

1. Portal-to-task status updates ran primarily on the 20-second `portalTasksTick` pass, with no immediate hook on `sendForApproval`, `sendNewVersion`, `clientDecision`, `approveForClient`, `scheduleItem`, `markPublished`, `submitEditorVideo`, `sendPersonWork`, `decidePersonVideo`, `sendForReview`, `decideVideoReview`, `sendDesignForReview`, `deliverDesign`, or final-file attachments on a task.
2. Scheduled posts closed their tasks to `done` prematurely (before `markPublished` / `published`), and automatic status transitions lacked a single pure rule table, lacked backward-from-`done` protection, lacked a manual-override grace window, and recorded generic activity events without `auto: true`, reason codes, or `audit_log` entries.
3. "What my employee has to do today" views (`teamAgenda`, `openTasksBrief`, `teamStatus`, `myPortalWork`, web `TeamAgenda` / `LabHome` / `HomeTasks`, mobile `TeamLanes` / `HomeDailyBar`) included `in_review` tasks (and internal-review portal cards) inside active creation queues and "today" counts, inflating daily creation workload with pieces that were already made and only waiting on review or client approval.

## Decision

### 1. One pure, table-driven mapping (`packages/engine/src/portal-task-sync.ts`)

All automatic status transitions are decided deterministically by `derivePortalTaskTransition` (zero model calls, zero side effects):

| Source / Portal or Review State | Target `issues.status` | Reason Code | Notes |
| --- | --- | --- | --- |
| Card `todo` (A fazer) | `todo` | `portal_todo` | Creation work |
| Card `doing` (Em produção) | `in_progress` | `portal_in_production` | Creation work |
| Post `sent` / `seen` (Para aprovação) | `in_review` | `portal_sent_for_approval` | Already made; leaves creation to-do |
| Post `adjusted` (Nova versão enviada) | `in_review` | `portal_new_version_sent` | Already made; leaves creation to-do |
| Post `adjust_requested` / `adjusting` (Em ajuste) | `in_progress` | `portal_client_adjust_requested` | **Inferred rule:** work to create/revise again; allowed to reopen from `done` |
| Post `approved` (Aprovado) | `in_review` | `portal_client_approved` | `issue_status` has no `approved` enum; stays out of creation to-do and open for scheduling (`portalDigest`) |
| Post `scheduled` (Agendado) | `in_review` | `portal_scheduled` | Stays approved/scheduled (not creation to-do); closes only when published |
| Post `published` (`markPublished` / Postado) | `done` | `portal_published` | Task closes |
| Card `done: true` (Concluído fora do portal) | `done` | `portal_card_done` | Task closes |
| Card `material: true` (Materiais do cliente) | `canceled` | `portal_card_shelved` | Shelved (reopens if returned to schedule: `portal_card_unshelved`) |
| Card `finance: true` (Financeiro) | `done` | `portal_card_finance` | Delivered / private finance |
| Team Review `in_review` (Enviado para revisão) | `in_review` | `review_submitted` | Already made; leaves creation to-do |
| Team Review `changes` (Ajustes pedidos) | `in_progress` | `review_changes_requested` | Creation work again; allowed to reopen from `done` |
| Team Review `approved` (Aprovado na revisão) | `in_review` | `review_approved` | Ready to send to client; not creation to-do |
| Final deliverable attached to task | `in_review` | `final_deliverable_uploaded` | Moves only `todo` or `in_progress` tasks when attached by an assignee (or explicitly flagged `final: true`) |

#### Safety invariants (enforced inside `derivePortalTaskTransition`)

- **Idempotency:** if `targetStatus === currentStatus`, return `changed: false` (`already_in_status`).
- **Closed-task protection:** never move backwards from `done` except on explicit adjustment requests (`portal_client_adjust_requested` or `review_changes_requested`). Never touch `canceled` except when an explicitly shelved materials card returns to the schedule (`unshelved: true`).
- **Manual-override grace window (`MANUAL_OVERRIDE_GRACE_MS = 10 min`):** if a person manually changed the task's status (latest `issue_activity` row with `event = 'status_changed'`, `author_type = 'person'`, `data.auto != true`) within the last 10 minutes, periodic sync or backfill passes skip conflicting moves (`manual_override_active`) unless a newer portal/review event occurred strictly after that manual change (`eventAtMs > lastManualStatusChangeAtMs`).
- **Final deliverable detection:** attaching files with `final: true` (or `finalFiles: true`), submitting to Review (`submitEditorVideo`, `sendPersonWork`, `sendForReview`, `sendDesignForReview`), or an assignee attaching a file matching whole-token final markers (`isFinalDeliverableFilename`, e.g., `final`, `finalizado`, `versao-final`, `entrega-final`, `v2-final`, `master`, accent-insensitive) moves `todo`/`in_progress` → `in_review`.

### 2. Immediate hooks, activity, audit, and agent coordination

- **Immediate hooks:**
  - Embedded portal client decisions (`POST /p/api/:token/decide`), team portal actions (`POST /portal/send`, `PATCH /portal/clients/:client/items/:itemId`, `POST …/approve`, `POST …/schedule`, `POST …/published`), and agent portal tools (`send_for_approval`, `send_new_version`, `portal_card`) invoke `syncPortalTaskForItem` immediately.
  - Review and delivery workflows (`submitEditorVideo`, `decidePersonVideo`, `runEditorSend`, `sendPersonWork`, `sendForReview`, `decideVideoReview`, `sendDesignForReview`, `deliverDesign`) invoke `syncTaskForReviewEvent` (`packages/engine/src/portal-task-apply.ts`) immediately.
  - Task file attachments (`commentIssue`, `updateIssue`, `announceTaskConversation`) evaluate `final_deliverable` immediately.
  - The 20-second `portalTasksTick` and external bridge webhook (`/webhooks/approval-portal`) remain as reconciliation safety nets using the exact same pure solver.
- **Observability:** every automatic move writes an `issue_activity` event (`event: "status_changed"`, `data: { from, to, auto: true, autoReason }`, localized via `issues.event.status_changed_auto` + `issues.autoReason.*`) and an org-scoped `audit_log` row (`action: "issue.status_auto_changed"`).
- **Agent prompts & tools:** `openTasksBrief`, `portalDigest`, `update_issue`, `send_for_approval`, and `send_new_version` explicitly tell agents that portal/review/final-deliverable status changes happen automatically so agents do not fight them.

### 3. "O que fazer hoje" shows creation work only

- `teamAgenda` (`packages/engine/src/team-agenda.ts`) returns only `todo` and `in_progress` in `tasks` and separates `in_review` into `inReview`.
- `myPortalWork` (`packages/engine/src/approval-portal-plan.ts`) uses `isCreationPortalWork(stage, review?.status)` so cards in internal review (`review.status === "in_review"`) or client approval leave `late`/`today_`/`next`/`undated` and appear in a separate `inReview` bucket.
- `openTasksBrief` (`packages/engine/src/issues.ts`) and `teamStatus` (`packages/engine/src/team-status.ts`) keep `in_review` out of open creation lists and stuck-work alerts, placing them in a clearly separated "Already in review" section.
- `@talos/client` (`agendaByAssignee`, `agendaInReview`), web (`TeamAgenda.tsx`, `LabHome.tsx`, `HomeTasks.tsx`), and mobile (`team-board.ts`, `TeamLanes.tsx`, `IssuesScreen.tsx`, `daily-bar.ts`, `HomeDailyBar.tsx`) never count `in_review` items in "today", "late", or "working" totals and display them in a separate collapsed "Em revisão" section.

### 4. Safe, idempotent one-off backfill

- `backfillPortalTaskStatuses` (`packages/engine/src/approval-portal-tasks.ts`) evaluates every portal-linked task in the workspace with `derivePortalTaskTransition`, logs dry-run counts first (total scanned, would-change count, breakdown by transition/reason, and skip counts), and when applied updates statuses + `source.synced` without emitting historical stage notifications.
- `startWorkers` (`apps/server/src/workers.ts`) runs `backfillPortalTaskStatusesOnce` asynchronously after boot when an approval portal is configured.

## Consequences

- Nobody has to manually drag tasks between "A fazer", "Em revisão", and "Concluída" as posts move through Review and the approval portal.
- Daily team agendas and personal "today" lists accurately reflect only work still to create or revise.
- Existing workspaces reconcile automatically and idempotently on deploy while respecting recent manual overrides and already-closed tasks.
