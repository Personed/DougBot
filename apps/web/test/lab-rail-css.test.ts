import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { atRule, declarations, rules, topLevel } from "./built-css";

/**
 * The rail of pages with no pill around its icons (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-08): its
 * numbers, held where they are written.
 */
const ROOT = join(import.meta.dir, "../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const LAB = read("apps/web/src/lab.css");
const TOP = topLevel(LAB);
const TOUCH = atRule(LAB, "@media (pointer: coarse)");
const TOKENS = topLevel(read("packages/ui/src/styles/tokens.css"));

const last = (sheet: string, selector: string, property: string) =>
  declarations(sheet, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];
/** A rule's custom properties, by name. */
const own = (sheet: string, selector: string) =>
  new Map(declarations(sheet, selector).filter(([p]) => p.startsWith("--")));
const RAIL = own(TOP, ".lab-rail");
const DRAWER = new Map([...RAIL, ...own(TOP, ".lab-rail--inline")]);
const token = (name: string) => new RegExp(`(?<![\\w-])${name}:\\s*([^;]+);`).exec(TOKENS)?.[1] ?? "NaN";

/** A length's pixels: the kit's tokens, the rail's own properties (`scope`) and `calc()` sums and products of them. */
function pixels(value: string | undefined, scope = RAIL): number {
  let text = value ?? "NaN";
  for (let depth = 0; depth < 8 && text.includes("var("); depth++)
    text = text.replace(/var\((--[\w-]+)\)/g, (_, name: string) => `(${scope.get(name) ?? token(name)})`);
  const parts = text.replace(/calc|px/g, "").match(/[\d.]+|NaN|[-+*()]/g) ?? [];
  let at = 0;
  const atom = (): number => {
    const part = parts[at++];
    if (part !== "(") return part === "-" ? -atom() : Number(part);
    const inner = sum();
    at++;
    return inner;
  };
  const product = (): number => {
    let out = atom();
    while (parts[at] === "*") {
      at++;
      out *= atom();
    }
    return out;
  };
  const sum = (): number => {
    let out = product();
    while (parts[at] === "+" || parts[at] === "-") out += parts[at++] === "+" ? product() : -product();
    return out;
  };
  return sum();
}
/** A `margin` or `padding` shorthand's four sides in pixels, split on the spaces outside its parentheses. */
function sides(value: string | undefined) {
  const parts: string[] = [];
  let depth = 0;
  let part = "";
  for (const char of `${value ?? ""} `) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char !== " " || depth > 0) part += char;
    else if (part) {
      parts.push(part);
      part = "";
    }
  }
  const [top = "NaN", right = top, bottom = top, left = right] = parts;
  return { top: pixels(top), right: pixels(right), bottom: pixels(bottom), left: pixels(left) };
}
/** How far the focus ring reaches outside its element, in px. */
const RING = Math.max(...[...token("--focus-ring").matchAll(/0 0 0 ([\d.]+)px/g)].map((m) => Number(m[1])));

