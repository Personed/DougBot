import { afterEach, expect, test } from "bun:test";
import { createFakeZimMediaProxy, type ZimMedia } from "@talos/adapters";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

// The fixed Brazilian IP's settings (docs/adr/doug-0075-ip-fixo.md): only where the server has the credit wallet,
// turned on and off by owners and administrators, and its credentials never in an answer.

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

async function start(media: ReturnType<typeof createFakeZimMediaProxy> | null) {
  t = await createTestServer({
    ...(media ? { zimMedia: { proxy: media } as unknown as ZimMedia } : {}),
    env: { ALLOW_SIGNUP: "true" },
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  return { owner, orgId, base: `/api/app/organizations/${orgId}/fixed-ip` };
}

test("off by default; the owner turns it on and off; a member reads it and can't change it", async () => {
  const media = createFakeZimMediaProxy();
  const { owner, orgId, base } = await start(media);
  expect(await (await owner(base)).json()).toMatchObject({ available: true, on: false, status: "off", editable: true });
  const on = await owner(base, { method: "PUT", json: {} });
  expect(on.status).toBe(200);
  const text = await on.text();
  expect(JSON.parse(text)).toMatchObject({ on: true, status: "on", country: "BR", monthlyCredits: 500 });
  for (const secret of ["secret-1", "zim-1", "br1.proxy.test", "8000"]) expect(text).not.toContain(secret);
  expect(await (await owner(base)).text()).not.toContain("secret-1");

  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  expect(await (await member(base)).json()).toMatchObject({ on: true, editable: false });
  expect((await member(base, { method: "DELETE" })).status).toBe(403);
  expect((await member(base, { method: "PUT", json: {} })).status).toBe(403);

  const off = await owner(base, { method: "DELETE" });
  expect(await off.json()).toMatchObject({ on: false, status: "off" });
  expect(media.calls).toEqual(expect.arrayContaining([`on ${orgId}`, `off ${orgId}`]));
});

test("not enough credits: on, saying so; none available likewise", async () => {
  const media = createFakeZimMediaProxy({ credits: 10 });
  const { owner, base } = await start(media);
  expect(await (await owner(base, { method: "PUT", json: {} })).json()).toMatchObject({
    on: true,
    status: "no_credit",
  });
  media.failNext(409, "none_available");
  expect(await (await owner(base, { method: "PUT", json: {} })).json()).toMatchObject({ status: "none_available" });
});

test("a server without the wallet: unavailable, nothing to turn on", async () => {
  const { owner, base } = await start(null);
  expect(await (await owner(base)).json()).toMatchObject({ available: false, on: false });
  const refused = await owner(base, { method: "PUT", json: {} });
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("fixed_ip.unavailable");
});
