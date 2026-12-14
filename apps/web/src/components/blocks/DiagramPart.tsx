import { generativeWords } from "@talos/i18n";
import { Button, Select } from "@talos/ui";
import { type BlockViewPart, type DiagramNode, type DiagramPoint, diagramNodeKey } from "@talos/ui/blocks/spec";
import { lazy, Suspense, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import "./diagram.css";

const Drawing = lazy(() => import("./DiagramDrawing"));

export const diagramPercent = (value: number) => Math.min(100, Math.max(0, Math.round(value)));

export function DiagramPart({
  part,
  set,
}: {
  part: Extract<BlockViewPart, { kind: "diagram" }>;
  set: (values: Record<string, unknown>) => void;
}) {
  const { i18n } = useTranslation();
  const words = generativeWords(i18n.language);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const node = part.nodes.find((n) => n.id === selected) ?? part.nodes[0];
  const move = (node: DiagramNode, next: DiagramPoint) => {
    const x = diagramPercent(next.x);
    const y = diagramPercent(next.y);
    if (node.x !== x || node.y !== y) set({ [diagramNodeKey(part.name, node.id)]: { x, y } });
  };
  const directions = [
    { icon: "chevronLeft", label: words.left, dx: -10, dy: 0 },
    { icon: "chevronRight", label: words.right, dx: 10, dy: 0 },
    { icon: "chevronUp", label: words.up, dx: 0, dy: -10 },
    { icon: "chevronDown", label: words.down, dx: 0, dy: 10 },
  ] as const;
  const names = new Map(part.nodes.map((n) => [n.id, n.label]));
  return (
    <section className="block-diagram" aria-label={part.label}>
      <b>{part.label}</b>
      <ul className="block-diagram__nodes">
        {part.nodes.map((n) => (
          <li key={n.id}>
            {n.label}
            {n.detail && <small>{n.detail}</small>}
          </li>
        ))}
      </ul>
      {part.edges.length > 0 && (
        <ul className="block-diagram__edges">
          {part.edges.map((edge) => (
            <li key={`${edge.from}:${edge.to}`}>
              {names.get(edge.from)} → {names.get(edge.to)}
            </li>
          ))}
        </ul>
      )}
      <div>
        <Button size="sm" variant="ghost" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {open ? words.closeDiagram : words.openDiagram}
        </Button>
      </div>
      <div id={id} hidden={!open}>
        {open && node && (
          <>
            <div className="block-diagram__tools">
              <Select
                aria-label={words.diagramNode}
                size="sm"
                value={node.id}
                onValueChange={setSelected}
                options={part.nodes.map((n) => ({ value: n.id, label: n.label }))}
              />
              <fieldset className="block-diagram__move" aria-label={words.move}>
                {directions.map(({ icon, label, dx, dy }) => (
                  <Button
                    key={icon}
                    icon={icon}
                    iconOnly
                    variant="ghost"
                    size="sm"
                    aria-label={label}
                    title={label}
                    onClick={() => move(node, { x: node.x + dx, y: node.y + dy })}
                  />
                ))}
              </fieldset>
              <output>
                {node.x}% · {node.y}%
              </output>
            </div>
            <Suspense fallback={<small role="status">{words.loading}</small>}>
              <Drawing part={part} selected={node.id} onMove={move} />
            </Suspense>
          </>
        )}
      </div>
    </section>
  );
}
