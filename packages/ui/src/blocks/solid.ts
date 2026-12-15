import { evalExpr, parseExpr } from "./expr";
import { parseScienceParameter, type ScienceParameter, scienceObject, scienceText } from "./science";

const AXES = ["width", "height", "depth"] as const;
export const SOLID_VIEWS = ["front", "top", "side"] as const;
export type SolidView = (typeof SOLID_VIEWS)[number];
export type SolidDimensions = [number, number, number];

export interface SolidSpec {
  shape: "cuboid";
  description: string;
  dimensions: [ScienceParameter, ScienceParameter, ScienceParameter];
  camera: { yaw: number; pitch: number };
  points: { face: SolidView; label: string }[];
}

const volume = parseExpr("width * height * depth");

export function parseSolid(value: unknown): SolidSpec {
  const raw = scienceObject(value, ["shape", "description", "dimensions", "camera", "points"]);
  if (raw.shape !== "cuboid") throw new Error("only the cuboid is available");
  if (!Array.isArray(raw.dimensions) || raw.dimensions.length !== 3) throw new Error("expected three dimensions");
  const dimensions = [
    parseScienceParameter(raw.dimensions[0]),
    parseScienceParameter(raw.dimensions[1]),
    parseScienceParameter(raw.dimensions[2]),
  ] as SolidSpec["dimensions"];
  if (dimensions.some((p, i) => p.name !== AXES[i] || p.unit !== "cm" || p.min < 0.1 || p.max > 100))
    throw new Error("width, height and depth must be in cm and range from 0.1 to 100");
  const camera = scienceObject(raw.camera, ["yaw", "pitch"]);
  const { yaw, pitch } = camera;
  if (
    typeof yaw !== "number" ||
    !Number.isFinite(yaw) ||
    yaw < -180 ||
    yaw > 180 ||
    typeof pitch !== "number" ||
    !Number.isFinite(pitch) ||
    pitch < -75 ||
    pitch > 75
  )
    throw new Error("camera needs yaw ±180° and pitch ±75°");
  if (!Array.isArray(raw.points) || raw.points.length > SOLID_VIEWS.length)
    throw new Error("expected up to three faces");
  const points = raw.points.map((value) => {
    const point = scienceObject(value, ["face", "label"]);
    const face = SOLID_VIEWS.find((view) => view === point.face);
    if (!face) throw new Error("face must be front, top or side");
    return { face, label: scienceText(point.label) };
  });
  if (new Set(points.map(({ face }) => face)).size !== points.length) throw new Error("duplicate face");
  return {
    shape: "cuboid",
    description: scienceText(raw.description, 360),
    dimensions,
    camera: { yaw, pitch },
    points,
  };
}

export function solidVolume(dimensions: SolidDimensions): number {
  return evalExpr(volume, (axis) => dimensions[AXES.indexOf(axis as (typeof AXES)[number])]) as number;
}

export function solidFace([x, y, z]: SolidDimensions, face: SolidView): [number, number] {
  if (face === "top") return [x, z];
  if (face === "side") return [z, y];
  return [x, y];
}

export function solidDefaults(solid: SolidSpec): SolidDimensions {
  return [solid.dimensions[0].value, solid.dimensions[1].value, solid.dimensions[2].value];
}

export function solidFallback(solid: SolidSpec): string {
  const d = solidDefaults(solid);
  return [
    solid.description,
    `${d.join(" × ")} cm → ${Number(solidVolume(d).toFixed(6))} cm³`,
    ...solid.points.map(({ face, label }) => `${label}: ${solidFace(d, face).join(" × ")} cm`),
  ].join("\n");
}
