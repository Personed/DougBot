# doug-0158: Claude and Gemini as a way into the agents

Status: accepted, 2026-12-08. This instance's own. Evolves ADR 0119 (TALOS as an MCP server); builds on doug-0091
(steer like the lab: `busyMessageMode`), ADR 0128 (task manager and stopping a run) and doug-0036 (Drive).

## Context

- People already spend their day in Claude (claude.ai, Claude Desktop, Claude Code) or Gemini (gemini.google.com,
  Gemini CLI). ADR 0119 let those apps reach TALOS at `/mcp`, but only to send a task (`send_to_agent`), wait for its
  reply and read conversations. Once work was running, the app could neither see what the agent was doing, nor add an
  instruction to it, nor stop it; it could not put work on the task board or read the files the agents made.
- `send_to_agent`'s `still_running` answer carried `activity: null`: an app polling a long task said "still working"
  and nothing else.
- Gemini's connector returns to Google's own hosts, which TALOS didn't know as a brand: its consent page showed a
  bare host and the name "Gemini" on any address wasn't flagged as borrowed.
- The connect dialog listed the chat apps by worldwide use (ChatGPT first). Claude Desktop without the custom connector
  (older builds, some company plans) had no guide.

## Decision

### 1. What a running task is doing

- `send_to_agent` and `wait_for_reply` answer `still_running` with `activity` (`taskActivity` in
  `packages/engine/src/apps/workflow.ts`): `run_id`, `state` (`starting`, `queued`, `working`, `waiting_computer`,
  `waiting_provider`, `waiting_approval`, `waiting_input`), the latest tool call's `current_tool` and its label as
  `detail` (fenced: a label may carry text others wrote), `tool_calls`, `last_step_at`, and the counts of pending
  approvals and open questions of that run. Nothing else of a step is read. A task's output also carries `run_id`.

### 2. Six more tools (`APP_TOOL_NAMES`)

Each follows ADR 0119 §7: factual English descriptions with no directive words, all four boolean hints, strict zod
objects with no root combinators, the person's own permissions (never the grant's alone), scope gating
(`APP_WRITE_TOOL_NAMES` are listed only with `write`), every text people or agents wrote under `untrusted_text` (moved
into the `BEGIN/END MESSAGE` fences by `toolResult`), and the per-person limits.

- `list_tasks` (read): the task board the person sees (`listIssues`, so `taskSeenSql`), by status, assignee agent or
  words; titles and descriptions fenced.
- `create_task` (write): a task as the person, optionally assigned to an agent they may talk to (`canTalkTo`); with
  `start_now` the agent starts as with "Pedir para implementar" (`askAgentToImplement`). Counted as a send; audited as
  `apps.created` with target `issue`; the same `idempotency_key` on the connection creates it once within 7 days (read
  back from those audit rows, no new table).
- `steer_task` (write, destructive): a follow-up into a run in progress, named by exactly one of `run_id`, `task_id`
  or `agent` (with `channel_id`, else the person's DM with it). Posted as the person's message through the app
  (`origin` `mcp`, `meta.via`, `meta.readOutside`, `@handle` first in a channel), in the run's thread. `mode` `steer`
  (default) is read during the current work; `queue` waits for the next turn. A run that has ended is refused with a
  pointer to `send_to_agent`. Audited as `apps.message_sent` with `runId` and `mode`.
- `cancel_task` (write, destructive, idempotent): `cancelRun` with the reason "Stopped from <app>", so the same rule as
  the stop button decides (who asked, the owner, who manages it) and the agent reads it was stopped. Audited as
  `apps.task_canceled` with target `run`.
- `list_files` (read): the Drive the person sees (`listArtifacts` as a person), by words, folder or author agent.
- `read_file` (read): a file's text as `fileText` reads it (document Markdown, a table as CSV, a diff as a patch, a
  live file's preview), cut at `max_chars` and fenced. A file the person can't see is "not found".

### 3. A message's own `queue`

`meta.queueAfter` makes one message wait for the run's next turn, whatever the agent's `busyMessageMode`. It is read
where that mode is: the hot-path insert (`insertMessageWithRuns` in `messages.ts`), `dispatch.ts`, `parallel-work.ts`
and `steering.ts`. Only the server sets it: the apps' post schema takes no `meta`. `steerNow` still wins.

### 4. Resources and prompts

- Two resources, JSON, read-only: `talos://agents` (handle, role, presence, working, `can_message`) and
  `talos://channels` (visibility, membership). Names, roles and topics are under `untrusted_text`, with the notice
  first, as the tools say it.
- Two prompts: `ask_bot(agent, instruction)`, listed only with `write`, writes the request that calls `send_to_agent`
  and waits; `daily_briefing` the one that reads recent tasks, the board and new files. Neither runs anything: the
  app's model calls the tools the connection already has.

### 5. Gemini and the guides

- `BRAND_HOSTS` knows `gemini.google.com` and `aistudio.google.com` (brand `gemini`), and the name "Gemini" is reserved
  to them, as "Claude" is to Anthropic's hosts. A loopback app calling itself "Gemini CLI" is flagged like
  "Claude Code".
- `APP_CLIENTS` puts Claude and Gemini first in the chat apps and Claude Code and Gemini CLI first in the editors,
  marked `featured` ("Recomendado"). Claude's guide adds Claude Desktop without the connector: the `mcp-remote`
  bridge in `claude_desktop_config.json` (`claudeDesktopConfig`), the server's name staying `agentes` so every guide
  and older connection keep working.
- A featured app's steps end with a first request to copy (`starterPrompt`). An agent's page has "Usar no Claude ou
  Gemini" in its menu (`UseInAiDialog` in `apps/web/src/components/AiApps.tsx`): the address, the two apps, and the
  request naming the agent's `@`. The help page `apps-de-ia` says all of it in every language.

## Consequences

- From Claude or Gemini a person can hand work to an agent, watch it, steer it, stop it, file a task and read the
  result, all under their own permissions and leaving the same trail as in the app.
- No new table or column: idempotency of `create_task` lives in the audit log, the queue flag in a message's `meta`.
- `steer_task` and `create_task` count against the same 20-a-minute send limit as `send_to_agent`.
- Claude Desktop through `mcp-remote` needs Node.js on the person's computer; the custom connector stays the first way.
