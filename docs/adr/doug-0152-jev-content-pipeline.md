# doug-0152: A content block's next step, decided by Jev and done in one press

Status: accepted, 2026-12-08. This instance's own. Builds on ADR 0113 (live blocks), docs/adr/doug-0138-chess-creative-studio-blocks.md
(the studio parts), ADR 9001 (the approval portal, Gestão) and docs/adr/doug-0104-portal-agent-queue.md (a card's
agent starts producing).

## Context

The studio agents show their work as live blocks: a carousel's slides and caption, a reel's script, art variants to
review, a week's grid. A person approves one with a button ("Aprovar e mandar pra Rosa") and then the work stalls on
questions: which client, which week, who produces it, is there a card already. The agent asks in chat, the person
answers in chat, and a second card for the same post is a common result. Everything those questions need is already
on the server: the block's content, the workspace's agents, the clients and weeks in Gestão, the cards, the files of
the conversation.

## Decision

**The pure part is shared.** `packages/ui/src/blocks/pipeline.ts` (`@talos/ui/blocks/pipeline`, re-exported by
`blocks/spec`) reads what a block holds (`classifyContentBlock`: carousel, image, story, reel, ad, ideas, schedule,
channel draft, or nothing to produce), where its work starts (`ideation`, `copy`, `production`, `review`, `portal`),
the card a block becomes (`compileBlockForPortalCard`, from what the block shows now, its shared state applied), the
steps a panel draws (`buildPipelineSteps`) and the words, the same on the server, the web and the phone.

**The server decides the next step.** `orchestrateBlockNextStep` in `packages/engine/src/content-pipeline.ts` loads
the block for the person (they must see its conversation), the agents they may talk to (`canTalkTo`, never the right
hand), and, where the portal is this workspace's (`portalHere`), the clients, their `plan` lists only (never
materials, never finance: `withoutFinance` for everyone but administrators), the open cards and the conversation's
Drive files the person reads. It finds the card the work already has: the block's own, one another block of the same
conversation or thread was tied to (so art made after a copy's approval lands on that copy's card), the card of the
task whose conversation this is, or an open card of the client with nearly the same title.

Rules give a baseline first (`resolveStructuralNextStep`): finished art goes on its card or to the client, approved
copy becomes a card with its producer (matched by house template, then by the words of an agent's handle, role and
line, never the block's own author while another fits), a grid or chosen ideas become one card per post. Then Jev is
asked one judgment, `content_next_step` (`CONTENT_PIPELINE_JUDGE_KIND`): whether the work is ready, the next action,
and, when there is a choice, the producer, the client and the week, each as a fixed list. Its picks are taken only
from what is really there, and hard rules win over any answer (`enforce`): no Gestão step where the portal is off or
the person lacks `assign_work`, no attaching to a card that isn't there, no hand-off without an agent, never "revise"
for work a person approved. When Jev doesn't answer within 2.5 s the rules' answer stands (`source: "rules"`). A
decision is kept two minutes per block state, so opening the panel again asks nothing.

**Approving and doing are separate presses.** `approveBlockPipeline` keeps who approved and when, and marks the block
as waiting on its next step (`awaitingNextStep`). `executeBlockPipeline` does the step the person confirmed in the
panel: `handoff_and_card` (a card on the client's week with the producer first, its task, the agent started as a
person's assignment would), `create_card_only`, `attach_to_card` (files merged onto the card, optionally sent to the
client), `send_to_client_portal`, `handoff_agent_only` (a message in the conversation mentioning the agent, with the
copy and art direction) and `batch_schedule_cards`. Every pick is checked again: the agent the person may talk to, a
client and plan list they see, each file they read, real days.

**The state is the server's own.** What happened is kept in the block's shared state under `_pipeline`
(`PIPELINE_STATE`): written only through `writeBlockPipeline`, `claimPipelineExecution`, `finishPipelineExecution`
and `releasePipelineExecution` in `packages/engine/src/block-state.ts`, refused from any person's write like `_acted`.
It is compact (ids, names, the last 12 steps), never the options: those come with each plan.

**Once per press.** Each execution carries the app's `clientRequestId`. On the block's locked row the server answers a
request done before with what it did (`deduplicated: true`), refuses another request still running (`409
pipeline.busy`, unless it held the block past five minutes) and gives the block back when a step fails, so the same
press can try again. A batch that made some cards keeps them rather than fail and make them twice.

**Agents read it.** `blockStateText` leaves `_pipeline` out of the values and adds one trusted line: the stage,
whether it was approved, `awaiting_next_step_panel`, the card, client, week, task, producer and client post. The
studio playbooks and the block manual tell agents to let the person confirm in the panel and to put finished work on
the named card instead of asking again or making a second card.

Routes: `POST /api/app/organizations/{orgId}/blocks/{artifactId}/pipeline/plan`, `…/approve` and `…/execute`
(`apps/server/src/routes/app/block-pipeline.ts`).

## Consequences

- An approval leads to its card, its producer and its files in one press, and the agents stop asking what the panel
  already knows.
- The panel works without Jev: the rules alone give a sensible step, and the response says who decided.
- Nothing reaches a client's finance or another client's list through this path, and a hand-off reaches only an agent
  the person could have talked to.
- The block's state carries a little more (`_pipeline`), within `BLOCK_STATE_BYTES`.
- The decision cache is per process: two replicas may each ask Jev once for the same block.
