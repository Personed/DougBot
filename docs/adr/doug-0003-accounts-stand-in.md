# doug-0003: a person's second account thinks while the first is at its limit, and Gemini lists what its accounts offer

Status: accepted. This instance's own. Extends ADR 0041 (accounts per agent), ADR 0059 (AI accounts belong to
people) and ADR 0143 (Gemini plans through Google's Antigravity CLI).

## Context

An agent thinks with one account of its owner's plan on its computer (`agents.brain_account_id`). At that plan's
limit the run waits for the reset, or goes to an API key where one may think for it. A person with two accounts of
the same plan on the same computer (two Google AI Pro subscriptions, say) had to move agents between them by hand to
use the second one's quota.

Two things about Gemini made its plans hard to use here:

- The model picker listed what `agy models` said on the computer. The Antigravity CLI has no sign-in of its own
  there (ADR 0143 §3: always an account), and signed out it lists nothing, so the picker always showed the
  hand-copied `ANTIGRAVITY_MODELS`, which had only Gemini 4 Argon and Gemini 3.8 Flash, whatever the account's plan.
- Google's list moved: Gemini 4 Carbon (2026-11-10) and Gemini 4 Hydrogen (2026-11-12, with an Extra High level,
  `xhigh` in a slug) joined Argon (antigravity.google/docs/models, read 2026-11-14).

## Decision

