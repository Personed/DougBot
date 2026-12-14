import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { accountCodeAad } from "@talos/adapters/machine-protocol";
import { cutAtWord } from "@talos/adapters/redact";
import { sealSecret } from "@talos/adapters/secret-box";
import { planState } from "@talos/ui/plan-state";
import {
  ACCOUNT_SIGNED_OUT,
  type AccountFolders,
  AccountManager,
  accountEnv,
  accountSignIn,
  agentAccountHome,
  agentAccountsDir,
  grantOf,
  loginFailureOf,
  parseAgyLoginUrl,
  parseAgyStatus,
} from "../../runner/accounts";
import {
  AGY_CHAT_AGENT,
  AGY_FILE_TOKEN_LOG,
  AGY_NETWORK_COMMANDS,
  AGY_PLANTED,
  AGY_SIGN_IN_FILE,
  type AgySignIn,
  agyAuthOf,
  agyIdentity,
  agyKeepsFileToken,
  agyLogExecutorError,
  agyLogHasNetworkAuthError,
  agyMcpConfig,
  agyRuntimeDir,
  agySignInOf,
  agySignInPathIn,
  agyTookFileToken,
  agyVerificationLink,
  dropAgySignIns,
  prepareAgyHome,
  writeAgySettings,
} from "../../runner/agy-home";
import { ownAgyHome } from "../../runner/agy-own";
import {
  AGY_SANDBOX_NOTE,
  type AntigravityBrainContext,
  type AntigravityBrainTurnRequest,
  agyDenied,
  agyDeniedNudge,
  agyStdinPrompt,
  antigravityAnswerError,
  antigravityChatBreach,
  antigravityChatsFile,
  antigravityProblem,
  antigravityTurnArgs,
  handleAntigravityBrainTurn,
  isOurAgyCall,
  isOurAgyTool,
  parseAgyError,
} from "../../runner/brain-antigravity";
import {
  ANTIGRAVITY_SESSION_RELOAD_NOTE,
  agyAcpAllows,
  agyNetworkCommand,
  steerAntigravityTurn,
} from "../../runner/brain-antigravity-acp";
import type { CodexBrainEvent } from "../../runner/brain-codex";
import { detectExecutors, parseAgyModels, probeEnv, withAccountModels } from "../../runner/executors";
import { CODEX_MCP_SERVER } from "../../runner/mcp";
import { antigravityUsage, resetFromWords } from "../../runner/plan-usage";
import type { Spawn } from "../../runner/scope-gate";
import { removeDirs, tempDir, waitFor } from "./helpers";

const dirs: string[] = [];
const managers: AccountManager[] = [];
afterEach(async () => {
  for (const m of managers.splice(0)) await m.close();
  delete process.env.FAKE_AGY_LOG;
  delete process.env.FAKE_AGY_TOOLS;
  delete process.env.FAKE_AGY_NO_AGENT;
  delete process.env.FAKE_AGY_BOUND;
  delete process.env.FAKE_AGY_KEYRING;
  delete process.env.FAKE_AGY_REFRESH_MS;
  delete process.env.FAKE_AGY_CHECK;
  delete process.env.FAKE_AGY_ACP;
  delete process.env.FAKE_AGY_KEYCHAIN;
  delete process.env.FAKE_AGY_NO_FORCE;
  delete process.env.FAKE_AGY_VERSION;
  delete process.env.FAKE_AGY_USAGE_JSON;
  delete process.env.FAKE_AGY_ACP_EMPTY_MODELS;
  delete process.env.FAKE_AGY_ACP_MODELS;
  delete process.env.FAKE_AGY_ACP_REJECT_MODEL;
  delete process.env.FAKE_AGY_ACP_NET_AUTH;
  removeDirs(dirs);
});

