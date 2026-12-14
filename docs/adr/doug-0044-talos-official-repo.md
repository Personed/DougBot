# doug-0044: TALOS's official repository, by invitation, and the forks under it

Status: accepted. This instance's own. 2026-11-20. Builds on ADR 0002 (no private in-process module), ADR 0152 (the
push relay), ADR 0180 (contributions and their license) and SYNC-DOUG.md (how this fork follows agentes.chat).

## Context

TALOS lived in one private repository that was at once the product and one company's own setup: production
(talos.app) followed its `main`, and nobody else could install it, run it or send a fix. The goal is to let invited
people self-host TALOS with one command, use the same phone app, and send pull requests that reach everyone, while
the company that started it keeps changing its own copy freely.

What stood in the way, in the code:

- `curl -fsSL https://talos.app/install | sh` installed agentes.chat, not TALOS: the installer ran
  `@agenteschat/setup` from npm, whose image is `ghcr.io/agentes-chat/agentes:latest`, and the compose file defaulted to
  the same image.
- `SOURCE_URL` (AGPL-3.0 section 13) pointed at agentes.chat's repository, which has none of TALOS's changes.
- Phone pushes from a self-hosted server went to agentes.chat's relay, which signs for agentes.chat's apps, not
  TALOS's.
- Pull requests were asked to accept Codari's CLA (ADR 0180), which licenses contributions to Codari, not to TALOS.

## Decision

**Three levels, each following the one above it every day.**

```
agentes.chat (public)                   upstream of everything
  └─ TALOSAPP/talos (private)      TALOS's official repository: pull requests from everyone land here
       ├─ talos.app                   the shared server, running its main
       ├─ every self-hosted TALOS     installed from talos.app/install, updated from its image
       └─ a private fork (the Zim's)    a company's own changes; follows the official main
```

- The official repository belongs to a GitHub organization, so an invited person gets read access, forks, and sends a
  pull request; only maintainers merge. A fix good for everyone goes there; a change for one company only goes to that
  company's fork.
- `.github/workflows/acompanhar-oficial.yml` is the same file at every level: in the official repository it follows
  agentes.chat, in any other it follows the official one, reading it with the fork's `TALOS_OFICIAL_TOKEN` secret
  (contents: read). It merges, runs the quality gate and moves `main` only when the gate passes, as before.

**One install command, TALOS's own.**

- The image is `ghcr.io/talosapp/talos`. It is published by talos.app's own daily update once the new build
  runs healthy there, so what people install is what the shared server already runs. It is private while the
  repository is: the installer signs Docker in to `ghcr.io` with the invited person's GitHub user and a token that reads
  packages (`--github user:token`, `TALOS_GITHUB`, or asked on the terminal, never printed), once.
- The setup is the image's own: the Dockerfile builds `packages/setup` into the web app's folder and the server serves it
  at `/install/setup.js`; `install.sh` downloads it from the server it came from instead of npm. Its constants
  (`INSTALL_URL`, `IMAGE`, `GUIDE_URL`, `ISSUES_URL`) are TALOS's, the compose file's default image too, and its words
  say TALOS (`brandText` in `packages/setup/src/lib.ts`, the same rule as `@talos/i18n`'s, copied because the MIT
  package bundles none of the AGPL workspace).
- `SOURCE_URL` defaults to the official repository.

**The phone app is the same for everyone.** The TestFlight build points at talos.app; a self-hosted person picks
"Seu servidor" and types their address. Pushes from a self-hosted server go through TALOS's relay on talos.app
(`PUSH_RELAY_URL` default), which needs talos.app to run with `PUSH_RELAY_SERVE=on` and the app's APNs and Firebase
keys.

**Contributions are signed off, not licensed to Codari.** Codari's CLA bot runs only in agentes.chat's own repository;
TALOS asks every commit of a pull request from a fork for a `Signed-off-by` line (the Developer Certificate of
Origin, `.github/workflows/dco.yml`). Contributions come in under AGPL-3.0, as the rest of the code. Taking contributions
under other terms, a commercial license included, would take a contributor agreement of TALOS's own: a new decision.

## Consequences

- Invited is not secret: whoever receives the code receives it under the AGPL and may pass it on. And talos.app,
  being open to people who were not invited, owes its users the source (section 13): the repository stays private only
  while every person on talos.app can get access to it on request, and opens when that stops being true.
- The image is built for amd64 and arm64 from talos.app's machine (addendum 2026-11-23 below).
- Pull requests from forks run the CI only after a maintainer approves them, and never on the machine that runs
  production.
- A company fork changes what it wants, but each change it keeps that the official one doesn't have is a conflict the
  daily merge may meet; what is good for everyone moves up.

