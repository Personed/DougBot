import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Memory, WikiGraph } from "@talos/client";
import {
  aroundStar,
  fitStars,
  frameStars,
  labelLeft,
  linkCount,
  linksOutOf,
  MAP_MEMORIES,
  MAX_NAMES,
  memoryMap,
  mostLinked,
  namedStars,
  nodeRadius,
  pagesMap,
  placeStars,
  skyInk,
  strongest,
  wikiMap,
} from "../../src/features/constellation/logic";
import { agentFilters, displayCase, justLearned, mostUsed, searchMemories } from "../../src/features/memory/logic";
import { fadesOf } from "../../src/ui/filters-edges";

const NOW = Date.UTC(2026, 10, 1, 12);
const agents = [
  { id: "ada", name: "Ada" },
  { id: "atlas", name: "Atlas" },
];

function memory(over: Partial<Memory> & { id: string; agentId: string }): Memory {
  return {
    kind: "fact",
    text: `Text of ${over.id}`,
    source: "",
    uses: 0,
    lastUsedAt: null,
    pinned: false,
    archived: false,
    lowTrust: false,
    verified: false,
    supersedes: null,
    editedByUserId: null,
    updatedAt: "2026-10-30T10:00:00.000Z",
    ...over,
  };
}

describe("the memory sky", () => {
  test("each agent tied to what it knows; archived and gone agents stay out; a link used today is lit", () => {
    const map = memoryMap(
      [
        memory({ id: "m1", agentId: "ada", uses: 3, lastUsedAt: new Date(NOW - 3_600_000).toISOString() }),
        memory({ id: "m2", agentId: "ada", archived: true }),
        memory({ id: "m3", agentId: "gone" }),
        memory({ id: "m4", agentId: "atlas", lastUsedAt: new Date(NOW - 3 * 86_400_000).toISOString() }),
      ],
      agents,
      NOW,
    );
    expect(map.stars.map((s) => s.id).sort()).toEqual(["ada", "atlas", "m1", "m4"]);
    expect(map.links).toEqual([
      { from: "ada", to: "m1", recent: true },
      { from: "atlas", to: "m4", recent: false },
    ]);
  });

  test("draws only the most used when there are many", () => {
    const many = Array.from({ length: MAP_MEMORIES + 5 }, (_, i) => memory({ id: `m${i}`, agentId: "ada", uses: i }));
    const map = memoryMap(many, agents, NOW);
    expect(map.stars.filter((s) => s.kind === "memory")).toHaveLength(MAP_MEMORIES);
    expect(map.stars.some((s) => s.id === "m0")).toBe(false);
  });
});

describe("the wiki sky", () => {
  const graph: WikiGraph = {
    nodes: [
      { slug: "a", title: "A", folder: "Eng", tags: [] },
      { slug: "b", title: "B", folder: "", tags: [] },
    ],
    edges: [
      { from: "a", to: "b" },
      { from: "a", to: "deleted" },
    ],
  };

  test("pages, their links, and who read them", () => {
    const map = wikiMap(graph, [{ slug: "a", total: 4, agents: [{ agentId: "ada", count: 4 }] }], agents);
    expect(map.stars.map((s) => s.id)).toEqual(["ada", "a", "b"]);
    expect(map.stars.find((s) => s.id === "a")?.weight).toBe(4);
    expect(map.links).toEqual([
      { from: "a", to: "b", recent: false },
      { from: "ada", to: "a", recent: true },
    ]);
  });

  test("around a page: only what touches it", () => {
    const map = wikiMap(graph, [{ slug: "a", total: 1, agents: [{ agentId: "ada", count: 1 }] }], agents);
    expect(aroundStar(map, "b").stars.map((s) => s.id)).toEqual(["a", "b"]);
  });
});

