import { Button } from "@talos/ui";
import {
  SOLID_VIEWS,
  type SolidDimensions,
  type SolidSpec,
  type SolidView,
  solidDefaults,
  solidFace,
  solidVolume,
} from "@talos/ui/blocks/spec";
import { type ComponentType, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LocalRange } from "./ScienceNote";

type Scene = ComponentType<{ spec: SolidSpec; dimensions: SolidDimensions; selection: { face: SolidView } | null }>;

export function SolidNote({ solid }: { solid: SolidSpec }) {
  const { i18n } = useTranslation();
  const pt = i18n.language?.startsWith("pt");
  const [dimensions, setDimensions] = useState(() => solidDefaults(solid));
  const [selection, setSelection] = useState<{ face: SolidView } | null>(null);
  const face = selection?.face ?? "front";
  const [open, setOpen] = useState(false);
  const [SceneView, setSceneView] = useState<Scene | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const source = useRef<Promise<{ default: Scene }> | null>(null);
  const names = pt ? { front: "Frente", top: "Topo", side: "Lado" } : { front: "Front", top: "Top", side: "Side" };
  const num = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 6 });
  const sizes = solidFace(dimensions, face);
  const scale = 100 / Math.max(...sizes);
  const w = sizes[0] * scale;
  const h = sizes[1] * scale;
  useEffect(() => {
    if (!open || SceneView) return;
    let active = true;
    source.current ??= import("./SolidScene");
    source.current.then(
      ({ default: Component }) => {
        if (active) setSceneView(() => Component);
      },
      () => {
        if (!active) return;
        setUnavailable(true);
        setOpen(false);
      },
    );
    return () => {
      active = false;
    };
  }, [open, SceneView]);
  return (
    <div className="spec-science">
      <p className="spec-block__text">{solid.description}</p>
      {solid.dimensions.map((p, i) => {
        const value = dimensions[i] ?? p.value;
        return (
          <LocalRange
            key={p.name}
            parameter={p}
            value={value}
            shown={`${num.format(value)} cm`}
            change={(next) =>
              setDimensions((old) => {
                const result: SolidDimensions = [...old];
                result[i] = next;
                return result;
              })
            }
          />
        );
      })}
      <p className="spec-block__text">
        {dimensions.map((n) => num.format(n)).join(" × ")} cm · Volume: {num.format(solidVolume(dimensions))} cm³
      </p>
      <div className="spec-block__actions" data-align="start">
        {SOLID_VIEWS.map((side) => (
          <Button
            key={side}
            variant="ghost"
            size="sm"
            aria-pressed={side === face}
            onClick={() => setSelection({ face: side })}
          >
            {solid.points.find((point) => point.face === side)?.label ?? names[side]}
          </Button>
        ))}
      </div>
      <p className="spec-block__note">
        {names[face]}: {sizes.map((n) => num.format(n)).join(" × ")} cm
      </p>
      {open && SceneView ? (
        <SceneView spec={solid} dimensions={dimensions} selection={selection} />
      ) : (
        <svg aria-hidden="true" className="spec-science__plot" viewBox="0 0 240 120">
          <rect x={(240 - w) / 2} y={(120 - h) / 2} width={w} height={h} fill="none" stroke="currentColor" />
        </svg>
      )}
      <div className="spec-block__actions" data-align="start">
        {!unavailable && (
          <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? (pt ? "Voltar para 2D" : "Back to 2D") : pt ? "Abrir em 3D" : "Open 3D"}
          </Button>
        )}
      </div>
      {unavailable && (
        <p className="spec-block__note" role="status">
          {pt ? "A vista 3D não pôde ser aberta." : "The 3D view could not open."}
        </p>
      )}
    </div>
  );
}
