#!/bin/sh
# TALOS's updater for a docker-compose install (docs/adr/doug-0063-update-from-the-app.md).
#
# It carries out the update the installation's owner asks for in the app: the server can't replace its own
# container, so it leaves a request in its files volume and this script, run every minute by a systemd timer,
# picks it up. One update: a database backup, the new image pulled, the server told to stop at a stopping point
# (ADR doug-0005: no agent's turn cut in half), the container swapped, and the old image back if the new one
# doesn't come up healthy in 3 minutes.
#
#   sudo sh doug-update.sh install   # in the folder with docker-compose.yml and .env: the timer, every minute
#   sudo sh doug-update.sh now       # update right away, whatever the app says
#   sh doug-update.sh run            # one pass (what the timer runs)
#   sudo sh doug-update.sh uninstall
#
# It answers the app every minute (the heartbeat that turns the button on) and writes nothing but its own folder
# in the files volume, `backups/` and `update.log` here.
set -u

DIR=${DOUG_DIR:-$(cd "$(dirname "$0")" && pwd)}
SERVICE= # the app's service in docker-compose.yml (`app_service`)
LOG="$DIR/update.log"
HEALTH_WAIT=180        # seconds for the new container to become healthy
STOP_WAIT=$((15 * 60)) # seconds for the agents to reach a stopping point
KEEP_BACKUPS=7
UNIT=doug-update

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >>"$LOG"; }
compose() { (cd "$DIR" && docker compose "$@"); }
# `talos`; an install made before that name keeps `agentes`.
app_service() { if compose config --services 2>/dev/null | grep -qx talos; then echo talos; else echo agentes; fi; }
in_app() { compose exec -T "$SERVICE" sh -c "$1"; }
now_iso() { date -u +%Y-%m-%dT%H:%M:%S.000Z; }

# The folder the server reads, inside its files volume (FILES_DIR in the container).
folder() {
  files=$(in_app 'printf %s "$FILES_DIR"' 2>/dev/null) || return 1
  [ -n "$files" ] || return 1
  printf '%s/.doug-update' "$files"
}

put() { # put <file> <json>
  in_app "mkdir -p '$F' && printf '%s' '$2' > '$F/$1.tmp' && mv '$F/$1.tmp' '$F/$1'" >/dev/null 2>&1
}

status() { # status <state> [from] [to]
  put status "{\"state\":\"$1\",\"at\":\"$(now_iso)\",\"from\":\"${2:-}\",\"to\":\"${3:-}\"}"
}