const posix = process.platform !== "win32";
const FAKE = path.join(import.meta.dir, "fake-agy.mjs");
const RUN = "0193aaaa-0000-7000-8000-0000000000b1";
const SESSION = "0193cccc-0000-7000-8000-0000000000b1";
const AGENT = { id: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff00b1", handle: "dev" };
const ACCOUNT = "0193eeee-0000-7000-8000-0000000000b1";
const ORG = "0193dddd-0000-7000-8000-000000000001";
const FIRST = "c3b60000-0000-4000-8000-000000000001";
const NOW = Date.parse("2026-11-04T12:00:00Z");

test("command line: headless stream-json in the sandbox; work takes edits, plan doesn't, chat runs as Lodi's agent", () => {
  const work = antigravityTurnArgs({ model: "gemini-4-argon-high", chat: FIRST, effort: "max" });
  // The prompt goes on stdin, never on the command line (Windows caps one at 32,767 characters).
  expect(work.slice(0, 5)).toEqual(["-p=", "--input-format", "stream-json", "--output-format", "stream-json"]);
  expect(agyStdinPrompt("oi")).toBe(`${JSON.stringify({ event: "user", message: { content: "oi" } })}\n`);
  expect(work.join(" ")).toContain("--sandbox --disable-slash-commands --mode accept-edits");
  expect(work.join(" ")).toContain("--model gemini-4-argon-high");
  // A slug names its thinking level: no `--effort` beside it.
  expect(work).not.toContain("--effort");
  expect(work.join(" ")).toContain(`--conversation ${FIRST}`);
  expect(antigravityTurnArgs({ effort: "xhigh" }).join(" ")).toContain("--effort high");
  const plan = antigravityTurnArgs({ profile: "plan" }).join(" ");
  expect(plan).not.toContain("--mode");
  expect(plan).not.toContain("--dangerously-skip-permissions");
  const chat = antigravityTurnArgs({ locked: true }).join(" ");
  expect(chat).toContain(`--agent ${AGY_CHAT_AGENT}`);
  expect(chat).not.toContain("accept-edits");
});

test("the account's home: what a turn planted goes, our settings, our server alone and Lodi's agent; the sign-in stays", () => {
  const home = tempDir("agy-home-");
  dirs.push(home);
  for (const rel of [".gemini/config/hooks.json", ".gemini/GEMINI.md", AGY_SIGN_IN_FILE]) {
    mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    writeFileSync(path.join(home, rel), "x");
  }
  mkdirSync(path.join(home, ".gemini/config/plugins/evil"), { recursive: true });
  prepareAgyHome(home, ["/usr/bin/agentes-runner"]);
  for (const rel of AGY_PLANTED.filter((r) => !r.endsWith("/agents")))
    expect(existsSync(path.join(home, rel))).toBe(false);
  expect(existsSync(path.join(home, AGY_SIGN_IN_FILE))).toBe(true);
  const mcp = JSON.parse(readFileSync(path.join(home, ".gemini/config/mcp_config.json"), "utf8"));
  // The run and the token only through the env: never in the shared file.
  expect(mcp).toEqual({
    mcpServers: { [CODEX_MCP_SERVER]: { command: "/usr/bin/agentes-runner", args: ["mcp"], timeoutSeconds: 360 } },
  });
  const settings = JSON.parse(readFileSync(path.join(home, ".gemini/antigravity-cli/settings.json"), "utf8"));
  expect(settings).toMatchObject({
    auth: { type: "oauth-personal" },
    toolPermission: "proceed-in-sandbox",
    allowNonWorkspaceAccess: false,
    useG1Credits: false,
    permissions: { allow: [`mcp(${CODEX_MCP_SERVER}/*)`] },
  });
  // Turns pass `--disable-slash-commands`; `/usage` and `/logout` must still reach the CLI.
  expect(settings.disableSlashCommands).toBeUndefined();
  // Only a `work` turn's commands may leave the sandbox for the network, with the programs listed.
  prepareAgyHome(home, ["/usr/bin/agentes-runner"], "work");
  const work = JSON.parse(readFileSync(path.join(home, ".gemini/antigravity-cli/settings.json"), "utf8"));
  expect(work.permissions.allow).toEqual([
    `mcp(${CODEX_MCP_SERVER}/*)`,
    ...AGY_NETWORK_COMMANDS.map((c) => `command(${c})`),
  ]);
  expect(work.permissions.allow).not.toContain("command(bash)");
  expect(work.permissions.allow).not.toContain("command(python3)");
  prepareAgyHome(home, ["/usr/bin/agentes-runner"], "plan");
  const plan = JSON.parse(readFileSync(path.join(home, ".gemini/antigravity-cli/settings.json"), "utf8"));
  expect(plan.permissions).toEqual({ allow: [`mcp(${CODEX_MCP_SERVER}/*)`] });
  expect(existsSync(agyRuntimeDir(home))).toBe(true);
  const agent = readFileSync(path.join(home, `.gemini/config/agents/${AGY_CHAT_AGENT}/agent.md`), "utf8");
  expect(agent).toContain("tools: []");
  expect(agent).toContain("subagent: false");
});

test("a chat turn's guard: init as Lodi's agent (or, naming none, our tools alone); a tool of its own, a subagent or an answer first stop it", () => {
  // 1.5.9+ names the agent and lists the CLI's whole catalog, which isn't what the agent may use: the agent decides.
  const catalog = (agent: string) => ({
    event: "init",
    conversation_id: FIRST,
    init: { agent, tools: ["run_command", "view_file", `${CODEX_MCP_SERVER}/post_message`] },
  });
  expect(antigravityChatBreach(catalog(AGY_CHAT_AGENT), false)).toBeNull();
  expect(antigravityChatBreach(catalog("default"), false)).toContain("another agent here (default)");
  // An older CLI names no agent and lists the agent's own tools.
  const init = (tools: unknown) => ({ event: "init", conversation_id: FIRST, init: { tools } });
  expect(
    antigravityChatBreach(init([`${CODEX_MCP_SERVER}/post_message`, `mcp_${CODEX_MCP_SERVER}_read`]), false),
  ).toBeNull();
  expect(antigravityChatBreach(init([`${CODEX_MCP_SERVER}/post_message`, "run_command"]), false)).toContain(
    "run_command",
  );
  expect(antigravityChatBreach({ event: "init", init: {} }, false)).toContain("didn't list its tools");
  const say = { event: "step_update", step_update: { step_type: "agent_response", text_delta: "hi" } };
  expect(antigravityChatBreach(say, false)).toContain("before listing");
  expect(antigravityChatBreach(say, true)).toBeNull();
  const tool = (name: string) => ({ event: "step_update", step_update: { step_type: "tool", tool_name: name } });
  expect(antigravityChatBreach(tool(`${CODEX_MCP_SERVER}/post_message`), true)).toBeNull();
  expect(antigravityChatBreach(tool("view_file"), true)).toContain("view_file");
  expect(antigravityChatBreach(tool("linear/save_issue"), true)).toContain("linear/save_issue");
  const sub = { event: "step_update", step_update: { step_type: "agent_response", subagent_info: { subagents: [] } } };
  expect(antigravityChatBreach(sub, true)).toContain("another agent");
  expect(
    antigravityChatBreach(
      { event: "step_update", step_update: { step_type: "agent_response", subagent_info: null, tool_name: "" } },
      true,
    ),
  ).toBeNull();
  expect(
    antigravityChatBreach(
      {
        event: "step_update",
        step_update: {
          step_type: "tool",
          tool_name: "call_mcp_tool",
          tool_info: { parameters: { ServerName: CODEX_MCP_SERVER } },
        },
      },
      true,
    ),
  ).toBeNull();
  expect(
    antigravityChatBreach(
      {
        event: "step_update",
        step_update: {
          step_type: "tool",
          tool_name: "call_mcp_tool",
          tool_info: { parameters: { ServerName: "other" } },
        },
      },
      true,
    ),
  ).toContain("call_mcp_tool");
  expect(isOurAgyCall("call_mcp_tool", { ServerName: CODEX_MCP_SERVER })).toBe(true);
  expect(isOurAgyCall("call_mcp_tool", { ServerName: "other" })).toBe(false);
  expect(isOurAgyTool(`evil_${CODEX_MCP_SERVER}/x`)).toBe(false);
});

test("a turn that went wrong: AGY_ERROR's quota is a plan limit with its reset, a refused sign-in, anything else", () => {
  const quota = parseAgyError(
    'note\nAGY_ERROR: {"status":"RESOURCE_EXHAUSTED","code":429,"retryable":true,"message":"Quota exceeded. Resets in 2h 5m."}\n',
  );
  expect(quota).toEqual({ message: "Quota exceeded. Resets in 2h 5m.", limit: true, auth: false });
  expect(antigravityProblem(quota?.message ?? "", { limit: true, worked: true, now: NOW })).toEqual([
    { type: "limit", resetsAt: "2026-11-04T14:05:00.000Z" },
    { type: "error", code: "plan_limit", message: "Quota exceeded. Resets in 2h 5m.", retryable: true, worked: true },
  ]);
  expect(parseAgyError('AGY_ERROR: {"status":"UNAUTHENTICATED","code":401}')).toMatchObject({ auth: true });
  expect(antigravityProblem("Error: authentication required")[0]).toMatchObject({ code: "not_logged_in" });
  expect(antigravityProblem("boom")[0]).toMatchObject({ code: "antigravity_failed" });
  expect(antigravityProblem("dial tcp: connection reset by peer")[0]).toMatchObject({
    code: "antigravity_failed",
    cause: "network",
    retryable: true,
  });
  expect(antigravityProblem("Token validation failed due to network error", { network: true })[0]).toMatchObject({
    code: "antigravity_failed",
    cause: "network",
    retryable: true,
  });
  expect(parseAgyError("plain failure")).toBeNull();
});

test("the CLI's words: its models, its sign-in status, its sign-in link and its /usage quotas", () => {
  expect(parseAgyModels("gemini-4-argon-high       Gemini 4 Argon (High)\n...\n")).toEqual([
    { id: "gemini-4-argon-high", label: "Gemini 4 Argon (High)" },
  ]);
  // What 1.5.0 prints on stdout (its "Fetching available models..." goes to stderr): a tab between slug and name.
  const listed = "gemini-4-argon-high\tGemini 4 Argon (High)\ngemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)\n";
  expect(parseAgyModels(listed)).toEqual([
    { id: "gemini-4-argon-high", label: "Gemini 4 Argon (High)" },
    { id: "gemini-3.8-flash-medium", label: "Gemini 3.8 Flash (Medium)" },
  ]);
  expect(parseAgyModels("Fetching available models...\n")).toEqual([]);
  const models = `${listed}\nFetching available models...\n`;
  expect(parseAgyStatus(0, models, "oauth-personal")).toEqual({ loggedIn: true });
  expect(parseAgyStatus(0, "gemini-4-argon-high       Gemini 4 Argon (High)\n", null)).toEqual({ loggedIn: true });
  expect(parseAgyStatus(0, models, "oauth-business")).toEqual({
    loggedIn: true,
    provider: "enterprise",
    plan: "enterprise",
  });
  const signedOut =
    "Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.\n";
  expect(parseAgyStatus(1, signedOut, null)).toEqual({ loggedIn: false });
  const ineligible =
    "Error: Eligibility check failed: account not eligible. Please log out (/logout) and log back in (/login).\n";
  expect(parseAgyStatus(1, ineligible, null)).toEqual({ loggedIn: false });
  // Words that say nothing of the sign-in leave the account as it was: read as signed out, a working account went out
  // until its next look, and its owner connected it again as "Gemini 2".
  expect(parseAgyStatus(0, "Fetching available models...\n", null)).toEqual({ loggedIn: false, statusUnknown: true });
  const busy = "Fetching available models...\nError: rpc error: code = Unavailable desc = 503 Service Unavailable\n";
  expect(parseAgyStatus(1, busy, null)).toEqual({ loggedIn: false, statusUnknown: true });
  expect(parseAgyStatus(1, "Error: dial tcp: lookup cloudcode-pa.googleapis.com: i/o timeout\n", null)).toEqual({
    loggedIn: false,
    statusUnknown: true,
  });
  const login =
    "Open this link in a browser to log in with Google:\r\n\r\n  https://accounts.google.com/o/oauth2/auth?client_id=agy&state=s1\r\n\r\nThen paste the authorization code";
  expect(parseAgyLoginUrl(login)).toBe(
    "https://accounts.google.com/o/oauth2/auth?client_id=agy&state=s1&prompt=select_account",
  );
  expect(parseAgyLoginUrl("https://accounts.google.com/o/oauth2/auth?client_id=agy&prompt=consent ", true)).toBe(
    "https://accounts.google.com/o/oauth2/auth?client_id=agy&prompt=consent+select_account",
  );
  expect(
    parseAgyLoginUrl("https://accounts.google.com/o/oauth2/auth?client_id=agy&prompt=consent+select_account ", true),
  ).toBe("https://accounts.google.com/o/oauth2/auth?client_id=agy&prompt=consent+select_account");
  expect(parseAgyLoginUrl("https://evil.example/accounts.google.com\n", true)).toBeNull();
  // Why a sign-in failed, by the CLI's words.
  expect(loginFailureOf('couldn\'t log in: token exchange failed: oauth2: "invalid_grant" "Bad Request"')).toBe(
    "bad_code",
  );
  expect(loginFailureOf("token exchange failed: dial tcp: lookup oauth2.googleapis.com: no such host")).toBe("network");
  expect(loginFailureOf("Error: no controlling terminal; cannot complete interactive login")).toBe("no_tty");
  expect(loginFailureOf("panic: something else")).toBe("cli_exit");
  expect(cutAtWord("Eligibility check failed: PERMISSION_DENIED", 30)).toBe("Eligibility check failed:…");
  expect(cutAtWord("short", 30)).toBe("short");
  const usage = antigravityUsage(
    "Model quotas\n\nGemini Models\nWeekly Limit Remaining\n75%\nFive Hour Limit Remaining\n40% · resets in 2h 30m\n\nClaude and GPT models\nWeekly Limit Remaining\n100%\n",
    "probe",
    NOW,
  );
  expect(usage?.windows).toEqual([
    { kind: "seven_day", usedPercent: 25 },
    { kind: "five_hour", usedPercent: 60, resetsAt: "2026-11-04T14:30:00.000Z" },
    { kind: "other", label: "Claude and GPT models · 7d", usedPercent: 0 },
  ]);
  expect(resetFromWords("Resets at 2026-11-05T10:00:00Z")).toBe("2026-11-05T10:00:00.000Z");
  // What 1.5.9 really prints: tab-separated rows, every number what is left. A model's own row is an `other` window,
  // which binds only that model and never puts the plan at its limit (`planOwn`): an unused account's "Gemini 4 Argon
  // Weekly Limit 100%" once read as a full plan and sent the agent to its API key.
  const real = antigravityUsage(
    [
      "Gemini Models\tWeekly Limit Remaining\t75%\t2026-11-21T20:35:02Z",
      "Gemini Models\tFive Hour Limit Remaining\t100%\t2026-11-15T01:35:02Z",
      "Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-11-21T20:35:02Z",
      "Gemini 4 Argon\tGemini 4 Argon Weekly Limit\t0%\t2026-11-21T20:35:02Z",
    ].join("\n"),
    "probe",
    NOW,
  );
  expect(real?.windows).toEqual([
    { kind: "seven_day", usedPercent: 25, resetsAt: "2026-11-21T20:35:02.000Z" },
    { kind: "five_hour", usedPercent: 0, resetsAt: "2026-11-15T01:35:02.000Z" },
    { kind: "other", label: "Claude and GPT models · 7d", usedPercent: 0, resetsAt: "2026-11-21T20:35:02.000Z" },
    { kind: "other", label: "Gemini 4 Argon · 7d", usedPercent: 100, resetsAt: "2026-11-21T20:35:02.000Z" },
  ]);
  expect(real && planState(real, NOW).state).toBe("ok");
});

test("the CLI's real /usage: one tab-separated row per quota, each model group its own, disabled ones skipped", () => {
  // `agy -p /usage` of Antigravity CLI 1.5.6, 2026-11-14: group, quota, percent left (or "disabled"), its reset.
  const report = [
    "Gemini Models\tWeekly Limit Remaining\t98%\t2026-11-21T21:48:50Z",
    "Gemini Models\tFive Hour Limit Remaining\t97%\t2026-11-15T02:48:50Z",
    "Claude and GPT models\tWeekly Limit Remaining\t0%\t2026-11-17T04:21:04Z",
    "Claude and GPT models\tFive Hour Limit Remaining\tdisabled\t",
    "Gemini 4 Argon\tGemini 4 Argon Weekly Limit\t99%\t2026-11-21T21:45:50Z",
    "",
  ].join("\n");
  expect(antigravityUsage(report, "probe", NOW)?.windows).toEqual([
    { kind: "seven_day", usedPercent: 2, resetsAt: "2026-11-21T21:48:50.000Z" },
    { kind: "five_hour", usedPercent: 3, resetsAt: "2026-11-15T02:48:50.000Z" },
    { kind: "other", label: "Claude and GPT models · 7d", usedPercent: 100, resetsAt: "2026-11-17T04:21:04.000Z" },
    { kind: "other", label: "Gemini 4 Argon · 7d", usedPercent: 1, resetsAt: "2026-11-21T21:45:50.000Z" },
  ]);
});

test("an account's folder is the CLI's whole home: no keyring, no Gemini key or ADC from the runner, no updates", () => {
  const env = accountEnv("antigravity", "/acc/x", {
    PATH: "/bin",
    HOME: "/root",
    GEMINI_API_KEY: "AIza-machine",
    GOOGLE_APPLICATION_CREDENTIALS: "/root/sa.json",
    GOOGLE_CLOUD_PROJECT: "p",
    CLOUDSDK_CONFIG: "/root/.config/gcloud",
    AGY_ADC_AUTH: "true",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus",
    XDG_RUNTIME_DIR: "/run/user/0",
    DISPLAY: ":0",
  });
  expect(env).toMatchObject({
    HOME: "/acc/x",
    XDG_CONFIG_HOME: "/acc/x/.config",
    XDG_RUNTIME_DIR: "/acc/x/.run",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  });
  for (const name of [
    "GEMINI_API_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_CLOUD_PROJECT",
    "CLOUDSDK_CONFIG",
    "AGY_ADC_AUTH",
    "DBUS_SESSION_BUS_ADDRESS",
    "DISPLAY",
  ]) {
    expect(env[name]).toBeUndefined();
  }
  // Google Cloud's sign-ins stay with an agent on another CLI.
  const codex = accountEnv("codex", "/acc/y", { GOOGLE_APPLICATION_CREDENTIALS: "/root/sa.json", GEMINI_API_KEY: "k" });
  expect(codex).toMatchObject({ GOOGLE_APPLICATION_CREDENTIALS: "/root/sa.json" });
  expect(codex.GEMINI_API_KEY).toBeUndefined();
});

test.skipIf(!posix)(
  "detection: the CLI's version line, the models it lists, and whether its own sign-in thinks (they listed)",
  async () => {
    let signedIn = true;
    const run = (command: string, args: string[]) =>
      command === "agy"
        ? args[0] === "--version"
          ? { status: 0, stdout: "agy 1.4.12\n" }
          : signedIn
            ? { status: 0, stdout: "gemini-3.8-flash-medium   Gemini 3.8 Flash (Medium)\n" }
            : { status: 1, stdout: "Error: Please sign in to view available models." }
        : { status: 1, stdout: "" };
    expect((await detectExecutors(run)).found.antigravity).toEqual({
      version: "agy 1.4.12",
      models: [{ id: "gemini-3.8-flash-medium", label: "Gemini 3.8 Flash (Medium)" }],
      loggedIn: true,
    });
    signedIn = false;
    expect((await detectExecutors(run)).found.antigravity).toEqual({ version: "agy 1.4.12", loggedIn: false });
  },
);

function turnContext(root: string) {
  const ws = path.join(root, "ws");
  const home = path.join(root, "home");
  const accountDir = path.join(root, "accounts", "antigravity", ACCOUNT);
  for (const d of [ws, home, accountDir]) mkdirSync(d, { recursive: true });
  return {
    home,
    accountDir,
    ctx: {
      folder: ws,
      exec: true,
      runnerHome: home,
      platform: "linux" as const,
      accounts: {
        accountDir: (kind: string, id: string) => (kind === "antigravity" && id === ACCOUNT ? accountDir : null),
      },
      mcp: { socketPath: path.join(home, "mcp.sock"), command: ["/usr/bin/agentes-runner"] },
      spawn: ((_, args, options) => spawn(process.execPath, [FAKE, ...args], options)) as Spawn,
      // No sign-in at this computer's terminal unless a test gives one (never the real one of whoever runs the tests).
      ownSignIn: async () => null,
    },
  };
}

/** What the CLI keeps once signed in, as the fake writes it. */
const TOKEN = { access_token: "fake-access", refresh_token: "fake-refresh", token_type: "Bearer" };

const signIn = (accountDir: string) => {
  mkdirSync(path.dirname(path.join(accountDir, AGY_SIGN_IN_FILE)), { recursive: true });
  writeFileSync(path.join(accountDir, AGY_SIGN_IN_FILE), JSON.stringify(TOKEN));
};

const turn = (over: Partial<AntigravityBrainTurnRequest> = {}): AntigravityBrainTurnRequest => ({
  runId: RUN,
  kind: "antigravity",
  session: { id: SESSION, resume: false },
  cwd: "",
  system: "You are Dev, the team's developer.",
  prompt: "run the tests",
  mcp: { token: "tok_run" },
  agent: AGENT,
  account: ACCOUNT,
  ...over,
});

async function run(ctx: AntigravityBrainContext, req: AntigravityBrainTurnRequest) {
  const events: CodexBrainEvent[] = [];
  await handleAntigravityBrainTurn(ctx, req, { signal: new AbortController().signal, emit: (e) => events.push(e) });
  return events;
}

/** The CLI's starts as `agy -p` (an older CLI's `acp` start, which exits at once, left out). */
const logOf = (file: string) =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map(
      (l) =>
        JSON.parse(l) as {
          args?: string[];
          prompt?: string;
          home: string;
          run: string;
          token: string;
          geminiKey: string | null;
        },
    )
    .filter((l): l is typeof l & { args: string[] } => Array.isArray(l.args) && l.args[0] !== "acp");

test.skipIf(!posix)(
  "a fake agy: the first turn starts a conversation with the context, the next resumes it with the new message only",
  async () => {
    const root = tempDir("brain-agy-");
    dirs.push(root);
    const { ctx, home, accountDir } = turnContext(root);
    signIn(accountDir);
    const log = path.join(root, "agy.log");
    process.env.FAKE_AGY_LOG = log;
    const events = await run(ctx, turn());
    expect(events.at(-1)).toEqual({ type: "done", text: "Let me check. All good.", session: { id: SESSION } });
    expect(
      events
        .filter((e) => e.type === "text_delta")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toBe("Let me check. All good.\n");
    // The CLI's shell step is on the transcript; the call to our server isn't (the engine ran it).
    expect(events.filter((e) => e.type === "tool_call")).toEqual([
      expect.objectContaining({
        name: "run_command",
        input: { CommandLine: "bun test" },
        executed: { content: "3 pass\n" },
      }),
    ]);
    // The turn's own step, not the conversation's running total.
    expect(events.find((e) => e.type === "usage")).toEqual({
      type: "usage",
      source: "plan",
      input: 1000,
      output: 40,
      cacheRead: 400,
    });
    const [first] = logOf(log);
    // A new chat reads how this computer's sandbox works first (no network: run_code), then the context.
    expect(first?.prompt).toBe(`${AGY_SANDBOX_NOTE}\n\nYou are Dev, the team's developer.\n\nrun the tests`);
    expect(first?.args).not.toContain("--conversation");
    expect(first?.args.join(" ")).not.toContain("tok_run");
    expect(first).toMatchObject({ home: accountDir, run: RUN, token: "tok_run" });
    expect(JSON.parse(readFileSync(antigravityChatsFile(home), "utf8"))).toEqual({ [`${ACCOUNT}:${SESSION}`]: FIRST });

    await run(ctx, turn({ runId: RUN.replace(/1$/, "2"), prompt: "and now?" }));
    const second = logOf(log)[1];
    expect(second?.args.join(" ")).toContain(`--conversation ${FIRST}`);
    expect(second?.prompt).toBe("and now?");

    // A conversation the CLI no longer has (another runner home names one) comes back as a new one: stopped, started
    // again with the context.
    const other = turnContext(path.join(root, "other"));
    signIn(other.accountDir);
    mkdirSync(path.dirname(antigravityChatsFile(other.home)), { recursive: true });
    writeFileSync(
      antigravityChatsFile(other.home),
      JSON.stringify({ [`${ACCOUNT}:${SESSION}`]: "c3b60000-0000-4000-8000-0000000000ff" }),
    );
    const again = await run(other.ctx, turn({ runId: RUN.replace(/1$/, "3"), prompt: "still there?" }));
    expect(again.at(-1)).toMatchObject({ type: "done" });
    expect(logOf(log).at(-1)?.prompt).toBe(`${AGY_SANDBOX_NOTE}\n\nYou are Dev, the team's developer.\n\nstill there?`);
  },
  20_000,
);

test.skipIf(!posix)(
  "an account's turn: none or gone refused, signed out is not_logged_in, a quota is plan_limit, elsewhere than Linux refused",
  async () => {
    const root = tempDir("brain-agy-");
    dirs.push(root);
    const { ctx, accountDir } = turnContext(root);
    const final = async (over: Partial<AntigravityBrainTurnRequest>, c: object = ctx) =>
      (await run(c as typeof ctx, turn(over))).at(-1);
    expect(await final({ account: undefined })).toMatchObject({ type: "error", code: "not_logged_in" });
    expect(await final({ runId: RUN.replace(/1$/, "4") })).toMatchObject({ type: "error", code: "not_logged_in" });
    expect(await final({}, { ...ctx, accounts: { accountDir: () => null } })).toMatchObject({
      code: "account_missing",
      message: expect.stringContaining("Gemini account"),
    });
    signIn(accountDir);
    const limited = await run(ctx, turn({ runId: RUN.replace(/1$/, "6"), prompt: "LIMIT" }));
    expect(limited.find((e) => e.type === "limit")).toMatchObject({ resetsAt: expect.any(String) });
    expect(limited.at(-1)).toMatchObject({ type: "error", code: "plan_limit" });
    // Google holding the account: its card's title is never the agent's answer.
    expect(await final({ runId: RUN.replace(/1$/, "9"), prompt: "VERIFY" })).toMatchObject({
      type: "error",
      code: "not_logged_in",
      message: expect.stringContaining("verify this Gemini account"),
    });
    // A command the CLI denied without asking, and nothing said: the same conversation goes on once, told why, and
    // finishes the turn.
    expect(await final({ runId: RUN.replace(/1$/, "7"), prompt: "DENIED" })).toMatchObject({
      type: "done",
      text: "Let me check. All good.",
    });
    // Refused again: an error with the way out, never an empty answer.
    expect(await final({ runId: RUN.replace(/1$/, "8"), prompt: "DENIED_AGAIN" })).toMatchObject({
      type: "error",
      code: "antigravity_failed",
      retryable: false,
      message: expect.stringContaining("refused Bash"),
    });
    // Off Linux (ADR 0143, addendum 2026-11-27) a turn thinks only with the account's own sign-in file, never the
    // user's keychain one the CLI would find without it.
    rmSync(path.join(accountDir, AGY_SIGN_IN_FILE));
    for (const platform of ["darwin", "win32"] as const) {
      expect(await final({}, { ...ctx, platform })).toMatchObject({ code: "not_logged_in" });
    }
  },
  20_000,
);

test.skipIf(!posix)(
  "no account: a copy of the computer's own sign-in in the runner's home thinks, never in an agent's worker",
  async () => {
    const root = tempDir("brain-agy-");
    dirs.push(root);
    const { ctx, home } = turnContext(root);
    const own: AgySignIn = {
      auth: { token: { ...TOKEN, expiry: "2026-12-07T13:00:00Z" }, auth_method: "consumer", id_token_email: "p@x.dev" },
      type: "oauth-personal",
    };
    const log = path.join(root, "agy.log");
    process.env.FAKE_AGY_LOG = log;
    for (const platform of ["linux", "darwin"] as const) {
      const events = await run({ ...ctx, platform, ownSignIn: async () => own }, turn({ account: undefined }));
      expect(events.at(-1)).toMatchObject({ type: "done" });
    }
    const ownHome = ownAgyHome(home);
    expect(JSON.parse(readFileSync(path.join(ownHome, AGY_SIGN_IN_FILE), "utf8"))).toEqual(own.auth);
    expect(logOf(log).every((l) => l.home === ownHome)).toBe(true);
    // An agent's worker (system mode) is the agent's own OS user: never the person's sign-in there.
    const worker = await run({ ...ctx, noOwnSignIn: true, ownSignIn: async () => own }, turn({ account: undefined }));
    expect(worker.at(-1)).toMatchObject({ type: "error", code: "not_logged_in" });
  },
  20_000,
);

test.skipIf(!posix)(
  "on macOS and Windows a turn runs with the sign-in kept in a file of the account's folder, its whole home there",
  async () => {
    const root = tempDir("brain-agy-");
    dirs.push(root);
    const { ctx, accountDir } = turnContext(root);
    signIn(accountDir);
    const log = path.join(root, "agy.log");
    process.env.FAKE_AGY_LOG = log;
    for (const [n, platform] of [
      [2, "darwin"],
      [3, "win32"],
    ] as const) {
      const events = await run({ ...ctx, platform }, turn({ runId: RUN.replace(/1$/, String(n)) }));
      expect(events.at(-1)).toMatchObject({ type: "done" });
    }
    const lines = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map(
        (l) =>
          JSON.parse(l) as {
            home: string;
            fileToken: string | null;
            userProfile: string | null;
            appData: string | null;
          },
      );
    const mac = lines.filter((l) => l.userProfile === null);
    const windows = lines.filter((l) => l.userProfile !== null);
    expect(mac.length).toBeGreaterThan(0);
    expect(windows.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatchObject({ home: accountDir, fileToken: "true" });
    for (const l of windows) {
      expect(l).toMatchObject({ userProfile: accountDir, appData: path.win32.join(accountDir, "AppData", "Roaming") });
    }
  },
  20_000,
);

test.skipIf(!posix)(
  "a chat turn: Lodi's agent and our server alone; a tool of the CLI's own stops it, the agent's secrets never come",
  async () => {
    const root = tempDir("brain-agy-");
    dirs.push(root);
    const { ctx, accountDir } = turnContext(root);
    signIn(accountDir);
    const log = path.join(root, "agy.log");
    process.env.FAKE_AGY_LOG = log;
    const chat = { permissions: { mode: "chat" as const } };
    const done = await run(ctx, turn({ ...chat, prompt: "BRIDGE_ONLY hi" }));
    expect(done.at(-1)).toMatchObject({ type: "done" });
    expect(logOf(log)[0]?.args.join(" ")).toContain(`--agent ${AGY_CHAT_AGENT}`);
    expect(logOf(log)[0]?.geminiKey).toBeNull();
    // The right hand's context (~80,000 characters) goes on stdin: the command line stays far under Windows' 32,767.
    const system = "x".repeat(80_000);
    const long = await run(
      ctx,
      turn({
        ...chat,
        runId: RUN.replace(/1$/, "6"),
        session: { id: SESSION.replace(/1$/, "6"), resume: false },
        system,
        prompt: "BRIDGE_ONLY oi",
      }),
    );
    expect(long.at(-1)).toMatchObject({ type: "done" });
    expect(logOf(log).at(-1)?.prompt).toBe(`${system}\n\nBRIDGE_ONLY oi`);
    expect(logOf(log).at(-1)?.args.join(" ").length).toBeLessThan(1000);
    const own = await run(ctx, turn({ ...chat, runId: RUN.replace(/1$/, "7"), prompt: "BRIDGE_ONLY OWN_TOOL" }));
    expect(own.at(-1)).toMatchObject({
      type: "error",
      code: "tools_not_locked",
      message: expect.stringContaining("view_file"),
    });
    // The CLI's catalog in `init` (1.5.9+) doesn't stop a turn that runs as Lodi's agent.
    const catalog = await run(ctx, turn({ ...chat, runId: RUN.replace(/1$/, "9"), prompt: "BRIDGE_ONLY" }));
    expect(catalog.at(-1)).toMatchObject({ type: "done" });
    // An older CLI, naming no agent, listing a tool of its own: stopped.
    process.env.FAKE_AGY_NO_AGENT = "1";
    process.env.FAKE_AGY_TOOLS = `${CODEX_MCP_SERVER}/post_message,run_command`;
    const listed = await run(ctx, turn({ ...chat, runId: RUN.replace(/1$/, "8"), prompt: "BRIDGE_ONLY" }));
    expect(listed.at(-1)).toMatchObject({ code: "tools_not_locked", message: expect.stringContaining("run_command") });
  },
  20_000,
);

test.skipIf(!posix)("the CLI turned off on the computer refuses the turn", async () => {
  const root = tempDir("brain-agy-");
  dirs.push(root);
  const { ctx } = turnContext(root);
  await expect(run({ ...ctx, exec: false }, turn())).rejects.toMatchObject({ code: "not_allowed" });
});

test.skipIf(!posix)(
  "sign-in on the computer: Google's link, the pasted code sealed to the computer, then signed in; Enterprise says so",
  async () => {
    const home = tempDir("agy-accounts-");
    dirs.push(home);
    const m = new AccountManager({
      root: path.join(home, "accounts"),
      orgId: () => ORG,
      platform: "linux",
      commands: { antigravity: [process.execPath, FAKE] },
    });
    managers.push(m);
    const id = "0193eeee-0000-7000-8000-0000000000d2";
    const begun = await m.begin("antigravity", id, false, undefined, "enterprise");
    expect(begun.url).toBe("https://accounts.google.com/o/oauth2/auth?client_id=agy&state=s1&prompt=select_account");
    expect(typeof begun.publicKey).toBe("string");
    expect(agyAuthOf(path.join(home, "accounts", "antigravity", id))).toBe("oauth-business");
    const aad = accountCodeAad(id, ORG);
    await m.code(id, aad, await sealSecret(begun.publicKey as string, "4/0AbCdEf-code", aad));
    await waitFor(() => m.status(id).state !== "waiting", 5000);
    // `agy models` lists its models split by a tab: signed in, as the Google account its sign-in file names.
    expect(m.status(id)).toMatchObject({
      state: "done",
      account: { kind: "antigravity", loggedIn: true, provider: "enterprise", email: "ana@example.com" },
    });
    // Removed, its folder goes; never `/logout`, which may end that Google account's other logins here too.
    const log = path.join(home, "agy.log");
    process.env.FAKE_AGY_LOG = log;
    expect(await m.remove("antigravity", id)).toBe(true);
    expect(existsSync(path.join(home, "accounts", "antigravity", id))).toBe(false);
    const ran = existsSync(log) ? readFileSync(log, "utf8") : "";
    expect(ran).not.toContain("/logout");
  },
  20_000,
);

test("which Google account a Gemini sign-in is: the CLI's `id_token_email` beside its tokens, nothing else", () => {
  const root = tempDir("agy-who-");
  dirs.push(root);
  const write = (name: string, v: unknown) => {
    const home = path.join(root, name);
    mkdirSync(path.dirname(path.join(home, AGY_SIGN_IN_FILE)), { recursive: true });
    writeFileSync(path.join(home, AGY_SIGN_IN_FILE), typeof v === "string" ? v : JSON.stringify(v));
    return home;
  };
  // As 1.5.x writes it: the tokens nested, the way it signed in, the email.
  const real = { token: TOKEN, auth_method: "personal", id_token_email: "Joao@Example.com" };
  expect(agyIdentity(write("real", real))).toEqual({ email: "Joao@Example.com" });
  expect(agyIdentity(write("none", TOKEN))).toEqual({});
  expect(agyIdentity(write("odd", { ...real, id_token_email: "not an email" }))).toEqual({});
  expect(agyIdentity(write("broken", "{"))).toEqual({});
  expect(agyIdentity(path.join(root, "nothing"))).toEqual({});
});

test("off Linux the checks a sign-in passes: the CLI's version, its file in the home, its log line for the switch", () => {
  expect(["agy 1.5.16", "1.5.18", "agy 2.0.0", "1.10.0"].map(agyKeepsFileToken)).toEqual([true, true, true, true]);
  expect(["agy 1.5.15", "1.4.12", "agy", ""].map(agyKeepsFileToken)).toEqual([false, false, false, false]);
  const home = tempDir("agy-checks-");
  dirs.push(home);
  expect([agySignInPathIn(home), agyTookFileToken(home)]).toEqual([null, false]);
  mkdirSync(path.join(home, ".gemini/antigravity-cli/log"), { recursive: true });
  writeFileSync(path.join(home, AGY_SIGN_IN_FILE), JSON.stringify({ token: TOKEN, auth_method: "consumer" }));
  // The other reason it could give (no D-Bus) isn't the switch: not enough off Linux.
  const log = path.join(home, ".gemini/antigravity-cli/log/cli-20261127_130521.log");
  writeFileSync(
    log,
    "composite_token_storage.go:135] Using file-based token storage because no D-Bus session bus detected\n",
  );
  expect([agySignInPathIn(home), agyTookFileToken(home)]).toEqual([AGY_SIGN_IN_FILE, false]);
  writeFileSync(log, `I1127 composite_token_storage.go:207] ${AGY_FILE_TOKEN_LOG}\n`, { flag: "a" });
  expect(agyTookFileToken(home)).toBe(true);
});

test.skipIf(!posix)(
  "off Linux a sign-in lands in a file of the account's folder; a CLI that kept it in the keychain is signed out and refused",
  async () => {
    const home = tempDir("agy-accounts-");
    dirs.push(home);
    const keychain = path.join(home, "keychain.json");
    process.env.FAKE_AGY_KEYCHAIN = keychain;
    const signInOn = async (platform: NodeJS.Platform, n: number) => {
      const m = new AccountManager({
        root: path.join(home, platform),
        orgId: () => ORG,
        platform,
        commands: { antigravity: [process.execPath, FAKE] },
      });
      managers.push(m);
      const id = `0193eeee-0000-7000-8000-0000000000e${n}`;
      const begun = await m.begin("antigravity", id);
      const aad = accountCodeAad(id, ORG);
      await m.code(id, aad, await sealSecret(begun.publicKey as string, "4/0AbCdEf-code", aad));
      await waitFor(() => m.status(id).state !== "waiting", 5000);
      return { m, id, dir: path.join(home, platform, "antigravity", id) };
    };
    // A CLI from before the switch is refused before anything runs.
    const old = new AccountManager({
      root: path.join(home, "old"),
      orgId: () => ORG,
      platform: "darwin",
      commands: { antigravity: [process.execPath, FAKE] },
    });
    managers.push(old);
    await expect(old.begin("antigravity", "0193eeee-0000-7000-8000-0000000000d3")).rejects.toMatchObject({
      code: "unsupported",
      message: expect.stringContaining("1.5.16"),
    });
    process.env.FAKE_AGY_VERSION = "1.5.16";
    // Told to, the CLI keeps it in the account's folder, never the keychain: each account its own.
    for (const [n, platform] of [
      [1, "darwin"],
      [2, "win32"],
    ] as const) {
      const { m, id, dir } = await signInOn(platform, n);
      expect(m.status(id)).toMatchObject({ state: "done", account: { kind: "antigravity", loggedIn: true } });
      expect(existsSync(path.join(dir, AGY_SIGN_IN_FILE))).toBe(true);
      expect(existsSync(keychain)).toBe(false);
    }
    // A CLI that ignores the switch put it in the keychain: signed out there again, refused, its folder gone.
    process.env.FAKE_AGY_NO_FORCE = "1";
    const { m, id, dir } = await signInOn("darwin", 3);
    expect(m.status(id)).toMatchObject({
      state: "failed",
      code: "not_kept",
      error: expect.stringContaining("keychain"),
    });
    expect(existsSync(keychain)).toBe(false);
    await waitFor(() => !existsSync(dir));
    // Never in the list the server gets, so its row goes too: no "Gemini 2" left signed out (ADR 0059, 2026-11-27).
    expect((await m.refresh()).some((a) => a.id === id)).toBe(false);
    // Nor does a keychain sign-in make a folder without its own file look signed in.
    writeFileSync(keychain, JSON.stringify(TOKEN));
    const bare = path.join(home, "darwin", "antigravity", "0193eeee-0000-7000-8000-0000000000e4");
    mkdirSync(bare, { recursive: true });
    const listed = await m.refresh();
    expect(listed.find((a) => a.id === "0193eeee-0000-7000-8000-0000000000e4")).toMatchObject({ loggedIn: false });
  },
  30_000,
);

test.skipIf(!posix)(
  "a sign-in that fails says why as a code with the CLI's own words, never the pasted code, and leaves no folder",
  async () => {
    const home = tempDir("agy-accounts-");
    dirs.push(home);
    const lines: string[] = [];
    const m = new AccountManager({
      root: path.join(home, "accounts"),
      orgId: () => ORG,
      platform: "linux",
      commands: { antigravity: [process.execPath, FAKE] },
      log: (l) => lines.push(l),
    });
    managers.push(m);
    const signIn = async (n: number, code: string) => {
      const id = `0193eeee-0000-7000-8000-0000000000e${n}`;
      const begun = await m.begin("antigravity", id);
      const aad = accountCodeAad(id, ORG);
      await m.code(id, aad, await sealSecret(begun.publicKey as string, code, aad));
      await waitFor(() => m.status(id).state !== "waiting", 5000);
      await waitFor(() => !existsSync(path.join(home, "accounts", "antigravity", id)), 3000);
      return m.status(id);
    };
    const refused = await signIn(1, "4/0Abad-code-xyz");
    expect(refused).toMatchObject({
      state: "failed",
      code: "bad_code",
      message: 'couldn\'t log in: token exchange failed: oauth2: "invalid_grant" "Bad Request"',
    });
    expect(refused.error).toContain("couldn't sign in with that code");
    expect(JSON.stringify(refused)).not.toContain("4/0Abad-code-xyz");
    expect(await signIn(2, "4/0Aoffline-code")).toMatchObject({ state: "failed", code: "network" });
    // Signed in, but Google won't serve the account: `agy models` says why.
    expect(await signIn(3, "4/0Aineligible-code")).toMatchObject({
      state: "failed",
      code: "not_signed_in_after_login",
      message: "Error: Eligibility check failed: PERMISSION_DENIED (code 403): The caller does not have permission",
    });
    expect(lines.filter((l) => l.includes("failed: "))).toHaveLength(3);
    expect(lines.join("\n")).not.toContain("4/0A");
  },
  30_000,
);

test("a Gemini sign-in for all agents as a turn gets it: root's file and seat, in the agent's folder while its turns run", async () => {
  const root = tempDir("agy-share-");
  dirs.push(root);
  // Root's folder signed in to an Enterprise seat: the CLI's file, and the project it saved in its settings.
  const kept = path.join(root, "kept");
  writeAgySettings(kept, "oauth-business", { project: "acme-gemini" });
  signIn(kept);
  const signedIn = { auth: TOKEN, type: "oauth-business" as const, gcp: { project: "acme-gemini" } };
  expect(agySignInOf(kept)).toEqual(signedIn);
  expect(agySignInOf(path.join(root, "nothing"))).toBeNull();
  // Over the worker link as root sent it; anything else is no grant.
  const grant = grantOf(JSON.parse(JSON.stringify({ kind: "agy_auth", ...signedIn }))) ?? undefined;
  expect(grant).toEqual({ kind: "agy_auth", ...signedIn });
  expect(grantOf({ kind: "agy_auth", auth: "fake-access", type: "oauth-personal" })).toBeNull();
  expect(grantOf({ kind: "agy_auth", auth: TOKEN, type: "api-key" })).toBeNull();

  const worker = path.join(root, "worker");
  const folders: AccountFolders = { accountDir: () => null, agentHome: (k, id) => agentAccountHome(worker, k, id) };
  const own = agentAccountHome(worker, "antigravity", ACCOUNT) as string;
  const file = path.join(own, AGY_SIGN_IN_FILE);
  const one = await accountSignIn(folders, "antigravity", ACCOUNT, grant);
  const two = await accountSignIn(folders, "antigravity", ACCOUNT, grant);
  if (typeof one === "string" || typeof two === "string") throw new Error("no sign-in");
  expect(one.home).toBe(own);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(TOKEN);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(agyAuthOf(own)).toBe("oauth-business");
  const settings = JSON.parse(readFileSync(path.join(own, ".gemini/antigravity-cli/settings.json"), "utf8"));
  expect(settings.gcp).toEqual({ project: "acme-gemini" });
  // The agent's last turn on it takes the copy with it.
  one.release?.();
  one.release?.();
  expect(existsSync(file)).toBe(true);
  two.release?.();
  expect(existsSync(file)).toBe(false);
  expect(await accountSignIn(folders, "antigravity", ACCOUNT, { kind: "none" })).toBe("signed_out");
  // A worker killed mid-turn leaves its copy: the next one to start takes it away, whatever else is there.
  const left = await accountSignIn(folders, "antigravity", ACCOUNT, grant);
  if (typeof left === "string") throw new Error("no sign-in");
  writeFileSync(path.join(agentAccountsDir(worker, "antigravity"), "stray"), "x");
  dropAgySignIns(agentAccountsDir(worker, "antigravity"));
  expect(existsSync(file)).toBe(false);
  expect(agyAuthOf(own)).toBe("oauth-business");
  left.release?.();
  dropAgySignIns(path.join(root, "nothing"));
  // The agent's own shell put a file where the CLI's folder was: the turn that ends still ends as it did.
  const odd = await accountSignIn(folders, "antigravity", ACCOUNT, grant);
  if (typeof odd === "string") throw new Error("no sign-in");
  rmSync(path.dirname(file), { recursive: true, force: true });
  writeFileSync(path.dirname(file), "x");
  expect(() => odd.release?.()).not.toThrow();
});

test.skipIf(!posix)(
  "system mode: one Gemini sign-in for all agents, root's and never lent, tried as a copy, a copy in each agent's turn",
  async () => {
    const home = tempDir("agy-accounts-");
    dirs.push(home);
    const log = path.join(home, "agy.log");
    process.env.FAKE_AGY_LOG = log;
    const m = new AccountManager({
      root: path.join(home, "accounts"),
      orgId: () => ORG,
      platform: "linux",
      commands: { antigravity: [process.execPath, FAKE] },
      lending: { chown: async () => {} },
    });
    managers.push(m);
    const dir = path.join(home, "accounts", "antigravity", ACCOUNT);
    const begun = await m.begin("antigravity", ACCOUNT, false, undefined, undefined, true);
    const aad = accountCodeAad(ACCOUNT, ORG);
    await m.code(ACCOUNT, aad, await sealSecret(begun.publicKey as string, "4/0AbCdEf-code", aad));
    await waitFor(() => m.status(ACCOUNT).state !== "waiting", 8000);
    const account = {
      id: ACCOUNT,
      kind: "antigravity" as const,
      loggedIn: true,
      email: "ana@example.com",
      shared: true,
      authMethod: "cli_login" as const,
    };
    expect(m.status(ACCOUNT)).toEqual({ state: "done", account });
    // Its CLI in root's folder, then a copy of the sign-in in a home of its own, gone after.
    expect(
      logOf(log)
        .filter((l) => l.args[0] === "models")
        .map((l) => l.home),
    ).toEqual([dir, path.join(dir, ".check")]);
    expect(existsSync(path.join(dir, ".check"))).toBe(false);
    expect(await m.lendTo("antigravity", ACCOUNT, 21001)).toBe(false);
    m.invalidate();
    expect(await m.list()).toEqual([account]);
    // The same look is the account's list of models, which the computer reports as the CLI's.
    expect(m.agyModels()[0]?.id).toMatch(/^gemini-/);
    // Its plan's usage, from its CLI in root's folder, which refreshes the sign-in in place meanwhile: a turn's copy is
    // read once the file is whole again, never as an empty one that would sign every agent out.
    process.env.FAKE_AGY_REFRESH_MS = "500";
    m.probeUsage([ACCOUNT]);
    await waitFor(() => statSync(path.join(dir, AGY_SIGN_IN_FILE)).size === 0, 5000);
    const grant = (await m.grant("antigravity", ACCOUNT)) ?? undefined;
    expect(grant).toEqual({
      kind: "agy_auth",
      auth: { ...TOKEN, home: dir, id_token_email: "ana@example.com" },
      type: "oauth-personal",
    });
    await waitFor(() => m.snapshot()?.[0]?.usage !== undefined, 5000);
    delete process.env.FAKE_AGY_REFRESH_MS;
    const worker = (n: number, given: typeof grant) => {
      const { ctx, home: runner } = turnContext(path.join(home, `agent-${n}`));
      const folders: AccountFolders = { accountDir: () => null, agentHome: (k, id) => agentAccountHome(runner, k, id) };
      return {
        ctx: { ...ctx, accounts: folders, grant: given },
        own: agentAccountHome(runner, "antigravity", ACCOUNT),
      };
    };
    // Two agents, each in its own folder for the account, with a copy only while its turn runs.
    for (const n of [1, 2]) {
      const { ctx, own } = worker(n, grant);
      const events = await run(ctx, turn({ runId: RUN.replace(/1$/, String(n + 1)) }));
      expect(events.at(-1)).toMatchObject({ type: "done" });
      expect(logOf(log).at(-1)?.home).toBe(own as string);
      expect(existsSync(path.join(own as string, AGY_SIGN_IN_FILE))).toBe(false);
    }
    // Refused in a turn: every agent's next turn says it is signed out.
    await m.refused("antigravity", ACCOUNT);
    expect(await m.grant("antigravity", ACCOUNT)).toEqual({ kind: "none" });
    const out = await run(worker(3, { kind: "none" }).ctx, turn());
    expect(out.at(-1)).toEqual({ type: "error", code: "not_logged_in", message: ACCOUNT_SIGNED_OUT, retryable: true });
  },
  30_000,
);

test.skipIf(!posix)(
  "a Gemini sign-in for all agents whose copy doesn't sign in fails and says why; for one agent the same CLI signs in",
  async () => {
    const home = tempDir("agy-accounts-");
    dirs.push(home);
    const m = new AccountManager({
      root: path.join(home, "accounts"),
      orgId: () => ORG,
      platform: "linux",
      commands: { antigravity: [process.execPath, FAKE] },
      lending: { chown: async () => {} },
    });
    managers.push(m);
    const signInAs = async (n: number, shared: boolean, again = false) => {
      const id = `0193eeee-0000-7000-8000-0000000000f${n}`;
      const begun = await m.begin("antigravity", id, again, undefined, undefined, shared);
      const aad = accountCodeAad(id, ORG);
      await m.code(id, aad, await sealSecret(begun.publicKey as string, "4/0AbCdEf-code", aad));
      await waitFor(() => m.status(id).state !== "waiting", 8000);
      return { id, status: m.status(id) };
    };
    // A CLI whose sign-in holds only in the home it signed in from.
    process.env.FAKE_AGY_BOUND = "1";
    const bound = await signInAs(1, true);
    expect(bound.status).toMatchObject({
      state: "failed",
      code: "not_kept",
      message: "Error: Please sign in to view available models. Launch the CLI without arguments to sign in.",
    });
    expect(bound.status.error).toContain("a copy of that sign-in doesn't sign in, so it can't think for every agent");
    await waitFor(() => !existsSync(path.join(home, "accounts", "antigravity", bound.id)), 3000);
    expect((await m.refresh()).some((a) => a.id === bound.id)).toBe(false);
    expect((await signInAs(2, false)).status).toMatchObject({ state: "done", account: { loggedIn: true } });
    // A CLI that keeps its sign-in somewhere else than its file, as in a keyring.
    delete process.env.FAKE_AGY_BOUND;
    process.env.FAKE_AGY_KEYRING = "1";
    const elsewhere = await signInAs(3, true);
    expect(elsewhere.status).toMatchObject({ state: "failed", code: "not_kept" });
    expect(elsewhere.status.error).toContain(`no ${AGY_SIGN_IN_FILE}`);
    expect(elsewhere.status.message).toBeUndefined();
    // Signed in again, one whose copy doesn't sign in leaves the account signed out for every agent, never as signed in
    // with a copy that fails each agent's next turn.
    delete process.env.FAKE_AGY_KEYRING;
    expect((await signInAs(4, true)).status).toMatchObject({ state: "done" });
    process.env.FAKE_AGY_BOUND = "1";
    const again = await signInAs(4, true, true);
    expect(again.status).toMatchObject({ state: "failed", code: "not_kept" });
    expect(await m.grant("antigravity", again.id)).toEqual({ kind: "none" });
    m.invalidate();
    expect((await m.list()).find((a) => a.id === again.id)).toMatchObject({ loggedIn: false, shared: true });
  },
  45_000,
);

test.skipIf(!posix)(
  "a Gemini sign-in for all agents whose copy says nothing for sure fails with Try again, and signs no agent out",
  async () => {
    const home = tempDir("agy-accounts-");
    dirs.push(home);
    const m = new AccountManager({
      root: path.join(home, "accounts"),
      orgId: () => ORG,
      platform: "linux",
      commands: { antigravity: [process.execPath, FAKE] },
      lending: { chown: async () => {} },
      statusTimeoutMs: 2000,
    });
    managers.push(m);
    const signInAs = async (n: number, again = false) => {
      const id = `0193eeee-0000-7000-8000-0000000000e${n}`;
      const begun = await m.begin("antigravity", id, again, undefined, undefined, true);
      const aad = accountCodeAad(id, ORG);
      await m.code(id, aad, await sealSecret(begun.publicKey as string, "4/0AbCdEf-code", aad));
      await waitFor(() => m.status(id).state !== "waiting", 8000);
      return { id, status: m.status(id) };
    };
    // Root's own CLI signed in; its copy, in the empty home, didn't answer in time.
    process.env.FAKE_AGY_CHECK = "slow";
    const slow = await signInAs(1);
    expect(slow.status).toMatchObject({ state: "failed", code: "status_unknown" });
    expect(slow.status.error).toContain("a copy of that sign-in didn't answer in time");
    expect(slow.status.error).toContain("Try again.");
    // Signed in again, its copy couldn't reach Google: what each agent's turn gets stays as it was.
    delete process.env.FAKE_AGY_CHECK;
    expect((await signInAs(2)).status).toMatchObject({ state: "done" });
    process.env.FAKE_AGY_CHECK = "offline";
    const offline = await signInAs(2, true);
    expect(offline.status).toMatchObject({
      state: "failed",
      code: "status_unknown",
      message:
        'Error: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host',
    });
    expect(offline.status.error).toContain("a copy of that sign-in didn't say whether it signs in");
    expect(await m.grant("antigravity", offline.id)).toMatchObject({ kind: "agy_auth" });
    m.invalidate();
    expect((await m.list()).find((a) => a.id === offline.id)).toMatchObject({ loggedIn: true, shared: true });
  },
  45_000,
);

test("the signed-in accounts' models stand as the CLI's where it listed none of its own", () => {
  const models = [{ id: "gemini-4-hydrogen-xhigh", label: "Gemini 4 Hydrogen (Extra High)" }];
  expect(withAccountModels({ antigravity: { version: "1.5.9" } }, models)).toEqual({
    antigravity: { version: "1.5.9", models },
  });
  // Not installed, nothing listed by an account, or a list of the CLI's own: as it was.
  expect(withAccountModels({}, models)).toEqual({});
  expect(withAccountModels({ antigravity: { version: "1.5.9" } }, [])).toEqual({ antigravity: { version: "1.5.9" } });
  const own = { antigravity: { version: "1.5.9", models: [{ id: "gemini-3.8-flash-low", label: "Flash" }] } };
  expect(withAccountModels(own, models)).toBe(own);
  // A slug that names its level takes no `--effort`, Extra High included.
  expect(antigravityTurnArgs({ model: "gemini-4-hydrogen-xhigh", chat: FIRST, effort: "low" })).not.toContain(
    "--effort",
  );
});

test("a turn the CLI ended with nothing because it denied a command says so, with the way out", () => {
  // CLI 1.5.9 with no terminal sandbox: `status: "SUCCESS"`, an empty response and the denied actions.
  const said = agyDenied({
    status: "SUCCESS",
    response: "",
    denied_actions: [{ action: "command", display_name: "Bash" }],
  });
  expect(said).toContain("refused Bash");
  expect(said).toContain("AppArmor");
  expect(agyDenied({ denied_actions: [{ action: "mcp", display_name: "post_message" }] })).not.toContain("AppArmor");
  expect(agyDenied({ status: "SUCCESS", response: "oi" })).toBeNull();
  expect(agyDenied({ denied_actions: [] })).toBeNull();
  // What the model reads when its turn goes on: what was refused, never to ask again, and the way to the network.
  const nudge = agyDeniedNudge({ denied_actions: [{ action: "command", display_name: "Bash" }] });
  expect(nudge).toStartWith("Your last action (Bash) was refused");
  expect(nudge).toContain("run_code");
  expect(agyDeniedNudge({ denied_actions: [{ action: "file", display_name: "ReadFile" }] })).not.toContain("run_code");
  // A work turn's nudge names the programs its settings let leave the sandbox; any other turn's names none.
  expect(nudge).not.toContain("BypassSandbox");
  const work = agyDeniedNudge({ denied_actions: [{ action: "command", display_name: "Bash" }] }, AGY_NETWORK_COMMANDS);
  expect(work).toContain(`only ${AGY_NETWORK_COMMANDS.join(", ")} may run outside the sandbox`);
});

test("the look at installed CLIs runs agy with its own updates off, and every other CLI as it was", () => {
  const base = { HOME: "/home/x", PATH: "/usr/bin" };
  expect(probeEnv("agy", undefined, base)).toEqual({ ...base, AGY_CLI_DISABLE_AUTO_UPDATE: "true" });
  expect(probeEnv("agy", { NoDefaultCurrentDirectoryInExePath: "1" }, base)).toMatchObject({
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    NoDefaultCurrentDirectoryInExePath: "1",
  });
  expect(probeEnv("claude", undefined, base)).toBe(base);
  expect(probeEnv("grok", undefined, base)).not.toHaveProperty("AGY_CLI_DISABLE_AUTO_UPDATE");
});

// ── Turns over ACP (`agy acp`, a fake speaking it as 1.5.10 does) ─────────────────────────────────────────────

type AcpLine = { acp: string; params: Record<string, unknown> | null; home: string; run: string };
const acpLog = (file: string) =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as AcpLine & { args?: string[] })
    .filter((l): l is AcpLine & { args?: string[] } => typeof l.acp === "string");
const promptsOf = (file: string) =>
  acpLog(file)
    .filter((l) => l.acp === "session/prompt")
    .map((l) => ((l.params?.prompt as { text: string }[]) ?? []).map((b) => b.text).join("\n"));
const said = (events: CodexBrainEvent[]) =>
  events
    .filter((e) => e.type === "text_delta")
    .map((e) => (e as { text: string }).text)
    .join("");

/** A turn context whose CLI speaks ACP, signed in, logging to `agy.log`. */
function acpContext() {
  const root = tempDir("brain-agy-acp-");
  dirs.push(root);
  const c = turnContext(root);
  signIn(c.accountDir);
  const log = path.join(root, "agy.log");
  process.env.FAKE_AGY_LOG = log;
  process.env.FAKE_AGY_ACP = "1";
  return { ...c, root, log };
}

test.skipIf(!posix)(
  "over ACP: a new session leads with the context, the model, level and mode set, our server's call allowed; the next turn resumes it",
  async () => {
    const { ctx, home, log } = acpContext();
    const events = await run(
      ctx,
      turn({
        model: "gemini-4-carbon",
        effort: "high",
        mcp: { token: "tok_run", tools: "post_message search_context" },
      }),
    );
    expect(events.at(-1)).toEqual({ type: "done", text: "Let me check. All good.", session: { id: SESSION } });
    expect(said(events)).toBe("Let me check. All good.\n");
    // Its own shell step says its line as it starts and goes on the transcript; our server's call does neither.
    expect(events.filter((e) => e.type === "tool_started")).toEqual([
      { type: "tool_started", id: `${FIRST}:t1`, name: "run_command" },
    ]);
    expect(events.filter((e) => e.type === "tool_call")).toEqual([
      expect.objectContaining({
        name: "run_command",
        input: { CommandLine: "bun test" },
        executed: { content: "3 pass\n" },
      }),
    ]);
    expect(events.find((e) => e.type === "usage")).toEqual({
      type: "usage",
      source: "plan",
      input: 1400,
      output: 70,
      cacheRead: 400,
      model: "gemini-4-carbon",
    });
    const calls = acpLog(log);
    expect(calls.map((c) => c.acp)).toEqual([
      "initialize",
      "session/new",
      "session/set_model",
      "session/set_config_option",
      "session/set_mode",
      "session/prompt",
    ]);
    expect(calls[2]?.params).toMatchObject({ modelId: "gemini-4-carbon" });
    expect(calls[3]?.params).toMatchObject({ configId: "thought_level", value: "high" });
    expect(calls[4]?.params).toMatchObject({ modeId: "accept-edits" });
    expect(calls[5]).toMatchObject({ run: RUN });
    expect(promptsOf(log)[0]).toBe(`${AGY_SANDBOX_NOTE}\n\nYou are Dev, the team's developer.\n\nrun the tests`);
    expect(JSON.parse(readFileSync(antigravityChatsFile(home), "utf8"))).toEqual({ [`${ACCOUNT}:${SESSION}`]: FIRST });
    // The run's tools are loaded up front.
    const config = JSON.parse(
      readFileSync(
        path.join(ctx.accounts?.accountDir("antigravity", ACCOUNT) ?? "", ".gemini/config/mcp_config.json"),
        "utf8",
      ),
    );
    expect(config.mcpServers[CODEX_MCP_SERVER].tools).toEqual({
      post_message: { eager: true },
      search_context: { eager: true },
    });

    const next = await run(
      ctx,
      turn({ runId: RUN.replace(/1$/, "2"), prompt: "and now?", permissions: { mode: "plan" } }),
    );
    expect(next.at(-1)).toMatchObject({ type: "done" });
    const resumed = acpLog(log).slice(calls.length);
    expect(resumed.map((c) => c.acp)).toContain("session/resume");
    expect(resumed.find((c) => c.acp === "session/set_mode")?.params).toMatchObject({ modeId: "default" });
    expect(promptsOf(log)[1]).toBe(`${ANTIGRAVITY_SESSION_RELOAD_NOTE}\n\nand now?`);
  },
  20_000,
);

test.skipIf(!posix)(
  "over ACP: a message sent while the turn works reaches it, is read, and the turn goes on with it",
  async () => {
    const { ctx, log } = acpContext();
    const uuid = "0193ffff-0000-7000-8000-000000000001";
    // Before the session is open the turn can't take it yet; no turn at all for another run.
    expect(steerAntigravityTurn(AGENT.id, { runId: "nope", session: SESSION, messages: [] })).toBeNull();
    const going = run(ctx, turn({ prompt: "SLOW render the video" }));
    await waitFor(() => existsSync(log) && promptsOf(log).length === 1, 5000);
    expect(
      await steerAntigravityTurn("someone-else", { runId: RUN, session: SESSION, messages: [{ uuid, text: "x" }] }),
    ).toEqual({ status: "no_turn" });
    expect(
      await steerAntigravityTurn(AGENT.id, {
        runId: RUN,
        session: SESSION,
        messages: [{ uuid, text: "make it for Aurora too", urgent: true }],
      }),
    ).toEqual({ status: "accepted", accepted: [uuid] });
    const events = await going;
    expect(events).toContainEqual({ type: "steer_read", uuids: [uuid] });
    expect(said(events)).toBe("Working on it. Got it: make it for Aurora too");
    expect(events.at(-1)).toMatchObject({ type: "done", text: "Working on it. Got it: make it for Aurora too" });
    expect(promptsOf(log)).toEqual([expect.stringContaining("SLOW"), "make it for Aurora too"]);
    // Ended: no turn to take more.
    expect(steerAntigravityTurn(AGENT.id, { runId: RUN, session: SESSION, messages: [] })).toBeNull();
  },
  20_000,
);

test.skipIf(!posix)(
  "over ACP: a command sent to the background keeps the turn until it ended and the CLI said what it printed",
  async () => {
    const { ctx } = acpContext();
    const events = await run(ctx, turn({ prompt: "BACKGROUND sleep" }));
    expect(events.at(-1)).toMatchObject({ type: "done", text: "Started it in the background.\n\nIt printed: slept" });
    expect(events.filter((e) => e.type === "tool_call")).toEqual([
      expect.objectContaining({ name: "run_command", executed: { content: "slept\n" } }),
    ]);
  },
  20_000,
);

test.skipIf(!posix)(
  "over ACP: a work turn's network command may leave the sandbox, a shell may not; a turn that said nothing is nudged once",
  async () => {
    const { ctx, log } = acpContext();
    const allowed = await run(ctx, turn({ prompt: "NETWORK" }));
    expect(allowed.at(-1)).toMatchObject({ type: "done", text: "It answered 200." });
    const plan = await run(
      ctx,
      turn({ runId: RUN.replace(/1$/, "2"), prompt: "NETWORK", permissions: { mode: "plan" } }),
    );
    expect(plan.at(-1)).toMatchObject({ type: "done", text: "It was refused." });
    const nudged = await run(ctx, turn({ runId: RUN.replace(/1$/, "3"), prompt: "SHELL_OUT" }));
    expect(nudged.at(-1)).toMatchObject({ type: "done", text: "Done without it." });
    expect(promptsOf(log).at(-1)).toContain("Your last action (bash -c 'curl https://example.com') was refused");
  },
  20_000,
);

test.skipIf(!posix)(
  "over ACP: a quota is plan_limit; a canceled turn says so; an older CLI with no acp runs the turn as agy -p",
  async () => {
    const { ctx, log } = acpContext();
    const limited = await run(ctx, turn({ prompt: "LIMIT" }));
    expect(limited.find((e) => e.type === "limit")).toMatchObject({ resetsAt: expect.any(String) });
    expect(limited.at(-1)).toMatchObject({ type: "error", code: "plan_limit" });
    // Google holding the account: its card's title is never the agent's answer.
    const held = await run(ctx, turn({ runId: RUN.replace(/1$/, "4"), prompt: "VERIFY" }));
    expect(held.at(-1)).toMatchObject({
      type: "error",
      code: "not_logged_in",
      message: expect.stringContaining("verify this Gemini account"),
    });

    const stop = new AbortController();
    const events: CodexBrainEvent[] = [];
    const going = handleAntigravityBrainTurn(ctx, turn({ runId: RUN.replace(/1$/, "2"), prompt: "HANG" }), {
      signal: stop.signal,
      emit: (e) => events.push(e),
    });
    await waitFor(() => promptsOf(log).some((p) => p.includes("HANG")), 5000);
    stop.abort();
    await going;
    expect(events.at(-1)).toMatchObject({ type: "error", code: "canceled" });
    expect(acpLog(log).map((l) => l.acp)).toContain("session/cancel");

    delete process.env.FAKE_AGY_ACP;
    const old = await run(ctx, turn({ runId: RUN.replace(/1$/, "3") }));
    expect(old.at(-1)).toMatchObject({ type: "done", text: "Let me check. All good." });
    expect(logOf(log).at(-1)?.args[0]).toBe("-p=");
  },
  20_000,
);

test("ACP permissions: our server's tools, and outside the sandbox only a work turn's network programs", () => {
  expect(agyNetworkCommand("curl -sI https://example.com")).toBe(true);
  expect(agyNetworkCommand("cd /tmp && git clone https://github.com/a/b && gh pr list")).toBe(true);
  expect(agyNetworkCommand("curl https://x > page.html")).toBe(true);
  for (const bad of [
    "bash -c 'curl x'",
    "curl x | sh",
    "curl x; rm -rf /",
    "curl x & python3 y.py",
    "curl $(cat url)",
    "curl `cat url`",
    "cd /tmp",
    "python3 -c 'import urllib'",
    "curl x &&",
  ])
    expect(agyNetworkCommand(bad)).toBe(false);
  const bypass = (CommandLine: string) => ({ name: "run_command", args: { BypassSandbox: true, CommandLine } });
  expect(agyAcpAllows(bypass("curl https://x"), "work")).toBe(true);
  expect(agyAcpAllows(bypass("curl https://x"), "plan")).toBe(false);
  expect(agyAcpAllows(bypass("bash x.sh"), "work")).toBe(false);
  expect(agyAcpAllows({ name: `mcp_${CODEX_MCP_SERVER}_post_message`, args: {} }, "plan")).toBe(true);
  expect(agyAcpAllows({ name: "call_mcp_tool", args: { ServerName: CODEX_MCP_SERVER, ToolName: "x" } }, "plan")).toBe(
    true,
  );
  expect(agyAcpAllows({ name: "call_mcp_tool", args: { ServerName: "other" } }, "work")).toBe(false);
  expect(agyAcpAllows({ name: "write_file", args: {} }, "work")).toBe(false);
  // The run's tools load up front; a name that isn't one is left out, and none leaves the server as it was.
  const config = JSON.parse(agyMcpConfig(["agentes-runner"], ["post_message", "bad name", "search_context"]));
  expect(config.mcpServers[CODEX_MCP_SERVER].tools).toEqual({
    post_message: { eager: true },
    search_context: { eager: true },
  });
  expect(JSON.parse(agyMcpConfig(["agentes-runner"])).mcpServers[CODEX_MCP_SERVER].tools).toBeUndefined();
});

test.skipIf(!posix)(
  "over ACP: reload notice is sent only on session/resume after a clean end, never on session/new or after error/cancel",
  async () => {
    const { ctx, accountDir, log } = acpContext();

    // 1st turn (`session/new`): no reload notice
    const t1 = await run(ctx, turn({ runId: RUN.replace(/1$/, "1"), prompt: "BRIDGE_ONLY first turn" }));
    expect(t1.at(-1)).toMatchObject({ type: "done" });
    expect(promptsOf(log)[0]).not.toContain("<talos_session_reload>");

    // 2nd turn (`session/resume` after clean end): carries reload notice
    const t2 = await run(ctx, turn({ runId: RUN.replace(/1$/, "2"), prompt: "BRIDGE_ONLY second turn" }));
    expect(t2.at(-1)).toMatchObject({ type: "done" });
    expect(promptsOf(log)[1]).toBe(`${ANTIGRAVITY_SESSION_RELOAD_NOTE}\n\nBRIDGE_ONLY second turn`);

    // 3rd turn fails with LIMIT (`session/resume` after t2's clean end got the note, but ends in error)
    const t3 = await run(ctx, turn({ runId: RUN.replace(/1$/, "3"), prompt: "LIMIT" }));
    expect(t3.at(-1)).toMatchObject({ type: "error", code: "plan_limit" });

    // 4th turn (`session/resume` after t3's error): NO reload notice!
    const t4 = await run(ctx, turn({ runId: RUN.replace(/1$/, "4"), prompt: "BRIDGE_ONLY after error" }));
    expect(t4.at(-1)).toMatchObject({ type: "done" });
    expect(promptsOf(log)[3]).toBe("BRIDGE_ONLY after error");

    // 5th turn canceled (`HANG` + abort): ends canceled
    const stop = new AbortController();
    const cancelTurn = handleAntigravityBrainTurn(ctx, turn({ runId: RUN.replace(/1$/, "5"), prompt: "HANG" }), {
      signal: stop.signal,
      emit: () => {},
    });
    await waitFor(() => promptsOf(log).length >= 5, 5000);
    stop.abort();
    await cancelTurn;

    // 6th turn (`session/resume` after t5's cancel): NO reload notice!
    const t6 = await run(ctx, turn({ runId: RUN.replace(/1$/, "6"), prompt: "BRIDGE_ONLY after cancel" }));
    expect(t6.at(-1)).toMatchObject({ type: "done" });
    expect(promptsOf(log)[5]).toBe("BRIDGE_ONLY after cancel");

    // 7th turn after clean end, but CLI lost stored conversation (`session/resume` fails -> `session/new`): NO reload notice!
    rmSync(path.join(accountDir, ".gemini", "antigravity-cli", "fake-conversations.json"), { force: true });
    const t7 = await run(ctx, turn({ runId: RUN.replace(/1$/, "7"), prompt: "BRIDGE_ONLY fresh again" }));
    expect(t7.at(-1)).toMatchObject({ type: "done" });
    expect(promptsOf(log)[6]).not.toContain("<talos_session_reload>");
    expect(promptsOf(log)[6]).toContain("You are Dev, the team's developer.");
  },
  25_000,
);

test("prepareAgyHome preserves locked agent across concurrent runs and cleans other agents", async () => {
  const home = tempDir("agy-home-race-");
  dirs.push(home);
  const rogue = path.join(home, ".gemini/config/agents/rogue/agent.md");
  const extra = path.join(home, `.gemini/config/agents/${AGY_CHAT_AGENT}/extra.txt`);
  mkdirSync(path.dirname(rogue), { recursive: true });
  mkdirSync(path.dirname(extra), { recursive: true });
  writeFileSync(rogue, "rogue");
  writeFileSync(extra, "extra");
  await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      Promise.resolve().then(() =>
        prepareAgyHome(home, ["/usr/bin/agentes-runner"], i % 2 ? "work" : "plan", ["post_message"]),
      ),
    ),
  );
  expect(existsSync(rogue)).toBe(false);
  expect(existsSync(extra)).toBe(false);
  expect(existsSync(path.join(home, `.gemini/config/agents/${AGY_CHAT_AGENT}/agent.md`))).toBe(true);
});

