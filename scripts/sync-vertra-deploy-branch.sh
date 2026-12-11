#!/bin/bash
# Builds the lean Vertra deployment branch from the current checkout. The branch is a generated artifact:
# Vertra's GitHub-codeload path downloads the branch tree before any ignore file can reduce it, so the tree itself
# must contain only the service archive's files (.github/workflows/vertra-deploy.yml keeps it current).
set -euo pipefail

branch=${1:-deploy/vertra}
remote=${2:-origin}
case "$branch" in
  ""|-*|*..*|refs/*)
    echo "unsafe deployment branch name: $branch" >&2
    exit 2
    ;;
esac

root=$(git rev-parse --show-toplevel)
cd "$root"

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "the checkout must be clean before generating $branch" >&2
  exit 1
fi
if [ ! -f .vertraignore ]; then
  echo ".vertraignore is required to define the deployment archive boundary" >&2
  exit 1
fi

source_sha=$(git rev-parse HEAD)
source_subject=$(git log -1 --format=%s HEAD)
tmp=$(mktemp -d)
worktree=$tmp/tree
sync_ref="refs/vertra-deploy-sync/$$"
orphan_branch=
cleanup() {
  git worktree remove --force "$worktree" >/dev/null 2>&1 || true
  if [ -n "$orphan_branch" ]; then
    git branch -D "$orphan_branch" >/dev/null 2>&1 || true
  fi
  git update-ref -d "$sync_ref" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# `comm` needs both NUL-separated lists sorted; `git ls-files` alone is already sorted, but sort here so the
# invariant does not depend on git's output ordering.
git ls-files -z | sort -z > "$tmp/all-files"
git ls-files -z -c -i --exclude-from=.vertraignore | sort -z > "$tmp/ignored-files"
comm -z -23 "$tmp/all-files" "$tmp/ignored-files" > "$tmp/included-files"
entries=$(tr -cd '\0' < "$tmp/included-files" | wc -c | tr -d ' ')
if [ "$entries" -lt 1000 ]; then
  echo "the Vertra deployment boundary is unexpectedly small ($entries files)" >&2
  exit 1
fi

bytes=0
while IFS= read -r -d '' path; do
  size=$(stat -c %s -- "$path")
  bytes=$((bytes + size))
done < "$tmp/included-files"
if [ "$bytes" -ge 95000000 ]; then
  echo "the uncompressed Vertra deployment tree is too large: $bytes bytes" >&2
  exit 1
fi

tar --null --files-from "$tmp/included-files" -cf "$tmp/source.tar"

if git ls-remote --exit-code "$remote" "refs/heads/$branch" >/dev/null 2>&1; then
  git fetch --no-tags --depth=1 "$remote" "$branch:$sync_ref"
  git worktree add --no-checkout --detach "$worktree" "$sync_ref" >/dev/null
else
  git worktree add --no-checkout --detach "$worktree" HEAD >/dev/null
  # The workflow checkout is shallow. A first commit parented on its shallow boundary cannot be pushed to an empty
  # artifact branch, so the first artifact commit starts its own history.
  orphan_branch="vertra-deploy-sync-$$-$RANDOM"
  git -C "$worktree" checkout --orphan "$orphan_branch" >/dev/null 2>&1
fi

find "$worktree" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf -- {} +
tar -xf "$tmp/source.tar" -C "$worktree"

# The source manifest cannot know the commit's asset name before CI runs. The workflow passes the commit-pinned
# download URL, so each generated deployment branch keeps installing the binaries built from exactly that source commit.
if [ -z "${TALOS_PREBUILT_URL:-}" ]; then
  echo "TALOS_PREBUILT_URL must name the verified release asset built from this commit" >&2
  exit 1
fi
unsafe_prebuilt_chars="[[:space:]']"
if [[ ! "$TALOS_PREBUILT_URL" =~ ^https:// ]] || [[ "$TALOS_PREBUILT_URL" =~ $unsafe_prebuilt_chars ]]; then
  echo "TALOS_PREBUILT_URL must be a whitespace-free https URL without single quotes" >&2
  exit 1
fi
escaped_prebuilt_url=$(printf '%s' "$TALOS_PREBUILT_URL" | sed 's/[\\&|]/\\&/g')
if ! grep -q '^      TALOS_PREBUILT_URL:' "$worktree/vertracloud.template.yaml"; then
  echo "vertracloud.template.yaml does not declare TALOS_PREBUILT_URL" >&2
  exit 1
fi
sed -i "s|^      TALOS_PREBUILT_URL:.*$|      TALOS_PREBUILT_URL: $escaped_prebuilt_url|" "$worktree/vertracloud.template.yaml"
# Vertra documents env as container-startup configuration, not as a build-time contract. Put the same commit-pinned
# URL in the build command itself so the instance cannot fall through to the memory-heavy local compile path.
if ! grep -q '^    build: sh scripts/vertra-build.sh$' "$worktree/vertracloud.template.yaml"; then
  echo "vertracloud.template.yaml does not use the expected Vertra build command" >&2
  exit 1
fi
sed -i "s|^    build: sh scripts/vertra-build.sh$|    build: TALOS_PREBUILT_URL='$escaped_prebuilt_url' sh scripts/vertra-build.sh|" "$worktree/vertracloud.template.yaml"

for required in \
  package.json \
  bun.lock \
  vertracloud.template.yaml \
  scripts/vertra-build.sh \
  gateway/whatsmeow/main.go \
  apps/server/src/main.ts \
  apps/web/src/legal/text.ts \
  docs/legal/terms.en.md \
  packages/db/migrations-sqlite/0000_sqlite_baseline.sql; do
  if [ ! -f "$worktree/$required" ]; then
    echo "required deployment file missing from $branch: $required" >&2
    exit 1
  fi
done
for excluded in \
  apps/mobile/package.json \
  apps/desktop/package.json \
  apps/extension/package.json \
  apps/server/test/harness.ts \
  packages/db/migrations/0000_init.sql; do
  if [ -e "$worktree/$excluded" ]; then
    echo "excluded file entered $branch: $excluded" >&2
    exit 1
  fi
done

git -C "$worktree" add -A
if git -C "$worktree" diff --cached --quiet; then
  echo "$branch already matches $source_sha ($entries files, $bytes uncompressed bytes)"
  exit 0
fi

git -C "$worktree" \
  -c user.name="github-actions[bot]" \
  -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
  commit -q \
  -m "deploy(vertra): sync archive from ${source_sha:0:10}" \
  -m "Source: $source_sha $source_subject"

git -C "$worktree" push "$remote" "HEAD:refs/heads/$branch"
echo "$branch synced from $source_sha ($entries files, $bytes uncompressed bytes)"
