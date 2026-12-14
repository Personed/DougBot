# doug-0091: Deterministic mid-run steering and queue mode

Status: accepted. This instance's own. 2026-11-29. Supersedes the ADR 0112 addendum of 2026-11-18 (five-way
`steerTriage`), `Talker` quick replies during mid-run steering, and automatic judge-triggered parallel forks from
`doug-0038`. Builds on ADR 0029 (run inbox), ADR 0032 (computer brains), ADR 0112 (burst quiet window and shared-channel
release), `doug-0038` (deterministic quote-to-sibling routing and `alongsideHere`), and `doug-0068` (agent as CLI
session).

## Context

When a person sent a message while an agent was mid-run, the server previously ran a five-way small-model triage
(`steerTriage` / `steerHandling`), optionally spawned a fast-reply model (`Talker`), and optionally forked a parallel
run (`startParallelRun`). In practice, putting a small-model classifier in front of mid-run messages caused four
recurring problems:

1. **Latency before live delivery.** Computer brains waited for the small model to classify the message before handing
   it to the active turn.
2. **Misclassification.** A correction could be queued after the task, a follow-up detail could interrupt or cancel a
   run, or a single conversation could split into competing sessions.
3. **Duplicate replies.** `Talker` posted a quick acknowledgement from a limited snapshot just before the main model
   answered, creating two overlapping replies.
4. **Unsafe or missing preemption on computer brains.** On Claude Code, a human message sent while a slow tool or
   subagent ran could wait behind the tool instead of preempting it; conversely, preempting while a person-facing card
   (approval, question, secret, browser/desktop handoff) was open risked aborting the card.

The main model already has full conversation context and handles mid-run updates, corrections, and stop requests more
accurately when delivered directly with clear framing and predictable runner priority.

## Decision

### 1. Configurable `busyMessageMode` (`"steer"` default, `"queue"` optional)
- Added `organization_settings.busy_message_mode` (`text NOT NULL DEFAULT 'steer'`) and nullable
  `agents.busy_message_mode` (`text`, null inherits workspace default) via `EXTRA_COLUMNS` in
  `packages/db/src/client.ts` and `packages/db/src/schema/agents.ts`.
- Effective mode resolution lives in `packages/engine/src/busy-mode.ts` (`workspaceBusyMessageMode`,
  `effectiveBusyMessageMode`, `effectiveBusyMessageModeInTx`, `setWorkspaceBusyMessageMode`).
- Exposed via `GET /settings`, `PUT /organizations/{orgId}/busy-message-mode` (permission `administrator`, audited as
  `organization.busy_message_mode`), agent CRUD routes (permission `manage_agents`, right-hand editable), and
  `@talos/client`.
- **Atomic `"queue"` placement:** in `insertMessageWithRuns` (`packages/engine/src/messages.ts`), `startOrJoinRun`
  (`packages/engine/src/dispatch.ts`), and `moveToSibling` (`packages/engine/src/parallel-work.ts`), when the target run
  is `running`, effective mode is `"queue"`, and the message is not `steer: "now"`, the message is appended directly to
  `after_message_ids` instead of `pending_message_ids`. It stays invisible to the running turn and starts a fresh run
  once the current run ends (`releaseInbox`). `steer: "now"` always pierces `"queue"` mode.

### 2. Fixed `<talos_steer>` framing and teammate framing
- `packages/engine/src/steer-framing.ts` defines `STEER_NOTE_START` (`<talos_steer>`), `STEER_NOTE_END`,
  `steerNote`, `steerNoteFor`, `steerFramedAsUser`, and `withoutSteerNote`.
- `renderSteered` (`packages/engine/src/live-steer.ts`) classifies each inbox message as `"user"`, `"teammate"`, or
  `"other"` (notices/routines) and sets `waitsForRunningTools = sender !== "user"`.
- `<talos_steer>` is prepended for mid-run steers except when:
  - delivering live to `claude_code` or `grok` (whose CLIs frame live steers natively),
  - the sender is `"other"` (routine/notice),
  - a person sent a slash command (`/`), or
  - `beforeStart` is true (initial burst lines).
