#!/usr/bin/env bash
set -euo pipefail

version=0.8.40
directory="${RUNNER_TEMP:?}/talos-handoff"
base="https://github.com/${GITHUB_REPOSITORY:?}/releases/download/talos-desktop-v$version"
mkdir -p "$directory"
checksum=(sha256sum)
if ! command -v sha256sum >/dev/null; then checksum=(shasum -a 256); fi
for suffix in "$@"; do
  name="TALOS_${version}_$suffix"
  file="$directory/$name"
  case "$suffix" in
    amd64.AppImage) digest=3fe93ff1d914114e512983ca9b5284bad199ddf37d5f10951f4eed2a083241c1 ;;
    arm64.AppImage) digest=626857a82531800c477980949bc0dca6055d6af4e30713021f14cb7c23d106a3 ;;
    arm64-setup.exe) digest=d9e1ff351dde647f339bd2b5f5f5347557597be5dd1999147a7e85b6147697ea ;;
    x64-setup.exe) digest=04e0141da63bc8277f16b6772ba949daf91b1d27805d052f6a0fb8d64c553a0d ;;
    arm64.app.tar.gz) digest=6e6ee3238ab24c2800cebe3cd53b7ee35d36a3286b09f3e95e3dd747907228f3 ;;
    x64.app.tar.gz) digest=377bc7c142ac93ac0ade9e8f3712c648781c1d64bacd18cdf4d36c1c04f6ee7e ;;
    *) exit 1 ;;
  esac
  curl -fsSL --retry 3 --max-time 240 "$base/$name" -o "$file"
  curl -fsSL --retry 3 --max-time 30 "$base/$name.sig" -o "$file.sig"
  (cd "$directory" && printf '%s  %s\n' "$digest" "$name" | "${checksum[@]}" -c -)
  bun apps/desktop/scripts/bridge-sig.ts verify "$file"
done
