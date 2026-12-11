# doug-0133: 1-click "Save as Skill" from a completed agent run

Status: accepted (2026-12-04). This instance's own; builds on ADR 0020 (skills), ADR 0144 (personal skills), and ADR 0151 (channel access).

## Context

When an agent completes a task with real tool steps (connected apps, shell commands, files written, browser/computer actions, or delegations), users often want to turn that working procedure into a reusable Skill for their team or personal library without manually copying instructions into Settings → Skills or navigating a multi-screen wizard.

## Decision

### 1. Storage in existing Skill tables (zero schema migrations)

Saved run workflows reuse TALOS's existing `skills` and `skill_files` tables through `saveSkill` (`packages/engine/src/skills.ts`):

- `source` remains `"manual"` so mobile (`apps/mobile`), web (`Skills.tsx`), and CLI consumers handle saved skills uniformly without expanding the source enum.
- Provenance lives in `skills.metadata`: `{ workflow: true, tags: ["workflow"], fromRunId, fromAgentId }`.
- Human- and agent-readable Markdown instructions live in `skills.body` (`SKILL.md`).
- The structured workflow specification (`RunSkillWorkflow`, version 1) is stored as `workflow.json` (`classifyFile` stores JSON as `"stored"` text in `skill_files`).

### 2. Pure workflow drafter (`packages/engine/src/run-skill-draft.ts`)

Adapted in part from `milind-soni/OpenMausBot` (`shared/skill-burger/*`, PRs `#7078`, `#7378`, `#7425`, Apache-2.0):

- **Noise filtering & retry collapsing**: `extractRunLayers` pairs `tool_call` and `tool_result` steps, unwraps `permission_prompt` checks (dropping denied/poll calls and collapsing adjacent duplicate CLI wrappers), removes conversational/inspection plumbing (`react`, `find_tools`, `load_skill`, `read_file`, `browser_snapshot`, `COMPOSIO_*`), collapses failed retries into the succeeding step (`tries`), and drops failed-only calls.
- **Delegation mode preservation**: `ask_agent` (`consult: true`) and `tell_agent` (`consult: false`) stay separate steps and are never merged across modes.
- **Parameterization & piping**: `askValues` extracts typed values (URLs with trailing punctuation stripped, emails, dates, file paths, quoted strings, `owner/repo` slugs) from the trigger message and replaces matching inputs with `{ $arg }` (in JSON) or quote-aware `$DOUG_ARG_<NAME>` (in shell commands outside single quotes and never rewriting leading executables). Prior `tool_result` JSON scalars reused by later steps become `{ $step, path }` references with explicit `dependsOn` edges.
- **Credential & ephemeral safety**: Any input matching `redactCredentials`, `scrubSignIns`, secret key patterns, or masked values (`••••`) converts that step into an instruction-only `kind: "ai"` (`deterministic: false`) step with no secrets persisted. Steps using ephemeral `/tmp/` paths or long composed writes after reads also become adaptive `ai` steps.
- **Atomic choice application**: `applyDraftChoices` validates kept step dependencies (`skill.step_required`), rejects duplicate variable names (`skill.duplicate_input`), enforces step length and count limits, and applies variable renames across JSON, shell commands, and text prompts in a single `Map` pass so swapped names (`a ↔ b`) never clobber.

### 3. Access control & ownership (`packages/engine/src/run-skill.ts`)

- **Drafting (`draftRunSkill`)**: Authorizes via `requireChannelAccess` on `run.channelId` (any workspace member with channel/DM read access, not limited to `view_usage`) and filters out other users' personal connector calls (`othersPersonalTools` + `step.data.personalOf !== actorId`) before extracting steps.
- **Saving (`saveRunSkill`)**: Recomputes the authoritative draft server-side before saving (never trusting raw commands from client requests). Users with `manage_agents` save team skills by default (`owner: null`, with optional `personal: true`); other members save personal skills (`owner: actorId`). Collisions with unrelated active slugs return `409` (`skill.name_taken`); re-saving from the same `fromRunId` creates a new version idempotently. Saved skills are auto-enabled on `run.agentId` when `editsAgent` holds.

### 4. API & Simplified Web UI

- Endpoints on `apps/server/src/routes/app/skills.ts`:
  - `GET /api/app/organizations/{orgId}/runs/{runId}/skill-draft`
  - `POST /api/app/organizations/{orgId}/runs/{runId}/skill`
- Client SDK & React Query hooks in `@talos/client`: `useRunSkillDraft`, `useSaveRunSkill`.
- UI (`apps/web/src/components/SaveRunSkillDialog.tsx`, `ChannelPage.tsx`, `MessageMore.tsx`):
  - One discreet **"Save as Skill"** action on `ReplyCard`, as a sibling in `.reply-line-row` beside `ReplyLine` (preserving `.reply-line` text assertions), in `workShown`, and in the agent message `…`/context menu for finished runs with real work. In calm chat (the addendum of 2026-12-04 to doug-0046), everyone's default, a finished reply shows no card or line, so the action is the menu's alone; with "Mostrar o que os agentes fizeram em cada resposta" on, it stays under the reply too.
  - Clicking opens a single compact dialog (suggested name, trigger description, checkable step list, optional simple variable rows, optional personal toggle for admins in multi-member workspaces) — zero multi-step wizards. Saving closes the dialog and raises a toast with **Open** (`?skill=<id>` in Settings → Skills) and **Undo**.

## Consequences

- No database migrations, no Redis state, and full isolation of personal connectors and secrets.
- Structured `workflow.json` files remain immediately inspectable by agents and future deterministic replay runners alongside human-readable `SKILL.md` text.
