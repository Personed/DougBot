# doug-0095: Idle CLI sessions, Coding-Agent Retention and Orphan Process Cleanup

Status: accepted, 2026-11-29. This instance's own. Extends ADR 0032 (computer brains), ADR 0025 (runner admission),
ADR 0040 (browser handoffs), ADR 0059 (system-mode slices and shared sign-ins), ADR 0143 (Antigravity ACP) and
doug-0005 (restart at a stopping point).

## Context

Persistent CLI sessions (`BrainManager` for Claude Code in `apps/server/runner/brain.ts` and `CodexAppServers` for
Codex in `apps/server/runner/brain-codex-app.ts`) avoid cold CLI startup and MCP handshake latency between follow-ups,
while `agy acp`, `opencode`, `cursor`, `grok` and `codex exec` already run one process per turn. On 8 GB Linux hosts
and connected macOS machines, six gaps remained in how idle sessions and their child processes behave:

1. **Orphaned stdio MCP children outlive the CLI.** `ClaudeProcess` spawned without its own process group and sent
   signals only to the leader PID on POSIX; `CodexAppClient`, `runCodexExec`, `brain-route` and task wrappers used
   `detached` on POSIX, but never signaled `-pid` when the CLI exited cleanly or crashed. Any stdio MCP server or
   helper that ignored stdin EOF stayed alive as an orphan under PID 1 or the agent's slice.
2. **Unbounded held-work waits and missing handoff/terminal checks.** `ClaudeProcess.holdsWork` re-armed its idle timer
   forever if a background task notification was missed, pinning the CLI in memory and blocking `reclaimIdle`.
   `CodexAppServers` neither checked `thread/backgroundTerminals/list` before closing nor sent `thread/unsubscribe` on
   drop. Neither manager checked whether a person was in the middle of a `browser.handoff` (`suspendedByBridge` ends
   `brain.turn`, setting `live.busy = false` while the person works in the browser).
3. **One-size-fits-all idle windows hurt coding agents or waste RAM.** Coding agents — specifically the vibecoder
   `junin` and any agent with linked code repositories — receive follow-ups across 5–25 minute test and code-review
   pauses, never spill over to another computer, and pay 2–15 s+ on a cold Claude `--resume` or 10–30 s when a closed
   `codex app-server` loses its 30-minute in-memory MCP `tools/list` cache (here each `(agent, session)` runs its own
   `codex app-server` because `-c` flags pin `writable_roots`, `cwd`, `contextTokens` and the per-process MCP bridge).
   Conversely, keeping 2 warm processes for 20 minutes for every sporadic agent on Linux wasted RAM, while macOS fell
   back blindly to 3 minutes because `hostMemAvailable()` only read `/proc/meminfo`.
4. **Codex missing from reclaim, warm checks and `park`, and no proactive memory monitor.** Memory reclaim only ran
   reactively when a new `brain.turn` arrived, evicted only Claude Code processes, ignored the `agents.slice` cgroup
   cap (`MemoryMax=75%`/`50%`) on Linux system mode, had no `vm_stat` reader for admission on macOS, and never shed
   idle sessions proactively when host or slice memory turned critical between turns.
5. **Silent ACP session reload confused resumed turns.** Because `brain-antigravity-acp.ts` runs one ACP process per
   turn and calls `session/resume` on subsequent turns, system notices inside the CLI could lead the model to believe
   a server had restarted and its delegated tasks or teammates had stopped.

## Decision

### 1. Universal process-group cleanup on CLI exit (`apps/server/runner/process-group.ts`)

- On POSIX (`PROVIDER_PROCESS_GROUP = process.platform !== "win32"`), `ClaudeProcess`, `CodexAppClient`,
  `runCodexExec` and `brain-route` spawn with `detached: PROVIDER_PROCESS_GROUP` and register
  `endProcessGroupOnExit(child)`: as soon as `child` emits `exit` (clean close, idle timeout, crash or cancel), the
  runner sends `SIGTERM` to `-pid` and, if any member remains in the group, schedules an `.unref()`'d `SIGKILL` to
  `-pid` after `GROUP_KILL_GRACE_MS` (`2 s`), ignoring `ESRCH`.
- In `tasks.ts`, the detached task wrapper sets `cleanGroup: true` for `claude` and `codex` executors (never arbitrary
  `shell` tasks) and drains `-child.pid` with `SIGTERM` followed by up to `2 s` until `ESRCH` (then `SIGKILL`) before
  the wrapper itself exits.
- Both `scope-gate.ts` and `accountLauncher` (`agent-users.ts`) use pure `exec` chains, preserving `PGID === child.pid`
  inside `agents-<uid>-cli.slice` and `agc-<id8>` scopes without signaling worker processes in `ag-<id8>`.
- **Dev servers stay alive:** Claude Code and Codex spawn agent shell commands in their own process groups (`detached`),
  so signaling `-cliPid` reaps MCP children while leaving background dev servers intact. ACP CLIs
  (`brain-antigravity-acp.ts`, `brain-opencode.ts`) do **not** run `endProcessGroupOnExit` on normal turn exit so
  servers started inside their tree survive. Windows keeps `detached: false` (no console window) and `taskkill /T /F`.

