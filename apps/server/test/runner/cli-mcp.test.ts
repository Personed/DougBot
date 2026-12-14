import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseCliMcpSnapshot } from "@talos/adapters/machine-protocol";
import {
  CLAUDE_AI_MANAGE_URL,
  type CliMcpDeps,
  claudeDisabledToolsFor,
  codexDisabledOverrides,
  codexServerNames,
  computeCliMcpDivergences,
  createCliMcp,
  defaultCliMcpDeps,
  opencodeEnabledAcpServers,
  parseClaudeMcpList,
  parseCodexConfigToml,
  parseOpencodeList,
  readCliMcpCache,
  sanitizeError,
  sanitizeStdioTarget,
  sanitizeTargetUrl,
  stripJsonComments,
  validateAddInput,
  withoutCodexServer,
} from "../../runner/cli-mcp";
import { removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs.splice(0)));

interface Ran {
  command: string;
  args: string[];
  cwd: string;
}

/** A computer in a temporary folder: its own home, no real CLI, every program call answered by `answers`. */
function computer(
  opts: {
    installed?: string[];
    answers?: Record<string, { code: number | null; stdout: string }>;
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
  } = {},
) {
  const home = tempDir("cli-mcp-home-");
  const runnerHome = tempDir("cli-mcp-runner-");
  dirs.push(home, runnerHome);
  const ran: Ran[] = [];
  const installed = new Set(opts.installed ?? ["claude", "codex", "opencode"]);
  const deps: Partial<CliMcpDeps> = {
    ...defaultCliMcpDeps(runnerHome),
    homedir: home,
    platform: "darwin",
    env: { PATH: "/nowhere" },
    which: (command) => installed.has(command),
    exec: async (command, args, o) => {
      ran.push({ command, args, cwd: o.cwd });
      const answer = opts.answers?.[`${command} ${args.join(" ")}`];
      return answer ? { ...answer, stderr: "" } : { code: 1, stdout: "", stderr: "not here" };
    },
    fetch: opts.fetch ?? (async () => new Response(null, { status: 401 })),
    now: () => new Date("2026-12-08T12:00:00.000Z"),
    runnerHome,
  };
  const file = (rel: string) => path.join(home, rel);
  const put = (rel: string, text: string) => {
    mkdirSync(path.dirname(file(rel)), { recursive: true });
    writeFileSync(file(rel), text);
  };
  const read = (rel: string) => readFileSync(file(rel), "utf8");
  return { home, runnerHome, deps, ran, put, read, file, cli: createCliMcp(deps) };
}

describe("redaction", () => {
  test("a URL keeps its origin and path, never a query, userinfo or a token in the path", () => {
    expect(sanitizeTargetUrl("https://user:pw@mcp.acme.dev/v1/mcp?api_key=abc#x")).toBe("https://mcp.acme.dev/v1/mcp");
    expect(sanitizeTargetUrl("https://hooks.acme.dev/s/sk-live_abcdefghijklmnop1234/mcp")).toBe(
      "https://hooks.acme.dev/s/•••/mcp",
    );
    expect(sanitizeTargetUrl("ftp://acme.dev/x")).toBe("");
    expect(sanitizeTargetUrl("not a url")).toBe("");
  });

  test("a command line masks secret flags, tokens and assignments", () => {
    expect(sanitizeStdioTarget("npx", ["-y", "@acme/mcp", "--token", "abc123"])).toBe("npx -y @acme/mcp --token •••");
    expect(sanitizeStdioTarget("node", ["server.js", "--api-key=xyz"])).toBe("node server.js --api-key=•••");
    expect(sanitizeStdioTarget("env", ["GITHUB_TOKEN=ghp_fake", "run"])).toBe("env GITHUB_TOKEN=••• run");
    expect(sanitizeStdioTarget("run", ["ghp_aaaaaaaaaaaaaaaaaaaaaaaa"])).toBe("run •••");
    expect(sanitizeStdioTarget("my tool", ["a b"])).toBe('"my tool" "a b"');
  });

  test("an error loses its token, header value and query", () => {
    const said = sanitizeError(
      "\u001b[31mfailed\u001b[0m Authorization: Bearer sk-fake_zzzzzzzzzzzzzzzz at https://x.dev/mcp?key=1 token=abc",
    );
    expect(said).not.toContain("sk-fake");
    expect(said).not.toContain("key=1");
    expect(said).not.toContain("abc");
    expect(said).not.toContain("\u001b");
    expect(said).toContain("https://x.dev/mcp");
  });

  test("a short token after an auth scheme, in a JSON body or a header argument never shows", () => {
    for (const raw of [
      "401 Authorization: Bearer abc123def456ghi789",
      "header Authorization=Bearer shortTok99 rejected",
      '{"access_token":"plainsecret42","error":"bad"}',
      "x-api-key: k3y_abc rejected",
      "Bearer tok-777 expired",
    ]) {
      const said = sanitizeError(raw);
      for (const secret of ["abc123def456ghi789", "shortTok99", "plainsecret42", "k3y_abc", "tok-777"])
        expect(said).not.toContain(secret);
    }
    expect(sanitizeError("401 Authorization: Bearer abc123")).toBe("401 Authorization: Bearer •••");
    expect(
      sanitizeStdioTarget("npx", ["mcp-remote", "https://x.dev/mcp", "--header", "Authorization: Bearer shorttok"]),
    ).toBe('npx mcp-remote https://x.dev/mcp --header "Authorization: •••"');
    expect(sanitizeStdioTarget("npx", ["mcp-remote", "--header=X-Api-Key:abc"])).toBe(
      'npx mcp-remote "--header=X-Api-Key: •••"',
    );
    expect(sanitizeStdioTarget("curl", ["-H", "X-Custom: plain"])).toBe('curl -H "X-Custom: •••"');
    expect(sanitizeStdioTarget("run", ["Bearer", "plainvalue"])).toBe("run Bearer •••");
    // What isn't a secret stays readable.
    expect(sanitizeStdioTarget("uvx", ["blender-mcp", "--port", "9876"])).toBe("uvx blender-mcp --port 9876");
  });

  test("JSONC loses comments and trailing commas, not a URL in a string", () => {
    const parsed = JSON.parse(stripJsonComments('{\n // note\n "a": "https://x.dev/y", /* b */ "c": [1,2,],\n}'));
    expect(parsed).toEqual({ a: "https://x.dev/y", c: [1, 2] });
  });

  test("JSONC: a comma and a bracket inside a string stay, a trailing one after a comment goes", () => {
    const parsed = JSON.parse(stripJsonComments('{ "args": ["a,]", "b, }", "c\\",}"], "d": 1, // last\n }'));
    expect(parsed).toEqual({ args: ["a,]", "b, }", 'c",}'], d: 1 });
  });
});