1. **Stand-in accounts**, off unless the server sets `AI_ACCOUNT_STAND_IN` (`enableAccountStandIns`). While the
   agent's own account is at its plan's limit (this process's cache or the stored reading, `planLimitNow`),
   `brainAccountFor` answers with another account instead (`standInAccount`): signed in, on the same computer, of
   the same CLI and `provider` (so the same models), made by the same person and serving the same audience
   (`serves`), with room, the oldest first. It carries `standsInFor`. Every caller of `brainAccountFor` follows:
   the turn, the status pages, tasks. The agent's setting never changes, and it is asked on every turn, so its own
   account thinks again as soon as its limit resets. With every account full, the run waits on its own account, as
   before.
2. **A turn the plan refuses mid-run** (`plan_limit`, the account's own, never one model's) goes again at once on
   the stand-in (`standIn` in `executor.ts`): no wait, no note in the conversation, a `context` step
   (`accountStandIn`). A turn cut after it worked is told what it already did (`interruptedTurnPrompt`), as after a
   wait. The session id stays: the runner resumes a session only on the account it ran on, and starts it with the
   conversation otherwise.
3. **Not** for a mission's session (it stays where its work is), nor on a computer where each agent is its own OS
   user (`executors.mode: "system"`): there the computer tells each agent's worker the one account it thinks with.
   A signed-out account is never stood in for: signing in fixes that, not another plan.
4. **Gemini's models are the accounts' own.** The runner keeps what each signed-in Gemini account's status look
   (`agy models`, already run) listed (`AccountManager.agyModels`: each model once, the account that lists most
   first) and reports it as `hello.executors.antigravity.models` where the CLI listed none itself
   (`withAccountModels`); a list that changed goes out as `executors.changed`. No protocol change: the field
   existed. The fallback list (`ANTIGRAVITY_MODELS`) has Hydrogen (four levels), Argon and Carbon (three) and 3.8
   Flash; a slug ending in `-xhigh` names its level like the others (`antigravityBaseModel`, no `--effort` beside
   it).

## Consequences

- With two accounts of a plan, an agent keeps answering through the first one's limit, and usage is recorded on
  the account that thought (`usage_records.brain_account_id`).
- The picker's list is the union of the computer's Gemini accounts: a model there may be another account's plan's
  (Argon on a paid plan, Carbon on Ultra), and a turn on an account without it is refused by Google in its words.
- Google's FAQ says "automating account rotation" on consumer plans can end in suspension (ADR 0143, Context). That
  is why this is the operator's switch and off by default; Gemini Enterprise seats and API keys carry no such rule.

## Not done

- A switch per workspace or per agent, and a line under the reply saying which account answered.
- Waking runs already parked on the first account when a second one is added later: they go on at the reset, and
  new runs use the stand-in.
- Per-account model lists in the picker.

## Addendum 2026-11-14: backup accounts at 90%, in an order each person sets, of any brain

Agents stopped with a full account while the owner's other accounts had room: a stand-in came only at the plan's very
limit, only from the same CLI, and only with the server's switch, which stayed off. Long work had already paused at 95%
(ADR 0118) by then, so the second account was never reached.

1. **90%.** An account hands over from 90% of any window (`STAND_IN_AT`, the red of its bar, `PLAN_CRITICAL`) as well as
   at its limit (`handsOver`). `standInAccount` (same CLI, the server's switch) takes the first other account under 90%;
   with none and its own at its very limit, the first that still has any room, as before.
2. **The person's order** (`machine_accounts.stand_in_rank`, set by `PUT …/ai-accounts/stand-in-order`,
   `setStandInOrder`; only the accounts the caller connected; audited as `account.stand_in_order`). After the step
   above, `chainStandIn` (in `resolveBrain`) gives the turn to the first account of the order of the agent's own
   account's owner that is signed in on the same computer and under 90%, **of any brain**: the run's brain becomes that
   one's (`recordRunBrain`) and starts a session there with the conversation, as on a spill. In another brain's place
   ChatGPT runs GPT-6.1 Sol and Gemini runs Gemini 4 Hydrogen (`STAND_IN_MODELS`); in its own, the agent's model. The
   order is its owner's explicit choice, so it needs no server switch. Never for a mission's session, the right hand, a
   signed-out account, or where each agent is its own OS user.
3. **A run that parks** on a plan limit or the long-work pause while the order has an account with room goes on there in
   30 s, quietly (no note), instead of waiting for the reset; the runs behind it in its line follow.
4. With every account in the order past 90%, the agent's own account goes on to its limit, and then its API key where
   it has one and its fallback is on (ADR 0032), as before. The person sees and edits the order in Configurações › IA e
   uso › Contas reserva (`StandInOrderCard`).

The Google caution above stands for personal Gemini plans: an order is a person's choice for their own accounts.

## Addendum 2026-11-15: the right hand follows the order too

The right hand answers in groups, which it joins as any agent, and there thinks with the workspace's
account, not a person's. Left out of the order, it stopped at that account's limit with "o plano chegou ao limite" while
its owner's next account had room. Now the order covers it as any agent (`resolveBrain`, the status `agentAiState`, the
parked run's hand-over and the turn cut mid-work, which takes the next account of the same brain at once, `useStandInAccount`),
with one rule more: only an account that serves everyone, or the person it thinks for, stands in (`chainStandIn`'s
`answers`), so a plan kept to its owner never answers someone else through it.

## Addendum 2026-11-17: only a brain that locks stands in for the right hand

The right hand's turns are locked to our server's tools (ADR 0137 §4), and the runner stops one whose CLI offers tools
of its own (`tools_not_locked`). The Antigravity CLI from 1.5.9 lists all of its own tools in a locked turn whatever its
agent's `tools: []` says. On 2026-11-17 the right hand's Claude account passed 90%, its owner's order had Gemini next,
and every one of its turns stopped with "não ficou só nas ferramentas do TALOS" while the account after it had room.

- `chainStandIn` with `answers` (the right hand) skips the brains in `RIGHT_HAND_UNLOCKED` (Antigravity) and any brain
  whose CLI broke the lock on that computer in the last `UNLOCKED_MS` (6 hours, `noteUnlocked`, kept per process). Any
  other agent keeps its owner's order as it is.
- A right hand's turn stopped that way before it did anything goes on in the same run with the brain `resolveBrain`
  picks again (`useLockedStandIn`, once a run, `Transcript.lockedStandIn`), so a CLI that breaks the lock after an update
  costs one stopped turn, unseen, never a "Parei antes de responder". The person's own chosen brain is not replaced: its
  DM still says why it can't answer.

## Addendum 2026-11-20: one order with the official's next account at a limit

The official release brought its own answer to the same problem (ADR 0041 §6, `nextAccountPlan`, migration
0288_next_account_order): at a plan's limit a run goes on with the next Claude Code or ChatGPT account of the workspace's
order, in a fresh session told what the run already ran (`Transcript.accountMove`), with one line in the conversation
("A conta X chegou ao limite. Sigo na conta Y."), "Só esta conta" per agent (`agents.brain_account_pinned`), the owner's
accounts first and then those that serve everyone, long work moving under the pause line and never into a lent plan's
paid extra usage, and a wait for the first reset with the count when every account is limited. Two lists and two paths
would have fought, so they are one:

1. **One order per person.** `machine_accounts.use_order` replaces `stand_in_rank` (the old places move over once at
   boot, `EXTRA_COLUMNS`). Each person sets the places of their own accounts, of any brain, in Configurações › IA e uso
   (`StandInOrderCard`, `PUT …/ai-accounts/stand-in-order`). The official's list per computer and plan, with its routes
   to move anyone's account, is not brought: it would number the same column another way.
2. **Placed accounts first, at 90%, of any brain** (unchanged): `chainStandIn` in `resolveBrain`, the status and the
   parked run's hand-over read only placed accounts. **At the limit, the rest follow:** `nextAccountPlan` takes the
   owner's placed accounts of the same CLI first, then the unplaced ones, then those that serve everyone, as the
   official does.
3. **One path in the executor** (`moveToNextAccount`): a turn the plan refuses goes on there at once, a turn the plan
   cut after it worked too (`cut`, told what it already did by `interruptedTurnPrompt`, where the official waits), and
   long work at the pause line. Where `nextAccountPlan` finds none (Gemini, Grok, a coding plan, a login for one
   agent), the old sources answer: `standInAccount` behind `AI_ACCOUNT_STAND_IN`, then the same brain's next placed
   account (`chainStandIn`). `useStandInAccount` is gone.
4. **"Só esta conta"** holds every one of these for its agent: no stand-in at 90%, no move at the limit, no hand-over.
5. **What people see.** A move in the executor says its line once per run (the official's); a stand-in picked before the
   turn at 90% stays quiet, as before. The API never stands in for a computer brain any more (ADR 0032, addendum
   2026-11-15), so the step "then its API key" of the 2026-11-14 addendum is gone; WhatsApp's own answers still read the
   stored `brain_fallback` (`whatsapp/agent.ts`).
6. **The Doug's plans (the official's ADR 0137 amendment of 2026-11-15, brought on 2026-11-20).** Where the Doug thinks
   when nobody chose for a person is `servingPlans` (the workspace's own computer, then one online, then the person's
   own in their order of use, then room); while its plan can't think, another plan that serves the person on a
   computer online stands in (`rightHandStandIn`), with one line under the reply. That picks the computer and the
   account to start with; on that computer the order of use above goes on unchanged. The official's last step, the
   workspace's API key, is not brought: the API never stands in for a computer brain here, the Doug's included.

### Later the same day: the person never stays without an AI

The owner's decision: "a person can never be left without AI; the right thing is several fallbacks, and the person's
own fallbacks always come first". Item 6's "not the key" and item 5's WhatsApp line change to this:

7. **The Doug's order.** (a) Its plan (the person's own AI, else the workspace's, ADR 0137 §11); (b) at the limit the
   person's next account (`nextAccountPlan`, item 2), then another plan that serves the person on a computer online
   (`rightHandStandIn` over `servingPlans`, the person's own first in their `use_order`); (c) the workspace's API key,
   the one the API brain would pick (`modelReady` with `autoLine`'s order of the workspace's keys, or the key chosen for
   it), through the Model Gateway like any API turn (budget before, usage recorded with `org_id` and `agent_id`), also
   mid-turn when its CLI or computer fails (`rightHandKey` in the executor's `brainUnavailable`, not for a turn whose
   tools ran there nor for `tools_not_locked`); (d) only when none of these exists, its no-AI card, which now offers the
   cheapest way out first: OpenCode's free models (`cheapestWayOut`, "Use OpenCode for free", which opens Connect on
   OpenCode's page). Every stand-in keeps the one line under the reply ("Answered with …", with "Change",
   `postStandInLine`), once per conversation every 6 hours; the status reads `ready` with `standIn`, and "Your AI" names
   the key for a person a plan kept to its owner doesn't serve. A mission's turn keeps its session's computer: only the
   key may take it over.
8. **WhatsApp's order** (docs/adr/doug-0002-whatsapp-agent.md, doug-0004-whatsapp-bridge.md, `thinkOnce` in
   `whatsapp/agent.ts`): (a) the agent's brain, or the number's; (b) the stand-in accounts of the person whose AI it
   thinks with (the owner of its account, else the agent's owner) in their one order (`whatsappStandIns`: `use_order`,
   then age; a plan `brain.route` reaches, with room, on a computer that takes it now, that may think for this agent);
   (c) the workspace's API key through the Model Gateway (`onTheKey`: the agent's model where a key serves it, else
   Automático's middle model on the key the API brain would pick); (d) nothing: it says nothing on WhatsApp and the
   conversation goes to its people with why (`handOver`, as before). The stored `brain_fallback`, out of the screens
   since this addendum's item 5, is no longer read here: no switch nobody sees decides it. Its own plan's account busy
   still waits and tries again: it is there, just taken for a moment.
