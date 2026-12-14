import { afterEach, expect, test } from "bun:test";
import { createApiKeyConnection, createArtifact, STARTER_APPS } from "@talos/engine";
import { fakeGithubMcp } from "../../../packages/engine/test/fake-mcp";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t?.close());

test("disabled by default: auth-config reports localApps=false and local-apps routes return 404", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });

  const owner = browser(t);
  await signUp(owner, "owner-off@example.com");
  const { orgId } = await seedOrg(owner);

  const authConfig = (await (await owner("/api/app/auth-config")).json()) as { localApps: boolean };
  expect(authConfig.localApps).toBe(false);

  const base = `/api/app/organizations/${orgId}/local-apps`;
  const appId = "la_starter_ledger__";

  for (const [method, path, payload] of [
    ["GET", base, undefined],
    ["POST", base, { artifactId: crypto.randomUUID() }],
    ["GET", `${base}/${appId}`, undefined],
    ["PATCH", `${base}/${appId}`, { name: "Renamed" }],
    ["DELETE", `${base}/${appId}`, undefined],
    ["POST", `${base}/${appId}/restore`, {}],
    ["GET", `${base}/${appId}/document`, undefined],
  ] as const) {
    const res = await owner(path, method === "GET" || method === "DELETE" ? { method } : { method, json: payload });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: "local_apps.off", message: "Mini-apps are disabled on this server" },
    });
  }

  const rpcRes = await owner(`${base}/${appId}/rpc`, {
    json: { method: "talos/state/keys", params: {} },
  });
  expect(rpcRes.status).toBe(404);
  expect(await rpcRes.json()).toEqual({
    ok: false,
    error: { code: "not_found", message: "Mini-apps are disabled on this server" },
  });
});

test("HTTP CRUD, auth/CSRF, Cache-Control on /document, starter restore, and RPC state & connectors", async () => {
  const fakeMcp = fakeGithubMcp();
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", LOCAL_APPS: "true" }, mcpConnect: fakeMcp.connect });

  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const authConfig = (await (await owner("/api/app/auth-config")).json()) as { localApps: boolean };
  expect(authConfig.localApps).toBe(true);
  const meJson = (await (await owner("/api/app/me")).json()) as { user: { id: string } };
  const ownerId = meJson.user.id;
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");

  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");

  const base = `/api/app/organizations/${orgId}/local-apps`;

  // Unauthenticated or cross-org access is rejected.
  const anon = browser(t);
  expect((await anon(base)).status).toBe(401);
  expect((await stranger(base)).status).toBe(403);

  // Listing seeds all 4 starter apps.
  const listRes = await owner(base);
  expect(listRes.status).toBe(200);
  const listJson = (await listRes.json()) as { apps: Array<{ id: string; sample: boolean }> };
  expect(listJson.apps).toHaveLength(STARTER_APPS.length);
  expect(listJson.apps.every((a) => a.sample)).toBe(true);

  // Create an HTML artifact with declared `uses` and save it as a mini-app.
  const art = await createArtifact(t.engine.artifacts, { type: "agent", agentId, channelId }, orgId, {
    title: "PR Status Board",
    channelId,
    content: {
      kind: "html",
      html: "<!doctype html><h1>PRs</h1>",
      uses: ["state", "github:pull_request_read"],
    },
  });

  const savedRes = await owner(base, { json: { artifactId: art.id } });
  expect(savedRes.status).toBe(201);
  const saved = (await savedRes.json()) as { app: { id: string; name: string }; created: boolean };
  expect(saved.created).toBe(true);
  expect(saved.app.name).toBe("PR Status Board");

  // Repeat save is idempotent (200).
  const repeatRes = await owner(base, { json: { artifactId: art.id } });
  expect(repeatRes.status).toBe(200);
  expect(((await repeatRes.json()) as { app: { id: string }; created: boolean }).created).toBe(false);

  // Rename and pin version.
  const patched = await owner(`${base}/${saved.app.id}`, {
    method: "PATCH",
    json: { name: "Release Dashboard", pinnedRev: 1 },
  });
  expect(patched.status).toBe(200);
  expect(((await patched.json()) as { app: { name: string; pinnedRev: number | null } }).app).toMatchObject({
    name: "Release Dashboard",
    pinnedRev: 1,
  });

  // Other member in the same public channel can read document with no-store Cache-Control.
  const docRes = await member(`${base}/${saved.app.id}/document`);
  expect(docRes.status).toBe(200);
  expect(docRes.headers.get("cache-control")).toBe("private, no-store");
  const docJson = (await docRes.json()) as {
    document: { html: string; rev: number; can: { state: boolean; connectors: boolean } };
  };
  expect(docJson.document.html).toContain("<h1>PRs</h1>");
  expect(docJson.document.can).toEqual({ state: true, connectors: true });

  // Non-owner member cannot rename/remove owner's app.
  expect((await member(`${base}/${saved.app.id}`, { method: "PATCH", json: { name: "Oops" } })).status).toBe(403);
  expect((await member(`${base}/${saved.app.id}`, { method: "DELETE" })).status).toBe(403);

  // State RPC over HTTP works per caller.
  expect(
    await (
      await owner(`${base}/${saved.app.id}/rpc`, {
        json: { method: "talos/state/set", params: { key: "view", value: "compact" } },
      })
    ).json(),
  ).toEqual({ ok: true, result: { key: "view", saved: true } });

  expect(
    await (
      await owner(`${base}/${saved.app.id}/rpc`, {
        json: { method: "talos/state/get", params: { key: "view" } },
      })
    ).json(),
  ).toEqual({ ok: true, result: { value: "compact" } });

  // Starter sample RPC is forbidden over HTTP, while deleting and restoring a starter works.
  const starterRpc = await owner(`${base}/la_starter_ledger__/rpc`, {
    json: { method: "talos/state/keys", params: {} },
  });
  expect(starterRpc.status).toBe(403);

  expect((await owner(`${base}/la_starter_ledger__`, { method: "DELETE" })).status).toBe(200);
  const afterStarterDelete = (await (await owner(base)).json()) as { apps: Array<{ id: string }> };
  expect(afterStarterDelete.apps.some((a) => a.id === "la_starter_ledger__")).toBe(false);

  const restored = await owner(`${base}/la_starter_ledger__/restore`, { json: {} });
  expect(restored.status).toBe(200);
  expect(((await restored.json()) as { app: { id: string } }).app.id).toBe("la_starter_ledger__");

  // Connector call end-to-end via MCP without leaking credentials.
  const ghSecret = "ghp_serverIntegrationSecret_12345";
  await createApiKeyConnection(
    { db: t.db, keyWrappers: [t.adapters.keyWrapper], publicUrl: t.config.PUBLIC_URL },
    ownerId,
    orgId,
    { connector: "github", apiKey: ghSecret },
  );

  const callRes = await member(`${base}/${saved.app.id}/rpc`, {
    json: {
      method: "talos/connectors/call",
      params: { connector: "github", tool: "pull_request_read", args: { owner: "acme", repo: "app", pullNumber: 9 } },
    },
  });
  expect(callRes.status).toBe(200);
  expect(await callRes.json()).toEqual({ ok: true, result: "PR #9: fix token refresh (checks passing)" });

  // Undeclared tool returns 403.
  const deniedRes = await member(`${base}/${saved.app.id}/rpc`, {
    json: {
      method: "talos/connectors/call",
      params: { connector: "github", tool: "merge_pull_request", args: { owner: "acme", repo: "app", pullNumber: 9 } },
    },
  });
  expect(deniedRes.status).toBe(403);
});
