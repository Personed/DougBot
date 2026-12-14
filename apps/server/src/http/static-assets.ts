import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import type { MiddlewareHandler } from "hono";

export type SupportedEncoding = "zstd" | "br" | "gzip";

export interface PrecompressedStaticOptions {
  root: string;
  /** Serve a fixed relative file (e.g., "index.html") instead of the request path. */
  path?: string;
  /** Optional bounded in-memory asset cache size in bytes (default 32 MiB). */
  maxCacheBytes?: number;
}

const DEFAULT_MAX_CACHE_BYTES = 32 * 1024 * 1024;
const ENCODING_ORDER: readonly SupportedEncoding[] = ["br", "zstd", "gzip"];
const ENCODING_EXT: Record<SupportedEncoding, string> = {
  zstd: ".zst",
  br: ".br",
  gzip: ".gz",
};
const SOURCE_MAP_RE = /\.map(?:\.(?:zst|br|gz))?$/i;

const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".wasm": "application/wasm",
};

export interface ParsedAcceptEncoding {
  weights: Map<string, number>;
  wildcard: number | null;
}

/** Parse an `Accept-Encoding` header into normalized coding weights (RFC 9110). */
export function parseAcceptEncoding(header: string | undefined): ParsedAcceptEncoding {
  const weights = new Map<string, number>();
  let wildcard: number | null = null;
  if (!header) return { weights, wildcard };

  for (const part of header.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [rawName = "", ...params] = trimmed.split(";");
    const rawCoding = rawName.trim().toLowerCase();
    if (!rawCoding) continue;
    const coding = rawCoding === "x-gzip" ? "gzip" : rawCoding;

    let weight = 1;
    for (const param of params) {
      const p = param.trim().toLowerCase();
      if (p.startsWith("q=")) {
        const parsed = Number(p.slice(2).trim());
        weight = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
        break;
      }
    }

    if (coding === "*") {
      wildcard = wildcard === null ? weight : Math.max(wildcard, weight);
    } else {
      const prev = weights.get(coding);
      weights.set(coding, prev === undefined ? weight : Math.max(prev, weight));
    }
  }

  return { weights, wildcard };
}

/** Weight for a single encoding given a parsed `Accept-Encoding` header (0 means forbidden/unsupported). */
export function encodingWeight(parsed: ParsedAcceptEncoding, encoding: string): number {
  const explicit = parsed.weights.get(encoding);
  if (explicit !== undefined) return explicit;
  return parsed.wildcard ?? 0;
}

/**
 * Pick the best encoding from `available` (ordered by server preference, e.g. `["zstd", "br", "gzip"]`)
 * according to `Accept-Encoding` weights. `q=0` explicitly forbids an encoding; ties break by `available` order.
 */
export function pickEncoding<T extends string>(header: string | undefined, available: readonly T[]): T | null {
  if (!header) return null;
  const parsed = parseAcceptEncoding(header);
  let best: T | null = null;
  let bestWeight = 0;
  for (const encoding of available) {
    const w = encodingWeight(parsed, encoding);
    if (w > bestWeight) {
      bestWeight = w;
      best = encoding;
    }
  }
  return best;
}

/** Return accepted encodings from `ENCODING_ORDER` grouped into descending `q`-weight tiers (`br -> zstd -> gzip` tie-break). */
function acceptedEncodingTiers(header: string | undefined): SupportedEncoding[][] {
  if (!header) return [];
  const parsed = parseAcceptEncoding(header);
  const scored: Array<{ encoding: SupportedEncoding; weight: number; rank: number }> = [];
  for (const [rank, encoding] of ENCODING_ORDER.entries()) {
    const weight = encodingWeight(parsed, encoding);
    if (weight > 0) scored.push({ encoding, weight, rank });
  }
  scored.sort((a, b) => b.weight - a.weight || a.rank - b.rank);
  const tiers: SupportedEncoding[][] = [];
  let prevWeight: number | null = null;
  for (const item of scored) {
    if (prevWeight === null || item.weight !== prevWeight) {
      tiers.push([item.encoding]);
      prevWeight = item.weight;
    } else {
      tiers[tiers.length - 1]?.push(item.encoding);
    }
  }
  return tiers;
}

function contentTypeFor(filePath: string): string {
  return CONTENT_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function stripWeak(tag: string): string {
  return tag.startsWith("W/") ? tag.slice(2) : tag;
}

function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  const target = stripWeak(etag);
  for (const part of trimmed.split(",")) {
    const candidate = part.trim();
    if (!candidate) continue;
    if (candidate === "*" || stripWeak(candidate) === target) return true;
  }
  return false;
}

function isSafeRelativePath(decodedPath: string): boolean {
  if (decodedPath.includes("\0") || decodedPath.includes("\\")) return false;
  for (const segment of decodedPath.split("/")) {
    if (segment === ".." || segment === ".landing") return false;
  }
  return true;
}

async function statFile(filePath: string): Promise<{ mtimeMs: number; size: number; isDirectory: boolean } | null> {
  try {
    const st = await stat(filePath);
    if (st.isFile()) return { mtimeMs: st.mtimeMs, size: st.size, isDirectory: false };
    if (st.isDirectory()) return { mtimeMs: st.mtimeMs, size: st.size, isDirectory: true };
    return null;
  } catch {
    return null;
  }
}

interface CacheEntry {
  bytes: Uint8Array;
  stamp: string;
  etag: string;
}