describe("Claude Code", () => {
  test("`claude mcp list` rows: account, plugin, own and project servers", () => {
    const rows = parseClaudeMcpList(
      [
        "Checking MCP server health...",
        "",
        "claude.ai Linear: https://mcp.linear.app/mcp - ✓ Connected",
        "plugin:github:github: https://api.githubcopilot.com/mcp/ (HTTP) - ! Needs authentication",
        "fs: npx -y @modelcontextprotocol/server-filesystem /tmp - ✓ Connected",
        "proj: https://p.dev/mcp?token=secret (HTTP) - ✗ Failed to connect",
        "agentes: node bridge.js - ✓ Connected",
      ].join("\n"),
      new Set(["proj"]),
    );
    expect(rows.map((r) => [r.id, r.source, r.status])).toEqual([
      ["claude.ai Linear", "claude_ai", "connected"],
      ["plugin:github:github", "plugin", "needs_auth"],
      ["fs", "user", "connected"],
      ["proj", "project", "failed"],
    ]);
    expect(rows[0]?.manageUrl).toBe(CLAUDE_AI_MANAGE_URL);
    expect(rows[1]?.plugin).toBe("github");
    expect(rows[1]?.authCommand).toBe("claude mcp login plugin:github:github");
    expect(rows[2]?.removable).toBe(true);
    expect(rows[3]?.removable).toBeUndefined();
    expect(rows[3]?.target).toBe("https://p.dev/mcp");
  });

  test("Claude Code 2.1's own words (`✘ Failed`, `⏸ Pending approval`) read as its states", () => {
    // As `claude mcp list` 2.1.337 printed them in an isolated home.
    const rows = parseClaudeMcpList(
      [
        "Checking MCP server health…",
        "",
        'keep-me: qa-keep  - ✘ Failed to connect — ENOENT: Executable not found in $PATH: "qa-keep"',
        "my-server: http://127.0.0.1:9/mcp?key=q-secret (HTTP) - ✘ Failed to connect — ECONNREFUSED: TypeError dialing http://127.0.0.1:9[redacted]?key=REDACTED (ECONNREFUSED)",
        "sse.one: http://127.0.0.1:9/sse (SSE) - ✘ Failed to connect — SSE error: ECONNREFUSED: Unable to connect.",
        "projsrv: node server.js --api-key sekret - ⏸ Pending approval (run `claude` to approve)",
      ].join("\n"),
      new Set(["projsrv"]),
    );
    expect(rows.map((r) => [r.id, r.source, r.transport, r.status, r.target])).toEqual([
      ["keep-me", "user", "stdio", "failed", "qa-keep"],
      ["my-server", "user", "http", "failed", "http://127.0.0.1:9/mcp"],
      ["sse.one", "user", "sse", "failed", "http://127.0.0.1:9/sse"],
      ["projsrv", "project", "stdio", "unchecked", "node server.js --api-key •••"],
    ]);
    expect(rows[0]?.error).toBe('Failed to connect — ENOENT: Executable not found in $PATH: "qa-keep"');
    expect(rows[1]?.error).not.toContain("key=");
  });

  test("a failure whose own words hold ` - ` keeps its state, and the error never its token", () => {
    const rows = parseClaudeMcpList(
      [
        "acme.api: https://u:p@acme.io/mcp?key=zzz (HTTP) - ✗ Failed to connect - ECONNREFUSED 127.0.0.1:8080",
        "my-server: npx -y @acme/mcp --token abc123 - ✗ Failed to connect — Authorization: Bearer abcdef1234567890 rejected",
        "web: https://web.dev/mcp - ✔ Connected",
        "flag: node s.js --mode - x - ✓ Connected",
        "projsrv: node server.js - Not checked (folder not trusted; run `claude` here)",
      ].join("\n"),
      new Set(["projsrv"]),
    );
    expect(rows.map((r) => [r.id, r.status, r.target])).toEqual([
      ["acme.api", "failed", "https://acme.io/mcp"],
      ["my-server", "failed", "npx -y @acme/mcp --token •••"],
      ["web", "connected", "https://web.dev/mcp"],
      ["flag", "connected", "node s.js --mode - x"],
      ["projsrv", "unchecked", "node server.js"],
    ]);
    expect(rows[0]?.error).toBe("Failed to connect - ECONNREFUSED 127.0.0.1:8080");
    expect(rows[1]?.error).not.toContain("abcdef1234567890");
    expect(rows[4]?.source).toBe("project");
  });

  test("without a check: the file's servers, the last check's states and account servers", async () => {
    const c = computer();
    c.put(
      ".claude.json",
      JSON.stringify({
        mcpServers: {
          fs: { command: "npx", args: ["-y", "fs-mcp"], env: { API_TOKEN: "do-not-leak" } },
          web: { type: "http", url: "https://web.dev/mcp", headers: { Authorization: "Bearer do-not-leak" } },
          agentes: { command: "node" },
        },
      }),
    );
    const before = await c.cli.list(false);
    const claude = before.engines.find((e) => e.engine === "claude");
    expect(claude?.configPath).toBe("~/.claude.json");
    expect(claude?.servers.map((s) => [s.id, s.status])).toEqual([
      ["fs", "unchecked"],
      ["web", "unchecked"],
    ]);
    expect(JSON.stringify(before)).not.toContain("do-not-leak");
    expect(c.ran).toEqual([]);
  });

  test("a check runs `claude mcp list`, keeps its answer for the next look and never leaks a value", async () => {
    const c = computer({
      installed: ["claude"],
      answers: {
        "claude mcp list": {
          code: 0,
          stdout:
            "claude.ai Notion: https://mcp.notion.com/mcp - ✓ Connected\nfs: npx -y fs-mcp - ✗ Failed to connect\n",
        },
      },
    });
    c.put(
      ".claude.json",
      JSON.stringify({ mcpServers: { fs: { command: "npx", args: ["-y", "fs-mcp"], env: { K: "do-not-leak" } } } }),
    );
    const checked = await c.cli.list(true);
    const claude = checked.engines.find((e) => e.engine === "claude");
    expect(claude?.checkedAt).toBe("2026-12-08T12:00:00.000Z");
    expect(claude?.servers.map((s) => [s.id, s.status])).toEqual([
      ["claude.ai Notion", "connected"],
      ["fs", "failed"],
    ]);
    expect(c.ran.map((r) => r.command)).toEqual(["claude"]);
    // The cache file holds the snapshot, readable by the parser, and no secret.
    const cached = readCliMcpCache({ readFile: (f) => readFileSync(f, "utf8") }, c.runnerHome);
    expect(cached?.engines.find((e) => e.engine === "claude")?.servers).toHaveLength(2);
    expect(readFileSync(path.join(c.runnerHome, "cli-mcp-cache.json"), "utf8")).not.toContain("do-not-leak");
    // The next look without a check keeps the account's server and the state.
    const after = await c.cli.list(false);
    expect(after.engines.find((e) => e.engine === "claude")?.servers.map((s) => [s.id, s.status])).toEqual([
      ["claude.ai Notion", "connected"],
      ["fs", "failed"],
    ]);
  });

  test("a CLI that isn't installed is said so and never run", async () => {
    const c = computer({ installed: [] });
    const snap = await c.cli.list(true);
    expect(snap.engines.every((e) => !e.installed)).toBe(true);
    expect(c.ran).toEqual([]);
    expect(parseCliMcpSnapshot(JSON.parse(JSON.stringify(snap)))).not.toBeNull();
  });
});

