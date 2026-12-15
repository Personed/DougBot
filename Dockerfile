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
# The two operator reports documented for `docker compose exec ... bun run report:*`: bundled, with the assets their
# imports carry, because the production image no longer carries the source tree. The build-stage package.json is then
# pointed at those bundles; the repository's scripts still run the TypeScript sources in development.
RUN bun build apps/server/scripts/autonomy-report.ts apps/server/scripts/jev-report.ts \
    --target=bun --outdir=/report-scripts --external=libpg-query --external=@resvg/resvg-wasm \
 && sed -i 's#bun --env-file=.env apps/server/scripts/autonomy-report.ts#bun /app/report-scripts/autonomy-report.js#' package.json \
 && sed -i 's#bun --env-file=.env apps/server/scripts/jev-report.ts#bun /app/report-scripts/jev-report.js#' package.json
# The packages again, for the platform the image runs on (amd64 → x64, arm64 → arm64). No install scripts: they
# would run this machine's binaries against the other platform's, and nothing the server runs needs one.
RUN find . -name node_modules -type d -prune -exec rm -rf {} + \
 && bun install --frozen-lockfile --production --ignore-scripts --os=linux --cpu="$([ "$TARGETARCH" = amd64 ] && echo x64 || echo "${TARGETARCH:-x64}")"
# The two packages loaded by name at run time (their WebAssembly files live beside their code), dereferenced out of
# Bun's isolated store. Everything else is inside the compiled server or the bundled web app.
RUN mkdir -p /runtime-node-modules/@resvg /runtime-node-modules/@pgsql \
 && cp -aL node_modules/.bun/node_modules/libpg-query /runtime-node-modules/libpg-query \
 && cp -aL node_modules/.bun/node_modules/@resvg/resvg-wasm /runtime-node-modules/@resvg/resvg-wasm \
 && cp -aL node_modules/.bun/node_modules/@pgsql/types /runtime-node-modules/@pgsql/types
# The pinned agent-browser release and Obscura for the image's own architecture, both checked before they ship.
# agent-browser's hashes stay in step with AGENT_BROWSER_SHA256 (packages/adapters/src/machine-protocol.ts).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /sidecars \
 && case "$TARGETARCH" in \
      amd64) target=linux-x64; sha=b69e0f5ea76dcb51f8f75da6bcb87c7f4d81f79b5738f1f08bd121b51cb3dc57; obscura_arch=x86_64; obscura_sha=c96b3997f6a9993b113d3f680d4c0799583dace51bc6329803b34d9ec9c71b25 ;; \
      arm64) target=linux-arm64; sha=a219b10251ecd85e5787d1126dc969d926ac8d2dea325f9d94413907a8856f40; obscura_arch=aarch64; obscura_sha=ef709abd0ebe8f1c777c8bf6b143420a9469a4982e3426f3eb626adcf029a527 ;; \
      *) echo "no agent-browser or Obscura for this architecture" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /sidecars/agent-browser \
      "https://github.com/vercel-labs/agent-browser/releases/download/v0.42.0/agent-browser-${target}" \
 && echo "${sha}  /sidecars/agent-browser" | sha256sum -c - \
 && curl -fsSL -o /tmp/obscura.tar.gz \
      "https://github.com/h4ckf0r0day/obscura/releases/download/v0.2.9/obscura-${obscura_arch}-linux.tar.gz" \
 && echo "${obscura_sha}  /tmp/obscura.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/obscura.tar.gz -C /sidecars \
 && rm /tmp/obscura.tar.gz \
 && chmod 755 /sidecars/agent-browser /sidecars/obscura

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