- For `claude_code` live steers from a teammate agent, `steerFramedAsUser` formats the text directly as a natural
  teammate message so the CLI does not confuse prefixes with tool results.
- `<talos_steer>` is never stored in `messages.body` and is stripped from `transcript.request` (`widenRequest`,
  `taskOf`, `continue-run.ts`).
- `packages/engine/src/context.ts` (`# How to reply`) instructs the model to treat mid-run messages accordingly and to
  stop immediately when the user asks to stop or cancel, without treating a correction as a stop.

### 3. Runner preemption and person-card protection (`STEER_POLICY_PROTOCOL = 74`)
- Bumped `MACHINE_PROTOCOL_VERSION` to `74` (leaving `73` free for parallel work) and added `STEER_POLICY_PROTOCOL = 74`
  in `packages/adapters/src/machine-protocol.ts`, plus optional `waitsForRunningTools?: boolean` on `BrainSteerRequest`
  messages and `{ type: "turn_started" }` on `WireBrainEvent`. All wire changes remain backward-compatible with older
  runners and servers.
- **Claude Code (`apps/server/runner/brain.ts`):**
  - When a human steer (`!waitsForRunningTools`) arrives while tools/subagents are in flight (`inFlight().length > 0`),
    no person-facing card is open (`personRequests === 0`), and the CLI advertises `interrupt_send_now_v1`
    (`support.now`), the runner sends `priority: "now"` with `origin: { kind: "human" }`.
  - When no tools are in flight, or `personRequests > 0`, or `waitsForRunningTools === true`, the runner sends
    `priority: "next"` (and omits `origin: { kind: "human" }` when `waitsForRunningTools === true`).
  - When the CLI ends a turn with `terminal_reason: "aborted_tools"` after a `priority: "now"` steer, the runner closes
    every interrupted tool cleanly (emitting `tool_call` finished events captured before parser state clears) and keeps
    the turn alive waiting for the CLI's follow-up turn that reads the steer.
- **Person-card protection (`apps/server/runner/mcp.ts`, `daemon.ts`, `worker.ts`, `brain.ts`, `brain-codex-app.ts`):**
  - `McpBridge` tracks open person-facing tools (`PERSON_CARD_TOOLS`: `ask_user`, `request_secret`, `browser_ask_person`,
    `desktop_ask_person`, `permission_prompt`, inspecting `args.name` inside `tool_call` for `doug-0068` CLI sessions)
    and reports transitions via `onPersonWait(taskId, delta)`.
  - Because `permission_prompt` polls with sleeps between RPC calls, `McpBridge` tracks pending `request_id`s in
    `pendingPermissions` from the first `{ status: "pending" }` response until a final `{ behavior }` decision or turn
    end (`clearPersonWaits`), ensuring `personRequests` stays positive during polling sleeps.
  - On Codex app-server (`brain-codex-app.ts`), `personRequests` is incremented around `decideApproval`, and
    `turn/interrupt` is never sent while `personRequests > 0` or when any steer has `waitsForRunningTools === true`.
    Normal steers (`urgent: false`) use `turn/steer` without `turn/interrupt`.
  - In `listenLiveSteering`, `deliver` re-checks run status in Postgres before sending to the CLI; if the run moved to
    `waiting_approval`, `waiting_input`, or a terminal state, it returns the messages to the inbox without touching the
    CLI.

### 4. Unread steers return to the inbox quietly
- Any steer not confirmed as read when a turn finishes or fails is returned to the run's inbox and handed on to a fresh
  run (`returnToInbox` / `releaseInbox`), with no error or blocked notice to the sender.
- Fixed OpenCode (`apps/server/runner/brain-opencode.ts`) to pass `readSteered(false)` at turn end when no step ran
  after injection, preventing false `steer_read` receipts on idle sessions.

