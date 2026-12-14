# doug-0134: Daily and monthly usage caps in USD or tokens

Status: accepted (2026-12-04). This instance's own; complements per-person monthly budgets (ADR 0141) and plan-level usage tracking (ADR 0063).

## Context

Workspaces need predictable guardrails against runaway spend or token volume — both for the entire workspace and per individual agent — measured in either USD or tokens, on predictable UTC day and UTC month windows. Unlike per-person monthly credit budgets (which apply to an interactive user), automated background work (recurring routines, webhooks, external messaging replies, and inter-agent handoffs) can loop overnight without a human watching, whereas live human conversations must stay responsive by default.

At the same time, TALOS runs solely against PostgreSQL (no Redis or external state store), avoids Drizzle numbered migrations for instance-specific columns, and enforces visibility boundaries where members without `view_usage` never see USD amounts.

## Decision

### Storage & PostgreSQL persistence (`db/client.ts`, `engine/usage-caps.ts`)

- Added `organization_settings.usage_caps jsonb NOT NULL DEFAULT '{}'::jsonb` via `EXTRA_COLUMNS` in `packages/db/src/client.ts` (and matched in `packages/db/src/schema/agents.ts`), avoiding numbered Drizzle migrations.
- Each scope (`workspace` and `agents[agentId]`) holds four optional positive caps: `dailyUsd`, `monthlyUsd`, `dailyTokens`, and `monthlyTokens` (`0` or omitted means unset), plus workspace-level `stops`: `"unattended"` (default) or `"everything"`.
- Usage totals are queried directly from PostgreSQL `usage_records` for the current UTC day (`YYYY-MM-DD`, starting `00:00:00.000Z`) and UTC month (`YYYY-MM`, starting day 1 `00:00:00.000Z`), excluding synthetic web-search usage (`WEB_USAGE_PROVIDER`):
  - USD caps sum `cost_nano_usd / 1e9`.
  - Token caps sum `input_tokens + output_tokens` (fresh tokens only, since TALOS providers and plan bridges already exclude cached tokens from `input_tokens`) across all models and connected plans.
- When several caps are reached simultaneously, `blockingCap` selects the reached cap with the latest `resetsAt` because blocked work cannot resume until every active cap resets.
- Partial workspace resets (`packages/engine/src/workspace-reset.ts`) clear `usage_caps.agents` along with deleted agents while preserving workspace-level caps and `stops`, and preserve pending `usage.cap_reached` outbox jobs.

### Gate points and `unattended` vs. `everything` (`gateway.ts`, `executor.ts`, `routines.ts`, `routine-hooks.ts`, `consultations.ts`, `whatsapp/agent.ts`)

- Under `stops: "unattended"` (default), `checkUsageCap(..., { personWaiting })` blocks only unattended work (`personWaiting: false`):
  - Scheduled and event-driven routine runs (`fireClaimedRun`) skip with code `"usage_cap"`, remain active without accruing fatigue failure streaks, and reschedule one-off (`once`) routines forward to `resetsAt`.
  - Public webhook triggers (`receiveRoutineHook`) record outcome `"usage_cap"` and return HTTP `429` with `Retry-After` and `resetsAt`.
  - Autonomous inter-agent handoffs (`ask_agent` / `tell_agent` in `consultations.ts`) check the run's `authority.personWaiting` flag.
  - External WhatsApp auto-replies (`!chat.memberUserId`), standalone background model calls (`gateway.stream` with no `runId` or explicit opt-in), and agent-initiated `completeForAgent` calls refuse before starting a turn.
  - Human chat turns, manual routine runs, widget changes, and `complete()` are never blocked in `"unattended"` mode, and an active turn is never cut off mid-flight.
- Under `stops: "everything"`, all of the above plus new human chat runs (before turn 0 only, never mid-turn or resuming from wait), manual routine runs, `complete()`, and live voice sessions (`assertLiveVoiceAllowed`) stop until `resetsAt`. `UsageCapExceededError` maps to HTTP `409` `"usage_cap"` on API routes and `run.usage_cap` on agent runs without triggering model failover or duplicate `run_failed` inbox notices.

### Dollars only where something costs them (`capsShowMoney`)

- The caps cards show dollar fields, totals and the subtitle only to who sees money and where work bills per use: the workspace once it uses the API (`workspaceUsesApi`, ADR 0063 §5), an agent that thinks through the API. On plans alone they hold tokens. A dollar cap already set keeps its field in sight, to be changed or removed.

### 80% silent amber meter & 100% single notification

- At 80% (`USAGE_CAP_WARN_PERCENT`), UI meters turn amber (`--warn`) silently and `recordCapMarks` writes at most one structured warning log line (`outbox.kind = "usage_cap.warn"` deduplicated via `outbox.dedupe_key`) with zero notifications.
- At 100%, `recordCapMarks` enqueues at most one `usage.cap_reached` job per `(orgId, capId, periodKey, limit)` via `outbox.dedupe_key`. Raising a limit gives a new dedupe key; UTC day/month rollover resets totals automatically without emitting reset spam.
- `notifyUsageCapReached` sends one `usage_cap` inbox notice containing the period, limit, and `resetsAt` to deciders with `configure` + `view_usage` (plus the agent's owner for token caps only; USD caps never leak to users lacking `view_usage`).

### Attribution

Cap semantics, UTC reset boundary math, `blockingCap` selection, and `unattended` vs. `everything` gating were adapted from `milind-soni/OpenMausBot` (Apache-2.0: `docs/usage-caps.md`, `server/usage-caps.ts`, `server/usage-caps-config.ts`, `server/host/usage-cap-gate.ts`) and credited in `NOTICE`.

## Addendum 2026-12-11: checked between a run's turns

A run that started under its cap could run past it: a reviewer agent with a 500,000-token daily cap started at 442,800 and ended at 594,800, because the cap was only read before a run's first turn. Now `executeRunInner` also reads it at the top of every later turn (`run.turns > 0`), with the same `personWaiting` rule as the start (computed once per run). When a cap is reached, the run ends with `run.usage_cap` and says when the cap resets.

- A turn already under way still finishes whole. For a CLI brain (Claude Code, Codex), one turn holds every internal call, and its usage lands when the turn ends. A run can therefore pass its cap by at most one turn.
- Under `unattended` (the default), a run a person waits on is still never stopped. Under `everything`, it stops at its next turn, which is what "bloqueia novos turnos no chat" promised.
- `get_my_usage` says its monthly total includes the prompt cache, and gives the fresh input + output that the caps and the agent's page count. Before, an agent quoted a total about 10× the page's.