describe("Codex", () => {
  test("an array over several lines and an inline table are read as Codex reads them", () => {
    const servers = parseCodexConfigToml(
      [
        "[mcp_servers.x]",
        'command = "npx"',
        "args = [",
        '  "-y", # the package',
        '  "pkg]",',
        "]",
        'env = { A = "1", "B-2" = "two" }',
        "[mcp_servers.h]",
        'url = "https://h.dev/mcp"',
        'http_headers = { Authorization = "Bearer t" }',
      ].join("\n"),
    );
    expect(servers.get("x")).toMatchObject({ command: "npx", args: ["-y", "pkg]"], env: { A: "1", "B-2": "two" } });
    expect(servers.get("h")?.headers).toEqual({ Authorization: "Bearer t" });
  });

  test("its TOML tables: servers, env and headers, disabled, our own left out", () => {
    const servers = parseCodexConfigToml(
      [
        'model = "gpt-5"',
        "[mcp_servers.fs]",
        'command = "npx"',
        'args = ["-y", "fs-mcp"]',
        "[mcp_servers.fs.env]",
        'TOKEN = "x"',
        '[mcp_servers."web-api"]',
        'url = "https://web.dev/mcp"',
        "enabled = false",
        "[mcp_servers.web-api.http_headers]",
        'X-Key = "y"',
        "[mcp_servers.agenteschat_agentes]",
        'command = "node"',
        "[profiles.x]",
        'command = "nope"',
      ].join("\n"),
    );
    expect([...servers.keys()]).toEqual(["fs", "web-api"]);
    expect(servers.get("fs")?.env).toEqual({ TOKEN: "x" });
    expect(servers.get("web-api")?.enabled).toBe(false);
    expect(servers.get("web-api")?.headers).toEqual({ "X-Key": "y" });
  });

  test("a check probes an HTTP server: 401 asks to sign in, with Codex's login command", async () => {
    const asked: string[] = [];
    const c = computer({
      installed: ["codex"],
      fetch: async (url) => {
        asked.push(url);
        return new Response(null, { status: 401 });
      },
    });
    c.put(
      ".codex/config.toml",
      '[mcp_servers.web]\nurl = "https://web.dev/mcp"\n\n[mcp_servers.gone]\ncommand = "nope-cli"\n',
    );
    const snap = await c.cli.list(true);
    const codex = snap.engines.find((e) => e.engine === "codex");
    expect(codex?.configPath).toBe("~/.codex/config.toml");
    expect(codex?.servers.map((s) => [s.id, s.status, s.authCommand])).toEqual([
      ["web", "needs_auth", "codex mcp login web"],
      ["gone", "failed", undefined],
    ]);
    expect(asked).toEqual(["https://web.dev/mcp"]);
  });

  test("removing a table keeps every other line and comment", () => {
    const text =
      '# mine\nmodel = "x"\n\n[mcp_servers.a]\ncommand = "a"\n[mcp_servers.a.env]\nK = "v"\n\n[mcp_servers.b]\ncommand = "b"\n';
    const { text: out, removed } = withoutCodexServer(text, "a");
    expect(removed).toBe(true);
    expect(out).toBe('# mine\nmodel = "x"\n\n[mcp_servers.b]\ncommand = "b"\n');
    expect(withoutCodexServer(text, "zz").removed).toBe(false);
  });

  test("a turn's overrides turn the named servers off", () => {
    // Codex splits a `-c` path on every dot and reads no quotes: a dotted name goes in one inline table it merges.
    expect(codexDisabledOverrides(["web", "a.b", "web", "agentes", "", "my-server", "c.d"])).toEqual([
      'mcp_servers={"a.b"={enabled=false},"c.d"={enabled=false}}',
      "mcp_servers.my-server.enabled=false",
      "mcp_servers.web.enabled=false",
    ]);
    expect(codexDisabledOverrides(["web", "a.b"]).join(" ")).not.toContain('mcp_servers."');
  });

  test("a server no longer in Codex's file is never named: Codex would refuse its whole config", () => {
    const present = codexServerNames("/codex", {
      readFile: (f) => (f === "/codex/config.toml" ? '[mcp_servers.web]\nurl = "https://w.dev/mcp"\n' : null),
    });
    expect([...present]).toEqual(["web"]);
    expect(codexDisabledOverrides(["web", "gone", "a.b"], present)).toEqual(["mcp_servers.web.enabled=false"]);
    expect(codexDisabledOverrides(["gone"], new Set())).toEqual([]);
    expect([...codexServerNames("/nowhere", { readFile: () => null })]).toEqual([]);
  });
});

