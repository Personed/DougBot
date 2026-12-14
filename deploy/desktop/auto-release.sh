#!/usr/bin/env bash
# The desktop app follows production (docs/adr/doug-0104-desktop-electron.md, addendum 2026-12-06). The app carries the
# server's own files ("Run TALOS on this computer"), so a build cut days ago runs an older TALOS than the site. Run
# by a timer on the machine that deploys (deploy/desktop/talos-desktop-auto.timer), this starts the Desktop
# workflow's `auto` release when production runs code the newest desktop release doesn't carry:
#
#   1. the commit production runs, read from SITE_URL's /api/health (only a deployed, healthy commit is released);
#   2. nothing to do when the newest release already carries every shipped path (`SHIPPED`) of it, when that
#      release is younger than MIN_HOURS (one build a day at most: a Mac build costs ten times Linux minutes), or
#      when a Desktop run is already queued or running;
#   3. BUILD_REPO's main moves forward to that commit (never backwards, never forced), then
#      `gh workflow run desktop.yml -f release=auto` cuts the next patch on top of it, publishes it there and in the
#      public repository's Releases.
#
# Needs `gh` signed in with `repo` and `workflow` on BUILD_REPO (a push whose commits change workflows needs it).
# Environment: BUILD_REPO (owner/repo, required), OFFICIAL_REPO (default TALOSAPP/talos), SITE_URL (default
# https://talos.app), MIN_HOURS (default 20), STATE_DIR (default ~/.cache/talos-desktop-auto), DRY_RUN=1 says
# what it would do and changes nothing.
set -euo pipefail

BUILD_REPO=${BUILD_REPO:?BUILD_REPO=owner/repo of the repository that builds the desktop app}
OFFICIAL_REPO=${OFFICIAL_REPO:-TALOSAPP/talos}
SITE_URL=${SITE_URL:-https://talos.app}
MIN_HOURS=${MIN_HOURS:-20}
STATE_DIR=${STATE_DIR:-$HOME/.cache/talos-desktop-auto}
DRY_RUN=${DRY_RUN:-0}
# What the desktop app carries: the server, the site, the app itself and the shared packages. The phone app, the
# extension and the docs never reach it.
SHIPPED=(apps/server apps/web apps/desktop packages)

say() { printf '%s\n' "$*"; }

mkdir -p "$STATE_DIR"
exec 9> "$STATE_DIR/lock"
flock -n 9 || { say "another check is running"; exit 0; }

GIT_DIR="$STATE_DIR/repo.git"
export GIT_DIR
[ -d "$GIT_DIR" ] || git init -q --bare "$GIT_DIR"
git() { command git -c credential.helper= -c credential.helper='!gh auth git-credential' "$@"; }

# 1. What production runs: /api/health's version ends in the short commit (2026.12.06-6d40492).
HEALTH=$(curl -fsS --max-time 20 "$SITE_URL/api/health")
SHORT=$(printf '%s' "$HEALTH" | sed -nE 's/.*"version":"[^"]*-([0-9a-f]{7,40})".*/\1/p')
[ -n "$SHORT" ] || { say "no commit in $SITE_URL/api/health: $HEALTH"; exit 1; }
printf '%s' "$HEALTH" | grep -q '"status":"ok"' || { say "production isn't healthy: $HEALTH"; exit 0; }

git fetch -q --force "https://github.com/$OFFICIAL_REPO.git" "+refs/heads/main:refs/official/main"
git fetch -q --force --tags "https://github.com/$BUILD_REPO.git" "+refs/heads/main:refs/build/main"
PROD=$(git rev-parse -q --verify "$SHORT^{commit}") || { say "commit $SHORT isn't in $OFFICIAL_REPO"; exit 1; }
git merge-base --is-ancestor "$PROD" refs/official/main || { say "$SHORT isn't on $OFFICIAL_REPO's main"; exit 1; }
# The workflow the build will run is production's: older ones have no `auto` release.
if ! git show "$PROD:.github/workflows/desktop.yml" | grep -qE '^ *options: \[.*\bauto\b'; then
  say "production $SHORT predates the automatic release"
  exit 0
fi

# 2. The newest release, its age and the main commit it was cut from.
LAST=$(gh release list -R "$BUILD_REPO" --limit 30 --json tagName,createdAt,isDraft \
  --jq '[.[] | select(.isDraft | not) | select(.tagName | startswith("talos-desktop-v"))] | first | "\(.tagName) \(.createdAt)"')
if [ -n "$LAST" ] && [ "$LAST" != "null null" ]; then
  read -r LAST_TAG LAST_AT <<< "$LAST"
  AGE_H=$(( ($(date +%s) - $(date -d "$LAST_AT" +%s)) / 3600 ))
  if [ "$AGE_H" -lt "$MIN_HOURS" ]; then say "$LAST_TAG is ${AGE_H}h old (the next one after ${MIN_HOURS}h)"; exit 0; fi
  BASE=$(git rev-list -n 1 "refs/tags/$LAST_TAG")
  if git log -1 --format=%s "$BASE" | grep -q '^chore(desktop): automatic '; then BASE=$(git rev-parse "$BASE^"); fi
  if git merge-base --is-ancestor "$PROD" "$BASE"; then say "$LAST_TAG already carries $SHORT"; exit 0; fi
  if git diff --quiet "$BASE" "$PROD" -- "${SHIPPED[@]}"; then say "nothing the app carries changed since $LAST_TAG"; exit 0; fi
  say "$LAST_TAG (${AGE_H}h old) is behind production $SHORT: $(git rev-list --count "$BASE..$PROD") commits"
fi

RUNNING=$(gh run list -R "$BUILD_REPO" -w desktop.yml --limit 10 --json status \
  --jq '[.[] | select(.status != "completed")] | length')
if [ "$RUNNING" != "0" ]; then say "a Desktop run is already going"; exit 0; fi

# 3. BUILD_REPO's main forward to production, then the release.
if ! git merge-base --is-ancestor refs/build/main "$PROD"; then
  say "$BUILD_REPO's main has commits production doesn't: move it by hand"
  exit 1
fi
if [ "$DRY_RUN" = "1" ]; then say "dry run: would push $PROD to $BUILD_REPO main and start release=auto"; exit 0; fi
if [ "$(git rev-parse refs/build/main)" != "$PROD" ]; then
  git push -q "https://github.com/$BUILD_REPO.git" "$PROD:refs/heads/main"
  sleep 5
fi
gh workflow run desktop.yml -R "$BUILD_REPO" --ref main -f release=auto -f platforms=all
say "started the Desktop release=auto on $SHORT"
