# 0261. In a channel, the rest of an agent's turn goes in its first message's thread

- Status: Accepted (TALOS, with `doug-0018` task-thread guard)
- Date: 2026-11-27 (addendum 2026-12-02)
- Extends: ADR 0207 (`say_now`), ADR 0029 (follow-up), TALOS `doug-0018` (tasks hold threads)
- Code: db `EXTRA_COLUMNS` (`channels.reply_in_threads`, `agent_runs.reply_in_thread`); engine `turn-thread.ts` (`openTurnThread`, `openTurnThreadAfterWork`, `closeEmptyTurnThread`, `closeDoneTurnThread`), `executor.ts` (`post`, `placeTurn`, `adoptWork`, `finished`), `say-now.ts`, `run-scope.ts` (`inChannelRun`, `joinsRun`, `askedBy`, `placeAfter`, `repliesInThreadSql`), `works.ts` (`moveRun`), `chat-tools.ts` (`post_message`'s `move_here`); client `lib/threads.ts` (`closedByItself`), `realtime/streams.ts` (`repliesUnder`, `replyingUnder`); web `ThreadLines.tsx`, `ChannelPage.tsx`; mobile `cards.tsx`, `ChatScreen.tsx`, `MessageRow.tsx`; tests `packages/engine/test/turn-thread.test.ts`, `apps/web/test/turn-thread.test.tsx`

## Context

In a channel whose agents answer in the main timeline, one turn often posts a short line first ("Certo, vou levantar os números do mês.", `say_now` or text between steps) and later its long answer as a second message in the channel. Long agent text fills the channel that everyone reads. Conversely, forcing every channel reply into a thread makes short one-message answers and follow-ups open single-message threads that clutter the Threads list.

## Decision

1. **The first words stay; the rest goes under them.** A run a person asked in a regular channel's main timeline (`kind = 'channel'`, its trigger a person's message, not long work, not a routine's background run) moves under its first message of its own there: `agent_runs.thread_root_id` becomes that message and `reply_in_thread` true (`openTurnThread`). From then on `replyThreadOf` puts everything the run posts in that thread: its answer, more lines, files, cards, notes, and its live events. A person's new message the run reads before its second message starts over (`oweAnswer` clears `turnLine`): the answer to it is a message of its own in the channel. DMs, task, file and code conversations are never moved; a run asked in a thread already answers there.
2. **Who asked keeps the run.** The message carries `meta.turnThread.askedBy` (the trigger's author), and `askedBy` reads it when the thread's root is an agent's message, so the asker's next message in the main timeline still joins the run (the floor, the active-run join) instead of starting a second one. The asker follows the thread (`thread_follows`), so its replies count as unread for them; the answer's `agent_reply` names the thread, so the inbox and push notifications open it.
3. **One message stays as before.** A run whose only message was its answer never moves. One that opened a turn thread and posted nothing under it goes back to the main timeline at a terminal end (`closeEmptyTurnThread`), so Continuar, a retry or a hand-on from it are placed as they always were.
4. **Live rows follow.** Moving a turn sends `agent.idle` in the main timeline and `agent.thinking` in the thread (as `moveRun` does) and tells the executor holding the run (`run-work:{runId}`, read by `adoptWork`). The apps show "Ada está respondendo na thread" under the line (`ThreadReplyingLine` / `ThreadReplyingLink`) until the thread's own line ("1 resposta") takes its place (`repliesUnder` / `replyingUnder`).
5. **Posts by choice are unaffected.** `post_message` to another channel posts at its top level as before. A run under its own line was asked in a main timeline, so `move_here` still takes it elsewhere, and `moveRun` clears `reply_in_thread`.

## Addendum (2026-12-02): a card in the thread follows the people it waits on

A question or approval a run asks in a thread under an agent's message waited on a person who didn't follow that thread. Now the people a card waits on follow its thread (`followThread`), as the asker does here, and an explicit mute stays.

## Addendum (2026-12-02): calmer threads, inline by default

Channels now reply inline by default (`channels.reply_in_threads` defaults to `false`, maintained via `EXTRA_COLUMNS` in `packages/db/src/client.ts`):

1. **Inline by default.** Every channel starts with `reply_in_threads = false`. A channel that wants every answer in a thread turns the switch on. With it off, a one-message answer lands in the channel, and so does the answer to a follow-up from the same person to the agent that just answered (its run starts on that message, in the main timeline).
2. **A thread only for a turn with steps.** A turn opens its thread under its first line only when it has more than one step: a second message from the executor, or work still going `TURN_THREAD_AFTER_MS` (30 s) after the `say_now` line. A `say_now` line stays in the main timeline (`saidNow.main = true`, `Transcript.turnLine`), and an in-process timer set when it goes out calls `openTurnThreadAfterWork`, which moves the run, moves its live row and tells the executor (`run.moved`). A timer lost to a restart only delays the move to the second message. `openTurnThread` returns `true` when the run already answers under that message, so the timer and the second message may race.
3. **A turn's thread closes itself.** A run that answered in a thread of its own (`reply_in_thread`: under its first line here, or under the message that asked it in a channel that replies in threads) and ends `done` closes that thread when nothing there waits: no other run queued, at work or waiting, no open question, no pending approval, no open request to another agent, and no return (`follow_up`) still to come (`closeDoneTurnThread`, from the executor's `finished`).
   - **TALOS (`doug-0018`) guard**: Threads held by a task (`issues.thread_root_id`) are explicitly excluded from `closeDoneTurnThread` so task-linked threads stay open until closed manually or with the task.
   - The row says `closed` with `closed_by` null, and `thread.updated` tells the apps. A person's reply reopens it as before, and so does an agent's reply in a thread that closed by itself. A thread a person started with "Responder" is never closed this way: runs there answer in it without `reply_in_thread`. A failed or stopped run leaves its thread open, since a retry or Continuar may follow.
4. **The apps.** On the web a thread that closed by itself keeps its first message in the channel, with the existing "Thread fechada" line under it in place of its replies' line (`ClosedThreadLine` with `under`, `closedByItself` in `@talos/client/lib/threads`); one a person closed still becomes that line alone. The phone already keeps the root and marks its thread link closed.

## Consequences

- Short answers stay readable inline in channels without creating single-message threads.
- Long multi-step or >30s runs move cleanly under their first message and automatically tidy up when done unless something waits or a TALOS task holds the thread.
- No numbered Drizzle migration: columns are maintained in `EXTRA_COLUMNS` (`packages/db/src/client.ts`).
