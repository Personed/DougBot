import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  createAgent,
  createOrganization,
  ForbiddenError,
  importMarketplaceBot,
  importSharedMarketplaceItem,
  listMarketplaceCatalog,
  NotFoundError,
  publishBotToMarketplace,
  runMarketplaceListingSync,
  SHARE_ID_PATTERN,
  saveSkill,
  setAgentSkills,
  sharedMarketplaceItem,
  shareMarketplaceListing,
  shareMarketplaceSource,
  unshareMarketplaceListing,
} from "../src";
import { addMember, addUser, type Fixture, setup } from "./fixtures";

/** A bot's or a skill's public link (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const mpDeps = () => ({ db: f.db, blobs: f.artifactDeps.blobs, pubsub: f.pubsub });

async function botWithSkill() {
  const agent = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Garimpo", handle: "garimpo", role: "Finds pain points", instructions: "Read the comments and report." },
    { model: "claude-sonnet-5-5" },
  );
  const skill = await saveSkill(mpDeps(), f.owner.id, f.org.id, {
    name: "ler-comentarios",
    description: "Reads the top comments of a video.",
    body: "# Comments\n\nRead the top 50.",
    metadata: {},
    source: "manual",
  });
  await setAgentSkills(f.db, f.owner.id, f.org.id, agent.id, [{ skillId: skill.id, enabled: true }]);
  return { agent, skill };
}

/** Someone outside the workspace, with a workspace of their own. */
async function stranger() {
  const user = await addUser(f.db, "rita");
  const { organization } = await createOrganization(f.db, user.id, { name: "Rita's" });
  return { user, org: organization };
}

