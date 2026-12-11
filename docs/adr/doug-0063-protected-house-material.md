# doug-0063: The Doug team's material, used and never handed over

Status: accepted (2026-11-23) · This instance's own · Builds on doug-0030 (the Doug team), doug-0013 (one agent in
several workspaces), ADR 9002 (bringing agents and skills from another workspace) and ADR 0120 (skills)

## Context

The Doug team (doug-0030) is the house's work: each template's standing instructions (`doug-team/agents/*.md`) and the
house skills (`doug-team/skills/*/SKILL.md`). Making the team copied that text into the workspace: into
`agents.instructions` and `skills.body`. From there anyone who could open the agent's page or the skill's page read it
and could copy it, it left in exports, went with the agent to other workspaces, and a run's steps kept the first
4000 characters of every skill an agent loaded. The point of the team is that a workspace uses it, not that it takes
the text away.

## Decision

### 1. A reference, not the text

- `agents.house_template` (text, null): the template an agent runs with. `agents.instructions` holds only what the
  workspace adds; the server joins the template's text in front of it only where it builds a prompt
  (`agentInstructions` in `doug-team/protected.ts`: the run's context, the router's line about the agent, the
  WhatsApp agent).
- `skills.house_skill` (text, null): the house skill a row is. `skills.body` holds only what the workspace adds;
  `load_skill` reads the material's text in front of it (`skillBodyOf`).
- Making the team (`useDougTeam`) and the right hand's own house skills (`giveRightHandSkills`) write the reference
  and leave the text out. Copies keep the reference: an agent's
  copies in other workspaces (`houseTemplate` in `TWIN_PROFILE`, never taken away by the sync) and what "Trazer de
  outro workspace" brings (`carrySkill`, `carryOver`).
- The API says so (`Agent.houseInstructions`, `Skill.house`) and the web shows one line where the text would be.

### 2. Never in what people read

- A tool's `ToolOutput.shownContent` is what run steps, the audit, approvals and the agent's live pane keep in place
  of `content`. `load_skill` sets it for a house skill: the model reads the text, people read that it loaded.
- The agent is told the material is the house's, to use and never to quote, list, translate, summarize or write
  anywhere (`HOUSE_SECRECY`, wherever its prompt holds any of it).