# The Kiri agent computer (ADR 0279, as amended): deliberately separate from the server image so it carries no API
# server, web app, Chromium, Firecrawl or ffmpeg. It has only the runner, the XFCE/TigerVNC desktop, the development
# tools agents expect, agent-browser and Obscura. Obscura is headless; it replaces Chrome for browser automation, it
# is not an X11 browser window on the desktop.
FROM oven/bun:1.4.4 AS computer
LABEL org.opencontainers.image.source="https://github.com/TALOSAPP/talos"
LABEL org.opencontainers.image.title="talos-computer"
WORKDIR /app
# Xvnc is a virtual framebuffer, so no hardware Mesa driver or LLVM shader compiler is ever useful in this image;
# imlib2's PostScript/PDF loader is likewise unused for the JPEG/PNG screenshots the desktop helper takes, and the
# C preprocessor x11-xserver-utils drags in for xrdb has no compiler or runtime use here. Debian can't remove those
# pieces without removing Xvnc or scrot, whose direct dependencies stay intact.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    tigervnc-standalone-server xauth dbus-x11 \
    xfce4-session xfwm4 xfce4-panel xfdesktop4 xfce4-settings thunar xfce4-terminal \
    adwaita-icon-theme fonts-dejavu-core \
    python3 python3-gi python3-xlib xdotool scrot at-spi2-core \
    git util-linux bubblewrap ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc /usr/share/man /usr/share/locale \
 && rm -f /usr/lib/*-linux-gnu/libLLVM.so.* /usr/lib/*-linux-gnu/libgallium-*.so \
    /usr/lib/*-linux-gnu/libz3.so.* /usr/lib/*-linux-gnu/libgs.so.* /usr/lib/*-linux-gnu/libspectre.so.* \
 && rm -rf /usr/share/poppler /usr/share/ghostscript /usr/share/fonts/type1/urw-base35 /usr/share/fonts/opentype/urw-base35 \
    /usr/libexec/gcc
COPY --from=build /app/apps/web/dist/runner/agentes-runner.mjs /app/apps/web/dist/runner/agentes-runner.mjs
COPY --from=build /app/apps/web/dist/runner/talos-runner.mjs /app/apps/web/dist/runner/talos-runner.mjs
COPY --from=build /sidecars/agent-browser /usr/local/bin/agent-browser
COPY --from=build /sidecars/obscura /usr/local/bin/obscura
ENV NODE_ENV=production \
    BUN_JSC_useJIT=0 \
    AGENT_BROWSER_EXECUTABLE_PATH=/usr/local/bin/obscura \
    AGENT_BROWSER_NO_VERSION_CHECK=1
USER bun

FROM oven/bun:1.4.4 AS server
# TALOS: the published image belongs to the official repository, so whoever can read the repository can pull it
# (docs/adr/doug-0044-talos-official-repo.md).
LABEL org.opencontainers.image.source="https://github.com/TALOSAPP/talos"
WORKDIR /app
# ffmpeg makes the light copy of a video in review for phones (docs/adr/doug-0007-video-review.md), converts the
# audio the speech relay accepts and prepares media WhatsApp sends. The Doug's browser on the server
# (docs/adr/doug-0062-doug-server-browser.md) is Debian's Chromium. Chromium runs headless in this container, so
# Debian's hardware Mesa/LLVM stack, Vulkan validation layer, documentation and icon theme are dead bytes here; the
# headless smoke test runs without them.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg chromium fonts-liberation fonts-noto-color-emoji ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc /usr/share/man /usr/share/locale /usr/share/icons/Adwaita \
    /usr/share/poppler /usr/share/ghostscript /usr/share/fonts/type1/urw-base35 /usr/share/fonts/opentype/urw-base35 \
 && rm -f /usr/lib/*-linux-gnu/libLLVM.so.* /usr/lib/*-linux-gnu/libgallium-*.so \
    /usr/lib/*-linux-gnu/libz3.so.* /usr/lib/chromium/libVkLayer_khronos_validation.so
COPY --from=build /sidecars/agent-browser /usr/local/bin/agent-browser
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium
# Firecrawl Local and the Chromium it renders JavaScript pages with: no sandbox of Chrome's own, which needs the
# capabilities the container drops. FIRECRAWL_LOCAL=off leaves it unused.
COPY --from=firecrawl-local /usr/local/cargo/bin/firecrawl-local /usr/local/bin/firecrawl-local
RUN printf '#!/bin/sh\nexec /usr/bin/chromium --no-sandbox "$@"\n' > /usr/local/bin/firecrawl-chromium \
 && chmod 755 /usr/local/bin/firecrawl-chromium
ENV FIRECRAWL_CHROME_PATH=/usr/local/bin/firecrawl-chromium
# The Doug team's texts, outside /app and the web app: the server reads them at boot, no route serves them.
COPY --from=build /doug-texts/ /usr/local/share/talos/
COPY --from=build /app/talos-server /app/talos-server
COPY --from=build /app/apps/web/dist /app/apps/web/dist
COPY --from=build /report-scripts /app/report-scripts
COPY --from=build /app/packages/db/migrations-sqlite /app/packages/db/migrations-sqlite
COPY --from=build /app/packages/engine/assets /app/packages/engine/assets
COPY --from=build /runtime-node-modules /app/node_modules
COPY --from=build /app/package.json /app/package.json
COPY --from=build /app/apps/server/package.json /app/apps/server/package.json
COPY --from=build /app/LICENSE /app/NOTICE /app/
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
