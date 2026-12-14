import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../src/logger";
import { loadSourceOffer, SOURCE_DOWNLOADS } from "../src/source-offer";
import { browser, createTestServer, ORIGIN, seedOrg, signUp, type TestServer } from "./harness";

/** The source of this server's commit, offered only with `SOURCE_ARCHIVE=on` (docs/adr/doug-0125-source-offer.md). */

const commit = "a".repeat(40);
const file = `talos-source-${commit.slice(0, 12)}.tar.gz`;
const body = Buffer.from("the archive's bytes");
const sha256 = createHash("sha256").update(body).digest("hex");

const dir = mkdtempSync(join(tmpdir(), "talos-offer-"));
writeFileSync(join(dir, file), body);
writeFileSync(join(dir, "source-offer.json"), JSON.stringify({ commit, file, sha256, bytes: body.length }));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

const sourceUrl = async () =>
  ((await (await t.app.request("/api/instance")).json()) as { sourceUrl: string }).sourceUrl;

const sourceDownload = async () =>
  ((await (await t.app.request("/api/app/auth-config")).json()) as { sourceDownload: string | null }).sourceDownload;

const offerConfig = (over: Record<string, string>) => ({
  SOURCE_ARCHIVE: "on" as const,
  SOURCE_ARCHIVE_DIR: dir,
  DOUG_COMMIT: commit,
  PUBLIC_URL: ORIGIN,
  ...over,
});

const addresses = [`/source/${file}`, `/source/${file}.sha256`, "/source/", "/source/source-offer.json"];

describe("the source offer", () => {
  test("off: nothing under /source/, sourceUrl as always, and no screen is told of a download", async () => {
    t = await createTestServer({ env: { SOURCE_ARCHIVE: "off", DOUG_COMMIT: commit, SOURCE_ARCHIVE_DIR: dir } });
    for (const path of addresses) expect((await t.app.request(path)).status).toBe(404);
    expect(await sourceUrl()).toBe("https://github.com/TALOSAPP/talos");
    expect(await sourceDownload()).toBeNull();
  });

  test("on by default: a build with its commit's archive offers it, to the screens too", async () => {
    t = await createTestServer({ env: { DOUG_COMMIT: commit, SOURCE_ARCHIVE_DIR: dir } });
    expect(await sourceUrl()).toBe(`${ORIGIN}/source/${file}`);
    expect(await sourceDownload()).toBe(`${ORIGIN}/source/${file}`);
  });

  test("the client's page of the approval portal is told of the download too", async () => {
    t = await createTestServer({
      approvalPortalEmbedded: true,
      env: { ALLOW_SIGNUP: "true", DOUG_COMMIT: commit, SOURCE_ARCHIVE_DIR: dir },
    });
    const owner = browser(t);
    await signUp(owner, "owner@example.com");
    const { orgId } = await seedOrg(owner);
    const made = await owner(`/api/app/organizations/${orgId}/portal-clients/padaria-aurora`, {
      method: "PUT",
      json: { name: "Padaria Aurora" },
    });
    const { client } = (await made.json()) as { client: { link: string } };
    const page = await t.app.request(`/p/api/${client.link.split("/").at(-1)}`);
    expect(((await page.json()) as { source: string }).source).toBe(`${ORIGIN}/source/${file}`);
  });

  test("on by default with no archive in the build: as before, and no error logged", async () => {
    const errors: string[] = [];
    const log = { ...createLogger("warn"), error: (message: string) => errors.push(message) };
    expect(loadSourceOffer(offerConfig({ SOURCE_ARCHIVE_DIR: join(dir, "nothing") }), log)).toBeNull();
    expect(errors).toEqual([]);
    expect(loadSourceOffer(offerConfig({ DOUG_COMMIT: "b".repeat(40) }), log)).toBeNull();
    expect(errors).toHaveLength(1);
    t = await createTestServer({ env: { DOUG_COMMIT: commit, SOURCE_ARCHIVE_DIR: join(dir, "nothing") } });
    expect((await t.app.request(`/source/${file}`)).status).toBe(404);
    expect(await sourceDownload()).toBeNull();
  });

  test("whole downloads are counted by address and for everybody; HEAD, the SHA-256 and a current copy are not", async () => {
    t = await createTestServer({ env: { DOUG_COMMIT: commit, SOURCE_ARCHIVE_DIR: dir } });
    const from = (ip: string, init: RequestInit = {}, path = `/source/${file}`) =>
      t.app.request(path, { ...init, headers: { "x-forwarded-for": ip, ...init.headers } });
    const get = async (ip: string) => {
      const res = await from(ip);
      await res.arrayBuffer();
      return res;
    };
    for (let i = 0; i < SOURCE_DOWNLOADS.perAddress; i++) expect((await get("203.0.113.7")).status).toBe(200);
    const refused = await get("203.0.113.7");
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    const head = await from("203.0.113.7", { method: "HEAD" });
    expect([head.status, head.headers.get("content-length")]).toEqual([200, String(body.length)]);
    expect((await from("203.0.113.7", {}, `/source/${file}.sha256`)).status).toBe(200);
    expect((await from("203.0.113.7", { headers: { "if-none-match": `"${sha256}"` } })).status).toBe(304);
    // Everybody's count: other addresses go on until it is spent.
    let given: number = SOURCE_DOWNLOADS.perAddress;
    for (let n = 1; given < SOURCE_DOWNLOADS.all; n++) {
      expect((await get(`198.51.100.${n}`)).status).toBe(200);
      given++;
    }
    expect((await get("192.0.2.200")).status).toBe(429);
  });

  test("on: serves the archive and its SHA-256 to anyone, and sourceUrl points at it", async () => {
    t = await createTestServer({
      env: {
        SOURCE_ARCHIVE: "on",
        SOURCE_ARCHIVE_DIR: dir,
        DOUG_COMMIT: commit,
        SOURCE_URL: "https://git.example.com/x",
      },
    });
    expect(await sourceUrl()).toBe(`${ORIGIN}/source/${file}`);
    const res = await t.app.request(`/source/${file}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gzip");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="${file}"`);
    expect(res.headers.get("content-length")).toBe(String(body.length));
    expect(res.headers.get("x-source-commit")).toBe(commit);
    expect(res.headers.get("x-checksum-sha256")).toBe(sha256);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).equals(body)).toBe(true);
    expect((await t.app.request(`/source/${file}`, { method: "HEAD" })).status).toBe(200);
    expect((await t.app.request(`/source/${file}`, { headers: { "if-none-match": `"${sha256}"` } })).status).toBe(304);
    expect(await (await t.app.request(`/source/${file}.sha256`)).text()).toBe(`${sha256}  ${file}\n`);
    // Only the two addresses fixed at boot: no path a person writes reaches the disk.
    for (const path of ["/source/source-offer.json", "/source/..%2f..%2fetc%2fpasswd", `/source/x/${file}`, "/source/"])
      expect((await t.app.request(path)).status).toBe(404);
  });

  test("on without an archive of this commit: behaves as off", async () => {
    t = await createTestServer({ env: { SOURCE_ARCHIVE: "on", SOURCE_ARCHIVE_DIR: dir, DOUG_COMMIT: "b".repeat(40) } });
    expect((await t.app.request(`/source/${file}`)).status).toBe(404);
    expect(await sourceUrl()).toBe("https://github.com/TALOSAPP/talos");
  });
});
