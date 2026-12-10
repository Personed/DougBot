#!/usr/bin/env bash
# Publishes the images of the compose file's other services, the ones built from this repository's deploy/ folders:
# backup (the `backup` profile), the meeting bot's two (the `meetings` profile,
# docs/adr/doug-0126-meeting-bot.md) and the WhatsApp gateway (the `whatsapp` profile,
# docs/adr/9007-native-whatsmeow-gateway.md). Each goes to ghcr.io/dougbotapp/<name> for amd64 and arm64 at once, from
# the checkout this script is in, tagged doug-<commit> and latest. dougbot.app's update runs it beside
# deploy/publish-image.sh, so a self-hosted server that turns a profile on runs the same code dougbot.app runs, never
# an image of the project this one comes from (docs/adr/doug-0044-dougbot-official-repo.md, addendum 2026-12-07).
#   deploy/publish-service-images.sh [--dry-run] [name ...]
#     name       backup, meeting-egress, meeting-bot or whatsapp; none means all four
#     --dry-run  builds every platform and pushes nothing
#
# Same builder and emulation as deploy/publish-image.sh (a docker-container buildx builder, qemu-user-static for the
# other platform). Docker
# must already be signed in to ghcr.io with a token that writes the packages.
#
# PREFIX (ghcr.io/dougbotapp) and PLATFORMS (linux/amd64,linux/arm64) change where and what.
set -euo pipefail
PREFIX=${PREFIX:-ghcr.io/dougbotapp}
PLATFORMS=${PLATFORMS:-linux/amd64,linux/arm64}
BUILDER=${BUILDER:-dougbot-multiarch}
ALL=(backup meeting-egress meeting-bot whatsapp)
usage() { echo "usage: deploy/publish-service-images.sh [--dry-run] [backup|meeting-egress|meeting-bot|whatsapp]..." >&2 && exit 2; }
push=true
names=()
for arg in "$@"; do
  case $arg in
  --dry-run) push=false ;;
  backup | meeting-egress | meeting-bot | whatsapp) names+=("$arg") ;;
  *) usage ;;
  esac
done
[[ ${#names[@]} -gt 0 ]] || names=("${ALL[@]}")
cd "$(dirname "$0")/.."
commit=$(git rev-parse HEAD)
if ! docker buildx inspect "$BUILDER" >/dev/null 2>&1; then
  docker buildx create --name "$BUILDER" --driver docker-container >/dev/null
fi
failed=()
for name in "${names[@]}"; do
  # One that fails doesn't keep the others from going out; the run fails at the end and names it.
  context="deploy/$name"
  dockerfile=()
  if [[ $name == whatsapp ]]; then
    # The gateway's source is gateway/whatsmeow, so its build needs the repository root as context.
    context=.
    dockerfile=(-f gateway/whatsmeow/Dockerfile)
  fi
  if docker buildx build --builder "$BUILDER" --platform "$PLATFORMS" \
    --label "org.opencontainers.image.source=https://github.com/DougBotAPP/dougbot" \
    --label "org.opencontainers.image.revision=$commit" \
    "${dockerfile[@]}" \
    -t "$PREFIX/$name:doug-$commit" -t "$PREFIX/$name:latest" \
    --output "type=image,push=$push" "$context"; then
    if $push; then echo "published $PREFIX/$name:doug-$commit and :latest"; else echo "built $PREFIX/$name (not pushed)"; fi
  else
    failed+=("$name")
  fi
done
if [[ ${#failed[@]} -gt 0 ]]; then
  echo "not published: ${failed[*]}" >&2
  exit 1
fi
