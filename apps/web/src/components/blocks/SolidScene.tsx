import { Button, Icon } from "@talos/ui";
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

export default function SolidScene({
  spec,
  dimensions,
  face,
}: {
  spec: SolidSpec;
  dimensions: SolidDimensions;
  face: SolidView;
}) {
  const { i18n } = useTranslation();
  const pt = i18n.language?.startsWith("pt");
  const [angles, setAngles] = useState({ yaw: 0, pitch: 0 });
  const [zoom, setZoom] = useState(1);
  const yaw = ((angles.yaw + spec.camera.yaw) * Math.PI) / 180;
  const pitch = ((angles.pitch + spec.camera.pitch) * Math.PI) / 180;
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
    depth: ids.reduce((sum, i) => sum + (points[i]?.z ?? 0), 0),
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
      <div className="spec-block__actions" data-align="start">
        <Button
          variant="ghost"
          size="sm"
          aria-label={pt ? "Girar à esquerda" : "Rotate left"}
          onClick={() => setAngles((old) => ({ ...old, yaw: (old.yaw - 15) % 360 }))}
        >
          <Icon name="chevronLeft" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={pt ? "Girar à direita" : "Rotate right"}
          onClick={() => setAngles((old) => ({ ...old, yaw: (old.yaw + 15) % 360 }))}
        >
          <Icon name="chevronRight" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={pt ? "Inclinar para cima" : "Tilt up"}
          onClick={() => setAngles((old) => ({ ...old, pitch: (old.pitch + 15) % 360 }))}
        >
          <Icon name="chevronUp" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={pt ? "Inclinar para baixo" : "Tilt down"}
          onClick={() => setAngles((old) => ({ ...old, pitch: (old.pitch - 15) % 360 }))}
        >
          <Icon name="chevronDown" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={pt ? "Aproximar" : "Zoom in"}
          disabled={zoom >= 1.25}
          onClick={() => setZoom((old) => old + 0.25)}
        >
          <Icon name="zoomIn" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={pt ? "Afastar" : "Zoom out"}
          disabled={zoom <= 0.5}
          onClick={() => setZoom((old) => old - 0.25)}
        >
          <Icon name="zoomOut" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setZoom(1);
            setAngles({ yaw: 0, pitch: 0 });
          }}
        >
          {pt ? "Vista inicial" : "Reset view"}
        </Button>
      </div>
    </>
  );
}
