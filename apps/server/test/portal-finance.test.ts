import { afterEach, expect, test } from "bun:test";
import { createFakeApprovalPortal } from "@talos/adapters";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

// A client's production board and its private finance (ADR 9001 §21): the finance lists and their cards reach an
// administrator alone, through every route; a member who may change the board (an editor) neither reads nor touches
// them, and the client shows in the overview with its board's mode even with nothing open.

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

const userIdOf = async (b: Browser) => ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;

async function start() {
  const portal = createFakeApprovalPortal();
  t = await createTestServer({ approvalPortal: portal, env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const editor = await joinByInvitation(t, owner, orgId, "editor@example.com");
  const clara = await joinByInvitation(t, owner, orgId, "clara@example.com");
  const api = (b: Browser, path: string, init?: Parameters<Browser>[1]) =>
    b(`/api/app/organizations/${orgId}${path}`, init);
  // Clara runs the operation as an administrator, not as the workspace's owner.
  const role = (await (
    await api(owner, "/roles", { json: { name: "Dona da operação", color: "amber", permissions: ["administrator"] } })
  ).json()) as { id: string };
  expect(
    (await api(owner, `/members/${await userIdOf(clara)}/roles`, { method: "PUT", json: { roleIds: [role.id] } }))
      .status,
  ).toBe(200);

  const asked = await portal.createList("aurora", "Solicitados");
  const delivered = await portal.createList("aurora", "Entregues");
  const charge = await portal.createList("aurora", "A cobrar", "finance");
  await portal.createList("aurora", "Pago", "finance");
  const open = await portal.createCard("aurora", { title: "Vídeo institucional", list: asked.id });
  const billed = await portal.createCard("aurora", { title: "Reel de obra Casa Ipê", list: charge.id });
  return { portal, owner, editor, clara, api, asked, delivered, charge, open, billed };
}

type Plan = { lists: { name: string; kind: string; cards: { id: string; finance?: boolean }[] }[] };

test("the owner and an administrator see the finance on the client's board; an editor doesn't, anywhere", async () => {
  const { owner, editor, clara, api, billed } = await start();
  for (const admin of [owner, clara]) {
    const plan = (await (await api(admin, "/portal/clients/aurora/plan")).json()) as Plan;
    expect(plan.lists.map((l) => `${l.name}:${l.kind}`)).toEqual([
      "Solicitados:plan",
      "Entregues:plan",
      "A cobrar:finance",
      "Pago:finance",
    ]);
    expect(plan.lists[2]?.cards).toMatchObject([{ id: billed.id, finance: true }]);
  }

  const reads = ["/portal/clients/aurora/plan", "/portal/clients/aurora", "/portal/pipeline", "/portal/mine"];
  for (const path of reads) {
    const res = await api(editor, path);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("A cobrar");
    expect(text).not.toContain("Casa Ipê");
    expect(text).not.toContain(billed.id);
  }
  const lists = await (await api(editor, "/portal/clients/aurora/plan")).json();
  expect((lists as Plan).lists.map((l) => l.name)).toEqual(["Solicitados", "Entregues"]);
});

test("an editor can't move a card into the finance, nor change, comment or delete a finance card or list", async () => {
  const { portal, editor, clara, api, open, billed, charge, delivered } = await start();
  const refused = async (res: Response) => {
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("portal.refused");
  };
  await refused(await api(editor, `/portal/cards/${open.id}`, { method: "PATCH", json: { list: charge.id } }));
  await refused(await api(editor, `/portal/cards/${billed.id}`, { method: "PATCH", json: { title: "x" } }));
  await refused(await api(editor, `/portal/cards/${billed.id}/comments`, { json: { text: "quanto?" } }));
  await refused(await api(editor, `/portal/cards/${billed.id}`, { method: "DELETE" }));
  await refused(await api(editor, `/portal/lists/${charge.id}`, { method: "PATCH", json: { name: "Faturas" } }));
  await refused(await api(editor, `/portal/lists/${charge.id}`, { method: "DELETE" }));
  await refused(await api(editor, `/portal/lists/${delivered.id}`, { method: "PATCH", json: { kind: "finance" } }));
  await refused(
    await api(editor, "/portal/clients/aurora/lists", { json: { name: "Notas fiscais", kind: "finance" } }),
  );
  expect((await portal.cards()).find((c) => c.id === billed.id)).toMatchObject({ title: "Reel de obra Casa Ipê" });
  expect((await portal.lists("aurora")).map((l) => l.name)).toContain("A cobrar");

  // Clara drags a delivered card to "A cobrar", and on to "Pago".
  const moved = await api(clara, `/portal/cards/${open.id}`, { method: "PATCH", json: { list: charge.id } });
  expect(moved.status).toBe(200);
  const plan = (await (await api(clara, "/portal/clients/aurora/plan")).json()) as Plan;
  expect(plan.lists.find((l) => l.name === "A cobrar")?.cards.map((c) => c.id)).toContain(open.id);
  expect(await (await api(editor, "/portal/clients/aurora/plan")).text()).not.toContain(open.id);
});

test("a client with nothing open shows in the overview, with its board's mode set by the team", async () => {
  const { portal, owner, editor, api } = await start();
  await portal.updateCard((await portal.cards("aurora"))[0]?.id ?? "", { done: true });
  const before = (await (await api(editor, "/portal")).json()) as { clients: { client: string; mode: string }[] };
  expect(before.clients).toContainEqual(expect.objectContaining({ client: "aurora", mode: "schedule" }));

  expect(
    (await api(owner, "/portal/clients/aurora/mode", { method: "PUT", json: { mode: "production" } })).status,
  ).toBe(200);
  const after = (await (await api(editor, "/portal")).json()) as {
    clients: { client: string; mode: string; counts: { todo: number } }[];
  };
  expect(after.clients.find((c) => c.client === "aurora")).toMatchObject({ mode: "production" });
  // The finance card is nobody's work, for the overview's counts too.
  expect(after.clients.find((c) => c.client === "aurora")?.counts.todo).toBe(0);
  expect((await api(owner, "/portal/clients/aurora/mode", { method: "PUT", json: { mode: "weird" } })).status).toBe(
    400,
  );
});
