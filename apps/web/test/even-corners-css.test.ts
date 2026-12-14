import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Glob } from "bun";

// Every corner alike; only what points at something (a pin, a cursor's name, a bubble's tail) keeps a cut one.
const POINTERS = /dr-pin|cnv-pin|lf-cur|brw-cur|ni__reply|lp-chat/;
const root = resolve(import.meta.dir, "../../..");

test("no tile, card or button has a cut bottom-left corner", () => {
  const found: string[] = [];
  for (const dir of ["apps/web/src", "apps/desktop/src", "packages/ui/src"])
    for (const file of new Glob("**/*.css").scanSync(resolve(root, dir))) {
      const css = readFileSync(resolve(root, dir, file), "utf8");
      for (const m of css.matchAll(
        /border-radius: ([\d.]+(?:px|%)) \1 \1 [\d.]+(?:px|%)|border-bottom-left-radius: var\(--radius-cut\)/g,
      )) {
        const selector = css.slice(0, m.index).split("}").at(-1) ?? "";
        if (!POINTERS.test(selector)) found.push(`${file}: ${selector.split("{")[0]?.trim()}`);
      }
    }
  expect(found).toEqual([]);
});

test("the composer's glass is laid on the composer itself", () => {
  const css = readFileSync(resolve(root, "packages/ui/src/styles/vidro.css"), "utf8");
  expect(css).toContain(
    ":where([data-theme] .shell__pages, [data-theme] .ac-composer, .vd-glass) {\n  position: relative;",
  );
});