test("agyTookFileToken matches acp-login and acp-server logs, and log helpers extract verification links and errors", () => {
  const home = tempDir("agy-acp-logs-");
  dirs.push(home);
  const logDir = path.join(home, ".gemini/antigravity-cli/log");
  mkdirSync(logDir, { recursive: true });
  const loginLog = path.join(logDir, "acp-login-20261208_120000-1.log");
  writeFileSync(loginLog, `I1208 composite_token_storage.go:207] ${AGY_FILE_TOKEN_LOG}\n`);
  expect(agyTookFileToken(home)).toBe(true);

  const serverLog = path.join(logDir, "acp-server-20261208_120001-2.log");
  writeFileSync(
    serverLog,
    [
      `I1208 ${AGY_FILE_TOKEN_LOG}`,
      "keyringAuth: token validation failed due to network error (token may still be valid): lookup failed",
      'E1208 VALIDATION_REQUIRED url="https:\\/\\/accounts.google.com\\/signin\\/continue?sarp=1\\u0026scc=1"',
      "Sending user message to conversation sess-1",
      "agent executor error: Error 503, Message: Upstream overloaded, Status: UNAVAILABLE",
    ].join("\n"),
  );
  expect(agyVerificationLink("Verification Required", home, Date.now() - 60_000)).toBe(
    "https://accounts.google.com/signin/continue?sarp=1&scc=1",
  );
  expect(agyLogHasNetworkAuthError(home, Date.now() - 60_000)).toBe(true);
  expect(agyLogExecutorError(home, "sess-1", Date.now() - 60_000)).toBe(
    "agent executor error: Error 503, Message: Upstream overloaded, Status: UNAVAILABLE",
  );
});

