import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { createAgent } from "@talos/engine";
import { previewLine, withSharedPreview } from "../src/http/shared-page";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

/** A bot's public link over HTTP (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10). */

const servers: TestServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

async function personWithWorkspace(server: TestServer, email: string, name: string) {
  const person = browser(server);
  await signUp(person, email);
  const made = (await (await person("/api/app/organizations", { json: { name } })).json()) as {
    organization: { id: string };
  };
  const [user] = await server.db.select().from(schema.users).where(eq(schema.users.email, email));
  if (!user) throw new Error("no user");
  return { person, orgId: made.organization.id, userId: user.id };
}

test("a bot's link is read without a session and added to another person's workspace", async () => {
  const server = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  servers.push(server);
  const ana = await personWithWorkspace(server, "ana@casa.test", "Casa");
  const agent = await createAgent(
    server.db,
    ana.userId,
    ana.orgId,
    { name: "Garimpo", handle: "garimpo", role: "Acha dores", instructions: "Leia os comentários." },
    { model: "claude-sonnet-5-5" },
  );

  const shared = await ana.person(`/api/app/organizations/${ana.orgId}/marketplace/share`, {
    json: { agentId: agent.id },
  });
  expect(shared.status).toBe(200);
  const share = (await shared.json()) as { shareId: string; url: string };
  expect(share.url).toEndWith(`/s/${share.shareId}`);

  // Anyone reads it, with no cookie at all, but only the start of its instructions; signed in, all of them.
  const page = await server.app.request(`/api/app/marketplace-share/${share.shareId}`);
  expect(page.status).toBe(200);
  const item = (await page.json()) as { name: string; preview: boolean; bot: { instructions: string } };
  expect(item.name).toBe("Garimpo");
  expect(item.preview).toBe(true);
  expect(item.bot.instructions).toBe("Leia os…");
  const whole = (await (await ana.person(`/api/app/marketplace-share/${share.shareId}`)).json()) as {
    preview: boolean;
    bot: { instructions: string };
  };
  expect(whole.preview).toBe(false);
  expect(whole.bot.instructions).toBe("Leia os comentários.");
  expect((await server.app.request("/api/app/marketplace-share/aaaaaaaaaaaaaaaaaaaaaa")).status).toBe(404);

  const rita = await personWithWorkspace(server, "rita@outra.test", "Outra");
  const added = await rita.person(`/api/app/organizations/${rita.orgId}/marketplace/shared/${share.shareId}/import`, {
    json: {},
  });
  expect(added.status).toBe(201);
  const result = (await added.json()) as { kind: string; agentId: string };
  expect(result.kind).toBe("bot");
  const [copy] = await server.db.select().from(schema.agents).where(eq(schema.agents.id, result.agentId));
  expect(copy?.orgId).toBe(rita.orgId);

  // Only the publisher or a manager ends it; then the address stops answering.
  const listingId = (
    await server.db
      .select()
      .from(schema.marketplaceListings)
      .where(eq(schema.marketplaceListings.shareId, share.shareId))
  )[0]?.id;
  expect(
    (
      await ana.person(`/api/app/organizations/${ana.orgId}/marketplace/listings/${listingId}/share`, {
        method: "DELETE",
      })
    ).status,
  ).toBe(204);
  expect((await server.app.request(`/api/app/marketplace-share/${share.shareId}`)).status).toBe(404);
});

test("the link's page carries its own preview, escaped", () => {
  const html =
    '<html lang="en"><head><title>DougBot</title><meta name="description" content="x" /><meta property="og:url" content="https://dougbot.app/" /><meta property="og:title" content="a" /><meta property="og:description" content="b" /><meta name="twitter:title" content="c" /><meta name="twitter:description" content="d" /></head></html>';
  const out = withSharedPreview(html, { title: 'Bot "<x>"', description: "Faz & acontece", url: "https://a.test/s/1" });
  expect(out).toContain("<title>Bot &quot;&lt;x&gt;&quot;</title>");
  expect(out).toContain('<meta property="og:title" content="Bot &quot;&lt;x&gt;&quot;" />');
  expect(out).toContain('<meta name="twitter:description" content="Faz &amp; acontece" />');
  expect(out).toContain('<meta property="og:url" content="https://a.test/s/1" />');
  expect(previewLine("palavra ".repeat(60), 50).length).toBeLessThanOrEqual(51);
});
