import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { browser, createTestServer, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

/** The lab path for cheap models (docs/adr/doug-0109-cheap-models-lab-path.md): off by default, set by who manages. */

let t: TestServer;
afterEach(() => t.close());

const RUNNER = {
  hostname: "mac",
  os: "darwin",
  arch: "arm64",
  version: "0.5.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/w/agentes",
};

interface LabAgent {
  on: boolean;
  optedOut: boolean;
  model: string | null;
  reason?: string;
  detail?: string;
  mode: string;
}

test("the lab-path switches over the API: the agent's and the workspace's, who may set them, what they say, what they audit", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, reply: () => ({ chunks: ["ok"] }) });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const member = browser(t);
  await signUp(member, "bia@example.com");
  const { url } = (await (
    await api("/invitations", { json: { email: "bia@example.com", role: "member" } })
  ).json()) as {
    url: string;
  };
  await member(`/api/app/invitations/${url.split("/invite/")[1]}/accept`, { json: {} });
  const asBia = (path: string, init?: Parameters<typeof member>[1]) =>
    member(`/api/app/organizations/${orgId}${path}`, init);
  const at = `/agents/${agentId}/lab-path`;

  // Off by default, and a model nobody measured there says so.
  expect(await (await api(at)).json()).toEqual({
    on: false,
    optedOut: false,
    model: null,
    reason: "no_model",
    mode: "off",
  });
  expect(await (await api("/lab-path")).json()).toEqual({ server: "off", workspace: null, mode: "off" });
  expect((await asBia(at)).status).toBe(403);
  expect((await asBia(at, { method: "PUT", json: { on: true } })).status).toBe(403);
  expect((await api(at, { method: "PUT", json: { on: "yes" } })).status).toBe(400);
  // Turning it on says where the words go: without the acknowledgement it is refused before anything else is looked at.
  const unsaid = await api(at, { method: "PUT", json: { on: true } });
  expect(unsaid.status).toBe(400);
  expect(await unsaid.json()).toMatchObject({ error: { code: "lab_path.acknowledge" } });
  const refused = await api(at, { method: "PUT", json: { on: true, acknowledge: true } });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({
    error: { code: "lab_path.unavailable", params: { reason: "no_model" } },
  });

  // The agent on DeepSeek V4.1 Flash, on a computer that runs OpenCode.
  const key = (await (
    await api("/credentials", { json: { provider: "deepseek", label: "ds", apiKey: "sk-deepseek-test-1234567890" } })
  ).json()) as { id: string };
  expect(
    (await api(`/agents/${agentId}`, { method: "PATCH", json: { model: "deepseek-flash", credentialId: key.id } }))
      .status,
  ).toBe(200);
  const mac = await pairComputer(t, api, { ...RUNNER, exec: true }, { name: "mac" });
  await t.db
    .update(schema.machines)
    .set({
      online: true,
      lastSeenAt: new Date(),
      executors: { opencode: { version: "1.19.5" }, detectedAt: new Date().toISOString() },
    })
    .where(eq(schema.machines.id, mac.machineId));
  await t.db.update(schema.agents).set({ machineId: mac.machineId }).where(eq(schema.agents.id, agentId));

  expect(await (await api(at)).json()).toEqual({
    on: false,
    optedOut: false,
    model: "opencode/deepseek-v4.1-flash-free",
    mode: "off",
  });
  const on = await api(at, { method: "PUT", json: { on: true, acknowledge: true } });
  expect(on.status).toBe(200);
  expect((await on.json()) as LabAgent).toMatchObject({ on: true, model: "opencode/deepseek-v4.1-flash-free" });
  // The apps read it as what it is: an OpenCode agent, on a model of its free tier.
  const brain = (await (await api(`/agents/${agentId}/brain`)).json()) as { brain: string; model: string | null };
  expect(brain).toMatchObject({ brain: "opencode", model: "opencode/deepseek-v4.1-flash-free" });
  expect(await (await api(`/agents/${agentId}/cli-session`)).json()).toEqual({ on: true, access: "full" });

  const back = await api(at, { method: "PUT", json: { on: false } });
  expect(await back.json()).toMatchObject({ on: false, optedOut: true });
  expect(await (await api(`/agents/${agentId}/brain`)).json()).toMatchObject({ brain: "model" });

  // The workspace's: who manages agents sets it, `free` or `off` or none, and `apply` moves what can be moved.
  expect((await asBia("/lab-path")).status).toBe(200);
  expect((await asBia("/lab-path", { method: "PUT", json: { workspace: "free" } })).status).toBe(403);
  expect((await asBia("/lab-path/apply", { method: "POST", json: {} })).status).toBe(403);
  expect((await api("/lab-path", { method: "PUT", json: { workspace: "any" } })).status).toBe(400);
  const unsaidFree = await api("/lab-path", { method: "PUT", json: { workspace: "free" } });
  expect(unsaidFree.status).toBe(400);
  expect(await unsaidFree.json()).toMatchObject({ error: { code: "lab_path.acknowledge" } });
  expect(await (await api("/lab-path")).json()).toEqual({ server: "off", workspace: null, mode: "off" });
  expect(
    await (await api("/lab-path", { method: "PUT", json: { workspace: "free", acknowledge: true } })).json(),
  ).toEqual({
    server: "off",
    workspace: "free",
    mode: "free",
  });
  // The agent was put back on the API on purpose: the workspace leaves it there.
  const applied = (await (await api("/lab-path/apply", { method: "POST", json: {} })).json()) as {
    moved: unknown[];
    skipped: { reason: string }[];
  };
  expect(applied.moved).toEqual([]);
  expect(applied.skipped).toMatchObject([{ reason: "opted_out" }]);
  expect(await (await api(at, { method: "PUT", json: { on: true, acknowledge: true } })).json()).toMatchObject({
    on: true,
  });
  // Its own switch is its own choice: the workspace going off leaves it, and off is never gated.
  expect(await (await api("/lab-path", { method: "PUT", json: { workspace: "off" } })).json()).toEqual({
    server: "off",
    workspace: "off",
    mode: "off",
  });
  expect(await (await api(`/agents/${agentId}/brain`)).json()).toMatchObject({ brain: "opencode" });

  const audit = (await (await api("/audit")).json()) as { rows: { action: string }[] };
  expect(audit.rows.filter((e) => e.action === "agent.lab_path_changed")).toHaveLength(3);
  expect(audit.rows.filter((e) => e.action === "organization.lab_path_changed")).toHaveLength(2);
});