describe("OpenCode", () => {
  test("OpenCode's list words map to states", () => {
    const said = parseOpencodeList("● ✓ fs connected\n● ✗ web failed: timeout token=abc\n○ gh needs auth\n", [
      "fs",
      "web",
      "gh",
    ]);
    expect(said.get("fs")).toEqual({ status: "connected" });
    expect(said.get("web")?.status).toBe("failed");
    expect(said.get("web")?.error).not.toContain("abc");
    expect(said.get("gh")).toEqual({ status: "needs_auth" });
  });

  test("OpenCode 2's `disabled: true` is off, in `mcp.servers` and beside it, and never goes to a session", async () => {
    const c = computer({ installed: [] });
    c.put(
      ".config/opencode/opencode.json",
      JSON.stringify({
        mcp: {
          old: { type: "local", command: ["o"], disabled: true },
          servers: {
            fs: { type: "local", command: ["fs"] },
            off: { type: "remote", url: "https://off.dev/mcp", disabled: true },
          },
        },
      }),
    );
    const snap = await c.cli.list(false);
    const opencode = snap.engines.find((e) => e.engine === "opencode");
    expect(opencode?.servers.map((s) => [s.id, s.status])).toEqual([
      ["fs", "unchecked"],
      ["off", "disabled"],
      ["old", "disabled"],
    ]);
    const acp = opencodeEnabledAcpServers([], c.file(".config/opencode"), {
      readFile: (f) => {
        try {
          return readFileSync(f, "utf8");
        } catch {
          return null;
        }
      },
    });
    expect(acp.map((s) => s.name)).toEqual(["fs"]);
  });

  test("OpenCode 2 is listed standalone: its plain `mcp list` asks (and starts) its background service", async () => {
    const c = computer({
      installed: ["opencode"],
      answers: { "opencode --version": { code: 0, stdout: "2.4.3\n" } },
    });
    c.put(
      ".config/opencode/opencode.json",
      JSON.stringify({ mcp: { servers: { fs: { type: "local", command: ["fs"] } } } }),
    );
    await c.cli.list(true);
    const lists = c.ran.filter((r) => r.command === "opencode" && r.args[0] === "mcp");
    expect(lists.map((r) => r.args)).toEqual([["mcp", "list", "--standalone"]]);
    const one = computer({
      installed: ["opencode"],
      answers: { "opencode --version": { code: 0, stdout: "1.4.0\n" } },
    });
    one.put(".config/opencode/opencode.json", JSON.stringify({ mcp: { fs: { type: "local", command: ["fs"] } } }));
    await one.cli.list(true);
    expect(one.ran.filter((r) => r.args[0] === "mcp").map((r) => r.args)).toEqual([["mcp", "list"]]);
  });

  test("an ACP session gets the file's enabled servers less the ones turned off", () => {
    const c = computer();
    c.put(
      ".config/opencode/opencode.jsonc",
      `{
        // mine
        "mcp": {
          "fs": { "type": "local", "command": ["npx", "-y", "fs"], "environment": { "K": "v" } },
          "web": { "type": "remote", "url": "https://web.dev/mcp", "headers": { "X": "y" } },
          "off": { "type": "local", "command": ["x"], "enabled": false },
          "cut": { "type": "local", "command": ["y"] },
        },
      }`,
    );
    const servers = opencodeEnabledAcpServers(["cut"], c.file(".config/opencode"), {
      readFile: (f) => {
        try {
          return readFileSync(f, "utf8");
        } catch {
          return null;
        }
      },
    });
    expect(servers).toEqual([
      { name: "fs", command: "npx", args: ["-y", "fs"], env: [{ name: "K", value: "v" }] },
      { type: "http", name: "web", url: "https://web.dev/mcp", headers: [{ name: "X", value: "y" }] },
    ]);
  });
});

