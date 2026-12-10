#!/bin/sh
# Vertra's native Bun build: web assets, then the server binary.
set -eu

out=${1:-/app/dougbot-server}

(
  cd apps/web
  bunx vite build --mode vertra
  bun scripts/check-dist.ts dist
)
bun build apps/server/src/main.ts apps/server/src/freeze-watch-worker.ts --compile --compile-jit-policy=100 --minify --outfile "$out"
