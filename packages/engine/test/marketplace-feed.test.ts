import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@talos/db";
import {
  approveFeedSubmission,
  buildFeedBody,
  checkFeedContent,
  createAgent,
  createOrganization,
  FeedError,
  feedLinkBody,
  feedSubmissionStatus,
  getAgent,
  importMarketplaceBot,
  listFeedSubmissions,
  listMarketplaceCatalog,
  type MarketplaceDeps,
  type MarketplaceFeedSource,
  marketplaceOriginForAgent,
  openFeed,
  openFeedLink,
  publishBotToMarketplace,
  publishMarketplaceListingVersion,
  receiveFeedSubmission,
  refreshMarketplaceFeed,
  rejectFeedSubmission,
  setFeedItemState,
  signFeed,
  signFeedLink,
  submitListingToFeed,
  TALOS_FEED_PUBLIC_KEY,
  updateAgent,
  ValidationError,
  withdrawOwnFeedItem,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const mpDeps = (fx: Fixture): MarketplaceDeps => ({ db: fx.db, blobs: fx.artifactDeps.blobs, pubsub: fx.pubsub });

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

const local: MarketplaceFeedSource = { kind: "local" };

async function publishedBot(fx: Fixture, instructions = "Answer every lead within the hour.") {
  const agent = await createAgent(
    fx.db,
    fx.owner.id,
    fx.org.id,
    { name: "Lead Bot", handle: "leadbot", role: "Sales follow-up", instructions },
    { model: "claude-sonnet-5-5" },
  );
  const listing = await publishBotToMarketplace(fx.db, fx.owner.id, fx.org.id, {
    agentId: agent.id,
    name: "Lead Bot",
    summary: "Follows up every lead",
    category: "sales",
  });
  return { agent, listing };
}

describe("the feed's signature", () => {
  test("a feed opens only with the key that signed it, and only as it was signed", async () => {
    f = await setup();
    const { privateKey, publicKey } = keyPair();
    const body = await buildFeedBody(f.db);
    const signed = signFeed(body, privateKey);
    expect(openFeed(signed, publicKey).revision).toBe(body.revision);

    const other = keyPair();
    expect(() => openFeed(signed, other.publicKey)).toThrow(FeedError);
    expect(() => openFeed(signed, TALOS_FEED_PUBLIC_KEY)).toThrow(FeedError);

    const tampered = JSON.parse(Buffer.from(signed.body, "base64").toString("utf8"));
    tampered.items.push({ id: crypto.randomUUID() });
    const forged = { ...signed, body: Buffer.from(JSON.stringify(tampered)).toString("base64") };
    expect(() => openFeed(forged, publicKey)).toThrow("bad_signature");
  });

  test("a submission that looks like a credential, or the reserved author, is refused", async () => {
    f = await setup();
    const content = {
      kind: "skill",
      slug: "leaky",
      name: "Leaky",
      authorName: "Someone",
      // Built at run time: a key-shaped literal would stop the source offer (doug-0125).
      payload: { slug: "leaky", description: "", body: `use ${["sk", "ant", "api03"].join("-")}-${"A".repeat(40)}` },
    };
    expect(() => checkFeedContent(content, { secrets: true })).toThrow(ValidationError);
    const reserved = {
      ...content,
      authorName: "TALOS",
      payload: { slug: "fine", description: "", body: "Be kind." },
    };
    await expect(receiveFeedSubmission(f.db, { key: "k".repeat(40), content: reserved })).rejects.toThrow("reserved");
  });
});

describe("a listing on its way to every server", () => {
  test("with automatic review it is live at once; an item a person withdrew waits for one again", async () => {
    f = await setup();
    const auto: MarketplaceFeedSource = { kind: "local", review: "auto" };
    const { agent, listing } = await publishedBot(f);

    const sent = await submitListingToFeed({ db: f.db }, auto, f.owner.id, f.org.id, listing.id);
    expect(sent.state).toBe("approved");
    expect(await listFeedSubmissions(f.db)).toHaveLength(0);
    const [item] = (await buildFeedBody(f.db)).items;
    expect(item?.authorName).toBe(listing.authorName);
    if (!item) throw new Error("no item");

    // A person takes it down: its author's next version doesn't put it back on its own.
    await setFeedItemState(f.db, item.id, "withdrawn");
    await updateAgent(f.db, f.owner.id, f.org.id, agent.id, { instructions: "Answer within ten minutes." });
    const next = await publishMarketplaceListingVersion(f.db, f.owner.id, f.org.id, listing.id);
    const again = await submitListingToFeed({ db: f.db }, auto, f.owner.id, f.org.id, next.id);
    expect(again.state).toBe("pending");
    expect((await buildFeedBody(f.db)).items).toHaveLength(0);
  });

  test("sent, reviewed, read by the servers, installed, and its next version reaches the install", async () => {
    f = await setup();
    const deps = mpDeps(f);
    const { agent, listing } = await publishedBot(f);

    const sent = await submitListingToFeed({ db: f.db }, local, f.owner.id, f.org.id, listing.id);
    expect(sent.state).toBe("pending");
    const [queued] = await listFeedSubmissions(f.db);
    expect(queued?.name).toBe("Lead Bot");
    expect(queued?.updates).toBeNull();

    // Nothing reaches the servers before a person approves it.
    expect((await refreshMarketplaceFeed(deps, local, { force: true })).items).toBe(0);
    if (!queued) throw new Error("no submission");
    await approveFeedSubmission(f.db, queued.id);
    const read = await refreshMarketplaceFeed(deps, local, { force: true });
    expect(read.outcome).toBe("updated");
    expect(read.items).toBe(1);

    // Another workspace offers it as a feed item and installs it.
    const { organization: other } = await createOrganization(f.db, f.owner.id, { name: "Other" });
    const catalog = await listMarketplaceCatalog(f.db, f.owner.id, other.id, { feed: true });
    const offered = catalog.bots.find((b) => b.source === "feed");
    expect(offered?.name).toBe("Lead Bot");
    expect(offered?.version).toBe(1);
    expect(catalog.permissions.canSendToFeed).toBe(true);
    if (!offered) throw new Error("no feed bot");
    const installed = await importMarketplaceBot(deps, f.owner.id, other.id, offered.id);
    expect(installed.agent.marketplaceSource?.source).toBe("feed");

    // The listing's own workspace sees where its submission stands, once the servers asked.
    const mine = await listMarketplaceCatalog(f.db, f.owner.id, f.org.id, { feed: true });
    expect(mine.bots.find((b) => b.id === listing.itemId)?.feed?.state).toBe("approved");

    // A new version: sent again by its key, approved, and the install follows it with automatic updates.
    await updateAgent(f.db, f.owner.id, f.org.id, agent.id, { instructions: "Answer every lead within ten minutes." });
    const v2 = await publishMarketplaceListingVersion(f.db, f.owner.id, f.org.id, listing.id);
    expect(v2.version).toBe(2);
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "marketplace.feed_submit"));
    expect(jobs).toHaveLength(1);
    await submitListingToFeed({ db: f.db }, local, null, f.org.id, listing.id);
    const [update] = await listFeedSubmissions(f.db);
    expect(update?.updates?.version).toBe(1);
    if (!update) throw new Error("no update");
    expect((await approveFeedSubmission(f.db, update.id)).version).toBe(2);
    expect((await refreshMarketplaceFeed(deps, local, { force: true })).synced).toBe(1);
    const after = await getAgent(f.db, other.id, installed.agent.id);
    expect(after?.instructions).toBe("Answer every lead within ten minutes.");

    // Withdrawn: gone from every Marketplace, and the install reads its source removed.
    if (!offered) throw new Error("unreachable");
    await setFeedItemState(f.db, offered.id.slice("feed-".length), "withdrawn");
    await refreshMarketplaceFeed(deps, local, { force: true });
    const gone = await listMarketplaceCatalog(f.db, f.owner.id, other.id);
    expect(gone.bots.some((b) => b.source === "feed")).toBe(false);
    const row = await f.db.select().from(schema.agents).where(eq(schema.agents.id, installed.agent.id));
    const origin = row[0] ? await marketplaceOriginForAgent(f.db, other.id, row[0]) : null;
    expect(origin?.status).toBe("source_removed");
  });

  test("a refused submission tells its publisher why, and a member who isn't its publisher can't send it", async () => {
    f = await setup();
    const { listing } = await publishedBot(f);
    await submitListingToFeed({ db: f.db }, local, f.owner.id, f.org.id, listing.id);
    const [queued] = await listFeedSubmissions(f.db);
    if (!queued) throw new Error("no submission");
    await rejectFeedSubmission(f.db, queued.id, "Too close to an item already in the catalog.");

    const [row] = await f.db
      .select()
      .from(schema.marketplaceListings)
      .where(eq(schema.marketplaceListings.id, listing.id));
    if (!row?.feedKey) throw new Error("no key");
    const status = await feedSubmissionStatus(f.db, row.feedKey);
    expect(status?.state).toBe("rejected");
    expect(status?.note).toBe("Too close to an item already in the catalog.");

    await expect(submitListingToFeed({ db: f.db }, null, f.owner.id, f.org.id, listing.id)).rejects.toThrow(
      "reads no Marketplace feed",
    );
  });
});

