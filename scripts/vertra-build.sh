#!/bin/sh
# Vertra's native Bun build: web assets, the computer runner and installer served with them, then the server binary.
set -eu

out=${1:-/app/dougbot-server}
banner='#!/usr/bin/env node'

(
  cd apps/web
  bunx vite build --mode vertra
  bun scripts/check-dist.ts dist
)
bun build apps/server/runner/main.ts --target=node --banner "$banner" --outfile apps/web/dist/runner/agentes-runner.mjs
cp apps/web/dist/runner/agentes-runner.mjs apps/web/dist/runner/dougbot-runner.mjs
bun build packages/setup/src/index.ts --target=node --banner "$banner" --outfile apps/web/dist/install/setup.js
bun build apps/server/src/main.ts apps/server/src/freeze-watch-worker.ts --compile --compile-jit-policy=100 --minify --outfile "$out"
