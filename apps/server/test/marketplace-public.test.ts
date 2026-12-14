import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { builtinBotId, builtinSkillId, catalogForLocale, createAgent, PREVIEW_CHARS } from "@talos/engine";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

/** The public Marketplace over HTTP (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10). */

const servers: TestServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

interface Card {
  id: string;
  kind: string;
  name: string;
  instructions?: unknown;
  bot: Record<string, unknown> | null;
}

test("people signed in read the grid, anyone reads an item's start, and only what every workspace is offered is in it", async () => {
  const server = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  servers.push(server);
  const curated = catalogForLocale("pt");
  const firstBot = curated.bots[0];
  const firstSkill = curated.skills[0];
  if (!firstBot || !firstSkill) throw new Error("no curated catalog");

  // The grid is for people signed in; an item's page is open to all, its texts whole only for them.
  expect((await server.app.request("/api/app/marketplace-public?locale=pt")).status).toBe(401);
  const ana = browser(server);
  await signUp(ana, "ana@casa.test");

  const grid = await ana("/api/app/marketplace-public?locale=pt");
  expect(grid.status).toBe(200);
  const { items } = (await grid.json()) as { items: Card[] };
  expect(items.find((i) => i.id === builtinBotId(firstBot.slug))?.name).toBe(firstBot.name);
  expect(items.some((i) => i.id === builtinSkillId(firstSkill.slug))).toBe(true);
  expect(items.every((i) => i.instructions === undefined && !(i.bot && "instructions" in i.bot))).toBe(true);

  // Signed in, one item's page has the whole snapshot.
  const path = `/api/app/marketplace-public/${builtinBotId(firstBot.slug)}?locale=pt`;
  const page = await ana(path);
  expect(page.status).toBe(200);
  const item = (await page.json()) as { id: string; preview: boolean; bot: { instructions: string } };
  expect(item.id).toBe(builtinBotId(firstBot.slug));
  expect(item.bot.instructions).toBe(firstBot.instructions);
  expect(item.preview).toBe(false);

  // With no cookie, only the start: never the whole text, never more than PREVIEW_CHARS.
  const preview = (await (await server.app.request(path)).json()) as {
    preview: boolean;
    description: string;
    bot: { instructions: string };
  };
  expect(preview.preview).toBe(true);
  expect(preview.bot.instructions.endsWith("…")).toBe(true);
  expect(preview.bot.instructions.length).toBeLessThanOrEqual(PREVIEW_CHARS + 1);
  expect(preview.bot.instructions.length).toBeLessThan(firstBot.instructions.length * 0.5);
  expect(firstBot.instructions.startsWith(preview.bot.instructions.slice(0, -1))).toBe(true);
  expect(preview.description.length).toBeLessThan(firstBot.description.length);
  const skillOpen = (await (
    await server.app.request(`/api/app/marketplace-public/${builtinSkillId(firstSkill.slug)}?locale=pt`)
  ).json()) as { skill: { body: string } };
  expect(skillOpen.skill.body.length).toBeLessThanOrEqual(PREVIEW_CHARS + 1);
  expect((await server.app.request("/api/app/marketplace-public/builtin-bot-nao-existe")).status).toBe(404);
  expect((await server.app.request("/api/app/marketplace-public/qualquer-coisa")).status).toBe(400);

  // A workspace's own listing stays out; one made public comes in, and its workspace closing takes it out.
  const made = (await (await ana("/api/app/organizations", { json: { name: "Casa" } })).json()) as {
    organization: { id: string };
  };
  const orgId = made.organization.id;
  const [user] = await server.db.select().from(schema.users).where(eq(schema.users.email, "ana@casa.test"));
  if (!user) throw new Error("no user");
  const inside = await createAgent(
    server.db,
    user.id,
    orgId,
    { name: "Segredo", handle: "segredo", role: "Só da casa", instructions: "Interno." },
    { model: "claude-sonnet-5-5" },
  );
  const open = await createAgent(
    server.db,
    user.id,
    orgId,
    { name: "Garimpo", handle: "garimpo", role: "Acha dores", instructions: "Leia os comentários." },
    { model: "claude-sonnet-5-5" },
  );
  const publish = (agentId: string, visibility: "org" | "public") =>
    ana(`/api/app/organizations/${orgId}/marketplace/publish/bot`, { json: { agentId, visibility } });
  expect((await publish(inside.id, "org")).status).toBe(201);
  const published = await publish(open.id, "public");
  expect(published.status).toBe(201);
  const listing = (await published.json()) as { itemId: string };

  const after = (await (await ana("/api/app/marketplace-public")).json()) as { items: Card[] };
  expect(after.items.some((i) => i.name === "Segredo")).toBe(false);
  expect(after.items.find((i) => i.name === "Garimpo")?.id).toBe(listing.itemId);
  const listed = (await (await ana(`/api/app/marketplace-public/${listing.itemId}`)).json()) as {
    shareId: string | null;
    bot: { instructions: string };
  };
  expect(listed.bot.instructions).toBe("Leia os comentários.");
  // Another server knows a listing by no id of its own: its page names the public link once there is one.
  expect(listed.shareId).toBeNull();
  expect(item).toMatchObject({ shareId: null });
  const listingId = listing.itemId.replace(/^listing-/, "");
  const shared = await ana(`/api/app/organizations/${orgId}/marketplace/listings/${listingId}/share`, { json: {} });
  expect(shared.status).toBe(200);
  const { shareId } = (await shared.json()) as { shareId: string };
  const linked = (await (await server.app.request(`/api/app/marketplace-public/${listing.itemId}`)).json()) as {
    shareId: string | null;
  };
  expect(linked.shareId).toBe(shareId);

  await server.db
    .update(schema.organizations)
    .set({ deletionDueAt: new Date(Date.now() + 7 * 86_400_000) })
    .where(eq(schema.organizations.id, orgId));
  const closed = (await (await ana("/api/app/marketplace-public")).json()) as { items: Card[] };
  expect(closed.items.some((i) => i.name === "Garimpo")).toBe(false);
});
