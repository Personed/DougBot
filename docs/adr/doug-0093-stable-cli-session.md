# doug-0093: Stable CLI sessions, live setters and pre-turn compaction

Status: accepted. This instance's own. 2026-11-29. Builds on ADR 0032 (computer brains), ADR 0086 (agent context
window), doug-0038 (parallel work), doug-0052 (smart routing), doug-0056 (conversation sessions) and doug-0068 (an
agent as a CLI session).

## Context

Computer-brain sessions (Claude Code, Codex and ACP CLIs) lose continuity and prompt cache for four avoidable reasons:

1. **Per-turn model and effort switching.** On plan brains, "Automático" (doug-0052) picked a model tier and effort on
   every turn, and Claude Code's runner included `model` and `effort` in its process signature (`BrainManager.signature`).
   Each change restarted the CLI process, reconnected the MCP bridge and split the provider's prompt cache.
2. **Volatile prompt keys and no-op profile saves.** `sessionFor` discarded a conversation's native CLI session after
   an hour of silence (`SESSION_IDLE_MS`), after 150k summed turn tokens (`SESSION_MAX_INPUT_TOKENS`, which summed every
   API call of a multi-step turn rather than measuring context occupancy), or whenever `promptKey` changed due to
   volatile context (`teamMemory`, teammate metadata, skills list). No-op profile and brain saves still emitted
   `publishMachineAgentsChanged`, causing unnecessary runner churn.
3. **Fixed assumed context windows and coerced missing usage.** `autoContextFor` forced a 200K ceiling on Claude Code
   and Codex even when the user left context limit on "Automático". Missing token usage was coerced to zero in both the
   Codex app-server mapper and `sessionFor`.
4. **No pre-turn compaction or safety brakes.** Codex app-server never triggered `thread/compact/start` before turns
   approaching the reported window, and there were no brakes to pause automatic compaction when repeated compactions
   failed, timed out or failed to reduce context occupancy. Provider retries were not surfaced to the engine.

## Decision

### 1. Fixed model per agent on plan brains

For computer/plan brains (`brainOf(agent.brain) !== "model"`), per-turn tier switching by the "Automático" judge is
disabled (amending doug-0052). When `brainModel` is `"auto"` (or legacy `"auto"` rows), the run resolves to a fixed
model for the plan (`pinnedPlanModel(kind)` — `sonnet` on Claude Code, the account default on Codex; `CLI_SESSION_CHOICE`
for agents with `cli_session` enabled) and a fixed default effort (`medium` when `brainEffort === "auto"`). Stand-in
accounts continue to act only for plan usage limits and provider errors.

### 2. Live model and effort setters without process restarts

- **Claude Code (`apps/server/runner/brain.ts`).** `model` and `effort` are removed from `BrainManager.signature` for
  standard sign-ins and API keys (for coding plans with `planKey`, the signature keeps the structural `accountSettingsEnv`
  endpoint/mapping so a model switch that changes `ANTHROPIC_BASE_URL` or settings env still restarts cleanly). When a
  warm process is reused with a different model or effort, `ClaudeProcess` runs a one-time `initialize` control
  handshake and applies `set_model` and `apply_flag_settings({ effortLevel })` over stdin `control_request` /
  `control_response`. Only those allowlisted subtypes are sent; incoming `control_request` frames from the CLI continue
  to be refused in delegated mode (`refuseControl`). If a CLI rejects or times out on a control request, the runner
  marks that CLI version as unsupported for live setters and transparently restarts the process with CLI flags.
- **Codex app-server (`apps/server/runner/brain-codex-app.ts`).** Already excludes `model`, `effort` and `speed` from
  its process signature and applies them per turn on `turn/start`.

### 3. No-op profile saves and `standingKey`

- `updateAgent`, `editAgent` and `setAgentBrain` detect no-op saves (normalized field comparison) and skip database
  writes, audit entries, cache invalidation and `publishAgentsChanged` / `publishMachineAgentsChanged`.
- When `setAgentBrain` changes only live-applied settings (`brainModel`, `brainEffort`, `brainSpeed`), the server
  publishes `publishAgentsChanged` for the UI without publishing `publishMachineAgentsChanged` to runners.
- `teamMemory` moves out of `system[1]` into a per-turn block. `standingKey` hashes only permanent instructions and
  real access (`system[0..2]` without `teamMemory`, `repositories`, `browsers`, granted scopes and personal connection
  owner), excluding `teamMemory`, teammates' metadata and the skills list. Existing pre-deploy sessions with a `NULL`
  `standing_key` fall back to `promptKey` on their first turn and persist `standing_key` going forward.

### 4. Structured session-start and config-restart counters

- The engine tracks in-memory counters and logs structured lines (`[session] started provider=... reason=... count=...
  agentId=... sessionId=...`) for every new session (`new-session`, `configuration-change`, `missing-session`,
  `retired-session`, `provider-switch`, `account-switch`, `manual-reset`, `parallel-work`, `background-run`), carrying
  no conversation text.
- Both Claude Code and Codex app-server runners count and log structural process restarts
  (`cli_config_restart reason=configuration-change fields=... count=...`), naming only differing signature keys and
  never secrets or message content.
- `BrainSession` carries an optional `replacedFrom: { sessionId, reason }` contract so session-replacement handoff hooks
  can attach cleanly without duplicating replacement logic.

