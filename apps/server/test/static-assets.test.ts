import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync, zstdDecompressSync } from "node:zlib";
import { Hono } from "hono";
import { createPrecompressedStatic, parseAcceptEncoding, pickEncoding } from "../src/http/static-assets";

describe("Accept-Encoding negotiation", () => {
  test("prefers zstd > br > gzip on equal weights and respects q=0 and wildcard", () => {
    const all = ["zstd", "br", "gzip"] as const;
    expect(pickEncoding("gzip, deflate, br, zstd", all)).toBe("zstd");
    expect(pickEncoding("gzip, deflate, br", all)).toBe("br");
    expect(pickEncoding("gzip, deflate", all)).toBe("gzip");
    expect(pickEncoding("x-gzip", all)).toBe("gzip");
    expect(pickEncoding(undefined, all)).toBeNull();
    expect(pickEncoding("identity", all)).toBeNull();

    // q=0 explicitly forbids even when wildcard is present.
    expect(pickEncoding("zstd;q=0, *", all)).toBe("br");
    expect(pickEncoding("zstd;q=0, br;q=0, *", all)).toBe("gzip");
    expect(pickEncoding("zstd;q=0, br;q=0, gzip;q=0, *", all)).toBeNull();
    expect(pickEncoding("*;q=0", all)).toBeNull();
    expect(pickEncoding("gzip, *;q=0", all)).toBe("gzip");

    // Higher explicit weight wins over server tie-break order.
    expect(pickEncoding("gzip;q=1.0, zstd;q=0.5", all)).toBe("gzip");
    expect(parseAcceptEncoding("br;q=0.8, zstd;q=0.8").weights.get("zstd")).toBe(0.8);
  });
});

