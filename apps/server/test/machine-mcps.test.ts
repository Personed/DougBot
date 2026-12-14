import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CLI_MCP_PROTOCOL,
  MACHINE_PROTOCOL_VERSION,
  type MachineRequest,
  type ServerFrame,
} from "@talos/adapters/machine-protocol";
import { createCliMcp, defaultCliMcpDeps } from "../runner/cli-mcp";
import { browser, createTestServer, joinByInvitation, pairComputer, seedOrg, signUp, type TestServer } from "./harness";
import { removeDirs, tempDir } from "./runner/helpers";

/**
 * The coding CLIs' own MCP servers through the app's API (docs/adr/doug-0152-cli-mcps.md): the route, the hub and a
 * runner whose CLI files live in a temporary home.
 */

let t: TestServer;
const dirs: string[] = [];
afterEach(async () => {
  await t.close();
  removeDirs(dirs.splice(0));
});

const RUNNER = { hostname: "mac", os: "darwin", arch: "arm64", version: "0.1.0", workspace: "/Users/bia/agentes" };

async function world(protocol = MACHINE_PROTOCOL_VERSION) {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, reply: () => ({ chunks: ["ok"] }) });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const orgApi = (b: typeof owner) => (p: string, init?: Parameters<typeof owner>[1]) =>
    b(`/api/app/organizations/${orgId}${p}`, init);
  const bia = await joinByInvitation(t, owner, orgId, "bia@example.com");
  const caio = await joinByInvitation(t, owner, orgId, "caio@example.com");
  const runner = { ...RUNNER, protocol };
  const paired = await pairComputer(t, orgApi(bia), { ...runner, exec: true }, { name: "Mac da Bia" });

  // The computer: its CLI files in a temporary home, never the real one.
  const home = tempDir("cli-mcp-route-home-");
  const runnerHome = tempDir("cli-mcp-route-runner-");
  dirs.push(home, runnerHome);
  const cli = createCliMcp({
    ...defaultCliMcpDeps(runnerHome),
    homedir: home,
    platform: "darwin",
    env: { PATH: "/nowhere" },
    which: (c) => c === "claude" || c === "codex",
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    fetch: async () => new Response(null, { status: 200 }),
    runnerHome,
  });
  const asked: MachineRequest[] = [];
  const hub = t.engine.machineHub;
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      if (frame.type !== "request" || !frame.op.startsWith("cli_mcp.")) return;
      asked.push(frame);
      const work =
        frame.op === "cli_mcp.list"
          ? cli.list(frame.check === true).then((snapshot) => ({ snapshot }))
          : frame.op === "cli_mcp.add"
            ? cli.add(frame as never)
            : frame.op === "cli_mcp.sync"
              ? cli.sync(frame as never)
              : cli.remove(frame as never);
      void work.then(
        (data) => hub.message(conn, JSON.stringify({ type: "result", id: frame.id, ok: true, data })),
        (err: Error) =>
          hub.message(
            conn,
            JSON.stringify({
              type: "result",
              id: frame.id,
              ok: false,
              error: { code: "bad_request", message: err.message },
            }),
          ),
      );
    },
    close() {},
  });
  await hub.message(conn, JSON.stringify({ type: "hello", token: paired.token, ...runner, exec: true }));
  const mcps = `/machines/${paired.machineId}/mcps`;
  return { owner, bia, caio, orgApi, mcps, home, asked };
}