describe("the rail of pages, its icons straight on the window's ground", () => {
  test("one column of the kit's small buttons: 32 with 18 icons, 4 apart, 12 from the page and from the window's edge", () => {
    // Each size is a token of the kit, never a number of the rail's own.
    for (const name of ["--rail-btn", "--rail-icon", "--rail-gap", "--rail-air"])
      expect(RAIL.get(name)).toMatch(/^var\(--(control|space)-[\w-]+\)$/);
    expect(pixels("var(--rail-btn)")).toBe(32);
    expect(pixels("var(--rail-icon)")).toBe(18);
    expect(pixels("var(--rail-gap)")).toBe(4);
    expect(pixels("var(--rail-air)")).toBe(12);
    expect(pixels(last(TOP, ".lab-rail", "width"))).toBe(56);
    expect(last(TOP, ".lab-rail", "flex")).toBe(`0 0 ${last(TOP, ".lab-rail", "width")}`);
    for (const side of ["width", "height"]) {
      expect(last(TOP, ".lab-rail__button", side)).toBe("var(--rail-btn)");
      expect(last(TOP, ".lab-rail__button > .ac-icon", side)).toBe("var(--rail-icon)");
    }
    expect(last(TOP, ".lab-rail__lens", "width")).toBe("var(--rail-btn)");
    expect(last(TOP, ".lab-rail__group", "gap")).toBe("var(--rail-gap)");
  });

  test("nothing is drawn around the icons: neither group is a pill again, in any stylesheet", async () => {
    const drawn = /^(background|border|box-shadow|outline|-webkit-backdrop-filter|backdrop-filter)(-|$)/;
    /** A selector whose subject is the rail's column or one of its groups, whatever state it is in. */
    const column = /\.lab-rail(?![\w-])[^\s>+~]*$/;
    const group = /\.lab-rail__group(?![\w-])[^\s>+~]*$/;
    const found: string[] = [];
    for (const dir of ["apps/web/src", "packages/ui/src", "apps/desktop/src"])
      for await (const file of new Glob("**/*.css").scan(join(ROOT, dir)))
        for (const rule of rules(read(`${dir}/${file}`)))
          for (const selector of rule.selectors.filter((s) => column.test(s) || group.test(s)))
            for (const [property] of rule.declarations)
              if (drawn.test(property) || (group.test(selector) && /^padding(-|$)/.test(property)))
                found.push(`${dir}/${file}: ${selector} { ${property} }`);
    expect(found).toEqual([]);
  });

  test("the column has the same room on its four sides, its ends inside the page's top and bottom lines, and its clip never cuts a focus ring", () => {
    expect(last(TOP, ".lab-rail", "overflow")).toBe("hidden auto");
    const margin = sides(last(TOP, ".lab-rail", "margin"));
    const padding = sides(last(TOP, ".lab-rail", "padding"));
    const air = pixels("var(--rail-air)");
    // The box is as tall as the page and never taller (the desktop app's shell has no room over the page, under its
    // title bar): the first and the last button stand the rail's own room inside the page's top and bottom lines.
    // Against those lines the pages sat too high and the foot too low.
    expect([margin.top, margin.bottom]).toEqual([0, 0]);
    expect([padding.top, padding.bottom]).toEqual([air, air]);
    // Sideways it reaches into the shell's gap and takes it back as padding, so the column stays put.
    expect(margin.left + padding.left).toBe(0);
    expect(margin.right).toBe(0);
    expect([padding.left, padding.right]).toEqual([air, air]);
    for (const room of Object.values(padding)) expect(room).toBeGreaterThan(RING);
  });

  test("a window too short for the column scrolls it, with no thumb, and squeezes no button of it", () => {
    expect(last(TOP, ".lab-rail", "scrollbar-width")).toBe("none");
    expect(last(TOP, ".lab-rail::-webkit-scrollbar", "display")).toBe("none");
    expect(last(TOP, ".lab-rail__group", "flex")).toBe("none");
    expect(last(TOP, ".lab-rail__button", "flex")).toBe("none");
    // The pages and the foot never meet: the room between them is the rail's own, not only the window's spare height.
    expect(last(TOP, ".lab-rail__group:not(.lab-rail__end)", "margin-bottom")).toBe("var(--rail-split)");
    expect(pixels("var(--rail-split)")).toBeGreaterThanOrEqual(16);
  });

  test("a touch screen wide enough for the column: the 32 plates 12 apart, each target a finger's 44 around it", () => {
    const column = ".lab-rail:not(.lab-rail--inline)";
    const touch = new Map([...RAIL, ...own(TOUCH, column)]);
    const target = pixels("var(--touch-target)");
    expect(target).toBe(44);
    // Two targets touch and never overlap: a button and its gap are a target tall.
    expect(pixels("var(--rail-btn)", touch) + pixels("var(--rail-gap)", touch)).toBeGreaterThanOrEqual(target);
    for (const side of ["width", "height"])
      expect(last(TOUCH, `${column} .lab-rail__button::after`, side)).toBe("max(100%, var(--touch-target))");
    expect(last(TOUCH, `${column} .lab-rail__button::after`, "position")).toBe("absolute");
    // The button holds the box its target is drawn in (ui-polish 61).
    expect(last(TOP, ".lab-rail__button", "position")).toBe("relative");
  });

  test("the row at the drawer's foot keeps the sizes it has always had, 40 buttons with 20 icons, and cuts no focus ring", () => {
    expect(pixels("var(--rail-btn)", DRAWER)).toBe(40);
    expect(pixels("var(--rail-icon)", DRAWER)).toBe(20);
    expect(pixels("var(--rail-split)", DRAWER)).toBe(0);
    expect(last(TOP, ".lab-rail--inline", "margin")).toBe("0");
    expect(last(TOP, ".lab-rail--inline", "flex-direction")).toBe("row");
    expect(last(TOP, ".lab-rail--inline .lab-rail__group", "flex-direction")).toBe("row");
    // It wraps, so it has nothing to clip: its first and last buttons stand on its edge, where a clip cut their ring.
    expect(last(TOP, ".lab-rail--inline", "flex-wrap")).toBe("wrap");
    expect(last(TOP, ".lab-rail--inline", "overflow")).toBe("visible");
  });

  test("the bell's count is a plate held to its corner, ringed off the icon in the ground's colour", () => {
    const count = ".lab-rail__count.ac-count";
    expect(last(TOP, count, "position")).toBe("absolute");
    // The kit's own plate is see-through in the glass: a number across the bell's lines.
    expect(last(TOP, count, "background")).not.toContain("--sunken");
    expect(last(TOP, count, "background")).toContain("var(--ink)");
    expect(last(TOP, count, "color")).toBe("var(--ink)");
    expect(last(TOP, count, "box-shadow")).toBe("0 0 0 2px var(--lab-ground)");
  });

  test("Doug Wallet's balance is the coin over the number in the column and one line in the drawer", () => {
    const wallet = ".lab-rail__button.lab-rail-wallet";
    expect(last(TOP, wallet, "flex-direction")).toBe("column");
    expect(last(TOP, wallet, "white-space")).toBe("nowrap");
    expect(last(TOP, wallet, "min-width")).toBe("var(--rail-btn)");
    // As wide as its number needs, never past the rail's own box (the column and its 12 on each side).
    const past = pixels((last(TOP, wallet, "max-width") ?? "").replace("100%", "0px")) / 2;
    expect(past).toBeGreaterThan(0);
    expect(past).toBeLessThan(pixels("var(--rail-air)"));
    expect(last(TOP, `.lab-rail--inline ${wallet}`, "flex-direction")).toBe("row");
    expect(last(TOP, `.lab-rail--inline ${wallet}`, "max-width")).toBe("100%");
  });

  test("the loading skeleton draws the rail's own sizes, never a number of its own", () => {
    const ghost = read("apps/web/src/components/ShellGhost.tsx");
    const rail = ghost.slice(ghost.indexOf('className="lab-rail"'), ghost.indexOf("{conversation &&"));
    const shapes = [...rail.matchAll(/<Skeleton shape="circle" [^>]*\/>/g)].map((m) => m[0]);
    expect(shapes.length).toBeGreaterThan(0);
    for (const shape of shapes) expect(shape).toContain('width="var(--rail-icon)" height="var(--rail-icon)"');
    expect(declarations(read("apps/web/src/desktop.css"), ".shell-ghost .lab-rail__button")).toEqual([
      ["cursor", "default"],
    ]);
  });
});