container() { compose ps -q "$SERVICE" 2>/dev/null | head -n1; }
commit_of() { # the DOUG_COMMIT an image carries
  docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null |
    sed -n 's/^DOUG_COMMIT=//p' | head -n1
}
health() { docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$1" 2>/dev/null; }

update() {
  C=$(container)
  [ -n "$C" ] || { say "no $SERVICE container: run docker compose up -d first"; return 1; }
  IMAGE=$(docker inspect --format '{{.Config.Image}}' "$C")
  OLD_ID=$(docker inspect --format '{{.Image}}' "$C")
  FROM=$(commit_of "$OLD_ID")
  say "update asked: $IMAGE (now ${FROM:-unknown})"

  if ! compose pull -q "$SERVICE" >>"$LOG" 2>&1; then
    say "pull failed: nothing changed"; status failed "$FROM"; return 1
  fi
  NEW_ID=$(docker image inspect --format '{{.Id}}' "$IMAGE")
  TO=$(commit_of "$NEW_ID")
  if [ "$NEW_ID" = "$OLD_ID" ]; then
    say "already the newest image"; status done "$FROM" "$TO"; return 0
  fi
  status updating "$FROM" "$TO"

  mkdir -p "$DIR/backups"
  DUMP="$DIR/backups/talos-$(date -u +%Y%m%d-%H%M)-before-${TO:-new}.dump"
  # The database's own names (POSTGRES_USER, POSTGRES_DB), which an older install chose differently.
  if ! compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' >"$DUMP" 2>>"$LOG"; then
    rm -f "$DUMP"; say "backup failed: not updating"; status failed "$FROM" "$TO"; return 1
  fi
  ls -1t "$DIR"/backups/talos-*.dump 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm -f
  docker tag "$OLD_ID" talos-previous:latest

  # A stopping point: a server that knows it (its /api/health has `restart`) finishes each run's current step.
  if in_app "bun -e \"fetch('http://127.0.0.1:3000/api/health').then(r=>r.text()).then(t=>console.log(t))\"" 2>/dev/null | grep -q '"restart"'; then
    compose kill -s USR2 "$SERVICE" >/dev/null 2>&1
    waited=0
    while [ "$waited" -lt "$STOP_WAIT" ]; do
      in_app "bun -e \"fetch('http://127.0.0.1:3000/api/health').then(r=>r.text()).then(t=>console.log(t))\"" 2>/dev/null |
        grep -q '"restart":"ready"' && break
      sleep 3; waited=$((waited + 3))
    done
    say "stopping point after ${waited}s"
  fi

  compose up -d "$SERVICE" >>"$LOG" 2>&1
  waited=0
  while [ "$waited" -lt "$HEALTH_WAIT" ]; do
    C=$(container)
    [ "$(health "$C")" = "healthy" ] && break
    sleep 5; waited=$((waited + 5))
  done
  if [ "$(health "$(container)")" = "healthy" ]; then
    say "updated: ${FROM:-unknown} -> ${TO:-unknown}"
    F=$(folder) && status done "$FROM" "$TO"
    docker image prune -f >/dev/null 2>&1
    return 0
  fi

  # Back to the image that worked: the tag points at it again, so `up` takes it without pulling.
  say "the new image didn't come up healthy in ${HEALTH_WAIT}s: back to ${FROM:-the previous one}"
  docker tag talos-previous:latest "$IMAGE"
  compose up -d "$SERVICE" >>"$LOG" 2>&1
  sleep 20
  F=$(folder) && status failed "$FROM" "$TO"
  return 1
}

run() {
  F=$(folder) || exit 0 # the server isn't up: nothing to answer yet
  put agent "{\"at\":\"$(now_iso)\"}"
  request=$(in_app "cat '$F/request' 2>/dev/null; rm -f '$F/request'" 2>/dev/null)
  [ -n "$request" ] && update
  return 0
}

install_units() {
  [ "$(id -u)" = 0 ] || { echo "Run it with sudo: it installs a systemd timer." >&2; exit 1; }
  [ -f "$DIR/docker-compose.yml" ] || { echo "No docker-compose.yml in $DIR: run it from TALOS's folder." >&2; exit 1; }
  cp "$0" "$DIR/doug-update.sh" 2>/dev/null || true
  cat >/etc/systemd/system/$UNIT.service <<EOF
[Unit]
Description=TALOS updater (the app's update button)
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
Environment=DOUG_DIR=$DIR
ExecStart=/bin/sh $DIR/doug-update.sh run
EOF
  cat >/etc/systemd/system/$UNIT.timer <<EOF
[Unit]
Description=TALOS updater, every minute

[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
AccuracySec=10s

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload && systemctl enable --now $UNIT.timer
  echo "Updater on: the app's owner sees the update button within a minute (log: $LOG)."
}

# One run at a time: the timer's next pass waits for an update in progress.
lock() { exec 9>"$DIR/.doug-update.lock" && flock -n 9 || exit 0; }

SERVICE=$(app_service)

case "${1:-run}" in
  run) lock; run ;;
  now) lock; F=$(folder) || { echo "The server isn't running." >&2; exit 1; }; update ;;
  install) install_units ;;
  uninstall)
    systemctl disable --now $UNIT.timer 2>/dev/null
    rm -f /etc/systemd/system/$UNIT.service /etc/systemd/system/$UNIT.timer
    systemctl daemon-reload
    echo "Updater off." ;;
  *) echo "usage: $0 [run|now|install|uninstall]" >&2; exit 2 ;;
esac
