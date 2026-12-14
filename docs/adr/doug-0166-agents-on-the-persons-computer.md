# doug-0166: Agents run the person's own scripts on the person's own computer

Status: accepted (2026-12-09). This instance's own; builds on ADR 0175 (the right hand's seats), doug-0160 (an agent
on a person's computer) and doug-0162 (built-in knowledge).

## Context

People who connect their own PC often already have scripts there that do the work: a Python search that watches
competitors, a report, a conversion. They ask the Doug to "run my scripts on my PC every day". Before this decision:

- The Doug's prompt knew only the workspace's own computer. With none, it read "You have no computer here: hand that
  work to an agent", although its tools can reach the person's PC by naming it in `computer`.
- `propose_agent` had no way to put the new agent on that PC. The agent landed there only when the person had a
  Claude or Codex sign-in on it to suggest as its AI, otherwise on the workspace's computer, where the scripts aren't.
  And the Doug's own routines have no computer on a person's PC (ADR 0175 §7), so daily work there needs an agent
  that lives on it.
- Nothing told an agent to prefer the person's script over doing the work again with the browser and the AI, which is
  slower, costs more and drifts from what the person built.
- `start_task` (long work in the background) had no folder: a long scrape couldn't run from the script's own folder
  with its own virtual environment.

## Decision

1. **The Doug knows the person's own computers.** In a person's private conversation, `rightHandPrompt` lists the
   computers they connected themselves (`ownComputersLine`): do work there yourself with the tools' `computer`, find
   the scripts before asking, run what exists instead of redoing it, and give repeating work to an agent that lives
   there.
2. **A proposed agent can live on the asker's computer.** `propose_agent` takes `computer`, the name of a computer the
   person who asked connected themselves (`computerNamed`), kept on the draft as `AgentDraft.computer`. Only who
   connected it gives it, like a mailbox: on "Criar" by them the agent's computer is set (`setAgentComputerTarget`)
   and its suggested AI is an account signed in on that computer or the workspace's model, never one on another
   machine. The card shows it as a line ("Trabalha em …", `ProposalLine` kind `computer`), and `applied.machineIds`
   says whether it was given.
3. **Built-in knowledge `local-scripts`** (`packages/engine/src/default-knowledge/local-scripts.ts`): find, understand,
   run in place with the folder's own environment, deliver, remember how; never copy the scripts into a skill or redo
   them with AI. Web scraping's first rung names it.
4. **`start_task` takes `cwd`**, inside the agent's folder or an absolute folder its owner allowed. The runner already
   resolved and checked it (`task.start`'s `cwd`), so no protocol change.

## Consequences

- "Roda meus scripts no meu PC todo dia" becomes, with no question to the person: the Doug finds and runs them once in
  their conversation, then proposes an agent on that PC with the routine; one tap creates it.
- On Linux the runner's box still hides folders not shown to it: `request_folder_access` there still points to
  `talos-runner box allow`. Granting a folder from the app on a boxed computer is the next step, a runner change.
- The review path ("Editar antes", the create-agent screen) does not carry the computer yet; the one-tap path does.
