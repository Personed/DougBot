#!/bin/sh
# TALOS's updater (docs/adr/doug-0077-self-host-updates.md): the compose file's `updater` service, keeping a
# self-hosted server on the fork's edge image. Every AUTO_UPDATE_EVERY minutes it pulls the app's image; when
# that brings a new one it downloads the compose file again, migrates while the running version still serves,
# announces the restart (SIGUSR2, docs/adr/doug-0005: agents stop at their next step), swaps the app once nothing long
# runs and goes back to the version before when the new one isn't healthy, never trying that one again.
#
# This file travels inside docker-compose.yml (the `updater-script` config, which people download alone):
# `bun run sync:updater` copies it there after every change. POSIX sh and busybox: it runs in the docker:cli image.
# The same on every machine Docker runs TALOS on: Linux, a Mac (Docker Desktop, OrbStack, Colima) and Windows
# (Docker Desktop, from WSL 2 or from PowerShell).
set -u

EVERY=${AUTO_UPDATE_EVERY:-5}
COMPOSE_URL=${AUTO_UPDATE_COMPOSE_URL:-https://raw.githubusercontent.com/Personed/DougBot/main/docker-compose.yml}
DEFAULT_KIRI_COMPOSE_URL=https://raw.githubusercontent.com/Personed/DougBot/main/deploy/kiri/docker-compose.yml
case $COMPOSE_URL in
*/docker-compose.yml) DEFAULT_KIRI_COMPOSE_URL=${COMPOSE_URL%/docker-compose.yml}/deploy/kiri/docker-compose.yml ;;
esac
KIRI_COMPOSE_URL=${AUTO_UPDATE_KIRI_COMPOSE_URL:-$DEFAULT_KIRI_COMPOSE_URL}
REF=${UPDATER_IMAGE:-ghcr.io/personed/talos:edge}
WHATSAPP_REF=${UPDATER_WHATSAPP_IMAGE:-ghcr.io/personed/whatsapp:edge}
BACKUP_REF=${UPDATER_BACKUP_IMAGE:-ghcr.io/personed/backup:edge}
COMPUTER_REF=${UPDATER_COMPUTER_IMAGE:-}
STATE=${UPDATER_STATE:-/state}
MOUNT=${UPDATER_PROJECT:-/project}
APP=${UPDATER_APP_URL:-http://talos:3000}
# The server lets go of a hold nobody followed with a restart after 30 minutes (RESTART_HOLD_MAX_MS).
HOLD_MAX=${UPDATER_HOLD_MAX:-1800}
TICK=${UPDATER_TICK:-10}

say() { printf '%s updater: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
short() { id=${1#sha256:}; printf '%.12s' "$id"; }
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
file_sum() { cksum "$1" 2>/dev/null | awk '{print $1 ":" $2}'; }

# Compose as the person runs it: their project, files and directory, read from this container's own labels. The
# directory is mounted at MOUNT and reached by its path on the host, so the paths Compose hands Docker are the host's.
self=${UPDATER_SELF:-$(hostname)}
label() { docker inspect --format "{{index .Config.Labels \"com.docker.compose.$1\"}}" "$self" 2>/dev/null; }
project=$(label project)
workdir=$(label project.working_dir)
files=$(label project.config_files)
if [ -z "$project" ] || [ -z "$workdir" ] || [ -z "$files" ]; then
  say "not started by Docker Compose, nothing to update"
  exec sleep 2147483647
fi
# Docker Desktop on Windows, run from PowerShell or cmd: the paths are the Windows side's (C:\Users\…), which only the
# Windows CLI translates. The directory is then reached at MOUNT itself: no service but this one mounts a path of it.
windows=
case $workdir in
[A-Za-z]:[\\/]* | \\\\*)
  windows=1
  list=
  rest=$files,
  while [ -n "$rest" ]; do
    one=${rest%%,*}
    rest=${rest#*,}
    one=$(printf '%s' "$one" | tr '\134' /)
    list=${list:+$list,}$MOUNT/${one##*/}
  done
  files=$list
  workdir=$MOUNT
  ;;
esac
if [ "$workdir" != "$MOUNT" ] && [ ! -e "$workdir" ]; then
  mkdir -p "$(dirname "$workdir")" && ln -s "$MOUNT" "$workdir"
fi
cd "$workdir" || exit 1
COMPOSE_PROJECT_NAME=$project
COMPOSE_FILE=$files
COMPOSE_PATH_SEPARATOR=,
export COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PATH_SEPARATOR
main_file=${files%%,*}
# The Kiri overlay is a second compose file beside the main one, at the documented name. Only the overlay's own
# leading comment marks it: variables alone, Kiri in a file's name, or a copied comment in an override never make an
# operator's own Compose file one the updater may overwrite.
kiri_file=
rest=$files
while [ -n "$rest" ]; do
  one=${rest%%,*}
  if [ "$one" = "$rest" ]; then rest=; else rest=${rest#*,}; fi
  [ "$one" = "$main_file" ] && continue
  case ${one##*/} in
  docker-compose.kiri.yml)
    if grep -q '^# Agent computers in Kiri (ADR 0279), over the install' "$one" 2>/dev/null \
      && grep -q '^[[:space:]]*MACHINE_PROVISIONING:' "$one" 2>/dev/null && grep -q '^[[:space:]]*KIRI_AGENT_IMAGE:' "$one" 2>/dev/null; then
      kiri_file=$one
      break
    fi
    ;;
  esac
done
mkdir -p "$STATE"

# Every core service except this one, the meeting sidecars (updated in their own idle-only pass, doug-0126) and the
# WhatsApp gateway (its own pass below).
services() { docker compose config --services | grep -vxE 'updater|meeting-bot|meeting-egress|whatsapp'; }

# A rollback moves the app and the WhatsApp gateway back together: the pair's versions are read as one.
rollback_services() { docker compose config --services | grep -vxE 'updater|meeting-bot|meeting-egress|whatsapp-db'; }

# The WhatsApp gateway, on in every install (docs/adr/doug-0001-whatsapp-numbers.md, addendum 2026-12-10), comes up
# after the app in a pass of its own: a gateway that doesn't start never sends the app back to the version before.
update_whatsapp() {
  if ! docker compose config --services | grep -qx whatsapp; then return 0; fi
  docker compose up --detach whatsapp >/dev/null 2>&1 ||
    say "the WhatsApp gateway didn't start, the app stays on the new version: docker compose logs whatsapp"
}

# Meeting sidecars update in a separate non-blocking pass only when idle (0 active calls), never rolling back `talos`.
update_meetings() {
  meeting_svcs=$(docker compose config --services | grep -xE 'meeting-bot|meeting-egress' || true)
  if [ -z "$meeting_svcs" ]; then return 0; fi
  if docker compose ps --quiet meeting-bot 2>/dev/null | grep -q .; then
    bot_health=$(docker compose exec -T meeting-bot sh -c 'wget -q -T 3 -O - http://127.0.0.1:8092/health 2>/dev/null || true' 2>/dev/null || true)
    case $bot_health in
    *'"busy":true'*)
      say "meeting-bot is in a call: skipping sidecar update until idle"
      return 0
      ;;
    esac
  fi
  # shellcheck disable=SC2086 # one word per service
  docker compose up --detach --no-deps $meeting_svcs >/dev/null 2>&1 ||
    say "meeting sidecars didn't update; the app stays on the new version"
}

# The app is back once /api/health answers; announced, it says `restart: ready` once nothing long runs there.
health() { wget -q -T 5 -O - "$APP/api/health" 2>/dev/null; }

hold_for_restart() {
  container=$1
  # Sent from inside the container. `docker kill` with a signal marks it as stopped by hand (the image names no
  # STOPSIGNAL for dockerd to tell them apart), and `restart: unless-stopped` then leaves it down after a reboot or
  # a crash should this update be cut short. PID 1 is Docker's init (`init: true`), which passes it to the server.
  if ! docker exec "$container" sh -c 'kill -USR2 1' >/dev/null 2>&1; then
    say "couldn't announce the restart, swapping now"
    return
  fi
  waited=0
  while [ "$waited" -lt "$HOLD_MAX" ]; do
    case $(health) in
    *'"restart":"ready"'*) return ;;
    esac
    sleep "$TICK"
    waited=$((waited + TICK))
  done
  say "agents still at work after $((HOLD_MAX / 60)) minutes, swapping now"
}

# The new compose file in place of the old, kept only when Compose reads it. It is downloaded into this service's own
# volume and written over the old file in place, so the file keeps its owner and mode: the directory is often a
# person's, not root's, and a file there is written only with DAC_OVERRIDE (the compose file's cap_add).
fresh_compose() {
  if [ "$(lower "$COMPOSE_URL")" = off ]; then return 0; fi
  fresh=$STATE/compose.new
  if ! wget -q -T 30 -O "$fresh" "$COMPOSE_URL" || ! grep -q '^services:' "$fresh"; then
    rm -f "$fresh"
    say "couldn't download the compose file from $COMPOSE_URL, keeping this one"
    return 0
  fi
  if cmp -s "$fresh" "$main_file"; then
    rm -f "$fresh"
    return 0
  fi
  if ! cat "$fresh" >"$main_file" 2>/dev/null; then
    rm -f "$fresh"
    cat "$STATE/compose.previous" >"$main_file" 2>/dev/null
    say "couldn't write the new compose file over $main_file, keeping this one: download it there by hand from $COMPOSE_URL and run docker compose up -d"
    return 0
  fi
  rm -f "$fresh"
  if ! docker compose config --quiet; then
    cp "$STATE/compose.previous" "$main_file"
    say "the new compose file doesn't read with this .env, keeping the one before"
  fi
}

save_compose() {
  cp "$main_file" "$STATE/compose.previous"
  if [ -n "$kiri_file" ] && [ -f "$kiri_file" ]; then cp "$kiri_file" "$STATE/kiri-compose.previous"; fi
}

restore_compose() {
  cp "$STATE/compose.previous" "$main_file"
  if [ -n "$kiri_file" ] && [ -f "$STATE/kiri-compose.previous" ]; then cp "$STATE/kiri-compose.previous" "$kiri_file"; fi
}

# The pre-split overlay points computers at the server image and never gives this service the computer image or
# Kiri's socket. Only that shape is repaired when no app update is pending; otherwise this pass would download the
# overlay again on every tick forever. A customized overlay that already wires the updater is left alone here.
# Compose accepts environment as a mapping or a list and canonicalizes both here. Render the main file with only
# this overlay: a separate override that wires the updater must not make the pre-split overlay itself look repaired.
compose_has_updater_computer_image() {
  rendered=$STATE/kiri-compose.rendered
  if COMPOSE_FILE="$main_file,$kiri_file" docker compose config >"$rendered" 2>/dev/null; then
    awk '
      $0 == "  updater:" { inside = 1; next }
      /^  [^ ]/ { inside = 0 }
      inside && /^[[:space:]]+UPDATER_COMPUTER_IMAGE:/ { found = 1 }
      END { exit(found ? 0 : 1) }
    ' "$rendered"
    result=$?
    rm -f "$rendered"
    return "$result"
  fi
  rm -f "$rendered"
  # A current overlay can depend on networks or other pieces declared in an override, which the isolated render
  # above intentionally excludes. Validation failure then means indeterminate, not pre-split: fall back to the
  # overlay's two active environment spellings instead of overwriting a customized file.
  grep -q '^[[:space:]]*UPDATER_COMPUTER_IMAGE:' "$kiri_file" 2>/dev/null ||
    grep -q "^[[:space:]]*-[[:space:]]*[\"']*UPDATER_COMPUTER_IMAGE=" "$kiri_file" 2>/dev/null
}

kiri_overlay_needs_repair() {
  ! compose_has_updater_computer_image
}

# The Kiri overlay in place of the old, kept only when Compose reads it. The first update to the minimal-computer
# runtime is made by the updater script already running, which doesn't know the overlay; once that update recreates
# this service, this pass repairs the old overlay even though the app image itself is already current.
fresh_kiri_compose() {
  current_image=$1
  if [ -z "$kiri_file" ]; then return 0; fi
  if [ "$(lower "$KIRI_COMPOSE_URL")" = off ]; then return 0; fi
  fresh=$STATE/kiri-compose.new
  if ! wget -q -T 30 -O "$fresh" "$KIRI_COMPOSE_URL" || ! grep -q '^services:' "$fresh" || ! grep -q '^[[:space:]]*KIRI_AGENT_IMAGE:' "$fresh"; then
    rm -f "$fresh"
    say "couldn't download the Kiri compose file from $KIRI_COMPOSE_URL, keeping this one"
    return 1
  fi
  # A repair whose server rollback already ran is not tried again in the same bytes; the next upstream overlay has
  # another checksum. Otherwise a persistent incompatibility would restart the server on every updater tick.
  fresh_sum=$(file_sum "$fresh")
  failed_sum=$(cat "$STATE/kiri-compose.failed" 2>/dev/null || true)
  if [ -n "$fresh_sum" ] && [ -n "$failed_sum" ] && [ "$fresh_sum:$current_image" = "$failed_sum" ]; then
    rm -f "$fresh"
    return 1
  fi
  if cmp -s "$fresh" "$kiri_file"; then
    rm -f "$fresh"
    return 0
  fi
  if ! cat "$fresh" >"$kiri_file" 2>/dev/null; then
    rm -f "$fresh"
    say "couldn't write the new Kiri compose file over $kiri_file, keeping this one"
    return 1
  fi
  rm -f "$fresh"
  if ! docker compose config --quiet; then
    cp "$STATE/kiri-compose.previous" "$kiri_file" 2>/dev/null
    say "the new Kiri compose file doesn't read with this .env, keeping the one before"
    return 1
  fi
  touch "$STATE/kiri-compose.changed"
}

# A same-image repair still has to recreate the server once: Compose environment is read when a container is
# created, so overwriting the overlay alone leaves the running server creating computers from its old reference.
restart_talos_for_kiri_overlay() {
  container=$1 image=$2
  hold_for_restart "$container"
  # Force the one-time recreation even when only the updater half of the overlay changed: the restart hold above
  # must end in a restarted server, never in a server left holding new work until its timeout.
  if docker compose up --force-recreate --detach --no-deps --wait --wait-timeout 150 talos >/dev/null 2>&1; then
    rm -f "$STATE/kiri-compose.failed"
    return 0
  fi
  failed_sum=$(file_sum "$kiri_file")
  if [ -n "$failed_sum" ]; then printf '%s:%s\n' "$failed_sum" "$image" >"$STATE/kiri-compose.failed"; fi
  cp "$STATE/kiri-compose.previous" "$kiri_file" 2>/dev/null
  rm -f "$STATE/kiri-compose.changed"
  if docker compose up --force-recreate --detach --no-deps --wait --wait-timeout 150 talos >/dev/null 2>&1; then
    say "the repaired Kiri overlay didn't keep the server healthy; the overlay before it is back, and this one won't be tried again"
  else
    say "the repaired Kiri overlay didn't keep the server healthy and the overlay before it didn't either: docker compose logs talos"
  fi
  return 1
}

# This service runs the old script until it is recreated, which it can't do to itself: a container of the same
# image does it a moment later, with the host's directory at its own path.
swap_self() {
  if [ -n "$windows" ]; then
    say "the updater itself changed: docker compose up -d, on this computer, starts the new one"
    return
  fi
  image=$(docker inspect --format '{{.Config.Image}}' "$self")
  socket=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/run/docker.sock"}}{{.Source}}{{end}}{{end}}' "$self")
  docker run --detach --rm --volume "${socket:-/var/run/docker.sock}:/var/run/docker.sock" \
    --volume "$workdir:$workdir" --workdir "$workdir" \
    --env COMPOSE_PROJECT_NAME --env COMPOSE_FILE --env COMPOSE_PATH_SEPARATOR \
    --entrypoint sh "$image" -c 'sleep 3; docker compose up --detach --no-deps updater' >/dev/null ||
    say "couldn't restart the updater on the new compose file: docker compose up -d does it"
}

update() {
  container=$1 running=$2 new=$3
  say "new version $(short "$new") (this server runs $(short "$running")): updating"
  postgres_live=
  if docker compose ps --quiet postgres 2>/dev/null | grep -q .; then postgres_live=1; fi
  whatsapp_running=
  whatsapp_container=$(docker compose ps --quiet whatsapp 2>/dev/null || true)
  if [ -n "$whatsapp_container" ]; then
    whatsapp_running=$(docker inspect --format '{{.Image}}' "$whatsapp_container" 2>/dev/null || true)
  fi
  save_compose
  rm -f "$STATE/kiri-compose.changed"
  fresh_compose
  fresh_kiri_compose "$new" || true
  # A PostgreSQL install never opens as an empty SQLite one. Its data needs an explicit export/import
  # first; until then the updater keeps the version that still reads it.
  if [ -n "$postgres_live" ] && grep -q 'sqlite:///' "$main_file"; then
    restore_compose
    printf '%s\n' "$new" >"$STATE/skip"
    say "this server still runs PostgreSQL: migrate its data to SQLite before updating; staying on $(short "$running")"
    return
  fi
  # Before the swap, so a migration that fails leaves the running version serving.
  if ! docker compose run --rm --no-deps -T talos migrate; then
    restore_compose
    printf '%s\n' "$new" >"$STATE/skip"
    say "the migration failed: this server stays on $(short "$running") and won't try $(short "$new") again"
    return
  fi
  hold_for_restart "$container"
  # Past the image's health check start period (120 s, Dockerfile): a slow boot isn't a broken version.
  # shellcheck disable=SC2046 # one word per service
  # A service the new file renamed leaves its old container behind, holding the old one's port: it goes.
  if docker compose up --detach --remove-orphans --wait --wait-timeout 150 $(services); then
    rm -f "$STATE/skip"
    say "updated to $(short "$new")"
    update_whatsapp
    update_meetings
    if ! cmp -s "$STATE/compose.previous" "$main_file" || [ -f "$STATE/kiri-compose.changed" ]; then swap_self; fi
    return
  fi
  docker compose logs --no-color --tail 50 talos || true
  say "$(short "$new") is not healthy, going back to $(short "$running")"
  restore_compose
  printf '%s\n' "$new" >"$STATE/skip"
  # shellcheck disable=SC2046 # one word per service
  if [ -n "$whatsapp_running" ]; then
    TALOS_IMAGE=$running WHATSAPP_GATEWAY_IMAGE=$whatsapp_running docker compose up --detach --remove-orphans --wait --wait-timeout 150 $(rollback_services) ||
      say "the version before is not healthy either"
  else
    TALOS_IMAGE=$running docker compose up --detach --remove-orphans --wait --wait-timeout 150 $(rollback_services) ||
      say "the version before is not healthy either"
  fi
}

# A digest, a version tag or an image of this machine holds that version (SELF_HOSTING.md, Upgrades); the app's
# notice reads TALOS_IMAGE the same way (heldImage, packages/engine/src/server-latest.ts).
held() {
  case $REF in
  *@*) return 0 ;;
  */*) ;;
  *) return 0 ;;
  esac
  case ${REF##*/} in
  *:latest | *:edge) return 1 ;;
  *:*) return 0 ;;
  esac
  return 1
}

