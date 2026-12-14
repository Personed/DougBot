import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeApprovalPortal, type PortalItem } from "@talos/adapters";
import { schema } from "@talos/db";
import { browser, createTestServer, ORIGIN, seedOrg, signUp, type TestServer } from "./harness";

// A portal post's thumbnail for the apps' Decisões rows (`portalItemThumbnail`): through a bridge, which lists no file
// of a post, the picture comes from the Review piece the post was sent from; small, cached by version, and read only
// by who reads the workspace and that file.

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

const PNG = readFileSync(join(import.meta.dir, "../../mobile/assets/images/icon.png"));

const item = (over: Partial<PortalItem>): PortalItem => ({
  client: "acme",
  id: "up-1",
  title: "Launch reel",
  type: "image",
  status: "approved",
  scheduledFor: null,
  publishedAt: null,
  createdAt: null,
  updatedAt: null,
  editor: null,
  caption: "",
  files: 1,
  video: false,
  version: 2,
  missing: [],
  released: false,
  lastNote: null,
  postUrl: null,
  link: "https://portal.example.com/i/acme/up-1",
  ...over,
});

async function start() {
  const portal = createFakeApprovalPortal({ items: [item({}), item({ id: "up-2", title: "Never reviewed" })] });
  t = await createTestServer({ approvalPortal: portal, env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}`;
  const form = new FormData();
  form.set("file", new File([PNG], "cover.png", { type: "image/png" }));
  const res = await t.app.request(`${base}/artifacts/files`, {
    method: "POST",
    headers: { cookie: owner.cookie(), origin: ORIGIN },
    body: form,
  });
  expect(res.status).toBe(201);
  const cover = ((await res.json()) as { id: string }).id;
  // The Review piece the post came from: its cover chosen, delivered to the portal as `up-1`.
  await t.db.insert(schema.videoReviews).values({
    orgId,
    channelId,
    title: "Launch",
    medium: "design",
    portalClient: "acme",
    post: { cover },
    delivery: { state: "sent", item: "up-1", at: new Date().toISOString() },
  });
  return { owner, orgId, base, cover };
}

test("a bridge post's thumbnail is its Review cover, small, and kept for good by its version", async () => {
  const { owner, base } = await start();
  const res = await owner(`${base}/portal/clients/acme/items/up-1/thumbnail?v=2`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/webp");
  expect(res.headers.get("cache-control")).toContain("immutable");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  const body = new Uint8Array(await res.arrayBuffer());
  // A list's thumbnail, never the full file.
  expect(body.length).toBeLessThan(PNG.length);
  expect(body.length).toBeLessThan(60_000);
  // Made once: the second read is the same bytes.
  const again = new Uint8Array(
    await (await owner(`${base}/portal/clients/acme/items/up-1/thumbnail?v=2`)).arrayBuffer(),
  );
  expect(again).toEqual(body);
});

test("a post with nothing to show answers 404, and the app keeps its icon", async () => {
  const { owner, base } = await start();
  const res = await owner(`${base}/portal/clients/acme/items/up-2/thumbnail`);
  expect(res.status).toBe(404);
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe("portal.no_thumbnail");
  // Another client's id doesn't reach the piece made for acme.
  expect((await owner(`${base}/portal/clients/other/items/up-1/thumbnail`)).status).toBe(404);
});

test("someone outside the workspace reads no thumbnail", async () => {
  const { base } = await start();
  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");
  const res = await stranger(`${base}/portal/clients/acme/items/up-1/thumbnail`);
  expect([403, 404]).toContain(res.status);
});
