import { describe, expect, test } from "bun:test";
import { type ScienceSpec, sampleScience, sciencePlot, scienceTableText } from "../src/blocks/science";
import { blockSpecText, compileBlock, parseBlockSpec, viewBlock } from "../src/blocks/spec";

const linear: ScienceSpec = {
  summary: "Uma reta depende da inclinação e do intercepto.",
  formula: "a * x + b",
  domain: { label: "x", unit: "1", min: -1, max: 1, step: 1 },
  output: { label: "y", unit: "1", precision: 2 },
  parameters: [
    { name: "a", label: "Inclinação", unit: "1", min: -10, max: 10, step: 1, value: 2 },
    { name: "b", label: "Intercepto", unit: "1", min: -10, max: 10, step: 1, value: 1 },
  ],
  steps: ["Multiplique x por a.", "Some b."],
};

const parse = (science: unknown) => parseBlockSpec({ parts: [{ type: "note", science }] });

describe("science notes in declarative blocks", () => {
  test("the server and clients share one plot, table and compatible snapshot", () => {
    const spec = parse(linear);
    const p = viewBlock(compileBlock(spec), {}, { locale: "pt-BR", thousand: "mil" }).parts[0];
    if (p?.kind !== "note" || !p.science) throw new Error("expected science note");
    const points = sampleScience(p.science);
    expect(points).toEqual([
      { x: -1, y: -1 },
      { x: 0, y: 1 },
      { x: 1, y: 3 },
    ]);
    expect(sciencePlot(p.science, points).map((point) => ({ ...point, cy: Number(point.cy.toFixed(12)) }))).toEqual([
      { x: -1, cx: 8, cy: 112 },
      { x: 0, cx: 120, cy: 60 },
      { x: 1, cx: 232, cy: 8 },
    ]);
    expect(sampleScience(p.science, { a: 3 }).map(({ y }) => y)).toEqual([-2, 1, 4]);
    expect(p.text).toContain("(-1; -1) (0; 1) (1; 3)");
    expect(blockSpecText(spec)).toContain("Some b.");
    expect(parseBlockSpec(JSON.stringify(spec))).toEqual(spec);
    expect(parseBlockSpec({ parts: [{ type: "note", text: p.text }] }).parts[0]).toEqual({
      type: "note",
      text: p.text,
    });
  });

  test("undefined samples remain table rows and do not produce connecting geometry", () => {
    const p = parse({ ...linear, formula: "1/x", parameters: [] }).parts[0];
    if (p?.type !== "note" || !p.science) throw new Error("expected science note");
    const pts = sampleScience(p.science);
    expect(pts.map(({ y }) => y)).toEqual([-1, null, 1]);
    expect(sciencePlot(p.science, pts).map(({ x }) => x)).toEqual([-1, 1]);
    expect(p.text).toContain("(0; —)");
  });

  test("the phone's graph/table fallback names every visible row", () => {
    expect(
      scienceTableText("x", "y", [
        ["-1", "-1"],
        ["0", "Indefinido"],
        ["1", "3"],
      ]),
    ).toBe("x → y: -1 → -1; 0 → Indefinido; 1 → 3");
  });

  test("samples a decimal singularity on its exact grid point", () => {
    const p = parse({
      ...linear,
      formula: "1/(x-0.3)",
      domain: { ...linear.domain, min: 0, max: 0.4, step: 0.1 },
      parameters: [],
    }).parts[0];
    if (p?.type !== "note" || !p.science) throw new Error("expected science note");
    expect(sampleScience(p.science)[3]).toEqual({ x: 0.3, y: null });
  });

  test("a reciprocal of an undefined intermediate remains undefined", () => {
    const p = parse({ ...linear, formula: "1/(1/x)", parameters: [] }).parts[0];
    if (p?.type !== "note" || !p.science) throw new Error("expected science note");
    expect(sampleScience(p.science).map(({ y }) => y)).toEqual([-1, null, 1]);
  });

  test("rejects an off-step starting value and accepts a fractional step on the grid", () => {
    const [a, b] = linear.parameters;
    expect(() => parse({ ...linear, parameters: [{ ...a, value: 2.5 }, b] })).toThrow("parameter step");
    expect(() =>
      parse({ ...linear, parameters: [{ ...a, min: 0.1, max: 1, step: 0.1, value: 0.3 }, b] }),
    ).not.toThrow();
  });

  test.each([
    [{ ...linear, formula: "fetch(x)" }, "science"],
    [{ ...linear, formula: "x + secret" }, "unknown variable"],
    [{ ...linear, formula: "x + 1", domain: { ...linear.domain, unit: "cm" } }, "incompatible units"],
    [{ ...linear, output: { ...linear.output, unit: "cm" } }, "incompatible output unit"],
    [{ ...linear, domain: { ...linear.domain, step: 0 } }, "positive"],
    [{ ...linear, domain: { ...linear.domain, min: 2 } }, "increase"],
    [{ ...linear, domain: { ...linear.domain, step: 0.01 } }, "24 samples"],
    [{ ...linear, formula: "map([1], a => a)" }, "formula only accepts"],
  ])("rejects invalid or excessive input", (source, reason) => {
    expect(() => parse(source)).toThrow(reason);
  });
});
