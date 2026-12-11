# doug-0136: The video studio, and the house craft sealed in the image

Status: accepted (2026-12-05) · This instance's own · Builds on doug-0063 (the Doug team's material, used and never
handed over, and its addenda of 2026-12-03), doug-0135 (Doug Wallet and its relay), doug-0007 (video review) and
ADR 0113 (live blocks)

## Context

The house's editors (the Doug team's video agents and their skills) are the craft the product sells: how a cut is
chosen on the waveform, how lettering, camera moves, speed ramps and sound are laid over it. doug-0063 keeps that
material out of people's reach inside the app, and its addendum of 2026-12-03 accepted that the published image carries
the texts **readable**: anyone who pulls the image can open `/usr/local/share/talos/doug-team-texts.json`. Two things
change that balance:

1. The editors' skills now come with reference documents (style sheets, worked examples, checklists) that are worth more
   than the skill bodies, and a public image would publish them.
2. People pick an editing style before an agent edits, and review the edit as a timeline afterwards. Both need the craft
   on every server, so leaving it out of the image is not an answer either.

## Decision

### 1. A sealed bundle, `DOUGCRAFT1`

The bundle (`{ agents, skills, skillFiles? }`) can travel sealed (`packages/engine/src/doug-team/sealed-bundle.ts`):

```
[magic "DOUGCRAFT1", 10 bytes][version 0x01][iv, 12 bytes][GCM tag, 16 bytes][ciphertext]
```

- The content is the bundle as JSON, gzipped, encrypted with AES-256-GCM under a fresh random 12-byte IV, with the
  magic as additional authenticated data, so a header changed in place fails like a changed byte of the content.
- The key an operator holds (64 hex characters, raw bytes or a passphrase) is never used directly: it goes through
  HKDF-SHA-256 with this format's own salt and label (`normalizeCraftKey`), so the same secret keys nothing else.
- Opening fails closed (`openHouseBundle`, `SealedBundleError`): a wrong key, a changed or cut file, a payload that
  doesn't inflate or isn't a bundle of the texts is one clear error that never quotes the bytes. The inflated size is
  capped, so a crafted file can't exhaust memory.
- `isSealedBundle` tells a sealed file by its magic; anything else is read as before (JSON, or a folder).
- Only `node:crypto` and `node:zlib`: the image's build runs it before anything is installed.

`packages/engine/scripts/doug-team-seal.ts` seals a bundle or a folder of the material (`seal <in> <out.enc>`) and
checks a sealed file (`verify <in.enc>`), printing only counts and which templates and house skills of the roster have
no text, never a word of the content. The key comes from `--key` or `DOUG_TEAM_TEXTS_KEY`.

### 2. A skill's other files

`DougTeamTexts.skillFiles` holds a house skill's other files by slug and by path relative to its folder
(`references/ritmo.md`). A folder of the material gives them from every `.md`, `.txt` or `.json` beside `SKILL.md`
(`textsOfFolder`); a bundle may carry them, and one that doesn't reads exactly as before. Paths are kept only when they
stay inside the skill's folder (`safeSkillFilePath`: relative, no `..`, no backslash).

They are read only from the server's memory (`houseSkillFiles`, `houseSkillFileBody` in `protected.ts`), and every one
of them is fingerprinted with the rest of the material, so a reply that copies a reference is withheld like one that
copies a skill (`copiesHouseMaterial`, doug-0063 §2). `assertNoHouseMaterialLeak(text, hasHouseAccess)` gives the same
verdict, with the line to say instead, to anything about to write text out where the writer read the material.

### 3. In the image

The build (`doug-team-image.ts`) takes, in this order:

- `.doug-texts/texts.enc`, already sealed: copied to `/usr/local/share/talos/doug-team-texts.enc` without being
  opened (the build never holds the key). A file there that isn't sealed is refused and the image goes without the team.
- `.doug-texts/texts.json`, the cleaned bundle of doug-0063's addendum, under the same rules. With
  `DOUG_TEAM_SEAL_KEY` set for the build it is sealed into `doug-team-texts.enc` and never written readable; without
  it, it goes in as before.

`doug-team-texts.status` says which, in one line. The source offered (doug-0125) leaves out any `doug…texts….json` or
`….enc` file and any `texts.enc`, wherever a commit put one, beside the `doug-texts` folder it already left out.

### 4. Opening it at boot

`dougTeamTextsSource` prefers the image's sealed file to its readable one. `loadDougTeamTexts` reads a sealed answer
from an `https://` address or a file the same way, and opens it in memory with:

1. `DOUG_TEAM_TEXTS_KEY`, when the operator has it; on the relay's own server, the key it hands out
   (`DOUG_CRAFT_RELAY_KEY`) opens its own image.
