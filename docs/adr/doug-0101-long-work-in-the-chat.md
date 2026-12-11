# ADR doug-0101: Long work conducts itself through the conversation

Date: 2026-11-30
Status: Accepted
Extends: ADR 0121 (`docs/adr/0121-long-work-takes-itself-home.md`), ADR doug-0018, ADR doug-0046, ADR doug-0066

## Context

Under ADR 0121, moving a long-running request out of the conversation's slot sets `agent_runs.thread_root_id = anchor.id` (`own_thread = true`) so people can continue asking the agent other things in the channel or DM while the long work runs.

However, routing human-facing interactions through `replyThreadOf(run)` sent approvals, `ask_user` questions, secret requests, connection requests, browser and desktop handoffs, usage-limit pauses, and interactive cards (`show_block`, polls, choice cards, design/video reviews, device waits) into `anchor.id` instead of the conversation where the user made the request (`home_thread_id`). Meanwhile, the UI displayed a framed `"Em segundo plano · next update"` progress card under the anchor and mirrored approvals beneath it. People had to jump between the main timeline, the anchor's thread panel, and the task page to respond to simple prompts, and often saw duplicate approval cards.

A user should not have to learn the concepts of "background work", "task", or "thread" to collaborate with an agent: the agent handles the work and anything needing human input appears directly where the conversation is happening.

## Decision

1. **Keep slot isolation, separate human routing.**
   - Long work keeps `agent_runs.thread_root_id = anchor.id` when started in a main timeline so concurrent messages remain unblocked and go to separate reply turns or `steer_work`.
   - Human-facing prompts, pause cards, pause leads, and interactive cards route to the work's origin conversation (`work.channelId` and `work.homeThreadId`) via `workHomeById`, `workHomePlace`, and `personCardPlace` (`packages/engine/src/works.ts`):
     - Tool approvals (`packages/engine/src/tools/gateway.ts`, `packages/engine/src/run-tools.ts`)
     - Pause cards (`ask_user`, `request_secret`, `openApprovalCard`, `postPauseCards`, `suspendRunForTool` calling `pauseWorkTimer`)
     - Bridged and model pause leads (`pauseLead` in `packages/engine/src/executor.ts`) and usage/limit pause notes (`postUsagePauseCard`, `joinUsageNote`, `waitForUsage`)
     - Consulted agents working on behalf of a long work (`consultationOrigin` and `cardPlace` in `packages/engine/src/consultations.ts`)
     - Browser/desktop handoffs (`packages/engine/src/browser/handoff.ts`), blocks/polls/choices (`packages/engine/src/blocks.ts`), video/design reviews (`packages/engine/src/video-reviews.ts`), device waits (`packages/engine/src/device-waits.ts`, `packages/engine/src/device-resolve.ts`), and uploads (`packages/engine/src/uploads.ts`).
   - Because `agent_questions` now record `threadId = work.homeThreadId`, normal message replies in the origin chat answer `ask_user` directly (`answered` CTE in `packages/engine/src/messages.ts`) and resume the paused work run.

2. **Quiet inline status line and optional discreet `#N` link.**
   - `@talos/client` (`workChatLine` in `packages/client/src/lib/long-work.ts`) provides a single-line representation with no `"Em segundo plano"` or `"próximo update"` text, showing the current active step (or concise waiting/completion state), an optional compact time indicator, expandable `Passos`, `Parar`, `Ver resultado`, and a discreet `#N` task link (`work.chat.*` keys across all 14 locales).
   - Web (`apps/web/src/components/BackgroundWork.tsx`, `.work-chat-line`) opens `#N` as `IssueDialog` in place over the chat (`useInPlace()`), never navigating away or opening the thread side panel. Mobile (`apps/mobile/src/features/chat/WorkLine.tsx`) opens `/issues/N`.
   - Legacy anchor threads that already received human replies (`replyCount > 0`) retain a discreet `"N respostas"` fallback link to open that thread.
   - Task cards (`IssueWorkBlock` on web, `IssueWorkLine` on mobile) use `"Ver no chat"` to navigate directly back to the origin conversation (`homeThreadId`).

3. **No duplicate approval cards.**
   - `workApproval` (`packages/client/src/lib/approval-card.ts`) accepts `excludeMessageIds`. Web (`ChannelPage.tsx`, `SeenMessagesContext`) and mobile (`ChatScreen.tsx`, `SeenMessagesContext`) supply the loaded message IDs of the open conversation so `WorkApproval` never mirrors an approval card already rendered in the chat, while still falling back cleanly for legacy pre-change approvals inside an anchor thread.

4. **Lightweight active strip above the composer.**
   - While long work is active or queued in the open conversation, web (`ActiveWorkStrip` in `.channel__composer`) and mobile (`ActiveWorkStrip` above `ChatComposer`) display a compact, single-line bar with the agent name, current progress/waiting status, quick jump on tap, discreet `#N`, `Parar`, and a `+N mais` toggle when multiple jobs run concurrently.

## Consequences

- Every user decision (approvals, questions, secrets, connections, handoffs, usage pauses) arrives and resolves directly in the origin conversation.
- Chat timelines stay visually calm: anchor messages carry a single quiet status line instead of a tall card, and running tasks remain one click away above the composer.
- Existing tests and helpers (`workLine`, `workCard`) for the Task screen and Task Manager continue working unchanged alongside `workChatLine`.

## Verification

- Engine tests (`packages/engine/test/works.test.ts`, `move-replies.test.ts`, `engine-brains.test.ts`, `long-work-pause.test.ts`) and server tests (`apps/server/test/long-work.test.ts`) verify questions, approvals, pause leads, secret requests, consulted-agent prompts, and `cardPlace`/`personCardPlace` land in the origin conversation and resume cleanly.
- Client (`packages/client/test/approval-card.test.ts`, `reply-details.test.ts`), i18n, Web (`apps/web/test/work-line.test.tsx`, `reply-look.test.tsx`), and Mobile (`apps/mobile/test/features/long-work.test.ts`, `work-details.test.ts`) tests cover `workChatLine`, `excludeMessageIds` deduplication, `IssueDialog` in-place opening, and `ActiveWorkStrip`.
