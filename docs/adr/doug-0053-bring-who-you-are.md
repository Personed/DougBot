# doug-0053: Bring who you are

Status: proposed. This instance's own. 2026-11-21. Adds a step to docs/adr/doug-0042-onboarding-curto.md, builds on
ADR 0119 (the MCP server and its import tools), ADR 0117 (outside content), ADR 0055 (imports) and
docs/adr/doug-0051-team-by-business.md (the team step).

## Context

A new workspace's Doug knows nothing of the person who opened it. That same person usually has years of context in
another AI: Claude or ChatGPT knows their work, their company, their clients, how they like to be talked to, the
projects under way and the work they repeat every week. People asked for a way to bring it in one go, deep (memories,
projects, skills), not a form to fill.

What the other products allow, checked on 2026-11-21:

- Neither has an API that lets another app read a person's memory or conversations. "Sign in with ChatGPT" shares the
  name, the email and, for invited partners, the plan's allowance; OpenAI's help says it gives no access to
  conversations or memory.
- A chat cannot add a connector, post to an address or keep a token: a prompt alone moves nothing on its own, and a
  link built from the person's data is the shape both apps block as exfiltration.
- Both take a remote MCP server the person adds once in their settings, and an app connected here already creates
  agents, skills, routines and memories through `manage` (ADR 0119 addendum of 2026-11-02). Claude with its memory on
  also searches the person's past conversations; ChatGPT has its saved memory and what it recalls of past chats.
- Both export the whole account as a zip sent by email (all conversations; memory and projects depending on the app
  and the account), minutes to hours later.

So the deep import is the person's own AI sending what it knows through our MCP server, now, and the full export
read later in the background for whoever wants all of it.

## Decision

### 1. A step in the onboarding: "Traga quem você é"

After "Sua empresa" (doug-0042) and before "Seu time", on the web, the desktop and the phone, for a company and for a
personal workspace (ADR 0159). It is optional ("Pular") and never blocks the rest. Its stored step is `bring`, between
`workspace` and `agents`; a workspace that already passed `workspace` before this ships never sees it.

The screen gives Claude first ("goes deeper: it searches your past conversations") and ChatGPT beside it. Each opens
the same three steps: copy `PUBLIC_URL/mcp`, add it in the app's connector settings and sign in, send the ready
request in a new conversation. The screen then waits and updates itself (§4). Where apps can't reach this server (no
public https address, ADR 0119), the step is not shown.

### 2. A narrow access: `bring`

The consent page (`/autorizar`) offers a fourth access, "Trazer quem você é", pre-selected when the app asked for it,
saying what it can do (keep what it knows of you in the Doug's memory; create projects and skills that wait for you to
review them) and what it never can (read your conversations, files or what the agents do; change settings, members or
permissions). `bring` is off the `read` < `write` < `manage` ladder: it brings only the tools below and none of the
others, and `manage` does not include it. It is advertised with the other scopes.

### 3. The tools

Listed only with `bring`, in `packages/engine/src/apps/bring-tools.ts`, each with an `idempotency_key`, the same limits
and audit as the `manage` tools (`apps.created`), and descriptions that tell the app what to send:

- `bring_profile`: one section of who the person is, `about`, `business`, `how_to_talk` or `goals`, as short text.
- `bring_memory`: one fact or preference, marked `personal` or `company`.
- `bring_project`: a project's name, what it is, where it stands and who is in it.
- `bring_skill`: a SKILL.md for work the person repeats, written from how they actually do it.
- `bring_done`: what was sent, in counts, which ends the wait on the screen.

Everything they send lands **pending**, in one review set per connection, and counts as outside content (ADR 0117): no
run reads it until the person confirms it on the result screen (§5) or in Settings › Memória do Doug. Confirmed, it
gets `human` evidence and becomes:

- profile sections and personal memories: the person's own memory (`scope` `person`), read by the Doug and by every
  agent working for that person, never by the team;
- company memories: the workspace's context, only when the person confirming may edit it, otherwise their own;
- projects: a Drive folder each (docs/adr/doug-0036-drive-folders.md) with an "About the project" page, and a context
  item pointing to it;
- skills: the person's skills (`saveSkill`), on for the Doug and offered to the agents of the team that fit them.

A name that already exists comes back `existing: true`, unchanged, as the `manage` tools do.

### 4. The request and the wait

The ready request is one sentence in the person's language: bring everything about me to TALOS, use your memory and
search our past conversations, who I am, my company, clients and projects, and a skill with the steps for each thing I
repeat. The tools' descriptions carry the rest (one call per item, `bring_done` at the end), so the request stays short
and works on both apps. While the app sends, the screen shows counts and the last items arriving, from a user event
`bring.arrived` (ids and counts only); a quiet connection for a few minutes shows what to check (the access picked, the
request sent).

### 5. The result: "Prazer, <name>"

When `bring_done` arrives, the screen shows the Doug's paragraph about the person (who they are, their business, how
they talk, their goals, the projects and what became skills), written once through the Model Gateway from the pending
items, and beside it the review set in three tabs, Memória, Projetos, Skills, each item edited in place or removed.
"Conte mais pro Doug" corrects in words and updates the set. "Tudo certo, continuar" confirms everything left and goes
on to "Seu time".

### 6. Later: the full history

Settings › Memória do Doug gets "Aprofundar com seu histórico completo": the person drops the zip exported from
Claude or ChatGPT (links to how to export each). A long job reads it in the background through the Model Gateway on
the workspace's budget, a cheap model per conversation and one pass to merge, finds the same five kinds as §3, skips
what is already there and lands everything in a review set like §3. The person is told when it ends ("Li suas 1.240
conversas…"). The zip and its text are deleted once read; only what the person confirms stays. The reader extends the
import's parsers (ADR 0055, `packages/client/src/lib/import`) with the two exports' formats, which are checked against
real exports before it ships.

### 7. The team step reads it

"Seu time" (doug-0051) marks with "Faz sentido pra você" the agents that fit what was brought, on top of the business's
picks. The Doug team's agents that have only a role for a name get a person's name, kept in their files
(`doug-team/agents/*.md`), so the step reads as hiring a team.

## Not doing

- Reading a person's Claude or ChatGPT account from here: there is no sanctioned way, and a browser extension on their
  internal endpoints would break with any change on their side and may break their terms.
- A link the app builds with the person's data in it.
- Using anything brought before the person confirmed it.

## Consequences

- The first five minutes start from what the person's AI already knows; skipping the step leaves the onboarding as
  doug-0042 has it.
- Adding the connector by hand is the one step we can't remove until TALOS is listed in each app's own directory;
  submitting to both is part of this work, and once listed the step becomes "Conectar" and the consent.
- ChatGPT's custom connectors that write need its developer mode on some plans; the screen says so on ChatGPT's card.
- New: the `bring` scope, five tools, the review sets, the `bring` step, the export job and its parsers, words in every
  language. The import tools of ADR 0119 are unchanged.