## Addendum 2026-11-20: nothing of the upstream brand reaches a person

The official repository's owner decided that a person (someone using TALOS, installing it, or reading its
repository) sees only TALOS: its name, its domain (`talos.app`), its icons, its screens and its folder and program
names. The project it is based on is named in exactly these places, which the license asks for: the README's About
line, `NOTICE`, `LICENSE`, the desktop app's About box ("Based on agentes.chat by Codari Global, LLC") and the about
pages' "based on" link (`DOCS_SITE` in `packages/i18n/src/docs.ts`, used for nothing else). Upstream's own legal texts
(`TRADEMARKS.md`, `COMMERCIAL.md`, `CLA.md`) stay in the tree as they came, linked from nothing of ours.

- **Words** a person reads go through the brand layer (`brandText`/`brandTree`): the shared strings already did; the
  desktop and phone apps' own strings now do too (`apps/desktop/src/i18n/index.ts`, `apps/mobile/src/i18n/merge.ts`),
  so every language reads "TALOS" without editing the translation files. Strings built in code say "TALOS".
- **Addresses** are ours: help, docs and download on `talos.app` (`BRAND_SITE`, `docsUrl`), the installer
  `https://talos.app/install`, the image `ghcr.io/talosapp/talos`, the repository `TALOSAPP/talos`, the
  desktop releases' default repository, the feedback inbox, the usage report's address and the outbound
  `User-Agent`/`Referer`. The usage report has no collector on talos.app yet: until one exists, reports sent there
  are dropped (the sender logs at debug level only). Relayed feedback is off by default (`FEEDBACK_RELAY`): talos.app
  takes it (`POST /api/feedback/inbox`) only once its `FEEDBACK_EMAIL` is set.
- **Pictures** are the Doug's: the terminal logo of both installers (`packages/setup/src/term.ts`, `term-sh.ts`, its
  head from the drawer's `CABECA`, `packages/ui/test/logo-mark.test.ts` holds them equal), the macOS .dmg background,
  the Windows installer (already), the release notes' first-open picture.
- **Release files** are named `TALOS_<version>_…`; the server still finds releases published as `agentes_<version>_…`
  (`findAsset` in `apps/server/src/routes/desktop.ts`).
- **Not renamed**, because no person sees them and renaming them would make every daily merge with upstream conflict:
  code identifiers, header names (`X-Agentes-*`), `AGENTES_*` variables, storage keys, the database's name and user,
  crate and module names, comments, the `agenteschat://` link scheme (the server trusts it for sign-in, OAuth returns
  and QR codes; the apps register `talos://` first) and `/api/instance`'s `name` (the apps check it).