### 5. Pre-turn compaction, brakes, retry notices and real windows

- **Runner protocol `73` (`SESSION_COMPACTION_PROTOCOL = 73`).**
  - `BrainTurnRequest` adds optional `compactFirst?: boolean` and `compactionTimeoutMs?: number`, sent only when
    `machine.protocol >= 73`.
  - `WireBrainEvent` extends `usage` with optional `lastContextTokens` (last API call's context occupancy, not the turn
    sum) and `contextWindow` (provider-reported window), and adds `provider_retry` and `compaction` events.
  - Claude Code extracts `lastContextTokens` from the last main `assistant` message's usage, `contextWindow` from
    `modelUsage`, emits `provider_retry` on `system/api_retry` and `compaction` (`trigger: "native"`) on
    `system/compact_boundary`.
  - Codex app-server extracts `lastContextTokens` (`last.totalTokens ?? last.inputTokens`) and `contextWindow`
    (`modelContextWindow`) from `thread/tokenUsage/updated`, omits `usage` when no usage arrived instead of emitting
    zeros, runs `thread/compact/start` before `turn/start` when `compactFirst` is set (returning `no_turn` to
    `turn/steer` while compacting, interrupting on timeout and proceeding to the user turn), emits `provider_retry` on
    `error` notifications with `willRetry: true`, and emits spontaneous `compaction` on `contextCompaction` /
    `thread/compacted`. `codex exec` emits `compaction` with `status: "unsupported"` when `compactFirst` is set.
- **Persistent per-session budget (`brain_sessions`).** Created via `EXTRA_COLUMNS` (`packages/db/src/client.ts`) with
  `org_id` and classified in `RESET_ERASES` (`workspace-reset.ts`), keyed by `brainSessionId`. Separate from
  `agent_cli_sessions` (doug-0068, which holds one conversation binding per `(org, agent, conversation, brain)` for
  `cli_session`-enabled agents and drives `cli_session.review`) so compaction budgets work uniformly for all computer
  brains, parallel runs (doug-0038) and stand-in accounts without interfering with binding uniqueness or review jobs.
- **Ownership table and state machine (`packages/engine/src/brains/compaction.ts`).**
  - `claude_code` → `"native"`; `codex` (protocol ≥ 73) → `"events"`; `antigravity` → `"handoff"` (rotates to a new
    `brainSessionId` with `retired-session`, updating `agent_cli_sessions` if bound); all others and runners < 73 →
    `"unsupported"`.
  - Pre-turn estimate: `lastUsedTokens + ceil(inputChars / 4) >= 0.8 * window` (or `compactionPending` from retries).
    Never guesses a fixed window: `autoContextFor` returns `null` for `claude_code` and `codex` (amending ADR 0086);
    missing usage stays `null`, never `0`.
  - Brakes: 2 consecutive compactions leaving occupancy ≥ 70% pause auto-compaction and deliver a quiet
    `context_compaction_ineffective` notice (reset when occupancy drops < 70%); 2 consecutive failures/timeouts pause
    auto-compaction and deliver `context_compaction_stopped` (reset on successful compaction or occupancy < 80%); a
    minimum growth guard (`max(1024, floor(window * 0.05))`) prevents back-to-back compactions without real growth.
  - On the 3rd provider retry in the same turn, a quiet `provider_retrying` notice is delivered once; if context
    occupancy is ≥ 50% and the provider supports requested compaction or handoff, `compaction_pending` is set for the
    next turn.
- `sessionFor` removes the 1-hour idle cut (`SESSION_IDLE_MS`) and the fixed 150k summed-token cut
  (`SESSION_MAX_INPUT_TOKENS`).

## Consequences

- Backward compatible with runners on protocol < 73: the server withholds `compactFirst`/`compactionTimeoutMs`, treats
  those runners' compaction mode as `"unsupported"`, and accepts `usage` events without `lastContextTokens` or
  `contextWindow`.
- Older Claude CLIs that reject or ignore `control_request` live setters fall back to restarting with `--model` /
  `--effort` without failing turns.
- Existing `agent_cli_sessions` bindings (doug-0068) and `conversation_sessions` ("Nova sessão", doug-0056) continue to
  work unchanged; rotating a session in `"handoff"` mode also updates any active `agent_cli_sessions` binding.
- Rollback is safe: `brain_sessions` is additive via `EXTRA_COLUMNS`, and older servers ignore the new runner events.

## Addendum 2026-12-03: flagship quality defaults for computer brains

Running Claude Code through TALOS with `brainModel === "auto"` + `brainEffort === "auto"` previously pinned `sonnet` + `medium`, while explicit fixed flagship choices (e.g., selecting Fable 5.2 after `auto`) defaulted effort to `medium`. Together those caused visible reasoning and craftsmanship shortfalls relative to a direct Claude Code session.

- **Automático parity default**: `PINNED_PLAN_CHOICE` now uses tier `large` and effort `high`, and `pinnedPlanModel("claude_code")` returns `"opus"` (matching direct flagship quality while preserving per-agent prompt cache stability).
- **Fixed Claude Code effort default**: `fixedModelDefaultEffort("claude_code")` returns `"high"` when transitioning from `"auto"` effort to a fixed model in `modelInput()` and `BrainDialog` (`saveModel`), instead of falling back to `"medium"`. Other providers keep `"medium"`.
