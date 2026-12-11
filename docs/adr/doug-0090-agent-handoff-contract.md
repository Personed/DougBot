# doug-0090: Agent-to-agent hand-off contract

Status: accepted. This instance's own. 2026-11-29. Builds on ADR 0034 (consultations), ADR 0095 (agent hand-offs),
ADR 0097 (continuation controller), ADR 0056 (operator API), ADR 0128 (task manager) and
docs/adr/doug-0068-agent-as-cli-session.md (CLI sessions and lanes).

## Context

Agents in TALOS delegate questions (`ask_agent`) and work (`tell_agent`) through private agent-to-agent DMs backed
by `agent_consultations` in PostgreSQL. In multi-agent workflows, several gaps in the hand-off contract caused
preventable loops, split turns, silent stalls, or lost context:

- **Unstructured hand-off replies and conflicting guidance.** Replies in agent DMs had no required status/evidence
  shape, and delivery guidance encouraged requesters to re-send or re-assign blocked work instead of forwarding the
  blocker and a single unblocking step to the person. Pure acknowledgements could also trigger ping-pong loops.
- **Split fan-out wakes.** Only `tell_agent` (`kind = 'note'`) waited for sibling hand-offs from the same turn before
  waking the requester; parallel `ask_agent` (`kind = 'question'`) calls woke the requester once per colleague, and a
  person's message arriving mid-fan-out did not atomically drain already-finished answers into that turn.
- **Silent empty turns.** A turn that produced no text and took zero tool steps fell through to generic continuation
  nudges ("answer the person", unsuitable for agent DMs) on the same model without trying a backup model, failed even
  for quiet/routine turns, and did not silence late duplicate replies to already-handled consultations.
- **Incomplete anti-hand-back checks.** `chainOf` read only one consultation row for the current `target_run_id`,
  missing multi-consultation joins, continued runs, and `@mention` delegations.
- **No delegator interruption tool.** Agents had no way to cancel work they delegated when requirements changed or a
  colleague stalled, while protecting channel turns, person turns, routines, and shared runs from unauthorized stops.
- **Shared agent-DM lanes and missing delegator telemetry.** Independent delegated threads for the same person could
  join the same run in `a:<A>|a:<B>`, there was no per-agent concurrent task cap for non-CLI agents, and `find_agent`
  omitted operational status (`working`/`queued`/`ready`, queued counts, waits, and last activity).
- **Incomplete failure reporting on early exits.** Rejected inbox hand-ons (archived target or stretch hold) and
  non-standard failures did not always emit a structured `Status: blocked` synthetic failure notice immediately.

## Decision

### 1. Structured hand-off replies and blocked-work protocol

Every reply to a colleague in an agent-only DM follows a compact structured format:

```text
Status: done | partial | blocked
Result: <concrete outcome>
Evidence: <file, test, command, or none>
Unblock: <the one concrete action that unblocks the task>   (required when blocked or waiting on a person)
```

Delivery notices (`consult_reply` for both `question` and `note`) restate the reporting rules at delivery time:

1. Lead with the colleague's name when reporting the outcome to the person.
2. When a colleague reports `Status: blocked` or waits on a person, do not redo the work or re-send the same request;
   report the blocker and its single `Unblock:` action to the person.
3. Never send a pure acknowledgement back to the colleague; reply to them only with new unblocking information or a new
   requested action.

`tell_agent` supports `heads_up: true` (`expects_reply = false`) outside agent-only DMs as well, recording the notice
without waiting for a reply or joining fan-out synchronization. The continuation judge (`continuationVerdict`) treats
relaying a colleague's `Status: blocked` + `Unblock:` to the person as `done`, never `untried`.

### 2. Unified fan-out join and immediate person-turn drain

All consultations with `expects_reply = true` (`ask_agent` and `tell_agent`, including mixed fan-outs) from the same
`asker_run_id` synchronize in `reportHandOffs` under a PostgreSQL transaction advisory lock
(`pg_advisory_xact_lock` keyed by `asker_run_id`):

- While any sibling is still `open` and actively running (`queued` or `running`, or unstarted with an active wake),
  completed siblings remain unreported (`reported_at IS NULL`) and are not posted into the requester's inbox.
- Siblings waiting on a person (`waiting_approval` or `waiting_input`) do not block ready answers indefinitely; they
  are listed under `Still working: @...`.
- Once no sibling is actively running, all unreported closed siblings are marked `reported_at = now` atomically and
  delivered together in a single `consult_reply` notice carrying all replies, any `Still working: @...` list, and an
  explicit `No answer comes from @a, @b: the request to them ended before they answered. Do not wait for them.` line
  for failed, expired, or silently dropped siblings. For a single colleague, `stillRunning === 0` delivers immediately.
- When a person sends a message in the same conversation/thread, their turn starts immediately without waiting for
  still-running colleagues and drains all already-closed unreported consultations (`flushReadyHandOffsForPersonTurn`)
  atomically into that turn's context alongside `Still working:` and `No answer comes from:`.

### 3. `empty_reply` single retry, quiet turns, and duplicate suppression

`agents.backup_models` (`jsonb`, nullable, via `EXTRA_COLUMNS`, shared with `doug-0094`) stores an ordered list of
fallback models (`{ model, credentialId? }[]`) for an agent.

