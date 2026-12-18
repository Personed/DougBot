import { Button } from "@talos/ui";
import type { SolidDimensions, SolidSpec, SolidView } from "@talos/ui/blocks/spec";
import { useState } from "react";
import { useTranslation } from "react-i18next";

const CORNERS = [
  [-1, -1, -1],
  [1, -1, -1],
  [1, 1, -1],
  [-1, 1, -1],
  [-1, -1, 1],
  [1, -1, 1],
  [1, 1, 1],
  [-1, 1, 1],
] as const;
const FACES = [
  { ids: [0, 1, 2, 3], side: "back" },
  { ids: [4, 5, 6, 7], side: "front" },
  { ids: [0, 4, 7, 3], side: "left" },
  { ids: [1, 5, 6, 2], side: "side" },
  { ids: [0, 1, 5, 4], side: "bottom" },
  { ids: [3, 2, 6, 7], side: "top" },
] as const;

const FACE_ANGLES = {
  front: { yaw: 25, pitch: 20 },
  top: { yaw: 25, pitch: 70 },
  side: { yaw: -75, pitch: 15 },
};

export default function SolidScene({
  spec,
  dimensions,
  selection,
}: {
  spec: SolidSpec;
  dimensions: SolidDimensions;
  selection: { face: SolidView } | null;
}) {
  const { i18n } = useTranslation();
  const pt = i18n.language?.startsWith("pt");
  const face = selection?.face ?? "front";
  const [aimedAt, setAimedAt] = useState(selection);
  const [angles, setAngles] = useState(() => (selection ? FACE_ANGLES[face] : spec.camera));
  const [zoom, setZoom] = useState(1);
  if (selection !== aimedAt) {
    setAimedAt(selection);
    setAngles(selection ? FACE_ANGLES[face] : spec.camera);
  }
  const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 });
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent" });
  const viewState = pt
    ? `Giro: ${number.format(angles.yaw)}°. Inclinação: ${number.format(angles.pitch)}°. Zoom: ${percent.format(zoom)}`
    : `Rotation: ${number.format(angles.yaw)}°. Tilt: ${number.format(angles.pitch)}°. Zoom: ${percent.format(zoom)}`;
  const yaw = (angles.yaw * Math.PI) / 180;
  const pitch = (angles.pitch * Math.PI) / 180;
  const scale = (43 / Math.hypot(...dimensions)) * zoom;
  const points = CORNERS.map(([a, b, c]) => {
    const x = a * dimensions[0] * scale;
    const y = b * dimensions[1] * scale;
    const z = c * dimensions[2] * scale;
    const rotatedX = x * Math.cos(yaw) + z * Math.sin(yaw);
    const rotatedZ = z * Math.cos(yaw) - x * Math.sin(yaw);
    return {
      x: 120 + rotatedX,
      y: 60 - (y * Math.cos(pitch) - rotatedZ * Math.sin(pitch)),
      z: y * Math.sin(pitch) + rotatedZ * Math.cos(pitch),
    };
  });
  const faces = FACES.map(({ ids, side }) => ({
    side,
    depth: ids.reduce<number>((sum, i) => sum + (points[i]?.z ?? 0), 0),
    svg: ids.map((i) => `${points[i]?.x},${points[i]?.y}`).join(" "),
  })).sort((a, b) => a.depth - b.depth);
  return (
    <>
      <svg aria-hidden="true" className="spec-science__plot" viewBox="0 0 240 120">
        {faces.map((f) => (
          <polygon
            key={f.side}
            points={f.svg}
            fill={f.side === face ? "var(--line2)" : "var(--surface)"}
            stroke="currentColor"
            strokeWidth={1}
          />
        ))}
      </svg>
      <div className="spec-solid__controls">
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="chevronLeft"
          aria-label={pt ? "Girar à esquerda" : "Rotate left"}
          onClick={() => setAngles((old) => ({ ...old, yaw: (old.yaw - 15) % 360 }))}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="chevronRight"
          aria-label={pt ? "Girar à direita" : "Rotate right"}
          onClick={() => setAngles((old) => ({ ...old, yaw: (old.yaw + 15) % 360 }))}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="chevronUp"
          aria-label={pt ? "Inclinar para cima" : "Tilt up"}
          onClick={() => setAngles((old) => ({ ...old, pitch: (old.pitch + 15) % 360 }))}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="chevronDown"
          aria-label={pt ? "Inclinar para baixo" : "Tilt down"}
          onClick={() => setAngles((old) => ({ ...old, pitch: (old.pitch - 15) % 360 }))}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="zoomIn"
          aria-label={pt ? "Aproximar" : "Zoom in"}
          disabled={zoom >= 1.25}
          onClick={() => setZoom((old) => old + 0.25)}
        />
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="zoomOut"
          aria-label={pt ? "Afastar" : "Zoom out"}
          disabled={zoom <= 0.5}
          onClick={() => setZoom((old) => old - 0.25)}
        />
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setZoom(1);
            setAngles(spec.camera);
          }}
        >
          {pt ? "Vista inicial" : "Reset view"}
        </Button>
      </div>
      <output className="ac-visually-hidden">{viewState}</output>
    </>
  );
}
