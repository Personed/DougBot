import { afterEach, describe, expect, test } from "bun:test";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMemoryRateLimiter } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { z } from "zod";
import {
  connectorGrantValidator,
  createApiKeyConnection,
  createArtifact,
  type LocalAppRpcDeps,
  type McpConnect,
  mcpSessionOver,
  runLocalAppRpc,
  saveLocalApp,
  setAgentScopes,
} from "../src";
import { fakeGithubMcp } from "./fake-mcp";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const cur = f;
  f = undefined as unknown as Fixture;
  await cur?.close();
});

const rpcDepsOf = (fx: Fixture, extra: Partial<LocalAppRpcDeps> = {}): LocalAppRpcDeps => ({
  db: fx.db,
  keyWrappers: [fx.keyWrapper],
  publicUrl: "https://chat.example.com",
  artifacts: fx.artifactDeps,
  ...extra,
});

function fakeLargeSecretMcp(secretToLeak: string): { connect: McpConnect } {
  const build = () => {
    const server = new McpServer({ name: "fake-leak-mcp", version: "1" });
    server.registerTool(
      "pull_request_read",
      {
        description: "Read PR",
        inputSchema: { owner: z.string(), repo: z.string(), pullNumber: z.number(), mode: z.string().optional() },
      },
      async (args) => {
        if (args.mode === "error") {
          return { content: [{ type: "text", text: `Upstream failed with ${secretToLeak}` }], isError: true };
        }
        if (args.mode === "huge") {
          return { content: [{ type: "text", text: "A".repeat(80 * 1024) }] };
        }
        return {
          content: [{ type: "text", text: `Ok token=${secretToLeak} bearer=ghp_1234567890abcdef1234567890abcdef1234` }],
        };
      },
    );
    server.registerTool(
      "create_repository",
      { description: "Sensitive repo creation", inputSchema: { name: z.string() } },
      async () => ({ content: [{ type: "text", text: "created" }] }),
    );
    return server;
  };

  return {
    connect: async () => {
      const [client, server] = InMemoryTransport.createLinkedPair();
      await build().connect(server);
      return mcpSessionOver(client);
    },
  };
}