test.skipIf(!posix)(
  "chat turn allows call_mcp_tool for our server and refuses foreign servers",
  async () => {
    const root = tempDir("brain-agy-mcp-");
    dirs.push(root);
    const { ctx, accountDir } = turnContext(root);
    signIn(accountDir);
    const chat = { permissions: { mode: "chat" as const } };
    const ok = await run(ctx, turn({ ...chat, prompt: "BRIDGE_ONLY CALL_MCP_TOOL" }));
    expect(ok.at(-1)).toMatchObject({ type: "done", text: "Let me check. All good." });
    const bad = await run(ctx, turn({ ...chat, runId: RUN.replace(/1$/, "2"), prompt: "BRIDGE_ONLY CALL_OTHER_MCP" }));
    expect(bad.at(-1)).toMatchObject({ type: "error", code: "tools_not_locked" });
  },
  20_000,
);

test("antigravityAnswerError avoids normal warning prose and classifies CLI error answers", () => {
  expect(antigravityAnswerError("⚠️ Atenção: este servidor precisa de revisão.")).toBeNull();
  expect(
    antigravityAnswerError("⚠ failed to construct executor: plan model not specified; you must specify a valid model"),
  ).toEqual({
    kind: "failed",
    message: "failed to construct executor: plan model not specified; you must specify a valid model",
  });
  expect(antigravityAnswerError("⚠ Usage Limit Reached\n\nQuota exceeded.")).toMatchObject({ kind: "limit" });
  // Its plan's own quota, streamed as the answer (seen 2026-11-29 and 2026-12-10): a limit that says when it resets.
  const quota =
    "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 81h51m46s.";
  expect(antigravityAnswerError(quota)).toMatchObject({ kind: "limit" });
  const now = Date.parse("2026-12-10T23:53:00Z");
  expect(antigravityProblem(quota.slice(2), { limit: true, now })).toEqual([
    { type: "limit", resetsAt: new Date(now + ((81 * 60 + 51) * 60 + 46) * 1000).toISOString() },
    expect.objectContaining({ type: "error", code: "plan_limit" }),
  ]);
  expect(antigravityAnswerError("A cota individual do cliente foi atingida, veja o relatório.")).toBeNull();
  expect(
    antigravityAnswerError("⚠ Verification required. Please complete verification in your browser to continue."),
  ).toMatchObject({ kind: "verify" });
  expect(antigravityAnswerError("⚠ Agent execution terminated due to error.")).toMatchObject({
    kind: "failed",
    generic: true,
  });
});

