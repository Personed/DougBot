#!/bin/sh
# Vertra's native Bun build: the whatsmeow gateway first, then web assets, the computer runner and installer,
# then the server binary. The Go toolchain is pinned and verified when the runtime image doesn't carry one.
set -eu

out=${1:-/app/talos-server}
root=$(pwd)
gateway_out=${2:-/app/whatsmeow-gateway}
case "$gateway_out" in
  /*) ;;
  *) gateway_out=$root/$gateway_out ;;
esac
banner='#!/usr/bin/env node'

go_bin=$(command -v go || true)
if [ -z "$go_bin" ]; then
  go_version=1.27.5
  case "$(uname -m)" in
    x86_64|amd64)
      go_arch=amd64
      go_sha=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91
      ;;
    aarch64|arm64)
      go_arch=arm64
      go_sha=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
      ;;
    *)
      echo "unsupported architecture for the embedded Go toolchain: $(uname -m)" >&2
      exit 1
      ;;
  esac
  go_root=/tmp/talos-go-$go_version-$go_arch
  go_bin=$go_root/go/bin/go
  if [ ! -x "$go_bin" ]; then
    archive=/tmp/go$go_version.linux-$go_arch.tar.gz
    url=https://go.dev/dl/go$go_version.linux-$go_arch.tar.gz
    rm -rf "$go_root" "$archive"
    mkdir -p "$go_root"
    echo "downloading Go $go_version for the whatsmeow gateway build" >&2
    bun -e 'const [url, out] = process.argv.slice(1); const res = await fetch(url); if (!res.ok) throw new Error(`download failed: ${res.status}`); await Bun.write(out, new Uint8Array(await res.arrayBuffer()))' "$url" "$archive"
    printf '%s  %s\n' "$go_sha" "$archive" | sha256sum -c -
    tar -C "$go_root" -xzf "$archive"
    rm -f "$archive"
  fi
fi

(
  cd gateway/whatsmeow
  CGO_ENABLED=0 GOTOOLCHAIN=local GOCACHE="${TMPDIR:-/tmp}/talos-go-cache" GOPATH="${TMPDIR:-/tmp}/talos-go-path" \
    "$go_bin" build -trimpath -ldflags='-s -w' -o "$gateway_out" .
)

(
  cd apps/web
  bunx vite build --mode vertra
  bun scripts/check-dist.ts dist
)
bun build apps/server/runner/main.ts --target=node --banner "$banner" --outfile apps/web/dist/runner/agentes-runner.mjs
cp apps/web/dist/runner/agentes-runner.mjs apps/web/dist/runner/talos-runner.mjs
bun build packages/setup/src/index.ts --target=node --banner "$banner" --outfile apps/web/dist/install/setup.js
bun build apps/server/src/main.ts apps/server/src/freeze-watch-worker.ts --compile --compile-jit-policy=100 --minify --outfile "$out"