9. **After the key, the house AI** (docs/adr/doug-0047-house-ai.md): where the workspace turned it on and pays for it,
   DeepSeek on the server's key, paid in credits by the token, is the last step of both orders: after the workspace's
   key, before the Doug's no-AI card and before WhatsApp hands the conversation over.


## Addendum 2026-11-27: an alert when an account at its limit stops agents

The owner's ask: when an agent's account goes quiet because its AI hit the limit, the person must see it on screen and
be led to one of two fixes: another AI, or a backup account. Until now a run waited on the limit with one note in its
conversation, and nothing outside that conversation said the account had stopped the agents on it.

1. **An episode per limit.** `ai_limit_alerts` (made by `EXTRA_COLUMNS`) keeps one row per account and limit: opened
   when a run parks on the account's own limit with nothing to stand in (`waitForUsage` in the executor: `plan_limit`,
   not a model's own limit, not a pause, no `chainStandIn` hand-over), or when a reading of the account says it is
   limited (`reviewAiLimitReadings` after `syncMachineAccounts`) and agents are set on it. It holds until its reset
   (`until`), or `UNKNOWN_LIMIT_MS` after it was last seen when the plan didn't say; it ends earlier when a turn on the
   account goes through (`clearAiLimit`) or a reading newer than its last sighting has room. All in
   `packages/engine/src/ai-limits.ts`.
