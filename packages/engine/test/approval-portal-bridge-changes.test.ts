import { expect, test } from "bun:test";
import { ApprovalPortalError, createBridgeApprovalPortal } from "@talos/adapters";
import { portalOverview } from "../src/approval-portal";

/**
 * The clients' change requests through the installation's bridge (ADR 9001): the posts it reports as `ajuste_pedido`
 * or `em_ajuste` are the overview's `adjusting` column, the count the apps' "Alterações" reads. A post the team fixed
 * and sent back (`ajuste_feito`) waits on the client again, under `approval`.
 */
test("a bridge's change requests land in the overview's adjusting column, per client", async () => {
  const item = (id: string, tenant: string, status: string) => ({
    id,
    tenant,
    titulo: id,
    tipo: "reel",
    status,
    versao: 1,
    midias: 1,
    link: "",
  });
  const answers: Record<string, unknown> = {
    "/v1/itens": {
      itens: [
        item("a1", "aurora", "ajuste_pedido"),
        item("a2", "aurora", "em_ajuste"),
        item("a3", "aurora", "ajuste_feito"),
        item("v1", "ventosul", "ajuste_pedido"),
        item("v2", "ventosul", "enviado"),
        item("i1", "ipe", "publicado"),
      ],
    },
    "/v1/cartoes": { cartoes: [] },
    "/v1/cores": { cores: {} },
  };
  const fake = (async (url: string | URL) => {
    const path = new URL(String(url)).pathname;
    const body = answers[path];
    return new Response(JSON.stringify(body ?? { erro: "not here" }), { status: body ? 200 : 404 });
  }) as typeof fetch;
  const portal = createBridgeApprovalPortal({ url: "https://bridge.test", token: "t", fetch: fake });
  const overview = await portalOverview(portal);
  const of = (client: string) => overview.find((c) => c.client === client)?.counts;
  expect(of("aurora")?.adjusting).toBe(2);
  expect(of("aurora")?.approval).toBe(1);
  expect(of("ventosul")?.adjusting).toBe(1);
  expect(of("ipe")?.adjusting).toBe(0);
});

test("a bridge error response carrying a created item preserves item and link on ApprovalPortalError", async () => {
  const fake = (async () =>
    new Response(
      JSON.stringify({
        erro: "make_play falhou",
        item: "up-cab2115c",
        link: "https://portal.example/portal/i/aurora/up-cab2115c",
      }),
      { status: 500 },
    )) as unknown as typeof fetch;
  const portal = createBridgeApprovalPortal({ url: "https://bridge.test", token: "t", fetch: fake });
  let caught: unknown;
  try {
    await portal.send({ client: "aurora", type: "reel", files: ["f1"] });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ApprovalPortalError);
  expect((caught as ApprovalPortalError).status).toBe(500);
  expect((caught as ApprovalPortalError).item).toBe("up-cab2115c");
  expect((caught as ApprovalPortalError).link).toBe("https://portal.example/portal/i/aurora/up-cab2115c");
});

test("a slow read of the bridge's posts gives the last answer, and a change sent drops it", async () => {
  const item = (id: string) => ({ id, tenant: "aurora", titulo: id, tipo: "reel", status: "enviado", versao: 1 });
  let posts = [item("a1")];
  let slowMs = 0;
  let reads = 0;
  const fake = (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (init?.method === "POST") return new Response(JSON.stringify({ cartao: { id: "c1", tenant: "aurora" } }));
    if (path !== "/v1/itens") return new Response(JSON.stringify({ erro: "not here" }), { status: 404 });
    reads++;
    const now = posts;
    if (slowMs) await Bun.sleep(slowMs);
    return new Response(JSON.stringify({ itens: now }));
  }) as typeof fetch;
  const portal = createBridgeApprovalPortal({ url: "https://bridge.test", token: "t", fetch: fake, itemsWaitMs: 20 });
  const ids = async () => (await portal.items()).map((i) => i.id);

  expect(await ids()).toEqual(["a1"]);
  // The bridge is slow now: the last answer comes at once, and the read finishes for the next one.
  posts = [item("a1"), item("a2")];
  slowMs = 200;
  const started = performance.now();
  expect(await ids()).toEqual(["a1"]);
  expect(performance.now() - started).toBeLessThan(150);
  await Bun.sleep(250);
  slowMs = 0;
  expect(await ids()).toEqual(["a1", "a2"]);

  // A change sent through the bridge: the next read waits for the bridge, however slow.
  await portal.updateCard("c1", { title: "x" }, "sync");
  posts = [item("a3")];
  slowMs = 100;
  expect(await ids()).toEqual(["a3"]);
  expect(reads).toBe(4);
});
