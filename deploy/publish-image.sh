#!/usr/bin/env bash
# Publishes TALOS's image, ghcr.io/talosapp/talos, for amd64 and arm64 at once, from the checkout this script is
# in, tagged doug-<commit> and latest (docs/adr/doug-0063-update-from-the-app.md). talos.app's update runs it after
# the new build runs healthy there, in place of pushing the one-platform image it built for itself
# (docs/adr/doug-0044-talos-official-repo.md, addendum 2026-11-23).
#   deploy/publish-image.sh [--dry-run]    --dry-run builds every platform and pushes nothing
#
# One machine builds both platforms: the Dockerfile runs Bun only on this machine's platform and installs each
# platform's prebuilt packages, so the other platform's stage runs only apt under emulation. That emulation is the
# kernel's: on Ubuntu or Debian `apt-get install -y qemu-user-static binfmt-support` once. The build runs in a buildx
# builder of its own (docker-container driver, which publishes several platforms under one tag), made on the first
# run. Docker must already be signed in to ghcr.io with a token that writes the package.
#
# The Doug team's texts, when .doug-texts/texts.json (not in git) is the bundle the cleaning made, go in the image.
# Without it, or with a file the build refuses (broken, incomplete, the original), the image is published WITHOUT the
# team and the run says so at the start and at the end.
#
# IMAGE (ghcr.io/talosapp/talos) and PLATFORMS (linux/amd64,linux/arm64) change where and what.
set -euo pipefail

IMAGE=${IMAGE:-ghcr.io/talosapp/talos}
PLATFORMS=${PLATFORMS:-linux/amd64,linux/arm64}
BUILDER=${BUILDER:-talos-multiarch}
push=true
case "${1:-}" in
"") ;;
--dry-run) push=false ;;
*) echo "usage: deploy/publish-image.sh [--dry-run]" >&2 && exit 2 ;;
esac

cd "$(dirname "$0")/.."
commit=$(git rev-parse HEAD)
built_at=$(git log -1 --format=%cI)

# The Doug team's texts (docs/adr/doug-0063-protected-house-material.md, addendum 2026-12-03, and
# docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md). The Dockerfile decides what goes in; this asks the same
# check first, so the run can say it where it is read.
no_team=""
if [[ -s .doug-texts/texts.enc ]]; then
  if ! verdict=$(docker run --rm -i --network none -v "$PWD/packages/engine:/engine:ro" oven/bun:1.4.4 \
    bun /engine/scripts/doug-team-image.ts --check <.doug-texts/texts.enc 2>&1); then
    no_team=".doug-texts/texts.enc was not accepted (${verdict##*$'\n'})"
  fi
elif [[ -s .doug-texts/texts.json ]]; then
  if ! verdict=$(docker run --rm -i --network none -v "$PWD/packages/engine:/engine:ro" oven/bun:1.4.4 \
    bun /engine/scripts/doug-team-image.ts --check <.doug-texts/texts.json 2>&1); then
    no_team=".doug-texts/texts.json was not accepted (${verdict##*$'\n'})"
  fi
else
  no_team="there is no $PWD/.doug-texts/texts.enc or .doug-texts/texts.json"
fi
warn_no_team() {
  if [[ -n $no_team ]]; then
    echo "WARNING: this image goes WITHOUT the Doug team: $no_team" >&2
  fi
}
warn_no_team

if ! docker buildx inspect "$BUILDER" >/dev/null 2>&1; then
  docker buildx create --name "$BUILDER" --driver docker-container >/dev/null
fi
# The builder lists the platforms this machine can build; one missing means the emulation above isn't installed.
supported=$(docker buildx inspect --bootstrap "$BUILDER" | awk -F': *' '$1 ~ /^ *Platforms$/ { print $2 }')
IFS=, read -ra wanted <<<"$PLATFORMS"
for platform in "${wanted[@]}"; do
  if ! grep -qE "(^|, *)$platform(\*)?(,|$)" <<<"$supported"; then
    echo "This machine can't build $platform (it builds: ${supported:-nothing})." >&2
    echo "Install the emulation once: apt-get install -y qemu-user-static binfmt-support; then run this again." >&2
    exit 1
  fi
done

# The commit's own files for the source offer (docs/adr/doug-0125-source-offer.md): the build's context has no .git.
# Only from a checkout that matches the commit, so the archive is never other code than the image runs.
mkdir -p .source-offer
trap 'rm -f .source-offer/commit.tar' EXIT
rm -f .source-offer/commit.tar
if git diff --quiet HEAD --; then
  git archive --format=tar --output=.source-offer/commit.tar "$commit"
else
  echo "Tracked files differ from $commit: this image carries no source archive." >&2
fi

docker buildx build --builder "$BUILDER" --platform "$PLATFORMS" \
  --build-arg "DOUG_COMMIT=$commit" --build-arg "DOUG_BUILT_AT=$built_at" \
  --tag "$IMAGE:doug-$commit" --tag "$IMAGE:latest" \
  --output "type=image,push=$push" .

if [[ $push == true ]]; then
  # What was published: every platform asked for, under latest.
  published=$(docker buildx imagetools inspect "$IMAGE:latest")
  for platform in "${wanted[@]}"; do
    if ! grep -qE "Platform: +$platform(/v[0-9]+)?$" <<<"$published"; then
      echo "$IMAGE:latest was published without $platform." >&2
      exit 1
    fi
  done
  echo "Published $IMAGE:doug-$commit and :latest for $PLATFORMS."
else
  echo "Built $IMAGE:doug-$commit for $PLATFORMS (dry run: nothing pushed)."
fi
warn_no_team
