# TALOS image: API, WebSocket, workers and the web app in one Bun process.
# Self-hosting runs it with docker-compose.yml; agentes.chat Cloud runs the same image.
#
# One Dockerfile for amd64 and arm64 (docs/adr/doug-0044-talos-official-repo.md, addendum 2026-11-23). Bun runs only
# on the machine that builds: the build stage compiles there, then installs the packages for the image's platform
# (`--cpu`), whose native parts are prebuilt per platform. The image's own stage runs no Bun at build time, so an
# amd64 server builds the arm64 image without Bun under QEMU, which crashes (only apt runs emulated).
FROM --platform=$BUILDPLATFORM oven/bun:1.4.4 AS build
WORKDIR /app
ARG TARGETARCH
COPY . .
# The commit's export for the source offer is read by its own stage below and never ships as it is.
RUN rm -rf .source-offer \
 && bun install --frozen-lockfile \
 && bun run --filter '@talos/web' build \
 && bun build apps/server/runner/main.ts --target=node --banner '#!/usr/bin/env node' --outfile apps/web/dist/runner/talos-runner.mjs \
 && cp apps/web/dist/runner/talos-runner.mjs apps/web/dist/runner/agentes-runner.mjs \
 && bun build apps/server/src/main.ts apps/server/src/freeze-watch-worker.ts --target="bun-linux-$([ "$TARGETARCH" = arm64 ] && echo arm64 || echo x64)" --compile --compile-jit-policy=100 --minify --outfile /app/talos-server
# The runner under both its names (apps/server/runner/names.ts): a computer's update fetches the one it runs as.
# TALOS: the setup the installer runs, served at /install/setup.js so it matches this image
# (docs/adr/doug-0044-talos-official-repo.md).
RUN bun build packages/setup/src/index.ts --target=node --banner '#!/usr/bin/env node' --outfile apps/web/dist/install/setup.js
# The Doug team's texts, when the build context has them (`.doug-texts/texts.json`, never in git:
# docs/adr/doug-0063-protected-house-material.md, addendum 2026-12-03): taken out of the code tree into /doug-texts.
# Only the bundle the cleaning made goes in. Without a file, or with a broken, incomplete or original one, the image
# carries none and the build goes on, saying why (also in doug-team-texts.status).
RUN bun packages/engine/scripts/doug-team-image.ts .doug-texts /doug-texts
# The packages again, for the platform the image runs on (amd64 → x64, arm64 → arm64). No install scripts: they
# would run this machine's binaries against the other platform's, and nothing the server runs needs one.
RUN find . -name node_modules -type d -prune -exec rm -rf {} + \
 && bun install --frozen-lockfile --production --ignore-scripts --os=linux --cpu="$([ "$TARGETARCH" = amd64 ] && echo x64 || echo "${TARGETARCH:-x64}")"