At turn end, when a run produces no text, posted nothing, and is not explicitly silent:

- Quiet turns (`run.background`, routine-fed turns, quiet notices such as `agent_interrupted`, or late duplicate wakes
  for consultations already handled by a prior completed turn) finish `done` silently (`passed: true`) with no retry
  and no error.
- Otherwise, when zero steps were executed (`work === 0` and no executed calls) and the run has not yet retried an
  empty reply, the executor records a `context` step (`emptyRetry`) and retries **once**: using the first available
  entry in `agent.backupModels` (or the next account for an unpinned computer brain), else retrying once on the same
  model (fresh session on a computer brain) with a context-appropriate prompt.
- If the retry also produces no text and zero steps, the run fails with error `"empty_reply"` (aligned with
  `runErrorDetail` and `doug-0094`).

`agent_consultations.handled_by_run_id` and `handled_at` track consultations consumed by a requester run that finished
`done` from a real (non-`synthetic_failure`) reply, so late duplicates for an already-handled `(asker_run_id,
target_agent_id)` pair end silently while real replies arriving after a synthetic failure are never silenced.

### 4. Strict anti-hand-back (`chainOf`)

`chainOf` gathers the union of all upstream `chain` entries and `asker_agent_id` values across every consultation linked
to `target_run_id = run.id` or `message_id = run.trigger_message_id`, plus the `author_agent_id` of an agent trigger
message (covering `@mention` delegations and continued runs). `ask_agent` and non-`heads_up` `tell_agent` refuse any
call targeting an agent in that upstream set.

### 5. `interrupt_agent` with strict ownership

A built-in `interrupt_agent` tool lets a delegating agent stop work it delegated, subject to strict ownership:

1. Self-interruption and missing/archived targets are refused.
2. Queued requests from the caller to the target (pending `INBOX_JOB`/`LATER_JOB` wakes, unread `pending_message_ids`,
   or `queued` target runs) are canceled first without touching `consult_reply` responses, closing those consultations
   as `failed` with `reported_at = now`.
3. An active target run (`running`, `waiting_approval`, `waiting_input`) is stopped only if it is owned solely by the
   caller (`isRunOwnedSolelyBy`): an agent-only DM between caller and target, non-background, triggered by the caller
   agent (never a person, channel turn, or routine), with all open consultations and unread/read inbox items belonging
   exclusively to the caller.
4. Matching consultations are marked closed and reported before calling `stopRun` with
   `{ type: "system", reason: "delegator_interrupted" }` (added to `SYSTEM_STOP_REASONS` and the Operator OpenAPI
   contract; free-form `reason` text is never stored in `agent_runs.error`).
5. A silent agent-only notice (`kind: "agent_interrupted"`) is written to the two agents' DM with the caller's reason
   so future turns see why the work stopped without waking a new run.

### 6. Per-thread lanes, per-agent task limit, and `find_agent` operational status

- `agent_consultations.lane_key` (`${channelId}:${threadRootId}`) isolates independent delegated threads in an
  agent-only DM (`mayJoin` joins only runs sharing the same lane).
- `agents.task_limit` (nullable, default `AGENT_TASK_LIMIT_DEFAULT = 4`, aligned with `MAX_TASK_TURNS` in
  `cli-session/lanes.ts`) caps concurrent non-main-person-DM active runs per agent under a Postgres transaction advisory
  lock in `startOrJoinRun`. Excess wakes park in the existing `INBOX_JOB` outbox (`parkReason: "task_limit"`) and drain
  via `kickParkedWakes` whenever any run finishes or pauses. A person's main DM lane is exempt and never blocked.
- `find_agent` includes structured delegator telemetry (`status: "working" | "queued" | "ready"`, `queuedMessages`,
  `turnStartedAt`, `waitingFor`, `lastActivityAt`) and stays directly discoverable for delegators.

### 7. Guaranteed failure notes on interruption or drop

All consultation failures, non-delegator stops, expirations, worker-crash recoveries (`failInterrupted`), and rejected
inbox hand-ons (`handOn` returning `null` due to archival or stretch limits) close open consultations immediately using
the structured `Status: blocked` / `Result:` / `Evidence: none` / `Unblock:` format with `synthetic_failure = true`,
routing through `reportHandOffs` so no requester ever hangs until expiration.

## Consequences and Boundaries

- **PostgreSQL only:** No external queue is introduced; all synchronization uses transactional advisory locks,
  `agent_consultations`, and the existing `outbox` (`INBOX_JOB`).
- **Schema compatibility:** All new columns are additive and idempotent via `EXTRA_COLUMNS` in
  `packages/db/src/client.ts`; no new tenant tables are added, preserving `workspace-reset.ts` invariants.
- **Operator API compatibility:** `"delegator_interrupted"` is a fixed enum value in `SYSTEM_STOP_REASONS`; no
  free-form message content is exposed through operator endpoints (ADR 0056).
- **Mid-run steering boundary:** Holding partial fan-out results with `reported_at IS NULL` keeps them out of
  `pending_message_ids` and mid-run steering until the full batch is ready or a person writes.
- **CLI sessions (`doug-0068`):** `cli-session/lanes.ts` honors `agents.task_limit`, and `send_message` delegates
  through `ask_agent`/`tell_agent`, inheriting the unified contract without adding judges to pure CLI turns.