### 5. Immediate flush on `turn_started`
- Runners emit `{ type: "turn_started" }` as soon as a turn becomes steerable (`system/init` or immediate on warm
  Claude Code processes; first `turnId` assignment on Codex app-server, ignored by Fast-mode retry detection and by
  `cli-session/events.ts` `workEventOf` so no duplicate work event is logged).
- `executor.ts` forwards `turn_started` to `live.turnStarted()`, which cancels any retry timer and flushes immediately
  while preserving `pendingUrgent`.
- `deliverLiveResult` reports `{ delivered: false, starting: true }` when the runner answers `no_turn` during startup,
  so `steer: "now"` waits for `turn_started` instead of killing the starting turn.

### 6. Deterministic steering policy (no five-way triage, no `Talker`, no auto-fork)
- Removed `steerTriage` / `steerHandling` / `STEER_SURE`, removed `Talker` from mid-run steering (`talker.ts` and
  `talker-snapshot.ts`; historical `talker_reply` / `meta.talker` rendering in notices and clients is preserved), and
  removed judge-triggered `startParallelRun` (`mayRunBeside`, `parallelRule`).
- Kept only:
  - `isMessageForSomeoneElse` (`packages/engine/src/judge.ts`, `kind: "steer_elsewhere"`, single Noul with threshold
    `ELSEWHERE_SURE = 0.75`), run **only** in shared multi-person channels for unmentioned, non-quoting, non-`now`
    messages (`sharedConversation`). When triggered, `releaseFromRun` cleans both `pending_message_ids` and
    `after_message_ids` and enqueues `ROUTE_RELEASED_JOB`. DMs, `@mentions`, quotes of the agent, and `steer: "now"`
    make zero judge calls.
  - Deterministic quote-to-sibling routing (`toQuotedSibling` + `moveToSibling`) and `alongsideHere` (`parallel-work.ts`).
  - Browser handoff reply intent (`handoffReplyIntent` in `waits.ts`).

### 7. Compatibility with `doug-0068` (`cli-session`)
- `packages/engine/src/cli-session/events.ts` ignores `turn_started` in `workEventOf` so recorded sessions do not emit
  redundant work events.
- `McpBridge` inspects both direct tool names and `tool_call({ name })` inner tool names for `PERSON_CARD_TOOLS`.
- WhatsApp member relays follow the DM's `busyMessageMode` (default `"steer"` so `"para"` works immediately; workspaces
  or agents sensitive to multi-bubble bursts may set `"queue"`).

## Consequences

- **Lower latency and cost:** DMs, `@mentions`, quotes, and `steer: "now"` deliver live immediately with zero
  small-model triage or `Talker` calls.
- **No duplicate or competing replies:** removing `Talker` and automatic judge-triggered forks eliminates overlapping
  acknowledgements and unexpected session splits.
- **Brain-specific preemption semantics:** Claude Code (`interrupt_send_now_v1`) preempts running tools/subagents on
  human steers and continues in the same turn via `aborted_tools`; Codex app-server delivers normal steers via
  `turn/steer` at the next model step and reserves `turn/interrupt` for explicit `steer: "now"` when no approval is
  open; model brains read `pending_message_ids` at the next loop step (or cut the model call on `steer: "now"`).
- **Text stops rely on the main model:** typing `"para"` in chat is now steered directly to the running turn (guided by
  `context.ts`) rather than canceled by a small-model stop classifier; the Stop button (`cancelRun`) remains immediate.

## Addendum 2026-12-03: messages read together before the first reply

A run that waited for its AI (a spent quota, a provider down) or a burst reads what came since with the message that
called it, in one turn. The turn's closing reminder ("Current request, again") repeated only the last of them, and the
standing rule says to answer the last message: a small model (Gemini 3.5 Flash-Lite) answered only that one, and the
first was lost without a word (6 of 10 runs). Now the reminder repeats every message appended to the turn, and a
`<talos_steer>` note after them (`unansweredNote`) says how many wait and that all must be answered. With the same
model and questions, 10 of 10 answered both.
