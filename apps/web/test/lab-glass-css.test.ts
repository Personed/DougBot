import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { atRule, builtCss, declarations, rules, topLevel } from "./built-css";

const SRC = join(import.meta.dir, "../src");
const read = (file: string) => Bun.file(join(SRC, file)).text();
const last = (sheet: string, selector: string, property: string) =>
  declarations(sheet, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];

const parseBox = (value: string | undefined) => (value ?? "").trim().split(/\s+/).map(Number.parseFloat);

describe("lab glassmorphic surface, clearance and motion", () => {
  test("light mode defines white specular tokens instead of dark --dg-luz reflections", async () => {
    const lab = topLevel(await read("lab.css"));
    const lightSel = 'html[data-shape="lab"][data-theme="light"]';
    const rim = last(lab, lightSel, "--lab-glass-rim") ?? "";
    const lens = last(lab, lightSel, "--lab-lens-shadow") ?? "";
    const pane = last(lab, lightSel, "--lab-pane-rim") ?? "";
    const spec = last(lab, lightSel, "--lab-pointer-spec") ?? "";
    const ready = last(lab, lightSel, "--lab-composer-ready-shadow") ?? "";
    expect(rim).toContain("#ffffff");
    expect(lens).toContain("#ffffff");
    expect(pane).toContain("#ffffff");
    expect(spec).toContain("255, 255, 255");
    expect(ready).toContain("#ffffff");
    expect(rim).not.toContain("--dg-luz");
    expect(lens).not.toContain("--dg-luz");
    expect(pane).not.toContain("--dg-luz");
  });

  test("the scrollable page pane keeps ::before disabled and never applies backdrop-filter", async () => {
    const css = await builtCss("src/styles.css");
    const desktop = atRule(css, "@media (min-width: 761px)");
    expect(last(desktop, 'html[data-shape="lab"] .shell__pages', "backdrop-filter")).toBeUndefined();
    expect(last(desktop, 'html[data-shape="lab"] .shell__pages', "-webkit-backdrop-filter")).toBeUndefined();
    const beforeRules = rules(desktop).filter((r) =>
      r.selectors.some(
        (s) => s.includes("html[data-shape=lab]") && s.includes(".shell__pages") && s.endsWith(":before"),
      ),
    );
    expect(beforeRules.length).toBeGreaterThan(0);
    expect(beforeRules.at(-1)?.declarations).toContainEqual(["content", "none"]);
  });

  test("edge clearance on the Doug's line, conversation rows, session tabs and Bento tiles", async () => {
    const lab = topLevel(await read("lab.css"));
    const home = topLevel(await read("pages/lab-home.css"));

    // The Doug is a line as the rows under it (addendum 2026-12-08): one box for both, the kit's 8 above and below a
    // face and the sidebar's own inset at the sides, so every face starts on one edge and every time ends on another.
    expect(Number.parseFloat(last(lab, ".lab-side", "--side-in") ?? "0")).toBeGreaterThanOrEqual(12);
    for (const line of [".lab-side__doug", ".lab-side__row"])
      expect(last(lab, line, "padding")).toBe("8px var(--side-in)");
    // A row of one line is as tall as one of two: the 44 face and its 8 above and below.
    expect(last(lab, ".lab-side__row", "min-height")).toBe("60px");
    expect(last(lab, ".lab-side", "--side-face")).toBe("44px");
    // The Doug's face stays the larger one, and the rows' words start where the Doug's do.
    expect(Number.parseFloat(last(lab, ".lab-side", "--side-doug-face") ?? "0")).toBeGreaterThan(44);
    expect(last(lab, ".lab-side__row", "gap")).toBe("calc(12px + var(--side-doug-face) - var(--side-face))");

    expect(last(lab, ".lab-sessions__tab", "height")).toBe("40px");
    expect(last(lab, ".lab-sessions__tab", "border-radius")).toBe("999px");
    expect(last(lab, ".lab-sessions__close", "border-radius")).toBe("999px");
    // The session's tab is as roomy at its end as at its start (rule 9); its "×" stands as far from the end as from the
    // top, never the words of a tab without one (the owner saw "Conversa" off centre, 8 December 2026).
    const [, tabRight, , tabLeft = tabRight] = parseBox(last(lab, ".lab-sessions__tab", "padding"));
    expect(tabRight).toBe(tabLeft);
    const closeEnd = Number.parseFloat(
      last(lab, ".lab-sessions__tab:has(> .lab-sessions__close)", "padding-right") ?? "",
    );
    const closeTop =
      (Number.parseFloat(last(lab, ".lab-sessions__tab", "height") ?? "") -
        Number.parseFloat(last(lab, ".lab-sessions__close", "height") ?? "")) /
      2;
    expect(closeEnd).toBe(closeTop);

    const tilePad = parseBox(last(home, ".lab-mural__tile", "padding"));
    const [tTop = 0, tRight = tTop] = tilePad;
    expect(tTop).toBeGreaterThanOrEqual(20);
    expect(tRight).toBeGreaterThanOrEqual(22);
  });

  test("reduced motion stops transitions/animations/transforms and never uses transition: all", async () => {
    for (const file of ["lab.css", "pages/lab-home.css"]) {
      const source = await read(file);
      const flat = source.replace(/\/\*[\s\S]*?\*\//g, "");
      const allRules = rules(flat).filter((r) =>
        r.declarations.some(([p, v]) => /^transition(-property)?$/.test(p) && /\ball\b/.test(v)),
      );
      expect(allRules).toEqual([]);
      const reduce = atRule(source, "@media (prefers-reduced-motion: reduce)");
      expect(reduce.length).toBeGreaterThan(0);
      expect(reduce).toContain("transition: none");
      expect(reduce).toContain("transform: none");
    }
    const labSource = await read("lab.css");
    const homeSource = await read("pages/lab-home.css");
    const labReduce = atRule(labSource, "@media (prefers-reduced-motion: reduce)");
    const homeReduce = atRule(homeSource, "@media (prefers-reduced-motion: reduce)");
    expect(labReduce).toContain("animation: none");
    expect(labReduce).toContain(".lab-side__doug");
    expect(labReduce).toContain(".lab-side__row");
    expect(labReduce).toContain(".lab-rail__button");
    expect(labReduce).toContain(".lab-rail__lens");
    expect(labReduce).toContain(".lab-side__pin");
    expect(labReduce).toContain(".lab-side__tablist > button");
    expect(labReduce).toContain(".ac-composer::after");
    expect(labReduce).toContain(".ac-popover");
    expect(homeReduce).toContain(".lab-mural__tile::after");
    expect(homeReduce).toContain("transition-delay: 0ms");
  });

  test("premium animations define the sliding rail lens, pointer spotlight, ready composer rim, spring pop and Bento stagger", async () => {
    const labSource = await read("lab.css");
    const labTop = topLevel(labSource);
    const homeSource = await read("pages/lab-home.css");

    expect(last(labTop, ".lab-rail__lens", "pointer-events")).toBe("none");
    expect(last(labTop, '.lab-rail__lens[data-glide="true"]', "transition")).toContain("var(--spring)");
    // The conversations' tabs are words with no line under them (addendum 2026-12-08): nothing slides there, and the
    // strip glides to the chosen tab only where motion is welcome.
    expect(labSource).not.toContain("lab-side__tab-indicator");
    expect(last(labTop, ".lab-side__tablist", "scroll-behavior")).toBeUndefined();
    expect(
      last(
        atRule(labSource, "@media (prefers-reduced-motion: no-preference)"),
        ".lab-side__tablist",
        "scroll-behavior",
      ),
    ).toBe("smooth");

    expect(last(labTop, 'html[data-shape="lab"] .ac-composer::after', "pointer-events")).toBe("none");
    expect(last(labTop, 'html[data-shape="lab"] .ac-composer[data-sendable]', "box-shadow")).toBe(
      "var(--lab-composer-ready-shadow)",
    );
    expect(last(topLevel(homeSource), 'html[data-shape="lab"] .lab-mural__tile::after', "pointer-events")).toBe("none");

    const labMotion = atRule(labSource, "@media (prefers-reduced-motion: no-preference)");
    expect(labMotion).toContain("ac-pop-down");
    expect(labMotion).toContain("ac-pop-up");
    expect(labMotion).toContain("var(--spring)");

    const homeMotion = atRule(homeSource, "@media (prefers-reduced-motion: no-preference)");
    expect(homeMotion).toContain("--tile-delay: 35ms");
    expect(homeMotion).toContain("--tile-delay: 70ms");
    expect(homeMotion).toContain("--tile-delay: 105ms");
    expect(homeMotion).toContain("@starting-style");
  });

  test("a count the conversations sidebar restyles is written under .lab-side, past the glass's own rule", async () => {
    const lab = await read("lab.css");
    // The glass paints every count of a sidebar with three classes' weight (`[data-theme] .sidebar .ac-count`). A lab
    // rule on a count with only its own two lost to it wherever it stood: the quiet grey of a group that doesn't call
    // me and a face's ring never showed (8 December 2026).
    const ours = rules(lab)
      .flatMap((r) => r.selectors)
      .filter((s) => s.includes(".lab-side__") && s.includes(".ac-count"));
    expect(ours).toContain(".lab-side .lab-side__count--quiet.ac-count");
    expect(ours).toContain(".lab-side .lab-side__face-count--quiet.ac-count");
    expect(ours.filter((s) => !s.startsWith(".lab-side "))).toEqual([]);
    // Equal weight is settled by the order: in what ships, ours come after the glass's.
    const shipped = rules(await builtCss("src/styles.css")).map((r) => r.selectors);
    const at = (selector: string) => shipped.findLastIndex((list) => list.includes(selector));
    const glass = Math.max(at("[data-theme] .sidebar .ac-count"), at("[data-theme=light] .sidebar .ac-count"));
    expect(glass).toBeGreaterThan(-1);
    for (const selector of [".lab-side .lab-side__count--quiet.ac-count", ".lab-side .lab-side__face-count.ac-count"])
      expect(at(selector)).toBeGreaterThan(glass);
  });

  test("web composer and desktop native windows share specular glass tokens, white light bevels and clearance", async () => {
    const labSource = await read("lab.css");
    const labTop = topLevel(labSource);
    const labPhone = atRule(labSource, "@media (max-width: 760px)");
    expect(last(labTop, 'html[data-shape="lab"] .shell__main--chat .ac-composer__row', "padding")).toBe("8px 10px");
    expect(labPhone).toContain('html[data-shape="lab"] .ac-composer__row');
    expect(labPhone).toContain("padding: 6px 8px");

    const desktopCss = await Bun.file(join(import.meta.dir, "../../desktop/src/lab.css")).text();
    const desktopTop = topLevel(desktopCss);
    const desktopLightRim = last(desktopTop, '[data-theme="light"]', "--dk-glass-rim") ?? "";
    const desktopLightLift = last(desktopTop, '[data-theme="light"]', "--dk-lift") ?? "";
    const desktopLightLens = last(desktopTop, '[data-theme="light"]', "--dk-lens-shadow") ?? "";
    expect(desktopLightRim).toContain("#ffffff");
    expect(desktopLightLift).toContain("#ffffff");
    expect(desktopLightLens).toContain("#ffffff");
    expect(desktopCss).not.toMatch(/transition(-property)?\s*:[^;]*\ball\b/);
    expect(last(desktopTop, ".dk-pop", "padding")).toBe("8px");
    expect(last(desktopTop, ".dk-pbody", "border-radius")).toBe("var(--radius-section)");
  });

  test("built CSS keeps single frosted composer blur while eliminating double and hidden fixed-chrome blurs", async () => {
    const css = await builtCss("src/styles.css");
    const top = topLevel(css);
    const desktop = atRule(css, "@media (min-width: 761px)");
    const wide = atRule(css, "@media (min-width: 1280px)");

    expect(last(top, 'html[data-shape="lab"] .shell .sidebar.lab-side', "backdrop-filter")).toBe("none");
    expect(last(top, 'html[data-shape="lab"] .shell .sidebar.lab-side::before', "backdrop-filter")).toBe("none");
    expect(last(top, 'html[data-shape="lab"] .shell .sidebar.lab-side::before', "content")).toBeUndefined();
    expect(last(top, 'html[data-shape="lab"] .channel__header.lab-head', "backdrop-filter")).toBe("none");
    expect(last(top, 'html[data-shape="lab"] .ac-composer', "backdrop-filter")).toBe("none");
    expect(last(top, 'html[data-shape="lab"] .ac-composer::before', "backdrop-filter")).toMatch(
      /^blur\(18px\)\s*saturate\(160%\)$/,
    );
    expect(
      rules(top).some(
        (r) =>
          r.selectors.some((s) => s.includes("html[data-shape=lab]") && s.includes(".vd-inl")) &&
          r.declarations.some(([p, v]) => p === "backdrop-filter" && v === "none"),
      ),
    ).toBe(true);
    expect(
      rules(desktop).some(
        (r) =>
          r.selectors.some((s) => s.includes("dm-side") && s.endsWith(":before")) &&
          r.declarations.some(([p, v]) => p === "backdrop-filter" && v === "none"),
      ),
    ).toBe(true);
    expect(
      rules(wide).some(
        (r) =>
          r.selectors.some((s) => s.includes("thread-panel--docked") && s.endsWith(":before")) &&
          r.declarations.some(([p, v]) => p === "backdrop-filter" && v === "none"),
      ),
    ).toBe(true);
    expect(last(top, 'html[data-shape="lab"] .ac-dialog__scrim', "backdrop-filter")).toBe("none");
    expect(last(top, 'html[data-shape="lab"] .ac-dialog__scrim', "-webkit-backdrop-filter")).toBe("none");
    expect(last(top, "[data-theme] .ac-dialog__scrim", "backdrop-filter")).toBeUndefined();
    expect(last(top, "[data-theme] .ac-dialog__scrim", "-webkit-backdrop-filter")).toBeUndefined();
    expect(css).toContain(":not([data-shape=lab])");
  });
});
