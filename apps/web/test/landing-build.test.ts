import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { readyLocales } from "@talos/i18n/locale";
import { buildLanding } from "../scripts/build-landing";
import { SCREENS, TEAM } from "../src/pages/landing/catalog";

const asset = (name: string) => Bun.file(join(import.meta.dir, "../public/landing", `${name}.webp`));

test("the glass cast shares one atlas per size and each turn strip fits its frame grid", async () => {
  const image = async (name: string, width: number, height: number, budget: number) => {
    const file = asset(name);
    expect(await new Bun.Image(await file.bytes()).metadata()).toMatchObject({ width, height, format: "webp" });
    expect(file.size).toBeLessThanOrEqual(budget);
  };
  await image("bots-small", 320, 128, 6700);
  await image("bots", 960, 384, 37000);
  for (const bot of Object.keys(TEAM)) {
    if (bot === "doug") await image("doug-turn", 13 * 260, 260, 53000);
    else await image(`${bot}-turn`, 9 * 152, 152, 31000);
  }
  for (const locale of ["pt", "en"]) {
    for (const { file } of SCREENS) await image(`${locale}-${file}`, 1600, 1000, 95000);
  }
});

test("landing motion only changes transforms and opacity, and requires motion permission", async () => {
  const allowed = new Set(["transform", "translate", "scale", "rotate", "opacity"]);
  for (const sheet of ["companies-landing.css", "landing/scenes.css"]) {
    const css = await Bun.file(join(import.meta.dir, "../src/pages", sheet)).text();
    const still = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, "");
    expect(still).not.toMatch(/\b(?:animation|transition|scroll-behavior)\s*:/);
    const frames = [...css.matchAll(/@keyframes lp-[\w-]+ \{[\s\S]*?\n\}/g)];
    expect(frames.length).toBeGreaterThan(0);
    for (const [frame] of frames) {
      const keys = [...frame.matchAll(/^\s*([\w-]+):/gm)].map(([, key]) => key ?? "");
      expect(keys.filter((key) => !allowed.has(key))).toEqual([]);
    }
  }
});

test("every public language is readable in one document, with a bounded mobile payload and no render loop", async () => {
  const directory = mkdtempSync(join(tmpdir(), "doug-web-"));
  try {
    await buildLanding(directory);
    for (const locale of ["pt", "en"]) {
      for (const { file } of SCREENS) {
        const preview = Bun.file(join(directory, "landing/small", `${locale}-${file}.webp`));
        expect(await new Bun.Image(await preview.bytes()).metadata()).toMatchObject({
          width: 720,
          height: 450,
          format: "webp",
        });
        expect(preview.size).toBeLessThan(35000);
      }
    }
    for (const { code } of readyLocales()) {
      const file = join(directory, `.landing/${code}.html`);
      const source = await Bun.file(file).text();
      const brotli = await Bun.file(`${file}.br`).bytes();
      expect(brotliDecompressSync(brotli).toString()).toBe(source);
      expect(gunzipSync(await Bun.file(`${file}.gz`).bytes()).toString()).toBe(source);
      expect(brotli.length).toBeLessThanOrEqual(code === "pt-BR" ? 12150 : 13000);
      expect(brotli.length + asset("bots-small").size).toBeLessThanOrEqual(19600);
      expect(source).toContain(`<html lang="${code}"`);
      expect(source).toMatch(/<h1>[^<]+<\/h1>/);
      const comparison = source.match(/id="diferenca">(.*?)<\/section>/s)?.[1] ?? "";
      expect(comparison).toContain("Grok Bot");
      expect(comparison).toMatch(/42001.*27001/);
      expect(comparison.match(/<dd>/g)).toHaveLength(8);
      for (const bot of Object.keys(TEAM)) {
        expect(source).toContain(`class="lp-face lp-${bot}"`);
        if (bot !== "doug") expect(source).toContain(`data-pick="${bot}"`);
        expect(source).toContain(`data-member="${bot}"`);
      }
      expect(source).toMatch(/<a href="\/priv(?:acy|acidade)" target="_blank" rel="noreferrer">[^<]+<\/a>/);
      expect(source).not.toMatch(
        /<canvas|requestAnimationFrame|setInterval|\binfinite\b|backdrop-filter|<script src=|<img [^>]*\ssrc=|companies\.landing\./,
      );
      const actions = source.match(/data-module="(\/assets\/landing-actions-[a-f0-9]+\.js)"/);
      if (!actions?.[1]) throw new Error(`No actions in ${code}`);
      const codeText = await Bun.file(join(directory, actions[1])).text();
      expect(codeText).toContain("/api/waitlist");
      const gazePath = source.match(/data-gaze="(\/assets\/landing-gaze-[a-f0-9]+\.js)"/)?.[1];
      const scenesPath = source.match(/data-scenes="(\/assets\/landing-scenes-[a-f0-9]+\.css)"/)?.[1];
      if (!gazePath || !scenesPath) throw new Error(`Missing landing assets in ${code}`);
      const gaze = await Bun.file(join(directory, gazePath)).text();
      const scenes = await Bun.file(join(directory, scenesPath)).text();
      expect(source).toContain("/landing/bots-small.webp");
      expect(source).toContain("/landing/bots.webp");
      expect(source).toContain("background-image:var(--lp-sheet)");
      expect(source).not.toContain("background-image:var(--lp-cast)");
      expect(source + scenes).not.toContain("-turn.webp");
      expect(gaze).toContain("/landing/doug-turn.webp");
      expect(scenes).toContain("prefers-reduced-motion");
      for (const timeline of ["--orbit", "--chapter", "--team", "--story", "--trio", "--tools", "view()"])
        expect(scenes).toContain(`animation-timeline:${timeline}`);
      expect(scenes.replace(/@font-face\s*\{[^}]*\}/g, "")).not.toContain("Source Sans 3");
      expect(scenes).not.toContain("will-change:");
      expect(source).not.toContain("data-reveal");
      expect(scenes).toContain("@supports not (aspect-ratio:");
      expect(scenes.lastIndexOf("padding:0 0 62.5%")).toBeGreaterThan(scenes.indexOf("padding:4px"));
      const styles = source.match(/<style>(.*?)<\/style>/s)?.[1] ?? "";
      expect(styles).toContain("overflow:hidden");
      expect(styles + scenes).not.toMatch(/#[a-f\d]{4}(?:[a-f\d]{4})?\b|\(width[<>]|\binfinite\b|backdrop-filter/i);
      expect([codeText, gaze, source.split("<script>")[1]].join("\n")).not.toMatch(
        /\?\.|\?\?|requestAnimationFrame|setInterval/,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30000);