2. **Who sees it.** The account's owner, and the administrators for an account that serves everyone; only the owner is
   offered the backup, since the stand-in order is theirs. `GET …/ai-limits` lists the live episodes with the agents
   they stop (the ones set on the account, plus any whose run waited on it). An episode a stand-in already covers
   (`standInAccount` or `chainStandIn` with room, the episode fed to their cache so another replica reads the same) and
   one that stops nobody list nothing. The user event `ai.limit` and every accounts change refetch it.
3. **The two ways out.** "Trocar a IA" opens the agent's change (one agent) or the Painel de IA (several). The backup is
   one click when the owner already has another active account on that computer with room and out of their order
   ("Usar … como backup", `POST …/ai-limits/{accountId}/backup`, `chooseBackup`: appended to the order, the runs
   parked on the limit woken at once to go on there); otherwise "Adicionar conta de backup" opens Connect an AI, and
   once the new account is in, the alert offers it in one click. None in system mode, where stand-ins don't apply.
4. **One notice per episode.** `ai_limit` in the inbox and on the devices (push words in every language), at most once
   per episode and not again within an hour of the account's last one; done when the episode ends. Closing the alert
   hides that episode only, on that device.
5. **Where it shows.** The web's work area, beside the offline-computer notices, in both shapes; the phone's Conversas,
   under the greeting with the other notices.

