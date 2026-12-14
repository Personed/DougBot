#!/usr/bin/env bash
# The meeting bot's two images (docs/adr/doug-0126-meeting-bot.md), now published with the compose file's other
# services by deploy/publish-service-images.sh; this name stays for an update script that still calls it.
#   deploy/publish-meeting-images.sh [--dry-run]
set -euo pipefail
case "${1:-}" in
"" | --dry-run) ;;
*) echo "usage: deploy/publish-meeting-images.sh [--dry-run]" >&2 && exit 2 ;;
esac
exec "$(dirname "$0")/publish-service-images.sh" "$@" meeting-egress meeting-bot
