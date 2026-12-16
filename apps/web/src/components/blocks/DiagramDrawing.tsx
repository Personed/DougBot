import type { DiagramSimulationInput, DiagramSimulationResult } from "@talos/client";
import { arrowPath, routeArrow } from "@talos/live/canvas";
import type { BlockViewPart } from "@talos/ui/blocks/spec";
import { type PointerEvent, useId, useRef, useState } from "react";
import "./diagram.css";

type Diagram = Extract<BlockViewPart, { kind: "diagram" }>["diagram"];
type Node = Diagram["nodes"][number];
const clamp = (n: number) => Math.max(0, Math.min(100, n));
const scaleX = 3;
const scaleY = 1.5;

// Only draw a connection the ordered steps identify unambiguously. A branch can go to the same
// destination as its alternative, and the server, never the layout, decides which was taken.
export function tracedEdges(
  edges: ReadonlyArray<Pick<Diagram["edges"][number], "id" | "from" | "to">>,
  steps: DiagramSimulationResult["steps"],
  branches: DiagramSimulationInput["branches"],
) {
  const traced = new Set<string>();
  for (const [i, step] of steps.entries()) {
    const next = steps[i + 1];
    if (!next) continue;
    const matches = edges.filter(
      (edge) =>
        edge.from === step.node &&
        edge.to === next.node &&
        (step.branch === undefined || branches[edge.id] === step.branch),
    );
    if (matches.length === 1 && matches[0]) traced.add(matches[0].id);
  }
  return traced;
}

function shortLines(label: string) {
  const lines: string[] = [];
  for (const word of label.trim().split(/\s+/)) {
    const previous = lines.at(-1);
    if (previous && previous.length + word.length < 13) lines[lines.length - 1] = `${previous} ${word}`;
    else lines.push(word);
  }
  return lines;
}

