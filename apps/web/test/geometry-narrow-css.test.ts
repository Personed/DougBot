import { expect, test } from "bun:test";
import { join } from "node:path";
import { declarations, topLevel } from "./built-css";

const src = (path: string) => join(import.meta.dir, "../src", path);

/** What keeps the 12 screens the geometry check found at 320 px inside their cards and the page. */
const KEPT: [string, string, string[]][] = [
  ["components/blocks/spec-block.css", ".spec-block__actions > .ac-btn", ["white-space:normal", "max-width:100%"]],
  ["components/blocks/spec-block.css", ".sb-studio-foot > .ac-btn", ["white-space:normal", "height:auto"]],
  ["components/blocks/spec-block.css", ".sb-sz-right", ["writing-mode:vertical-rl"]],
  ["components/blocks/spec-block.css", ".sb-feed-cell small", ["white-space:nowrap", "text-overflow:ellipsis"]],
  ["layout.css", ".mail-list__clear", ["flex-wrap:wrap"]],
  ["pages/companies-landing.css", "#lp .cl-conn__item--more", ["grid-column:1/-1"]],
  ["pages/docs.css", ".docs .legal__doc a", ["overflow-wrap:anywhere"]],
];

test("a block's sentence buttons, the landing's last card and a guide's long address fit a 320 px screen", async () => {
  for (const [file, selector, wanted] of KEPT) {
    const written = declarations(topLevel(await Bun.file(src(file)).text()), selector).map(
      ([property, value]) => `${property}:${value.replace(/\s+/g, "")}`,
    );
    expect({ selector, written }).toEqual({ selector, written: expect.arrayContaining(wanted) });
  }
});

test("narrow sidebar customization rows leave no empty space for unavailable move buttons", async () => {
  const css = await Bun.file(src("layout.css")).text();
  const selector = "[data-rail-setup] .sidebar-setup__moves:not(:has(> button:not([data-idle])))";
  expect(declarations(css, selector)).toContainEqual(["display", "none"]);
});

test("the memory footer and its actions can wrap inside a 320 px card", async () => {
  const css = await Bun.file(src("layout.css")).text();
  for (const selector of [".memory-item > .row:last-child", ".memory-item > .row:last-child .ac-acts"]) {
    expect(declarations(css, selector)).toContainEqual(["flex-wrap", "wrap"]);
  }
});