describe("writes", () => {
  test("the add form is checked as the files take it", () => {
    const ok = validateAddInput({
      name: "fs",
      engines: ["claude", "claude"],
      transport: "stdio",
      command: " npx ",
      args: ["-y"],
    });
    expect(ok).toEqual({ name: "fs", engines: ["claude"], transport: "stdio", command: "npx", args: ["-y"], env: {} });
    expect(() =>
      validateAddInput({ name: "agentes", engines: ["claude"], transport: "stdio", command: "x" }),
    ).toThrow();
    expect(() =>
      validateAddInput({ name: "bad name", engines: ["claude"], transport: "stdio", command: "x" }),
    ).toThrow();
    expect(() => validateAddInput({ name: "a", engines: [], transport: "stdio", command: "x" })).toThrow();
    expect(() =>
      validateAddInput({ name: "a", engines: ["codex"], transport: "http", url: "file:///etc/passwd" }),
    ).toThrow();
    expect(() =>
      validateAddInput({ name: "a", engines: ["codex"], transport: "stdio", command: "x", env: { "BAD-VAR": "v" } }),
    ).toThrow();
    expect(() =>
      validateAddInput({
        name: "a",
        engines: ["codex"],
        transport: "http",
        url: "https://x.dev",
        headers: { X: "a\nb" },
      }),
    ).toThrow();
  });

  test("adding to all three writes each CLI's own file, others' entries kept, mode 600", async () => {
    const c = computer({ installed: ["claude", "codex"] });
    c.put(".claude.json", JSON.stringify({ numStartups: 3, mcpServers: { old: { command: "old" } } }));
    c.put(".codex/config.toml", '# keep me\nmodel = "x"\n');
    const result = await c.cli.add({
      name: "github",
      engines: ["claude", "codex", "opencode"],
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: { GITHUB_TOKEN: "do-not-leak" },
    });
    expect(result.results).toEqual([
      { engine: "claude", ok: true },
      { engine: "codex", ok: true },
      { engine: "opencode", ok: true },
    ]);
    const claude = JSON.parse(c.read(".claude.json"));
    expect(claude.numStartups).toBe(3);
    expect(claude.mcpServers.old).toEqual({ command: "old" });
    expect(claude.mcpServers.github).toEqual({
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: { GITHUB_TOKEN: "do-not-leak" },
    });
    expect(c.read(".codex/config.toml")).toBe(
      '# keep me\nmodel = "x"\n\n[mcp_servers.github]\ncommand = "npx"\nargs = ["-y", "@modelcontextprotocol/server-github"]\n\n[mcp_servers.github.env]\nGITHUB_TOKEN = "do-not-leak"\n',
    );
    const opencode = JSON.parse(c.read(".config/opencode/opencode.json"));
    expect(opencode.mcp.github).toEqual({
      type: "local",
      command: ["npx", "-y", "@modelcontextprotocol/server-github"],
      environment: { GITHUB_TOKEN: "do-not-leak" },
      enabled: true,
    });
    expect(statSync(c.file(".config/opencode/opencode.json")).mode & 0o777).toBe(0o600);
    // The answer's snapshot shows the server and none of its values.
    expect(JSON.stringify(result.snapshot)).not.toContain("do-not-leak");
    expect(result.snapshot?.engines.every((e) => e.servers.some((s) => s.id === "github"))).toBe(true);
  });

  test("an OpenCode 2 file gets the server under `mcp.servers`", async () => {
    const c = computer({ answers: { "opencode --version": { code: 0, stdout: "2.1.0\n" } } });
    await c.cli.add({ name: "web", engines: ["opencode"], transport: "http", url: "https://web.dev/mcp" });
    // As OpenCode 2's own `mcp add --global` writes it: no on/off field (OpenCode 2 reads `disabled`, drops `enabled`).
    expect(JSON.parse(c.read(".config/opencode/opencode.json")).mcp.servers.web).toEqual({
      type: "remote",
      url: "https://web.dev/mcp",
    });
  });

  test("an OpenCode 1 file keeps `mcp.<name>` with `enabled`; OpenCode 2 adds beside an OpenCode 1 file", async () => {
    const one = computer({ answers: { "opencode --version": { code: 0, stdout: "1.4.0\n" } } });
    await one.cli.add({ name: "web", engines: ["opencode"], transport: "http", url: "https://web.dev/mcp" });
    expect(JSON.parse(one.read(".config/opencode/opencode.json")).mcp.web).toEqual({
      type: "remote",
      url: "https://web.dev/mcp",
      enabled: true,
    });
    const two = computer({ answers: { "opencode --version": { code: 0, stdout: "2.4.3\n" } } });
    two.put(".config/opencode/opencode.json", '{"mcp": {"fs": {"type": "local", "command": ["fs"]}}}');
    await two.cli.add({ name: "web", engines: ["opencode"], transport: "http", url: "https://web.dev/mcp" });
    const mcp = JSON.parse(two.read(".config/opencode/opencode.json")).mcp;
    expect(mcp.fs).toEqual({ type: "local", command: ["fs"] });
    expect(mcp.servers.web).toEqual({ type: "remote", url: "https://web.dev/mcp" });
  });

  test("a broken file is reported for that CLI alone and left as it was", async () => {
    const c = computer();
    c.put(".claude.json", "{ not json");
    const result = await c.cli.add({
      name: "web",
      engines: ["claude", "codex"],
      transport: "http",
      url: "https://web.dev/mcp",
    });
    expect(result.results[0]).toMatchObject({ engine: "claude", ok: false });
    expect(result.results[0]?.error).toContain("~/.claude.json");
    expect(result.results[1]).toEqual({ engine: "codex", ok: true });
    expect(c.read(".claude.json")).toBe("{ not json");
  });

  test("removing takes the server out of each file; one that isn't there says so", async () => {
    const c = computer();
    c.put(".claude.json", JSON.stringify({ mcpServers: { a: { command: "a" }, b: { command: "b" } } }));
    c.put(".codex/config.toml", '[mcp_servers.a]\ncommand = "a"\n');
    const result = await c.cli.remove({ name: "a", engines: ["claude", "codex", "opencode"] });
    expect(result.results.map((r) => [r.engine, r.ok])).toEqual([
      ["claude", true],
      ["codex", true],
      ["opencode", false],
    ]);
    expect(Object.keys(JSON.parse(c.read(".claude.json")).mcpServers)).toEqual(["b"]);
    expect(c.read(".codex/config.toml")).toBe("\n");
    await expect(c.cli.remove({ name: "agentes", engines: ["claude"] })).rejects.toThrow();
  });
});

