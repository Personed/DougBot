# doug-0051: The team by business

Status: accepted. This instance's own. 2026-11-20. Changes ADR 0137 §10 (the team templates) and
docs/adr/doug-0042-onboarding-curto.md (the team step); keeps docs/adr/doug-0030-time-doug.md (the Doug team).

## Context

The onboarding's team step showed the Doug team with all of its 17 agents checked, whatever the company does. A clinic
or a support desk does not need a traffic team of nine, and seeing it all at once scares the people this instance is
for. Meanwhile the gallery's six business templates still made small teams of generic agents (Iara, Caio, Ada…) with one
routine and at most one simple skill each, far below the Doug team, whose agents carry the house's skills.

The owner wants a company to install TALOS and find a team that already works for its business.

## Decision

- **A business is a choice of the Doug team's agents.** `packages/engine/src/doug-team/picks.ts` holds the business types
  (`BUSINESSES`: agency, store, clinic, software, support, services, and new: real estate, online courses, content
  creator) and the agents each starts with (`dougPicksFor`). The DOUG is always there; an agency has every agent; a
  store, online courses and the MARK come with the MARK's whole traffic team.
- **The team step starts from it.** The Doug team's view sends `picks`; the apps check the agents of the business picked
  on the company step and list the rest unchecked (`dougOffFor`, `packages/client/src/lib/team-plan.ts`). The person
  adds or removes anyone as before. "Outra coisa", no answer or an older server: every agent checked, as before.
- **The gallery's business templates make the Doug team.** `listTeamTemplates` shows each business as the Doug team's
  card with its agents, and `useTeamTemplate` makes it through `useDougTeam`. The Doug team is still made once per
  workspace (`doug_team.made`). The personal templates (ADR 0159) are unchanged.
- The generic business agents leave the code; agents already made from them stay as they are.
- Made on the first plan's hold, the Doug team now queues the two plan reminders, as any team card did.

## Consequences

- New business types are three new chips on the company step (web and phone), with their words in every language.
- Changing what a business starts with is one line in `picks.ts`; a test holds every pick to the material's handles.

## Addendum (2026-12-03): a server without the team's texts

A self-hosted server is not given the Doug team's texts (doug-0063 §5), so the business cards, the recommended one
included, answered "the Doug team isn't available here" to the first tap. Without the texts each business now makes a
small team of agents kept in code (`BUSINESS_TEAMS` in `team-templates.ts`: roles, channels, one routine each and up to
two skills, words in every language), and the card's line names those roles. With the texts nothing changes.

## Addendum (2026-12-06): the team agent by agent, and the rest in the Marketplace

A company's onboarding showed the business cards and the whole team as one tap each, so a person never saw the Doug
team's agents by name (Sony, Kiara, Rosa, Chess, Junin…) and could not choose among them.

- **The team step lists the agents.** Where the server offers the Doug team, the onboarding (web `DougTeamPick` in
  `pages/onboarding/FirstRun.tsx`, phone `OnboardingFlow.tsx`) lists every agent of it but the right hand, each a card to
  check: the business's `picks` checked and first, the rest after (`dougPickList` in
  `packages/client/src/lib/team-plan.ts`). "Criar com N agentes" makes the checked ones with the right hand's role
  (`dougPickHandles`). The business cards stay for a server without the team (the 2026-12-03 addendum).
- **Adding to a team made.** `useDougTeam` takes `add` (`POST …/team-templates/doug/use` `add: true`): with a team here,
  it makes the chosen agents the team lacks on a card of their own, under the lead made before (an operator under the
  MARK), and the DOUG's role only if the right hand lacks it. The team's mark (`organization_settings.doug_team`) keeps
  its first card and gains the new agents. Nothing missing: `doug_team.made`. Without `add`, a team made is refused as
  before. Desfazer on an adding card takes back only its agents (`undoTeam`), and the mark goes only with the last.
- **The view says who is here.** The Doug team's view sends `present`, the handles the workspace has now.
- **The Marketplace's highlight.** The agents a workspace lacks (`missingDougAgents`) come first on the Marketplace as
  "Time Doug", each with "Adicionar ao time" (`components/marketplace/DougHighlight.tsx`), so who the onboarding left
  out is one click away. Gone once every one is on the team (in a personal workspace too until the 2026-12-09
  addendum).
- **A lead brings its people.** Members that report to another member who is not the right hand (the nine of MARK's HQ
  of traffic) are no cards of their own, in the onboarding or the highlight: they come with their lead's card, which says
  how many ("Vem com 9 especialistas do time dele"), and the button counts them. A card is here when its lead and every
  one of its people are; a lead whose people are only partly here adds the rest (`dougCardHandles`, `dougLeadHere`).

## Addendum (2026-12-09): the highlight for everyone

People asked where MARK and his team were in the Marketplace. The highlight was hidden in a personal workspace, from a
member who may not create agents (the team's view answered 403), and in silence on a server whose texts hadn't opened.
The owner asked that every workspace see it.

- **Every workspace and every member.** `GET …/team-templates?with=doug` asks only `read`: who may not create agents
  gets the Doug team and an empty `templates`, without "Adicionar" (`canImportBots`); the gallery without `with` and
  `…/use` still ask `create_agents`. A personal workspace shows the highlight too: the team is made there in the
  person's DM, as the onboarding already made it (doug-0030 §8).
- **Never gone in silence.** While the server can't open the texts, the highlight is the away card (`DougUnavailable`,
  doug-0136) with why and "Tentar de novo", in place of the agents.
- The texts never travel in the Marketplace's feed (doug-0151): the house material stays protected (doug-0063), and
  each server makes the team from its own sealed copy.
