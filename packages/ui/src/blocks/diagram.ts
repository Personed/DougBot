export interface DiagramPoint {
  x: number;
  y: number;
}

export interface DiagramNode extends DiagramPoint {
  id: string;
  label: string;
  detail?: string;
}

export interface DiagramEdge {
  from: string;
  to: string;
}

export interface DiagramSpec {
  name: string;
  label: string;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const coordinate = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
const point = (v: unknown): v is DiagramPoint => object(v) && coordinate(v.x) && coordinate(v.y);

const identifier = (value: unknown, pattern: RegExp, at: string, invalid: (why: string) => never): string => {
  if (typeof value !== "string" || !pattern.test(value)) return invalid(`${at}: invalid name`);
  return value;
};

const text = (value: unknown, limit: number, at: string, invalid: (why: string) => never): string => {
  if (typeof value !== "string" || !value.trim() || value.length > limit)
    return invalid(`${at}: expected text up to ${limit} characters`);
  return value;
};

export function parseDiagram(raw: Record<string, unknown>, at: string, invalid: (why: string) => never): DiagramSpec {
  const name = identifier(raw.name, /^[a-z][a-z0-9_]{0,19}$/, `${at}.name`, invalid);
  const label = text(raw.label, 120, `${at}.label`, invalid);
  if (!Array.isArray(raw.nodes) || raw.nodes.length < 1 || raw.nodes.length > 12)
    return invalid(`${at}.nodes: expected 1 to 12 nodes`);
  const ids = new Set<string>();
  const nodes = raw.nodes.map((v: unknown, i): DiagramNode => {
    const path = `${at}.nodes[${i}]`;
    if (!object(v) || !coordinate(v.x) || !coordinate(v.y))
      return invalid(`${path}: x and y must be between 0 and 100`);
    const id = identifier(v.id, /^[a-z][a-z0-9_-]{0,29}$/, `${path}.id`, invalid);
    if (ids.has(id)) return invalid(`${path}.id: duplicate node`);
    ids.add(id);
    return {
      id,
      x: v.x,
      y: v.y,
      label: text(v.label, 80, `${path}.label`, invalid),
      ...(v.detail === undefined ? {} : { detail: text(v.detail, 240, `${path}.detail`, invalid) }),
    };
  });
  const seen = new Set<string>();
  const edges = raw.edges ?? [];
  if (!Array.isArray(edges) || edges.length > 24) return invalid(`${at}.edges: expected up to 24 edges`);
  return {
    name,
    label,
    nodes,
    edges: edges.map((v: unknown, i): DiagramEdge => {
      const path = `${at}.edges[${i}]`;
      if (
        !object(v) ||
        typeof v.from !== "string" ||
        typeof v.to !== "string" ||
        v.from === v.to ||
        !ids.has(v.from) ||
        !ids.has(v.to)
      )
        return invalid(`${path}: expected two distinct node ids`);
      const edge = `${v.from}:${v.to}`;
      if (seen.has(edge)) return invalid(`${path}: duplicate edge`);
      seen.add(edge);
      return { from: v.from, to: v.to };
    }),
  };
}

// Each node is saved independently, so people moving different nodes don't replace each other's changes.
export const diagramNodeKey = (name: string, node: string) => `diagram_${name}-${node}`;

export function diagramNodes(diagram: DiagramSpec, state: Record<string, unknown>): DiagramNode[] {
  return diagram.nodes.map((node) => {
    const key = diagramNodeKey(diagram.name, node.id);
    const saved = Object.hasOwn(state, key) ? state[key] : undefined;
    return point(saved) ? { ...node, x: saved.x, y: saved.y } : node;
  });
}