### 2. Bounded held-work tracker, Codex terminal/thread RPCs and browser-handoff protection (`work-hold.ts`)

- `WorkHoldTracker` bounds how long background work may hold an idle CLI open:
  - `WORK_HOLD_QUIET_MS = 30 min` without any change in held-work state;
  - `WORK_HOLD_MAX_MS = 4 h` absolute ceiling from when the hold began;
  - `WORK_HOLD_LOW_MEM_QUIET_MS = 10 min` without change when memory pressure is `low` or `critical` (`releaseQuietHeld`).
- `ClaudeProcess` updates its `WorkHoldTracker` on `task_*` events, worker `toolNotice` updates and stray-turn edges.
- `CodexAppClient` adds `listBackgroundTerminals(threadId)` (`thread/backgroundTerminals/list`, `1.5 s` timeout,
  returning `[]` on timeout or `-32601` for older Codex CLIs) and best-effort `unsubscribeThread(threadId)`
  (`thread/unsubscribe`, `1.5 s` timeout) called in `CodexAppServers.drop` before closing stdin.
- `BrowserManager.hasHandoff(agentId)` (and `Supervisor.hasHandoff(agentId)` for `AccountBrains` and workers) prevents
  idle timeout and normal `reclaimIdle` from closing an agent's CLI while a `browser.handoff` is `pending` or `active`.

### 3. `idleTier` profiles (`default` vs `coding`), `idleLimit = 1` and reclaim priority

- **Classification without a database migration:** `executor.ts` sets optional `idleTier: "coding"` on `BrainTurn` /
  `BrainTurnRequest` when `agent.houseTemplate === "junin" || agent.handle === "junin"` or when the agent has linked
  code repositories (`agentRepositoryList`), and `"default"` otherwise.
