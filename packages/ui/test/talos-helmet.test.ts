import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { HELMET_EYE_COLOR, HELMET_EYES, TALOS_HELMET_SVG } from "../src/brand/talos-helmet";

test("TALOS favicon is the static product helmet, not the Doug avatar", () => {
  const favicon = readFileSync(new URL("../../../apps/web/public/favicon.svg", import.meta.url), "utf8");
  expect(favicon.trim()).toBe(TALOS_HELMET_SVG());
  expect(favicon).not.toMatch(/<animate|<script|<foreignObject/);
  expect(TALOS_HELMET_SVG().split(HELMET_EYE_COLOR)).toHaveLength(HELMET_EYES.length + 1);
  expect(TALOS_HELMET_SVG(false)).not.toContain(HELMET_EYE_COLOR);
});
