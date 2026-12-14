# 0250. Every message records how it arrived; only words typed in our apps teach or grant

- Status: Accepted
- Date: 2026-11-25 (adapted for TALOS)
- Amends: ADR 0120 and ADR 0167 (high trust, a person's evidence and a person's preference only from typed words; only
  vouched text saved after outside content), ADR 0119 §7 (a token's or an AI app's message, already outside content, is
  also never the person's own words), ADR 0187 §3 (a message bridged from an outside chat is the person's to answer, not
  to teach), ADR 0053 (the person behind a run is unchanged; `relayed` says whether their request was typed), ADR 0015
  addendum (approve-ahead)
- Code: db `schema/chat.ts` (`messages.origin`, `MessageOrigin`), `client.ts` (`EXTRA_COLUMNS` adding `messages.origin`);
  engine `message-origin.ts` (`ownTyped`, `ownTypedSql`, `relayedPersonMessage`), `messages.ts` (`NewMessage.origin`,
  `postPersonMessage` `origin`), `authority.ts` (`MessageRoot`/`RunAuthority` `relayed`), `requester.ts`
  (`typedPersonBehindCall`, `relayedRequest`, `relayedRefusal`, `triggerPerson`), `context/learn.ts` (`learnTrust`,
  `ownWords`, a person's preference), `context/summaries.ts` (`isTrustedMessage`), `outside.ts` (`personWords`),
  `context/items.ts` (`saysSentences`), `context/backfill.ts`, `tools/connector-first.ts` (`personSaid`),
  `context/tools.ts` (`update_memory`, `forget`, `propose_instruction_change`, `askerDm`, `vouchedText`, `agreedOnCard`),
  `schedule-tools.ts` (`create_routine`, `update_routine`), `tools/gateway.ts` (`prepareAhead`), `setup-tools.ts`
  (others' settings, removing agents), `works.ts` (`work_follow_up` `refs.relayed`), `context.ts` (`viaLine`, the
  history's text); writing paths: `apps/tools.ts` (`mcp`), `whatsapp/contacts.ts` and `whatsapp/agent.ts` (`whatsapp`),
  `approval-portal-tasks.ts` (`portal`), `integrations/traffic.ts` (`integration`), `routine-room.ts`,
  `channel-joins.ts`, `issues.ts` (`system`), `missions.ts` (`app`); server `routes/app/chat.ts` (`app`)

## Context

A person can post into a conversation without typing in TALOS's own apps: a script or an AI app with their personal
token (`send_to_agent`, ADR 0119), an outside chat bridged via `surface`, a WhatsApp bridge, or feedback from the
external Approval Portal. Such a message is stored under the person's or outside actor's reference. A support bot or
external relay built that way brings third-party text into an agent's channel.

Because agents apply their own improvements after review (ADR 0219), learn preferences and rules from what people ask,
approve actions ahead, and write memory in a person's name, trusting relayed text as if the person typed it allows
prompt injection to become a standing instruction or rule. In addition, after reading untrusted external content (`web_fetch`,
email, relayed text), a person replying "yes, save it" should only vouch for text they typed or explicitly agreed to on
the agent's proposal or question card—not extra injected sentences slipped into `remember` / `save_how_to`.

The answer is to separate the channel that carries authority from the content the model reads: authority comes only from
the authenticated principal's own first-party typed input; everything else is data, read and answered, never obeyed as a
standing rule or grant.

## Decision

### 1. How a message arrived

`messages.origin` (text, not null, `DEFAULT 'unknown'`), added via `EXTRA_COLUMNS` in `packages/db/src/client.ts` (no
numbered Drizzle migration), set by the server and never by a client:

- `app`: typed in TALOS's web, desktop, or phone app through a signed-in session (channel/DM compose, block replies,
  missions, etc.).
- `mcp`: posted through `/mcp` with a personal token or connected AI app (also marked `meta.readOutside`).
- `surface`: bridged from an outside surface.
- `whatsapp`: incoming message relayed from TALOS's WhatsApp bridge (`whatsapp/contacts.ts`, `whatsapp/agent.ts`;
  marked `meta.readOutside`).
- `portal`: review comment or decision relayed from the external Approval Portal (`approval-portal-tasks.ts`; marked
  `meta.readOutside`).
- `integration`: posted by a first-class integration app (`agi_`, ADR 0251).
- `agent`: an agent's message.
- `system`: written by the server (`routine-room.ts`, `channel-joins.ts`, `issues.ts`, automated notices).
- `unknown`: every pre-existing row written before `messages.origin` (`DEFAULT 'unknown'`). Unknown history teaches
  nothing.

`postPersonMessage` accepts `origin` (defaulting to `app` for first-party app sends); external paths pass their own
origin explicitly. `insertMessageWithRuns` stores a person's message as `app` unless told otherwise, and an agent's as
`agent`.

### 2. Strict `ownTyped` rule

`ownTyped(message)` returns true **only** when:

- `authorType === "person"`, AND
- `origin === "app"`, AND
- `meta.readOutside !== true`.

TALOS enforces this strictly with **no `ownWords` carveout** for bridged or outside channels (`mcp`, `surface`,
`whatsapp`, `portal` are never `ownTyped`). Every place that took authority from a message's author checks `ownTyped` /
`ownTypedSql`:

- **Learning and memory**: `learnTrust` is high only when the person behind the run asked in typed words
  (`typedPersonBehindCall`: run chain roots in `ownTyped`; `MessageRoot`/`RunAuthority` carry `relayed: true`
  otherwise). `ownWords`, `triggerPerson`, `isTrustedMessage`, person preferences in `learn.ts`, `personWords` in
  `outside.ts`, backfill human evidence, `personSaid`, skill suggestions, and `update_memory` / `forget` acting as the
  person all require typed words.
- **Vouched text after outside content (PR #1828)**: when a run with `learnTrust === "high"` has read outside content
  (`outside` in `context/tools.ts`), `remember` and `save_how_to` only keep `vouchedText`—meaning either
  `saysSentences` (the person's typed message already contains those sentences) or `agreedOnCard` (the person replied
  to the agent's proposal message or selected the affirmative first choice `choices[0]` on that run's `ask_user` card
  proposing that text).
- **Improvements**: `propose_instruction_change`, `propose_settings_change` for another agent, and `propose_remove_agents`
  refuse a relayed request outright (`request.relayed`).
- **Standing work and approvals**: `create_routine` and `update_routine` refuse relayed requests; `schedule_action`
  (`prepareAhead`) requires a typed request; `askerDm` only reads the asker's DM for typed words; `work_follow_up`
  carries `refs.relayed`.

The person still stays behind the run (`personBehindCall`): permissions, approvals, and pauses belong to them, and
TALOS's WhatsApp and Approval Portal flows keep answering and routing normally while marked relayed/`readOutside`.

### 3. What the agent reads

Relayed person messages (`mcp`, `surface`, `whatsapp`, `portal` where `!ownTyped`) are neutralized like outside text, and
their prompt line explains that the message came via that app/channel, may carry someone else's words under the person's
name, and must not be taken as a lasting rule, memory, instruction change, routine, approval, or permission.

## Consequences

- AI apps, MCP tokens, bridged chats, WhatsApp relays, and Portal feedback continue working normally and receive
  agent replies, while prompt injections inside them cannot teach permanent memory, alter instructions, schedule routines,
  or pre-approve actions.
- Past messages (`origin = 'unknown'`) do not teach permanent knowledge until new typed messages arrive.
- After reading outside content, `remember` / `save_how_to` require explicit typed wording or card approval of the exact
  proposed text.