Not done: an agent pinned to its own account ("Só esta conta") counts as stopped even when the owner's order would
cover the others; the alert says the account, and the agent's own page says it waits for that account.

## Addendum 2026-11-28: one way out from where the person notices it, and which account it is

The owner's ask: when an agent's AI runs out it must be obvious how to switch, from where the person sees it, and with
several accounts of one maker each must say which account it is. Until now the agent's note in its conversation had no
way out for a plan's limit ("which only time ends"), "Trocar a IA" kept offering the account at its limit (the rule
never moved the agent by itself), and two "Claude Max" read alike on the Painel de IA, the usage rows and the pickers.

1. **"Trocar a IA" moves a stuck agent.** `intentChoices` (`packages/client/src/lib/ai-panel.ts`) leaves out where the
   agent thinks now once that account is at its limit (`limitedHere`), like any other account at its limit: each intent
   goes to another account or key with room, plans first, the most room first, the second Claude account of the same
   person included. The sheet says the account ran out, names each option's account by who it is (`movesAccount`), hides
   Automático there (it stays on that account) and offers "Conectar outra conta". Changing the AI already wakes what
   waited on the old one (`wakeAgentsBrainWaits` in `setAgentBrain`), so the agent goes on at once; the toast says so.
2. **From where it is noticed.** The agent's wait note in the conversation offers "Trocar a IA" (`usageWaitFix` →
   `changeAi` on every plan-limit note, for the agent's owner and administrators), opened over the conversation on the
   web and as the phone's sheet. The alert at the top opens one agent's change in place; several go to the Painel de IA.
3. **Which account.** One rule in `packages/client/src/lib/ai-accounts.ts`: `accountLogin` (the viewer's own by its
   email, else a key's end; the server sends neither for someone else's) and `accountWho` (else whose it is). It leads
   every account line: Contas de IA's rows (the email and, with several computers, the computer, on the closed row),
   the Painel de IA's cards on the phone, the account choice under an agent (`withLogin` in `accountAbout`), the model
   picker's accounts (`PickerAccount.who`), the backup order and the sheet's options.
4. **Codex says its account.** `codex login status` names none, so the runner reads the email and ChatGPT plan from the
   claims of the `id_token` in the account's `auth.json` (`codexIdentity` in `apps/server/runner/accounts.ts`), only
   those two words, never the token; they travel in the account report's existing `email` and `plan` (no protocol
   change). An account that never said who it was and now does learned its identity: `settleAccount` doesn't take that
   for a sign-in as another account, so logins made before keep their agents.

5. **All of them at once: "Sem cota agora".** At the top of the Painel de IA (web and phone), while an agent the viewer
   may change (`mayPickModel`, never the right hand) is stopped at a limit: out of office or waiting on its plan or
   budget (`…/agent-status`), or stopped on an account at its limit (`…/ai-limits`). They are listed with the account
   that ran out and when it comes back, all picked, with one place with room to move them to: an account or a
   computer's own sign-in not at its limit, plans first, those on the computer the agents think on first, then the
   emptiest, and the workspace's key on Automático last (never as the way out of a spent budget, which is the agent's
   own on any key). The rule is `packages/client/src/lib/no-quota.ts` (`stuckAgents`, `quotaTargets`, `targetHelps`,
   `movers`). "Trocar N agentes" goes through "Usar em outros agentes" (`applySetup`, its preview first), so each agent
   is decided by its own rules and says under its name what it would do or why it can't; one that would keep its own
   account at its limit is left out. No new endpoint, column or setting. There is no undo: putting them back would put
   them on the account at its limit, and going back when it renews is the backup order's job (above).

