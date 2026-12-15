import { expect, test } from "bun:test";
import { diagramFlowReview, executeDiagramFlow, simulateDiagramFlow } from "../src/diagram-flow";

const plan = {
  nodes: [
    { id: "order", op: "order_received" },
    { id: "stock", op: "read_stock" },
    { id: "check", op: "stock_at_least", minimum: 3 },
    { id: "draft", op: "draft_reply" },
    { id: "stop", op: "finish" },
  ],
  edges: [
    { from: "order", to: "stock" },
    { from: "stock", to: "check" },
    { from: "check", to: "draft", branch: true },
    { from: "check", to: "stop", branch: false },
    { from: "draft", to: "stop" },
  ],
};

test("synthetic stock selects the branch and produces a draft summary without an effect adapter", () => {
  expect(diagramFlowReview(plan)).toContainEqual({
    id: "check",
    op: "stock_at_least",
    minimum: 3,
    outputs: [
      { to: "draft", branch: true },
      { to: "stop", branch: false },
    ],
  });
  const input = { sku: "test", quantity: 3, stock: { test: 5 } };
  const available = simulateDiagramFlow(plan, input);
  expect(simulateDiagramFlow(plan, input)).toEqual(available);
  expect(available).toMatchObject({
    mode: "simulation",
    input: { sku: "test", quantity: 3 },
    drafts: [{ sku: "test", requested: 3, available: 5 }],
    decisions: ["review_draft"],
    cost: 6,
  });
  expect(available.steps).toContainEqual({ node: "check", operation: "stock_at_least", branch: true, cost: 1 });
  const unavailable = simulateDiagramFlow(plan, { ...input, stock: {} });
  expect(unavailable).toMatchObject({ drafts: [], decisions: [], cost: 5 });
  expect(unavailable.steps).toContainEqual({ node: "check", operation: "stock_at_least", branch: false, cost: 1 });
});

test("rejects missing branches, reachable cycles, unknown operations and large synthetic input", () => {
  const input = { sku: "test", quantity: 3, stock: {} };
  expect(() =>
    simulateDiagramFlow({ ...plan, edges: plan.edges.filter(({ branch }) => branch !== false) }, input),
  ).toThrow("Connect both results of the condition");
  expect(() =>
    simulateDiagramFlow(
      { ...plan, edges: plan.edges.map((edge) => (edge.from === "draft" ? { ...edge, to: "stock" } : edge)) },
      input,
    ),
  ).toThrow("Executable flows cannot contain cycles");
  expect(() =>
    simulateDiagramFlow(
      { ...plan, nodes: plan.nodes.map((node) => (node.id === "draft" ? { ...node, op: "send_reply" } : node)) },
      input,
    ),
  ).toThrow("Unknown operation");
  expect(() => simulateDiagramFlow(plan, { ...input, quantity: 100_001 })).toThrow("synthetic SKU");
});

test("a stock read failing after a draft does not return a partial result", () => {
  const fault = new Error("Stock read failed");
  let reads = 0;
  class FailingStock extends Map<string, number> {
    override get(sku: string) {
      if (++reads === 2) throw fault;
      return super.get(sku);
    }
  }
  const graph = {
    nodes: [...plan.nodes, { id: "second_read", op: "read_stock" }],
    edges: [
      ...plan.edges.filter(({ from }) => from !== "draft"),
      { from: "draft", to: "second_read" },
      { from: "second_read", to: "stop" },
    ],
  };
  const order = { orderId: "one", sku: "test", quantity: 3 };
  const stock = new Map([["test", 5]]);
  expect(executeDiagramFlow(graph, order, stock).drafts).toEqual([{ sku: "test", requested: 3, available: 5 }]);
  expect(() => executeDiagramFlow(graph, order, new FailingStock(stock))).toThrow(fault);
  expect(reads).toBe(2);
});
