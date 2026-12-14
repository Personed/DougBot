import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { browser, createTestServer, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t?.close());

const RUNNER = {
  hostname: "mac",
  os: "darwin",
  arch: "arm64",
  version: "0.5.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/w/agentes",
};

interface BrainResponse {
  agentId: string;
  brain: string;
  accountPinned: boolean;
  fallbackMode?: "inherit" | "custom" | "pinned";
  fallbacks?: Array<{
    id: string;
    position: number;
    kind: string;
    provider: string | null;
    credentialId: string | null;
    credentialLabel: string | null;
    machineId: string | null;
    machineName: string | null;
    machineAccountId: string | null;
    accountLabel: string | null;
    model: string | null;
    effort: string | null;
    ready: boolean;
    unavailableReason: string | null;
  }>;
}

async function setupServerWorld() {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, reply: () => ({ chunks: ["ok"] }) });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const seeded = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${seeded.orgId}${path}`, init);

  const member = browser(t);
  await signUp(member, "bia@example.com");
  const invite = (await (await api("/invitations", { json: { email: "bia@example.com", role: "member" } })).json()) as {
    url: string;
  };
  await member(`/api/app/invitations/${invite.url.split("/invite/")[1]}/accept`, { json: {} });
  const asBia = (path: string, init?: Parameters<typeof member>[1]) =>
    member(`/api/app/organizations/${seeded.orgId}${path}`, init);

  return { ...seeded, api, asBia };
}

test("GET/PUT /agents/:agentId/brain persists custom fallback chain, reflects summary in GET /agents, enforces validations & auth", async () => {
  const { api, asBia, agentId } = await setupServerWorld();

  // Default brain state: inherit, empty fallbacks, accountPinned false.
  const firstRes = await api(`/agents/${agentId}/brain`);
  expect(firstRes.status).toBe(200);
  const first = (await firstRes.json()) as BrainResponse;
  expect(first.fallbackMode).toBe("inherit");
  expect(first.accountPinned).toBe(false);
  expect(first.fallbacks).toEqual([]);

  // Create OpenAI credential and pair a regular computer.
  const credRes = await api("/credentials", {
    method: "POST",
    json: { provider: "openai", label: "OpenAI Backup", apiKey: "sk-openai-server-test-1234567890" },
  });
  expect(credRes.status).toBe(201);
  const cred = (await credRes.json()) as { id: string };

  const mac = await pairComputer(t, api, { ...RUNNER, exec: true }, { name: "MacBook Pro" });

  // Configure custom fallback order combining API key + connected computer plan.
  const saveRes = await api(`/agents/${agentId}/brain`, {
    method: "PUT",
    json: {
      fallbackMode: "custom",
      fallbacks: [
        { kind: "api", provider: "openai", credentialId: cred.id, model: "gpt-6-sol", effort: "high" },
        { kind: "claude_code", machineId: mac.machineId, model: "sonnet", effort: "medium" },
      ],
    },
  });
  expect(saveRes.status).toBe(200);
  const saved = (await saveRes.json()) as BrainResponse;
  expect(saved.fallbackMode).toBe("custom");
  expect(saved.accountPinned).toBe(false);
  expect(saved.fallbacks).toHaveLength(2);
  expect(
    saved.fallbacks?.map((s) => [
      s.position,
      s.kind,
      s.provider,
      s.credentialLabel,
      s.machineName,
      s.model,
      s.effort,
      s.ready,
    ]),
  ).toEqual([
    [0, "api", "openai", "OpenAI Backup", null, "gpt-6-sol", "high", true],
    [1, "claude_code", null, null, "MacBook Pro", "sonnet", "medium", true],
  ]);

  // GET /agents exposes compact brain fallbackMode & fallbackCount for list/panel badges.
  const listRes = await api("/agents");
  expect(listRes.status).toBe(200);
  const listData = (await listRes.json()) as {
    agents: Array<{ id: string; brain?: { fallbackMode?: string; fallbackCount?: number } }>;
  };
  const listed = listData.agents.find((a) => a.id === agentId);
  expect(listed?.brain?.fallbackMode).toBe("custom");
  expect(listed?.brain?.fallbackCount).toBe(2);

  // Validation: > 7 slots -> 400 brain.fallback_limit
  const overLimit = await api(`/agents/${agentId}/brain`, {
    method: "PUT",
    json: {
      fallbackMode: "custom",
      fallbacks: Array.from({ length: 8 }, (_, i) => ({
        kind: "api",
        provider: "openai",
        model: `gpt-${i}`,
      })),
    },
  });
  expect(overLimit.status).toBe(400);
  expect(["brain.fallback_limit", "invalid_request"]).toContain(
    ((await overLimit.json()) as { error: { code: string } }).error.code,
  );

  // Validation: duplicate slot -> 400 brain.fallback_duplicate
  const duplicate = await api(`/agents/${agentId}/brain`, {
    method: "PUT",
    json: {
      fallbackMode: "custom",
      fallbacks: [
        { kind: "api", provider: "openai", credentialId: cred.id, model: "gpt-6-sol" },
        { kind: "api", provider: "openai", credentialId: cred.id, model: "gpt-6-sol" },
      ],
    },
  });
  expect(duplicate.status).toBe(400);
  expect(((await duplicate.json()) as { error: { code: string } }).error.code).toBe("brain.fallback_duplicate");

  // Validation: system-mode computer -> 400 brain.fallback_system_mode
  const sys = await pairComputer(t, api, { ...RUNNER, exec: true }, { name: "Shared Linux" });
  await t.db
    .update(schema.machines)
    .set({ executors: { mode: "system", claude: { version: "2.1.0" } } })
    .where(eq(schema.machines.id, sys.machineId));
  const sysRes = await api(`/agents/${agentId}/brain`, {
    method: "PUT",
    json: {
      fallbackMode: "custom",
      fallbacks: [{ kind: "claude_code", machineId: sys.machineId }],
    },
  });
  expect(sysRes.status).toBe(400);
  expect(((await sysRes.json()) as { error: { code: string } }).error.code).toBe("brain.fallback_system_mode");

  // Authorization: regular non-owner member cannot read or modify brain fallback settings.
  expect((await asBia(`/agents/${agentId}/brain`)).status).toBe(403);
  expect(
    (
      await asBia(`/agents/${agentId}/brain`, {
        method: "PUT",
        json: { fallbackMode: "pinned" },
      })
    ).status,
  ).toBe(403);

  // Backward compatibility with legacy accountPinned flag.
  const pinRes = await api(`/agents/${agentId}/brain`, { method: "PUT", json: { accountPinned: true } });
  expect(pinRes.status).toBe(200);
  const pinned = (await pinRes.json()) as BrainResponse;
  expect(pinned.fallbackMode).toBe("pinned");
  expect(pinned.accountPinned).toBe(true);

  const unpinRes = await api(`/agents/${agentId}/brain`, { method: "PUT", json: { accountPinned: false } });
  expect(unpinRes.status).toBe(200);
  const unpinned = (await unpinRes.json()) as BrainResponse;
  expect(unpinned.fallbackMode).toBe("inherit");
  expect(unpinned.accountPinned).toBe(false);

  // Setting accountPinned: false while in custom mode keeps custom intact.
  const reCustomRes = await api(`/agents/${agentId}/brain`, {
    method: "PUT",
    json: {
      fallbackMode: "custom",
      fallbacks: [{ kind: "api", provider: "openai", credentialId: cred.id, model: "gpt-6-sol" }],
    },
  });
  expect(reCustomRes.status).toBe(200);
  const keepCustomRes = await api(`/agents/${agentId}/brain`, { method: "PUT", json: { accountPinned: false } });
  expect(keepCustomRes.status).toBe(200);
  expect(((await keepCustomRes.json()) as BrainResponse).fallbackMode).toBe("custom");
});