describe("per turn", () => {
  test("Claude Code: tools of the servers turned off, project servers left out, account connectors all off", () => {
    const r = claudeDisabledToolsFor(
      ["fs", "claude.ai Linear", "plugin:github:github", "claude.ai My Notes"],
      ["claude.ai Linear", "claude.ai My Notes"],
    );
    expect(r.disallowedTools).toEqual([
      "mcp__fs__*",
      "mcp__fs",
      "mcp__claude_ai_Linear__*",
      "mcp__claude_ai_Linear",
      "mcp__plugin_github_github__*",
      "mcp__plugin_github_github",
      "mcp__claude_ai_My_Notes__*",
      "mcp__claude_ai_My_Notes",
    ]);
    expect(r.disabledMcpjsonServers).toEqual(["fs"]);
    expect(r.disableAllClaudeAi).toBe(true);
    expect(
      claudeDisabledToolsFor(["claude.ai Linear"], ["claude.ai Linear", "claude.ai Other"]).disableAllClaudeAi,
    ).toBe(false);
  });
});

describe("divergences and sync", () => {
  test("detects config divergences across CLIs with zero false positives and zero leaked secrets or hashes", async () => {
    const c = computer({ installed: ["claude", "codex", "opencode"] });
    const secretA = "ghp_superSecretTokenValueAlpha999";
    const secretB = "ghp_superSecretTokenValueBeta888";
    const secretQuery = "tenant=acme-secret-42";
    const shaA = Bun.CryptoHasher.hash("sha256", secretA, "hex");
    const shaB = Bun.CryptoHasher.hash("sha256", secretB, "hex");

    c.put(
      ".claude.json",
      JSON.stringify({
        mcpServers: {
          // Identical across all 3 (`sse` vs `http`, header case, trailing slash normalized).
          clean: { type: "sse", url: "https://clean.example.com/mcp/", headers: { Authorization: "Bearer same" } },
          // Stdio: differs on env_keys, env_values, redacted args, and disabled in Codex.
          github: {
            command: "npx",
            args: ["-y", "@mcp/github", "--token", secretA],
            env: { GITHUB_TOKEN: secretA, DEBUG: "1" },
          },
          // Remote: differs on url_query, header_keys, header_values.
          linear: {
            type: "http",
            url: `https://mcp.linear.app/mcp?${secretQuery}`,
            headers: { "X-Api-Key": "lin-a", "X-Env": "prod" },
          },
        },
      }),
    );
    c.put(
      ".codex/config.toml",
      [
        "# Personal Codex config",
        "[mcp_servers.clean]",
        'url = "https://clean.example.com/mcp"',
        "[mcp_servers.clean.http_headers]",
        'authorization = "Bearer same"',
        "",
        "[mcp_servers.github]",
        'command = "npx"',
        `args = ["-y", "@mcp/github", "--token", "${secretB}"]`,
        "enabled = false",
        "[mcp_servers.github.env]",
        `GITHUB_TOKEN = "${secretB}"`,
        "",
        "[mcp_servers.linear]",
        'url = "https://mcp.linear.app/mcp?tenant=other"',
        "[mcp_servers.linear.http_headers]",
        'x-api-key = "lin-b"',
        "",
        "[mcp_servers.codex_env_only]",
        'url = "https://env.example.com/mcp"',
        'bearer_token_env_var = "MY_TOKEN"',
      ].join("\n"),
    );
    c.put(
      ".config/opencode/opencode.json",
      JSON.stringify({
        mcp: {
          servers: {
            clean: { type: "remote", url: "https://clean.example.com/mcp", headers: { AUTHORIZATION: "Bearer same" } },
            github: {
              type: "local",
              command: ["npx", "-y", "@mcp/github", "--token", secretA],
              environment: { GITHUB_TOKEN: secretA, DEBUG: "1" },
            },
          },
        },
      }),
    );

    const snap = await c.cli.list(false);
    const json = JSON.stringify(snap);
    for (const secret of [secretA, secretB, secretQuery, "lin-a", "lin-b", shaA, shaB]) {
      expect(json).not.toContain(secret);
    }

    const parsed = parseCliMcpSnapshot(JSON.parse(json));
    expect(parsed?.divergences?.map((d) => d.name)).toEqual(["github", "linear"]);

    const gh = parsed?.divergences?.find((d) => d.name === "github");
    expect(gh?.engines).toEqual(["claude", "codex", "opencode"]);
    expect(gh?.fields.sort()).toEqual(["args", "disabled_in_file", "env_keys", "env_values"]);
    expect(gh?.diffEnvKeys).toEqual(["GITHUB_TOKEN"]);
    expect(gh?.byEngine.claude?.valueGroup?.["env:GITHUB_TOKEN"]).toBe("A");
    expect(gh?.byEngine.codex?.valueGroup?.["env:GITHUB_TOKEN"]).toBe("B");
    expect(gh?.byEngine.opencode?.valueGroup?.["env:GITHUB_TOKEN"]).toBe("A");
    expect(gh?.byEngine.claude?.valueGroup?.args).toBe("A");
    expect(gh?.byEngine.codex?.valueGroup?.args).toBe("B");
    expect(gh?.byEngine.codex?.disabledInFile).toBe(true);

    const lin = parsed?.divergences?.find((d) => d.name === "linear");
    expect(lin?.fields.sort()).toEqual(["header_keys", "header_values", "url_query"]);
    expect(lin?.diffHeaderKeys).toEqual(["x-api-key"]);
    expect(lin?.byEngine.claude?.valueGroup?.url_query).toBe("A");
    expect(lin?.byEngine.codex?.valueGroup?.url_query).toBe("B");

    // Codex `env_http_headers` & `bearer_token_env_var` are parsed without leaking values.
    const parsedCodex = parseCodexConfigToml(c.read(".codex/config.toml"));
    expect(parsedCodex.get("codex_env_only")?.bearerTokenEnvVar).toBe("MY_TOKEN");

    // Sync resolves `github` locally from Claude -> Codex & OpenCode and keeps TOML comments.
    const synced = await c.cli.sync({ name: "github", fromEngine: "claude", toEngines: ["codex", "opencode"] });
    expect(synced.results).toEqual([
      { engine: "codex", ok: true },
      { engine: "opencode", ok: true },
    ]);
    expect(c.read(".codex/config.toml")).toContain("# Personal Codex config");
    expect(parseCodexConfigToml(c.read(".codex/config.toml")).get("github")?.env?.GITHUB_TOKEN).toBe(secretA);
    expect(statSync(c.file(".codex/config.toml")).mode & 0o777).toBe(0o600);
    expect(synced.snapshot?.divergences?.map((d) => d.name)).toEqual(["linear"]);

    // Codex server using `bearer_token_env_var` refuses copy because Codex holds an env-var name, not a literal token.
    await expect(c.cli.sync({ name: "codex_env_only", fromEngine: "codex", toEngines: ["claude"] })).rejects.toThrow(
      /environment variables/,
    );
  });

  test("computeCliMcpDivergences skips uninstalled engines and flags transport/url/command diffs", () => {
    const diffs = computeCliMcpDivergences(
      {
        claude: new Map([["x", { transport: "stdio", command: "uvx", args: ["a"] }]]),
        codex: new Map([["x", { transport: "http", url: "https://x.dev/mcp" }]]),
        opencode: new Map([["x", { transport: "http", url: "https://y.dev/mcp" }]]),
      },
      new Set(["claude", "codex"]),
    );
    expect(diffs).toHaveLength(1);
    expect(diffs[0]?.engines).toEqual(["claude", "codex"]);
    expect(diffs[0]?.fields).toEqual(["transport"]);

    // `parseCliMcpSnapshot` rejects invalid groups and malformed divergences.
    const clean = parseCliMcpSnapshot({
      supported: true,
      at: "2026-12-09T00:00:00.000Z",
      engines: [],
      divergences: [
        {
          name: "only_one",
          engines: ["claude"],
          fields: ["command"],
          byEngine: { claude: { transport: "stdio", target: "x", envKeys: [], headerKeys: [] } },
        },
        {
          name: "ok",
          engines: ["claude", "codex"],
          fields: ["env_values"],
          byEngine: {
            claude: {
              transport: "stdio",
              target: "npx a",
              envKeys: ["K"],
              headerKeys: [],
              valueGroup: { "env:K": "A", bad: "Z" },
            },
            codex: {
              transport: "stdio",
              target: "npx a",
              envKeys: ["K"],
              headerKeys: [],
              valueGroup: { "env:K": "B" },
            },
          },
        },
      ],
    });
    expect(clean?.divergences).toHaveLength(1);
    expect(clean?.divergences?.[0]?.byEngine.claude?.valueGroup).toEqual({ "env:K": "A" });
  });
});