# Firecrawl Local (docs/adr/doug-0113-firecrawl-local.md): the pinned release, compiled from its source. Like Bun above,
# the compiler runs on the machine that builds: for the other platform it cross-compiles, so an amd64 server doesn't
# spend an hour on it under QEMU. cmake is for aws-lc-sys, its TLS.
FROM --platform=$BUILDPLATFORM rust:1-slim-bookworm AS firecrawl-local
ARG BUILDARCH
ARG TARGETARCH
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential cmake pkg-config \
 && case "${TARGETARCH:-$BUILDARCH}" in \
      "$BUILDARCH") triple="$(rustc -vV | sed -n 's/^host: //p')" ;; \
      amd64) triple=x86_64-unknown-linux-gnu; gnu=x86-64-linux-gnu; cc=x86_64-linux-gnu ;; \
      arm64) triple=aarch64-unknown-linux-gnu; gnu=aarch64-linux-gnu; cc=aarch64-linux-gnu ;; \
      *) echo "no firecrawl-local for this architecture" >&2; exit 1 ;; \
    esac \
 && if [ -n "${cc:-}" ]; then \
      apt-get install -y --no-install-recommends "g++-${gnu}" \
      && rustup target add "$triple" \
      && under="$(echo "$triple" | tr - _)" \
      && export "CC_${under}=${cc}-gcc" "CXX_${under}=${cc}-g++" "AR_${under}=${cc}-ar" \
           "CARGO_TARGET_$(echo "$under" | tr '[:lower:]' '[:upper:]')_LINKER=${cc}-gcc"; \
    fi \
 && cargo install firecrawl-local --version 0.1.1 --locked --target "$triple" \
 && rm -rf /var/lib/apt/lists/*

# The source this image was built from, for the server to offer its users (AGPL-3.0 section 13,
# docs/adr/doug-0125-source-offer.md). The context has no .git, so the commit's files come from git before the build,
# as `.source-offer/commit.tar` (`git archive --format=tar HEAD`, as deploy/publish-image.sh does); without it, or
# without DOUG_COMMIT, the image carries no archive. Nothing serves it unless SOURCE_ARCHIVE=on.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.4 AS source-offer
WORKDIR /offer
COPY scripts/source-offer.ts scripts/leak-names.ts tool/
COPY .source-offer/ in/
ARG DOUG_COMMIT=""
RUN bun tool/source-offer.ts --in in --out out --commit "$DOUG_COMMIT"

FROM oven/bun:1.4.4
# TALOS: the published image belongs to the official repository, so whoever can read the repository can pull it
# (docs/adr/doug-0044-talos-official-repo.md).
LABEL org.opencontainers.image.source="https://github.com/TALOSAPP/talos"
WORKDIR /app
# ffmpeg makes the light copy of a video in review for phones (docs/adr/doug-0007-video-review.md); without it the
# apps play the original.
RUN apt-get update  && apt-get install -y --no-install-recommends ffmpeg  && rm -rf /var/lib/apt/lists/*
# The Doug's browser on the server (docs/adr/doug-0062-doug-server-browser.md): Debian's Chromium and the pinned
# agent-browser release, checked against its SHA-256 (AGENT_BROWSER_VERSION and AGENT_BROWSER_SHA256 in
# packages/adapters/src/machine-protocol.ts; a test holds them equal). SERVER_BROWSER=off leaves them unused.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-color-emoji ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && case "$(dpkg --print-architecture)" in \
      amd64) target=linux-x64; sha=b69e0f5ea76dcb51f8f75da6bcb87c7f4d81f79b5738f1f08bd121b51cb3dc57 ;; \
      arm64) target=linux-arm64; sha=a219b10251ecd85e5787d1126dc969d926ac8d2dea325f9d94413907a8856f40 ;; \
      *) echo "no agent-browser for this architecture" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /usr/local/bin/agent-browser \
      "https://github.com/vercel-labs/agent-browser/releases/download/v0.42.0/agent-browser-${target}" \
 && echo "${sha}  /usr/local/bin/agent-browser" | sha256sum -c - \
 && chmod 755 /usr/local/bin/agent-browser
# An agent computer in Kiri runs this same image (ADR 0279): its runner, XFCE screen and TigerVNC, and the basic
# development tools agents expect. They are small beside Chromium, so the server image doubles as the
# agent-computer image: no second image build or tag to keep in step, and Kiri pulls this same image once if needed.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    tigervnc-standalone-server xauth dbus-x11 \
    xfce4-session xfwm4 xfce4-panel xfdesktop4 xfce4-settings thunar xfce4-terminal \
    adwaita-icon-theme elementary-xfce-icon-theme fonts-noto-core \
    python3 python3-pip python3-gi python3-xlib xdotool scrot at-spi2-core \
    git nodejs npm util-linux bubblewrap \
 && rm -rf /var/lib/apt/lists/*
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium
# Firecrawl Local and the Chromium it renders JavaScript pages with: no sandbox of Chrome's own, which needs the
# capabilities the container drops. FIRECRAWL_LOCAL=off leaves it unused.
COPY --from=firecrawl-local /usr/local/cargo/bin/firecrawl-local /usr/local/bin/firecrawl-local
RUN printf '#!/bin/sh\nexec /usr/bin/chromium --no-sandbox "$@"\n' > /usr/local/bin/firecrawl-chromium \
 && chmod 755 /usr/local/bin/firecrawl-chromium
ENV FIRECRAWL_CHROME_PATH=/usr/local/bin/firecrawl-chromium
# The Doug team's texts, outside /app and the web app: the server reads them at boot, no route serves them.
COPY --from=build /doug-texts/ /usr/local/share/talos/
COPY --from=build /app /app
# A named volume mounted on an empty image directory takes its owner: DATABASE_URL and FILES_DIR both live under it.
RUN install -d -o bun -g bun /app/data /app/data/files /app/data/workspaces
VOLUME ["/app/data"]
COPY --from=source-offer /offer/out /app/source-offer
# The root filesystem can be read-only: the server writes only to /tmp and the mounted /app/data, and the
# base image already turns off Bun's transpiler cache (BUN_RUNTIME_TRANSPILER_CACHE_PATH=0).
# The commit this image was built from (`--build-arg DOUG_COMMIT=$(git rev-parse HEAD)`): the owner's update button
# compares it with the newest published image (docs/adr/doug-0063-update-from-the-app.md). Last, so it never costs the
# layers above their cache. DOUG_BUILT_AT (`$(git log -1 --format=%cI)`) is that commit's date: TALOS's own site names it
# as the newest server's (docs/adr/doug-0071-outdated-server-notice.md).
ARG DOUG_COMMIT=""
ARG DOUG_BUILT_AT=""
ENV NODE_ENV=production \
    WEB_DIR=/app/apps/web/dist \
    SOURCE_ARCHIVE_DIR=/app/source-offer \
    PORT=3000 \
    BUN_JSC_useJIT=0 \
    DOUG_COMMIT=$DOUG_COMMIT \
    DOUG_BUILT_AT=$DOUG_BUILT_AT
USER bun
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=120s \
  CMD ["bun", "-e", "const b='http://127.0.0.1:'+(process.env.PORT||3000);Promise.all([fetch(b+'/api/health'),fetch(b+'/'),fetch(b+'/index.html')]).then(async([h,root,p])=>{if(!h.ok||!root.ok||!p.ok)process.exit(1);const t=(await p.text()).replace(/<noscript\\b[^>]*>[\\s\\S]*?<\\/noscript>/gi,'');const sm=/<script\\b(?=[^>]*\\btype=[\"']?module[\"']?)[^>]*\\bsrc=[\"'](\\/assets\\/[^\"']+)[\"']/i.exec(t);const cm=/<link\\b(?=[^>]*\\brel=[\"']?stylesheet[\"']?)[^>]*\\bhref=[\"'](\\/assets\\/[^\"']+)[\"']/i.exec(t);if(!sm||!cm)process.exit(1);const [s,c]=await Promise.all([fetch(b+sm[1]),fetch(b+cm[1])]);process.exit(s.ok&&c.ok?0:1)},()=>process.exit(1))"]
# ENTRYPOINT, not CMD, so `docker compose run --rm agentes migrate` reaches main.ts as argv. An
# absolute path: `docker run -w /work … setup` runs it from the directory being set up.
ENTRYPOINT ["/app/talos-server"]
