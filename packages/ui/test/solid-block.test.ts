import { expect, test } from "bun:test";
import { parseBlockSpec, solidDefaults, solidFace, solidVolume } from "../src/blocks/spec";

const solid = {
  shape: "cuboid",
  description: "Bloco com seis faces retangulares.",
  dimensions: ["width", "height", "depth"].map((name, i) => ({
    name,
    label: name,
    unit: "cm",
    min: 1,
    max: 12,
    step: 1,
    value: i + 2,
  })),
  camera: { yaw: 30, pitch: 20 },
  points: [{ face: "front", label: "Face frontal" }],
};

const spec = (value: unknown) => parseBlockSpec({ parts: [{ type: "note", solid: value }] });

test("solid has a compatible snapshot and one volume for each view", () => {
  const part = spec(solid).parts[0];
  if (part?.type !== "note" || !part.solid) throw new Error("expected solid note");
  const dims = solidDefaults(part.solid);
  expect(solidVolume(dims)).toBe(24);
  expect(solidFace(dims, "front")).toEqual([2, 3]);
  expect(solidFace(dims, "top")).toEqual([2, 4]);
  expect(solidFace(dims, "side")).toEqual([4, 3]);
  expect(solidVolume([5, dims[1], dims[2]])).toBe(60);
  expect(part.text).toContain("2 × 3 × 4 cm → 24 cm³");
  expect(part.text).toContain("Face frontal: 2 × 3 cm");
});

test("rejects external resources, shaders and geometry beyond the catalog", () => {
  expect(() => spec({ ...solid, texture: "https://example.com/test" })).toThrow("unexpected property");
  expect(() => spec({ ...solid, shader: "test" })).toThrow("unexpected property");
  expect(() => spec({ ...solid, dimensions: [...solid.dimensions, solid.dimensions[0]] })).toThrow("three dimensions");
  expect(() => spec({ ...solid, dimensions: solid.dimensions.map((d) => ({ ...d, max: 101 })) })).toThrow("0.1 to 100");
  expect(() => spec({ ...solid, camera: { ...solid.camera, pitch: 80 } })).toThrow("camera");
});

test("rejects an off-step starting dimension", () => {
  const dimensions = solid.dimensions.map((d) => (d.name === "width" ? { ...d, value: 2.5 } : d));
  expect(() => spec({ ...solid, dimensions })).toThrow("parameter step");
});