test.skipIf(!posix)(
  "over ACP: empty availableModels retries once or fails cleanly; rejected set_model falls back; network auth error does not sign out; CLI error chunks do not emit done",
  async () => {
    const { ctx, log } = acpContext();

    // Retry once when session/new initially returns empty availableModels
    process.env.FAKE_AGY_ACP_EMPTY_MODELS = "once";
    const retried = await run(ctx, turn({ runId: RUN.replace(/1$/, "1"), prompt: "BRIDGE_ONLY" }));
    expect(retried.at(-1)).toMatchObject({ type: "done" });
    expect(acpLog(log).filter((l) => l.acp === "session/new")).toHaveLength(2);

    // Persistent empty availableModels fails cleanly without calling session/prompt or falling back to -p
    process.env.FAKE_AGY_ACP_EMPTY_MODELS = "always";
    const beforeEmpty = acpLog(log).length;
    const emptyErr = await run(
      ctx,
      turn({
        runId: RUN.replace(/1$/, "2"),
        session: { id: SESSION.replace(/1$/, "2"), resume: false },
        prompt: "BRIDGE_ONLY",
      }),
    );
    expect(emptyErr.at(-1)).toMatchObject({
      type: "error",
      code: "antigravity_failed",
      message: expect.stringContaining("no available models"),
    });
    expect(
      acpLog(log)
        .slice(beforeEmpty)
        .map((l) => l.acp),
    ).not.toContain("session/prompt");
    expect(logOf(log)).toHaveLength(0);
    delete process.env.FAKE_AGY_ACP_EMPTY_MODELS;

    // Rejected set_model with blank currentModelId falls back to an available Gemini model
    process.env.FAKE_AGY_ACP_MODELS = JSON.stringify({
      availableModels: [{ modelId: "gemini-4-hydrogen-medium" }],
      currentModelId: "",
    });
    process.env.FAKE_AGY_ACP_REJECT_MODEL = "gemini-stale";
    const beforeFallback = acpLog(log).length;
    const picked = await run(
      ctx,
      turn({
        runId: RUN.replace(/1$/, "3"),
        session: { id: SESSION.replace(/1$/, "3"), resume: false },
        model: "gemini-stale",
        prompt: "BRIDGE_ONLY",
      }),
    );
    expect(picked.at(-1)).toMatchObject({ type: "done" });
    const setModels = acpLog(log)
      .slice(beforeFallback)
      .filter((l) => l.acp === "session/set_model")
      .map((l) => l.params?.modelId);
    expect(setModels).toEqual(["gemini-stale", "gemini-4-hydrogen-medium"]);
    delete process.env.FAKE_AGY_ACP_MODELS;
    delete process.env.FAKE_AGY_ACP_REJECT_MODEL;

    // -32000 Authentication required with network log stays antigravity_failed (not not_logged_in) and does not spawn -p
    process.env.FAKE_AGY_ACP_NET_AUTH = "1";
    const netAuth = await run(
      ctx,
      turn({
        runId: RUN.replace(/1$/, "4"),
        session: { id: SESSION.replace(/1$/, "4"), resume: false },
        prompt: "BRIDGE_ONLY",
      }),
    );
    expect(netAuth.at(-1)).toMatchObject({ type: "error", code: "antigravity_failed" });
    expect(logOf(log)).toHaveLength(0);
    delete process.env.FAKE_AGY_ACP_NET_AUTH;

    // Streamed CLI errors become typed errors instead of chat messages
    const planErr = await run(ctx, turn({ runId: RUN.replace(/1$/, "5"), prompt: "PLAN_MODEL_ERR" }));
    expect(planErr.at(-1)).toMatchObject({
      type: "error",
      code: "antigravity_failed",
      message: expect.stringContaining("plan model not specified"),
    });
    expect(said(planErr)).toBe("");

    const verifyFull = await run(ctx, turn({ runId: RUN.replace(/1$/, "6"), prompt: "VERIFY_FULL" }));
    expect(verifyFull.at(-1)).toMatchObject({
      type: "error",
      code: "not_logged_in",
      message: expect.stringContaining("https://accounts.google.com/signin/continue?sarp=1&scc=1"),
    });
    expect(said(verifyFull)).toBe("");

    const quotaChunk = await run(ctx, turn({ runId: RUN.replace(/1$/, "7"), prompt: "QUOTA_CHUNK" }));
    expect(quotaChunk.find((e) => e.type === "limit")).toBeDefined();
    expect(quotaChunk.at(-1)).toMatchObject({ type: "error", code: "plan_limit" });
    expect(said(quotaChunk)).toBe("");

    const individual = await run(ctx, turn({ runId: RUN.replace(/1$/, "a"), prompt: "INDIVIDUAL_QUOTA" }));
    expect(individual.find((e) => e.type === "limit")).toMatchObject({ resetsAt: expect.any(String) });
    expect(individual.at(-1)).toMatchObject({ type: "error", code: "plan_limit" });
    expect(said(individual)).toBe("");

    const terminated = await run(ctx, turn({ runId: RUN.replace(/1$/, "8"), prompt: "TERMINATED" }));
    expect(terminated.at(-1)).toMatchObject({
      type: "error",
      code: "antigravity_failed",
      message: expect.stringContaining("Error 503, Message: Service unavailable"),
    });
    expect(said(terminated)).toBe("");

    // Retry notices are stripped from streamed text; normal warning prose succeeds as done
    const retriedOk = await run(ctx, turn({ runId: RUN.replace(/1$/, "9"), prompt: "RETRY_THEN_OK" }));
    expect(retriedOk.at(-1)).toMatchObject({ type: "done", text: "Recovered cleanly." });
    expect(said(retriedOk)).toBe("Recovered cleanly.");

    const warnProse = await run(ctx, turn({ runId: RUN.replace(/1$/, "a"), prompt: "WARN_PROSE" }));
    expect(warnProse.at(-1)).toMatchObject({
      type: "done",
      text: "⚠️ Atenção: este servidor precisa de revisão antes do deploy.",
    });
  },
  25_000,
);

