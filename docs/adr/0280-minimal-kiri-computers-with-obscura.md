# 0280: Minimal Kiri computers with Obscura

Date: 2026-12-15
Status: accepted

## Context

ADR 0279 made the server image double as every Kiri agent computer's image. That kept the two in step, but it put the API server, web application, PostgreSQL parser dependencies, Firecrawl, ffmpeg and Chromium in every computer only to run the runner, a desktop and browser automation. The uncompressed image measured several gigabytes, most of it unrelated to an agent computer. It also made a low-cost VPS carry the same large runtime once for the server and again in Kiri's image store.

The browser did not need Chromium specifically. The runner drives browsers through `agent-browser`, a CDP client. Obscura is a small headless browser engine that speaks CDP and keeps persistent cookies and storage per profile. Measured with one page open, it uses tens of megabytes rather than Chromium's hundreds.

## Decision

Kiri agent computers use a separate minimal image, published as `ghcr.io/personed/talos-computer`. It contains the runner bundle, XFCE/TigerVNC, the basic development tools agents expect, `agent-browser` and Obscura's `serve` binary (not its batch-scrape worker, which browser automation never starts). It does not contain the API server, web application, Firecrawl, ffmpeg, Chrome or Chromium. `AGENT_BROWSER_EXECUTABLE_PATH=/usr/local/bin/obscura` is part of the image, so the runner chooses Obscura without configuration.

The server image remains the product image and still carries Chromium for the server's own browser and Firecrawl's JavaScript rendering, plus ffmpeg for the media and speech features that already depended on it. It no longer carries the desktop/runtime layer needed only by agent computers or the production `node_modules` tree used to compile it. The compiled server is self-contained except for the small WASM packages it explicitly loads at runtime, which the image copies beside it; the two documented operator reports are bundled separately so `bun run report:autonomy` and `bun run report:jev` still work in the container.

The computer image keeps only the XFCE pieces the desktop uses. It carries no Debian Node.js/npm tree, duplicated icon theme, package documentation, translations, hardware Mesa/LLVM shader stack, PostScript/PDF image loader, or preprocessor dragged in by X11 utilities. Xvnc, XFCE, xdotool and JPEG/PNG screenshots were exercised after those removals.

The runner treats Chrome and Obscura as two engines behind the same `agent-browser` boundary. Obscura starts with `obscura serve`, one worker, a persistent `--storage-dir` in the agent's browser profile, loopback/private-network access and file access for the start page. Because Obscura is headless, Browser on the desktop is answered as `browser_headless`: there is no browser window to raise on X11. The desktop itself remains the computer's Tela; browser pages remain visible through the browser stream.

Obscura v0.2.9 scopes CDP targets to the connection that created them and reports a static `/json/list`. The runner therefore does not open a second direct CDP connection for an Obscura page. Browser automation, input, screenshots and viewport sizing go through the `agent-browser` daemon/relay that owns the targets. Features that depended on the runner's second connection are degraded there: no independent network byte counter, tab cleanup by CDP target list, mobile UA/touch emulation, direct page-input socket, crash detection, or Vault GET-exfiltration guard. These are explicit tradeoffs of the minimal computer, not silent behavior.

One active Kiri computer is bounded by `KIRI_COMPUTER_MEMORY_MB` (512 MiB by default, swap included) and `KIRI_COMPUTER_CPU` (0.75 CPU by default). Stopped computers still consume no CPU or memory. The Docker Compose app and meeting-bot defaults are reduced so a small installation can start on 1 vCPU, 3 GB RAM and 30 GB storage; operators can raise each limit when they run larger machines.

The updater treats `deploy/kiri/docker-compose.yml` as part of the installation when that overlay is already in use. It downloads the overlay beside the main compose file, rolls both back together after a failed update and, when the repair changes the overlay, force-recreates the server once (Compose environment is fixed when a container is created, and a no-op recreation would otherwise leave the announced restart hold pending) and itself (an updater container created before this split does not yet have the overlay's Kiri socket mount). If that recreation is not healthy, the previous overlay returns and the server is recreated on it. The base compose file does not forward `KIRI_AGENT_IMAGE` to the updater: only the Kiri overlay opts the updater into pulling the computer image, so a leftover variable on a non-Kiri installation cannot hold every server update back.

## Consequences

- The server image and computer image are built from the same Dockerfile and published together, so their runner/protocol versions stay in step without sharing gigabytes of unrelated runtime. The measured amd64 build is 1.76 GB for the server and 958 MB for a computer as Docker reports them (about 533 MB and 263 MB compressed for download), instead of carrying the multi-gigabyte server image in both stores. In a capped container running Xvnc, XFCE, Obscura and agent-browser, the active computer measured 98 MiB of its 512 MiB limit and 0.18% CPU while idle; the booted server measured about 136 MiB and 0.4% CPU after startup.
- Kiri pulls `ghcr.io/personed/talos-computer:edge` by default. The updater pulls that image through Kiri's own socket with the app image so computers created after an update have the matching runtime. A computer's volume keeps its pairing, files and desktop state; once it is asleep, an outdated container is recreated on the current image, and the updater prunes labeled computer images only after no container uses them.
- This amends ADR 0279's same-image consequence. The dedicated-container boundary and sleep/wake model are unchanged.
- Obscura is younger than Chromium and identifies as an older Chrome version to CDP clients. Sites with very new browser requirements or complex rendering edge cases may behave differently; an operator can point `KIRI_AGENT_IMAGE` at a custom image with Chrome if compatibility matters more than memory and disk.
- The minimal computer keeps `git` and Bun but does not carry Debian's Node.js/npm dependency tree. Agents that need a specific Node version can install it in their persistent computer volume when the task requires it; the default image does not pay that memory, disk and attack-surface cost for every agent.
- The lost direct-CDP capabilities should be restored only behind an engine-independent mechanism, for example a CDP proxy that shares one owning connection or an Obscura release with connection-independent targets. Reopening a second target connection would observe the wrong target set.
