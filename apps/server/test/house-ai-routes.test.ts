import { afterEach, expect, test } from "bun:test";
import type { ZimMedia } from "@talos/adapters";
import { forgetHouseBalances } from "@talos/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

// The house AI's settings (docs/adr/doug-0047-house-ai.md): only where the server has its key and the wallet; turned on
// and limited by who configures the workspace.

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  forgetHouseBalances();
  await current?.close();
});

const wallet = {
  balance: async () => ({ balance: 250 }),
  chargeAi: async () => ({ credits: 1, unpaid: 0, balance: 249, repeated: false }),
} as unknown as ZimMedia;

async function start(withKey: boolean) {
  t = await createTestServer({
    zimMedia: wallet,
    env: { ALLOW_SIGNUP: "true", ...(withKey ? { HOUSE_AI_DEEPSEEK_KEY: "sk-house" } : {}) },
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  return { owner, orgId, base: `/api/app/organizations/${orgId}/house-ai` };
}

test("with the key and the wallet: off by default, turned on with a limit by the owner, not by a member", async () => {
  const { owner, orgId, base } = await start(true);
  expect(await (await owner(base)).json()).toMatchObject({ available: true, on: false, state: "off", editable: true });
  const on = await owner(base, { method: "PUT", json: { on: true, monthlyCredits: 300 } });
  expect(on.status).toBe(200);
  expect(await on.json()).toMatchObject({ on: true, monthlyCredits: 300, state: "ready", balance: 250 });
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  expect(await (await member(base)).json()).toMatchObject({ on: true, editable: false });
  expect((await member(base, { method: "PUT", json: { on: false } })).status).toBe(403);
});

test("without the key: nothing to turn on", async () => {
  const { owner, base } = await start(false);
  expect(await (await owner(base)).json()).toMatchObject({ available: false, state: "unconfigured" });
  const refused = await owner(base, { method: "PUT", json: { on: true } });
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("house_ai.unavailable");
});
