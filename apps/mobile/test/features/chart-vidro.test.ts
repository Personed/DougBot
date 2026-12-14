import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { areaFillPath, chartGlassSlices, chartGlassTones, donutArcPaths } from "../../src/features/chat/chart-look";

const mobileFile = (rel: string) => readFileSync(join(import.meta.dir, "../..", rel), "utf8");

describe("TALOS Vidro mobile chart tones & vector geometry", () => {
  test("chartGlassTones resolves real bot hex colors and AgentColorName fallbacks in dark and light themes", () => {
    const hexDark = chartGlassTones("#FF6B2C", true);
    const hexLight = chartGlassTones("#FF6B2C", false);
    expect(hexDark.fill).toBe("#FF6B2C");
    expect(hexDark.stroke).toBe("#FF6B2C");
    expect(hexLight.fill).toBe("#FF6B2C");
    expect(hexLight.stroke).not.toBe("#FF6B2C");

    const namedDark = chartGlassTones("amber", true);
    const namedLight = chartGlassTones(undefined, false);
    expect(namedDark.fill).toMatch(/^#[0-9a-f]{6}$/i);
    expect(namedLight.stroke).toMatch(/^#[0-9a-f]{6}$/i);
  });

  test("chartGlassSlices builds 6 tonal slices from a bot hex color or palette name", () => {
    const darkSlices = chartGlassSlices("#E85D04", true);
    const lightSlices = chartGlassSlices("violet", false);
    expect(darkSlices).toHaveLength(6);
    expect(lightSlices).toHaveLength(6);
    expect(new Set(darkSlices).size).toBe(6);
    expect(new Set(lightSlices).size).toBe(6);
    for (const color of [...darkSlices, ...lightSlices]) {
      expect(color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  test("donutArcPaths draws a closed 100% ring, gapped multi-slice rings, and guards empty/invalid inputs", () => {
    const full = donutArcPaths(128, [1], 26);
    expect(full).toHaveLength(1);
    expect(full[0]?.d).toContain("A ");
    expect(full[0]?.d).not.toContain("NaN");

    const multi = donutArcPaths(200, [0.5, 0, 0.3, 0.2], 40);
    expect(multi.map((a) => a.index)).toEqual([0, 2, 3]);
    for (const arc of multi) {
      expect(arc.d).toMatch(/^M [\d.]+ [\d.]+ A [\d.]+ [\d.]+ 0 [01] 1 [\d.]+ [\d.]+$/);
      expect(arc.d).not.toContain("NaN");
    }

    expect(donutArcPaths(0, [1], 20)).toEqual([]);
    expect(donutArcPaths(128, [0, -1, Number.NaN], 26)).toEqual([]);
    expect(donutArcPaths(128, [1], 128)).toEqual([]);
  });

  test("areaFillPath creates a closed SVG spline fill down to height and guards short series", () => {
    expect(areaFillPath([], 150)).toBe("");
    expect(areaFillPath([[10, 20]], 150)).toBe("");
    const d = areaFillPath(
      [
        [8, 100],
        [100, 40],
        [200, 70],
      ],
      150,
    );
    expect(d).toContain("L200,150 L8,150 Z");
    expect(d).not.toContain("NaN");
  });
});

describe("mobile charts, formSheets, and clean tab surfaces invariants", () => {
  test("ChartCard and dashboard WidgetView contain zero Bayer pixel-dither or BlurView/boxShadow regressions", () => {
    for (const rel of ["src/features/chat/ChartCard.tsx", "src/features/dashboards/WidgetView.tsx"]) {
      const code = mobileFile(rel);
      for (const forbidden of [
        "barCells",
        "areaCells",
        "ringCells",
        "cellPaths",
        "BlurView",
        "boxShadow",
        "allowFontScaling={false}",
      ]) {
        expect(code).not.toContain(forbidden);
      }
    }
  });

  test("ChartSheet and CodeSheet put ScrollView at root with stickyHeaderIndices={[0]} so iOS formSheet never overlaps close", () => {
    const chart = mobileFile("src/features/chat/ChartCard.tsx");
    expect(chart).toContain("export function ChartSheet()");
    expect(chart).toMatch(/stickyHeaderIndices=\{\[0\]\}/);
    expect(chart).toContain("styles.sheetScroll");

    const code = mobileFile("src/features/chat/CodeCard.tsx");
    expect(code).toContain("export function CodeSheet()");
    expect(code).toMatch(/stickyHeaderIndices=\{\[0\]\}/);
    expect(code).toContain("styles.sheetBar");
  });

  test("MessageRow and SpecBlock forward the agent's real bot color to ChartCard and ChartView", () => {
    const row = mobileFile("src/features/chat/MessageRow.tsx");
    expect(row).toContain("const accent = agent ? botColor(agentLook(agent)) : undefined;");

    const block = mobileFile("src/features/blocks/SpecBlock.tsx");
    expect(block).toContain("<ChartView spec={spec} accent={copy.accent || accent} still />");
  });

  test("TabScreen renders all tabs cleanly on Stage without carbon-fiber backdrop texture", () => {
    const tab = mobileFile("src/features/shell/TabScreen.tsx");
    expect(tab).toContain("<Stage />");
    expect(tab).not.toContain("<HeaderCarbonBackdrop");
  });
});