describe("drawing it", () => {
  const map = memoryMap(
    Array.from({ length: 12 }, (_, i) => memory({ id: `m${i}`, agentId: i % 2 ? "ada" : "atlas", uses: i })),
    agents,
    NOW,
  );

  test("the same map always lands the same way, inside the world", () => {
    const at = placeStars(map);
    expect(placeStars(map)).toEqual(at);
    expect(at.size).toBe(map.stars.length);
  });

  test("names never cover each other, the selected always shows, and a memory is named only when tapped", () => {
    const at = new Map([
      ["ada", { x: 100, y: 100 }],
      ["atlas", { x: 400, y: 400 }],
      ["m0", { x: 110, y: 110 }],
      ["m1", { x: 400, y: 100 }],
    ]);
    const small = {
      stars: map.stars.filter((s) => at.has(s.id)),
      links: [],
    };
    const named = namedStars(small, at, "m0");
    expect(named.has("m0")).toBe(true);
    expect(named.has("ada")).toBe(false);
    expect(named.has("atlas")).toBe(true);
    // Another memory's long words wait for its tap: no pile of labels over the sky.
    expect(named.has("m1")).toBe(false);
  });

  test("a few names at most, however many stars", () => {
    const many = {
      stars: Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, kind: "page" as const, title: `P${i}`, weight: i })),
      links: [],
    };
    const at = new Map(many.stars.map((s, i) => [s.id, { x: (i % 6) * 200, y: Math.floor(i / 6) * 100 }]));
    expect(namedStars(many, at, null).size).toBe(MAX_NAMES);
  });

  test("a name stays whole inside a still window, centred where there is room", () => {
    expect(labelLeft(10, 358)).toBe(4);
    expect(labelLeft(350, 358)).toBe(358 - 120 - 4);
    expect(labelLeft(180, 358)).toBe(120);
    // Exploring, the world is bigger than the window: centred, as it moves with the stars.
    expect(labelLeft(10, 0)).toBe(-50);
  });

  test("dots as big as they are used, within a few points; agents are faces, not dots", () => {
    expect(nodeRadius({ kind: "agent", weight: 9 })).toBe(0);
    expect(nodeRadius({ kind: "memory", weight: 0 })).toBe(3);
    expect(nodeRadius({ kind: "memory", weight: 1000 })).toBe(6);
    expect(nodeRadius({ kind: "page", weight: 50 })).toBe(7);
  });

  test("the sky's colors are the brand's: no blue, in both themes", () => {
    for (const scheme of ["dark", "light"] as const) {
      const ink = skyInk(scheme);
      for (const hex of [ink.line, ink.hot, ink.dot, ink.ring]) {
        const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
        expect(b > r + 24 && b > g).toBe(false);
      }
    }
  });

  test("the sky draws smooth lines and round dots on glass: no dither, no pixel squares", () => {
    const src = readFileSync(join(import.meta.dir, "../../src/features/constellation/Constellation.tsx"), "utf8");
    expect(src).not.toMatch(/Dither|addRect|pixelsAlong|spriteOf|#070b14|#88a9e6/);
    expect(src).toContain('style="stroke"');
    expect(src).toContain("<GlassCard");
  });

  test("a sky only to look at frames every star", () => {
    const at = new Map([
      ["a", { x: 56, y: 56 }],
      ["b", { x: 284, y: 284 }],
    ]);
    const { zoom, center } = frameStars(at, 343, 170);
    expect(center).toEqual({ x: 170, y: 170 });
    expect(228 * zoom).toBeLessThanOrEqual(170 - 96);
  });
});