export default function DiagramDrawing({
  diagram,
  onMove,
  simulation,
  branches = {},
  pt = false,
}: {
  simulation?: DiagramSimulationResult;
  branches?: DiagramSimulationInput["branches"];
  pt?: boolean;
  diagram: Diagram;
  onMove?: (node: Node, x: number, y: number) => void;
}) {
  const arrow = useId();
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<{ node: Node; pointer: number; x: number; y: number } | null>(null);
  const [position, preview] = useState<{ id: string; x: number; y: number } | null>(null);
  const point = (event: PointerEvent) => {
    const matrix = svg.current?.getScreenCTM();
    return matrix ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()) : null;
  };
  const moved = (event: PointerEvent) => {
    const start = gesture.current;
    const cursor = point(event);
    return start && cursor && start.pointer === event.pointerId
      ? {
          id: start.node.id,
          x: clamp(start.node.x + (cursor.x - start.x) / scaleX),
          y: clamp(start.node.y + (cursor.y - start.y) / scaleY),
        }
      : null;
  };
  const cancel = () => {
    gesture.current = null;
    preview(null);
  };
  const taken = simulation && tracedEdges(diagram.edges, simulation.steps, branches);
  const visited = simulation && new Set(simulation.steps.map((step) => step.node));
  const labels = diagram.nodes.map((node) => shortLines(node.label));
  // Editing keeps the exact drag coordinate system. Dense or long diagrams keep their numbered legend.
  const named =
    !onMove &&
    diagram.nodes.length <= 8 &&
    labels.every((lines) => lines.length <= 2 && lines.every((line) => line.length <= 13)) &&
    diagram.nodes.every((node, i) =>
      diagram.nodes.slice(i + 1).every((other) => Math.abs(node.x - other.x) >= 36 || Math.abs(node.y - other.y) >= 30),
    );
  const boxes = diagram.nodes.map((node) => {
    const { x, y } = position?.id === node.id ? position : node;
    if (named) return { x: 6 + x * 3.6, y: 24 + y * 2.25, w: 112, h: 40 };
    return { x: 24 + x * scaleX - 12, y: 24 + y * scaleY - 12, w: 24, h: 24 };
  });
  const positions = new Map(diagram.nodes.map((node, i) => [node.id, boxes[i]]));
  const parallels = new Map<string, number>();
  return (
    <div className="spec-diagram-drawing" aria-hidden="true">
      <svg
        ref={svg}
        viewBox={named ? "0 0 484 300" : "0 0 348 198"}
        data-named={named || undefined}
        role="presentation"
      >
        <defs>
          <marker id={arrow} markerWidth="8" markerHeight="8" refX="8" refY="4" orient="auto">
            <path d="M0 0L8 4L0 8Z" fill="currentColor" />
          </marker>
          <marker id={`${arrow}-active`} markerWidth="6" markerHeight="6" refX="6" refY="3" orient="auto">
            <path d="M0 0L6 3L0 6Z" fill="var(--primary)" />
          </marker>
        </defs>
        {diagram.edges.map(({ id, from, to, label }, i) => {
          const a = positions.get(from);
          const b = positions.get(to);
          if (!a || !b) return null;
          const pair = `${from}:${to}`;
          const parallel = parallels.get(pair) ?? 0;
          parallels.set(pair, parallel + 1);
          const loop = a.x === b.x && a.y === b.y;
          const route = routeArrow(arrowPath(a, b), parallel > 0 ? "elbow" : "curve");
          const d = loop ? `M${a.x + 8} ${a.y} c-16 -22 24 -22 16 0` : route.d;
          const x = loop ? a.x + 14 : route.mid.x;
          const y = loop ? a.y - 10 : route.mid.y;
          const selected = taken?.has(id);
          const condition = branches[id];
          const text = condition === true ? (pt ? "Sim" : "Yes") : condition === false ? (pt ? "Não" : "No") : label;
          const fits =
            named && !loop && text && (Math.abs(b.y - a.y) > 78 || Math.abs(b.x - a.x) > a.w + text.length * 8 + 20);
          return (
            <g key={id} data-path={selected}>
              <path
                className="spec-diagram-drawing__edge"
                d={d}
                markerEnd={`url(#${arrow}${selected ? "-active" : ""})`}
              />
              <text className="spec-diagram-drawing__edge-label" x={x} y={y} dy={fits ? "-0.75em" : "-0.2em"}>
                {fits && text.length <= 12 ? text : i + 1}
              </text>
            </g>
          );
        })}
        {diagram.nodes.map((node, i) => {
          const box = boxes[i];
          if (!box) return null;
          const { x, y } = box;
          return (
            <g
              key={node.id}
              className="spec-diagram-drawing__node"
              data-path={visited?.has(node.id)}
              data-decision={node.role === "decision" || undefined}
              data-movable={onMove ? "" : undefined}
              onPointerDown={
                onMove
                  ? (event) => {
                      const cursor = point(event);
                      if (!cursor || gesture.current || event.button !== 0) return;
                      gesture.current = { node, pointer: event.pointerId, x: cursor.x, y: cursor.y };
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }
                  : undefined
              }
              onPointerMove={
                onMove
                  ? (event) => {
                      const next = moved(event);
                      if (next) preview(next);
                    }
                  : undefined
              }
              onPointerUp={
                onMove
                  ? (event) => {
                      const start = gesture.current;
                      const next = moved(event);
                      cancel();
                      if (start && next && (start.node.x !== next.x || start.node.y !== next.y))
                        onMove(start.node, next.x, next.y);
                    }
                  : undefined
              }
              onPointerCancel={cancel}
              onLostPointerCapture={cancel}
            >
              {named ? (
                <>
                  {node.role === "decision" ? (
                    <path d={`M${x} ${y + 20} l10 -20 h92 l10 20 -10 20 h-92Z`} />
                  ) : (
                    <rect x={x} y={y} width={box.w} height={box.h} rx={node.role === "step" ? 6 : 20} />
                  )}
                  <text x={x + box.w / 2} y={y + box.h / 2}>
                    {labels[i]?.map((line, j, lines) => (
                      <tspan
                        key={j === 0 ? "first" : "second"}
                        x={x + box.w / 2}
                        dy={j ? "1.16em" : lines.length === 2 ? "-0.22em" : "0.35em"}
                        textLength={line.length > 10 ? 90 : undefined}
                        lengthAdjust="spacingAndGlyphs"
                      >
                        {line}
                      </tspan>
                    ))}
                  </text>
                </>
              ) : (
                <>
                  {node.role === "decision" ? (
                    <path d={`M${x + 12} ${y - 3} l15 15 -15 15 -15 -15Z`} />
                  ) : (
                    <rect x={x} y={y} width={24} height={24} rx={node.role === "step" ? 4 : 12} />
                  )}
                  {node.role === "end" && <circle cx={x + 12} cy={y + 12} r={9} />}
                  <text x={x + 12} y={y + 12} dy="0.35em">
                    {i + 1}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
