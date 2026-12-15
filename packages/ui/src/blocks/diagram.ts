export const DIAGRAM_LIMITS = { nodes: 12, edges: 24, bytes: 12_000, partsBytes: 24_000 } as const;
const ROLES = ["step", "start", "decision", "end"] as const;

export interface DiagramNode {
  id: string;
  label: string;
  role: (typeof ROLES)[number];
  x: number;
  y: number;
}

export interface DiagramEdge {
  id: string;
  from: string;
  to: string;
  label: string;
}

export interface DiagramSpec {
  name: string;
  label: string;
  description: string;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

export interface DiagramReading {
  nodes: { id: string; text: string }[];
  edges: { id: string; text: string }[];
}

export const DIAGRAM_STATE_PREFIX = "_diagram_";
export const diagramNodeKey = (diagram: string, node: string) => `${DIAGRAM_STATE_PREFIX}${diagram}-${node}`;
export const diagramCanvasKey = (diagram: string) => `${DIAGRAM_STATE_PREFIX}${diagram}--canvas`;

export type DiagramNodeEdit = { x: number; y: number; label: string; removed: boolean; rev: number };

export function diagramNodeEdit(value: unknown): DiagramNodeEdit | null {
  if (!record(value) || !coord(value.x) || !coord(value.y) || typeof value.removed !== "boolean") return null;
  if (typeof value.label !== "string" || !value.label.trim() || value.label.length > 80) return null;
  if (typeof value.rev !== "number" || !Number.isSafeInteger(value.rev) || value.rev < 1) return null;
  return { x: value.x, y: value.y, label: value.label.trim(), removed: value.removed, rev: value.rev };
}

export function currentDiagram(diagram: DiagramSpec, state: Record<string, unknown>) {
  const nodes = diagram.nodes.flatMap((node) => {
    const edit = diagramNodeEdit(state[diagramNodeKey(diagram.name, node.id)]);
    return edit?.removed
      ? []
      : [
          {
            ...node,
            label: edit?.label ?? node.label,
            x: edit?.x ?? node.x,
            y: edit?.y ?? node.y,
            rev: edit?.rev ?? 0,
          },
        ];
  });
  const ids = new Set(nodes.map(({ id }) => id));
  const added = state[diagramEdgesKey(diagram.name)];
  const edges = Array.isArray(added) && added.every(isDiagramEdge) ? added : diagram.edges;
  return { ...diagram, nodes, edges: edges.filter(({ from, to }) => ids.has(from) && ids.has(to)) };
}

export const diagramEdgesKey = (diagram: string) => `${DIAGRAM_STATE_PREFIX}${diagram}--edges`;

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const identifier = /^[a-z][a-z0-9_]{0,23}$/;
const isDiagramEdge = (value: unknown): value is DiagramEdge =>
  record(value) &&
  typeof value.id === "string" &&
  identifier.test(value.id) &&
  typeof value.from === "string" &&
  identifier.test(value.from) &&
  typeof value.to === "string" &&
  identifier.test(value.to) &&
  typeof value.label === "string" &&
  !!value.label.trim() &&
  value.label.length <= 80;
const coord = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;

export function parseDiagram(raw: Record<string, unknown>, at: string, invalid: (why: string) => never): DiagramSpec {
  const text = (value: unknown, path: string, limit: number) =>
    typeof value === "string" && value.trim() && value.length <= limit
      ? value.trim()
      : invalid(`${path}: expected text up to ${limit} characters`);
  const id = (value: unknown, path: string) =>
    typeof value === "string" && identifier.test(value) ? value : invalid(`${path}: expected a diagram identifier`);
  const unique = (value: string, ids: Set<string>, path: string) => {
    if (ids.has(value)) invalid(`${path}: duplicate identifier`);
    ids.add(value);
    return value;
  };
  if (!Array.isArray(raw.nodes) || raw.nodes.length < 1 || raw.nodes.length > DIAGRAM_LIMITS.nodes)
    return invalid(
      `${at}.nodes: expected 1 to 12 nodes; use a canvas or a complete textual description for larger graphs`,
    );
  if (!Array.isArray(raw.edges) || raw.edges.length > DIAGRAM_LIMITS.edges)
    return invalid(
      `${at}.edges: expected up to 24 connections; use a canvas or a complete textual description for larger graphs`,
    );

  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  const nodes = Array.from(raw.nodes, (value: unknown, i): DiagramNode => {
    const path = `${at}.nodes[${i}]`;
    if (!record(value) || !coord(value.x) || !coord(value.y))
      return invalid(`${path}: x and y must be between 0 and 100`);
    const role = ROLES.find((item) => item === value.role);
    if (!role) return invalid(`${path}.role: expected step, start, decision or end`);
    return {
      id: unique(id(value.id, `${path}.id`), nodeIds, `${path}.id`),
      label: text(value.label, `${path}.label`, 80),
      role,
      x: value.x,
      y: value.y,
    };
  });
  const edges = Array.from(raw.edges, (value: unknown, i): DiagramEdge => {
    const path = `${at}.edges[${i}]`;
    if (!record(value)) return invalid(`${path}: expected a connection`);
    const from = id(value.from, `${path}.from`);
    const to = id(value.to, `${path}.to`);
    if (!nodeIds.has(from) || !nodeIds.has(to))
      return invalid(`${path}: source and destination must name existing nodes`);
    return {
      id: unique(id(value.id, `${path}.id`), edgeIds, `${path}.id`),
      from,
      to,
      label: text(value.label, `${path}.label`, 80),
    };
  });
  const diagram = {
    name: id(raw.name, `${at}.name`),
    label: text(raw.label, `${at}.label`, 120),
    description: text(raw.description, `${at}.description`, 1200),
    nodes,
    edges,
  };
  if (diagramBytes(diagram) > DIAGRAM_LIMITS.bytes) return invalid(`${at}: diagram is too large`);
  return diagram;
}

export function diagramBytes(diagram: DiagramSpec): number {
  return new TextEncoder().encode(JSON.stringify(diagram)).length;
}

export function diagramReading(diagram: DiagramSpec, locale = "pt-BR"): DiagramReading {
  const pt = locale.startsWith("pt");
  const es = locale.startsWith("es");
  const roles = pt
    ? { step: "Etapa", start: "Início", decision: "Decisão", end: "Fim" }
    : es
      ? { step: "Paso", start: "Inicio", decision: "Decisión", end: "Fin" }
      : { step: "Step", start: "Start", decision: "Decision", end: "End" };
  const nodeLabel = new Map(diagram.nodes.map((node, i) => [node.id, `${i + 1}. ${node.label}`]));
  return {
    nodes: diagram.nodes.map(({ id, role }) => ({ id, text: `${nodeLabel.get(id)} (${roles[role]})` })),
    edges: diagram.edges.map(({ id, from, to, label }) => ({
      id,
      text: `${nodeLabel.get(from)} ${pt ? "para" : es ? "a" : "to"} ${nodeLabel.get(to)}: ${label}`,
    })),
  };
}
