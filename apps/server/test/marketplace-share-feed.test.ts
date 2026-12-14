import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@talos/db";
import { createAgent, refreshMarketplaceFeed } from "@talos/engine";
import { marketplaceFeedSourceOf } from "../src/marketplace-feed";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

/**
 * A bot shared by link from a self-hosted server lives on DougBot's site (docs/adr/doug-0151-marketplace-feed.md,
 * addendum 2026-12-10): public with no reviewer, out of the catalog, opened and added from any other server, reported
 * to the site's operator, and ended by its publisher. One test server plays DougBot's site, two others self-hosted ones.
 */

const servers: TestServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

async function workspace(server: TestServer, email: string, name: string) {
  const person = browser(server);
  await signUp(person, email);
  const made = (await (await person("/api/app/organizations", { json: { name } })).json()) as {
    organization: { id: string };
  };
  const [user] = await server.db.select().from(schema.users).where(eq(schema.users.email, email));
  if (!user) throw new Error("no user");
  return { person, orgId: made.organization.id, user };
}

test("a self-hosted server's link lives on DougBot's site: public, unlisted, added elsewhere, reported and ended", async () => {
  const keys = keyPair();
  const site = await createTestServer({
    // People review the catalog here; a link alone needs nobody.
    env: {
      MARKETPLACE_FEED_SERVE: "true",
      MARKETPLACE_FEED_SIGNING_KEY: keys.privateKey,
      MARKETPLACE_FEED_REVIEW: "people",
    },
  });
  servers.push(site);
  const toSite = (async (url: string | URL | Request, init?: RequestInit) =>
    site.app.request(new Request(String(url), init))) as typeof fetch;
  const env = {
    ALLOW_SIGNUP: "true",
    MARKETPLACE_FEED_URL: "https://feed.example",
    MARKETPLACE_FEED_PUBLIC_KEY: keys.publicKey,
  };
  const home = await createTestServer({ env, marketplaceFeedFetch: toSite });
  const elsewhere = await createTestServer({ env, marketplaceFeedFetch: toSite });
  servers.push(home, elsewhere);

  const ana = await workspace(home, "ana@casa.test", "Casa");
  const agent = await createAgent(
    home.db,
    ana.user.id,
    ana.orgId,
    { name: "Recepção", handle: "recepcao", role: "Atende quem chega", instructions: "Cumprimente e pergunte o nome." },
    { model: "claude-sonnet-5-5" },
  );

  // "Copiar link" on the self-hosted server: the address is DougBot's site's.
  const shared = await ana.person(`/api/app/organizations/${ana.orgId}/marketplace/share`, {
    json: { agentId: agent.id },
  });
  expect(shared.status).toBe(200);
  const link = (await shared.json()) as { shareId: string; url: string; listingId: string };
  expect(link.url).toBe(`https://feed.example/s/${link.shareId}`);
  // The same id on both servers: the server's own address names the same bot.
  const [listing] = await home.db
    .select()
    .from(schema.marketplaceListings)
    .where(eq(schema.marketplaceListings.id, link.listingId));
  expect(listing?.shareId).toBe(link.shareId);
  // Copying again sends nothing new.
  const again = (await (
    await ana.person(`/api/app/organizations/${ana.orgId}/marketplace/share`, { json: { agentId: agent.id } })
  ).json()) as { shareId: string };
  expect(again.shareId).toBe(link.shareId);

  // On DougBot's site anyone opens it; the feed itself never lists it.
  const page = await site.app.request(`/api/app/marketplace-share/${link.shareId}`);
  expect(page.status).toBe(200);
  expect(((await page.json()) as { name: string }).name).toBe("Recepção");
  const feed = (await (await site.app.request("/api/marketplace-feed/v1/feed")).json()) as { body: string };
  expect((JSON.parse(Buffer.from(feed.body, "base64").toString("utf8")) as { items: unknown[] }).items).toEqual([]);

  // Another self-hosted server opens the same link through the feed and adds the bot.
  const bia = await workspace(elsewhere, "bia@longe.test", "Longe");
  const there = await bia.person(`/api/app/marketplace-share/${link.shareId}`);
  expect(there.status).toBe(200);
  expect(((await there.json()) as { bot: { handle: string } }).bot.handle).toBe("recepcao");
  const added = await bia.person(`/api/app/organizations/${bia.orgId}/marketplace/shared/${link.shareId}/import`, {
    json: {},
  });
  expect(added.status).toBe(201);
  const agentId = ((await added.json()) as { agentId: string }).agentId;
  const [copy] = await elsewhere.db.select().from(schema.agents).where(eq(schema.agents.id, agentId));
  expect(copy?.instructions).toBe("Cumprimente e pergunte o nome.");
  // Out of that server's catalog, though it keeps the copy for updates.
  const catalog = (await (await bia.person(`/api/app/organizations/${bia.orgId}/marketplace`)).json()) as {
    bots: { source: string }[];
  };
  expect(catalog.bots.filter((b) => b.source === "feed")).toEqual([]);
  const source = marketplaceFeedSourceOf(elsewhere.config, toSite);
  if (!source || !elsewhere.engine.artifacts) throw new Error("no feed source");
  await refreshMarketplaceFeed(
    { db: elsewhere.db, blobs: elsewhere.engine.artifacts.blobs, pubsub: elsewhere.adapters.pubsub },
    source,
    { force: true },
  );
  const kept = await elsewhere.db.select().from(schema.marketplaceFeedRemote);
  expect(kept.map((r) => [r.unlisted, r.shareId])).toEqual([[true, link.shareId]]);

  // A report reaches the site's operator.
  expect((await bia.person(`/api/app/marketplace-share/${link.shareId}/report`, { json: {} })).status).toBe(204);
  const [item] = await site.db.select().from(schema.marketplaceFeedItems);
  expect(item?.reportCount).toBe(1);
  expect(item?.unlisted).toBe(true);

  // The publisher ends it: the address stops answering on the site.
  const stop = await ana.person(`/api/app/organizations/${ana.orgId}/marketplace/listings/${link.listingId}/share`, {
    method: "DELETE",
  });
  expect(stop.status).toBe(204);
  expect((await site.app.request(`/api/app/marketplace-share/${link.shareId}`)).status).toBe(404);

  // Shared again, it comes back without a reviewer, under a new address.
  const back = (await (
    await ana.person(`/api/app/organizations/${ana.orgId}/marketplace/share`, { json: { agentId: agent.id } })
  ).json()) as { shareId: string; url: string };
  expect(back.url).toBe(`https://feed.example/s/${back.shareId}`);
  expect(back.shareId).not.toBe(link.shareId);
  expect((await site.app.request(`/api/app/marketplace-share/${link.shareId}`)).status).toBe(404);
  expect((await site.app.request(`/api/app/marketplace-share/${back.shareId}`)).status).toBe(200);
});

test("a server whose feed is out of reach keeps the link its own", async () => {
  const home = await createTestServer({
    env: { ALLOW_SIGNUP: "true", MARKETPLACE_FEED_URL: "https://feed.example" },
    marketplaceFeedFetch: (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch,
  });
  servers.push(home);
  const ana = await workspace(home, "ana@casa.test", "Casa");
  const agent = await createAgent(
    home.db,
    ana.user.id,
    ana.orgId,
    { name: "Recepção", handle: "recepcao", role: "Atende", instructions: "Cumprimente." },
    { model: "claude-sonnet-5-5" },
  );
  const link = (await (
    await ana.person(`/api/app/organizations/${ana.orgId}/marketplace/share`, { json: { agentId: agent.id } })
  ).json()) as { shareId: string; url: string };
  expect(link.url).toBe(`${home.config.PUBLIC_URL.replace(/\/+$/, "")}/s/${link.shareId}`);
  expect((await home.app.request(`/api/app/marketplace-share/${link.shareId}`)).status).toBe(200);
});