- **Default windows (when `brainIdleMinutes` is not explicitly set in `config.json`, on hosts where free memory is
  read):**
  - `default` tier: **`10 min`** for Claude Code; **`30 min`** for Codex app-server (preserving Codex's 30-minute MCP
    tool list cache).
  - `coding` tier (`junin` and repository-backed coding agents): **`45 min`** for Claude Code (covering typical
    review/test cycles within Anthropic's 1-hour prompt cache and `SESSION_SYSTEM_KEEP_MS = 75 min`); **`30 min`** for
    Codex app-server.
  - Where free memory cannot be read (Windows) and `brainIdleMinutes` is unset, the `3 min` safety fallback stays. An
    explicit `brainIdleMinutes` in `config.json` overrides the profile windows for both managers.
- **One warm idle process per agent (`idleLimit = 1`):** `DEFAULT_LIMITS.brainMaxProcesses` becomes `1` on all
  platforms. Concurrent turns for the same agent still open extra processes so mid-turn steering works, and `trim`
  closes the extras as soon as turns finish unless `brainMaxProcesses` was raised in `config.json`.
- **Reclaim order:** `reclaimIdle` evicts `default`-tier idle sessions (LRU) first, then `coding`-tier idle sessions
  (LRU), and `spare` (the session of the turn asking for room) last — across Claude Code and Codex, and across root
  `AccountBrains` and system-mode workers. Under `critical` memory pressure, `releaseAllIdle({ includeCoding: true })`
  closes every idle session (including `coding`) at once to prevent OOM kills.

### 4. Proactive memory-pressure monitor, `agents.slice` cgroup, macOS `vm_stat` and `park` (`memory-pressure.ts`)

- `MemoryPressureMonitor` samples every `5 s` (`.unref()`, non-blocking):
  - **Linux:** `MemAvailable` and `MemTotal` from `/proc/meminfo`, combined via `min` with remaining headroom in
    `/sys/fs/cgroup/agents.slice/memory.{max,current,stat}` (accounting for reclaimable file cache when `memory.max` is
    numeric), preventing slice OOM kills when host RAM still looks free.
  - **macOS:** async `execFile("vm_stat")` (`2 s` timeout) parsed with `vmStatAvailable`, cached so
    `RequestRunner.admit()` reads `effectiveMemAvailable()` synchronously in O(1) and macOS uses the standard
    10/30/45-minute idle profiles instead of the blind 3-minute fallback.
- **Thresholds and actions:**
  - `low` (`available < max(768 MiB, 12% of total)`): triggers `releaseQuietHeld(10 min)` across Claude Code, Codex and
    workers.
  - `critical` (`available < max(384 MiB, 6% of total)`): triggers `releaseAllIdle({ includeCoding: true })`,
    `releaseQuietHeld(10 min)` and `browser.easeIdle()` in one pass, with a `5 s` cooldown when nothing was freed.
- `CodexAppServers` joins `reclaimBrains` and `warmBrain` in single-user mode and system-mode workers, and
  `agentes-runner park` (`checkPark` / `park.ts`) also releases all idle CLIs (`clis` count in `park-ack.json`).

### 5. Antigravity ACP quiet-reload notice (`brain-antigravity-acp.ts`)

- `brain-antigravity-acp.ts` tracks `chatKey`s whose previous turn finished cleanly (`done`) and, when the next turn
  resumes that session via `session/resume`, prepends `ANTIGRAVITY_SESSION_RELOAD_NOTE`
  (`<talos_session_reload>...</talos_session_reload>`) to the prompt text so the model knows only its idle session
  process reloaded, no server restarted, and teammates and delegated tasks continue running.

### 6. Protocol and CLI compatibility

- `idleTier?: "default" | "coding"` is optional on `BrainTurnRequest`; `MACHINE_PROTOCOL_VERSION` (`72`) is unchanged.
  Older servers omit `idleTier` (treated as `"default"`), and older runners ignore it.

## Consequences and Alternatives Considered

- **Exempting `junin` or coding agents from idle release altogether (rejected):** a CLI kept open forever leaks heap and
  file descriptors, delays `doug-0005` idle restarts, and risks OOM kills in `agents.slice` that take down the agent's
  browser or terminal. `45 min` Claude / `30 min` Codex + last-to-evict priority keeps follow-ups warm while bounding
  lifetime, and universal process-group cleanup reaps MCP children whenever any session closes.
- **Global 45-minute window for every agent (rejected):** on 8 GB hosts running many sporadic agents, holding idle CLIs
  for 45 minutes wastes RAM without matching follow-up benefit.
- **Short 5-minute Codex window or one shared `codex app-server` per account (rejected):** because each `(agent,
  session)` carries its own `-c` sandbox roots, `cwd`, `contextTokens` and MCP bridge, sharing one app-server across
  sessions would mix sandboxes, while a 5-minute timeout would discard the 30-minute MCP tool cache on every coding
  pause.
- **Pre-warming CLIs on `user.typing` (deferred):** typing events in shared channels fire even when another person or
  agent is addressed, spawning costly `claude --resume` / `codex app-server` processes unnecessarily. Evaluate DM-only
  pre-warming later only if `work-analytics.ts` warm-vs-cold metrics show a remaining gap.

## Addendum 2026-12-05: pre-warming in a DM while the person types

The warm-versus-cold measure asked for above came back: in production a Claude Code turn started its CLI cold in 54% of
interactive turns, 0.44 s at the median and 1.08 s at p95 before the CLI said `system/init`. Most of those are a
conversation coming back after its process idled out, or after it gave way to another conversation under the agent's
cap of one process.

- **What.** `brain.prewarm` (protocol 79, `BRAIN_PREWARM_PROTOCOL`): the runner's `BrainManager` keeps each session's
  last launch (cwd, request and sign-in, never a delegated or background turn's) for `PREWARM_LAUNCH_MS` (6 h, at most
  `PREWARM_LAUNCHES_KEPT` sessions) and starts that session's process again, resumed, when asked. It is the very
  process the last turn would have left had it stayed open: a turn asking for other launch settings restarts it as it
  would any warm one. It never closes a process at work (`busy`), closes an idle one over the cap as a turn would, and
  closes itself after `PREWARM_UNUSED_MS` (2 min) when no turn takes it. A turn arriving while it starts waits for it
  on the session's chain.
- **When.** The server's socket hands each typing frame that passed its limit to `cliPrewarm`
  (`packages/engine/src/cli-prewarm.ts`): only in a DM between one person and one agent, the concern above (in a shared
  channel the person may be writing to someone else), at most once a minute per conversation, for Claude Code
  sessions bound there whose last turn is under 6 h old, on a computer that is on at protocol 79 or later.
- **Measured** on a development computer with the real CLI (`claude` 2.1, the time from the turn's message to
  `system/init`, 8 runs each): cold p50 709 ms, p95 797 ms; started 3 s ahead p50 173 ms, p95 255 ms.

## Addendum 2026-12-06: a launch outlives the runner, for a day

**Context.** No turn was warm in production after the pre-warm shipped. Of the 14 DM runs from 05:20 to 13:05 on
2026-12-06, 12 were started by an agent's notice or question (nobody types there) and the 2 a person started were a
Grok session and a Claude Code session last used 14 h before, with a runner restart (01:12) in between. The runner never
received a `brain.prewarm`. Over the week before, of the people who came back to a Claude Code agent's DM between 10 min
and 24 h later, 51 found the conditions met; 5 more came after a runner restart (it restarted 15 times in a week, its
updates) and 14 after 6 h.

**Decision.**

- The runner keeps each launch on disk too (`<brains root>/launches`, one file per session, mode 600): the request
  without the turn's prompt and run token. After a restart, `prewarm` places it again as its next turn will be
  (`placeTurn`: the folder it names, the account's sign-in) from the agent's context its handler gives (`PrewarmBase`),
  so the process is the one that turn keeps. A chat turn's gets neither secrets nor folders, as the turn.
- Both sides keep a session for 24 h (`PREWARM_LAUNCH_MS`, `PREWARM_RECENT_MS`).
- Measuring it: `timings.warm` only counts on turns a person's message started; a notice's turn has no typing before it.
