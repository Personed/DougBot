# ADR doug-0139: In-Memory HTTP Read Cache, Session Cache, and Precompressed Delivery

- Status: Accepted
- Date: 2026-12-06

## Context

App startup and screen transitions repeatedly hit the database and re-serialized responses on hot read endpoints (`/boot`, `/channels`, `/dms`, `/messages`, `/me`, `/agents`, `/people`, `/connectors`, `/auth-config`, `/instance`). During initial bursts, session resolution added repeated database reads per request, while static assets and localized HTML were read and negotiated per request without a bounded in-memory representation.

At the same time, Mobile 4G Core Web Vitals (CWV) proved highly sensitive to both the number of boot requests and total wire bytes transferred during first load. Any caching or compression mechanism must also preserve multi-tenant workspace isolation, keep credentials/vault/audit paths uncached, invalidate immediately on writes and realtime events, and remain disabled in tests unless `cachesEnabled()` is active.

## Decision

1. **In-memory API read cache (`apps/server/src/http/read-cache.ts`):**
   - Attach a per-app (`createApp`) bounded LRU cache (2,048 entries / 32 MiB max; max 2 MiB per entry) in `apps/server/src/app.ts` under `/api/*`, active only when `cachesEnabled()` returns true.
   - Cache only HTTP `200` `application/json` responses on an explicit allowlist of public, user, and organization read paths with short TTLs (`10–60 s`), keyed by person and workspace epochs plus `accept-language` and `x-agentes-client`.
   - Enforce a strict `NEVER` denylist blocking `/vault`, `/secrets`, `/credentials`, `/audit/export`, non-JSON payloads, errors, and any response with `set-cookie` or existing transfer/content encoding.
   - Store plain bytes and lazily generate `zstd` (level 3) and `gzip` (level 5) buffers once per entry for responses at or above `COMPRESS_MIN_BYTES`, coalesce concurrent misses via singleflight, and expose cache status through `x-cache`.
   - Bump epochs in `finally` on non-GET/HEAD requests (`afterWrite`) and on process `pubsub` publications/subscriptions (`org:*`, `user:*`, `channel:*`, `chat-activity`, `CACHE_TOPIC`, `listenResumedTopic`) so mutations and realtime events invalidate matching reads before the next lookup.

2. **Short session cache & parallel `/boot` (`apps/server/src/auth.ts`, `apps/server/src/routes/app/boot.ts`):**
   - Cache valid, non-bearer, unblocked, non-deleting Better Auth cookie sessions (`sessionOf`) in a bounded per-`Auth` LRU (2,048 entries, 5 s TTL) when `cachesEnabled()` is active, using a monotonic invalidation generation guard.
   - Clear matching or all entries via `invalidateAuthSessionCache` on `/api/auth/*` mutations, device-account switches and sign-outs, `/api/app/*` writes, and `membership.*` / `member.*` events.
   - Run the organization membership lookup in parallel alongside the workspace parts inside `GET /api/app/organizations/{orgId}/boot`.

3. **Build precompression, boot chunk coalescing, and RAM static middleware (`apps/web/vite-precompress.ts`, `apps/web/vite.config.ts`, `apps/server/src/http/static-assets.ts`, `compress.ts`, `page-lang.ts`):**
   - Emit `.zst` (level 17) alongside `.br` (level 11) and `.gz` during `@talos/web` builds using a bounded 4-worker concurrency pool.
   - Coalesce small universal boot modules (`vendor-i18n`, `boot-shared`, `org-shell`) in `apps/web/vite.config.ts` while preserving `includeDependenciesRecursively: false` and zero circular chunk warnings.
   - Replace Hono's per-request static disk handler with `createPrecompressedStatic`: a bounded 32 MiB LRU RAM cache keyed by `mtimeMs:size` with weak `ETag`, `304 Not Modified`, `HEAD`, SPA fallback support, and path-traversal / `.map` protection, while preserving `Vary: Accept-Encoding`.
   - Support dynamic `zstd` encoding (`zstd -> gzip -> identity`) on API JSON responses in `compress.ts` and `read-cache.ts`.

4. **Asymmetric encoding negotiation (`static-assets.ts`, `page-lang.ts` vs. `read-cache.ts`, `compress.ts`):**
   - Empirically, build-time Brotli (level 11) produces 6–16% smaller files than build-time Zstd (level 17) on static HTML/JS/CSS (`index.html` and boot scripts), whereas runtime Zstd (level 3) outperforms gzip in compression ratio and CPU cost on dynamic API JSON.
   - Serving `.zst` ahead of `.br` for static assets increased Mobile 4G wire bytes and caused CWV LCP/TBT regressions; therefore `static-assets.ts` and `page-lang.ts` select the **smallest existing sidecar** within the client's highest-weight `Accept-Encoding` tier (tie-breaking `br -> zstd -> gzip`), while API JSON continues to prefer `zstd`.

## Consequences

- Warm API reads drop to `0.08–0.15 ms` p50 locally (`GET /boot` `49.41 ms -> 0.11 ms`) while live write-invalidation probes confirm immediate cache misses after mutations.
- Static `/login` reload performs `0` network asset requests (`0.0 KB`), and all 6 desktop + Mobile 4G CWV scenarios (`/login`, `/channel`, `/home`) pass within recommended thresholds.
- Requires zero database migrations and makes zero modifications to `apps/mobile` or `apps/desktop`.
