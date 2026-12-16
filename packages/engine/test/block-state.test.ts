import { afterEach, describe, expect, test } from "bun:test";
import { desc, schema, sql } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import { type BlockSpec, currentDiagram, diagramNodeKey, findDiagram } from "@talos/ui/blocks/spec";
import {
  addChannelMember,
  blockShows,
  blockSpecAt,
  blockStateText,
  buildRunContext,
  createConversationArtifact,
  drainOutbox,
  drawBlock,
  editBlockDiagram,
  expandBlockDiagram,
  fairIndex,
  getArtifact,
  getBlockState,
  keepBlock,
  listRoles,
  postPersonMessage,
  searchForUser,
  setBlockState,
  simulateBlockDiagram,
  updateArtifact,
  updateRole,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const WHEEL = `<ac-result label="Sorteado" bind="nome"></ac-result>
<ac-actions><button onclick="agentes.draw('nome', ['Bento', 'Luna'])">Girar</button></ac-actions>`;

const PRICE: BlockSpec = {
  data: { custo: 40 },
  compute: { margem: "(preco - custo) / preco * 100", serie: "map(range(3), m => {label: 'M' + m, value: m})" },
  parts: [
    { type: "slider", name: "preco", label: "Preço", min: 50, max: 200, step: 10, value: 100 },
    { type: "stat", label: "Margem", value: "margem", format: "pct" },
  ],
};

function agent(req: ModelRequest) {
  const text = JSON.stringify(req.messages.at(-1)?.content);
  if (text.includes("tool_result")) return { chunks: ["Gira aí."] };
  if (text.includes("preço")) {
    return { chunks: [], toolUses: [{ name: "show_block", input: { title: "Preço", spec: PRICE } }] };
  }
  if (text.includes("roleta")) {
    return { chunks: [], toolUses: [{ name: "show_block", input: { title: "Roleta", html: WHEEL } }] };
  }
  return { chunks: ["ok"] };
}

/** The owner and Bia in #general, and the agent's wheel in its reply. */
async function wheel() {
  f = await setup({ blockTools: true, reply: agent });
  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev faz uma roleta",
  });
  await drainOutbox(f.db, f.handlers);
  const [row] = await f.db.select().from(schema.artifacts);
  if (!row) throw new Error("no block");
  return { bia, block: row };
}

