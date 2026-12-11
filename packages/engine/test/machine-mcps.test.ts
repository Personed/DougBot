import { afterEach, describe, expect, test } from "bun:test";
import { CLI_MCP_PROTOCOL, type CliMcpSnapshot, type MachineRequest } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  addMachineMcp,
  cliMcpEngineOfBrain,
  cliMcpPolicyForTurn,
  getMachineMcps,
  removeMachineMcp,
  setMachineMcpEnabled,
  syncMachineMcp,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/** The coding CLIs' own MCP servers on a computer (docs/adr/doug-0152-cli-mcps.md). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const SNAPSHOT: CliMcpSnapshot = {
  supported: true,
  platform: "darwin",
  at: "2026-12-08T12:00:00.000Z",
  engines: [
    {
      engine: "claude",
      installed: true,
      configPath: "~/.claude.json",
      servers: [
        {
          id: "fs",
          name: "fs",
          source: "user",
          transport: "stdio",
          target: "npx -y fs",
          status: "connected",
          removable: true,
        },
        {
          id: "claude.ai Linear",
          name: "Linear",
          source: "claude_ai",
          transport: "http",
          target: "https://mcp.linear.app/mcp",
          status: "connected",
          manageUrl: "https://claude.ai/customize/connectors",
        },
      ],
    },
    { engine: "codex", installed: true, servers: [] },
    { engine: "opencode", installed: false, servers: [] },
  ],
};

/** A hub that answers as a computer at `protocol`, online or not, and keeps what was asked. */
function fakeHub(opts: { online?: boolean; protocol?: number; reply?: (req: MachineRequest) => unknown } = {}) {
  const asked: MachineRequest[] = [];
  return {
    asked,
    hub: {
      status: async () => ({ online: opts.online ?? true, protocol: opts.protocol ?? CLI_MCP_PROTOCOL }),
      call: async (_id: string, req: MachineRequest) => {
        asked.push(req);
        return (opts.reply?.(req) ?? { snapshot: SNAPSHOT }) as never;
      },
    } as never,
  };
}

async function world() {
  f = await setup();
  const admin = await addMember(f.db, f.org.id, "admin", "ana");
  const member = await addMember(f.db, f.org.id, "member", "beto");
  const { machineId } = await pairMachine({ db: f.db }, member.id, f.org.id, { name: "Mac do Beto", os: "darwin" });
  await f.db.update(schema.machines).set({ protocol: CLI_MCP_PROTOCOL }).where(eq(schema.machines.id, machineId));
  const set = (values: Partial<typeof schema.machines.$inferInsert>) =>
    f.db.update(schema.machines).set(values).where(eq(schema.machines.id, machineId));
  return { admin, member, machineId, set };
}

describe("listing", () => {
  test("anyone in the workspace reads the list; it is kept for when the computer is away", async () => {
    const w = await world();
    const { hub, asked } = fakeHub();
    const view = await getMachineMcps({ db: f.db, hub }, f.owner.id, f.org.id, w.machineId, { check: true });
    expect(view.state).toBe("ready");
    expect(view.snapshot?.engines[0]?.servers.map((s) => s.id)).toEqual(["fs", "claude.ai Linear"]);
    expect(asked).toEqual([{ op: "cli_mcp.list", check: true }]);
    const offline = await getMachineMcps(
      { db: f.db, hub: fakeHub({ online: false }).hub },
      w.admin.id,
      f.org.id,
      w.machineId,
    );
    expect(offline.state).toBe("offline");
    expect(offline.snapshot?.engines[0]?.servers).toHaveLength(2);
  });

  test("an older app, a computer in system mode and a failed call say so", async () => {
    const w = await world();
    const old = await getMachineMcps(
      { db: f.db, hub: fakeHub({ protocol: CLI_MCP_PROTOCOL - 1 }).hub },
      w.member.id,
      f.org.id,
      w.machineId,
    );
    expect(old.state).toBe("outdated");
    const failing = fakeHub({
      reply: () => {
        throw new Error("boom");
      },
    });
    expect((await getMachineMcps({ db: f.db, hub: failing.hub }, w.member.id, f.org.id, w.machineId)).state).toBe(
      "error",
    );
    await w.set({ executors: { mode: "system" } as never });
    const system = fakeHub();
    expect((await getMachineMcps({ db: f.db, hub: system.hub }, w.member.id, f.org.id, w.machineId)).state).toBe(
      "system_mode",
    );
    expect(system.asked).toEqual([]);
  });

  test("someone from another workspace finds nothing", async () => {
    const w = await world();
    const other = await setup();
    try {
      await expect(
        getMachineMcps({ db: f.db, hub: fakeHub().hub }, other.owner.id, f.org.id, w.machineId),
      ).rejects.toThrow();
    } finally {
      await other.close();
    }
  });
});

