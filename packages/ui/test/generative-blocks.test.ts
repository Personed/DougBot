import { expect, test } from "bun:test";
import { blockPartAt, compileBlock, diagramNodeKey, parseBlockSpec, viewBlock } from "../src/blocks/spec";

const diagram = {
  type: "diagram",
  name: "flow",
  label: "Campanha",
  nodes: [
    { id: "brief", label: "Briefing", x: 10, y: 40 },
    { id: "review", label: "Revisão", x: 80, y: 40 },
  ],
  edges: [{ from: "brief", to: "review" }],
};

const words = { locale: "pt-BR", thousand: "mil" };

test("finds the visible nested part by its stable path and restores each node independently", () => {
  const spec = compileBlock(
    parseBlockSpec({
      parts: [{ type: "card", label: "Plano", parts: [{ type: "text", text: "Oculto", when: "false" }, diagram] }],
    }),
  );
  const part = blockPartAt(
    viewBlock(
      spec,
      {
        [diagramNodeKey("flow", "brief")]: { x: 20, y: 50 },
        [diagramNodeKey("flow", "review")]: { x: -10, y: 50 },
      },
      words,
    ).parts,
    "parts.0.1",
  );
  expect(part?.kind).toBe("diagram");
  if (part?.kind === "diagram") {
    expect(part.nodes[0]).toMatchObject({ x: 20, y: 50 });
    expect(part.nodes[1]).toMatchObject({ x: 80, y: 40 });
  }
});

test("rejects bad coordinates, duplicate diagrams and edges to unknown nodes", () => {
  expect(() => parseBlockSpec({ parts: [{ ...diagram, nodes: [{ ...diagram.nodes[0], x: Infinity }] }] })).toThrow(
    "x and y",
  );
  expect(() => parseBlockSpec({ parts: [diagram, diagram] })).toThrow("duplicate diagram");
  expect(() => parseBlockSpec({ parts: [{ ...diagram, edges: [{ from: "brief", to: "other" }] }] })).toThrow(
    "distinct",
  );
  expect(() => parseBlockSpec({ parts: [{ ...diagram, edges: [...diagram.edges, ...diagram.edges] }] })).toThrow(
    "duplicate edge",
  );
});

test("the WhatsApp studio card returns an edited draft to the agent for review", () => {
  const spec = compileBlock(
    parseBlockSpec({
      parts: [
        { type: "channel_draft", name: "draft", channel: "whatsapp", text: "Olá" },
        { type: "channel_draft", channel: "email", text: "Olá" },
      ],
    }),
  );
  const { parts } = viewBlock(spec, { draft: { text: "Olá de novo" } }, words);
  expect(parts[0]).toMatchObject({
    text: "Olá de novo",
    approveLabel: "Devolver ao agente",
    approveSay: "Use este rascunho para revisão, sem enviar: Olá de novo",
  });
  expect(parts[1]).toMatchObject({ approveLabel: "Aprovar e enviar agora" });
});
