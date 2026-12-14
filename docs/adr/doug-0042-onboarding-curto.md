# doug-0042: The onboarding in four steps

Status: accepted. This instance's own. 2026-11-20. Changes ADR 0162 (the onboarding's rail) and
docs/adr/doug-0030-time-doug.md (the brand step); keeps ADR 0159 (personal workspaces).

## Context

A company's onboarding had grown to nine stored steps (`workspace`, `context`, `import`, `agents`, `brand`, `computer`,
`ai`, `team`, `done`) and, on the web, up to nine screens on the rail: the name, what it does, the person's own area,
whether its agents come from another app, how its team starts, who joins the Doug team, its brand, the plan, the AI and
the people. The owner found it too much: a screen for the context and another for the import just to give a file. Two
steps were too few. The people this instance is for (small and mid-sized companies, agencies, owners with no technical
background) should see four.

## Decision

**Four steps, web and desktop:**

1. **Sua empresa.** The name (which makes the workspace), what it does (the business types and one sentence, as before),
   its site or Instagram and "Anexar arquivos (opcional)", on one screen. The files go to the Drive once the workspace
   exists; what it does, the site and the files' names are saved together as the workspace's context
   (`companyContext`/`companyOf`, `packages/client/src/lib/onboarding.ts`), each extra on a labelled line of its own so
   the step reads them back. The step is answered by the context, as "what it does" was.
2. **Seu time.** The Doug team (doug-0030) as it was made for the company, every agent checked; the person confirms it
   or takes someone out, and "Criar o time" makes it. No "how to start" card before it. A personal workspace (ADR 0159)
   keeps its own question, its agents from another app or none yet.
3. **A IA.** Unchanged (ADR 0160): an AI account, a key or the platform's, the choice exact.
4. **Convide pessoas.** Optional, with "Pular", which finishes the onboarding.

Where the workspace waits for its first plan (agentes.chat Cloud), the plan step still comes between the team and the
AI: the workspace can't work before it. A self-hosted server never shows it. The phone keeps its shorter rail (the
company, its team, the plan); the AI and the invitations are the workspace's own once it opens, as they were.

**Out of the onboarding:**

- The person's own area ("Sobre você") is no longer asked.
- Importing agents from another app is no longer a company's team step; it stays in the new-agent flow and in a
  personal workspace's team step.
- **The brand.** No screen asks for it. The apps finish the onboarding without `holdBrand`, so the server finishes it,
  and the Doug asks for the brand in its own conversation: the prompt's line (`brandMissing`, unchanged) now tells it to
  ask a short question or two only when a piece the team will make needs it, right before making it (never on its own,
  nor in the middle of the first task of docs/adr/doug-0041-doug-defaults.md), and save the answer with `save_brand` (`packages/engine/src/doug-team/brand-tool.ts`),
  which calls the same `saveBrand` as `PUT …/brand`, as the person behind the run. The tool is listed only to the
  workspace's Doug, in a run a person started, for someone who may manage agents, while the team has no brand. The
  server keeps `holdBrand` and `brandPending` for older phone builds that still draw the step.
- **The computer.** No step, and no "Conectar computador" on the team step. A row whose agent works on a computer still
  says so. The computer comes up where it already did after the onboarding: the Doug's prompt names Settings ›
  Computers when no computer is ready, a workspace's own computer comes with its plan on agentes.chat Cloud, and an
  agent's page and Settings › Computers connect one.

**The stored step.** The values are now `workspace`, `agents`, `plan`, `ai`, `team`, `done`. A workspace left on a step
that is gone resumes on the one that took its place: `context` and `import` read as `workspace` (the company's step, or
its team once the context exists), `brand` as `agents` (its team was made), `computer` as `plan` (the plan step shown).
The column is text: every boot rewrites such rows (`EXTRA_COLUMNS`, `packages/db/src/client.ts`), and whatever is read
or sent with an old name goes through `onboardingStepOf` (server and apps), so an older app's `PATCH …/onboarding` with
`step: "computer"` is taken as `plan`, still only forward.

**What comes after.** Finishing (the invitations sent or "Pular") opens the right hand's DM, where the Doug asks for
the first real task and does it there (docs/adr/doug-0041-doug-defaults.md): the four steps are the whole setup, and the
first five minutes end on a solved task, with no screen in between.

## Consequences

- A company sees four steps on a self-hosted server, five while it waits for its plan.
- The brand is asked for when the Doug talks with the person, not before the workspace opens; until then the team's
  agents read no brand, as before for a workspace finished by an app that didn't draw the step.
- No new route and no new table: the company's extras live in the context, which the person edits in Settings like
  any other.

## Addendum 2026-11-26: the first run, as TALOS's desktop app does it

**Context.** TALOS is its own product now (docs/adr/doug-0069-talos-own-product.md), and the owner wants its first
minutes to feel like the desktop app's first run: one screen, the team in a row over a big title ("Monte sua equipe de
IA."), one short line, one or two choices to tap, dots for what comes after, and the team again with a scribble while
it opens. The four steps above still read as a form on a rail, with a preview beside it, a horizon and a line from the
Doug on every step.

**Decision.** The web's onboarding (`apps/web/src/pages/OnboardingPage.tsx`, pieces in `pages/onboarding/FirstRun.tsx`
and `first-run.css`) is rebuilt as that first run, keeping only what a workspace on a shared server needs on top:

1. **Pessoal or Profissional**: two big cards, one tap. It is the workspace's `mode` (ADR 0159,
   `organization_settings.mode`, already stored: no new column). Pessoal makes the workspace at once: the person and
   the Doug, no company, no invitations.
2. **Sua empresa** (Profissional only): its name, what it does (one chip; "Outra coisa" asks for a sentence) and,
   optionally, its site or Instagram, saved as the context (`companyContext`). No files and no logo: the Drive and
   Settings take them later.
3. **Escolha um time pronto**, optional: the gallery for the workspace's mode (`listTeamTemplates`: a business's choice
   of the Doug team, docs/adr/doug-0051-team-by-business.md, or a personal workspace's own templates) and, for a
   company, the Doug team whole. The one for its business comes first, marked "Recomendado", six cards and "Ver todos
   os times". One tap makes it (`applyTeamTemplate`); "Pular" keeps the Doug alone and stores `agents`. The trim list
   (who stays, who leaves) is gone from the onboarding: the team page does it.
4. **Ligue o time**, only while the workspace waits for its first plan (TALOS Cloud), unchanged.
5. **Conecte seu plano.**: the arrival's choices (ADR 0160) and "Conectar depois". A workspace whose agents already
   think never sees it.
6. **Quem trabalha com você?** (Profissional only), optional, unchanged.

Then the team and the scribble while it finishes, and the **conversation with the Doug** for everyone (a company's no
longer opens in #general), where its first task waits (docs/adr/doug-0041-doug-defaults.md).

**What is out:** the question of the language as a screen of its own (the select stays at the top), the time zone line
(the browser's, changed in Settings), the logo, the company's files, the import of agents from another app as a step
(it stays in the new-agent flow), the rail, its preview and its horizon.

**Stored state.** Unchanged: the screens are read from the workspace's data and the furthest stored step through
`railState` and `onboardingStepOf`, so a workspace left on any step of this page, of the four-step one or of the
nine-step one resumes on the screen that answers it. The phone keeps its own flow for now.