describe("turning a server off and on", () => {
  test("rights: the person who connected it, an admin turning off, an admin turning on only on the workspace's", async () => {
    const w = await world();
    const view = (actor: string) => getMachineMcps({ db: f.db, hub: fakeHub().hub }, actor, f.org.id, w.machineId);
    expect((await view(w.member.id)).can).toEqual({ turnOff: true, turnOn: true, write: true });
    expect((await view(w.admin.id)).can).toEqual({ turnOff: true, turnOn: false, write: false });
    const plain = await addMember(f.db, f.org.id, "member", "caio");
    expect((await view(plain.id)).can).toEqual({ turnOff: false, turnOn: false, write: false });
    await w.set({ belongsToWorkspace: true });
    expect((await view(w.admin.id)).can.turnOn).toBe(true);
  });

  test("the admin turns one off, can't turn it back on; the owner can; the computer's files never asked", async () => {
    const w = await world();
    const toggle = (actor: string, enabled: boolean, serverId = "fs") =>
      setMachineMcpEnabled({ db: f.db }, actor, f.org.id, w.machineId, { engine: "claude", serverId, enabled });
    expect(await toggle(w.admin.id, false)).toEqual({ disabled: { claude: ["fs"] } });
    await expect(toggle(w.admin.id, true)).rejects.toMatchObject({ code: "machine.not_owner" });
    const plain = await addMember(f.db, f.org.id, "member", "caio");
    await expect(toggle(plain.id, false, "claude.ai Linear")).rejects.toMatchObject({ code: "machine.not_owner" });
    expect(await toggle(w.member.id, false, "claude.ai Linear")).toEqual({
      disabled: { claude: ["claude.ai Linear", "fs"] },
    });
    expect(await toggle(w.member.id, true)).toEqual({ disabled: { claude: ["claude.ai Linear"] } });
    await expect(
      setMachineMcpEnabled({ db: f.db }, w.member.id, f.org.id, w.machineId, {
        engine: "gemini",
        serverId: "x",
        enabled: false,
      }),
    ).rejects.toMatchObject({ code: "machine.mcp_invalid" });
    const audit = await f.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "machine.cli_mcp_toggled"));
    expect(audit).toHaveLength(3);
  });
});

