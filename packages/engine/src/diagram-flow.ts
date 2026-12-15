import { z } from "zod";
import { ValidationError } from "./errors";

export const FlowOrder = z.strictObject({
  orderId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  sku: z.string().regex(/^[a-zA-Z0-9_]{1,32}$/),
  quantity: z.number().int().min(1).max(100_000),
});

export const FLOW_LIMITS = { nodes: 12, edges: 24, syntheticItems: 16, cost: 24 } as const;

type Step =
  | { op: "order_received" }
  | { op: "read_stock" }
  | { op: "stock_at_least"; minimum: number }
  | { op: "draft_reply" }
  | { op: "finish" };

type Edge = { from: string; to: string; branch?: boolean };
type Node = { id: string } & Step;
type Plan = { nodes: Node[]; edges: Edge[]; start: string };

export function diagramFlowReview(raw: unknown) {
  const { nodes, edges } = planOf(raw);
  return nodes.map((node) => ({
    ...node,
    outputs: edges.filter(({ from }) => from === node.id).map(({ to, branch }) => ({ to, branch })),
  }));
}

const legacyOperation: Record<Step["op"], string> = {
  order_received: "Receber pedido / Receive order",
  read_stock: "Ler estoque / Read stock",
  stock_at_least: "Comparar estoque / Compare stock",
  draft_reply: "Preparar rascunho interno / Record internal draft",
  finish: "Finalizar / Finish",
};

export function legacyDiagramFlowReview(steps: ReturnType<typeof diagramFlowReview>) {
  return steps.map(({ id, op, outputs, ...step }) => {
    const destinations = outputs.map(
      ({ to, branch }) => `${branch === undefined ? "" : branch ? "Sim/Yes → " : "Não/No → "}${to}`,
    );
    return `${id}: ${legacyOperation[op]}${"minimum" in step ? ` ≥ ${step.minimum}` : ""}${destinations.length ? ` (${destinations.join("; ")})` : ""}`;
  });
}

const idPattern = /^[a-z][a-z0-9_]{0,23}$/;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);
const quantity = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100_000;

function invalid(reason: string, node?: string): never {
  throw new ValidationError(reason, "diagram.flow_invalid", node ? { node } : undefined);
}

function planOf(raw: unknown): Plan {
  if (
    !object(raw) ||
    !Array.isArray(raw.nodes) ||
    !Array.isArray(raw.edges) ||
    raw.nodes.length < 1 ||
    raw.nodes.length > FLOW_LIMITS.nodes ||
    raw.edges.length > FLOW_LIMITS.edges
  ) {
    return invalid("Invalid flow size");
  }
  const nodes: Node[] = [];
  const ids = new Set<string>();
  for (const value of raw.nodes as unknown[]) {
    if (!object(value) || !id(value.id)) return invalid("Invalid node identifier");
    if (ids.has(value.id)) return invalid("Duplicate node", value.id);
    ids.add(value.id);
    switch (value.op) {
      case "stock_at_least":
        if (!quantity(value.minimum) || value.minimum === 0) return invalid("Set a positive stock threshold", value.id);
        nodes.push({ id: value.id, op: value.op, minimum: value.minimum });
        break;
      case "order_received":
      case "read_stock":
      case "draft_reply":
      case "finish":
        nodes.push({ id: value.id, op: value.op });
        break;
      default:
        return invalid("Unknown operation", value.id);
    }
  }
  const starts = nodes.filter(({ op }) => op === "order_received");
  const start = starts[0]?.id;
  if (!start || starts.length !== 1) return invalid("Use exactly one order trigger", starts[1]?.id);
  const edges: Edge[] = [];
  for (const value of raw.edges as unknown[]) {
    if (!object(value) || !id(value.from) || !id(value.to)) return invalid("Invalid connection");
    if (!ids.has(value.from) || !ids.has(value.to)) return invalid("Connection names an unknown node", value.from);
    if (value.to === start) return invalid("The trigger cannot have an incoming connection", start);
    if (value.branch !== undefined && typeof value.branch !== "boolean") {
      return invalid("Condition outputs must be true or false", value.from);
    }
    edges.push({ from: value.from, to: value.to, branch: value.branch });
  }
  const outgoing = (node: string) => edges.filter(({ from }) => from === node);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    const next = outgoing(node.id);
    if (node.op === "stock_at_least") {
      if (
        next.length !== 2 ||
        !next.some(({ branch }) => branch === true) ||
        !next.some(({ branch }) => branch === false)
      ) {
        return invalid("Connect both results of the condition", node.id);
      }
    } else if (next.length !== (node.op === "finish" ? 0 : 1) || next.some(({ branch }) => branch !== undefined)) {
      return invalid("Only conditions can branch and only finish can stop", node.id);
    }
  }
  const done = new Set<string>();
  const active = new Set<string>();
  const topology = (node: string) => {
    if (active.has(node)) return invalid("Executable flows cannot contain cycles", node);
    if (done.has(node)) return;
    active.add(node);
    for (const edge of outgoing(node)) topology(edge.to);
    active.delete(node);
    done.add(node);
  };
  topology(start);
  const unreachable = nodes.find(({ id }) => !done.has(id));
  if (unreachable) return invalid("Node is not reachable from the trigger", unreachable.id);
  const visited = new Set<string>();
  const data = (node: string, hasStock: boolean) => {
    const key = `${node}:${hasStock}`;
    if (visited.has(key)) return;
    visited.add(key);
    const op = byId.get(node)?.op;
    if (!hasStock && (op === "stock_at_least" || op === "draft_reply")) {
      return invalid("Read stock before using it", node);
    }
    for (const edge of outgoing(node)) data(edge.to, hasStock || op === "read_stock");
  };
  data(start, false);
  return { nodes, edges, start };
}