/**
 * Bounded LRU RAM-cached static & SPA middleware negotiating precompressed sidecars
 * (`zstd` -> `br` -> `gzip` -> raw) with weak ETags, `304 Not Modified`, and `HEAD` support.
 */
export function createPrecompressedStatic(options: PrecompressedStaticOptions): MiddlewareHandler {
  const rootDir = resolve(options.root);
  const rootPrefix = rootDir.endsWith(sep) ? rootDir : `${rootDir}${sep}`;
  const maxCacheBytes = Math.max(0, options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES);
  const fixedPath = options.path !== undefined ? resolve(rootDir, options.path.replace(/^\/+/, "")) : null;

  if (fixedPath && fixedPath !== rootDir && !fixedPath.startsWith(rootPrefix)) {
    throw new Error(`Static path escapes root: ${options.path}`);
  }

  const cache = new Map<string, CacheEntry>();
  let cacheBytes = 0;

  function getCached(key: string, stamp: string): CacheEntry | null {
    const entry = cache.get(key);
    if (!entry) return null;
    if (entry.stamp !== stamp) {
      cache.delete(key);
      cacheBytes -= entry.bytes.byteLength;
      return null;
    }
    // Refresh LRU recency.
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }

  function setCached(key: string, entry: CacheEntry): void {
    const size = entry.bytes.byteLength;
    if (size > maxCacheBytes) return;
    const prev = cache.get(key);
    if (prev) {
      cache.delete(key);
      cacheBytes -= prev.bytes.byteLength;
    }
    while (cacheBytes + size > maxCacheBytes && cache.size > 0) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldest) cacheBytes -= oldest.bytes.byteLength;
    }
    cache.set(key, entry);
    cacheBytes += size;
  }

  return async (c, next) => {
    const method = c.req.method;
    if (method !== "GET" && method !== "HEAD") {
      await next();
      return;
    }

    let basePath: string;
    if (fixedPath) {
      basePath = fixedPath;
    } else {
      let decoded: string;
      try {
        decoded = decodeURIComponent(c.req.path);
      } catch {
        await next();
        return;
      }
      if (!isSafeRelativePath(decoded) || SOURCE_MAP_RE.test(decoded)) {
        await next();
        return;
      }
      const rel = decoded.replace(/^\/+/, "");
      const candidate = resolve(rootDir, rel);
      if (candidate !== rootDir && !candidate.startsWith(rootPrefix)) {
        await next();
        return;
      }
      basePath = candidate;
    }

    let baseStat = await statFile(basePath);
    if (baseStat?.isDirectory) {
      const indexCandidate = join(basePath, "index.html");
      const indexStat = await statFile(indexCandidate);
      if (indexStat && !indexStat.isDirectory) {
        basePath = indexCandidate;
        baseStat = indexStat;
      } else {
        baseStat = null;
      }
    }
    if (!baseStat || baseStat.isDirectory) {
      await next();
      return;
    }

    const tiers = acceptedEncodingTiers(c.req.header("accept-encoding"));
    let chosenEncoding: SupportedEncoding | null = null;
    let servePath = basePath;
    let serveStat = baseStat;

    for (const tier of tiers) {
      const candidates = await Promise.all(
        tier.map(async (encoding) => {
          const sidecarPath = `${basePath}${ENCODING_EXT[encoding]}`;
          const sidecarStat = await statFile(sidecarPath);
          return sidecarStat && !sidecarStat.isDirectory ? { encoding, sidecarPath, sidecarStat } : null;
        }),
      );
      let best: {
        encoding: SupportedEncoding;
        sidecarPath: string;
        sidecarStat: { mtimeMs: number; size: number; isDirectory: boolean };
      } | null = null;
      for (const candidate of candidates) {
        if (!candidate) continue;
        if (!best || candidate.sidecarStat.size < best.sidecarStat.size) {
          best = candidate;
        }
      }
      if (best) {
        chosenEncoding = best.encoding;
        servePath = best.sidecarPath;
        serveStat = best.sidecarStat;
        break;
      }
    }

    const stamp = `${serveStat.mtimeMs}:${serveStat.size}`;
    const encKey = chosenEncoding ?? "raw";
    const etag = `W/"${Math.round(serveStat.mtimeMs * 1000).toString(36)}-${serveStat.size.toString(36)}${chosenEncoding ? `-${chosenEncoding}` : ""}"`;
    c.header("content-type", contentTypeFor(basePath));
    c.header("vary", "Accept-Encoding", { append: true });
    c.header("etag", etag);
    if (chosenEncoding) c.header("content-encoding", chosenEncoding);

    if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
      return c.newResponse(null, 304);
    }

    if (method === "HEAD") {
      c.header("content-length", String(serveStat.size));
      return c.newResponse(null, 200);
    }

    if (serveStat.size > maxCacheBytes) {
      c.header("content-length", String(serveStat.size));
      return c.newResponse(Bun.file(servePath).stream(), 200);
    }

    const cacheKey = `${basePath}\0${encKey}`;
    let entry = getCached(cacheKey, stamp);
    if (!entry) {
      const buf = await readFile(servePath);
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      entry = { bytes, stamp, etag };
      setCached(cacheKey, entry);
    }

    c.header("content-length", String(entry.bytes.byteLength));
    return c.newResponse(entry.bytes as Uint8Array<ArrayBuffer>, 200);
  };
}