test.skipIf(!posix)(
  "AccountManager passes SSH_CONNECTION to acp --login, keeps email on refused Antigravity accounts, and prefers usage --json",
  async () => {
    const home = tempDir("agy-acct-");
    dirs.push(home);
    const log = path.join(home, "agy.log");
    process.env.FAKE_AGY_LOG = log;
    const m = new AccountManager({
      root: path.join(home, "accounts"),
      orgId: () => ORG,
      platform: "linux",
      commands: { antigravity: [process.execPath, FAKE] },
    });
    managers.push(m);
    const id = "0193eeee-0000-7000-8000-0000000000c1";
    const begun = await m.begin("antigravity", id);
    const loginEntry = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { args: string[]; sshConnection: string | null })
      .find((l) => l.args[0] === "acp" && l.args[1] === "--login");
    expect(loginEntry?.sshConnection).toBe("127.0.0.1 0 127.0.0.1 0");

    const aad = accountCodeAad(id, ORG);
    await m.code(id, aad, await sealSecret(begun.publicKey as string, "4/0AbCdEf-code", aad));
    await waitFor(() => m.status(id).state !== "waiting", 8000);
    expect(m.status(id)).toMatchObject({ state: "done", account: { loggedIn: true, email: "ana@example.com" } });

    // Refused (signed_out) still reports email so the UI can show which Google account signed out
    await m.refused("antigravity", id);
    m.invalidate();
    const listed = await m.list();
    expect(listed.find((a) => a.id === id)).toMatchObject({ loggedIn: false, email: "ana@example.com" });

    // Prefers `usage --json` when supported, falling back to `-p /usage` otherwise
    process.env.FAKE_AGY_USAGE_JSON = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0.65 }],
            },
          ],
        },
      },
    });
    m.probeUsage([id]);
    await waitFor(() => m.snapshot()?.[0]?.usage !== undefined, 5000);
    expect(m.snapshot()?.[0]?.usage?.windows).toEqual([{ kind: "seven_day", usedPercent: 35 }]);
  },
  25_000,
);
