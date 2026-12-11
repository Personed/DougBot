# doug-0162: An agent is born with its goal

Status: accepted (2026-12-08). This instance's own; extends doug-0042 (the goal of the work), ADR 0081 (agent
proposals) and doug-0030 (the Doug team's interview).

## Context

A run already writes down its goal and how it would know it is done (`set_goal`, doug-0042), and the turn-end judge
holds the reply to those checks. The agent itself has no such thing: it is born from free text (`instructions`), so
each run guesses again what "done" means for its job, and an agent that books customers says "pronto" after the email
went out, with nothing saved in the booking system and no confirmation sent.

Writing on how to automate work (an end and a process kept apart, the judgment a person would apply, the checks that
say it is done) asks the person to think like someone who automates. TALOS's promise is the opposite: any person,
technical or not, gets the result, and the thinking is the Doug's. So the structure is the Doug's to infer and never
the person's to fill.

## Decision

1. **The agent keeps a goal.** `agents.goal` (jsonb, made by `EXTRA_COLUMNS`): `{ goal, doneWhen }`, the same shape and
   limits as a run's (`RunGoal`, `goalOf`: one line, one to three checks on the result, never the steps). Null for an
   agent made before, by hand, or from a gallery template.
2. **The proposer infers it; the person is asked nothing.** `propose_agent` and `propose_team` require `goal` and
   `done_when` for every agent (`AGENT_GOAL_PROPERTIES`), each described as inferred from what the person already
   said, never a question to them. The Doug's interviews keep their three questions; they say the goal comes from
   the answers. A draft whose goal reads empty goes back to the proposer (`checkAgentDraft`), never to the person.
3. **No screen changes.** The card, the review and the agent's page show nothing new. The goal travels on the card's
   draft and is written on the agent when it is created: in one click (`createProposedAgent`), from the review screen
   (`createAgentFromProposal`, which has no field for it), or with the team (`createTeam`).
4. **The agent reads it in every run.** `# Your goal` right after its instructions (`agentGoalBlock` in `context.ts`),
   kept by a CLI session among the sections that always stay (`FIRST` in `cli-session/lean.ts`). It tells the agent to
   start a run of its job with `set_goal` carrying these checks, fitted to the request; a person who asks for something
   else comes first. The turn-end judge then holds the reply to them through the run's own goal (doug-0042), so it
   reads no agent-wide checks itself: a quick question to the agent is never judged against its whole job.

## What stays out

- **The right hand** has its own prompt and no goal of this kind.
- **Copies in other workspaces** (doug-0013) don't sync it: a goal is a workspace's business, not the craft.
- **Asking the person to confirm a plan** before a first routine, or any new field to fill: they would cost the
  person a step, which this decision exists to avoid.
- **Existing agents** keep none until a later change proposes one (`propose_instruction_change` could carry it).