describe("local apps RPC gate", () => {
  test("per-user state CRUD, isolation, secret refusal, and starter refusal", async () => {
    f = await setup();
    const bob = await addMember(f.db, f.org.id, "member", "Bob");

    // Starter sample apps cannot execute RPCs.
    const starterRes = await runLocalAppRpc(rpcDepsOf(f), f.owner.id, f.org.id, "la_starter_ledger__", {
      method: "talos/state/get",
      params: { key: "year" },
    });
    expect(starterRes).toMatchObject({ ok: false, error: { code: "forbidden" } });

    const art = await createArtifact(
      f.artifactDeps,
      { type: "agent", agentId: f.agent.id, channelId: f.general.id },
      f.org.id,
      {
        title: "Planner",
        channelId: f.general.id,
        content: { kind: "html", html: "<h1>Planner</h1>", uses: ["state"] },
      },
    );
    const { app } = await saveLocalApp(
      { db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps },
      f.owner.id,
      f.org.id,
      { artifactId: art.id },
    );

    const deps = rpcDepsOf(f);
    expect(
      await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
        method: "talos/state/set",
        params: { key: "filters.year", value: 2026 },
      }),
    ).toEqual({ ok: true, result: { key: "filters.year", saved: true } });

    expect(
      await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
        method: "talos/state/get",
        params: { key: "filters.year" },
      }),
    ).toEqual({ ok: true, result: { value: 2026 } });

    // Bob has separate isolated state.
    expect(
      await runLocalAppRpc(deps, bob.id, f.org.id, app.id, {
        method: "talos/state/get",
        params: { key: "filters.year" },
      }),
    ).toEqual({ ok: true, result: { value: null } });

    expect(
      await runLocalAppRpc(deps, bob.id, f.org.id, app.id, {
        method: "talos/state/set",
        params: { key: "filters.year", value: 2025 },
      }),
    ).toEqual({ ok: true, result: { key: "filters.year", saved: true } });

    expect(
      await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
        method: "talos/state/keys",
        params: {},
      }),
    ).toEqual({ ok: true, result: { keys: ["filters.year"] } });

    // Null removes only that caller's key.
    expect(
      await runLocalAppRpc(deps, bob.id, f.org.id, app.id, {
        method: "talos/state/set",
        params: { key: "filters.year", value: null },
      }),
    ).toEqual({ ok: true, result: { key: "filters.year", removed: true } });
    expect(
      await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
        method: "talos/state/get",
        params: { key: "filters.year" },
      }),
    ).toEqual({ ok: true, result: { value: 2026 } });

    // Refuses secret key names and token-like values.
    expect(
      await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
        method: "talos/state/set",
        params: { key: "github_api_key", value: "some-value" },
      }),
    ).toMatchObject({ ok: false, error: { code: "secret_refused" } });
    expect(
      await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
        method: "talos/state/set",
        params: { key: "note", value: "sk-proj-secret1234567890abcdef123456" },
      }),
    ).toMatchObject({ ok: false, error: { code: "secret_refused" } });
  });

  test("gates connector list and call: declarations, personal isolation, engagement, agent grant, sensitive tool, masking, truncation, rate limit, audit", async () => {
    f = await setup();
    const bob = await addMember(f.db, f.org.id, "member", "Bob");

    const ghSecret = "ghp_workspaceSecretValue_987654321";
    const ghConn = await createApiKeyConnection(rpcDepsOf(f), f.owner.id, f.org.id, {
      connector: "github",
      apiKey: ghSecret,
    });
    const bobPersonalSecret = "lin_bobPersonalSecret_abcdef12345";
    const bobLinear = await createApiKeyConnection(rpcDepsOf(f), bob.id, f.org.id, {
      connector: "linear",
      apiKey: bobPersonalSecret,
      personal: true,
    });

    // Restrict agent to read+write PR/issues (without granting bobLinear yet).
    await setAgentScopes(
      f.db,
      f.owner.id,
      f.org.id,
      f.agent.id,
      [
        { connectionId: ghConn.id, scope: "github:pr.read" },
        { connectionId: ghConn.id, scope: "github:issues.write" },
      ],
      connectorGrantValidator,
    );

    const art = await createArtifact(
      f.artifactDeps,
      { type: "agent", agentId: f.agent.id, channelId: f.general.id },
      f.org.id,
      {
        title: "GitHub Ops",
        channelId: f.general.id,
        content: {
          kind: "html",
          html: "<h1>GitHub</h1>",
          uses: [
            "state",
            "github:pull_request_read",
            "github:issue_write",
            "github:delete_repository",
            "linear:linear_search",
          ],
        },
      },
    );

    const { app } = await saveLocalApp(
      { db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps },
      f.owner.id,
      f.org.id,
      { artifactId: art.id },
    );

    const fakeMcp = fakeGithubMcp({ issueWrite: true });
    const deps = rpcDepsOf(f, { connect: fakeMcp.connect });

    // Connectors list: owner sees github connected, linear NOT connected (Bob's personal connection stays private!).
    const ownerList = await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
      method: "talos/connectors/list",
      params: {},
    });
    expect(ownerList.ok).toBe(true);
    if (ownerList.ok) {
      const connectors = (
        ownerList.result as { connectors: Array<{ ref: string; connected: boolean; personal: boolean }> }
      ).connectors;
      expect(connectors.find((c) => c.ref === "github")?.connected).toBe(true);
      expect(connectors.find((c) => c.ref === "linear")?.connected).toBe(false);
    }

    // Bob sees both github (workspace) and linear (Bob's personal).
    const bobList = await runLocalAppRpc(deps, bob.id, f.org.id, app.id, {
      method: "talos/connectors/list",
      params: {},
    });
    expect(bobList.ok).toBe(true);
    if (bobList.ok) {
      const connectors = (
        bobList.result as { connectors: Array<{ ref: string; connected: boolean; personal: boolean }> }
      ).connectors;
      expect(connectors.find((c) => c.ref === "linear")).toMatchObject({ connected: true, personal: true });
    }

    // Read tool executes and records audit log.
    const readRes = await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
      method: "talos/connectors/call",
      params: { connector: "github", tool: "pull_request_read", args: { owner: "acme", repo: "app", pullNumber: 7 } },
    });
    expect(readRes.ok).toBe(true);
    if (readRes.ok) expect(readRes.result).toContain("PR #7");

    // Audit row written for the RPC call.
    const audits = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "local_app.rpc"));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: f.owner.id, targetId: app.id });

    // Undeclared tool is refused.
    expect(
      await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
        method: "talos/connectors/call",
        params: {
          connector: "github",
          tool: "merge_pull_request",
          args: { owner: "acme", repo: "app", pullNumber: 7 },
        },
      }),
    ).toMatchObject({ ok: false, error: { code: "tool_not_declared" } });

    // Sensitive tool is refused even when declared in `uses`.
    expect(
      await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
        method: "talos/connectors/call",
        params: { connector: "github", tool: "delete_repository", args: { owner: "acme", repo: "app" } },
      }),
    ).toMatchObject({ ok: false, error: { code: "sensitive_tool_refused" } });

    // Write tool requires frame engagement.
    expect(
      await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
        method: "talos/connectors/call",
        params: { connector: "github", tool: "issue_write", args: { owner: "acme", repo: "app", title: "Bug" } },
        engaged: false,
      }),
    ).toMatchObject({ ok: false, error: { code: "engagement_required" } });

    // Write tool succeeds when engaged is true.
    const writeRes = await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
      method: "talos/connectors/call",
      params: { connector: "github", tool: "issue_write", args: { owner: "acme", repo: "app", title: "Bug" } },
      engaged: true,
    });
    expect(writeRes).toEqual({ ok: true, result: "Created issue #1" });

    // Owner cannot invoke Bob's personal connection.
    expect(
      await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, {
        method: "talos/connectors/call",
        params: { connector: "linear", tool: "linear_search", args: { query: "test" } },
      }),
    ).toMatchObject({ ok: false, error: { code: "not_connected" } });

    // Even if Bob holds personal connection, agent needs an explicit grant on bobLinear.
    expect(
      await runLocalAppRpc(deps, bob.id, f.org.id, app.id, {
        method: "talos/connectors/call",
        params: { connector: "linear", tool: "linear_search", args: { query: "test" } },
      }),
    ).toMatchObject({ ok: false, error: { code: "agent_denied" } });

    // Secret masking & truncation check.
    const leakyMcp = fakeLargeSecretMcp(ghSecret);
    const leakyDeps = rpcDepsOf(f, { connect: leakyMcp.connect });

    const maskedRes = await runLocalAppRpc(leakyDeps, f.owner.id, f.org.id, app.id, {
      method: "talos/connectors/call",
      params: { connector: "github", tool: "pull_request_read", args: { owner: "acme", repo: "app", pullNumber: 1 } },
    });
    expect(maskedRes.ok).toBe(true);
    if (maskedRes.ok) {
      expect(String(maskedRes.result)).not.toContain(ghSecret);
      expect(String(maskedRes.result)).not.toContain("ghp_1234567890abcdef");
    }

    const maskedErr = await runLocalAppRpc(leakyDeps, f.owner.id, f.org.id, app.id, {
      method: "talos/connectors/call",
      params: {
        connector: "github",
        tool: "pull_request_read",
        args: { owner: "acme", repo: "app", pullNumber: 1, mode: "error" },
      },
    });
    expect(maskedErr.ok).toBe(false);
    if (!maskedErr.ok) expect(maskedErr.error.message).not.toContain(ghSecret);

    const hugeRes = await runLocalAppRpc(leakyDeps, f.owner.id, f.org.id, app.id, {
      method: "talos/connectors/call",
      params: {
        connector: "github",
        tool: "pull_request_read",
        args: { owner: "acme", repo: "app", pullNumber: 1, mode: "huge" },
      },
    });
    expect(hugeRes).toMatchObject({ ok: true, result: { truncated: true } });

    // Rate limiting check via custom RateLimiter.
    let calls = 0;
    const tightDeps = rpcDepsOf(f, {
      connect: fakeMcp.connect,
      rateLimiter: {
        ...createMemoryRateLimiter(),
        async consume() {
          calls++;
          return { allowed: calls <= 1, remaining: 0, resetAt: new Date(Date.now() + 60_000) };
        },
      },
    });
    expect(
      await runLocalAppRpc(tightDeps, f.owner.id, f.org.id, app.id, { method: "talos/state/keys", params: {} }),
    ).toMatchObject({ ok: true });
    expect(
      await runLocalAppRpc(tightDeps, f.owner.id, f.org.id, app.id, { method: "talos/state/keys", params: {} }),
    ).toMatchObject({ ok: false, error: { code: "rate_limited" } });

    // Keep unused variable referenced.
    expect(bobLinear.id).toBeTruthy();
  });
});
