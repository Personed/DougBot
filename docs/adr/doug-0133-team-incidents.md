# doug-0133: Automatic team incident response by Doug (Right Hand)

Status: accepted (2026-12-04).

## Context

When a teammate agent or a routine fails, refuses to start, or stops making progress for more than 20 minutes, people often only notice later—or see an error code without diagnosis or recovery. Meanwhile, Doug (the workspace's Right Hand, `agents.builtin = 'right_hand'`) already coordinates the team and runs proactive sweeps via `teamWatch` and Ronda.

Inspired by `milind-soni/OpenMausBot` (`docs/team-incidents.md`, `server/incidents.ts`, `server/chief-of-staff.ts`, `server/host/chief-notices.ts`), Doug should act as the team's on-call responder: diagnosing failures in a dedicated thread (*"Problemas para olhar"*), resuming recoverable threads with `retry_thread` without losing prior context or attached files, reassigning or clarifying briefs (`tell_agent`), or escalating blockers in one or two plain sentences when a person needs to intervene.

## Decision

### 1. Persistent Postgres state (`team_incidents`) — no Drizzle numbered migration, no Redis

Instead of an in-memory map (unsafe across multiple worker replicas or restarts) or Redis (unsupported by TALOS's PostgreSQL-only architecture), incident state and anti-loop counters live in `team_incidents` (`packages/db/src/schema/incidents.ts`), provisioned idempotently via `EXTRA_COLUMNS` (`packages/db/src/client.ts`) and listed in `RESET_ERASES` (`packages/engine/src/workspace-reset.ts`).

### 2. Dedicated `"Problemas para olhar"` thread & privacy isolation

- Every reported failure (`failed`, `stalled`, `could_not_start`, `routine_failed`) routes into a reusable `"Problemas para olhar"` thread inside Doug's 1:1 DM with the **accountable person** (the requester behind the run, the routine's creator, the agent's owner, or the Right Hand's owner).
- A failure in a person's private 1:1 DM routes **strictly** to that person's DM with Doug (`private_dm_no_reader` / `private_dm_user_gone` otherwise) and is never leaked to another workspace member.
- Exclusions prevent self-loops and duplicate noise: Doug's own runs never report incidents back to Doug; person-canceled runs, standing refusals, archived agents, and consultation runs inside agent-only DMs (already reported back to the asking agent via `onConsultedRunFinished`) are skipped; disabled `teamWatch` or closed workspaces skip reporting.

### 3. Prompt-injection boundaries & isolated diagnostics authority

- Error strings, last user requests, and last agent replies are scrubbed via `redactCredentials` (`./tool-detail`) and enclosed in `untrustedBlock("incident report", ...)` inside an agent-only `team_incident` notice (`readOutside: true`).
- The notice's `runAuthority` remains `{ kind: "unattended", personId: null, reason: "agent" }` so untrusted failure text can never write memory, read Vault items, open personal mailboxes, use personal computer seats, or propose settings changes as a person.
- `thinksFor` (`packages/engine/src/right-hand.ts`) and `incidentReader` (`packages/engine/src/team-incidents.ts`) verify the server-set `refs.accountableUserId` against active workspace membership and `soleReader` of Doug's 1:1 DM so Doug can still run read-only diagnostics (`team_status`, `read_conversation`, `search_context`), delegate (`tell_agent`, `ask_agent`), and resume threads (`retry_thread`).

### 4. `retry_thread`, non-retryable faults, and anti-loop limits

- **`retry_thread`** (Right-Hand-only tool, classified in `ELSEWHERE` + `ROUTINE_REACH` so it works in incident turns, DMs, and Doug's Ronda): resumes the stopped/failed run preserving its transcript (`continuedTranscript`), `brainSessionId`, `issueId`, `workId`, and attached files (or queues a manual routine run for background routines), recording an `incident.retried` audit entry.
- **Refusal guards**: rejects non-Right-Hand callers, retrying Doug itself or `"Problemas para olhar"`, cross-org or inaccessible private conversations, threads with an active run, threads that already completed a successful run (`status = 'done'`) after the incident was reported, and person-stopped runs.
- **Non-retryable causes**: `no_ai`, missing/revoked/wrong API credentials, `not_logged_in`, `plan_limit`, `budget_exceeded`, `person_limit`, `disk_full`, `cli_sandbox`, `windows_sandbox`, `agent_archived`, and permission errors set `nonRetryable = true`; both the prompt directive and `retry_thread` refuse retries and tell Doug to explain the blocker in 1–2 plain sentences.
- **Anti-loop limits**:
  - `INCIDENT_RETRY_LIMIT = 2` retries per thread/chain per 1-hour window (`INCIDENT_WINDOW_MS`).
  - `INCIDENT_HARD_LIMIT = 5` non-muted incidents per thread per hour; subsequent incidents are saved with `status = 'muted'` without posting or waking Doug until the window clears.
  - `RIGHT_HAND_INCIDENT_TURNS_PER_HOUR = 6` woken incident turns per workspace per hour; overflow posts the visible status line without waking a turn.

### 5. Integration points

- Conversation run failures funnel through `reportRunFailure` (`continuation.ts`).
- Stalled conversation runs (>20 minutes without progress, `INCIDENT_STALL_MS = 20 * 60_000`) are transitioned to `failed` (`STALLED_ERROR = 'stalled'`) by `sweepStalledRuns` on the worker's `recovery` tick.
- Routine failures and >20-minute routine stalls integrate in `routine-ledger.ts` (`afterRoutineRunEnded`) and `routine-firing.ts` (`makeWayForRun` / `releaseStalledRoutineRuns`), and open incidents resolve automatically on subsequent clean runs.
- Ronda (`ronda-changes.ts` / `right-hand-ronda.ts`) surfaces unresolved team incidents and currently stalled runs (>20m) visible to the Ronda's person.

## Consequences

- Doug detects, triages, and recovers transient failures autonomously while never looping more than twice per thread or storming alerts beyond 5 per thread/hour or 6 Doug turns/hour.
- Requires keeping `team_incidents` in sync with `workspace-reset.ts` (`RESET_ERASES`) and mirroring `team_incident` across `packages/engine/src/notices.ts` and `packages/client/src/lib/notices.ts`.

## Attribution

Team incident architecture, limits, non-retryable fault classification, and untrusted failure-report isolation are adapted in part from **OpenMausBot** (<https://github.com/milind-soni/OpenMausBot>, Apache-2.0 License, Copyright 2026 Milind Soni and OpenMausBot contributors).
