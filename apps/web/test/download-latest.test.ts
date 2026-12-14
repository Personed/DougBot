import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { latestDownloadHref } from "@talos/client/lib/machines";

const SRC = join(import.meta.dir, "../src");

/** Every source file of the web app. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

test("a desktop download button always brings the newest build: no link with a version in it", () => {
  // `downloadHref(release.url)` names the version the page was loaded with: a page left open or a link passed on
  // would hand out an older build. Buttons go through `latestDownloadHref`, the link with no version.
  const pinned = sources(SRC).filter((file) => /(?<!latest)downloadHref\(/i.test(readFileSync(file, "utf8")));
  expect(pinned.map((file) => file.slice(SRC.length + 1))).toEqual([]);
});

test("latestDownloadHref: the link with no version when the server gives one, else the release's own", () => {
  const url = "/api/desktop/download/0.8.34/DougBot_0.8.34_x64-setup.exe";
  const latestUrl = "https://dougbot.app/api/desktop/download/latest?target=windows&arch=x86_64";
  expect(latestDownloadHref({ url, latestUrl }, "https://x.test")).toBe(latestUrl);
  expect(latestDownloadHref({ url }, "https://x.test")).toBe(`https://x.test${url}`);
  expect(latestDownloadHref({ url, latestUrl: null }, "")).toBe(url);
});
