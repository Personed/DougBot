# doug-0063: Updating a self-hosted server from the app

Status: accepted. This instance's own. 2026-11-23. Builds on docs/adr/doug-0044-talos-official-repo.md (the published
image), docs/adr/doug-0055-plug-and-play-install.md (the self-hosted install), ADR doug-0005 (restart at a stopping
point) and ADR 0060 (the installation's pinned owner).

## Context

The official repository is public and its production server publishes `ghcr.io/talosapp/talos` after each healthy
deploy, tagged `doug-<commit>` and `latest`. A self-hosted server still updates only when its owner runs
`docker compose pull && docker compose up -d` by hand, so most installs fall behind, and nothing in the app says a
newer TALOS exists. Code editors put that news at the foot of their sidebar, beside a usage meter, and the owner asked
for the same.

## Decision

**The image says which commit it is.** The Dockerfile takes a `DOUG_COMMIT` build argument (production's update script
passes `git rev-parse HEAD`) and sets it as an environment variable, read by the config like any other. The argument
comes last, so it never costs the layers above their cache. An image built without it doesn't know its version.

**The server compares, it never updates itself.** `packages/engine/src/server-update.ts` reads the newest published
image (`UPDATE_IMAGE`) from its registry without an account: the anonymous pull token, the multi-platform index, this
machine's platform's manifest, then its config's `DOUG_COMMIT`. Attestations (platform `unknown`) are skipped. It is
read when the owner's app asks, at most every 3 hours. A newer commit is "available". A server that doesn't know its
own commit is offered any image that says one. What changed comes from GitHub's public compare between the two commits
(`SOURCE_URL`), merges left out, the 12 newest first.

**A machine updater does the swap.** A container can't replace itself, and handing it the Docker socket would give the
app root on the machine. `deploy/update/doug-update.sh`, run every minute by a systemd timer it installs, talks to
the server only through `docker compose exec`, in a folder of the files volume (`FILES_DIR/.doug-update`): it writes
`agent` (its heartbeat) and `status`, and takes `request`, which the server writes when the owner asks. One update:
pull the image (nothing more when it is the same), back the database up (`pg_dump`, the last 7 kept), tag the running
image `talos-previous`, SIGUSR2 and wait for `restart: ready` on `/api/health` (ADR doug-0005, 15 minutes at most),
`docker compose up -d`, and if the container isn't healthy in 3 minutes, tag the previous image back and bring it up.

**Only the installation's owner, only where it works.** `GET`/`POST /api/app/server-update` answer the pinned owner
(the usage report's rule, ADR 0060) on a Docker install with `FILES_DIR` and `UPDATES` on, never on TALOS's own
servers, and 404 everyone else. The request is refused without a newer image or a live updater. Without the updater,
the dialog shows the two commands that install it.

**At the sidebar's foot.** A row of bare 32px icons: Uso (Configurações › Uso, every member) and, at the far end in
the accent, the owner's update while there is something to install or an update to follow. The rail keeps both in its
card. The dialog says the version change, one sentence about the backup and the stopping point, what changed, and
"Atualizar agora". While an update runs the app asks every 10 seconds.

## Consequences

- Servers built before this change don't know their commit: the first published image that carries one is offered to
  them, and from then on the comparison is exact.
- Production builds from source with its own script and publishes the image, so it never sees the button. That script
  passes `DOUG_COMMIT` to its build.
- A fork running its own image sets `UPDATE_IMAGE` and `SOURCE_URL`. `UPDATES=off` turns the check and the button off.
- The script leaves a runner on the same machine as it is. A later change can run the server's `install.sh
  --when-idle` after a swap, as production's script does.

## Addendum 2026-12-05: the setup command works on today's install

The command the dialog shows downloads the script under `sudo` too: the folder of an install made as the administrator
is root's. The script finds the app's service (`talos`, or `agentes` on an install made before the name) instead of
assuming the old one, under which it answered nothing on a newer install, and dumps the database by the names in its
own environment.