Not done: the alert's title still names the account by its label and plan, not its email; the DM header's picker shows
the account's email in its account choice but doesn't open on another account by itself when this one is at its limit.

## Addendum 2026-11-29: cross-brain provider failover and temporary failure cooldown

See `docs/adr/doug-0094-turn-failover-and-recovery.md`. Account stand-in in `use_order` now also covers eligible
provider failures (authentication refusal, 5xx/overloaded, network drop, timeout, CLI crash, and single zero-step empty
turns) both before and after tools ran, allowing cross-brain failover while respecting `brain_account_pinned`, `serves`,
and an in-memory 10-minute cooldown (exponential backoff 5–60 min on auth refusals) cleared on the next success. Regular
plan agents still never fall over silently to paid API keys, and on the Doug a workspace-key refusal (`keyStandInRefused`)
no longer blocks `house-ai`.

## Addendum 2026-12-03: a level of effort for each backup account

The owner's ask: an agent on GPT-6.1 Sol at extra high doesn't mean its backup Opus should think at extra high too.

1. **Each account of the order keeps its level** (`machine_accounts.stand_in_effort`, made by `EXTRA_COLUMNS`; null is
   automatic). It is its owner's, set with the order (`efforts` in `PUT …/ai-accounts/stand-in-order`; an account left
   out keeps its own, one out of the order loses it), and only its owner reads it.
2. **Only levels its AI takes** (`standInEfforts` in `@talos/providers/plans`): Claude Code low to max; ChatGPT and
   Grok low, medium and high (their runner sends anything above as high); Gemini low to extra high, as the name of the
   model at that level (`geminiAtEffort`), since its CLI reads the level there; Cursor and OpenCode none, so no choice.
3. **The level rides on the account** (`BrainAccount.standInEffort`), set only where an account stands in:
   `standInAccount`, `chainStandIn` (before the turn, in the middle of it, a parked run's resume), `nextAccountPlan` and
   `movedAccountPlan`, the right hand's other plan (`rightHandStandIn`) and WhatsApp's `whatsappStandIns` (`brain.route`
   knows up to high). `turnLevel` reads it as the turn goes out, in place of the plan's effort, so the agent's own
   level is back the moment its own account thinks again. `brainAccountFor`'s own account never carries one, and
   neither does the run's return to it (`nextAccountPlan`'s `own`).
4. **Automatic is what it was:** the same AI keeps the agent's level, another runs its default. The one path that
   differed, a turn moved to another brain midway, carried the first brain's level (and, with no model of its own, its
   model) along; it no longer does.
5. **Apps.** A select on each row of Contas reserva on the web; on the phone its own screen, Contas reserva, from the AI
   accounts. With an older server, which sends no `standInEffort`, the choice doesn't show.

Not done: a model per backup account. What each AI runs when it stands in for another stays `STAND_IN_MODELS`.

## Addendum 2026-12-05: Gemini thinks for the right hand again

The right hand on a Gemini plan never answered: on Windows its turn died before the CLI started (`ENAMETOOLONG`,
`uv_spawn`), and everywhere else the runner stopped it at `init` (`tools_not_locked`). Every other agent on the same
plan answered, because their turns go over ACP and the right hand's over `agy -p`.

- The prompt left the command line. A new chat's prompt carries the whole context (the right hand's is about 80,000
  characters, past Windows' 32,767 for one command line). `agy -p` now reads it on stdin as one stream-json message
  (`-p= --input-format stream-json`, `agyStdinPrompt`, CLI 1.1.15).