describe("a live block's state is everyone's (ADR 0113)", () => {
  test("diagram blob reads and writes do not hold SQLite's connection lock", async () => {
    const { block: _wheel } = await wheel();
    const { artifactDeps, owner, org, agent, general } = f;
    const block = await createConversationArtifact(
      artifactDeps,
      { type: "agent", agentId: agent.id, channelId: general.id },
      org.id,
      {
        title: "Fluxo",
        content: {
          kind: "block",
          spec: {
            parts: [
              {
                type: "diagram",
                name: "flow",
                label: "Fluxo",
                description: "Uma etapa.",
                nodes: [{ id: "a", label: "A", role: "start", x: 20, y: 20 }],
                edges: [],
              },
            ],
          },
        },
      },
    );
    for (const phase of ["get", "put"] as const) {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const deps = {
        ...artifactDeps,
        blobs: {
          async forOrg(id: string) {
            const location = await artifactDeps.blobs.forOrg(id);
            return phase !== "put"
              ? location
              : {
                  ...location,
                  store: {
                    ...location.store,
                    async put(...args: Parameters<typeof location.store.put>) {
                      started.resolve();
                      await release.promise;
                      return location.store.put(...args);
                    },
                  },
                };
          },
          async forConfig(id: string, config: string | null) {
            const store = await artifactDeps.blobs.forConfig(id, config);
            return phase !== "get"
              ? store
              : {
                  ...store,
                  async get(key: string) {
                    started.resolve();
                    await release.promise;
                    return store.get(key);
                  },
                };
          },
        },
      };
      const action =
        phase === "get"
          ? editBlockDiagram(deps, owner.id, org.id, block.id, 1, "flow", { type: "node", id: "a", expected: 0, x: 30 })
          : expandBlockDiagram(deps, owner.id, org.id, block.id, 1, "flow");
      try {
        await Promise.race([
          started.promise,
          action.then(() => {
            throw new Error("Storage was not used");
          }),
        ]);
        expect(
          await Promise.race([
            f.db.execute(sql`select 1`).then(() => "query completed"),
            Bun.sleep(500).then(() => "connection locked"),
          ]),
        ).toBe("query completed");
      } finally {
        release.resolve();
        await action;
      }
    }
  });

  test("diagram edits merge by node, reject stale changes, and expand to a single canvas", async () => {
    const { bia } = await wheel();
    const { artifactDeps, owner, org, agent, general } = f;
    const spec: BlockSpec = {
      parts: [
        {
          type: "diagram",
          name: "flow",
          label: "Fluxo",
          description: "Começo e fim.",
          nodes: [
            { id: "a", label: "A", role: "start", x: 10, y: 10 },
            { id: "b", label: "B", role: "step", x: 50, y: 50 },
            { id: "c", label: "C", role: "end", x: 90, y: 90 },
          ],
          edges: [{ id: "ab", from: "a", to: "b", label: "Seguir" }],
        },
      ],
    };
    const block = await createConversationArtifact(
      artifactDeps,
      { type: "agent", agentId: agent.id, channelId: general.id },
      org.id,
      { title: "Fluxo", content: { kind: "block", spec } },
    );
    const edit = (userId: string, change: Parameters<typeof editBlockDiagram>[6]) =>
      editBlockDiagram(artifactDeps, userId, org.id, block.id, 1, "flow", change);
    await keepBlock(artifactDeps, owner.id, org.id, block.id);
    await Promise.all([
      edit(owner.id, { type: "node", id: "a", expected: 0, label: "Início cartográfico" }),
      edit(bia.id, { type: "node", id: "b", expected: 0, x: 30 }),
    ]);
    await expect(edit(bia.id, { type: "node", id: "a", expected: 0, x: 40 })).rejects.toMatchObject({
      code: "block.revision_conflict",
    });
    await expect(
      edit(owner.id, { type: "edge", expected: 2, id: "bad", from: "missing", to: "a", label: "Inválida" }),
    ).rejects.toMatchObject({ code: "block.spec" });
    await expect(
      setBlockState(artifactDeps, owner.id, org.id, block.id, {
        version: 1,
        values: { [diagramNodeKey("flow", "a")]: "forged" },
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    const state = (await getBlockState(artifactDeps, bia.id, org.id, block.id, 1)).state;
    const original = findDiagram(spec, "flow");
    if (!original) throw new Error("missing diagram");
    const edited = currentDiagram(original, state);
    expect(edited.nodes[0]).toMatchObject({ label: "Início cartográfico" });
    await drainOutbox(f.db, f.handlers);
    const matches = await searchForUser(f.context, owner.id, org.id, { text: "cartográfico", kinds: ["file"] });
    expect(matches.map(({ sourceId }) => sourceId)).toContain(block.id);
    expect(edited.nodes[1]).toMatchObject({ x: 30 });
    const removed = currentDiagram(
      original,
      (
        await edit(bia.id, {
          type: "node",
          id: "b",
          expected: edited.nodes[1]?.rev ?? -1,
          remove: true,
        })
      ).block.state,
    );
    expect(removed.edges).toEqual([]);
    const connected = await edit(owner.id, {
      type: "edge",
      id: "ac",
      expected: 3,
      from: "a",
      to: "c",
      label: "Concluir",
    });
    expect(currentDiagram(original, connected.block.state).edges).toEqual([
      { id: "ac", from: "a", to: "c", label: "Concluir" },
    ]);
    const simulation = {
      version: 1,
      rev: 4,
      name: "flow",
      nodes: [
        { id: "a", op: "order_received" },
        { id: "c", op: "finish" },
      ],
      branches: {},
      sample: { sku: "sample", quantity: 1, stock: {} },
    };
    await expect(
      simulateBlockDiagram(artifactDeps, bia.id, org.id, block.id, { ...simulation, rev: 3 }),
    ).rejects.toMatchObject({ code: "block.revision_conflict" });
    expect(await simulateBlockDiagram(artifactDeps, bia.id, org.id, block.id, simulation)).toMatchObject({
      mode: "simulation",
      version: 1,
      rev: 4,
      drafts: [],
      cost: 2,
    });
    expect((await getBlockState(artifactDeps, bia.id, org.id, block.id, 1)).rev).toBe(4);
    const open = () => expandBlockDiagram(artifactDeps, owner.id, org.id, block.id, 1, "flow");
    const [first, retry] = await Promise.all([open(), open()]);
    expect(first.canvasId).toBe(retry.canvasId);
    expect(
      (await getArtifact(artifactDeps, { type: "person", userId: bia.id }, org.id, first.canvasId)).content,
    ).toMatchObject({ kind: "canvas" });
    await expect(edit(owner.id, { type: "node", id: "c", expected: 0, x: 10 })).rejects.toMatchObject({
      code: "conflict",
    });
  });

  test("expansion writes anchors for loops and parallel edges (ADR 0281)", async () => {
    await wheel();
    const { artifactDeps, owner, org, agent, general } = f;
    const spec: BlockSpec = {
      parts: [
        {
          type: "diagram",
          name: "flow",
          label: "Fluxo",
          description: "Com laço e paralelas.",
          nodes: [
            { id: "a", label: "A", role: "start", x: 10, y: 50 },
            { id: "b", label: "B", role: "step", x: 90, y: 50 },
          ],
          edges: [
            { id: "loop", from: "a", to: "a", label: "Repetir" },
            { id: "p1", from: "a", to: "b", label: "Um" },
            { id: "p2", from: "a", to: "b", label: "Dois" },
            { id: "p3", from: "b", to: "a", label: "Voltar" },
          ],
        },
      ],
    };
    const block = await createConversationArtifact(
      artifactDeps,
      { type: "agent", agentId: agent.id, channelId: general.id },
      org.id,
      { title: "Fluxo", content: { kind: "block", spec } },
    );
    const { canvasId } = await expandBlockDiagram(artifactDeps, owner.id, org.id, block.id, 1, "flow");
    if (!canvasId) throw new Error("no canvas");
    const file = await getArtifact(artifactDeps, { type: "person", userId: owner.id }, org.id, canvasId);
    if (file.content.kind !== "canvas") throw new Error("not a canvas");
    const preview = file.content.preview;
    const arrows = preview.shapes.filter((s) => s.type === "arrow" && s.line);
    expect(arrows.length).toBe(4);
    // the loop's ends are distinct points of the same shape, never one zero-length point
    const loop = arrows.find((s) => s.text === "Repetir");
    expect(loop?.line && (loop.line.x1 !== loop.line.x2 || loop.line.y1 !== loop.line.y2)).toBe(true);
    // the two parallels a→b leave a's side at different heights, and the reverse one takes its own lane
    const one = arrows.find((s) => s.text === "Um")?.line;
    const two = arrows.find((s) => s.text === "Dois")?.line;
    const back = arrows.find((s) => s.text === "Voltar")?.line;
    expect(one && two && Math.abs(one.y1 - two.y1) > 5).toBe(true);
    expect(back && one && Math.abs(back.y2 - one.y1) > 5).toBe(true);
  });
  test("a draw is made once on the server: everyone reads the same pick, and hears it", async () => {
    const { bia, block } = await wheel();
    const events = f.listen(f.general.id);
    const drawn = await drawBlock(f.artifactDeps, f.owner.id, f.org.id, block.id, {
      version: 1,
      name: "nome",
      options: ["Bento", "Luna"],
    });
    expect(["Bento", "Luna"]).toContain(drawn.state.nome as string);
    expect(drawn.changes.nome).toMatchObject({ by: f.owner.id, drawn: 2 });
    expect(drawn.rev).toBe(1);

    // Bia opens it later and sees the same name, with who drew it.
    const seen = await getBlockState(f.artifactDeps, bia.id, f.org.id, block.id, 1);
    expect(seen.state).toEqual(drawn.state);
    expect(seen.changes.nome?.name).toBe(f.owner.name);
    await Bun.sleep(5);
    expect(events.some((e) => e.type === "block.state")).toBe(true);
  });

  test("values merge, each with who set it; the newest change has the highest rev", async () => {
    const { bia, block } = await wheel();
    await setBlockState(f.artifactDeps, f.owner.id, f.org.id, block.id, { version: 1, values: { a: 1, b: "x" } });
    const next = await setBlockState(f.artifactDeps, bia.id, f.org.id, block.id, { version: 1, values: { b: "y" } });
    expect(next.state).toEqual({ a: 1, b: "y" });
    expect(next.changes.a?.by).toBe(f.owner.id);
    expect(next.changes.b?.by).toBe(bia.id);
    expect(next.rev).toBe(2);
  });

  test("concurrent changes preserve independent fields and converge on the last confirmed value", async () => {
    const { bia, block } = await wheel();
    const set = (userId: string, values: Record<string, unknown>) =>
      setBlockState(f.artifactDeps, userId, f.org.id, block.id, { version: 1, values });
    const writes = await Promise.all([
      set(f.owner.id, { left: 8, shared: "Ana" }),
      set(bia.id, { right: 5, shared: "Bia" }),
    ]);
    const [latest] = writes.sort((a, b) => b.rev - a.rev);
    const reopened = await getBlockState(f.artifactDeps, bia.id, f.org.id, block.id, 1);
    expect(reopened).toEqual(latest);
    expect(reopened.state).toMatchObject({ left: 8, right: 5 });
    expect(reopened.changes.left?.by).toBe(f.owner.id);
    expect(reopened.changes.right?.by).toBe(bia.id);
    expect(reopened.rev).toBe(2);
  });

  test("an older client's write stays on its own version and cannot cross a workspace", async () => {
    const { block } = await wheel();
    const { artifactDeps, owner, org, agent, general } = f;
    const revised = await updateArtifact(
      artifactDeps,
      { type: "agent", agentId: agent.id, channelId: general.id },
      org.id,
      block.id,
      { baseVersion: 1, content: { kind: "block", spec: PRICE } },
    );
    expect(revised.version).toBe(2);
    await expect(
      setBlockState(artifactDeps, owner.id, org.id, block.id, { version: 1, values: { nome: "Luna" }, expectedRev: 0 }),
    ).rejects.toMatchObject({ code: "block.version_conflict" });
    const values = { nome: "Bento" };
    await expect(
      setBlockState(artifactDeps, owner.id, Bun.randomUUIDv7(), block.id, { version: 1, values }),
    ).rejects.toThrow();
    await setBlockState(artifactDeps, owner.id, org.id, block.id, { version: 1, values });
    expect(await getBlockState(artifactDeps, owner.id, org.id, block.id, 1)).toMatchObject({
      state: values,
      rev: 1,
    });
    expect(await getBlockState(artifactDeps, owner.id, org.id, block.id, 2)).toMatchObject({ state: {}, rev: 0 });
  });

  test("returns a saved result on retry but refuses stale revisions and reuse for different values", async () => {
    const { bia, block } = await wheel();
    const events = f.listen(f.general.id);
    const set = (userId: string, values: Record<string, unknown>, expectedRev: number, clientRequestId: string) =>
      setBlockState(f.artifactDeps, userId, f.org.id, block.id, { version: 1, values, expectedRev, clientRequestId });
    const id = Bun.randomUUIDv7();
    const [first, duplicate] = await Promise.all([
      set(f.owner.id, { a: { x: 1, y: 2 } }, 0, id),
      set(f.owner.id, { a: { y: 2, x: 1 } }, 0, id),
    ]);
    expect(first.rev).toBe(1);
    expect(duplicate).toEqual(first);
    await expect(set(f.owner.id, { a: 2 }, 0, id)).rejects.toMatchObject({ code: "block.request_conflict" });
    const secondId = Bun.randomUUIDv7();
    await expect(set(bia.id, { b: 3 }, 0, secondId)).rejects.toMatchObject({ code: "block.revision_conflict" });
    expect((await set(bia.id, { b: 3 }, 1, secondId)).rev).toBe(2);
    expect(await set(f.owner.id, { a: { y: 2, x: 1 } }, 0, id)).toEqual(first);
    expect((await getBlockState(f.artifactDeps, bia.id, f.org.id, block.id, 1)).state).toEqual({
      a: { x: 1, y: 2 },
      b: 3,
    });
    await Bun.sleep(5);
    expect(events.filter((event) => event.type === "block.state")).toHaveLength(2);
    const { roles } = await listRoles(f.db, f.owner.id, f.org.id);
    const everyone = roles.find((role) => role.kind === "everyone");
    if (!everyone) throw new Error("no everyone role");
    await updateRole(f.db, f.owner.id, f.org.id, everyone.id, {
      permissions: everyone.permissions.filter((permission) => permission !== "post"),
    });
    expect((await getBlockState(f.artifactDeps, bia.id, f.org.id, block.id, 1)).rev).toBe(2);
    await expect(set(bia.id, { b: 3 }, 1, secondId)).rejects.toMatchObject({ name: "ForbiddenError" });
  });

  test("refuses bad names, too much, draws without choices, and blocks that aren't there", async () => {
    const { block } = await wheel();
    const set = (values: Record<string, unknown>) =>
      setBlockState(f.artifactDeps, f.owner.id, f.org.id, block.id, { version: 1, values });
    await expect(set({ "bad name": 1 })).rejects.toThrow("invalid name");
    await expect(set({})).rejects.toThrow("Nothing to set");
    await expect(set({ big: "x".repeat(20_000) })).rejects.toThrow("too much");
    // Everyone would see it, and so would the agent.
    await expect(set({ form: { key: "sk-ant-abcdefghijklmnop" } })).rejects.toThrow("password or a key");
    await expect(set({ note: "password: hunter2" })).rejects.toThrow("password or a key");
    await expect(set({ senha: "hunter2" })).rejects.toThrow("password or a key");
    // An empty field named so is fine: nothing was typed.
    expect((await set({ senha: "", nome: "Bento" })).state).toMatchObject({ nome: "Bento" });
    await expect(
      drawBlock(f.artifactDeps, f.owner.id, f.org.id, block.id, { version: 1, name: "n", options: ["só"] }),
    ).rejects.toThrow("2 to");
    await expect(getBlockState(f.artifactDeps, f.owner.id, f.org.id, block.id, 9)).rejects.toThrow();
  });

  test("the agent reads the block as it is now, right after the message that showed it", async () => {
    const { block } = await wheel();
    await drawBlock(f.artifactDeps, f.owner.id, f.org.id, block.id, {
      version: 1,
      name: "nome",
      options: ["Bento", "Luna"],
    });
    const { state } = await getBlockState(f.artifactDeps, f.owner.id, f.org.id, block.id, 1);
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev bom, então foi decidido na sorte",
    });
    const [run] = await f.db.select().from(schema.agentRuns).orderBy(desc(schema.agentRuns.createdAt)).limit(1);
    if (!run) throw new Error("no run");
    const ctx = await buildRunContext(f.db, run, f.agent, { maxMessages: 30 });
    const text = JSON.stringify(ctx.messages);
    expect(text).toContain('[Block \\"Roleta\\"');
    expect(text).toContain('\\"drawnAmong\\":2');
    expect(text).toContain(String(state.nome));
    // Before the person's message, which talks about it.
    expect(text.indexOf("drawnAmong")).toBeLessThan(text.indexOf("decidido na sorte"));
  });
});

test("the agent reads what a block of parts shows, as everyone sees it", async () => {
  f = await setup({ blockTools: true, reply: agent });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev simula o preço",
  });
  await drainOutbox(f.db, f.handlers);
  const [block] = await f.db.select().from(schema.artifacts);
  if (!block) throw new Error("no block");
  await setBlockState(f.artifactDeps, f.owner.id, f.org.id, block.id, { version: 1, values: { preco: 80 } });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev fechou nesse",
  });
  const [run] = await f.db.select().from(schema.agentRuns).orderBy(desc(schema.agentRuns.createdAt)).limit(1);
  if (!run) throw new Error("no run");
  const ctx = await buildRunContext(f.db, run, f.agent, {
    maxMessages: 30,
    blockSpec: (orgId, id, version) => blockSpecAt(f.artifactDeps, orgId, id, version),
  });
  const text = JSON.stringify(ctx.messages);
  expect(text).toContain('\\"values\\":{\\"preco\\":80}');
  expect(text).toContain('\\"shows\\":{\\"margem\\":50}');
  // A list (a chart's points) follows from the values and the block; only plain results are read.
  expect(blockShows(PRICE, { preco: 80 })).toEqual({ margem: 50 });
});

describe("fairIndex", () => {
  test("draws again past the last whole multiple, so no option comes up more often", () => {
    const values = [2 ** 32 - 1, 7];
    const random = (buf: Uint32Array) => {
      buf[0] = values.shift() ?? 0;
      return buf;
    };
    expect(fairIndex(3, random)).toBe(1);
    expect(values).toEqual([]);
  });

  test("stays in range", () => {
    for (let i = 0; i < 200; i++) {
      const n = fairIndex(6);
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(6);
    }
  });
});

test("who set what and the values are all outside data", () => {
  const text = blockStateText("Plano", {
    id: "b1",
    version: 1,
    state: { preco: 120 },
    changes: { preco: { by: "u1", name: "Ana", at: "2026-11-03T21:05:00Z" } },
    rev: 3,
  });
  const envelope = text.slice(text.indexOf("<external_data"));
  expect(envelope).toContain('"values":{"preco":120}');
  expect(envelope).toContain('"preco":{"by":"Ana"');
  // Nothing a person wrote is outside the envelope.
  expect(text.slice(0, text.indexOf("<external_data"))).not.toContain("preco");
});
