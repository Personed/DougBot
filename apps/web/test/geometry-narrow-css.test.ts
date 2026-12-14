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