- **Folders and the command on people's computers** (second step): a new install goes in `/opt/talos` (root) or
  `~/talos`, and an install made before keeps its `/opt/agentes` or `~/agentes` (`install.sh`; never one the original
  project made, addendum of 2026-12-08). Agents' own folders
  go under `~/talos` on a computer connected now, under `~/agentes` where it already exists (`defaultWorkBase` in
  `apps/server/runner/config.ts`), so no agent loses its folder. The runner's installer also puts `talos-runner`
  beside `agentes-runner` (a link; `talos-runner.cmd` on Windows) and names that one. The apps still show
  `agentes-runner` in the commands they print, since a computer installed before has only that name until it is
  installed again. Not renamed: the runner's home (`~/.agentes-runner`, `/var/lib/agentes-runner`), its services
  (`agentes-runner.service`, `chat.agentes.runner`), the compose service `agentes` and the Tailscale name `agentes`
  (the compose file's default; changing it would move every existing server to a new address).

## Addendum 2026-11-23: one image for amd64 and arm64

The image was published for amd64 only, the platform of talos.app's machine, so `curl -fsSL https://talos.app/install
| sh` failed on arm64 servers (Oracle Cloud's Ampere A1, among others) with `no matching manifest for linux/arm64/v8`, and
the amd64 image under QEMU crashed at boot (`Bun … Linux x64 … panic(main thread): abort() called`). The CI's
multi-platform build doesn't help here: it publishes upstream's names and, in this private repository, only on version
tags and only when Actions run at all.

- **The Dockerfile builds any platform from any machine.** Its `build` stage runs on the building machine's platform
  (`--platform=$BUILDPLATFORM`): it installs, builds the web app, the runner and the setup there, then installs the
  packages again for the image's platform (`bun install --cpu=x64|arm64 --os=linux --ignore-scripts`; every native
  part in the lockfile is a prebuilt per-platform package). The image's stage only runs apt and copies the build, so
  Bun never runs under emulation; apt does, through the kernel's QEMU (`qemu-user-static`).
- **`deploy/publish-image.sh` publishes.** talos.app's update runs it once the new build runs healthy there, instead
  of pushing its own one-platform image: one `docker buildx build --platform linux/amd64,linux/arm64 --push` in a
  builder of its own, tagged `doug-<commit>` and `latest`, then a check that `latest` lists both platforms. A machine
  without the emulation for arm64 gets the command that installs it, and nothing is pushed.
- Until talos.app's update calls it, `latest` stays amd64 only: wiring it is a change on that machine, made by its
  maintainers.

## Addendum 2026-12-04: the installer and the setup speak Portuguese

`curl -fsSL https://talos.app/install | sh` asked every question in English. TALOS's people are in Brazil, and
someone who never set up a server stops at the first English question.

- **Two languages, Brazilian Portuguese and English**, in both parts: `install.sh` and the setup. Everything a person
  reads from them is in the layer: questions, options, help, errors, the plan, the `.env`'s header and the end with the
  address and what to do next.
- **Which one**, first match: `--lang pt|en`; `TALOS_SETUP_LANG` or `TALOS_LANG`; the computer's locale, read as
  POSIX does (`LC_ALL`, then `LC_MESSAGES`, then `LANG`): a Portuguese locale gets Portuguese, one of another language
  English.
- **A locale that names no language (unset, `C`, `C.UTF-8`, `POSIX`) gets Portuguese.** That is what a new server, a
  container or cloud-init often has, it says nothing about who is reading, and the people who arrive through
  talos.app are Brazilian: someone who reads English pays one `--lang en`, while the other default would leave the
  person this is for with English they can't read. A server whose image sets `en_US.UTF-8` does name a language and
  gets English, whoever rents it; `--lang pt` is the way there.
- **The words stay in the setup.** `packages/setup` is MIT and bundles nothing of the AGPL workspace, so it doesn't use
  `@talos/i18n`: `src/text/en.ts` and `src/text/pt.ts` hold the same keys (the type and a test hold them together),
  `src/lang.ts` chooses. `install.sh` has no catalog: each line is written in both languages side by side
  (`pick "English" "Português"`), and a test holds that nothing is said outside `pick` and that both sides carry the
  same values. A test holds the shell's choice equal to the setup's.
- **What scripts read doesn't change with the language:** option names and their values, `--json`'s keys and each
  failure's `check`. `y` and `n` answer yes-or-no questions in both languages, so piped answers hold; Portuguese takes
  `s`, `sim` and `não` too. A script that matched an English sentence of the setup has to pass `--lang en`.
- **The root run speaks the same language:** when the installer runs itself again with `sudo`, which may drop the
  locale, it passes `--lang`.
- **Not translated:** what other programs print under a wait or above a failure (Docker, apt, Homebrew, the installer
  of the agents' computer, the server's log), and the labels of screens that are in English (Tailscale's console,
  Docker Desktop's settings).

## Addendum 2026-12-05: Tailscale is no longer the default, and one that fails leaves TALOS up

The setup offered Tailscale as the recommended default, and started it before the app. Whoever accepted it and didn't
finish the sign-in (it needs an account on a third party's service, which most first installs don't have yet) ended with
nothing: no app, no `localhost:3000`, no agents' computer, and a `.env` that took the next run back to Tailscale.
Without a terminal (cloud-init, a CI job) the default stopped at once for want of a key.

- **The default is this machine only.** A `.env` that says a way in keeps it, and `--tailscale-key` without `--network`
  still means Tailscale. The order of the three answers is unchanged, so piped answers hold. The price, accepted: on a
  server the person comes in through an SSH tunnel, and the phone can't until the setup runs again with Tailscale or a
  domain; the ending says so. A public domain can't be the default: it needs a domain, its DNS and ports 80 and 443.
- **Tailscale that doesn't come up has the domain's way back.** Where it wasn't the way in yet, any failure (no link,
  nobody signing in, a refused key, an approval, a setting or a certificate that never comes) removes its containers,
  puts back the way in from before or this machine alone, starts TALOS, sets up the agents' computer, and ends on what
  failed, the tunnel and how to try again (exit code 1, the failure's `check`). A server already on its tailnet (the
  profile on and a `ts.net` address) is never taken off it.
- **`.env` says Tailscale once it works.** Until the server is on the tailnet, Compose reads `COMPOSE_PROFILES`,
  `DOMAIN`, `TS_AUTHKEY` and `TS_EXTRA_ARGS` from the setup's environment, which wins over the file.
- **A run stopped midway takes back what it started.** Ctrl-C, or the session closing, removes the sign-in container and
  the service the attempt started, restores `.env`'s way in and says how to install without Tailscale. Every run also
  removes a sign-in container left behind: its link would still add the server to a tailnet.
- **Not done:** leaving the wait for the sign-in without Ctrl-C (an Enter that goes on without Tailscale).

## Addendum 2026-12-05: the default sender follows the domain

A self-hosted test changed domains by running the installer again and invitations kept going out from the one before:
`EMAIL_FROM` was written once and never looked at again, and a run whose email is already set up asked nothing about it.

- **Whose sender it is, noted.** Beside `EMAIL_FROM` the setup writes `EMAIL_FROM_DOMAIN`: the domain whose default
  sender (`ping@` it) it put there, empty for one the person chose. On an install from before the note, a sender in
  the default's shape at `.env`'s `DOMAIN` counts as the default, and is noted before a way in without a domain takes
  `DOMAIN` out.
- **A default follows a new public domain**, and the setup says so. A chosen sender stays; where it isn't at the new
  domain the setup says that too, and `--email-from` changes it, now also over one `.env` already has.
- **A domain that doesn't go live** puts back the sender of before with the way in.

## Addendum 2026-12-07: the backup and speech images are TALOS's too

The compose file's `backup` and `speech` profiles still pulled `ghcr.io/agentes-chat/backup` and
`ghcr.io/agentes-chat/speech`: images the project this one comes from builds from its own copy of `deploy/backup` and
`deploy/speech`, on its own schedule. A self-hosted server that turned either on ran code nobody here had checked,
changed whenever that project published.

- **Published by talos.app's update.** `deploy/publish-service-images.sh` builds `ghcr.io/talosapp/backup`,
  `ghcr.io/talosapp/speech` and the meeting bot's two (doug-0126) for amd64 and arm64 from the commit talos.app
  runs, tagged `doug-<commit>` and `latest`, after the app's image (`deploy/publish-image.sh`). One that fails doesn't
  hold the others back. `deploy/publish-meeting-images.sh` stays as a name for the meeting bot's two.
- **The compose file pulls them.** `TALOS_BACKUP_IMAGE` and `TALOS_SPEECH_IMAGE` default to TALOS's; the
  updater brings that compose file to every server it keeps up to date.
- **An older `.env` follows.** The setup replaces an image of the original project held in `TALOS_BACKUP_IMAGE` or
  `TALOS_SPEECH_IMAGE` with TALOS's (`ownImageEntries`) and never carries one over from the `AGENTES_` names
  (`legacyEntries`), as with the app's image.
- **Not changed:** the CI's own image jobs, which only run for the original project (a public repository or a tag),
  keep its names; a server with `AUTO_UPDATE=off` and an older compose file keeps the images it names until its compose
  file is replaced.

## Addendum 2026-12-08: a folder the original project made is left as it is

The original project installs in the same folders TALOS used before the rename (`~/agentes`, `/opt/agentes`), so
`install.sh` took a person's agentes.chat install for one of TALOS's, and the setup replaced its compose file with
TALOS's so that TALOS's image ran there (2026-12-06). That image then met the original project's database, and the
two databases can no longer be one: both histories have a migration `0281` of their own since 2026-11-17, so TALOS's
boot guard (`packages/db/src/migration-guard.ts`) refuses it at every start, and the person was left with neither
server running.

- **The installer looks before it takes the folder.** `talos_folder` in `install.sh` takes `~/agentes` or
  `/opt/agentes` only when its compose file doesn't name the original project's app image; otherwise it says that
  folder stays as it is and installs in `~/talos` or `/opt/talos`, beside it.
- **The setup changes nothing there.** A compose file naming that image stops the setup before any question and before
  `.env` is written (`upstreamFolderProblem`), with the way out: a folder of TALOS's own. The replacement of
  2026-12-06 is gone; replacing the original project's images held in `.env` (`ownImageEntries`) stays.
- **A folder already converted says why.** The boot guard's refusal of another lineage's database (`other_build`, or
  `changed` when both have the same number of migrations) is read from the app's log (`diagnoseAppLogs`) and said with
  its fix: stop it, install with `--dir ~/talos`, and how to put the original project's compose file back.
- **Side by side, on a port of its own.** With no `HOST_PORT` in `.env` and another program on 3000 (the original
  project's app, often), the setup takes the first free port above it, writes it with the local address and says so
  (`freeHostPort` in `cli.ts`); a folder whose own app holds 3000 keeps it. Caddy and Tailscale reach the app inside
  Compose's network, so only the machine's port moves. Ports 80 and 443 can't be shared: a domain on both servers is
  still refused with the program that holds them (`portBusy`).
- **Not done:** carrying a workspace from the original project's database into TALOS's.