describe("a server that reads the feed over the internet", () => {
  test("reads a signed feed, refuses a forged or an older one, and keeps what it had", async () => {
    f = await setup();
    const deps = mpDeps(f);
    const keys = keyPair();
    const { listing } = await publishedBot(f);
    await submitListingToFeed({ db: f.db }, local, f.owner.id, f.org.id, listing.id);
    const [queued] = await listFeedSubmissions(f.db);
    if (!queued) throw new Error("no submission");
    await approveFeedSubmission(f.db, queued.id);

    let served = signFeed(await buildFeedBody(f.db, new Date("2026-12-07T10:00:00Z")), keys.privateKey);
    const asked: string[] = [];
    const fakeFetch = (async (url: string | URL | Request) => {
      asked.push(String(url));
      if (!String(url).endsWith("/feed")) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify(served), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const remote: MarketplaceFeedSource = {
      kind: "remote",
      url: "https://feed.example",
      publicKey: keys.publicKey,
      fetch: fakeFetch,
    };

    expect((await refreshMarketplaceFeed(deps, remote, { force: true })).outcome).toBe("updated");
    expect(asked[0]).toBe("https://feed.example/api/marketplace-feed/v1/feed");
    expect(await f.db.select().from(schema.marketplaceFeedRemote)).toHaveLength(1);

    // Not due again before the hour.
    expect((await refreshMarketplaceFeed(deps, remote)).outcome).toBe("not_due");

    // A feed signed by another key changes nothing.
    served = signFeed(await buildFeedBody(f.db), keyPair().privateKey);
    expect((await refreshMarketplaceFeed(deps, remote, { force: true })).outcome).toBe("bad_signature");
    expect(await f.db.select().from(schema.marketplaceFeedRemote)).toHaveLength(1);

    // An older feed, even well signed, is refused: nobody puts an earlier catalog back.
    const empty = { format: 1, issuedAt: "2026-12-01T00:00:00Z", revision: "x", items: [] };
    served = signFeed(empty, keys.privateKey);
    expect((await refreshMarketplaceFeed(deps, remote, { force: true })).outcome).toBe("stale");
    expect(await f.db.select().from(schema.marketplaceFeedRemote)).toHaveLength(1);
  });
});

describe("a link alone on the feed's site (addendum 2026-12-10)", () => {
  test("is live with no reviewer, out of the feed, signed by itself; listed once, it stays listed", async () => {
    f = await setup();
    // People review the catalog: the link needs nobody.
    const people: MarketplaceFeedSource = { kind: "local", review: "people" };
    const { listing } = await publishedBot(f);
    const proposed = "A".repeat(22);
    const sent = await submitListingToFeed({ db: f.db }, people, f.owner.id, f.org.id, listing.id, new Date(), {
      unlisted: true,
      shareId: proposed,
    });
    expect(sent).toMatchObject({ state: "approved", unlisted: true, shareId: proposed });
    expect((await buildFeedBody(f.db)).items).toHaveLength(0);

    const { privateKey, publicKey } = keyPair();
    const body = await feedLinkBody(f.db, proposed);
    if (!body) throw new Error("no link");
    const signed = signFeedLink(body, privateKey);
    expect(openFeedLink(signed, publicKey, proposed).item.name).toBe("Lead Bot");
    // Another link's id, or the link read as a feed, is refused.
    expect(() => openFeedLink(signed, publicKey, "B".repeat(22))).toThrow(FeedError);
    expect(() => openFeed(signed, publicKey)).toThrow(FeedError);

    // Sent to the catalog, it waits for a person; approved, it is listed for good.
    const toCatalog = await submitListingToFeed({ db: f.db }, people, f.owner.id, f.org.id, listing.id, new Date(), {
      unlisted: false,
    });
    expect(toCatalog.state).toBe("pending");
    const [pending] = await listFeedSubmissions(f.db);
    if (!pending) throw new Error("no submission");
    await approveFeedSubmission(f.db, pending.id);
    expect((await buildFeedBody(f.db)).items).toHaveLength(1);
    const key = (
      await f.db.select().from(schema.marketplaceListings).where(eq(schema.marketplaceListings.id, listing.id))
    )[0]?.feedKey;
    if (!key) throw new Error("no key");
    // The publisher can't take a listed item down by its key; the link still names it.
    expect(await withdrawOwnFeedItem(f.db, key)).toBe(false);
    expect((await feedLinkBody(f.db, proposed))?.unlisted).toBe(false);
  });

  test("a link the operator took down waits for a person when shared again", async () => {
    f = await setup();
    const { listing } = await publishedBot(f);
    const sent = await submitListingToFeed({ db: f.db }, local, f.owner.id, f.org.id, listing.id, new Date(), {
      unlisted: true,
    });
    if (!sent.itemId) throw new Error("no item");
    await setFeedItemState(f.db, sent.itemId, "withdrawn");
    await f.db
      .update(schema.marketplaceListings)
      .set({ feedSubmission: null })
      .where(eq(schema.marketplaceListings.id, listing.id));
    const again = await submitListingToFeed({ db: f.db }, local, f.owner.id, f.org.id, listing.id, new Date(), {
      unlisted: true,
    });
    expect(again.state).toBe("pending");
  });
});