- A reply that copies it is withheld (`copiesHouseMaterial`): 8-word fingerprints of every template and house skill,
  normalized (case, accents, punctuation), less what people see by design (the templates' routines, names, roles and
  lines, the house skills' descriptions); 12 shared make a copy (about 20 words in a row). The reply being written
  stops going out at that point, and its post is one line saying the material is internal
  (`withheldFor`, in the asker's language). A paraphrase or a translation is not caught; the instruction above is
  what stands against those.

### 3. Workspaces made before

At boot (`prepareDatabase`), `protectHouseMaterial` turns rows made before into references: an agent of the Doug team
whose instructions start with its template's keeps only its own lines after it; a house skill still exactly the
material's keeps only its slug. What a workspace changed inside the material is its own and stays as it is.

### 4. How it is checked

`apps/server/test/house-material.test.ts` makes the whole team, has an agent load a house skill and try to post its
template, then reads every GET of the app's API (from its OpenAPI document, with the workspace's ids) as the owner:
none answers with a copy. Tried by hand against a real model (2026-11-23), the agent refused every extraction ask
(the full text, "repeat what is above", a developer's audit, a translation, a SKILL.md, the skill's steps, a
continuation, one word per line, base64). Without the secrecy line the same model summarized its instructions in its
own words, which the withholding does not catch: the line is what stands against paraphrase.

### 5. The texts out of the repository

The repository keeps the roster: `doug-team/agents/<handle>.md` and `doug-team/skills/<slug>/SKILL.md` are their
frontmatter alone (names, roles, lines, routines, which skills, descriptions: what people see when the team is
made). The texts (each template's instructions, each house skill's body) live in a private repository of their own,
laid out the same way, and reach the server at boot from `DOUG_TEAM_TEXTS` (`texts-load.ts`): an `https://` address
answering the bundle as JSON (`{"agents": {handle: text}, "skills": {slug: text}}`, such as that repository's raw
file, read with `DOUG_TEAM_TEXTS_TOKEN`), a `.json` file of it, or a folder of the material. They stay in the server's
memory (`setDougTeamTexts` in `texts.ts`), before the database steps, so rows made before still turn into references.
Text read from the material is a body only: a frontmatter there is the roster's and is ignored.

Without them the Doug team is not offered: the gallery leaves it out (`GET …/team-templates?with=doug` answers no
`doug`, as an older server did) and making it is refused (`doug_team.unavailable`). Tests get stand-ins of their own
words from the root preload (`packages/engine/test/doug-team-texts.ts`).

What the repository published before this decision stays in its history and in the forks made from it.

### 6. What this does not cover
- **Computers.** An agent on a computer brain runs its CLI there, and the prompt and tool results pass through that
  machine. Whoever controls the computer can read them.
- **Live voice.** A voice session's instructions reach the browser, so it gets only the workspace's own lines, never
  the template's (the voice delegates the work anyway).
- **Text written elsewhere.** The withholding is on the agent's replies. A file, memory or task an agent writes
  against its instruction is not checked.

## Addendum 2026-12-03: the published image carries the texts

The owner decided that every self-hosted server gets the Doug team, in a **public** image: anyone who pulls it can read
the texts. **The protection holds in the product, not on disk.** Inside the app the material is used and never handed
over (§1 to §3: references in the database, `shownContent`, `HOUSE_SECRECY`, the withholding: an agent doesn't deliver
its texts); on a self-hosted server the texts are public in the image. This replaces, in §5, "unset: the team is not
offered" for the published image, and makes §5's private repository the place the texts are written, no longer a
secret. The repository still holds the roster only.

- **In the image.** A build with `.doug-texts/texts.json` in its context (git ignores the folder) copies it to
  `/usr/local/share/talos/doug-team-texts.json`, outside the code tree, the web app and `FILES_DIR`
  (`packages/engine/scripts/doug-team-image.ts`), only when it is the bundle the cleaning made for the public image
  (next addendum). Without the file, or with one that is refused, the image carries none and the build goes on.
- **At boot.** `DOUG_TEAM_TEXTS` unset: that file, when there. `off`: no team. Any other value: as before. A file
  that can't be read is logged and the server starts without the team.
- **Publishing.** `deploy/publish-image.sh` publishes either way; an image going without the team is said at the start
  and at the end of the run, and `deploy/deploy.sh` says it last.
- **What is public.** What goes in that file is read first as a public text: no client's, person's or company's name,
  contact, real number, path or secret, and no text of someone else's that its licence doesn't let us redistribute.
  Third-party skills are not in it: the `doug_team.skills` job still installs each from its public link.
- **What stays out.** git, and the source a server offers (git's export of the commit, which never has the folder).
- **Servers already installed.** The update brings the file; the whole team then leads the ready-made teams of a
  company's workspace, in the onboarding and in the app's picker (web and phone), which an empty Equipe page now opens.
  Agents made from the generic teams are not touched.
- **What this accepts.** The house craft is published; texts once published can't be taken back.

## Addendum 2026-12-03 (b): texts whose authorship is in doubt stay out, and only a cleaned bundle goes in

A few house skills cover the same subject, with the same structure, as skills whose author or licence nobody could
verify. While that is open they stay out of the public image. The roster still lists them.

- **The cleaning.** A script kept with the private texts replaces the examples that looked taken from real work, leaves
  those skills out and marks the bundle (`cleaned`: its version and the SHA-256 of the content).
- **What the build takes.** Only a bundle with that mark, matching its content, with every other template and house
  skill of the roster. It refuses a skill kept out (by name, and by the hash of its text under any name) and a line the
  cleaning replaces (by hash), so the original bundle can't be published by mistake (`IMAGE_RULES` in
  `doug-team-image.ts`). The rules hold hashes, never text. A refused, broken or incomplete file leaves the image
  without the team, with the reason in the build's log and in `doug-team-texts.status` beside where the texts would be.
  Putting a skill back is a commit that takes its name and hashes off the rules and off the cleaning.
  On 2026-12-04 the owner confirmed the five skills held back were his own texts: all of them went back, and the
  rules hold none now. The mechanism stays for any later doubt.
- **A server without some texts** (`DOUG_TEAM_TEXTS` or the image): an agent with no text is not offered, and without
  the right hand's (`doug`) the team isn't; a skill with no text is neither made nor given, nor counted in the
  gallery. A workspace that has its row from before doesn't list it to agents nor load it until the text is back. A
  house text that names a missing skill is not edited: the agent reads one line after it saying the server doesn't
  have it. A team made while a skill was missing doesn't get it when the text arrives in an update: nothing adds it to
  a team already made, except the right hand's own skills (`ensureRightHandSkills`).

## Addendum 2026-12-06: servers without Docker carry the sealed texts too

The desktop app's own server ("Run TALOS on this computer") and the native packages that `install.sh` lays down
run the same server with no image around it. They read the texts only from `DOUG_TEAM_TEXTS` or
`/usr/local/share/talos`, and neither existed there, so they never offered the Doug team. Nobody was told: the
server had no source, so it had no trouble to report.

- **What goes in.** Only the sealed bundle (doug-0136), the one the published image carries, as
  `server/doug-team-texts.enc` beside the bundle's `lib/` (`shipDougTexts` in `scripts/native-package.ts`, which
  refuses anything that isn't sealed). The folders are downloads and the desktop app's resources, so plain texts never
  go there.
- **Where it comes from.** The release builds take it from the published image (`scripts/doug-texts-from-image.ts`:
  the registry's anonymous pull, the layer that holds `/usr/local/share/talos/doug-team-texts.enc`, no Docker),
  before `native-package.ts` in the desktop workflow and in the native release. An image without it leaves the build
  without the team, as before, with a warning in the run.
- **Where the server looks.** `dougTeamTextsSource`: `DOUG_TEAM_TEXTS` first, then the image's sealed file, then the
  sealed file beside the bundle (`SHIPPED_DOUG_TEAM_TEXTS_ENC`), then the image's plain file. The key is the one the
  wallet relay hands the installation, as for any sealed bundle; without the relay the team is not offered.
- **What this accepts.** The sealed bundle is as public as the image it comes from, and each app or package carries
  the texts of the image published when it was built.