export function simulateDiagramFlow(rawPlan: unknown, rawInput: unknown) {
  const plan = planOf(rawPlan);
  if (
    !object(rawInput) ||
    typeof rawInput.sku !== "string" ||
    !/^[a-z0-9_]{1,32}$/i.test(rawInput.sku) ||
    !quantity(rawInput.quantity) ||
    rawInput.quantity === 0 ||
    !object(rawInput.stock)
  ) {
    return invalid("Provide a synthetic SKU, order quantity and stock");
  }
  const quoted = Object.entries(rawInput.stock);
  if (
    quoted.length > FLOW_LIMITS.syntheticItems ||
    quoted.some(([key, value]) => !/^[a-z0-9_]{1,32}$/i.test(key) || !quantity(value))
  ) {
    return invalid("Invalid synthetic stock");
  }
  const stockFixture = new Map(quoted as [string, number][]);
  const input = { sku: rawInput.sku, quantity: rawInput.quantity };
  const result = execute(plan, input, stockFixture);
  return { mode: "simulation" as const, input, ...result, decisions: result.drafts.length ? ["review_draft"] : [] };
}

export function executeDiagramFlow(rawPlan: unknown, rawOrder: unknown, stock: ReadonlyMap<string, number>) {
  const order = FlowOrder.parse(rawOrder);
  return execute(planOf(rawPlan), order, stock);
}

function execute(plan: Plan, input: { sku: string; quantity: number }, stock: ReadonlyMap<string, number>) {
  const nodes = new Map(plan.nodes.map((node) => [node.id, node]));
  let next: string | undefined = plan.start;
  let available = 0;
  let cost = 0;
  const steps: { node: string; operation: Step["op"]; cost: number; branch?: boolean }[] = [];
  const drafts: { sku: string; requested: number; available: number }[] = [];
  while (next) {
    const node = nodes.get(next);
    if (!node) return invalid("Unknown operation");
    const units = node.op === "read_stock" ? 2 : 1;
    cost += units;
    if (steps.length >= FLOW_LIMITS.nodes || cost > FLOW_LIMITS.cost)
      return invalid("Simulation budget exceeded", node.id);
    if (node.op === "read_stock") available = stock.get(input.sku) ?? 0;
    const branch = node.op === "stock_at_least" ? available >= node.minimum : undefined;
    if (node.op === "draft_reply") drafts.push({ sku: input.sku, requested: input.quantity, available });
    steps.push({ node: node.id, operation: node.op, cost: units, ...(branch !== undefined ? { branch } : {}) });
    next = plan.edges.find((edge) => edge.from === node.id && edge.branch === branch)?.to;
  }
  return { steps, drafts, cost };
}
