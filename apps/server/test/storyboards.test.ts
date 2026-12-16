import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { createArtifact, createFileArtifact, deleteArtifact } from "@talos/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

test("an existing or trashed media reference is never used by storyboard previews", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const asOwner = browser(t);
  await signUp(asOwner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(asOwner);
  const { user } = (await (await asOwner("/api/app/me")).json()) as { user: { id: string } };
  const actor = { type: "person" as const, userId: user.id };
  const deps = t.engine.artifacts;
  deps.storyboard = {
    render: async () => {
      throw new Error("the unsupported asset must never reach the renderer");
    },
  };
  const asset = await createFileArtifact(deps, actor, orgId, {
    title: "Reference image",
    name: "reference.png",
    bytes: new Uint8Array([1, 2, 3]),
    channelId,
  });
  const org = `/api/app/organizations/${orgId}`;
  const file = `${org}/artifacts/${asset.id}`;
  const source = await createArtifact(deps, actor, orgId, {
    title: "Storyboard with a media reference",
    channelId,
    content: {
      kind: "block",
      spec: {
        parts: [
          {
            type: "timeline",
            items: [{ time: "0–2", text: "Opening" }],
            previewUrl: `https://example.test${file}/file`,
          },
        ],
      },
    },
  });
  const preview = `${org}/blocks/${source.id}/storyboard`;
  const review = `${preview}/review?version=1&part=parts.0`;

  for (const deleted of [false, true]) {
    if (deleted) await deleteArtifact(deps, user.id, orgId, asset.id);
    expect((await asOwner(file)).status).toBe(deleted ? 404 : 200);
    const res = await asOwner(review);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "storyboard.unsupported_media" } });
  }
  expect((await asOwner(`${org}/artifacts/${source.id}`)).status).toBe(200);
  expect(
    await t.db.select().from(schema.storyboardPreviews).where(eq(schema.storyboardPreviews.sourceId, source.id)),
  ).toHaveLength(0);
});
