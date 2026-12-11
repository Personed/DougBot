import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from "node:zlib";
import { Hono } from "hono";
import { COMPRESS_MIN_BYTES, compressJson } from "../src/http/compress";
import { createLocalizedPage } from "../src/http/page-lang";

function appWithCompression() {
  const app = new Hono();
  app.use("*", compressJson);
  app.get("/small", (c) => c.json({ ok: true }));
  app.get("/medium", (c) => c.json({ items: "x".repeat(COMPRESS_MIN_BYTES + 200) }, 200, { ETag: '"m1"' }));
  app.get("/huge", (c) => c.json({ items: "y".repeat(300 * 1024) }));
  app.get("/text", (c) => c.text("x".repeat(COMPRESS_MIN_BYTES + 200)));
  app.get("/no-transform", (c) =>
    c.json({ items: "z".repeat(COMPRESS_MIN_BYTES + 200) }, 200, { "Cache-Control": "no-transform" }),
  );
  return app;
}

test("compressJson gzips JSON >= 1 KiB, weakens strong ETag, streams large JSON, and leaves exceptions untouched", async () => {
  const app = appWithCompression();

  const small = await app.request("/small", { headers: { "accept-encoding": "gzip" } });
  expect(small.headers.get("content-encoding")).toBeNull();
  expect(await small.json()).toEqual({ ok: true });

  const noAccept = await app.request("/medium");
  expect(noAccept.headers.get("content-encoding")).toBeNull();
  expect(noAccept.headers.get("vary")).toContain("Accept-Encoding");

  const medium = await app.request("/medium", { headers: { "accept-encoding": "gzip, br" } });
  expect(medium.headers.get("content-encoding")).toBe("gzip");
  expect(medium.headers.get("etag")).toBe('W/"m1"');
  expect(medium.headers.get("vary")).toContain("Accept-Encoding");
  const unzipped = gunzipSync(Buffer.from(await medium.arrayBuffer())).toString("utf8");
  expect(JSON.parse(unzipped)).toEqual({ items: "x".repeat(COMPRESS_MIN_BYTES + 200) });

  const huge = await app.request("/huge", { headers: { "accept-encoding": "gzip" } });
  expect(huge.headers.get("content-encoding")).toBe("gzip");
  const unzippedHuge = gunzipSync(Buffer.from(await huge.arrayBuffer())).toString("utf8");
  expect(JSON.parse(unzippedHuge)).toEqual({ items: "y".repeat(300 * 1024) });

  const head = await app.request("/medium", { method: "HEAD", headers: { "accept-encoding": "gzip" } });
  expect(head.headers.get("content-encoding")).toBeNull();

  const plain = await app.request("/text", { headers: { "accept-encoding": "gzip" } });
  expect(plain.headers.get("content-encoding")).toBeNull();

  const noTransform = await app.request("/no-transform", { headers: { "accept-encoding": "gzip" } });
  expect(noTransform.headers.get("content-encoding")).toBeNull();
});

test("compressJson prefers zstd when accepted and respects q=0 fallback to gzip", async () => {
  const app = appWithCompression();

  const mediumZstd = await app.request("/medium", {
    headers: { "accept-encoding": "gzip, deflate, br, zstd" },
  });
  expect(mediumZstd.headers.get("content-encoding")).toBe("zstd");
  expect(mediumZstd.headers.get("etag")).toBe('W/"m1"');
  expect(mediumZstd.headers.get("vary")).toContain("Accept-Encoding");
  const decodedMedium = zstdDecompressSync(Buffer.from(await mediumZstd.arrayBuffer())).toString("utf8");
  expect(JSON.parse(decodedMedium)).toEqual({ items: "x".repeat(COMPRESS_MIN_BYTES + 200) });

  const hugeZstd = await app.request("/huge", {
    headers: { "accept-encoding": "zstd, gzip" },
  });
  expect(hugeZstd.headers.get("content-encoding")).toBe("zstd");
  const decodedHuge = zstdDecompressSync(Buffer.from(await hugeZstd.arrayBuffer())).toString("utf8");
  expect(JSON.parse(decodedHuge)).toEqual({ items: "y".repeat(300 * 1024) });

  const zstdForbidden = await app.request("/medium", {
    headers: { "accept-encoding": "zstd;q=0, gzip" },
  });
  expect(zstdForbidden.headers.get("content-encoding")).toBe("gzip");
  expect(JSON.parse(gunzipSync(Buffer.from(await zstdForbidden.arrayBuffer())).toString("utf8"))).toEqual({
    items: "x".repeat(COMPRESS_MIN_BYTES + 200),
  });

  const noneAccepted = await app.request("/medium", {
    headers: { "accept-encoding": "zstd;q=0, gzip;q=0, *;q=0" },
  });
  expect(noneAccepted.headers.get("content-encoding")).toBeNull();
  expect(noneAccepted.headers.get("vary")).toContain("Accept-Encoding");
});

test("createLocalizedPage negotiates br -> zstd -> gzip -> plain and respects q weights", async () => {
  const dir = mkdtempSync(join(tmpdir(), "talos-page-lang-zstd-"));
  try {
    const html = `<!doctype html><html lang="en"><body>${"hello ".repeat(300)}</body></html>`;
    const file = join(dir, "index.html");
    writeFileSync(file, html);
    const page = createLocalizedPage(file);
    const app = new Hono();
    app.get("*", async (c) => (await page(c)) ?? c.text("fallback"));

    const brEqual = await app.request("/docs", {
      headers: { "accept-language": "pt-BR", "accept-encoding": "gzip, deflate, br, zstd" },
    });
    expect(brEqual.headers.get("content-encoding")).toBe("br");
    expect(brotliDecompressSync(Buffer.from(await brEqual.arrayBuffer())).toString("utf8")).toContain(
      '<html lang="pt-BR">',
    );

    const zstdPreferred = await app.request("/docs", {
      headers: { "accept-language": "pt-BR", "accept-encoding": "zstd;q=1, br;q=0.5, gzip" },
    });
    expect(zstdPreferred.headers.get("content-encoding")).toBe("zstd");
    expect(zstdDecompressSync(Buffer.from(await zstdPreferred.arrayBuffer())).toString("utf8")).toContain(
      '<html lang="pt-BR">',
    );

    const zstdNoBr = await app.request("/docs", {
      headers: { "accept-language": "pt-BR", "accept-encoding": "gzip, zstd" },
    });
    expect(zstdNoBr.headers.get("content-encoding")).toBe("zstd");
    expect(zstdDecompressSync(Buffer.from(await zstdNoBr.arrayBuffer())).toString("utf8")).toContain(
      '<html lang="pt-BR">',
    );

    const gzFallback = await app.request("/docs", {
      headers: { "accept-language": "pt-BR", "accept-encoding": "br;q=0, zstd;q=0, gzip" },
    });
    expect(gzFallback.headers.get("content-encoding")).toBe("gzip");
    expect(gunzipSync(Buffer.from(await gzFallback.arrayBuffer())).toString("utf8")).toContain('<html lang="pt-BR">');

    const plainFallback = await app.request("/docs", {
      headers: { "accept-language": "pt-BR", "accept-encoding": "*;q=0" },
    });
    expect(plainFallback.headers.get("content-encoding")).toBeNull();
    expect(await plainFallback.text()).toContain('<html lang="pt-BR">');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
