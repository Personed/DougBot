import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@talos/db";
import { createAgent, publishBotToMarketplace, refreshMarketplaceFeed } from "@talos/engine";
import { createLogger } from "../src/logger";
import { marketplaceFeedSourceOf } from "../src/marketplace-feed";
import { createOperatorApp } from "../src/operator/app";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

/**
 * The Marketplace's catalog over the internet (docs/adr/doug-0151-marketplace-feed.md), end to end: one test server
 * plays TALOS's site (it serves the feed and reviews what comes in), another a self-hosted server whose workspace
 * sends a listing there and then offers the approved item.
 */

const servers: TestServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

type Catalog = {
  permissions: { canSendToFeed?: boolean };
  bots: { id: string; name: string; source: string; feed?: { state: string } }[];
};

const TOKEN = "operator-test-token-".padEnd(48, "x");
const READ_TOKEN = "operator-read-token-".padEnd(48, "y");

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

test("a self-hosted server's listing goes through TALOS's review and comes back in its own Marketplace", async () => {
  const keys = keyPair();
  const site = await createTestServer({
    env: {
      MARKETPLACE_FEED_SERVE: "true",
      MARKETPLACE_FEED_SIGNING_KEY: keys.privateKey,
      MARKETPLACE_FEED_REVIEW: "people",
    },
  });
  servers.push(site);
  const toSite = (async (url: string | URL | Request, init?: RequestInit) =>
    site.app.request(new Request(String(url), init))) as typeof fetch;
  const home = await createTestServer({
    env: {
      ALLOW_SIGNUP: "true",
      MARKETPLACE_FEED_URL: "https://feed.example",
      MARKETPLACE_FEED_PUBLIC_KEY: keys.publicKey,
    },
    marketplaceFeedFetch: toSite,
  });
  servers.push(home);

  const owner = browser(home);
  await signUp(owner, "dona@casa.test");
  const made = (await (await owner("/api/app/organizations", { json: { name: "Casa" } })).json()) as {
    organization: { id: string };
  };
  const orgId = made.organization.id;
  const [user] = await home.db.select().from(schema.users).where(eq(schema.users.email, "dona@casa.test"));
  if (!user) throw new Error("no user");
  const agent = await createAgent(
    home.db,
    user.id,
    orgId,
    { name: "Recepção", handle: "recepcao", role: "Atende quem chega", instructions: "Cumprimente e pergunte o nome." },
    { model: "claude-sonnet-5-5" },
  );
  const listing = await publishBotToMarketplace(home.db, user.id, orgId, { agentId: agent.id, name: "Recepção" });

  const before = (await (await owner(`/api/app/organizations/${orgId}/marketplace`)).json()) as Catalog;
  expect(before.permissions.canSendToFeed).toBe(true);

  const sent = await owner(`/api/app/organizations/${orgId}/marketplace/listings/${listing.id}/feed`, { json: {} });
  expect(sent.status).toBe(200);
  expect(((await sent.json()) as { state: string }).state).toBe("pending");

  // TALOS's site: only the full operator token reads the queue.
  const operator = createOperatorApp(
    { db: site.db, config: site.config, version: "test", log: createLogger("error") },
    TOKEN,
    READ_TOKEN,
  );
  const op = (path: string, init: { token?: string; json?: unknown } = {}) =>
    operator.request(`/api/operator/v1${path}`, {
      method: init.json === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${init.token ?? TOKEN}`, "content-type": "application/json" },
      ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
    });
  expect((await op("/review/marketplace-feed/submissions", { token: READ_TOKEN })).status).toBe(403);
  const queueRes = await op("/review/marketplace-feed/submissions");
  if (queueRes.status !== 200) throw new Error(`queue ${queueRes.status} ${await queueRes.text()}`);
  const queue = (await queueRes.json()) as {
    submissions: { id: string; name: string; payload: { instructions: string }; fromUrl: string | null }[];
  };
  expect(queue.submissions).toHaveLength(1);
  const [submission] = queue.submissions;
  expect(submission?.payload.instructions).toBe("Cumprimente e pergunte o nome.");
  expect(submission?.fromUrl).toBe(new URL(home.config.PUBLIC_URL).origin);
  const approved = await op(`/review/marketplace-feed/submissions/${submission?.id}/approve`, { json: {} });
  expect(approved.status).toBe(200);
  expect((await op(`/review/marketplace-feed/submissions/${submission?.id}/approve`, { json: {} })).status).toBe(409);

  // The feed is public and signed.
  const feed = await site.app.request("/api/marketplace-feed/v1/feed");
  expect(feed.status).toBe(200);
  expect(Object.keys((await feed.json()) as object).sort()).toEqual(["body", "keyId", "signature"]);

  // The self-hosted server reads it, as its workers would, and every workspace there offers the item.
  const source = marketplaceFeedSourceOf(home.config, toSite);
  if (!source || !home.engine.artifacts) throw new Error("no feed source");
  const read = await refreshMarketplaceFeed(
    { db: home.db, blobs: home.engine.artifacts.blobs, pubsub: home.adapters.pubsub },
    source,
    { force: true },
  );
  expect(read.outcome).toBe("updated");
  const after = (await (await owner(`/api/app/organizations/${orgId}/marketplace`)).json()) as Catalog;
  // Its own workspace sees its listing once, not again as the feed's copy.
  expect(after.bots.filter((b) => b.source === "feed")).toHaveLength(0);
  const mine = after.bots.find((b) => b.id === listing.itemId);
  expect(mine?.feed?.state).toBe("approved");
  // Another workspace there, which doesn't see the listing, gets it from the feed.
  const other = browser(home);
  await signUp(other, "vizinha@casa.test");
  const theirs = (await (await other("/api/app/organizations", { json: { name: "Vizinha" } })).json()) as {
    organization: { id: string };
  };
  const seen = (await (await other(`/api/app/organizations/${theirs.organization.id}/marketplace`)).json()) as Catalog;
  expect(seen.bots.find((b) => b.source === "feed")?.name).toBe("Recepção");
});

test("by default a listing sent to the feed is live at once, signed with its publisher's name, on every server", async () => {
  const keys = keyPair();
  const site = await createTestServer({
    env: { MARKETPLACE_FEED_SERVE: "true", MARKETPLACE_FEED_SIGNING_KEY: keys.privateKey },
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

  const owner = browser(home);
  await signUp(owner, "ana@casa.test");
  const orgId = (
    (await (await owner("/api/app/organizations", { json: { name: "Casa" } })).json()) as {
      organization: { id: string };
    }
  ).organization.id;
  const [user] = await home.db.select().from(schema.users).where(eq(schema.users.email, "ana@casa.test"));
  if (!user) throw new Error("no user");
  const agent = await createAgent(
    home.db,
    user.id,
    orgId,
    { name: "Recepção", handle: "recepcao", role: "Atende quem chega", instructions: "Cumprimente e pergunte o nome." },
    { model: "claude-sonnet-5-5" },
  );
  const listing = await publishBotToMarketplace(home.db, user.id, orgId, {
    agentId: agent.id,
    name: "Recepção",
    description: "Recebe quem chega e anota o nome.",
  });
  expect(listing.authorName).toBe(user.name);

  const sent = await owner(`/api/app/organizations/${orgId}/marketplace/listings/${listing.id}/feed`, { json: {} });
  expect(sent.status).toBe(200);
  expect(((await sent.json()) as { state: string }).state).toBe("approved");
  const [state] = await home.db.select().from(schema.instanceMarketplaceFeed);
  expect(state?.dueAt.getTime()).toBeLessThanOrEqual(Date.now());

  // A server that never saw it reads the feed and offers it, with its description and signature.
  const source = marketplaceFeedSourceOf(elsewhere.config, toSite);
  if (!source || !elsewhere.engine.artifacts) throw new Error("no feed source");
  const read = await refreshMarketplaceFeed(
    { db: elsewhere.db, blobs: elsewhere.engine.artifacts.blobs, pubsub: elsewhere.adapters.pubsub },
    source,
    { force: true },
  );
  expect(read.outcome).toBe("updated");
  const reader = browser(elsewhere);
  await signUp(reader, "bia@longe.test");
  const theirs = (
    (await (await reader("/api/app/organizations", { json: { name: "Longe" } })).json()) as {
      organization: { id: string };
    }
  ).organization.id;
  const catalog = (await (await reader(`/api/app/organizations/${theirs}/marketplace`)).json()) as {
    bots: { name: string; source: string; description: string; authorName: string }[];
  };
  expect(catalog.bots.find((b) => b.source === "feed")).toMatchObject({
    name: "Recepção",
    description: "Recebe quem chega e anota o nome.",
    authorName: user.name,
  });
});

test("a server without the signing key serves no feed, and one that reads none can't send", async () => {
  const site = await createTestServer({ env: { MARKETPLACE_FEED_SERVE: "true", ALLOW_SIGNUP: "true" } });
  servers.push(site);
  expect((await site.app.request("/api/marketplace-feed/v1/feed")).status).toBe(503);

  const bad = await site.app.request("/api/marketplace-feed/v1/submissions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: "short", content: {} }),
  });
  expect(bad.status).toBe(400);

  const plain = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  servers.push(plain);
  expect((await plain.app.request("/api/marketplace-feed/v1/feed")).status).toBe(404);
  const owner = browser(plain);
  await signUp(owner, "solo@casa.test");
  const made = (await (await owner("/api/app/organizations", { json: { name: "Solo" } })).json()) as {
    organization: { id: string };
  };
  const catalog = (await (await owner(`/api/app/organizations/${made.organization.id}/marketplace`)).json()) as Catalog;
  expect(catalog.permissions.canSendToFeed).toBe(false);
});
