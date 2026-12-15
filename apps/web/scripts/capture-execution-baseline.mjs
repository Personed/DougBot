import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [manifestPath, outputPath] = process.argv.slice(2);
assert(
  manifestPath && outputPath && process.env.PLAYWRIGHT_MODULE,
  "Usage: PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node capture-execution-baseline.mjs manifest.json output",
);
const { chromium } = await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href);
const { baseURL, storageState, clock, routes, themeKey } = await import(pathToFileURL(resolve(manifestPath)).href, {
  with: { type: "json" },
}).then((module) => module.default);
assert(["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL).hostname), "Use a local synthetic workspace");
assert(Number.isFinite(Date.parse(clock)), "Supply a fixed capture date");
assert(Array.isArray(routes) && routes.length > 0, "Supply at least one capture route");
assert(themeKey, "Supply the app's theme storage key");

const root = new URL("../../../", import.meta.url);
const output = resolve(outputPath);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
const percentile = (samples, p) => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * p) - 1];
const metadata = {
  sha: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
  browser: browser.version(),
  platform: process.platform,
  language: "pt-BR",
  scale: 1,
  clock,
  captures: [],
  timings: null,
};

async function newContext(width, theme, motion, touch = width <= 390) {
  const context = await browser.newContext({
    viewport: { width, height: touch ? 844 : 900 },
    colorScheme: theme,
    deviceScaleFactor: 1,
    hasTouch: touch,
    locale: metadata.language,
    reducedMotion: motion,
    storageState: resolve(manifestPath, "..", storageState),
    timezoneId: "UTC",
  });
  await context.addInitScript(({ key, value }) => localStorage.setItem(key, value), { key: themeKey, value: theme });
  return context;
}

function routeURL(path) {
  const url = new URL(path, baseURL);
  assert.equal(url.origin, new URL(baseURL).origin, "Capture route must be on the local workspace");
  return url.href;
}

async function open(page, route) {
  await page.goto(routeURL(route.path), { waitUntil: "domcontentloaded" });
  const ready = Array.isArray(route.ready) ? route.ready : [route.ready];
  assert(ready.length > 0 && ready.every(Boolean), `Supply readiness selectors for ${route.id}`);
  if (route.expand) await page.locator(route.expand).first().click();
  await Promise.all(ready.map((selector) => page.locator(selector).first().waitFor()));
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}

async function measureLocalInput(page, route) {
  const input = page.locator(route.localInput).first();
  await input.focus();
  await input.evaluate((element) => {
    element.captureInputMs = null;
    element.addEventListener(
      "input",
      () => {
        const now = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => (element.captureInputMs = performance.now() - now)));
      },
      { once: true },
    );
  });
  await input.press(route.localKey ?? "ArrowRight");
  const handle = await input.elementHandle();
  try {
    await page.waitForFunction((element) => element.captureInputMs !== null, handle, { timeout: 5000 });
    return await handle.evaluate((element) => element.captureInputMs);
  } finally {
    await handle.dispose();
  }
}

try {
  for (const route of routes) {
    assert(/^[a-z][a-z0-9-]*$/.test(route.id), "Supply a safe capture label");
    for (const width of [360, 390, 768, 1280, 1440]) {
      for (const theme of ["light", "dark"]) {
        const context = await newContext(width, theme, "reduce");
        try {
          const page = await context.newPage();
          await page.clock.setFixedTime(new Date(clock));
          await open(page, route);
          assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
          const data = await page.evaluate(() => ({
            fonts: Array.from(document.fonts)
              .filter((font) => font.status === "loaded")
              .map((font) => font.family)
              .sort(),
            viewport: { width: innerWidth, height: innerHeight },
            motion: matchMedia("(prefers-reduced-motion: reduce)").matches ? "reduce" : "no-preference",
            scrollWidth: document.documentElement.scrollWidth,
          }));
          const file = `${route.id}-${width}-${theme}.png`;
          await page.screenshot({ path: resolve(output, file), animations: "disabled" });
          metadata.captures.push({ file, theme, ...data });
        } finally {
          await context.close();
        }
      }
    }
  }

  const selected = routes.find((route) => route.measure);
  if (selected) {
    const opening = [];
    const bytes = [];
    const local = [];
    for (let i = 0; i < 30; i += 1) {
      const context = await newContext(1440, "dark", "no-preference", false);
      try {
        const page = await context.newPage();
        const start = performance.now();
        await open(page, selected);
        opening.push(performance.now() - start);
        bytes.push(
          await page.evaluate(() =>
            performance
              .getEntriesByType("resource")
              .filter((item) => item.name.startsWith(`${location.origin}/assets/`))
              .reduce((sum, resource) => sum + resource.encodedBodySize, 0),
          ),
        );
        if (selected.localInput) local.push(await measureLocalInput(page, selected));
      } finally {
        await context.close();
      }
    }
    metadata.timings = {
      coldOpenMs: opening[0],
      p95OpenMs: percentile(opening, 0.95),
      p95EncodedAssetBytes: percentile(bytes, 0.95),
      p95LocalInputMs: local.length ? percentile(local, 0.95) : null,
      rounds: opening.length,
    };
  }
  await writeFile(resolve(output, "manifest.json"), `${JSON.stringify(metadata, null, 2)}\n`);
} finally {
  await browser.close();
}