describe("the lists under the sky", () => {
  const list = [
    memory({ id: "m1", agentId: "ada", uses: 2, text: "Deploy depois das 18h", updatedAt: "2026-10-30T10:00:00.000Z" }),
    memory({ id: "m2", agentId: "ada", uses: 0, updatedAt: "2026-10-31T10:00:00.000Z" }),
    memory({ id: "m3", agentId: "atlas", uses: 9, updatedAt: "2026-10-29T10:00:00.000Z" }),
  ];

  test("a filter per agent that knows something, who knows most first", () => {
    expect(agentFilters(list, [...agents, { id: "theo", name: "Theo" }], "Tudo")).toEqual([
      { key: "all", label: "Tudo" },
      { key: "ada", label: "Ada", count: 2 },
      { key: "atlas", label: "Atlas", count: 1 },
    ]);
  });

  test("chips read names as people write them: a name in capitals in display case, acronyms and parentheses kept", () => {
    expect(
      agentFilters(
        list,
        [
          { id: "ada", name: "ROSA" },
          { id: "atlas", name: "JOÃO (SEO)" },
        ],
        "Tudo",
      ).map((f) => f.label),
    ).toEqual(["Tudo", "Rosa", "João (SEO)"]);
    expect(displayCase("JUNIN")).toBe("Junin");
    expect(displayCase("ANA PAULA")).toBe("Ana Paula");
    expect(displayCase("QA")).toBe("QA");
    expect(displayCase("Doug")).toBe("Doug");
    // Typed all in lower case: its capital, the rest as typed.
    expect(displayCase("junin")).toBe("Junin");
    expect(displayCase("ana paula")).toBe("Ana paula");
    expect(displayCase("ia")).toBe("ia");
  });

  test("the chip row fades only on the side that has more chips", () => {
    expect(fadesOf(358, 300, 0)).toEqual({ left: false, right: false });
    expect(fadesOf(358, 600, 0)).toEqual({ left: false, right: true });
    expect(fadesOf(358, 600, 120)).toEqual({ left: true, right: true });
    expect(fadesOf(358, 600, 242)).toEqual({ left: true, right: false });
  });

  test("newest, most used (what was never used stays out), and search", () => {
    expect(justLearned(list).map((m) => m.id)).toEqual(["m2", "m1", "m3"]);
    expect(mostUsed(list).map((m) => m.id)).toEqual(["m3", "m1"]);
    expect(searchMemories(list, "DEPLOY").map((m) => m.id)).toEqual(["m1"]);
  });

  test("search finds a memory by its plain summary too", () => {
    const summed = memory({
      id: "m9",
      agentId: "ada",
      text: "supabase secrets set KEY",
      summary: "Gravar senhas sem expô-las",
    });
    expect(searchMemories([...list, summed], "senhas").map((m) => m.id)).toEqual(["m9"]);
  });
});

describe("the wiki's graph, as the web draws it", () => {
  const graph: WikiGraph = {
    nodes: [
      { slug: "a", title: "Alpha", folder: "Produto", tags: [], agentId: "ada" },
      { slug: "b", title: "Beta", folder: "", tags: [] },
      { slug: "c", title: "Gama", folder: "Produto/Vendas", tags: [] },
      { slug: "d", title: "Delta", folder: "", tags: [] },
    ],
    edges: [
      { from: "a", to: "b" },
      { from: "a", to: "c" },
      { from: "c", to: "a" },
      { from: "b", to: "b" },
      { from: "a", to: "gone" },
    ],
  };

  test("only pages and their links, each as heavy as it is linked, an agent's page with its agent", () => {
    const map = pagesMap(graph);
    expect(map.stars.every((s) => s.kind === "page")).toBe(true);
    expect(map.links).toHaveLength(3);
    expect(map.stars.find((s) => s.id === "a")).toMatchObject({ weight: 3, agentId: "ada" });
    expect(map.stars.find((s) => s.id === "b")?.agentId).toBeUndefined();
    expect(mostLinked(map)).toBe("a");
    expect(linkCount(map, "c")).toBe(2);
    expect(mostLinked({ stars: [], links: [] })).toBeNull();
  });

  test("what a page links to, each once, never itself", () => {
    expect(linksOutOf(graph, "a")).toEqual(["b", "c", "gone"]);
    expect(linksOutOf(graph, "b")).toEqual([]);
  });

  test("a big wiki's small sky keeps its most linked pages and only their links", () => {
    const map = strongest(pagesMap(graph), 2);
    expect(map.stars.map((s) => s.id).sort()).toEqual(["a", "c"]);
    expect(map.links.every((l) => ["a", "c"].includes(l.from) && ["a", "c"].includes(l.to))).toBe(true);
    expect(strongest(pagesMap(graph), 10).stars).toHaveLength(4);
  });

  test("a still sky spreads over its window, room for names at the edges, a lone star in the middle", () => {
    const at = fitStars(
      new Map([
        ["a", { x: 0, y: 0 }],
        ["b", { x: 100, y: 50 }],
      ]),
      360,
      220,
    );
    expect(at.get("a")).toEqual({ x: 60, y: 28 });
    expect(at.get("b")).toEqual({ x: 300, y: 180 });
    expect(fitStars(new Map([["a", { x: 7, y: 7 }]]), 360, 220).get("a")).toEqual({ x: 180, y: 104 });
  });
});