2. Else, on a server reaching Doug Wallet through TALOS's relay, the key the relay hands it. The boot doesn't wait:
   the server starts without the team and asks `POST /api/wallet-relay/v1/craft/unlock` behind it
   (`unlockDougTextsThroughRelay` in `apps/server/src/start.ts`), once a minute while the relay is away, at most ten
   times, and never again after a refusal. Once the texts are in memory, the rows made before the material was kept by
   reference are turned into references (`protectHouseMaterial`), as the boot does for readable texts.
   It asks for one of its workspaces (the oldest, `x-talos-org`), and waits while it has none: the relay unlocks
   only for an installation with a workspace, a limited number of times an hour, and counts each unlock for its
   operator (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-05).
3. Else the team is not offered, and the log says the bundle needs `DOUG_TEAM_TEXTS_KEY` or a relay unlock key.

Nothing opened is written to disk, and the key is never logged. (The key itself is kept sealed since the second
addendum of 2026-12-05, below, which also replaces this section's rule for asking again.)

### 5. The relay's unlock

`apps/server/src/routes/wallet-relay/craft.ts`, on the relay's router, so behind its installation authentication and
its blocklist (doug-0135 §5): a registered installation that isn't cut off gets `{ key, ttlMs }` with
`cache-control: no-store`, at most 30 times a minute each; without `DOUG_CRAFT_RELAY_KEY` the answer is 404
`craft_unavailable`. Cutting an installation off at the relay cuts off its next unlock too.

### 6. The video studio

- **Animated style templates.** Before an agent edits a video it offers the house's editing styles as a live block
  (ADR 0113): each one a house editing skill with a moving preview, its aspect, what it suits and the techniques it
  uses; the person's pick comes back as their own message and the agent edits with that skill. The previews are the
  web app's static files; the craft behind each one stays in the sealed material.
- **The timeline panel.** A reviewed video's version (doug-0007) may carry the edit as a multi-track timeline, laid out
  as a non-linear editor shows it: video, motion, text, effects and sound tracks, clips with their speed ramps, camera
  moves, effects and transitions, and markers for cuts, hooks and beats. The editing agent writes it as plain data,
  checked once by the server and never run; reviewers read how the cut was made beside the player, and the agent picks
  the edit up again from it for the next version. It names techniques and timings, never the skill's text.

## Consequences

- The published image no longer publishes the craft when it is built sealed: what it carries is unreadable without a
  key the relay holds. This narrows doug-0063's addendum of 2026-12-03 ("the texts are public in the image") to images
  built without a sealing key.
- A self-hosted server needs its relay (or its own key) to offer the team. One that turned the wallet relay off and has
  no key goes without the team, and says so.
- **What this does not cover.** The key reaches every registered installation's memory, and a server's operator can
  read its own process's memory: sealing keeps the craft out of the image and out of casual reach, not out of a
  determined operator's. Computers and text written elsewhere stay as doug-0063 §6 says. Texts already published
  readable can't be taken back.
- Rotating the key is a new sealed image and a new `DOUG_CRAFT_RELAY_KEY` together; an older image then fails to open
  and goes without the team until it updates.

## Addendum 2026-12-05: a team that is away says so

A self-hosted test showed that a server whose relay was off or away left the Doug team out of every screen with no
word, and gave up asking after ten tries until the next restart.

- The server keeps why (`dougTeamTrouble`): `opening`, `relay_unreachable`, `relay_refused`, `relay_off` or
  `unreadable`, and says it in its log. A server never given the texts (`DOUG_TEAM_TEXTS=off`, an image without them)
  says nothing: it was never offered.
- A relay away is asked again every minute, then every ten, for as long as the server runs; a 5xx or 429 on the way
  is the relay away, not a refusal. A person who tries again has it asked at once. A refusal, and a key that doesn't
  open the bundle, stay so until a restart.
- `GET …/team-templates?with=doug` answers `dougUnavailable { cause, retrying }`: the first run and the team picker,
  web and phone, show the team with why and "Tentar de novo", over the other teams and Pular, asking again by
  themselves while the server does. `GET /api/instance` carries `dougTeamUnavailable`, and the installer's end says it.

## Addendum 2026-12-05 (second): an outage neither loses the team nor passes unsaid

A second self-hosted test showed that a server that had made the team and restarted with talos.app out of reach ran
its agents without their instructions and house skills, said nothing on their pages, and let one agent open another
skill and call it the missing one.

### Asking the relay

- Only two answers end the asking: the relay itself, in its own words, answering 401 or 403 (an installation it doesn't
  know, or cut off), and a key that doesn't open the image's bundle. No answer, a 5xx, a 429, a page from something in
  front of the relay and a relay that releases no key today are asked again for as long as the server runs, waiting 15 s
  and then twice as long each time up to 5 minutes. Every try says so in the log. A person's "try again" dials at once,
  even while the wallet remembers the relay as away.
- While the server has no workspace (the relay hands the key for one, doug-0135), it only checks that the relay answers
  (cause `no_workspace`, which the installer says as good news).

### The key kept sealed

- The key that opened the texts is kept in `instance_house_key` (one row), sealed with the installation's key like its
  other secrets (ADR 0007's envelope). It travels with backups and opens only with the same `AGENTES_SECRET`.
- A boot with a kept key opens the texts with it before the relay is asked, and the relay is asked behind: a relay out
  of reach no longer leaves the team away until its time limit (a self-hosted test measured about 16 s after a
  restart). A try that brings no key leaves the team on the kept one, and the relay goes on being asked until it
  answers.
- The relay turning the installation away drops the kept key and takes the texts out of memory at once.

### What people and agents are told

- `GET /api/instance` carries `houseTexts`: `ready`, `waiting` (why, and when it asks next) or `refused`.
- Without the texts, the pages of agents and skills made from them say so, web and phone, and who manages agents sees
  a notice on top. The agent itself reads which instructions and house skills it is without, that no other skill is
  one of them, and to say so (`houseAwayBlock`); `load_skill` on one of them answers the same.
- Each screen says it once: on a page that says why itself, with "Tentar de novo" for who may ask, the notice on top
  steps aside, and the phone's open "Hoje" leaves what stopped to its row.
- What the agent reads is only words, and a self-hosted test had one answer a request for an absent house skill as if
  it had it. So the server marks the first reply made without the material in each conversation, once per absence
  (`meta.houseAway`, a routine's report too), and the apps say it in one line under that reply. The agent is also told
  to say it in its first sentence.
- In the team pickers the Doug team is a card that can't be picked, with why and "Tentar de novo". The business teams
  kept in code are marked as basic versions, and while the team is on its way `use` makes one only with `basic: true`.
- The installer ends with the team ready, ready to come with the first account, or not open yet and what to check.

### What this changes of the sealing

- The operator of a self-hosted server can now open the key from their own database as well as read it from memory.
  §Consequences already gives the operator the texts in memory; this adds that a server cut off from the relay keeps
  opening its image's texts until it next reaches the relay and is refused. A revocation reaches an installation only
  when it talks to the relay.
- Rotating the key is unchanged: a new image doesn't open with the kept key, and the relay's new one replaces it.

## Addendum 2026-12-05 (third): one answer for one screen

A self-hosted test showed the first run offering the Doug team beside business teams marked "basic version, without the
Doug team", until a reload: the screen reads the gallery and `?with=doug` at once, and only the second waited for the
texts to open.

- The gallery of a team's workspace waits for the same try as `?with=doug` while the team is away.
- The apps read a gallery still marked basic again once `?with=doug` answers with no `dougUnavailable`, which also
  covers a try longer than the wait and an answer already on the screen.
- `use` with `basic: true` makes the team kept in code, the one the card showed, even if the texts opened since.

## Addendum 2026-12-06: a server built from the repository fetches the sealed bundle

The texts are never in git (docs/adr/doug-0063-protected-house-material.md) and only the published image carries the
sealed bundle, so a person who cloned the official repository and ran the server never got the Doug team, and was told
nothing: no source, no trouble, and the first run showed the basic teams kept in code.

- **The relay serves the sealed bundle.** `GET craft/bundle` at the wallet relay (`apps/server/src/routes/wallet-relay/craft.ts`),
  beside `POST craft/unlock` and behind the same `requireOrg`, answers the sealed file the relay's own image carries
  (`BUNDLED_DOUG_TEAM_TEXTS_ENC`, or a `DOUG_TEAM_TEXTS` file that is sealed) as `application/octet-stream`, held per
  installation (`WALLET_RELAY_CRAFT_BUNDLE_LIMIT`) and for every installation together. Only sealed bytes leave: texts
  that are plain JSON, a folder or an address, or a relay with no key to hand out (`DOUG_CRAFT_RELAY_KEY`), answer
  `404 craft_unavailable`. The bundle is useless without the key, which `craft/unlock` still gates per installation;
  serving it changes nothing of who can open it.
- **A server with no texts source fetches it.** When `dougTeamTextsSource` finds nothing and `DOUG_TEAM_TEXTS` isn't
  `off`, a server whose wallet relay is on (`walletModeOf` is `relay`) hands the unlock a `fromRelay` source
  (`dougTextsWithoutSource` in `apps/server/src/doug-texts-unlock.ts`): each try fetches the bundle (once per process,
  for the same workspace the key is asked for), then asks for the key and opens it in memory, with the same waits,
  retries and troubles as §5 and the addenda of 2026-12-05 (`opening` meanwhile, `no_workspace`, `relay_unreachable`,
  `relay_refused`; the relay's own 401/403 ends the asking). The bundle is kept sealed under `FILES_DIR/.house/` when
  there is one, so a restart with the relay away opens it with the kept key; without `FILES_DIR` it lives in memory.
- **Without the relay, people are told.** A server with no source and no relay sets `relay_off`, so the apps show the
  team as away instead of leaving it out in silence. `DOUG_TEAM_TEXTS=off` stays the one explicit opt-out: no team and
  nothing said.
- The bundle a server keeps is the one of the relay's image when it was fetched; a newer one comes with the next boot
  that reaches the relay. `dougTextsState`, `houseTexts` in `/api/instance` and the operator's contract are unchanged.
