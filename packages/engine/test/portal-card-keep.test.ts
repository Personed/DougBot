import { afterEach, describe, expect, test } from "bun:test";
import { createFakeApprovalPortal, type PortalItem } from "@dougbot/adapters";
import { eq, schema } from "@dougbot/db";
import { cancelPortalTask, portalTaskOf, syncPortalTasks } from "../src";
import { listFor, weekOfName } from "../src/portal-card-keep";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const item = (over: Partial<PortalItem> = {}): PortalItem => ({
  client: "aurora",
  id: "up-1",
  title: "Carrossel do dólar",
  type: "carousel",
  status: "sent",
  scheduledFor: "2026-11-25T12:00:00.000Z",
  publishedAt: null,
  createdAt: new Date().toISOString(),
  updatedAt: null,
  editor: null,
  caption: "",
  files: 3,
  video: false,
  version: 1,
  missing: [],
  released: false,
  lastNote: null,
  postUrl: null,
  link: "https://portal.example/up-1",
  ...over,
});

describe("a card never leaves the schedule (docs/adr/doug-0065-cards-stay.md)", () => {
  test("a card gone at the portal comes back in its list and place, tied to its post and its task", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const portal = createFakeApprovalPortal({ items: [item()] });
    const week = await portal.createList("aurora", "SEMANA 23/11 ate 27/11");
    await portal.createCard("aurora", { title: "Outro post", list: week.id, order: 1 });
    const card = await portal.createCard("aurora", {
      title: "Carrossel do dólar",
      type: "carousel",
      list: week.id,
      order: 7,
      produceOn: "2026-11-24",
      members: [f.owner.id],
      description: "Slide 1: o dólar…",
    });
    await syncPortalTasks(deps, portal, f.org.id);
    await portal.updateCard(card.id, { item: "up-1" });
    await syncPortalTasks(deps, portal, f.org.id);
    const task = await portalTaskOf(f.db, f.org.id, card.id);

    // The bridge drops it when it goes to the client.
    await portal.deleteCard(card.id);
    await syncPortalTasks(deps, portal, f.org.id);

    const back = (await portal.cards("aurora")).find((c) => c.title === "Carrossel do dólar");
    expect(back).toMatchObject({
      list: week.id,
      order: 7,
      item: "up-1",
      type: "carousel",
      task: task?.id,
      members: [f.owner.id],
      produceOn: "2026-11-24",
      description: "Slide 1: o dólar…",
    });
    expect((await portalTaskOf(f.db, f.org.id, back?.id ?? ""))?.id).toBe(task?.id ?? "");
    // Once: the next pass finds it where it is.
    await syncPortalTasks(deps, portal, f.org.id);
    expect((await portal.cards("aurora")).filter((c) => c.title === "Carrossel do dólar")).toHaveLength(1);
  });

  test("a card a person deleted stays deleted", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const portal = createFakeApprovalPortal();
    await portal.createCard("aurora", { title: "Fica" });
    const card = await portal.createCard("aurora", { title: "Apagado" });
    await syncPortalTasks(deps, portal, f.org.id);
    await portal.deleteCard(card.id);
    await cancelPortalTask(deps, { type: "person", userId: f.owner.id }, f.org.id, card.id);
    await syncPortalTasks(deps, portal, f.org.id);
    expect((await portal.cards("aurora")).map((c) => c.title)).toEqual(["Fica"]);
  });

  test("gone as it was sent, the card the pass gave its post takes the old task and the week", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const portal = createFakeApprovalPortal({ items: [item()] });
    const week = await portal.createList("aurora", "Semana 23 a 27/11");
    await portal.createCard("aurora", { title: "Outro post", list: week.id });
    const card = await portal.createCard("aurora", { title: "Carrossel do dólar", type: "carousel", list: week.id });
    await syncPortalTasks(deps, portal, f.org.id);
    const task = await portalTaskOf(f.db, f.org.id, card.id);
    // Sent and dropped before any pass saw its post; an older build then gave the post a card of its own, in no list.
    await portal.deleteCard(card.id);
    const adopted = await portal.createCard("aurora", { title: "Carrossel do dólar", type: "carousel", item: "up-1" });
    await syncPortalTasks(deps, portal, f.org.id, { cardId: adopted.id });
    const twin = await portalTaskOf(f.db, f.org.id, adopted.id);
    expect(twin?.id).not.toBe(task?.id);

    await syncPortalTasks(deps, portal, f.org.id);

    const cards = (await portal.cards("aurora")).filter((c) => c.title === "Carrossel do dólar");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: adopted.id, list: week.id, item: "up-1", task: task?.id });
    expect((await portalTaskOf(f.db, f.org.id, adopted.id))?.id).toBe(task?.id ?? "");
    const [twinNow] = await f.db
      .select()
      .from(schema.issues)
      .where(eq(schema.issues.id, twin?.id ?? ""));
    expect(twinNow?.status).toBe("canceled");
  });

  test("a post older than its task is still its card's, and is never given a second card", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const old = new Date(Date.now() - 60 * 60_000).toISOString();
    const portal = createFakeApprovalPortal({ items: [item({ createdAt: old })] });
    const week = await portal.createList("aurora", "Semana 23 a 27/11");
    await portal.createCard("aurora", { title: "Outro post", list: week.id });
    const card = await portal.createCard("aurora", { title: "Carrossel do dólar", list: week.id });
    await syncPortalTasks(deps, portal, f.org.id);
    await portal.deleteCard(card.id);
    await syncPortalTasks(deps, portal, f.org.id);
    await syncPortalTasks(deps, portal, f.org.id);
    const cards = (await portal.cards("aurora")).filter((c) => c.title === "Carrossel do dólar");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ list: week.id, item: "up-1" });
  });

  test("a portal that answers a client with no cards at all is not believed", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const portal = createFakeApprovalPortal();
    const card = await portal.createCard("aurora", { title: "Único" });
    await syncPortalTasks(deps, portal, f.org.id);
    await portal.deleteCard(card.id);
    await syncPortalTasks(deps, portal, f.org.id);
    expect(await portal.cards("aurora")).toEqual([]);
  });
});

describe("the week a card goes back to", () => {
  test("read from the list's name when the portal keeps no week", () => {
    expect(weekOfName("SEMANA 23/11 ate 27/11", "2026-11-25")).toEqual({ from: "2026-11-23", to: "2026-11-27" });
    expect(weekOfName("Semana 16 a 20/11", "2026-11-18")).toEqual({ from: "2026-11-16", to: "2026-11-20" });
    expect(weekOfName("Semana 29/12 a 02/01", "2027-01-01")).toEqual({ from: "2026-12-29", to: "2027-01-02" });
    expect(weekOfName("Ideias soltas", "2026-11-25")).toBeNull();
  });

  test("its own list first, else the week of its day, never a shelf of materials", () => {
    const lists = [
      { id: "m", name: "Materiais 23 a 27/11", kind: "materials" as const, week: null },
      { id: "a", name: "SEMANA 16/11 ate 20/11", kind: "plan" as const, week: null },
      { id: "b", name: "Qualquer nome", kind: "plan" as const, week: { from: "2026-11-23", to: "2026-11-27" } },
    ];
    expect(listFor({ list: "a" }, "2026-11-25", lists)).toBe("a");
    expect(listFor({ list: "gone" }, "2026-11-25", lists)).toBe("b");
    expect(listFor(undefined, "2026-11-18", lists)).toBe("a");
    expect(listFor(undefined, "2026-12-30", lists)).toBeNull();
  });
});
