import type { BlockViewPart, DiagramNode, DiagramPoint } from "@talos/ui/blocks/spec";
import Konva from "konva";
import { useEffect, useRef } from "react";
import { useDarkTheme } from "@/lib/grow";

const HEIGHT = 240;
const NODE_HEIGHT = 36;
const MARGIN = 8;

export default function DiagramDrawing({
  part,
  onMove,
  selected,
}: {
  part: Extract<BlockViewPart, { kind: "diagram" }>;
  onMove: (node: DiagramNode, point: DiagramPoint) => void;
  selected: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const dark = useDarkTheme();
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let stage: Konva.Stage | undefined;
    const draw = () => {
      const width = container.clientWidth;
      if (width < 80) return;
      stage?.destroy();
      const theme = getComputedStyle(container);
      const ink = theme.getPropertyValue("--ink").trim() || (dark ? "#fff" : "#111");
      const raised = theme.getPropertyValue("--raised").trim();
      const accent = theme.getPropertyValue("--block-accent-ink").trim() || ink;
      const line = theme.getPropertyValue("--line").trim();
      const nodeWidth = Math.min(108, Math.floor(width / 2.4));
      const spanX = width - nodeWidth - MARGIN * 2;
      const spanY = HEIGHT - NODE_HEIGHT - MARGIN * 2;
      const clamp = (x: number, span: number) => Math.min(MARGIN + span, Math.max(MARGIN, x));
      stage = new Konva.Stage({ container, width, height: HEIGHT });
      const layer = new Konva.Layer();
      stage.add(layer);
      const links = part.edges.map((edge) => ({
        edge,
        arrow: new Konva.Arrow({ fill: accent, stroke: accent, strokeWidth: 1.5, listening: false }),
      }));
      for (const { arrow } of links) layer.add(arrow);

      const groups = new Map<string, Konva.Group>();
      const connect = () => {
        for (const { edge, arrow } of links) {
          const from = groups.get(edge.from);
          const to = groups.get(edge.to);
          if (!from || !to) continue;
          const dx = to.x() - from.x();
          const dy = to.y() - from.y();
          const scale = Math.max(1, Math.abs(dx) / (nodeWidth / 2), Math.abs(dy) / (NODE_HEIGHT / 2));
          const cx = nodeWidth / 2;
          const cy = NODE_HEIGHT / 2;
          arrow.points([
            from.x() + cx + dx / scale,
            from.y() + cy + dy / scale,
            to.x() + cx - dx / scale,
            to.y() + cy - dy / scale,
          ]);
        }
      };
      for (const node of part.nodes) {
        const group = new Konva.Group({
          x: MARGIN + (node.x / 100) * spanX,
          y: MARGIN + (node.y / 100) * spanY,
          draggable: true,
          dragBoundFunc: ({ x, y }) => ({ x: clamp(x, spanX), y: clamp(y, spanY) }),
        });
        group.add(
          new Konva.Rect({
            width: nodeWidth,
            height: NODE_HEIGHT,
            cornerRadius: 8,
            fill: raised,
            stroke: node.id === selected ? accent : line,
            strokeWidth: node.id === selected ? 2 : 1,
          }),
          new Konva.Text({
            width: nodeWidth,
            height: NODE_HEIGHT,
            text: node.label,
            fill: ink,
            padding: MARGIN,
            align: "center",
            verticalAlign: "middle",
            fontFamily: theme.fontFamily,
            fontSize: 12,
            wrap: "none",
            ellipsis: true,
            listening: false,
          }),
        );
        group.on("dragmove", connect);
        group.on("dragend", () =>
          onMove(node, {
            x: ((group.x() - MARGIN) / spanX) * 100,
            y: ((group.y() - MARGIN) / spanY) * 100,
          }),
        );
        layer.add(group);
        groups.set(node.id, group);
      }
      connect();
    };
    draw();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(draw) : null;
    observer?.observe(container);
    return () => {
      observer?.disconnect();
      stage?.destroy();
    };
  }, [part, selected, onMove, dark]);
  return <div ref={host} className="block-diagram__drawing" aria-hidden="true" />;
}