describe("writing the computer's files", () => {
  test("only the person who connected it adds; the values go to the computer and never to the audit", async () => {
    const w = await world();
    const { hub, asked } = fakeHub({
      reply: () => ({
        results: [
          { engine: "claude", ok: true },
          { engine: "codex", ok: false, error: "broken file" },
        ],
        snapshot: SNAPSHOT,
      }),
    });
    const input = {
      name: "github",
      engines: ["claude", "codex"] as ("claude" | "codex")[],
      transport: "stdio" as const,
      command: "npx",
      args: ["-y", "gh"],
      env: { GITHUB_TOKEN: "do-not-leak" },
    };
    await expect(addMachineMcp({ db: f.db, hub }, w.admin.id, f.org.id, w.machineId, input)).rejects.toMatchObject({
      code: "machine.not_owner",
    });
    const out = await addMachineMcp({ db: f.db, hub }, w.member.id, f.org.id, w.machineId, input);
    expect(out.results).toEqual([
      { engine: "claude", ok: true },
      { engine: "codex", ok: false, error: "broken file" },
    ]);
    expect(asked[0]).toMatchObject({ op: "cli_mcp.add", name: "github", env: { GITHUB_TOKEN: "do-not-leak" } });
    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "machine.cli_mcp_added"));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain("do-not-leak");
    expect(audit[0]?.details).toMatchObject({ server: "github", transport: "stdio", engines: ["claude"] });
  });

  test("an older app, an offline computer and the workspace's managed one refuse writes", async () => {
    const w = await world();
    const input = { name: "x", engines: ["claude" as const], transport: "http" as const, url: "https://x.dev/mcp" };
    await expect(
      addMachineMcp(
        { db: f.db, hub: fakeHub({ protocol: CLI_MCP_PROTOCOL - 1 }).hub },
        w.member.id,
        f.org.id,
        w.machineId,
        input,
      ),
    ).rejects.toMatchObject({ code: "machine.cli_mcp_outdated" });
    await expect(
      addMachineMcp({ db: f.db, hub: fakeHub({ online: false }).hub }, w.member.id, f.org.id, w.machineId, input),
    ).rejects.toThrow();
    await w.set({ kind: "managed" });
    await expect(
      addMachineMcp({ db: f.db, hub: fakeHub().hub }, w.member.id, f.org.id, w.machineId, input),
    ).rejects.toMatchObject({
      code: "machine.managed_access",
    });
  });

  test("the server's own computer, paired by nobody, is written by whoever configures the workspace", async () => {
    const w = await world();
    await w.set({ kind: "host", pairedByUserId: null });
    const { hub } = fakeHub({ reply: () => ({ results: [{ engine: "claude", ok: true }] }) });
    const out = await addMachineMcp({ db: f.db, hub }, w.admin.id, f.org.id, w.machineId, {
      name: "x",
      engines: ["claude"],
      transport: "http",
      url: "https://x.dev/mcp",
    });
    expect(out.results).toEqual([{ engine: "claude", ok: true }]);
  });

  test("a server removed from a CLI's file is no longer listed as off there", async () => {
    const w = await world();
    await setMachineMcpEnabled({ db: f.db }, w.member.id, f.org.id, w.machineId, {
      engine: "claude",
      serverId: "fs",
      enabled: false,
    });
    await setMachineMcpEnabled({ db: f.db }, w.member.id, f.org.id, w.machineId, {
      engine: "codex",
      serverId: "fs",
      enabled: false,
    });
    const { hub, asked } = fakeHub({ reply: () => ({ results: [{ engine: "claude", ok: true }] }) });
    await removeMachineMcp({ db: f.db, hub }, w.member.id, f.org.id, w.machineId, { name: "fs", engines: ["claude"] });
    expect(asked).toEqual([{ op: "cli_mcp.remove", name: "fs", engines: ["claude"] }]);
    const [row] = await f.db.select().from(schema.machines).where(eq(schema.machines.id, w.machineId));
    expect(row?.cliMcpDisabled).toEqual({ codex: ["fs"] });
  });

  test("sync copies local config across CLIs with owner-only permission and clean audit", async () => {
    const w = await world();
    const { hub, asked } = fakeHub({
      reply: () => ({
        results: [{ engine: "codex", ok: true }],
        snapshot: { supported: true, platform: "darwin", at: "2026-12-09T00:00:00.000Z", engines: [] },
      }),
    });
    await expect(
      syncMachineMcp({ db: f.db, hub }, w.admin.id, f.org.id, w.machineId, {
        name: "github",
        fromEngine: "claude",
        toEngines: ["codex"],
      }),
    ).rejects.toMatchObject({ code: "machine.not_owner" });
    await expect(
      syncMachineMcp({ db: f.db, hub }, w.member.id, f.org.id, w.machineId, {
        name: "github",
        fromEngine: "claude",
        toEngines: ["claude"],
      }),
    ).rejects.toMatchObject({ code: "machine.mcp_invalid" });
    const out = await syncMachineMcp({ db: f.db, hub }, w.member.id, f.org.id, w.machineId, {
      name: "github",
      fromEngine: "claude",
      toEngines: ["codex"],
    });
    expect(out.results).toEqual([{ engine: "codex", ok: true }]);
    expect(asked[0]).toEqual({ op: "cli_mcp.sync", name: "github", fromEngine: "claude", toEngines: ["codex"] });
    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "machine.cli_mcp_synced"));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.details).toMatchObject({ server: "github", fromEngine: "claude", engines: ["codex"] });
  });
});

describe("per turn", () => {
  test("a computer nobody listed nor changed sends nothing; then each engine gets its own list", async () => {
    const w = await world();
    expect(await cliMcpPolicyForTurn(f.db, f.org.id, w.machineId, "claude")).toBeUndefined();
    await setMachineMcpEnabled({ db: f.db }, w.member.id, f.org.id, w.machineId, {
      engine: "claude",
      serverId: "fs",
      enabled: false,
    });
    expect(await cliMcpPolicyForTurn(f.db, f.org.id, w.machineId, "claude")).toEqual({
      enabled: true,
      disabled: ["fs"],
    });
    expect(await cliMcpPolicyForTurn(f.db, f.org.id, w.machineId, "codex")).toEqual({ enabled: true, disabled: [] });
    await w.set({ executors: { mode: "system" } as never });
    expect(await cliMcpPolicyForTurn(f.db, f.org.id, w.machineId, "claude")).toBeUndefined();
    expect(await cliMcpPolicyForTurn(f.db, crypto.randomUUID(), w.machineId, "claude")).toBeUndefined();
  });

  test("brains map to their CLI", () => {
    expect(cliMcpEngineOfBrain("claude_code")).toBe("claude");
    expect(cliMcpEngineOfBrain("codex")).toBe("codex");
    expect(cliMcpEngineOfBrain("opencode")).toBe("opencode");
    expect(cliMcpEngineOfBrain("gemini")).toBeNull();
  });
});
