import { describe, expect, test } from "bun:test";
import { createFakeApprovalPortal } from "@talos/adapters";
import { myPortalWork, portalOverview, portalPipeline, portalPlan, withoutFinance } from "../src";

// A client's finance (ADR 9001 §21): lists of what is to be charged and what was paid, on the same board as the
// production lists so a delivered card is dragged there, and read by administrators alone. Everyone else's view of
// the portal (`withoutFinance`: every member's route that isn't an administrator's, every agent's tool) has none of it.

async function board() {
  const portal = createFakeApprovalPortal();
  const asked = await portal.createList("aurora", "Solicitados");
  const delivered = await portal.createList("aurora", "Entregues");
  const charge = await portal.createList("aurora", "A cobrar", "finance");
  const paid = await portal.createList("aurora", "Pago", "finance");
  const open = await portal.createCard("aurora", { title: "Vídeo institucional", list: asked.id, members: ["u1"] });
  const billed = await portal.createCard("aurora", { title: "Reel de obra", list: delivered.id, members: ["u1"] });
  await portal.updateCard(billed.id, { list: charge.id });
  return { portal, asked, delivered, charge, paid, open, billed };
}

describe("a client's finance is private", () => {
  test("the whole portal marks a card in a finance list, read from where it is", async () => {
    const { portal, billed, delivered } = await board();
    const card = (await portal.cards("aurora")).find((c) => c.id === billed.id);
    expect(card?.finance).toBe(true);
    await portal.updateCard(billed.id, { list: delivered.id });
    expect((await portal.cards("aurora")).find((c) => c.id === billed.id)?.finance).toBe(false);
  });

  test("an administrator's plan has the finance lists and their cards; anyone else's has neither", async () => {
    const { portal, billed } = await board();
    const whole = await portalPlan(portal, "aurora");
    expect(whole.lists.map((l) => [l.name, l.kind])).toEqual([
      ["Solicitados", "plan"],
      ["Entregues", "plan"],
      ["A cobrar", "finance"],
      ["Pago", "finance"],
    ]);
    expect(whole.lists.find((l) => l.name === "A cobrar")?.cards.map((c) => c.id)).toEqual([billed.id]);

    const seen = await portalPlan(withoutFinance(portal), "aurora");
    expect(seen.lists.map((l) => l.name)).toEqual(["Solicitados", "Entregues"]);
    const ids = [...seen.lists.flatMap((l) => l.cards), ...seen.unlisted].map((c) => c.id);
    expect(ids).not.toContain(billed.id);
    expect(JSON.stringify(seen)).not.toContain("Reel de obra");
  });

  test("nobody else reads a finance card, nor changes, comments, deletes or sends it", async () => {
    const { portal, billed } = await board();
    const view = withoutFinance(portal);
    expect((await view.cards()).map((c) => c.id)).not.toContain(billed.id);
    await expect(view.updateCard(billed.id, { title: "x" })).rejects.toThrow("card not found");
    await expect(view.comment(billed.id, "quanto?", "u2")).rejects.toThrow("card not found");
    await expect(view.deleteComment(billed.id, "m-1")).rejects.toThrow("card not found");
    await expect(view.deleteCard(billed.id)).rejects.toThrow("card not found");
    await expect(view.send({ client: "aurora", type: "reel", files: [], card: billed.id })).rejects.toThrow(
      "card not found",
    );
    expect((await portal.cards()).find((c) => c.id === billed.id)?.title).toBe("Reel de obra");
  });

  test("nobody else moves a card into a finance list, or makes, renames, moves or deletes one", async () => {
    const { portal, open, charge, asked } = await board();
    const view = withoutFinance(portal);
    await expect(view.updateCard(open.id, { list: charge.id })).rejects.toThrow("list not found");
    await expect(view.createCard("aurora", { title: "y", list: charge.id })).rejects.toThrow("list not found");
    await expect(view.createList("aurora", "Outra", "finance")).rejects.toThrow("list not found");
    await expect(view.createList("aurora", "a cobrar")).rejects.toThrow("taken");
    await expect(view.renameList(charge.id, "Faturas")).rejects.toThrow("list not found");
    await expect(view.setListWeek(charge.id, null)).rejects.toThrow("list not found");
    await expect(view.setListKind(charge.id, "plan")).rejects.toThrow("list not found");
    await expect(view.setListKind(asked.id, "finance")).rejects.toThrow("list not found");
    await expect(view.deleteList(charge.id)).rejects.toThrow("list not found");
    expect((await portal.lists("aurora")).map((l) => [l.name, l.kind])).toContainEqual(["A cobrar", "finance"]);
    // The lists anyone sees still move, and the finance ones keep their places among them.
    await view.updateCard(open.id, { title: "Vídeo institucional 2" });
  });

  test("reordering what one sees keeps each finance list where it was", async () => {
    const { portal, asked, delivered, charge, paid } = await board();
    const view = withoutFinance(portal);
    const out = await view.orderLists("aurora", [delivered.id, asked.id]);
    expect(out.map((l) => l.id)).toEqual([delivered.id, asked.id]);
    expect((await portal.lists("aurora")).map((l) => l.id)).toEqual([delivered.id, asked.id, charge.id, paid.id]);
    await expect(view.orderLists("aurora", [delivered.id])).rejects.toThrow("every list once");
  });

  test("a finance card is nobody's work: out of the counts, the pipeline and each one's work", async () => {
    const { portal, billed } = await board();
    const [summary] = await portalOverview(portal);
    expect(summary?.counts.todo).toBe(1);
    const pipeline = await portalPipeline(portal);
    expect(pipeline.entries.map((e) => e.id)).not.toContain(billed.id);
    const work = await myPortalWork(portal, "u1");
    const mine = [...work.late, ...work.today_, ...work.next, ...work.undated].map((c) => c.id);
    expect(mine).not.toContain(billed.id);
  });
});

describe("the overview lists every client the portal has", () => {
  test("a client with nothing open still shows, with its zeros", async () => {
    const portal = createFakeApprovalPortal();
    const list = await portal.createList("aurora", "Entregues");
    await portal.createCard("aurora", { title: "Entregue", list: list.id, done: true });
    await portal.setClientLogo("logo-only", "0123456789abcdef.png");
    const clients = await portalOverview(portal);
    expect(clients.map((c) => [c.client, c.open])).toEqual([
      ["aurora", 0],
      ["logo-only", 0],
    ]);
    expect(clients.find((c) => c.client === "logo-only")?.logo).toBe("0123456789abcdef.png");
  });
});
