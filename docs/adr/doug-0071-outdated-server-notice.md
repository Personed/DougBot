# doug-0071: Telling a self-hosted server it is outdated

Status: accepted. This instance's own. 2026-11-27. Builds on docs/adr/doug-0063-update-from-the-app.md (the image's
commit, the owner's update button) and docs/adr/doug-0044-talos-official-repo.md (the published image).

## Context

The product lives in the server: the desktop app loads the server's own site, and the phone app reads its API. A
self-hosted server that stays old keeps its people on old features however new their apps are. The desktop app
updates itself, so a person saw a new app version and none of what came with it, and nothing told them why.

The update button of doug-0063 doesn't reach most people: it shows only to the installation's pinned owner, only on a
Docker install with `FILES_DIR`, as a small arrow at the sidebar's foot, and it reads the newest image from its
registry anonymously, which fails whenever that image needs a sign-in. A server older than that change has no button
at all.

## Decision

**TALOS's own site says what is newest.** It runs the newest server, so `GET /api/server/latest` answers with what it
runs itself: its version (`APP_VERSION`), commit (`DOUG_COMMIT`), date (`DOUG_BUILT_AT`, the commit's date, a new
build argument beside `DOUG_COMMIT` that `deploy/publish-image.sh` passes), what changed since the asking server's
commit (`?from=`, GitHub's compare, as doug-0063 lists it), and how to update: the guide (the public install page's "Upgrades" section, since the repository can be private)
and the one command, `docker compose pull && docker compose up -d`. Only TALOS's own servers answer it
(`isAgentesCloud`); every other server and a server whose image doesn't say its commit answer 404.

**Every other server asks once a day.** `apps/server/src/server-update-check.ts` looks every hour whether the check is
due (a day since the last, or this server changed commit since it asked) and asks `SERVER_UPDATE_URL`
(`https://talos.app`). The request carries only this server's commit. The answer is kept in
`instance_server_update`, one row for the installation, made through `EXTRA_COLUMNS`. A failed request still counts as
the day's check and keeps what was heard before. `SERVER_UPDATE_CHECK=off` turns it off; TALOS's own servers never
ask.

**Who can act hears it, until it is done.** `GET /me` carries `updateAvailable { current, latest, notes, howTo }` for
whoever owns or configures a workspace on the server (or is its pinned owner), while the stored newest commit differs
from the one the server runs. `GET /api/instance` is public and never says. The comparison is made on each read
against the running commit, so updating takes the notice away at once. A server that doesn't know its commit is never
told (addendum 2026-12-06).

**Always shown.** The web app (and so the desktop app's window) puts a line on top of the work area, with the newest
version, "Como atualizar" (the command, what's new, the guide) and a ×. The × hides it only until the page loads
again: kept in memory, never in storage, so it can't be hidden for good. The phone shows a row in Você under the
workspace. Members who can't act see nothing.

## Consequences

- The newest is what TALOS's site runs. Its image is published after it runs healthy there (doug-0063), so for a
  short while the notice can name a version whose image isn't pushed yet, and a pull then brings nothing new.
- Servers built before this change can't show the notice: their people learn of it when they next update by hand.
  Servers from here on will.
- A fork that publishes its own server turns the check off (`SERVER_UPDATE_CHECK=off`), or answers
  `/api/server/latest` from a site of its own and points `SERVER_UPDATE_URL` at it.
- The desktop app's Preferences don't show the server's state: they read only the public `GET /api/instance`, and the
  notice is not public. The window's own banner says it.
- doug-0063's update button stays as it is; where it works, the owner can update in one click from the sidebar.

## Addendum 2026-12-04: one name for a version

A self-hosted test saw the server call itself "0.1.2" (its package's version) while the notice of a newer one read
"2026.12.04-…". Where a deploy sets no `APP_VERSION`, a built image now names itself from `DOUG_BUILT_AT` and
`DOUG_COMMIT` as releases are named (`2026.12.04-132086b`): in `GET /api/instance`, `/api/health` (the installer's "up"
line), About, error reports and the notice's current version. An image without them keeps the package's version.

## Addendum 2026-12-05: "Atualizar" always says what to do

The app learns of a newer image from the registry (`GET /api/app/server-update`, doug-0063) before the daily check
fills `GET /me`'s notice. In that window, with no updater on the machine, the phone's "Atualizar" opened a window that
repeated the card's sentence over "Fechar". `GET /api/app/server-update` now carries the same `howTo` as the notice
(the command for this install, its version's pin taken out first where it holds one, and the guide), and the phone
takes it from the notice, else from that answer, else TALOS's guide's compose command: the app is often newer than
the server it asks.

## Addendum 2026-12-05: the commands as the person runs them

An install made with sudo (`/opt/talos`) keeps its folder and `.env` to the administrator, so the plain command
answered "permission denied" with no word of why. The words over every command that updates a server (held on a
version or not) and the guide's "Upgrades" now say to put `sudo` before each `docker compose`.

## Addendum 2026-12-06: no commit, no notice

A server run from source has no `DOUG_COMMIT`, and it showed "TALOS … is here, your server doesn't run it yet"
while it ran that very code. Images have carried their commit for a long time, so "a server whose image doesn't say
its commit is older than any that does" now mostly caught servers that can't know. Without a known commit
`serverUpdateNotice` says nothing, whatever the stored newest version and the build's date: the notice only speaks
when it can compare two commits.
