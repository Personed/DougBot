import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { RateLimiter } from "@talos/adapters";
import type { Config } from "@talos/config";
import type { Context } from "hono";
import type { Logger } from "./logger";

/**
 * The source of the commit this server runs, offered as a download (AGPL-3.0 section 13,
 * docs/adr/doug-0125-source-offer.md): the archive `scripts/source-offer.ts` put in the image, served only with
 * `SOURCE_ARCHIVE` not turned off.
 */
export interface SourceOffer {
  commit: string;
  /** The archive's name, `talos-source-<commit>.tar.gz`. */
  file: string;
  /** Where it is on this machine. */
  path: string;
  sha256: string;
  bytes: number;
  /** Its public address: what `sourceUrl` says. */
  url: string;
}

type OfferConfig = Pick<Config, "SOURCE_ARCHIVE" | "SOURCE_ARCHIVE_DIR" | "DOUG_COMMIT" | "PUBLIC_URL">;

/**
 * Read once, at boot. Null when off, and when on without an archive of exactly this commit, whole: the server then
 * says `SOURCE_URL` as always, and logs why. An image or a checkout with no archive at all is ordinary, not a fault.
 */
export function loadSourceOffer(config: OfferConfig, log: Logger): SourceOffer | null {
  if (config.SOURCE_ARCHIVE !== "on") return null;
  const refuse = (why: string) => {
    log.error(`SOURCE_ARCHIVE is on but no source is offered: ${why}`);
    return null;
  };
  const dir = resolve(config.SOURCE_ARCHIVE_DIR);
  if (!existsSync(join(dir, "source-offer.json"))) {
    log.info("No source archive in this build: sourceUrl is SOURCE_URL (docs/adr/doug-0125-source-offer.md)");
    return null;
  }
  const commit = config.DOUG_COMMIT;
  if (!commit) return refuse("this server doesn't know its commit (DOUG_COMMIT)");
  try {
    const said = JSON.parse(readFileSync(join(dir, "source-offer.json"), "utf8")) as Record<string, unknown>;
    if (said.commit !== commit) return refuse("the archive is of another commit than DOUG_COMMIT");
    // The name is made here, never taken from the file: the path read can only be inside the folder.
    const file = `talos-source-${commit.slice(0, 12)}.tar.gz`;
    const path = join(dir, file);
    const bytes = statSync(path).size;
    const sha256 = createHash("sha256").update(readFileSync(path)).digest("hex");
    if (said.sha256 !== sha256) return refuse("the archive doesn't match its SHA-256");
    return { commit, file, path, sha256, bytes, url: new URL(`/source/${file}`, config.PUBLIC_URL).href };
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }
}

/**
 * How many whole downloads the archive gives in an hour: to one address (an IPv6 one by its /64) and to everybody, so
 * a script can't turn a file of tens of megabytes into the server's bandwidth. A `HEAD`, the SHA-256 and a copy
 * already current (304) count nothing.
 */
export const SOURCE_DOWNLOADS = { perAddress: 10, all: 120, windowMs: 3_600_000 };

/**
 * `GET /source/<archive>` and `…<archive>.sha256`, public. The two addresses are fixed at boot and a request's path is
 * only compared with them: nothing of it reaches the disk. Everything else under `/source/` is a 404, off included,
 * never the web app's page.
 */
export function registerSourceOffer(
  app: OpenAPIHono,
  offer: SourceOffer | null,
  limit?: { limiter: RateLimiter; ipOf: (c: Context) => string },
) {
  /** Seconds until another download is let through; null: this one is. */
  const wait = async (c: Context) => {
    if (!limit) return null;
    const { perAddress, all, windowMs } = SOURCE_DOWNLOADS;
    const ip = limit.ipOf(c);
    // With no proxy saying the address, everybody would share one: only the count for all holds then.
    const mine = await limit.limiter.consume(`source:${ip}`, {
      limit: ip === "unknown" ? all : perAddress,
      windowMs,
    });
    // A refused address takes nothing from everybody's count.
    const taken = mine.allowed ? await limit.limiter.consume("source:all", { limit: all, windowMs }) : mine;
    return taken.allowed ? null : Math.max(1, Math.ceil((taken.resetAt.getTime() - Date.now()) / 1000));
  };
  app.get("/source/*", async (c) => {
    // A cache in front keeps it an hour: turned off, it is soon gone everywhere.
    const shared = { "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff" };
    if (offer && c.req.path === `/source/${offer.file}`) {
      const headers = {
        ...shared,
        "content-type": "application/gzip",
        "content-length": String(offer.bytes),
        "content-disposition": `attachment; filename="${offer.file}"`,
        etag: `"${offer.sha256}"`,
        "x-source-commit": offer.commit,
        "x-checksum-sha256": offer.sha256,
      };
      if (c.req.header("if-none-match") === headers.etag) return c.body(null, 304, { etag: headers.etag });
      // The headers alone: no body to build, nothing to count.
      if (c.req.raw.method === "HEAD") return new Response(null, { headers });
      const retry = await wait(c);
      if (retry !== null)
        return c.text("Too many downloads, try again later", 429, {
          "retry-after": String(retry),
          "cache-control": "no-store",
        });
      // Streamed from the disk, never read whole into memory.
      return new Response(Bun.file(offer.path), { headers });
    }
    if (offer && c.req.path === `/source/${offer.file}.sha256`)
      return c.body(`${offer.sha256}  ${offer.file}\n`, 200, {
        ...shared,
        "content-type": "text/plain; charset=utf-8",
      });
    return c.text("Not found", 404);
  });
}