test("the list, a check, turning off and on, and writing the person's own files", async () => {
  const w = await world();
  const biaApi = w.orgApi(w.bia);
  const ownerApi = w.orgApi(w.owner);
  const caioApi = w.orgApi(w.caio);

  const first = await caioApi(w.mcps);
  expect(first.status).toBe(200);
  const view = (await first.json()) as {
    state: string;
    snapshot: { engines: { engine: string; installed: boolean; servers: unknown[] }[] };
    can: Record<string, boolean>;
  };
  expect(view.state).toBe("ready");
  expect(view.snapshot.engines.map((e) => [e.engine, e.installed])).toEqual([
    ["claude", true],
    ["codex", true],
    ["opencode", false],
  ]);
  expect(view.can).toEqual({ turnOff: false, turnOn: false, write: false });

  // Someone else can't write the person's files; the person can, and the values reach only the file.
  const input = {
    name: "github",
    engines: ["claude", "codex"],
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    env: { GITHUB_TOKEN: "do-not-leak" },
  };
  expect((await ownerApi(w.mcps, { json: input })).status).toBe(403);
  const added = await biaApi(w.mcps, { json: input });
  expect(added.status).toBe(200);
  const result = await added.text();
  expect(result).not.toContain("do-not-leak");
  expect(JSON.parse(result).results).toEqual([
    { engine: "claude", ok: true },
    { engine: "codex", ok: true },
  ]);
  expect(JSON.parse(readFileSync(path.join(w.home, ".claude.json"), "utf8")).mcpServers.github.env).toEqual({
    GITHUB_TOKEN: "do-not-leak",
  });
  expect(readFileSync(path.join(w.home, ".codex/config.toml"), "utf8")).toContain("[mcp_servers.github]");
  const audit = await (await ownerApi("/audit")).text();
  expect(audit).not.toContain("do-not-leak");

  // A check through the route.
  const checked = await biaApi(`${w.mcps}/check`, { method: "POST", json: {} });
  expect(checked.status).toBe(200);
  expect(w.asked.some((r) => r.op === "cli_mcp.list" && r.check === true)).toBe(true);

  // The admin turns it off for the workspace's turns; only Bia turns it back on.
  const off = await ownerApi(`${w.mcps}/toggle`, {
    method: "PUT",
    json: { engine: "claude", serverId: "github", enabled: false },
  });
  expect(off.status).toBe(200);
  expect(await off.json()).toEqual({ disabled: { claude: ["github"] } });
  expect(
    (
      await ownerApi(`${w.mcps}/toggle`, {
        method: "PUT",
        json: { engine: "claude", serverId: "github", enabled: true },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await caioApi(`${w.mcps}/toggle`, {
        method: "PUT",
        json: { engine: "claude", serverId: "github", enabled: false },
      })
    ).status,
  ).toBe(403);
  const on = await biaApi(`${w.mcps}/toggle`, {
    method: "PUT",
    json: { engine: "claude", serverId: "github", enabled: true },
  });
  expect(await on.json()).toEqual({ disabled: {} });

  // Bad input never reaches the computer.
  const before = w.asked.length;
  expect((await biaApi(w.mcps, { json: { ...input, engines: ["gemini"] } })).status).toBe(400);
  expect((await biaApi(w.mcps, { json: { ...input, extra: 1 } })).status).toBe(400);
  expect(w.asked.length).toBe(before);

  // Removing from one CLI: the other keeps it.
  const removed = await biaApi(`${w.mcps}/remove`, { json: { name: "github", engines: ["codex"] } });
  expect(removed.status).toBe(200);
  expect(readFileSync(path.join(w.home, ".codex/config.toml"), "utf8")).not.toContain("github");
  expect(JSON.parse(readFileSync(path.join(w.home, ".claude.json"), "utf8")).mcpServers.github).toBeDefined();

  // Diverging Codex config vs Claude: GET reports divergences without secrets, POST /mcps/sync matches Codex locally.
  const codexOnly = await biaApi(w.mcps, {
    json: { ...input, engines: ["codex"], env: { GITHUB_TOKEN: "stale-tok" } },
  });
  expect(codexOnly.status).toBe(200);
  const listedDiff = await biaApi(w.mcps);
  expect(listedDiff.status).toBe(200);
  const diffText = await listedDiff.text();
  expect(diffText).not.toContain("do-not-leak");
  expect(diffText).not.toContain("stale-tok");
  const diffJson = JSON.parse(diffText) as {
    snapshot: {
      divergences?: {
        name: string;
        fields: string[];
        byEngine: Record<string, { valueGroup?: Record<string, string> }>;
      }[];
    };
  };
  expect(diffJson.snapshot.divergences?.[0]?.name).toBe("github");
  expect(diffJson.snapshot.divergences?.[0]?.fields).toEqual(["env_values"]);
  expect(diffJson.snapshot.divergences?.[0]?.byEngine.claude?.valueGroup?.["env:GITHUB_TOKEN"]).toBe("A");
  expect(diffJson.snapshot.divergences?.[0]?.byEngine.codex?.valueGroup?.["env:GITHUB_TOKEN"]).toBe("B");

  expect(
    (await ownerApi(`${w.mcps}/sync`, { json: { name: "github", fromEngine: "claude", toEngines: ["codex"] } })).status,
  ).toBe(403);
  const synced = await biaApi(`${w.mcps}/sync`, {
    json: { name: "github", fromEngine: "claude", toEngines: ["codex"] },
  });
  expect(synced.status).toBe(200);
  const syncedBody = (await synced.json()) as {
    results: { engine: string; ok: boolean }[];
    snapshot: { divergences?: unknown[] };
  };
  expect(syncedBody.results).toEqual([{ engine: "codex", ok: true }]);
  expect(syncedBody.snapshot.divergences).toBeUndefined();
  expect(readFileSync(path.join(w.home, ".codex/config.toml"), "utf8")).toContain("do-not-leak");
}, 30_000);

test("a computer whose app is older says so, and writes are refused before reaching it", async () => {
  // The version before the one that brought the CLIs' servers, whatever the protocol has reached since.
  const w = await world(CLI_MCP_PROTOCOL - 1);
  const biaApi = w.orgApi(w.bia);
  const view = (await (await biaApi(w.mcps)).json()) as { state: string };
  expect(view.state).toBe("outdated");
  const write = await biaApi(w.mcps, {
    json: { name: "x", engines: ["claude"], transport: "http", url: "https://x.dev/mcp" },
  });
  expect(write.status).toBe(400);
  expect(((await write.json()) as { error: { code: string } }).error.code).toBe("machine.cli_mcp_outdated");
  expect(w.asked).toEqual([]);
}, 30_000);