describe("marketplace share links", () => {
  test("a bot shared by link shows to anyone and is added to another workspace", async () => {
    f = await setup();
    const { agent } = await botWithSkill();

    const share = await shareMarketplaceSource({ db: f.db }, f.owner.id, f.org.id, { agentId: agent.id });
    expect(share.kind).toBe("bot");
    expect(SHARE_ID_PATTERN.test(share.shareId)).toBe(true);
    // Sharing again keeps the same address.
    expect((await shareMarketplaceSource({ db: f.db }, f.owner.id, f.org.id, { agentId: agent.id })).shareId).toBe(
      share.shareId,
    );

    const page = await sharedMarketplaceItem({ db: f.db }, share.shareId);
    expect(page?.name).toBe("Garimpo");
    expect(page?.bot?.instructions).toBe("Read the comments and report.");
    expect(page?.bot?.skills.map((s) => s.slug)).toEqual(["ler-comentarios"]);
    // The page never names the workspace or the people in it.
    expect(JSON.stringify(page)).not.toContain(f.org.id);
    expect(JSON.stringify(page)).not.toContain(f.owner.id);

    // The listing stays inside its workspace's Marketplace: another workspace's catalog doesn't list it.
    const other = await stranger();
    const catalog = await listMarketplaceCatalog(f.db, other.user.id, other.org.id);
    expect(catalog.bots.some((b) => b.id === `listing-${share.listingId}`)).toBe(false);
    // Its id alone imports nothing: only the link does.
    await expect(
      importMarketplaceBot(mpDeps(), other.user.id, other.org.id, `listing-${share.listingId}`),
    ).rejects.toBeInstanceOf(NotFoundError);

    const added = await importSharedMarketplaceItem(mpDeps(), other.user.id, other.org.id, share.shareId);
    expect(added.kind).toBe("bot");
    if (added.kind !== "bot") throw new Error("unreachable");
    expect(added.result.agent.orgId).toBe(other.org.id);
    expect(added.result.agent.instructions).toBe("Read the comments and report.");
    expect(added.result.skills.map((s) => s.name)).toEqual(["ler-comentarios"]);
    expect((await sharedMarketplaceItem({ db: f.db }, share.shareId))?.installCount).toBe(1);

    // The owner's catalog shows the link.
    const own = await listMarketplaceCatalog(f.db, f.owner.id, f.org.id);
    expect(own.bots.find((b) => b.id === `listing-${share.listingId}`)?.shareId).toBe(share.shareId);
  });

  test("a changed bot is published again before its link is handed out, and updates follow the link", async () => {
    f = await setup();
    const { agent } = await botWithSkill();
    const first = await shareMarketplaceSource({ db: f.db }, f.owner.id, f.org.id, { agentId: agent.id });
    const other = await stranger();
    const added = await importSharedMarketplaceItem(mpDeps(), other.user.id, other.org.id, first.shareId);
    if (added.kind !== "bot") throw new Error("unreachable");

    await f.db
      .update(schema.agents)
      .set({ instructions: "Read the comments, then the replies." })
      .where(eq(schema.agents.id, agent.id));
    const again = await shareMarketplaceSource({ db: f.db }, f.owner.id, f.org.id, { agentId: agent.id });
    expect(again).toEqual(first);
    const page = await sharedMarketplaceItem({ db: f.db }, first.shareId);
    expect(page?.version).toBe(2);
    expect(page?.bot?.instructions).toBe("Read the comments, then the replies.");

    // The new version reaches the copy added through the link, though the listing is the workspace's own (`org`).
    await runMarketplaceListingSync(mpDeps(), first.listingId);
    const [copy] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, added.result.agent.id));
    expect(copy?.instructions).toBe("Read the comments, then the replies.");
  });

  test("a revoked link stops answering, and only the publisher or a manager shares", async () => {
    f = await setup();
    const { agent } = await botWithSkill();
    const listing = await publishBotToMarketplace(f.db, f.owner.id, f.org.id, { agentId: agent.id });
    const member = await addMember(f.db, f.org.id, "member", "joao");
    await expect(shareMarketplaceListing({ db: f.db }, member.id, f.org.id, listing.id)).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    const share = await shareMarketplaceListing({ db: f.db }, f.owner.id, f.org.id, listing.id);
    await unshareMarketplaceListing({ db: f.db }, f.owner.id, f.org.id, listing.id);
    expect(await sharedMarketplaceItem({ db: f.db }, share.shareId)).toBeNull();
    const other = await stranger();
    await expect(
      importSharedMarketplaceItem(mpDeps(), other.user.id, other.org.id, share.shareId),
    ).rejects.toBeInstanceOf(NotFoundError);

    // A new link is a new address: the old one never comes back.
    const next = await shareMarketplaceListing({ db: f.db }, f.owner.id, f.org.id, listing.id);
    expect(next.shareId).not.toBe(share.shareId);

    // A closed workspace's links stop answering too.
    await f.db.update(schema.organizations).set({ standing: "suspended" }).where(eq(schema.organizations.id, f.org.id));
    expect(await sharedMarketplaceItem({ db: f.db }, next.shareId)).toBeNull();
    expect(await sharedMarketplaceItem({ db: f.db }, "not-a-share-id")).toBeNull();
  });

  test("a skill shared by link goes to the agents the person picks", async () => {
    f = await setup();
    const { skill } = await botWithSkill();
    const share = await shareMarketplaceSource({ db: f.db }, f.owner.id, f.org.id, { skillId: skill.id });
    expect((await sharedMarketplaceItem({ db: f.db }, share.shareId))?.skill?.body).toBe(
      "# Comments\n\nRead the top 50.",
    );

    const other = await stranger();
    const theirs = await createAgent(
      f.db,
      other.user.id,
      other.org.id,
      { name: "Bia", handle: "bia", role: "Research" },
      { model: "claude-sonnet-5-5" },
    );
    const added = await importSharedMarketplaceItem(mpDeps(), other.user.id, other.org.id, share.shareId, {
      agentIds: [theirs.id],
    });
    if (added.kind !== "skill") throw new Error("unreachable");
    const [row] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, added.result.skill.id));
    expect(row?.orgId).toBe(other.org.id);
    expect(added.result.assignedAgentIds).toEqual([theirs.id]);
  });
});
