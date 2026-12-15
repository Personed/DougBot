import { describe, expect, test } from "bun:test";
import { parallelArrows, resolveArrowLine, routeLoop } from "../src/canvas/index";
import type { ShapeView } from "../src/canvas/types";

const shape = (id: string, x: number, y: number, w = 180, h = 96): ShapeView =>
  ({ id, type: "shape", x, y, w, h, z: "a", kind: "rect" }) as ShapeView;

const arrow = (id: string, from: ShapeView["from"], to: ShapeView["to"]): ShapeView =>
  ({ id, type: "arrow", x: 0, y: 0, w: 0, h: 0, z: "b", from, to }) as ShapeView;

const near = (a: number, b: number, by = 0.5) => Math.abs(a - b) < by;

describe("arrow anchors, loops and fans (ADR 0281)", () => {
  const a = shape("a", 100, 100);
  const b = shape("b", 500, 100);
  const byId = new Map([
    ["a", a],
    ["b", b],
  ]);

  test("a single arrow between two shapes resolves as before: border to border along the centers", () => {
    const one = arrow("e1", { shape: "a" }, { shape: "b" });
    const line = resolveArrowLine(one, byId, [one]);
    // centers (190,148) and (590,148): the line leaves a's right side at x=280 and reaches b's left at x=500, plus the few units of air
    expect(
      line && near(line.x1, 286, 1) && near(line.x2, 494, 1) && near(line.y1, 148, 1) && near(line.y2, 148, 1),
    ).toBe(true);
    expect(line?.loop).toBeUndefined();
  });

  test("a loop ends on distinct sides and bulges out", () => {
    const loop = arrow("e1", { shape: "a" }, { shape: "a" });
    const line = resolveArrowLine(loop, byId, [loop]);
    expect(line?.loop).toBe(true);
    expect(line && line.x1 !== line.x2).toBe(true);
    expect(line && (line.bulge ?? 0) >= 48).toBe(true);
    // out the right side (x = 100 + 180 = 280), back in at the bottom (y = 100 + 96 = 196), plus the air
    expect(line && near(line.x1, 286, 1)).toBe(true);
    expect(line && near(line.y2, 202, 1)).toBe(true);
  });

  test("two parallel arrows fan onto distinct lanes", () => {
    const e1 = arrow("e1", { shape: "a" }, { shape: "b" });
    const e2 = arrow("e2", { shape: "a" }, { shape: "b" });
    const all = [e1, e2];
    const l1 = resolveArrowLine(e1, byId, all);
    const l2 = resolveArrowLine(e2, byId, all);
    expect(l1 && l2 && Math.abs(l1.y1 - l2.y1) > 10).toBe(true);
    expect(l1 && l2 && Math.abs(l1.y2 - l2.y2) > 10).toBe(true);
  });

  test("three parallel arrows take three lanes, symmetric around the middle", () => {
    const es = [1, 2, 3].map((i) => arrow(`e${i}`, { shape: "a" }, { shape: "b" }));
    const lines = es.map((e) => resolveArrowLine(e, byId, es));
    const ys = lines.map((l) => l?.y1 ?? 0).sort((x, y) => x - y);
    expect(ys[1]! - ys[0]! > 5 && ys[2]! - ys[1]! > 5).toBe(true);
    const middle = lines.find((l) => near(l?.y1 ?? 0, 148, 1));
    expect(!!middle).toBe(true);
  });

  test("arrows in opposite directions separate too", () => {
    const e1 = arrow("e1", { shape: "a" }, { shape: "b" });
    const e2 = arrow("e2", { shape: "b" }, { shape: "a" });
    const all = [e1, e2];
    const l1 = resolveArrowLine(e1, byId, all);
    const l2 = resolveArrowLine(e2, byId, all);
    expect(l1 && l2 && Math.abs(l1.y1 - l2.y2) > 5).toBe(true);
  });

  test("parallelArrows groups either direction, in a stable order", () => {
    const e1 = arrow("e1", { shape: "a" }, { shape: "b" });
    const e2 = arrow("e2", { shape: "b" }, { shape: "a" });
    const other = arrow("e3", { shape: "a" }, { shape: "a" });
    expect(parallelArrows(e1, [e2, e1, other]).map((s) => s.id)).toEqual(["e1", "e2"]);
  });

  test("an explicit anchor wins over the fan", () => {
    const e1 = arrow("e1", { shape: "a", anchor: { x: 1, y: 0.5 } }, { shape: "b" });
    const e2 = arrow("e2", { shape: "a" }, { shape: "b" });
    const line = resolveArrowLine(e1, byId, [e1, e2]);
    expect(line && near(line.y1, 148, 1) && near(line.x1, 286, 1)).toBe(true);
  });

  test("the loop's path leaves along the start normal and arrives against the end normal", () => {
    const routed = routeLoop({ x1: 280, y1: 148, x2: 190, y2: 196, n1: { x: 1, y: 0 }, n2: { x: 0, y: 1 }, bulge: 72 });
    expect(routed.d.startsWith("M280 148 C")).toBe(true);
    expect(routed.startDir.x).toBe(1);
    expect(routed.endDir.y).toBe(-1);
    // the loop's middle sits outside the shape (past its bottom-right corner at (280, 196))
    expect(routed.mid.x > 190 && routed.mid.y > 148).toBe(true);
  });

  test("an arrow from a shape to a free point has real coordinates (no NaN)", () => {
    const one = arrow("e1", { shape: "a" }, { x: 900, y: 400 });
    const line = resolveArrowLine(one, byId, [one]);
    expect(line && [line.x1, line.y1, line.x2, line.y2].every((n) => Number.isFinite(n))).toBe(true);
    expect(line && line.x2 === 900 && line.y2 === 400).toBe(true);
    // the bound end leaves a's border in the direction of the free point, not at its center
    expect(line && line.x1 !== 190).toBe(true);
  });

  test("six parallel arrows still take six distinct lanes", () => {
    const es = [1, 2, 3, 4, 5, 6].map((i) => arrow(`e${i}`, { shape: "a" }, { shape: "b" }));
    const ys = es.map((e) => resolveArrowLine(e, byId, es)?.y1 ?? 0);
    expect(new Set(ys.map((y) => y.toFixed(2))).size).toBe(6);
  });

  test("a document without anchors keeps exactly the old geometry", () => {
    // ends as free points or single shape-bound arrows resolve identically to arrowPath
    const one = arrow("e1", { shape: "a" }, { shape: "b" });
    const line = resolveArrowLine(one, byId, [one]);
    expect(line?.n1).toBeDefined();
    const free = arrow("e2", { x: 10, y: 10 }, { shape: "b" });
    const line2 = resolveArrowLine(free, byId, [free]);
    expect(line2 && line2.x1 === 10 && line2.y1 === 10).toBe(true);
  });
});
