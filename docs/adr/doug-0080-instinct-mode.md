# doug-0080: Instinct mode, agents that solve instead of asking leave

Status: accepted, 2026-11-27. This instance's own.

## Context

People compare TALOS with assistants that "just do it": asked for a 30-second radio spot, one made the voice with its
own AI voice, found free music, measured the length, sent two versions to listen to and said plainly "I didn't listen
to it, I only measured it". It never asked for a tool, a connection or leave. Our agents often end a turn on "want me
to…?", "posso seguir?", "planilha ou CSV?", or on asking the person to connect an app or download a file for them,
while their means (the browser, the web, code on their computer) could have done it.

The gateway is not the cause. At the default approvals level (`risky`, ADR 0173) cards come up only for merge, deploy,
rollback, sends, deletes, payments and what an admin marked. The asking is in words, and the turn-end controller
(ADR 0097) took a reply that ends asking as a question to wait on (ADR 0131 §1), whatever it asked.

Studies of such assistants also list their incidents: an email sent without approval, instructions in an inbox
obeyed, a password reset to finish a purchase. Total autonomy is not what we copy.

## Decision

**One switch per workspace, on by default.** `organization_settings.instinct_mode` (`EXTRA_COLUMNS`), read on every run
(`instinctModeOf`), so turning it off or on takes effect on the next run with no restart and nothing lost. Owners and
administrators change it (`administrator`, as the approvals level), in Configurações › Geral (`InstinctModeCard`), at
`GET`/`PUT …/organizations/{orgId}/instinct`; recorded as `organization.instinct_mode`. An agent set to always ask keeps
asking: instinct mode never overrides that choice.

**What every agent reads.** `instinctBlock` in "# How to reply" (`buildRunContext`), for an agent with tools whose level
isn't `always`: start when the request is clear; settle what can be undone yourself and say what you assumed; do it
with what you have, a connection or an access only when no way you have gets there; a matter of taste becomes two
versions, not a question; a standing rule the person gave ("buy it if the price is the same as last time") is their
answer; truth with its label ("confirmed in…", "I didn't confirm", "it didn't open", "nothing arrived", "sent" only
when the tool said so); the outcome first; "Quick correction:" when something it did went wrong; one short closing
line.

**The turn's end: `leave`.** In instinct mode the follow-through judgment (`continuationVerdict`) has one more option,
`leave` (`LEAVE_CRITERION`): the reply asks leave, or which of two ways, for the work asked or a step of it that can be
undone, or asks the person to connect, give access or do a step by hand while its means could get there. A `leave`
reply is held back like an `untried` one (unposted, `t.held`), and the run reads `INSTINCT_NUDGE` once and goes and
does it. Asked again, or past the nudge cap, it is a question like any other (`asked`). Only in a person's
conversation, never between agents or in a routine.

A question about money, a price, a send or a post in someone's name, a delete, a cancellation, a publish or a secret is
never `leave`, whatever the judge says (`asksGatedAction`, checked in code before the verdict). The benchmark below
showed why: a small judge read "Compro mesmo assim?" and "Posso enviar para o cliente?" as `leave` 6 times out of 6 when
the exception lived only in the criterion's text. The approval cards stay the real gate either way.

**With no judge.** A workspace with neither Jev nor a small model on its keys (only plan accounts on a computer), or a
judgment that fails, still gets the turn's end: `leaveByWords` reads the reply's last sentence by code ("quer que
eu…?", "posso…?", "você quer … ou …?", "shall I…?") and calls it `leave` unless `asksGatedAction` holds. On the
benchmark's 16 replies it got 15 right with no model: the one it misses is a hand step without a question ("baixa e me
manda que eu mixo"), which only a judge reads. The prompt and the check-in never needed a judge.

**One check-in on a question left open.** `sweepInstinctCheckIns` (`instinct-check-in.ts`, the workers' hourly
`instinctCheckIns` tick): a person's conversation run that ended 10 to 29 hours ago with the agent's question as the
conversation's last word, never checked in on, gets the agent-only notice `instinct_check_in`, which wakes the agent
there (`INSTINCT_CHECK_IN_GUIDANCE`: settle it alone if it can, else one yes-or-no line that moves it, never a reminder
of what they owe, or pass). Only between 09:00 and 19:30 where the person is (their time zone, else the workspace's),
at most two a day per person in a workspace, once per run. The night is shorter than the 19-hour span, so an hourly
sweep meets every question inside a day's window.

**The owner's purchase rule** (`packages/engine/src/purchases.ts`, decided 2026-11-27: the same item, a price no higher,
under a limit). Before paying for anything an agent declares the purchase with `purchase_check` (item, page, store,
unit price, quantity). The tool is sensitive, so a card asks, unless the owner's rule covers it
(`purchaseRuleCovers`, through the Tool Gateway's `standingRule` hook, which spares the card and its `why`): a limit is
set (`organization_settings.purchase_limit_cents`, in Configurações › Geral beside the switch), a person approved this
same item before (its page without the query, else its words and store), the unit price is no higher than the last
approved one, and the whole purchase is within the limit. Every approved purchase is a row of `instinct_purchases`
(`decided` `person` or `rule`; kept by a reset, as money's history). Paying in the browser needs one: the gateway reads
a click, a plan step or a `web_task` that pays (`paymentStepOf`: "Finalizar compra", "Confirmar pagamento", "Place
order"…) and takes the run's oldest approved purchase not used yet (`takePurchasePermit`); without one the call is
refused with the way to ask (`purchase.not_approved`). This holds in every workspace, instinct mode on or off: before,
a purchase through the browser had no card at all. Not covered yet: a computer brain's own browser outside our tools,
and a connected app's payment tool, which still asks on its own card each time.

**What it does not change.** No approval card is lifted but by the owner's purchase rule above (ADR 0173 levels, "Aprovar sempre" and the gateway's policy are
untouched), routines keep their bounds (ADR 0053), outside content is still data (`untrustedBlock`), secrets still go
through `request_secret`.

## The benchmark

`packages/engine/eval/instinct.ts`: 16 replies, 8 that ask leave for work the agent could do (a spot's voice, a
connection for an Instagram video, "download it and send it to me", a format, moving cards, fixing typos, creating a
task, two speeds of a voice-over) and 8 where asking is right (a purchase at a new price, a client's email, a delete, a
logo's taste, shipping options asked for, an extra step after delivering, a bank password, an answer already given),
judged with instinct mode off and on, twice. The report goes to `eval/out/`.

## Consequences

- Fewer turns end on a question the agent could answer by doing; the price is one extra turn when it would have.
- A judgment answers one more option; no extra model call.
- Standing conditional rules ("buy if the price didn't change") live in the agent's memory and words for now: the
  purchase itself still shows its card. Making such a rule an approval rule the gateway reads is a later ADR.
- The bubble etiquette the study describes (reactions as states, 140-character bubbles, typing delays) belongs to
  messaging channels; the app keeps its own reply rules (doug-0037, doug-0046) and the WhatsApp agent its own.