held_ref() {
  ref=$1
  case $ref in
  *@*) return 0 ;;
  */*) ;;
  *) return 0 ;;
  esac
  case ${ref##*/} in
  *:latest | *:edge) return 1 ;;
  *:*) return 0 ;;
  esac
  return 1
}

check() {
  if [ "$(lower "${AUTO_UPDATE:-on}")" = off ]; then return; fi
  if held; then return; fi
  container=$(docker compose ps --quiet talos 2>/dev/null)
  if [ -z "$container" ]; then return; fi
  running=$(docker inspect --format '{{.Image}}' "$container") || return
  if ! docker pull --quiet "$REF" >/dev/null; then
    say "couldn't reach $REF, trying again in $EVERY minutes"
    return
  fi
  # Core and gateway move together: a new core can speak a gateway protocol the image already on disk doesn't know.
  if docker compose config --services | grep -qx whatsapp && ! held_ref "$WHATSAPP_REF"; then
    if ! docker compose pull --quiet whatsapp >/dev/null; then
      say "couldn't reach $WHATSAPP_REF, trying again in $EVERY minutes"
      return
    fi
  fi
  # Kiri computers created after the update need the runner/runtime image that goes with this core. Kiri keeps
  # its own image store, so this pull goes to its socket, never to Docker's. Existing computers keep their volumes
  # and pairing; their containers move onto the image when they are next asleep.
  if [ -n "$COMPUTER_REF" ] && ! held_ref "$COMPUTER_REF"; then
    if ! docker -H unix://"${UPDATER_KIRI_SOCKET:-/run/kiri/docker.sock}" pull --quiet "$COMPUTER_REF" >/dev/null; then
      say "couldn't reach $COMPUTER_REF in Kiri, trying again in $EVERY minutes"
      return
    fi
    # Containers still using an older computer image keep it until they are asleep and recreated; prune drops it
    # only once none does, so low-disk installations do not collect one desktop runtime per update.
    docker -H unix://"${UPDATER_KIRI_SOCKET:-/run/kiri/docker.sock}" image prune --force \
      --filter label=org.opencontainers.image.title=talos-computer >/dev/null 2>&1 || true
  fi
  # Backup is optional and independent, so an unreachable backup image doesn't hold the app back; the next check retries it.
  # The reference is the service's after overrides, compared with its container's: a stopped backup isn't switched back
  # on every tick, but a pulled image it doesn't run yet recreates it even when the app itself is already current.
  backup_ref=$BACKUP_REF
  if docker compose config --services | grep -qx backup; then
    backup_ref=$(docker compose config --images backup 2>/dev/null | sed -n '1p')
    backup_ref=${backup_ref:-$BACKUP_REF}
  fi
  if docker compose config --services | grep -qx backup && ! held_ref "$backup_ref"; then
    backup_container=$(docker compose ps --all --quiet backup 2>/dev/null | sed -n '1p')
    backup_running=
    if [ -n "$backup_container" ]; then
      backup_running=$(docker inspect --format '{{.Image}}' "$backup_container" 2>/dev/null || true)
    fi
    if docker compose pull --quiet backup >/dev/null 2>&1; then
      backup_new=$(docker image inspect --format '{{.Id}}' "$backup_ref" 2>/dev/null || true)
      if [ -n "$backup_new" ] && [ "$backup_new" != "$backup_running" ]; then
        docker compose up --detach --no-deps backup >/dev/null 2>&1 ||
          say "backup didn't restart on the new image; the app update goes on: docker compose logs backup"
      fi
    else
      say "couldn't reach $backup_ref; the app update goes on and backup tries again later"
    fi
  fi
  new=$(docker image inspect --format '{{.Id}}' "$REF") || return
  if [ "$new" = "$running" ]; then
    if [ -n "$kiri_file" ] && kiri_overlay_needs_repair; then
      save_compose
      rm -f "$STATE/kiri-compose.changed"
      fresh_kiri_compose "$running" || true
      if [ -f "$STATE/kiri-compose.changed" ] && restart_talos_for_kiri_overlay "$container" "$running"; then swap_self; fi
    fi
    return
  fi
  if [ -f "$STATE/skip" ] && [ "$(cat "$STATE/skip")" = "$new" ]; then return; fi
  update "$container" "$running" "$new"
}

if [ "$(lower "${AUTO_UPDATE:-on}")" = off ]; then
  say "off (AUTO_UPDATE=off in .env)"
elif held; then
  say "not updating: TALOS_IMAGE holds this server on $REF. For new versions again, remove the TALOS_IMAGE line from .env and run docker compose pull && docker compose up -d"
else
  say "on: looking for a new version of $REF every $EVERY minutes"
fi
if [ -n "${UPDATER_ONCE:-}" ]; then
  check
  exit 0
fi
sleep 60
while :; do
  check
  sleep $((EVERY * 60))
done