describe("createPrecompressedStatic", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "talos-static-assets-"));
    mkdirSync(join(dir, "assets"), { recursive: true });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function writeWithSidecars(
    relPath: string,
    content: string,
    kinds: Array<"zst" | "br" | "gz"> = ["zst", "br", "gz"],
  ) {
    const full = join(dir, relPath);
    const raw = Buffer.from(content, "utf8");
    writeFileSync(full, raw);
    if (kinds.includes("zst")) writeFileSync(`${full}.zst`, Bun.zstdCompressSync(raw, { level: 3 }));
    if (kinds.includes("br")) writeFileSync(`${full}.br`, brotliCompressSync(raw));
    if (kinds.includes("gz")) writeFileSync(`${full}.gz`, gzipSync(raw));
    return full;
  }

  test("picks smallest sidecar in top weight tier and respects q weights and fallbacks", async () => {
    const jsBody = `export const msg = "${"hello-world-".repeat(120)}";\n`;
    writeWithSidecars("assets/app.js", jsBody);
    // Deliberately make .br smaller in one asset and .zst smaller in another to verify smallest-bytes selection.
    writeFileSync(join(dir, "assets/br-smaller.js"), "plain-payload");
    writeFileSync(join(dir, "assets/br-smaller.js.br"), Buffer.from("br"));
    writeFileSync(join(dir, "assets/br-smaller.js.zst"), Buffer.from("zstd-larger"));
    writeFileSync(join(dir, "assets/br-smaller.js.gz"), Buffer.from("gzip-largest"));

    writeFileSync(join(dir, "assets/zst-smaller.js"), "plain-payload");
    writeFileSync(join(dir, "assets/zst-smaller.js.br"), Buffer.from("br-larger"));
    writeFileSync(join(dir, "assets/zst-smaller.js.zst"), Buffer.from("z"));
    writeFileSync(join(dir, "assets/zst-smaller.js.gz"), Buffer.from("gzip-largest"));

    writeWithSidecars("assets/gz-only.css", `body { color: red; /* ${"a".repeat(1200)} */ }`, ["gz"]);
    writeWithSidecars("assets/raw-only.svg", "<svg></svg>", []);

    const app = new Hono();
    app.use("/*", createPrecompressedStatic({ root: dir }));
    app.all("*", (c) => c.text("Not found", 404));

    const smallBr = await app.request("/assets/br-smaller.js", {
      headers: { "accept-encoding": "gzip, deflate, br, zstd" },
    });
    expect(smallBr.status).toBe(200);
    expect(smallBr.headers.get("content-encoding")).toBe("br");
    expect(smallBr.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(smallBr.headers.get("vary")).toBe("Accept-Encoding");
    expect(smallBr.headers.get("etag")).toMatch(/^W\/".*-br"$/);

    const smallZst = await app.request("/assets/zst-smaller.js", {
      headers: { "accept-encoding": "gzip, deflate, br, zstd" },
    });
    expect(smallZst.status).toBe(200);
    expect(smallZst.headers.get("content-encoding")).toBe("zstd");
    expect(smallZst.headers.get("etag")).toMatch(/^W\/".*-zstd"$/);

    // Explicit higher weight beats smaller size in a lower weight tier.
    const zstdPreferred = await app.request("/assets/app.js", {
      headers: { "accept-encoding": "zstd;q=1.0, br;q=0.5, gzip" },
    });
    expect(zstdPreferred.headers.get("content-encoding")).toBe("zstd");
    expect(zstdDecompressSync(Buffer.from(await zstdPreferred.arrayBuffer())).toString("utf8")).toBe(jsBody);

    const zstdOnly = await app.request("/assets/app.js", {
      headers: { "accept-encoding": "br;q=0, zstd, gzip" },
    });
    expect(zstdOnly.headers.get("content-encoding")).toBe("zstd");
    expect(zstdDecompressSync(Buffer.from(await zstdOnly.arrayBuffer())).toString("utf8")).toBe(jsBody);

    const brRes = await app.request("/assets/app.js", {
      headers: { "accept-encoding": "zstd;q=0, br, gzip" },
    });
    expect(brRes.headers.get("content-encoding")).toBe("br");
    expect(brotliDecompressSync(Buffer.from(await brRes.arrayBuffer())).toString("utf8")).toBe(jsBody);

    const gzRes = await app.request("/assets/app.js", {
      headers: { "accept-encoding": "zstd;q=0, br;q=0, gzip" },
    });
    expect(gzRes.headers.get("content-encoding")).toBe("gzip");
    expect(gunzipSync(Buffer.from(await gzRes.arrayBuffer())).toString("utf8")).toBe(jsBody);

    const rawRes = await app.request("/assets/app.js", {
      headers: { "accept-encoding": "*;q=0" },
    });
    expect(rawRes.headers.get("content-encoding")).toBeNull();
    expect(await rawRes.text()).toBe(jsBody);

    // Falls back to available sidecar when preferred sidecars are absent.
    const gzOnlyRes = await app.request("/assets/gz-only.css", {
      headers: { "accept-encoding": "zstd, br, gzip" },
    });
    expect(gzOnlyRes.headers.get("content-encoding")).toBe("gzip");
    expect(gzOnlyRes.headers.get("content-type")).toBe("text/css; charset=utf-8");

    const rawOnlyRes = await app.request("/assets/raw-only.svg", {
      headers: { "accept-encoding": "zstd, br, gzip" },
    });
    expect(rawOnlyRes.headers.get("content-encoding")).toBeNull();
    expect(rawOnlyRes.headers.get("content-type")).toBe("image/svg+xml");
    expect(await rawOnlyRes.text()).toBe("<svg></svg>");
  });

  test("serves from RAM cache, auto-invalidates on mtime/size change, and evicts LRU entries", async () => {
    const fixedTime = new Date(1700000000000);
    const fileA = writeWithSidecars("assets/a.txt", "AAAAAAAAAA", []);
    const fileB = writeWithSidecars("assets/b.txt", "BBBBBBBBBB", []);
    const fileC = writeWithSidecars("assets/c.txt", "CCCCCCCCCC", []);
    utimesSync(fileA, fixedTime, fixedTime);
    utimesSync(fileB, fixedTime, fixedTime);

    // Cache can hold at most 20 bytes (2 of the 10-byte files).
    const app = new Hono();
    app.use("/*", createPrecompressedStatic({ root: dir, maxCacheBytes: 20 }));

    // Load A, then B (cache: [A, B]).
    expect(await (await app.request("/assets/a.txt")).text()).toBe("AAAAAAAAAA");
    expect(await (await app.request("/assets/b.txt")).text()).toBe("BBBBBBBBBB");

    // Touch A so B becomes least-recently-used (cache: [B, A]).
    expect(await (await app.request("/assets/a.txt")).text()).toBe("AAAAAAAAAA");

    // Load C: evicts B (cache: [A, C]).
    expect(await (await app.request("/assets/c.txt")).text()).toBe("CCCCCCCCCC");

    // Mutate A and B in place with same byte size AND identical mtime to prove A is served from RAM while B was evicted.
    writeFileSync(fileA, "1111111111");
    utimesSync(fileA, fixedTime, fixedTime);
    writeFileSync(fileB, "2222222222");
    utimesSync(fileB, fixedTime, fixedTime);

    // A hits RAM cache (old content), B misses cache (reads new content from disk).
    expect(await (await app.request("/assets/a.txt")).text()).toBe("AAAAAAAAAA");
    expect(await (await app.request("/assets/b.txt")).text()).toBe("2222222222");

    // Changing size or mtime auto-invalidates C.
    const resC1 = await app.request("/assets/c.txt");
    const etagC1 = resC1.headers.get("etag");
    writeFileSync(fileC, "CCCCCCCCCC-UPDATED");
    const resC2 = await app.request("/assets/c.txt");
    expect(await resC2.text()).toBe("CCCCCCCCCC-UPDATED");
    expect(resC2.headers.get("etag")).not.toBe(etagC1);
  });

  test("supports SPA mode, ETag/304 Not Modified, HEAD, and blocks traversal & source maps", async () => {
    const html = `<!doctype html><html lang="en"><body>${"ok ".repeat(500)}</body></html>`;
    writeWithSidecars("index.html", html);
    writeWithSidecars("assets/app.js.map", '{"version":3}', ["gz", "br", "zst"]);

    const app = new Hono();
    app.use("/assets/*", createPrecompressedStatic({ root: dir }));
    app.get("/assets/*", (c) => c.text("Not found", 404));
    app.get("*", createPrecompressedStatic({ root: dir, path: "index.html" }));

    // SPA mode serves index.html for arbitrary routes (smallest / br on equal weights).
    const spaRes = await app.request("/org/acme/channels/general", {
      headers: { "accept-encoding": "zstd, br, gzip" },
    });
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(["br", "zstd"]).toContain(spaRes.headers.get("content-encoding") ?? "");
    const etag = spaRes.headers.get("etag");
    expect(etag).toBeTruthy();

    // If-None-Match -> 304 with empty body.
    const notMod = await app.request("/org/acme/channels/general", {
      headers: { "accept-encoding": "zstd, br, gzip", "if-none-match": etag ?? "" },
    });
    expect(notMod.status).toBe(304);
    expect(await notMod.text()).toBe("");

    // HEAD returns headers and empty body.
    const headRes = await app.request("/org/acme/channels/general", {
      method: "HEAD",
      headers: { "accept-encoding": "zstd" },
    });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-encoding")).toBe("zstd");
    expect(Number(headRes.headers.get("content-length"))).toBeGreaterThan(0);
    expect(await headRes.text()).toBe("");

    // Source maps and path traversal are blocked (fall through to 404).
    const assetsOnly = new Hono();
    assetsOnly.use("/*", createPrecompressedStatic({ root: join(dir, "assets") }));
    assetsOnly.all("*", (c) => c.text("Not found", 404));

    for (const badPath of [
      "/app.js.map",
      "/app.js.map.gz",
      "/app.js.map.zst",
      "/%2e%2e/index.html",
      "/..%5cindex.html",
      "/app.js%00.png",
    ]) {
      const res = await assetsOnly.request(badPath);
      expect(res.status).toBe(404);
    }
  });
});
