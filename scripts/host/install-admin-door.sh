#!/bin/bash
# Sets up this host's administrator door, once, as root (docs/adr/doug-0064-admin-commands.md):
#   sudo bash scripts/host/install-admin-door.sh <compose folder> <workspace id> [runner user]
# Installs the door at /usr/local/sbin/talos-admin, adds ADMIN_COMMAND_KEY to the compose folder's .env if it has
# none (a copy of the old .env is kept) and restarts the app, writes the workspace's computers' key lines to
# /etc/talos/admin.key, and lets the runner's user run the door alone with sudo. Running it again is safe.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run it with sudo."; exit 1; }
APP=${1:?the compose folder, such as /opt/agentes-chat}
ORG=${2:?the workspace id}
RUNNER_USER=${3:-agentes}
HERE=$(cd "$(dirname "$0")" && pwd)
id "$RUNNER_USER" >/dev/null

install -o root -g root -m 0755 "$HERE/talos-admin.py" /usr/local/sbin/talos-admin
install -d -o root -g root -m 0755 /etc/talos
install -d -o root -g root -m 0700 /var/lib/talos-admin

cd "$APP"
if ! grep -q '^ADMIN_COMMAND_KEY=' .env; then
  cp -p .env ".env.antes-admin-$(date +%Y%m%d-%H%M)"
  echo "ADMIN_COMMAND_KEY=$(openssl rand -base64 48 | tr -d '\n')" >>.env
  docker compose up -d agentes >/dev/null
  echo "ADMIN_COMMAND_KEY added; waiting for the app"
  for _ in $(seq 1 36); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q agentes)" 2>/dev/null)" = healthy ] && break
    sleep 5
  done
fi

LINES=$(docker compose exec -T agentes bun /app/apps/server/src/main.ts admin-key "$ORG")
[ -n "$LINES" ] || { echo "No key lines came back for $ORG."; exit 1; }
KEYS=/etc/talos/admin.key
touch "$KEYS" && chown root:root "$KEYS" && chmod 0600 "$KEYS"
while read -r machine key; do
  grep -v "^$machine " "$KEYS" >"$KEYS.new" || true
  echo "$machine $key" >>"$KEYS.new"
  install -o root -g root -m 0600 "$KEYS.new" "$KEYS" && rm -f "$KEYS.new"
done <<<"$LINES"

RULE=/etc/sudoers.d/talos-admin
echo "$RUNNER_USER ALL=(root) NOPASSWD: /usr/local/sbin/talos-admin" >"$RULE.new"
chmod 0440 "$RULE.new"
visudo -cf "$RULE.new" >/dev/null && mv "$RULE.new" "$RULE"
echo "Done: agents of $ORG run approved commands as administrator on this host."
