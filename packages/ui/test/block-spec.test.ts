import { describe, expect, test } from "bun:test";
import { createBudget, EXPR_LIMITS, evalExpr, namesIn, parseExpr, type Value } from "../src/blocks/expr";
import {
  type BlockSpec,
  BlockSpecError,
  blockSpecText,
  compileBlock,
  copyStudioWords,
  dryRunBlock,
  formatBlockValue,
  inputValue,
  instagramCaptionFold,
  parseBlockSpec,
  specActs,
  viewBlock,
} from "../src/blocks/spec";
import { blockWidgetAt } from "../src/widgets/spec";

const run = (src: string, values: Record<string, Value> = {}) =>
  evalExpr(parseExpr(src), (n) => (Object.hasOwn(values, n) ? values[n] : undefined));

const words = { locale: "pt-BR", thousand: "mil" };

describe("illustrative diagrams", () => {
  const nodes = [
    { id: "start", role: "start", label: "Solicitação", x: 0, y: 100 },
    { id: "check", role: "decision", label: "Há estoque?", x: 50, y: 30 },
  ];
  const edges = [
    { id: "stock", from: "start", to: "check", label: "Conferir" },
    { id: "restart", from: "check", to: "start", label: "Tentar novamente" },
  ];
  const flow = { type: "diagram", name: "pedido", label: "Pedido", description: "Decida se há estoque.", nodes, edges };
  const parse = (part: Record<string, unknown>) => parseBlockSpec({ parts: [part] });

  test("projects the same ordered reading for chat, search and agent history, preserving the cycle", () => {
    const spec = parse(flow);
    const part = viewBlock(compileBlock(spec), {}, words).parts[0];
    if (part?.kind !== "diagram") throw new Error("expected diagram");
    expect(part.reading.nodes.map((item) => item.text)).toEqual([
      "1. Solicitação (Início)",
      "2. Há estoque? (Decisão)",
    ]);
    expect(part.reading.edges.map((item) => item.text)).toEqual([
      "1. Solicitação para 2. Há estoque?: Conferir",
      "2. Há estoque? para 1. Solicitação: Tentar novamente",
    ]);
    expect(blockSpecText(spec).split("\n")).toEqual([
      flow.label,
      flow.description,
      ...part.reading.nodes.map((item) => item.text),
      ...part.reading.edges.map((item) => item.text),
    ]);
    expect(specActs(spec)).toEqual([]);
    expect(parse({ ...flow, nodes: nodes.slice(0, 1), edges: [] }).parts).toHaveLength(1);
  });

  test("refuses invalid identifiers, extremes, coordinates and labels", () => {
    expect(() => parse({ ...flow, nodes: [] })).toThrow("1 to 12");
    expect(() => parse({ ...flow, nodes: [nodes[0], nodes[0]] })).toThrow("duplicate identifier");
    expect(() => parse({ ...flow, edges: [edges[0], edges[0]] })).toThrow("duplicate identifier");
    expect(() => parse({ ...flow, edges: [{ ...edges[0], to: "missing" }] })).toThrow("existing nodes");
    expect(() => parse({ ...flow, nodes: [{ ...nodes[0], label: "á".repeat(81) }, nodes[1]] })).toThrow(
      "80 characters",
    );
    expect(() => parse({ ...flow, nodes: [{ ...nodes[0], role: "send" }, nodes[1]] })).toThrow(".role");
    for (const x of [-1, 101, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => parse({ ...flow, nodes: [{ ...nodes[0], x }, nodes[1]] })).toThrow("between 0 and 100");
  });

  test("accepts exactly 12 nodes and 24 edges, but rejects graphs above the element and UTF-8 budgets", () => {
    const manyNodes = Array.from({ length: 12 }, (_, i) => ({ ...nodes[0], id: `n${i}` }));
    const manyEdges = Array.from({ length: 24 }, (_, i) => ({ ...edges[0], id: `e${i}`, from: "n0", to: "n1" }));
    expect(parse({ ...flow, nodes: manyNodes, edges: manyEdges }).parts).toHaveLength(1);
    expect(() => parse({ ...flow, nodes: [...manyNodes, { ...nodes[0] }], edges: manyEdges })).toThrow("1 to 12");
    expect(() => parse({ ...flow, nodes: manyNodes, edges: [...manyEdges, { ...edges[0] }] })).toThrow(
      "24 connections",
    );
    expect(() =>
      parse({
        ...flow,
        description: "語".repeat(1200),
        nodes: manyNodes.map((node) => ({ ...node, label: "語".repeat(80) })),
        edges: manyEdges.map((edge) => ({ ...edge, label: "語".repeat(80) })),
      }),
    ).toThrow("diagram is too large");
    expect(() => parseBlockSpec({ parts: [flow, flow] })).toThrow("duplicate diagram");
  });
});

test("widget sources resolve stable nested paths without clipping data or resolving hidden parts", () => {
  const compiled = compileBlock(
    parseBlockSpec({
      data: { shown: true },
      parts: [
        { type: "stat", label: "Oculto", value: 12, when: "!shown" },
        {
          type: "row",
          parts: [
            { type: "result", label: "Total", value: "'R$ 950,57'" },
            { type: "chart", label: "Gráfico", chart: "bar", unit: "R$", items: [{ label: "Cenário", value: 950.57 }] },
            { type: "chart", chart: "pie", items: [{ label: "Cenário", value: 20 }] },
            { type: "chart", chart: "bar", items: [{ label: "x".repeat(41), value: 950.57 }] },
          ],
        },
      ],
    }),
  );
  const { parts, errors } = viewBlock(compiled, {}, words);
  expect(errors).toEqual([]);
  expect(blockWidgetAt(parts, "parts.0")).toBeNull();
  expect(blockWidgetAt(parts, "parts.1.0")).toEqual({ title: "Total", spec: { kind: "text", items: ["R$ 950,57"] } });
  expect(blockWidgetAt(parts, "parts.1.1")).toEqual({
    title: "Gráfico",
    spec: { kind: "bars", labels: ["Cenário"], values: [950.57], unit: "R$" },
  });
  expect(blockWidgetAt(parts, "parts.1.2")).toBeNull();
  expect(blockWidgetAt(parts, "parts.1.3")).toBeNull();
  expect(blockWidgetAt(parts, "parts.1.4")).toBeNull();
});

describe("formulas (ADR 0113)", () => {
  test("arithmetic, power, comparisons and the ternary, as a spreadsheet reads them", () => {
    expect(run("(preco - 40) / preco * 100", { preco: 100 })).toBe(60);
    expect(run("2 ^ 3 ^ 2")).toBe(512);
    expect(run("-2 ^ 2")).toBe(-4);
    expect(run("10 ** 2")).toBe(100);
    expect(run("7 % 3")).toBe(1);
    expect(run("a > 5 ? 'alto' : 'baixo'", { a: 7 })).toBe("alto");
    expect(run("a == '12'", { a: 12 })).toBe(true);
    expect(run("'R$ ' + 12")).toBe("R$ 12");
    expect(run("!x && y || 'z'", { x: false, y: 0 })).toBe("z");
  });

  test("lists, records and the list functions with a step", () => {
    const items = [
      { nome: "A", preco: 10, qtd: 2 },
      { nome: "B", preco: 5, qtd: 4 },
    ];
    expect(run("sum(items, x => x.preco * x.qtd)", { items })).toBe(40);
    expect(run("map(range(3), m => {label: 'M' + (m + 1), value: m * 2})")).toEqual([
      { label: "M1", value: 0 },
      { label: "M2", value: 2 },
      { label: "M3", value: 4 },
    ]);
    expect(run("filter(items, x => x.preco > 6)[0].nome", { items })).toBe("A");
    expect(run("sort(items, x => x.preco)[0].nome", { items })).toBe("B");
    expect(run("map(items, (x, i) => i)", { items })).toEqual([0, 1]);
    expect(run("count(items, x => x.qtd > 1)", { items })).toBe(2);
    expect(run("round(2 / 3, 2)")).toBe(0.67);
    expect(run("max([3, 9, 4])")).toBe(9);
    expect(run("join(['a', 'b'], ' · ')")).toBe("a · b");
    expect(run("items.length", { items })).toBe(2);
  });

  test("names a formula reads, without the ones its own steps bring in", () => {
    expect([...namesIn(parseExpr("sum(items, x => x.v * taxa)"))].sort()).toEqual(["items", "taxa"]);
  });

  test("reaches nothing but the values handed to it", () => {
    const o = { a: 1 };
    expect(run("o.constructor", { o })).toBeNull();
    expect(run("o.__proto__", { o })).toBeNull();
    expect(run("o['toString']", { o })).toBeNull();
    expect(() => run("constructor")).toThrow('There is no value "constructor"');
    expect(() => parseExpr("eval('1')")).toThrow('There is no function "eval"');
    expect(() => parseExpr("o.f()")).toThrow("Only a function name can be called");
    expect(() => parseExpr("a = 1")).toThrow();
    expect(() => parseExpr("`x`")).toThrow();
  });

  test("an endless or huge computation stops with an error, never a hang", () => {
    expect(() => run("range(100000)")).toThrow("too long");
    expect(() => run("map(range(1000), a => map(range(1000), b => a * b))")).toThrow();
    const budget = createBudget();
    expect(() =>
      evalExpr(parseExpr("sum(range(1999), a => sum(range(1999), b => 1))"), () => undefined, budget),
    ).toThrow("computes too much");
    expect(() => parseExpr("(".repeat(EXPR_LIMITS.depth + 2))).toThrow();
    expect(() => parseExpr("1+".repeat(2000))).toThrow("too long");
  });

  test("a wrong formula says where", () => {
    expect(() => parseExpr("a +")).toThrow("ends too soon");
    expect(() => parseExpr("a b")).toThrow('Unexpected "b" at 3');
    expect(() => parseExpr("'aberto")).toThrow("never ends");
  });
});

const SIMULATOR: BlockSpec = {
  data: { custo: 40 },
  compute: { margem: "(preco - custo) / preco * 100", alerta: "margem < 50" },
  parts: [
    { type: "slider", name: "preco", label: "Preço", min: 50, max: 200, step: 10, value: 100, format: "brl" },
    { type: "stat", label: "Margem", value: "margem", format: "pct", tone: "alerta ? 'down' : 'up'" },
    { type: "note", text: "Margem baixa", when: "alerta" },
  ],
  send: { label: "Usar este preço", text: "Usar {preco:brl}." },
};

describe("a block's spec", () => {
  test("new specs cannot write server state, and old specs remain readable", () => {
    const parts = [{ type: "text" as const, text: "Olá" }];
    for (const name of ["_acted", "_pipeline"]) {
      const legacy = { parts, state: { [name]: {} } };
      expect(parseBlockSpec(legacy)).toEqual(legacy);
      for (const raw of [
        legacy,
        { parts, data: { [name]: 1 } },
        { parts, compute: { [name]: "1" } },
        { parts: [{ type: "switch", name, label: "Mudar" }] },
        { parts: [{ type: "card", name, value: "x" }] },
        { parts: [{ type: "actions", buttons: [{ label: "Mudar", set: { [name]: "1" } }] }] },
        { parts: [{ type: "actions", buttons: [{ label: "Sortear", draw: { name, options: ["A", "B"] } }] }] },
      ]) {
        expect(() => parseBlockSpec(raw, { reserveServerState: true })).toThrow(`"${name}" is the server's name`);
      }
    }
  });
  test("checks names and formulas up front, and says where something is wrong", () => {
    expect(parseBlockSpec(SIMULATOR)).toEqual(SIMULATOR);
    expect(parseBlockSpec(JSON.stringify(SIMULATOR))).toEqual(SIMULATOR);
    const wrong = (spec: unknown, message: string) => expect(() => parseBlockSpec(spec)).toThrow(message);
    wrong({ parts: [] }, "parts must be a list of parts");
    wrong({ parts: [{ type: "iframe" }] }, 'parts[0]: type "iframe" is not a part');
    wrong({ parts: [{ type: "stat", label: "X", value: "nada" }] }, 'parts[0].value: there is no value "nada"');
    wrong({ parts: [{ type: "text", text: "Oi {quem}" }] }, 'parts[0].text: there is no value "quem"');
    wrong(
      {
        parts: [
          { type: "slider", name: "a", label: "A", min: 0, max: 1 },
          { type: "switch", name: "a", label: "B" },
        ],
      },
      'the name "a" is used twice',
    );
    wrong(
      { compute: { b: "a + 1", a: "1" }, parts: [{ type: "text", text: "x" }] },
      'compute.b: there is no value "a"',
    );
    wrong({ parts: [{ type: "slider", name: "a", label: "A", min: 5, max: 1 }] }, "max must be more than min");
    wrong({ parts: [{ type: "actions", buttons: [{ label: "Nada" }] }] }, "needs set, draw, say, act or open");
    expect(() => parseBlockSpec({ parts: [{ type: "stat", label: "X", value: "a +" }] })).toThrow(BlockSpecError);
  });

  test("a value a button sets or a draw picks needs no declaring", () => {
    const spec = parseBlockSpec({
      parts: [
        { type: "result", label: "Sorteado", value: "nome" },
        { type: "actions", buttons: [{ label: "Sortear", draw: { name: "nome", options: ["Ana", "Bia"] } }] },
      ],
    });
    const view = viewBlock(compileBlock(spec), {}, words);
    expect(view.parts[0]).toMatchObject({ kind: "result", text: "–", name: "nome" });
    expect(view.parts[1]).toMatchObject({
      kind: "actions",
      buttons: [{ label: "Sortear", draw: { name: "nome", options: ["Ana", "Bia"] }, lead: true }],
    });
    expect(viewBlock(compileBlock(spec), { nome: "Bia" }, words).parts[0]).toMatchObject({ text: "Bia" });
  });

  test("drawn from everyone's state: inputs, results, hidden parts and the text to send", () => {
    const compiled = compileBlock(parseBlockSpec(SIMULATOR));
    const start = viewBlock(compiled, {}, words);
    expect(start.parts.map((p) => p.kind)).toEqual(["slider", "stats"]);
    expect(start.parts[0]).toMatchObject({ value: 100, shown: "R$ 100" });
    expect(start.parts[1]).toMatchObject({ items: [{ label: "Margem", text: "60%", tone: "up" }] });
    expect(start.send).toEqual({ label: "Usar este preço", text: "Usar R$ 100.", ready: true, hint: "" });
    expect(start.values.margem).toBe(60);

    const low = viewBlock(compiled, { preco: 70 }, words);
    expect(low.parts.map((p) => p.kind)).toEqual(["slider", "stats", "note"]);
    expect(low.parts[1]).toMatchObject({ items: [{ text: "42,9%", tone: "down" }] });
    // A value out of the slider's range is brought into it.
    expect(viewBlock(compiled, { preco: 999 }, words).parts[0]).toMatchObject({ value: 200 });
    expect(start.errors).toEqual([]);
  });

  test("charts, tables and cards that are choices", () => {
    const spec = parseBlockSpec({
      data: {
        lojas: [
          { nome: "Centro", venda: 120 },
          { nome: "Batel", venda: 80 },
        ],
      },
      parts: [
        { type: "choice", name: "plano", options: ["A", "B"] },
        { type: "chart", chart: "bar", label: "Vendas", data: "map(lojas, l => {label: l.nome, value: l.venda})" },
        {
          type: "table",
          columns: [
            { label: "Loja", key: "nome" },
            { label: "Venda", key: "venda", format: "brl" },
          ],
          rows: "lojas",
        },
        { type: "card", label: "Plano B", name: "plano", value: "B", parts: [{ type: "note", text: "Mais caro" }] },
      ],
    });
    const view = viewBlock(compileBlock(spec), {}, words);
    expect(view.parts[0]).toMatchObject({ kind: "choice", value: "A" });
    expect(view.parts[1]).toMatchObject({ kind: "chart", labels: ["Centro", "Batel"], values: [120, 80] });
    expect(view.parts[2]).toMatchObject({
      kind: "table",
      rows: [
        ["Centro", "R$ 120"],
        ["Batel", "R$ 80"],
      ],
    });
    expect(view.parts[3]).toMatchObject({ kind: "card", pick: { name: "plano", value: "B" }, selected: false });
    expect(viewBlock(compileBlock(spec), { plano: "B" }, words).parts[3]).toMatchObject({ selected: true });
  });

  test("a formula that fails on the block's own data is caught before it is shown", () => {
    expect(dryRunBlock(parseBlockSpec(SIMULATOR))).toEqual([]);
    const bad = parseBlockSpec({ data: { n: 3 }, parts: [{ type: "stat", label: "X", value: "sum(n)" }] });
    expect(dryRunBlock(bad)[0]).toContain("parts.0.value: sum() needs a list");
  });

  test("what a person types is taken as the part allows", () => {
    const view = viewBlock(compileBlock(parseBlockSpec(SIMULATOR)), {}, words);
    const slider = view.parts[0];
    if (!slider) throw new Error("no slider");
    expect(inputValue(slider, "137")).toBe(140);
    expect(inputValue({ key: "k", kind: "choice", name: "c", label: "", options: ["A"], value: null }, "Z")).toBe(
      undefined,
    );
  });

  test("values written like the kit wrote them", () => {
    expect(formatBlockValue(1200, "brl", undefined, words)).toBe("R$ 1.200");
    expect(formatBlockValue(12, "mil", undefined, words)).toBe("R$ 12 mil");
    expect(formatBlockValue(12.34, "pct", undefined, words)).toBe("12,3%");
    expect(formatBlockValue(3, undefined, "h", words)).toBe("3 h");
    expect(formatBlockValue(Number.NaN, "brl", undefined, words)).toBe("–");
    expect(formatBlockValue(null, undefined, undefined, words)).toBe("–");
  });

  test("rounds only the final scenario total in centavos without altering the original price", () => {
    const spec = compileBlock(
      parseBlockSpec({
        data: { quantity: 20, unit: 5000, preciseUnit: 5003 },
        compute: {
          base: "quantity * (precise ? preciseUnit : unit)",
          total: "round(base*(10000-round(discount*100,0))/10000,0)",
          totalText: "fmt(floor(total/100),'brl') + ',' + slice('0'+text(total%100),-2)",
          unitEstimate: "precise ? total / installments : null",
        },
        parts: [
          { type: "switch", name: "precise", label: "Use precise unit price" },
          { type: "slider", name: "discount", label: "Discount", min: 0, max: 10, value: 5 },
          { type: "field", name: "installments", input: "number", label: "Installments", when: "precise" },
          { type: "stat", label: "Total", value: "totalText" },
          { type: "stat", label: "Per installment", value: "unitEstimate", when: "precise" },
        ],
        send: { label: "Use estimate", text: "Total {totalText}" },
      }),
    );
    for (const [discount, total] of [
      [0, "1.000,00"],
      [5, "950,00"],
      [10, "900,00"],
    ] as const) {
      const view = viewBlock(spec, { discount, installments: "invalid" }, words);
      expect(view.errors).toEqual([]);
      expect(view.parts.some((part) => part.kind === "field")).toBe(false);
      expect(view.send?.text).toBe(`Total R$ ${total}`);
      expect(view.values.unit).toBe(5000);
    }
    const precise = viewBlock(spec, { precise: true, discount: 5 }, words);
    expect(precise.send?.text).toBe("Total R$ 950,57");
    expect(precise.parts.at(-1)).toMatchObject({ kind: "stats", items: [{ text: "–" }] });
    const zero = viewBlock(spec, { precise: true, discount: 5, installments: 0 }, words);
    expect(zero.errors).toEqual([]);
    expect(zero.parts.at(-1)).toMatchObject({ kind: "stats", items: [{ text: "–" }] });
    const discount = precise.parts.find((part) => part.kind === "slider");
    if (!discount) throw new Error("Discount slider missing");
    expect(inputValue(discount, "-1")).toBe(0);
    expect(inputValue(discount, "11")).toBe(10);
    const field = precise.parts.find((part) => part.kind === "field");
    if (!field) throw new Error("Conditional installment field missing");
    expect(inputValue(field, "1,5")).toBe(1.5);
    const hidden = viewBlock(spec, { precise: false, installments: "invalid" }, words);
    expect(hidden.values.unitEstimate).toBeNull();
    expect(hidden.send?.text).toBe("Total R$ 950,00");
  });

  test("its words are what search finds", () => {
    expect(blockSpecText(SIMULATOR)).toContain("Preço");
    expect(blockSpecText(SIMULATOR)).toContain("Usar este preço");
  });

  test("a decimal discount rounds a half-cent once, without floating-point loss on the percentage", () => {
    const total = "round(base*(10000-round(discount*100,0))/10000,0)";
    expect(run(total, { base: 10500, discount: 3.9 })).toBe(10091);
    expect(run(total, { base: 10500, discount: 3.91 })).toBe(10089);
  });
});

describe("copy parts: a carousel, a static post, a reel", () => {
  const CAROUSEL = {
    state: { versao: 1 },
    parts: [
      { type: "tags", items: ["Carrossel", "Topo de funil"] },
      { type: "hook", label: "Gancho", text: "Cobrar por hora faz ganhar menos.", mark: "ganhar menos" },
      {
        type: "slides",
        items: [
          { tag: "Capa", title: "Você cobra por hora?" },
          { title: "O cliente não compra horas.", text: "Compra o vídeo pronto." },
          { tag: "CTA", title: "Comenta PREÇO" },
        ],
      },
      {
        type: "row",
        parts: [
          { type: "poster", eyebrow: "Black Friday", title: "Editado em 48h.", mark: "48h", button: "Garantir" },
          { type: "fields", items: [{ label: "Headline", value: "Editado em 48h." }] },
        ],
      },
      {
        type: "timeline",
        items: [{ time: "00–02", text: "Se o vídeo perde gente…", note: "close", screen: "O CORTE" }],
      },
      { type: "copy", label: "Legenda", text: "Salva pra lembrar.\n#edicao" },
      {
        type: "actions",
        buttons: [
          { label: "Outra versão", say: "Faz outra versão ({versao})." },
          { label: "Aprovar", say: "Aprovado." },
        ],
      },
    ],
  };

  test("they check and draw: marks split out, slides and beats in order, buttons that speak", () => {
    const view = viewBlock(compileBlock(parseBlockSpec(CAROUSEL)), {}, words);
    expect(view.errors).toEqual([]);
    const [tags, hook, slides, row, timeline, copy, actions] = view.parts;
    expect(tags).toMatchObject({ kind: "tags", items: ["Carrossel", "Topo de funil"] });
    expect(hook).toMatchObject({
      kind: "hook",
      text: { before: "Cobrar por hora faz ", mark: "ganhar menos", after: "." },
    });
    expect(slides).toMatchObject({
      kind: "slides",
      items: [{ tag: "Capa" }, { tag: "", text: "Compra o vídeo pronto." }, { tag: "CTA" }],
    });
    expect(row?.kind === "row" && row.parts[0]).toMatchObject({
      kind: "poster",
      title: { before: "Editado em ", mark: "48h", after: "." },
      button: "Garantir",
    });
    expect(timeline).toMatchObject({ kind: "timeline", items: [{ time: "00–02", screen: "O CORTE", note: "close" }] });
    expect(copy).toMatchObject({ kind: "copy", label: "Legenda", text: "Salva pra lembrar.\n#edicao" });
    expect(actions?.kind === "actions" && actions.buttons.map((b) => b.say)).toEqual([
      "Faz outra versão (1).",
      "Aprovado.",
    ]);
  });

  test("a mark must be words of its text, and a button must do something", () => {
    expect(() => parseBlockSpec({ parts: [{ type: "hook", text: "Um gancho", mark: "outro" }] })).toThrow(
      BlockSpecError,
    );
    expect(() => parseBlockSpec({ parts: [{ type: "actions", buttons: [{ label: "Nada" }] }] })).toThrow(
      /set, draw, say, act or open/,
    );
    expect(() => parseBlockSpec({ parts: [{ type: "slides", items: [] }] })).toThrow(/1 to 20 slides/);
    expect(() => parseBlockSpec({ parts: [{ type: "copy", text: "{nada}" }] })).toThrow(/no value "nada"/);
  });

  test("their words are what search finds", () => {
    const text = blockSpecText(parseBlockSpec(CAROUSEL));
    for (const w of ["Carrossel", "Comenta PREÇO", "Editado em 48h.", "O CORTE", "#edicao", "Aprovar"])
      expect(text).toContain(w);
  });
});

describe("sector cards' parts (docs/adr/doug-0020-doug-sector-cards.md)", () => {
  const card = {
    parts: [
      { type: "source", service: "whatsapp", title: "WhatsApp", count: "4 novas" },
      { type: "text", text: "Um lead novo perguntou preço. Eu respondo?" },
      {
        type: "actions",
        align: "start",
        buttons: [
          { label: "Responder", act: "reply", primary: true },
          { label: "Eu respondo", act: "mine" },
          { label: "Ver conversa", open: { place: "whatsapp", id: "a1", sub: "c1" } },
        ],
      },
    ],
  };

  test("a source, buttons with an action, a place and a primary one", () => {
    const spec = parseBlockSpec(card);
    expect(specActs(spec)).toEqual(["reply", "mine"]);
    const view = viewBlock(compileBlock(spec), {}, words);
    expect(view.errors).toEqual([]);
    expect(view.parts[0]).toEqual({
      key: "parts.0",
      kind: "source",
      service: "whatsapp",
      title: "WhatsApp",
      count: "4 novas",
    });
    const row = view.parts[2];
    if (row?.kind !== "actions") throw new Error("no row");
    expect(row.chosen).toBe(true);
    expect(row.buttons.map((b) => [b.label, b.lead, b.act, b.done, b.open?.place ?? null])).toEqual([
      ["Responder", true, "reply", false, null],
      ["Eu respondo", false, "mine", false, null],
      ["Ver conversa", false, null, false, "whatsapp"],
    ]);
  });

  test("what the server ran shows on its button, for everyone", () => {
    const view = viewBlock(compileBlock(parseBlockSpec(card)), { _acted: { mine: "done" } }, words);
    const row = view.parts[2];
    if (row?.kind !== "actions") throw new Error("no row");
    expect(row.buttons.map((b) => b.done)).toEqual([false, true, false]);
  });

  test("a day's agenda, with its colors and a link", () => {
    const spec = parseBlockSpec({
      parts: [
        { type: "source", service: "calendar", title: "Agenda · quarta, 19" },
        {
          type: "agenda",
          items: [
            { time: "10:00", title: "Call", sub: "10:00 – 10:30 · Google Meet", tone: "blue" },
            { time: "17:00", title: "Entrega" },
          ],
          note: "A pauta da call das 10h está pronta.",
          link: { label: "Abrir pauta", open: { place: "link", href: "https://example.com/pauta" } },
        },
      ],
    });
    const agenda = viewBlock(compileBlock(spec), {}, words).parts[1];
    expect(agenda).toEqual({
      key: "parts.1",
      kind: "agenda",
      items: [
        { time: "10:00", title: "Call", sub: "10:00 – 10:30 · Google Meet", tone: "blue" },
        { time: "17:00", title: "Entrega", sub: "", tone: "blue" },
      ],
      note: "A pauta da call das 10h está pronta.",
      link: { label: "Abrir pauta", open: { place: "link", href: "https://example.com/pauta" } },
    });
    expect(blockSpecText(spec)).toContain("Entrega");
  });

  test("refused: an unknown service, a tone, a place, an address that isn't https, the server's own name", () => {
    const bad = [
      { parts: [{ type: "source", service: "fax", title: "x" }] },
      { parts: [{ type: "agenda", items: [{ time: "1", title: "x", tone: "pink" }] }] },
      { parts: [{ type: "actions", buttons: [{ label: "x", open: { place: "settings" } }] }] },
      { parts: [{ type: "actions", buttons: [{ label: "x", open: { place: "link", href: "javascript:alert(1)" } }] }] },
      { parts: [{ type: "actions", buttons: [{ label: "x", open: { place: "whatsapp", id: "a/b" } }] }] },
      { parts: [{ type: "actions", buttons: [{ label: "x", act: "no way" }] }] },
      { state: { _acted: {} }, parts: [{ type: "actions", buttons: [{ label: "x", act: "go" }] }] },
    ];
    for (const raw of bad) expect(() => parseBlockSpec(raw)).toThrow(BlockSpecError);
  });
});

describe("CHESS creative studio extensions (ADR doug-0138)", () => {
  const IDEAS_SPEC = {
    parts: [
      {
        type: "ideas",
        name: "pautas",
        label: "Mesa de Pautas",
        note: "14 referências pesquisadas",
        items: [
          {
            id: "i1",
            format: "Carrossel · 6 lâminas",
            funnel: "Topo",
            title: "Café gelado não é café velho com gelo.",
            thesis: "Quebra a objeção sobre amargor.",
            signal: "Alta em buscas",
            owner: "Rosa",
            selected: true,
          },
          {
            id: "i2",
            format: "Reels · 36s",
            funnel: "Meio",
            title: "ASMR da extração de madrugada",
            owner: "Sony",
            selected: true,
          },
          {
            id: "i3",
            format: "Estático · Oferta",
            funnel: "Fundo",
            title: "20% OFF no primeiro copo",
            owner: "Mark",
            selected: false,
          },
          {
            id: "i4",
            format: "Carrossel · 5 lâminas",
            funnel: "Meio",
            title: "3 receitas em casa",
            owner: "Rosa",
            selected: false,
          },
        ],
      },
    ],
  };

  test("ideas: validates uniqueness, groups format filters, tracks selection and builds handoffs", () => {
    expect(() => parseBlockSpec({ parts: [{ type: "ideas", items: [] }] })).toThrow(/1 to 12 ideas/);
    expect(() =>
      parseBlockSpec({
        parts: [
          {
            type: "ideas",
            items: [
              { id: "dup", format: "Carrossel", title: "A" },
              { id: "dup", format: "Reels", title: "B" },
            ],
          },
        ],
      }),
    ).toThrow(/used twice/);

    const compiled = compileBlock(parseBlockSpec(IDEAS_SPEC));
    const start = viewBlock(compiled, {}, words);
    const p = start.parts[0];
    if (p?.kind !== "ideas") throw new Error("expected ideas");
    expect(p.filters).toEqual(["Carrossel", "Reels", "Estático"]);
    expect(p.selectedIds).toEqual(["i1", "i2"]);
    expect(p.selectedCount).toBe(2);
    expect(p.developLabel).toBe("Desenvolver 2 pautas selecionadas");
    expect(p.developSay).toContain("Café gelado não é café velho com gelo.");
    expect(p.developSay).toContain("ASMR da extração de madrugada");
    expect(p.developSay).not.toContain("20% OFF");
    expect(p.scheduleSay).toContain("Gestão, etapa Ideia");

    // Toggle selection via state + inputValue sanitization
    const picked = inputValue(p, ["i3", "unknown", "i3"]);
    expect(picked).toEqual(["i3"]);
    const updated = viewBlock(compiled, { pautas: picked }, words).parts[0];
    if (updated?.kind !== "ideas") throw new Error("expected ideas");
    expect(updated.selectedCount).toBe(1);
    expect(updated.developLabel).toBe("Desenvolver 1 pauta selecionada");
    expect(updated.developSay).toContain("20% OFF no primeiro copo");
    expect(blockSpecText(compiled.spec)).toContain("14 referências pesquisadas");
  });

  const STUDIO_CAROUSEL = {
    parts: [
      { type: "tags", items: ["Carrossel · 6 lâminas", "Topo"] },
      {
        type: "hooks",
        name: "gancho",
        label: "Escolha o gancho",
        items: [
          { angle: "Contraintuitivo", text: "Café gelado não é café velho.", recommended: true },
          { angle: "Curiosidade", text: "Por que 16h a frio tiram o amargor?" },
          { angle: "Dor direta", text: "Você achou aguado porque tomou errado." },
        ],
      },
      {
        type: "slides",
        label: "Lâminas",
        editable: true,
        preview: "instagram",
        account: "@cafeaurora",
        items: [
          { tag: "Capa", title: "{gancho}", text: "Cold brew de 16 horas.", art: "copo macro" },
          { tag: "Mito", title: "Expresso + gelo oxida", text: "Solta ácidos amargos.", art: "comparativo" },
        ],
      },
      {
        type: "poster",
        eyebrow: "Cold Brew",
        title: "{gancho}",
        art: "fundo escuro com luz âmbar",
      },
      {
        type: "copy",
        label: "Legenda",
        editable: true,
        preview: "instagram",
        text: "{gancho}\n\nQuando o café quente encosta no gelo, o choque térmico libera amargor em segundos.\n\nPassa na loja!",
      },
      {
        type: "actions",
        buttons: [
          { label: "Cronograma", say: "Salvar no cronograma: {gancho}" },
          { label: "Aprovar e mandar pra Rosa", say: "Aprovado com gancho: {gancho}", primary: true },
        ],
      },
    ],
  };

  test("hooks: reacts live across slides cover, poster, caption and action messages", () => {
    expect(() =>
      parseBlockSpec({
        parts: [{ type: "hooks", name: "g", items: [{ angle: "Só um", text: "Único" }] }],
      }),
    ).toThrow(/2 to 5 hooks/);
    expect(() =>
      parseBlockSpec({
        parts: [
          {
            type: "hooks",
            name: "g",
            items: [
              { angle: "A", text: "Mesmo" },
              { angle: "B", text: "Mesmo" },
            ],
          },
        ],
      }),
    ).toThrow(/must differ/);

    const compiled = compileBlock(parseBlockSpec(STUDIO_CAROUSEL));
    const def = viewBlock(compiled, {}, words);
    const slidesDef = def.parts[2];
    const actionsDef = def.parts[5];
    if (slidesDef?.kind !== "slides" || actionsDef?.kind !== "actions") throw new Error("unexpected view");
    expect(slidesDef.items[0]?.title).toBe("Café gelado não é café velho.");
    expect(actionsDef.buttons[1]?.say).toBe("Aprovado com gancho: Café gelado não é café velho.");

    // Switch hook -> cover slide, poster, caption and say all update without any AI turn
    const switched = viewBlock(compiled, { gancho: "Por que 16h a frio tiram o amargor?" }, words);
    const hooksSwitched = switched.parts[1];
    const slidesSwitched = switched.parts[2];
    const copySwitched = switched.parts[4];
    const actsSwitched = switched.parts[5];
    if (
      hooksSwitched?.kind !== "hooks" ||
      slidesSwitched?.kind !== "slides" ||
      copySwitched?.kind !== "copy" ||
      actsSwitched?.kind !== "actions"
    )
      throw new Error("unexpected switched view");
    expect(inputValue(hooksSwitched, "Por que 16h a frio tiram o amargor?")).toBe(
      "Por que 16h a frio tiram o amargor?",
    );
    expect(inputValue(hooksSwitched, "inexistente")).toBeUndefined();
    expect(slidesSwitched.items[0]?.title).toBe("Por que 16h a frio tiram o amargor?");
    expect(copySwitched.text.startsWith("Por que 16h a frio tiram o amargor?")).toBe(true);
    expect(copySwitched.fold?.fitsHook).toBe(true);
    expect(actsSwitched.buttons[1]?.say).toBe("Aprovado com gancho: Por que 16h a frio tiram o amargor?");
  });

  test("sparse slide/copy edits keep unedited fields reactive to hooks and propagate into say", () => {
    const compiled = compileBlock(parseBlockSpec(STUDIO_CAROUSEL));
    const slidesKey = "slides_parts_2";
    const copyKey = "copy_parts_4";
    const edited = viewBlock(
      compiled,
      {
        gancho: "Você achou aguado porque tomou errado.",
        // Only slide 0 art note is overridden, plus slide 1 title and caption text
        [slidesKey]: { "0": { art: "luz lateral quente" }, "1": { title: "Expresso + gelo perde notas" } },
        [copyKey]: "Legenda revisada pelo cliente.",
      },
      words,
    );
    const slides = edited.parts[2];
    const copy = edited.parts[4];
    const actions = edited.parts[5];
    if (slides?.kind !== "slides" || copy?.kind !== "copy" || actions?.kind !== "actions")
      throw new Error("unexpected edited view");
    // Slide 0 title still reactive to hook C even though art was edited
    expect(slides.items[0]?.title).toBe("Você achou aguado porque tomou errado.");
    expect(slides.items[0]?.art).toBe("luz lateral quente");
    expect(slides.items[0]?.edited).toBe(true);
    expect(slides.items[1]?.title).toBe("Expresso + gelo perde notas");
    expect(copy.edited).toBe(true);
    expect(copy.text).toBe("Legenda revisada pelo cliente.");
    // Handoff carries edit summary
    expect(actions.buttons[1]?.say).toContain("Aprovado com gancho: Você achou aguado porque tomou errado.");
    expect(actions.buttons[1]?.say).toContain("Edições aplicadas no bloco");
    expect(actions.buttons[1]?.say).toContain("Lâmina 01");
    expect(actions.buttons[1]?.say).toContain("Expresso + gelo perde notas");
    expect(actions.buttons[1]?.say).toContain("Legenda editada");
  });

  test("instagramCaptionFold flags hooks longer than 125 chars and folds long captions", () => {
    const shortHook = instagramCaptionFold(
      "Gancho curto.\n\nResto do texto bem completo para testar a dobra do feed no Instagram quando a legenda passa de cento e vinte e cinco caracteres no total.",
    );
    expect(shortHook.fitsHook).toBe(true);
    expect(shortHook.truncated).toBe(true);
    const longHook = instagramCaptionFold("A".repeat(140));
    expect(longHook.fitsHook).toBe(false);
    expect(longHook.firstLineLen).toBe(140);
    expect(longHook.truncated).toBe(true);
  });

  test("timeline studio fields (stage, pace, style, teleprompter) build spokenScript cleanly", () => {
    const spec = parseBlockSpec({
      parts: [
        {
          type: "timeline",
          label: "Roteiro 36s",
          pace: "Ritmo rápido",
          style: "Estilo Sony",
          teleprompter: true,
          items: [
            { time: "00–03s", stage: "Gancho", text: "Primeira fala.", note: "close", screen: "O CORTE" },
            { time: "03–15s", stage: "Prova", text: "Segunda fala." },
          ],
        },
      ],
    });
    const tl = viewBlock(compileBlock(spec), {}, words).parts[0];
    if (tl?.kind !== "timeline") throw new Error("expected timeline");
    expect(tl.pace).toBe("Ritmo rápido");
    expect(tl.style).toBe("Estilo Sony");
    expect(tl.teleprompter).toBe(true);
    expect(tl.spokenScript).toBe("Primeira fala.\n\nSegunda fala.");
    expect(tl.items[0]?.stage).toBe("Gancho");
    expect(blockSpecText(spec)).toContain("Ritmo rápido");
    expect(blockSpecText(spec)).toContain("Gancho");
  });

  test("copyStudioWords has no semicolons or em dashes in pt-BR and en (ui-polish rule 21)", () => {
    for (const locale of ["pt-BR", "en"]) {
      const w = copyStudioWords(locale);
      const samples = [
        w.all,
        w.selectedCount(2, 4),
        w.developButton(1),
        w.developButton(3),
        w.scheduleButton,
        w.developSay([{ format: "Carrossel", title: "Post A", owner: "Rosa" }]),
        w.scheduleSay([{ format: "Reels", title: "Post B", owner: "Sony" }]),
        w.anglesCount(3),
        w.recommended,
        w.studioMode,
        w.feedMode,
        w.storyboardMode,
        w.teleprompterMode,
        w.artPrefix,
        w.edit,
        w.doneEditing,
        w.reset,
        w.edited,
        w.editSlideHint,
        w.slideTitleLabel,
        w.slideTextLabel,
        w.slideArtLabel,
        w.moreFold,
        w.hookFitsFold,
        w.hookOverFold(140),
        w.copyScript,
        w.editsSummaryPrefix,
        w.slideLabel(1),
        w.captionEdited,
        w.thesisLabel,
      ];
      for (const s of samples) {
        expect(s).not.toContain(";");
        expect(s).not.toContain("—");
      }
      // Check expanded Idea #1-#12 UI words too
      const expanded = [
        w.scheduleMode,
        w.feedGridMode,
        w.moveDay,
        w.selectedCountSimple(4),
        w.scheduleCommitDefault(3),
        w.newCoverTag,
        w.publishedTag,
        w.coversHint,
        w.showSafeZone,
        w.hideSafeZone,
        w.tapPinHint,
        w.askRevision(2),
        w.approveArt,
        w.cutPlay,
        w.cutPause,
        w.burnedCaptionsOn,
        w.burnedCaptionsOff,
        w.majorityPrefix("A", 2),
        w.approveSend,
        w.decisionsLabel,
        w.createTasksCount(4),
        w.subtotalLabel,
        w.includedModules(3),
        w.readyBadge(3, 5),
        w.nudgePending(2),
        w.approveLaunch,
        w.applyRefs(2),
        ...w.quickPins,
      ];
      for (const s of expanded) {
        expect(s).not.toContain(";");
        expect(s).not.toContain("—");
      }
    }
  });
});

describe("expanded visual studio & ops blocks (ADR doug-0138 Ideas #1-#12)", () => {
  test("schedule_grid builds weekly lineup and 3x3 feed cover order with day shifting", () => {
    const spec = parseBlockSpec({
      parts: [
        {
          type: "schedule_grid",
          name: "grade",
          label: "Grade 07-11 Abr",
          account: "@cafeaurora",
          days: ["Seg", "Ter", "Qua", "Qui", "Sex"],
          published: [{ title: "Torra", format: "Foto" }],
          items: [
            { id: "p1", day: "Seg", title: "Capa Cold Brew", format: "Carrossel", funnel: "Topo", selected: true },
            { id: "p2", day: "Qua", title: "Reels Extração", format: "Reels", funnel: "Meio", selected: true },
            { id: "p3", day: "Sex", title: "Convite VIP", format: "Oferta", funnel: "Fundo", selected: false },
          ],
        },
      ],
    });
    const compiled = compileBlock(spec);
    const v1 = viewBlock(compiled, {}, words).parts[0];
    if (v1?.kind !== "schedule_grid") throw new Error("expected schedule_grid");
    expect(v1.selectedCount).toBe(2);
    expect(v1.feedCovers.map((c) => c.id)).toEqual(["p1", "p2"]);

    const v2 = viewBlock(
      compiled,
      { grade: { selected: ["p1", "p3"], days: { p3: "Ter" }, order: ["p3", "p1"] } },
      words,
    ).parts[0];
    if (v2?.kind !== "schedule_grid") throw new Error("expected schedule_grid");
    expect(v2.feedCovers.map((c) => c.id)).toEqual(["p3", "p1"]);
    expect(v2.items.find((x) => x.id === "p3")?.day).toBe("Ter");
    expect(v2.commitSay).toContain("Ter");
  });

  test("art_review validates https images, toggles Safe Zone and lists revision pins", () => {
    expect(() =>
      parseBlockSpec({
        parts: [
          {
            type: "art_review",
            variants: [{ id: "a", label: "A", image: "http://insecure.example/x.png" }],
          },
        ],
      }),
    ).toThrow(BlockSpecError);

    const spec = parseBlockSpec({
      parts: [
        {
          type: "art_review",
          name: "arte",
          ratio: "4:5",
          safeZone: true,
          variants: [
            { id: "a", label: "Editorial", title: "Zero amargor", tone: "dark" },
            { id: "b", label: "Minimal creme", title: "16h a frio", tone: "light" },
          ],
        },
      ],
    });
    const v = viewBlock(
      compileBlock(spec),
      { arte: { variant: "b", ratio: "9:16", pins: [{ x: 40, y: 25, note: "Subir título" }] } },
      words,
    ).parts[0];
    if (v?.kind !== "art_review") throw new Error("expected art_review");
    expect(v.activeVariantId).toBe("b");
    expect(v.ratio).toBe("9:16");
    expect(v.pins).toEqual([{ x: 40, y: 25, note: "Subir título" }]);
    expect(v.reviseSay).toContain("Minimal creme");
    expect(v.reviseSay).toContain("Subir título");
  });

  test("timeline cut review tracks flagged scenes and propagates into action say", () => {
    const spec = parseBlockSpec({
      parts: [
        {
          type: "timeline",
          name: "corte",
          reviewable: true,
          durationSec: 36,
          items: [
            { time: "00-03s", stage: "Gancho", text: "Sem amargor." },
            { time: "03-15s", stage: "Prova", text: "16h a frio." },
          ],
        },
        { type: "actions", buttons: [{ label: "Fechar corte", say: "Corte revisado.", primary: true }] },
      ],
    });
    const view = viewBlock(compileBlock(spec), { corte: { flagged: { "1": "Trocar take" } } }, words);
    const tl = view.parts[0];
    const actions = view.parts[1];
    if (tl?.kind !== "timeline" || actions?.kind !== "actions") throw new Error("expected timeline + actions");
    expect(tl.reviewable).toBe(true);
    expect(tl.flaggedCount).toBe(1);
    expect(tl.items[1]?.flagged).toBe(true);
    expect(actions.buttons[0]?.say).toContain("03-15s");
    expect(actions.buttons[0]?.say).toContain("Trocar take");
  });

  test("scope_builder + slider + compute recalculate total and margin cleanly", () => {
    const spec = parseBlockSpec({
      compute: {
        total: "round(escopo * (1 - desconto / 100), 0)",
        parcela: "round(total / parcelas, 0)",
        margem: "total > 0 ? round((total - custo) / total * 100, 1) : 0",
      },
      parts: [
        {
          type: "scope_builder",
          name: "escopo",
          costName: "custo",
          label: "Módulos da proposta",
          items: [
            { id: "m1", title: "Direção criativa", price: 2000, cost: 800, selected: true },
            { id: "m2", title: "4 Reels", price: 3000, cost: 1500, selected: true },
            { id: "m3", title: "Tráfego", price: 1000, cost: 400, selected: false },
          ],
        },
        { type: "slider", name: "desconto", label: "Desconto", min: 0, max: 20, value: 10, format: "pct" },
        { type: "slider", name: "parcelas", label: "Parcelas", min: 1, max: 6, value: 3, format: "int" },
        {
          type: "ad_preview",
          account: "@cafeaurora",
          headline: "Escopo com {escopo_count} módulos",
          metrics: [{ label: "Total", value: "total", format: "brl" }],
        },
        {
          type: "stats",
          items: [
            { label: "Total", value: "total", format: "brl" },
            { label: "Margem", value: "margem", format: "pct" },
          ],
        },
      ],
    });
    const compiled = compileBlock(spec);
    const v1 = viewBlock(compiled, {}, words);
    expect(v1.values.escopo).toBe(5000);
    expect(v1.values.escopo_count).toBe(2);
    expect(v1.values.custo).toBe(2300);
    expect(v1.values.total).toBe(4500);

    // Toggle module m3 on too -> 6000 * 0.9 = 5400
    const v2 = viewBlock(compiled, { escopo_picks: ["m1", "m2", "m3"] }, words);
    expect(v2.values.escopo).toBe(6000);
    expect(v2.values.escopo_count).toBe(3);
    expect(v2.values.total).toBe(5400);
  });

  test("collaborative votes, channel_draft, meeting_actions, compare, checklist & references work cleanly", () => {
    expect(() =>
      parseBlockSpec({
        parts: [{ type: "references", items: [{ id: "r1", source: "IG", title: "Bad", url: "javascript:alert(1)" }] }],
      }),
    ).toThrow(BlockSpecError);

    const spec = parseBlockSpec({
      parts: [
        {
          type: "hooks",
          name: "gancho",
          collaborative: true,
          items: [
            { angle: "A", text: "Gancho Alfa", recommended: true },
            { angle: "B", text: "Gancho Beta" },
          ],
        },
        {
          type: "channel_draft",
          name: "rascunho",
          channel: "email",
          from: "info@zimcontent.com",
          to: "zimdesigntb@gmail.com",
          subject: "Convite VIP",
          text: "Olá!",
          tones: [{ label: "Caloroso", text: "Tudo bem?", subject: "Seu convite VIP" }],
        },
        {
          type: "meeting_actions",
          name: "ata",
          decisions: ["Foco Cold Brew"],
          items: [{ id: "t1", text: "Fechar capa", owner: "Rosa", due: "Sex", selected: true }],
        },
        {
          type: "compare",
          name: "lado",
          selectable: true,
          left: { id: "a", title: "Orgânico primeiro", metrics: [{ label: "Custo", value: 0, format: "brl" }] },
          right: { id: "b", title: "Ads direto", metrics: [{ label: "Verba", value: 1500, format: "brl" }] },
        },
        {
          type: "checklist",
          name: "pronto",
          items: [
            { id: "c1", text: "Capa OK", status: "done" },
            { id: "c2", text: "Pixel OK", owner: "Mark", status: "pending" },
          ],
        },
        {
          type: "references",
          name: "refs",
          items: [{ id: "r1", source: "TikTok", title: "Extração macro", url: "https://example.com/ref", saved: true }],
        },
      ],
    });
    const view = viewBlock(
      compileBlock(spec),
      {
        gancho_votes: { u1: { name: "Ana Silva", pick: "Gancho Alfa" }, u2: { name: "Bia", pick: "Gancho Alfa" } },
        rascunho: { text: "OiVIP editado" },
        lado: "b",
      },
      words,
    );
    const [hooks, draft, meet, cmp, chk, refs] = view.parts;
    if (hooks?.kind !== "hooks" || draft?.kind !== "channel_draft" || meet?.kind !== "meeting_actions")
      throw new Error("unexpected studio kinds");
    expect(hooks.totalVotes).toBe(2);
    expect(hooks.majorityLabel).toContain("A");
    expect(hooks.items[0]?.voters.map((v) => v.initials)).toEqual(["AS", "BI"]);
    expect(draft.edited).toBe(true);
    expect(draft.from).toBe("info@zimcontent.com");
    expect(draft.to).toBe("zimdesigntb@gmail.com");
    expect(draft.words.fromLabel).toBe("De");
    expect(draft.words.toLabel).toBe("Para");
    expect(draft.words.draftBadge).toBe("Rascunho");
    expect(copyStudioWords("en").fromLabel).toBe("From");
    expect(copyStudioWords("en").toLabel).toBe("To");
    expect(copyStudioWords("en").draftBadge).toBe("Draft");
    expect(draft.approveSay).toContain("OiVIP editado");
    expect(meet.commitSay).toContain("Fechar capa");
    if (cmp?.kind !== "compare" || chk?.kind !== "checklist" || refs?.kind !== "references")
      throw new Error("unexpected ops kinds");
    expect(cmp.chooseSay).toContain("Ads direto");
    expect(chk.doneCount).toBe(1);
    expect(chk.allReady).toBe(false);
    expect(chk.nudgeSay).toContain("Mark");
    expect(refs.savedCount).toBe(1);
    expect(refs.useSay).toContain("Extração macro");
  });
});
