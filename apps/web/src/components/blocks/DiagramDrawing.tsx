import { arrowPath, routeArrow } from "@talos/live/canvas";
import type { BlockViewPart } from "@talos/ui/blocks/spec";
import { type PointerEvent, useId, useRef, useState } from "react";
import "./diagram.css";

type Diagram = Extract<BlockViewPart, { kind: "diagram" }>["diagram"];
type Node = Diagram["nodes"][number];
const clamp = (n: number) => Math.max(0, Math.min(100, n));
const scaleX = 3;
const scaleY = 1.5;

export default function DiagramDrawing({
  diagram,
  onMove,
}: {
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
  const boxes = diagram.nodes.map((node) => {
    const { x, y } = position?.id === node.id ? position : node;
    return { x: 24 + x * scaleX - 12, y: 24 + y * scaleY - 12, w: 24, h: 24 };
  });
  const positions = new Map(diagram.nodes.map((node, i) => [node.id, boxes[i]]));
  const parallels = new Map<string, number>();
  return (
    <div className="spec-diagram-drawing" aria-hidden="true">
      <svg ref={svg} viewBox="0 0 348 198" role="presentation">
        <defs>
          <marker id={arrow} markerWidth="8" markerHeight="8" refX="8" refY="4" orient="auto">
            <path d="M0 0L8 4L0 8Z" fill="currentColor" />
          </marker>
        </defs>
        {diagram.edges.map(({ id, from, to }, i) => {
          const a = positions.get(from);
          const b = positions.get(to);
          if (!a || !b) return null;
          const pair = `${from}:${to}`;
          const parallel = parallels.get(pair) ?? 0;
          parallels.set(pair, parallel + 1);
          const loop = a.x === b.x && a.y === b.y;
          const route = routeArrow(arrowPath(a, b), "curve");
          const d = loop
            ? `M${a.x + 8} ${a.y} c-16 -22 24 -22 16 0`
            : parallel > 0
              ? routeArrow(arrowPath(a, b), "elbow").d
              : route.d;
          const x = loop ? a.x + 14 : route.mid.x;
          const y = loop ? a.y - 10 : route.mid.y;
          return (
            <g key={id}>
              <path className="spec-diagram-drawing__edge" d={d} markerEnd={`url(#${arrow})`} />
              <text className="spec-diagram-drawing__edge-label" x={x} y={y} dy="-0.2em">
                {i + 1}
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
              {node.role === "decision" ? (
                <path d={`M${x + 12} ${y - 3} l15 15 -15 15 -15 -15Z`} />
              ) : (
                <rect x={x} y={y} width={24} height={24} rx={node.role === "step" ? 4 : 12} />
              )}
              {node.role === "end" && <circle cx={x + 12} cy={y + 12} r={9} />}
              <text x={x + 12} y={y + 12} dy="0.35em">
                {i + 1}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
