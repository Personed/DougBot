#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mode=verify
if [[ "${1:-}" == --electron ]]; then mode=verify-electron; shift; fi
if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  if [ "${REQUIRE_SIGNING:-0}" = 1 ]; then
    echo "::error::The release signing key is missing"
    exit 1
  fi
  echo "::warning::No release signing key in this test build"
  exit 0
fi
# `signer sign` reads the key from these two names (`tauri build` from the other two).
export TAURI_PRIVATE_KEY="$TAURI_SIGNING_PRIVATE_KEY"
export TAURI_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
for file in "$@"; do
  bunx --bun @tauri-apps/cli@2.5.0 signer sign "$file" > /dev/null || { echo "::error::Signer failed for $file"; exit 1; }
  test -s "$file.sig" || { echo "::error::Signer did not write $file.sig"; exit 1; }
  if [[ "$mode" == verify-electron ]]; then mv "$file.sig" "$file.electron.sig"; fi
done
bun "$here/bridge-sig.ts" "$mode" "$@"
