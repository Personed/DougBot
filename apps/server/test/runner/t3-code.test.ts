import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
  isAccountKind,
  MACHINE_OPS,
  MACHINE_PROTOCOL_VERSION,
  type MachineRequest,
  parseServerFrame,
  T3_CODE_ALLOWED_TOOLS,
  T3_CODE_PROTOCOL,
} from "@talos/adapters/machine-protocol";
import type { AccountFolders, AccountGrant } from "../../runner/accounts";
import { AGENT_USERS_FILE, type AgentUser } from "../../runner/agent-users";
import { describeRequest, type HandlerContext, handleRequest } from "../../runner/handlers";
import { readLines } from "../../runner/lines";
import type { ChildProcess } from "../../runner/spawn";
import { Supervisor, type WorkerProcess, type WorkerState } from "../../runner/supervisor";
import {
  buildProviderInstances,
  parsePairingJson,
  syncT3SettingsFile,
  T3CodeManager,
  t3ProviderInstanceId,
} from "../../runner/t3-code";
import { errorCode, removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
const managers: T3CodeManager[] = [];
const httpServers: http.Server[] = [];
const supervisors: Supervisor[] = [];

afterEach(async () => {
  for (const m of managers.splice(0)) m.closeAll();
  for (const s of httpServers.splice(0)) {
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  for (const sup of supervisors.splice(0)) await sup.close(1000);
  removeDirs(dirs);
});

interface FakeSpawned {
  child: ChildProcess;
  killedSignals: string[];
}

function makeFakeChild(): FakeSpawned {
  const ee = new EventEmitter();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const killedSignals: string[] = [];
  const child = Object.assign(ee, {
    pid: 99_999_999,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    stdout,
    stderr,
    stdin: null,
    kill(signal: NodeJS.Signals = "SIGTERM") {
      killedSignals.push(signal);
      if (this.exitCode === null) {
        this.exitCode = 0;
        ee.emit("exit", 0, null);
      }
      return true;
    },
  }) as unknown as ChildProcess;
  return { child, killedSignals };
}

interface FakeT3Options {
  stateless?: boolean;
  sseTools?: string[];
  delayToolsMs?: Record<string, number>;
  secretToLeakInResponse?: string;
}

async function startFakeT3HttpServer(opts: FakeT3Options = {}) {
  const calls: Array<{ tool: string; args: Record<string, unknown>; sessionId?: string; at: number }> = [];
  const registeredClients = new Set<string>();
  const authCodes = new Map<string, { challenge: string; clientId: string; verifier?: string }>();
  const validTokens = new Set<string>();
  const validSessions = new Set<string>();
  let authCount = 0;
  let force401Once = false;
  const seenMcpSessionHeaders: Array<string | undefined> = [];

  const readBody = (req: http.IncomingMessage): Promise<string> =>
    new Promise((resolve) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.from(c)));
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });

  const server = http.createServer(async (req, res) => {
    const url = req.url ?? "/";
    if (req.method === "GET" && url === "/") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("t3-serve-ready");
      return;
    }

    if (req.method === "POST" && url === "/oauth/mcp/register") {
      const body = JSON.parse(await readBody(req)) as { redirect_uris?: string[] };
      const clientId = `client-${registeredClients.size + 1}`;
      registeredClients.add(clientId);
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ client_id: clientId, redirect_uris: body.redirect_uris ?? [] }));
      return;
    }

    if (req.method === "POST" && url === "/oauth/mcp/decision") {
      const body = JSON.parse(await readBody(req)) as {
        authorization: {
          client_id: string;
          redirect_uri: string;
          code_challenge: string;
          code_challenge_method: string;
          state: string;
        };
        decision: { _tag: string; code: string };
      };
      if (body.decision._tag !== "pairing-code" || !body.decision.code.startsWith("pair-ok-")) {
        res.writeHead(403, { "Content-Type": "text/plain" });
        res.end("invalid pairing code");
        return;
      }
      if (body.authorization.code_challenge_method !== "S256" || !registeredClients.has(body.authorization.client_id)) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("invalid client or pkce method");
        return;
      }
      const code = `auth-code-${++authCount}`;
      authCodes.set(code, { challenge: body.authorization.code_challenge, clientId: body.authorization.client_id });
      const redirectTo = `${body.authorization.redirect_uri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(body.authorization.state)}`;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ redirectTo }));
      return;
    }

    if (req.method === "POST" && url === "/oauth/mcp/token") {
      const form = new URLSearchParams(await readBody(req));
      const code = form.get("code") ?? "";
      const verifier = form.get("code_verifier") ?? "";
      const clientId = form.get("client_id") ?? "";
      const record = authCodes.get(code);
      if (!record || record.clientId !== clientId) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      const computedChallenge = createHash("sha256").update(verifier).digest("base64url");
      if (computedChallenge !== record.challenge) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "pkce_mismatch" }));
        return;
      }
      authCodes.delete(code);
      const token = `mcp-token-${validTokens.size + 1}`;
      validTokens.add(token);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ access_token: token, token_type: "Bearer", expires_in: 3600 }));
      return;
    }

    if (req.method === "POST" && url === "/mcp") {
      const authHeader = req.headers.authorization ?? "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
      if (!validTokens.has(token)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const sessionHeader =
        typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : undefined;
      seenMcpSessionHeaders.push(sessionHeader);

      const rpc = JSON.parse(await readBody(req)) as {
        id?: number;
        method: string;
        params?: Record<string, unknown>;
      };

      if (rpc.method === "initialize") {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (!opts.stateless) {
          const sid = `sess-${validSessions.size + 1}`;
          validSessions.add(sid);
          headers["Mcp-Session-Id"] = sid;
        }
        res.writeHead(200, headers);
        res.end(
          JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2025-03-26", capabilities: {} } }),
        );
        return;
      }

      if (rpc.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }

      if (!opts.stateless && (!sessionHeader || !validSessions.has(sessionHeader))) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("session expired");
        return;
      }

      if (force401Once) {
        force401Once = false;
        validTokens.delete(token);
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "expired token" }));
        return;
      }

      if (rpc.method === "tools/call") {
        const name = String(rpc.params?.name ?? "");
        const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
        const delay = opts.delayToolsMs?.[name] ?? 0;
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        calls.push({ tool: name, args, sessionId: sessionHeader, at: Date.now() });

        const payload =
          name === "orchestrator_capabilities"
            ? { providers: [{ driver: "claudeAgent", models: ["sonnet", "opus", "haiku"] }] }
            : {
                called: name,
                args,
                secretEcho: opts.secretToLeakInResponse,
              };

        const result = {
          content: [{ type: "text", text: JSON.stringify(payload) }],
          structuredContent: payload,
        };

        if (opts.sseTools?.includes(name)) {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result })}\n\n`);
          res.end();
          return;
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
        return;
      }
    }

    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  httpServers.push(server);
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    calls,
    seenMcpSessionHeaders,
    authCount: () => authCount,
    expireNext: () => {
      force401Once = true;
    },
  };
}

describe("T3 Code protocol & runner account mirroring (ADR doug-0137)", () => {
  test("protocol 78 registers t3.* ops, allowlist, and frame validation", () => {
    expect(MACHINE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(T3_CODE_PROTOCOL);
    expect(T3_CODE_PROTOCOL).toBe(78);
    expect(MACHINE_OPS).toContain("t3.status");
    expect(MACHINE_OPS).toContain("t3.call");
    expect(MACHINE_OPS).toContain("t3.stop");

    expect(T3_CODE_ALLOWED_TOOLS).toContain("t3_thread_launch");
    expect(T3_CODE_ALLOWED_TOOLS).not.toContain("t3_project_delete");
    expect(T3_CODE_ALLOWED_TOOLS).not.toContain("pull_request_merge");
    expect(T3_CODE_ALLOWED_TOOLS).not.toContain("request_secret");

    expect(
      parseServerFrame(JSON.stringify({ type: "request", id: "1", op: "t3.call", tool: "t3_thread_launch" })),
    ).not.toBeNull();
    expect(parseServerFrame(JSON.stringify({ type: "request", id: "2", op: "t3.call" }))).toBeNull();
    expect(
      parseServerFrame(
        JSON.stringify({ type: "request", id: "3", op: "t3.call", tool: "t3_thread_launch", arguments: [] }),
      ),
    ).toBeNull();
    expect(parseServerFrame(JSON.stringify({ type: "request", id: "4", op: "t3.status", accounts: "bad" }))).toBeNull();
  });

  test("parsePairingJson parses multi-line pretty JSON, prefixed banner JSON, and single-line JSON", () => {
    const sample = {
      id: "00000000-0000-4000-8000-000000000123",
      credential: "pair-secret-12",
      scopes: ["full-access"],
      expiresAt: "2026-12-05T19:00:00.000Z",
    };
    expect(parsePairingJson(JSON.stringify(sample, null, 2))).toBe("pair-secret-12");
    expect(parsePairingJson(`info banner\n${JSON.stringify(sample, null, 2)}\n`)).toBe("pair-secret-12");
    expect(parsePairingJson(`log\n${JSON.stringify(sample)}\n`)).toBe("pair-secret-12");
    expect(parsePairingJson("no json here")).toBeNull();
  });

  test("buildProviderInstances mirrors all supported accounts, handles plans/secrets, and skips hosted/grok/signed_out", async () => {
    const root = tempDir("t3-accounts-");
    dirs.push(root);

    const accDir = (kind: string, id: string) => {
      const dir = path.join(root, kind, id);
      mkdirSync(dir, { recursive: true });
      return dir;
    };

    const idPlan = "00000000-0000-4000-8000-000000000001";
    const idSub = "00000000-0000-4000-8000-000000000002";
    const idTok = "00000000-0000-4000-8000-000000000003";
    const idShared = "00000000-0000-4000-8000-000000000004";
    const idCodex = "00000000-0000-4000-8000-000000000005";
    const idAgy = "00000000-0000-4000-8000-000000000006";
    const idOc = "00000000-0000-4000-8000-000000000007";
    const idOcEmpty = "00000000-0000-4000-8000-000000000008";
    const idCursor = "00000000-0000-4000-8000-000000000009";
    const idGrok = "00000000-0000-4000-8000-000000000010";
    const idMissing = "00000000-0000-4000-8000-000000000011";

    const claudePlanDir = accDir("claude_code", idPlan);
    writeFileSync(
      path.join(claudePlanDir, "provider.json"),
      JSON.stringify({ provider: "zai", key: "sk-zai-secret-key-value" }),
    );

    const claudeSubDir = accDir("claude_code", idSub);
    const claudeHostedDir = accDir("claude_code", idShared);
    const codexDir = accDir("codex", idCodex);
    const agyDir = accDir("antigravity", idAgy);
    const openCodeDir = accDir("opencode", idOc);
    writeFileSync(path.join(openCodeDir, "opencode-key.json"), JSON.stringify({ key: "oc-secret-api-key-123456" }));
    const openCodeSignedOut = accDir("opencode", idOcEmpty);
    const cursorDir = accDir("cursor", idCursor);
    writeFileSync(path.join(cursorDir, "cursor-key.json"), JSON.stringify({ key: "crsr_secret_key_987654321" }));

    const folders: AccountFolders = {
      accountDir: (kind, id) => {
        if (id === idMissing) return null;
        return path.join(root, kind, id);
      },
      agentHome: (kind, id) => path.join(root, "worker-home", kind, id),
    };

    const grants = (kind: string, id: string): AccountGrant | undefined => {
      if (kind === "claude_code" && id === idShared) return { kind: "hosted" };
      if (kind === "claude_code" && id === idTok) return { kind: "token", token: "sk-ant-oat01-tokenvalue123456" };
      return undefined;
    };
    mkdirSync(path.join(root, "worker-home", "claude_code", idTok), { recursive: true });
    expect(existsSync(claudeHostedDir)).toBe(true);
    expect(existsSync(openCodeSignedOut)).toBe(true);

    const built = await buildProviderInstances(
      [
        { kind: "claude_code", id: idPlan, label: "Z.ai Coding" },
        { kind: "claude_code", id: idSub },
        { kind: "claude_code", id: idTok, label: "Claude OAuth" },
        { kind: "claude_code", id: idShared, label: "Shared Host" },
        { kind: "codex", id: idCodex },
        { kind: "antigravity", id: idAgy },
        { kind: "opencode", id: idOc },
        { kind: "opencode", id: idOcEmpty },
        { kind: "cursor", id: idCursor },
        { kind: "grok", id: idGrok },
        { kind: "codex", id: idMissing },
      ],
      {
        folders,
        grants,
        resolveCli: (kind) => (isAccountKind(kind) ? `/usr/local/bin/${kind}` : undefined),
      },
    );

    const planId = t3ProviderInstanceId("claude_code", idPlan);
    expect(built.instances[planId]?.driver).toBe("claudeAgent");
    expect(built.instances[planId]?.config.homePath).toBe(claudePlanDir);
    expect(Array.isArray(built.instances[planId]?.config.customModels)).toBe(true);
    expect(built.instances[planId]?.environment.some((e) => e.name === "ANTHROPIC_AUTH_TOKEN" && e.sensitive)).toBe(
      true,
    );

    const tokId = t3ProviderInstanceId("claude_code", idTok);
    expect(built.instances[tokId]?.environment.some((e) => e.name === "CLAUDE_CODE_OAUTH_TOKEN" && e.sensitive)).toBe(
      true,
    );

    const cxId = t3ProviderInstanceId("codex", idCodex);
    expect(built.instances[cxId]?.config.homePath).toBe(codexDir);
    expect(built.instances[cxId]?.config.setupMode).toBe("existing");

    const agId = t3ProviderInstanceId("antigravity", idAgy);
    expect(built.instances[agId]?.environment.some((e) => e.name === "HOME" && e.value === agyDir)).toBe(true);

    const ocId = t3ProviderInstanceId("opencode", idOc);
    expect(built.instances[ocId]?.environment.some((e) => e.name === "OPENCODE_API_KEY" && e.sensitive)).toBe(true);

    const curId = t3ProviderInstanceId("cursor", idCursor);
    expect(built.instances[curId]?.environment.some((e) => e.name === "CURSOR_API_KEY" && e.sensitive)).toBe(true);

    expect(built.secrets).toContain("sk-zai-secret-key-value");
    expect(built.secrets).toContain("sk-ant-oat01-tokenvalue123456");
    expect(built.secrets).toContain("oc-secret-api-key-123456");
    expect(built.secrets).toContain("crsr_secret_key_987654321");

    expect(built.synced.find((s) => s.accountId === idShared)).toMatchObject({
      mode: "skipped",
      reason: "shared_host_only",
    });
    expect(built.synced.find((s) => s.accountId === idGrok)).toMatchObject({
      mode: "skipped",
      reason: "unsupported_in_t3_code",
    });
    expect(built.synced.find((s) => s.accountId === idOcEmpty)).toMatchObject({
      mode: "skipped",
      reason: "signed_out",
    });
    expect(built.synced.find((s) => s.accountId === idMissing)).toMatchObject({ mode: "skipped", reason: "missing" });
    expect(existsSync(claudeSubDir)).toBe(true);
  });

  test("syncT3SettingsFile preserves user instances, writes mode 0600, and keeps talos-* when instances is undefined", () => {
    const baseDir = tempDir("t3-settings-");
    dirs.push(baseDir);
    const userdata = path.join(baseDir, "userdata");
    mkdirSync(userdata, { recursive: true });
    writeFileSync(
      path.join(userdata, "settings.json"),
      JSON.stringify({
        theme: "dark",
        providerInstances: {
          "custom-local": { driver: "codex", displayName: "Custom", enabled: true },
          "talos-codex-stale": { driver: "codex", displayName: "Stale", enabled: true },
        },
      }),
    );

    const { settingsPath } = syncT3SettingsFile(baseDir, {
      "talos-claude-code-c1": {
        driver: "claudeAgent",
        displayName: "Claude",
        enabled: true,
        environment: [],
        config: { enabled: true },
      },
    });
    const parsed1 = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    expect(parsed1.enableProviderUpdateChecks).toBe(false);
    expect(Object.keys(parsed1.providerInstances as Record<string, unknown>)).toEqual([
      "custom-local",
      "talos-claude-code-c1",
    ]);
    if (process.platform !== "win32") {
      expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
    }

    syncT3SettingsFile(baseDir, undefined);
    const parsed2 = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    expect(Object.keys(parsed2.providerInstances as Record<string, unknown>)).toEqual([
      "custom-local",
      "talos-claude-code-c1",
    ]);
  });

  test("T3CodeManager authenticates PKCE/pairing, handles JSON & SSE, non-blocking steer during wait, 401 retry, secret redaction, and cleanup", async () => {
    const ws = tempDir("t3-mgr-");
    dirs.push(ws);
    const fakeSecret = "sk-ant-api03-supersecretvalueforredaction999";
    const fakeHttp = await startFakeT3HttpServer({
      sseTools: ["t3_thread_read"],
      delayToolsMs: { t3_thread_wait: 220 },
      secretToLeakInResponse: fakeSecret,
    });

    const spawned: FakeSpawned[] = [];
    const ocId = "00000000-0000-4000-8000-000000000099";
    const accDir = path.join(ws, "accs", "opencode", ocId);
    mkdirSync(accDir, { recursive: true });
    writeFileSync(path.join(accDir, "opencode-key.json"), JSON.stringify({ key: fakeSecret }));

    const mgr = new T3CodeManager({
      accounts: { accountDir: (_k, id) => (id === ocId ? accDir : null) },
      findBinary: () => "/bin/t3-fake",
      versionOf: async () => "t3 0.1.9-test",
      allocatePort: async () => fakeHttp.port,
      spawnServer: (_bin, _baseDir, port) => {
        const s = makeFakeChild();
        spawned.push(s);
        return { child: s.child, origin: `http://127.0.0.1:${port}` };
      },
      createPairing: async () => "pair-ok-cred-9999",
    });
    managers.push(mgr);

    const ctx = { agentId: "agent-1", workspaceReal: ws };
    const status = await mgr.status(ctx, {
      accounts: [{ kind: "opencode", id: ocId, label: "DeepSeek OpenCode" }],
      ensureRunning: true,
      includeCapabilities: true,
    });
    expect(status.installed).toBe(true);
    expect(status.running).toBe(true);
    expect(status.version).toBe("t3 0.1.9-test");
    expect(status.syncedProviders[0]?.mode).toBe("synced");
    expect(fakeHttp.authCount()).toBe(1);

    // Trigger 401 re-auth retry cleanly + verify secret redaction in result
    fakeHttp.expireNext();
    const readRes = await mgr.call(ctx, { tool: "t3_thread_read", arguments: { threadId: "thr-1" } });
    expect(readRes.ok).toBe(true);
    expect(fakeHttp.authCount()).toBe(2);
    expect(readRes.text ?? "").not.toContain(fakeSecret);
    expect(JSON.stringify(readRes.data ?? {})).not.toContain(fakeSecret);

    // Concurrent wait + steer must NOT deadlock behind wait's 220ms delay!
    const [waitOutcome, steerOutcome] = await Promise.all([
      mgr
        .call(ctx, { tool: "t3_thread_wait", arguments: { threadId: "thr-1" } })
        .then((r) => ({ r, doneAt: Date.now() })),
      mgr
        .call(ctx, {
          tool: "t3_thread_send",
          arguments: { threadId: "thr-1", mode: "steer", message: "Focus on tests" },
        })
        .then((r) => ({ r, doneAt: Date.now() })),
    ]);
    expect(waitOutcome.r.ok).toBe(true);
    expect(steerOutcome.r.ok).toBe(true);
    const waitCall = fakeHttp.calls.find((c) => c.tool === "t3_thread_wait");
    const steerCall = fakeHttp.calls.find((c) => c.tool === "t3_thread_send");
    expect(waitCall).toBeDefined();
    expect(steerCall).toBeDefined();
    if (steerCall && waitCall) expect(steerCall.at).toBeLessThan(waitCall.at);

    // Non-allowlisted tool refused
    expect(await errorCode(() => mgr.call(ctx, { tool: "t3_project_delete" as never }))).toBe("bad_request");

    // Closing manager kills process cleanly
    const stopped = await mgr.stop("agent-1");
    expect(stopped.stopped).toBe(true);
    expect(spawned[0]?.killedSignals).toContain("SIGTERM");
  });

  test("T3CodeManager works in stateless MCP mode without sending synthetic Mcp-Session-Id headers", async () => {
    const ws = tempDir("t3-stateless-");
    dirs.push(ws);
    const fakeHttp = await startFakeT3HttpServer({ stateless: true });
    const mgr = new T3CodeManager({
      findBinary: () => "/bin/t3-fake",
      versionOf: async () => "t3 0.1.9-test",
      allocatePort: async () => fakeHttp.port,
      spawnServer: (_bin, _baseDir, port) => ({ child: makeFakeChild().child, origin: `http://127.0.0.1:${port}` }),
      createPairing: async () => "pair-ok-stateless",
    });
    managers.push(mgr);

    const res = await mgr.call({ agentId: "a1", workspaceReal: ws }, { tool: "t3_project_list", arguments: {} });
    expect(res.ok).toBe(true);
    expect(fakeHttp.seenMcpSessionHeaders.every((h) => h === undefined)).toBe(true);
  });

  test("handlers.ts enforces commands gate, allowlist, and redacts describeOp; Supervisor strips forged t3Grants and grants real accounts", async () => {
    const ws = tempDir("t3-handlers-");
    dirs.push(ws);
    const agent = { id: "11111111-1111-4111-8111-111111111111", handle: "junin", name: "Junin" };
    const ctxBase: HandlerContext = {
      workspaceReal: ws,
      exec: false,
      token: "",
      t3Code: new T3CodeManager({ findBinary: () => null }),
    };
    const scope = { signal: new AbortController().signal, output: () => {} };

    expect(await errorCode(() => handleRequest(ctxBase, { op: "t3.status", agent }, scope))).toBe("exec_disabled");
    expect(
      await errorCode(() =>
        handleRequest({ ...ctxBase, exec: true }, { op: "t3.call", agent, tool: "pull_request_merge" as never }, scope),
      ),
    ).toBe("bad_request");

    // describeRequest never echoes prompts or arguments
    expect(
      describeRequest({
        op: "t3.call",
        tool: "t3_thread_launch",
        arguments: { message: "secret-prompt-text" },
        agent,
      }),
    ).toContain("t3.call t3_thread_launch");
    expect(
      describeRequest({
        op: "t3.call",
        tool: "t3_thread_launch",
        arguments: { message: "secret-prompt-text" },
        agent,
      }),
    ).not.toContain("secret-prompt-text");
    expect(describeRequest({ op: "t3.status", accounts: [{ kind: "opencode", id: "oc1" }], agent })).toContain(
      "t3.status",
    );

    // Supervisor strips forged t3Grants and forwards only root-resolved t3Grants
    const supHome = tempDir("t3-sup-");
    dirs.push(supHome);
    const users: AgentUser[] = [{ id: agent.id, user: "ag-junin", uid: 22000 }];
    writeFileSync(path.join(supHome, AGENT_USERS_FILE), JSON.stringify(users));

    class FakeWorker implements WorkerProcess {
      readonly stdin = new PassThrough();
      readonly stdout = new PassThrough();
      readonly stderr = new PassThrough();
      readonly got: Record<string, unknown>[] = [];
      readonly exited: Promise<unknown>;
      private exit: (c: unknown) => void = () => {};
      constructor(readonly user: AgentUser) {
        this.exited = new Promise((r) => {
          this.exit = r;
        });
        readLines(
          this.stdin,
          1 << 24,
          (l) => this.got.push(JSON.parse(l) as Record<string, unknown>),
          () => {},
        );
        this.stdin.on("end", () => this.exit(0));
      }
      send(f: Record<string, unknown>) {
        this.stdout.write(`${JSON.stringify(f)}\n`);
      }
      hello() {
        this.send({
          type: "hello",
          token: "",
          version: "0.10.0",
          protocol: MACHINE_PROTOCOL_VERSION,
          os: "linux",
          arch: "x64",
          hostname: "box",
          workspace: supHome,
          exec: true,
        });
      }
      kill() {
        this.exit(null);
      }
    }

    const workers: FakeWorker[] = [];
    const lent: string[] = [];
    const state: WorkerState = {
      access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true } },
      paused: { paused: false },
      limits: { maxConcurrentTasks: 2, taskMaxSeconds: 600, brainIdleMinutes: 10, brainMaxProcesses: 2 },
    };

    const idTok = "10000000-0000-4000-8000-000000000001";
    const idCx = "10000000-0000-4000-8000-000000000002";
    const idOcPriv = "10000000-0000-4000-8000-000000000003";

    const agentUser = users[0];
    if (!agentUser) throw new Error("missing agent user fixture");
    const sup = new Supervisor({
      home: supHome,
      user: () => agentUser,
      start: (user) => {
        const w = new FakeWorker(user);
        workers.push(w);
        return w;
      },
      token: "agm_test",
      server: "https://agentes.test",
      send: () => true,
      state: () => state,
      log: () => {},
      grant: async (kind, id) => {
        if (kind === "claude_code" && id === idTok) return { kind: "token", token: "sk-ant-oat01-realgrant99999" };
        if (kind === "codex" && id === idCx)
          return { kind: "codex_auth", auth: JSON.stringify({ tokens: { refresh_token: "rt" } }) };
        return null;
      },
      lend: async (kind, id, uid) => {
        lent.push(`${kind}:${id}:${uid}`);
      },
    });
    supervisors.push(sup);

    const runPromise = sup.run(
      {
        op: "t3.status",
        agent,
        accounts: [
          { kind: "claude_code", id: idTok },
          { kind: "codex", id: idCx },
          { kind: "opencode", id: idOcPriv },
        ],
        // Attempted server forgery must be stripped cleanly by Supervisor.
        t3Grants: { [`claude_code:${idTok}`]: { kind: "token", token: "sk-ant-oat01-forged000" } },
      } as unknown as MachineRequest,
      { signal: new AbortController().signal, output: () => {} },
    );
    runPromise.catch(() => undefined);

    await new Promise((r) => setTimeout(r, 30));
    const worker = workers[0];
    expect(worker).toBeDefined();
    worker?.hello();
    await new Promise((r) => setTimeout(r, 30));
    const reqFrame = worker?.got.find((f) => f.type === "request" && f.op === "t3.status") as
      | (Record<string, unknown> & { id: string; t3Grants?: Record<string, AccountGrant> })
      | undefined;
    expect(reqFrame).toBeDefined();
    if (!reqFrame || !worker) throw new Error("missing request frame");
    expect(reqFrame.t3Grants?.[`claude_code:${idTok}`]).toEqual({
      kind: "token",
      token: "sk-ant-oat01-realgrant99999",
    });
    expect(reqFrame.t3Grants?.[`codex:${idCx}`]?.kind).toBe("codex_auth");
    expect(lent).toContain(`opencode:${idOcPriv}:22000`);

    worker.send({
      type: "result",
      id: reqFrame.id,
      ok: true,
      data: { installed: true, running: true, syncedProviders: [] },
    });
    const out = await runPromise;
    expect(out).toMatchObject({ installed: true, running: true });
    expect(chmodSync).toBeDefined();
  });
});