- The lock reads the agent, not the catalog. From 1.5.9 `init` lists the CLI's whole catalog (60 tools on 1.5.21) and
  names the agent the turn runs as (`init.agent`). Checked on 1.5.21: run as Lodi's agent (`tools: []`), the model had
  none of them and refused to read a file, run a command, list a folder or search the web; run without it, the same
  request read the file and ran the command. So `antigravityChatBreach` asks that `init.agent` be Lodi's and no
  longer reads its `tools`; an `init` that names no agent (an older CLI) is still held to our server's tools alone,
  and any step with a tool that isn't ours still kills the turn.
- `RIGHT_HAND_UNLOCKED` is empty: Gemini stands in for the right hand in its owner's order again. A computer whose
  runner predates this still stops such a turn; `noteUnlocked` keeps Gemini out there for `UNLOCKED_MS` and the run
  goes on with the next account, as the addendum of 2026-11-17 set.

## Addendum 2026-12-11: an account stuck at its limit has a way out

A Gemini account was read once at its limit and then stayed "No limite" for good: its agents stopped, and signing in
to it again changed nothing. Four things held it there.

- **A sign-in asks again.** Signing in to an account (again), or a new sign-in that turns out to be an account its
  owner already has signed in here (refused as a duplicate, as before), now drops what held it back: this process's
  cached limit and failure hold (`forgetPlanLimit`, `clearProviderFailure`), the stored refusal (`limited`) and
  models' own limits, its open limit alert (`clearAiLimit`); the runs parked on it try again and its computer reads its
  usage at once (`signedInAgain` in `machine-accounts.ts`). A window full with a known reset stays: that is a reading.
  One still at its limit parks again.
- **"Verificar de novo".** The same, without signing in, for its owner (`POST …/ai-accounts/{accountId}/recheck`,
  `recheckAiAccount`). The apps offer it, and "Entrar de novo", on a signed-in account at its limit (`stuckAtLimit`,
  `offersSignInAgain` in `packages/client/src/lib/ai-accounts.ts`).
- **A limit nobody believes stops showing.** A reading still at its limit by `planState` that the engine no longer
  holds (`storedPlanLimit`: a refusal or a full window with no reset, past `UNKNOWN_LIMIT_MS`) loses what is no longer
  known on the minute's sweep (`withoutStaleLimit` in `recheckStuckPlans`), and what waited on it goes on. A runner
  that can't read a plan (`agy usage` failing) repeats the last reading it holds: a reading no newer than the one kept
  changes nothing (`readingNewer`), so it never puts back what the server dropped.
- **The computer's own Gemini sign-in is read.** The runner probes it like an account's, and opening an accounts
  screen asks for it (`refreshAiAccounts`).

## Addendum 2026-12-11: a run waits for the account that comes back first, under its own name

A run that moved from its Claude plan (back at 00:20) to an OpenCode Go reserve (back at 03:10) and found both at their
limit waited until 03:10, and the Doug said so: the move had noted Claude's limit again with no time, which erased its
known reset (`notePlanLimit`), a coding plan has no chain of its own (`nextAccountPlan` stops at once for a `provider`),
so the only time read was the reserve's, the run stayed moved to it, and Claude's renewal didn't wake it.

- **A known reset stays.** `notePlanLimit` (`brains/select.ts`) keeps a reset already seen and still ahead when a
  refusal says no time; `moveToNextAccount` passes the refusal's own time.
- **Every account of the run, each with its time.** When the run's account refuses, `waitForLimit` (`executor.ts`)
  reads the agent's own account, the reserves it moved through and the ones tried in this claim, across brains and
  coding plans (`accountReturns`, `firstReturn` in `spill.ts`), and waits for the earliest reset. The run leaves the
  reserve (unless only that computer may finish a cut turn), so it starts again on its own account.
- **Any of them wakes it.** The wait sits on the own account's line; the others' keys go in `waitingForBrain.wakeKeys`,
  which `wakePlanWaits` (`usage-pause.ts`) also matches, and `waitingForBrain.returnsFirst` names the account, its plan
  and its time, which is what the wait note says.
