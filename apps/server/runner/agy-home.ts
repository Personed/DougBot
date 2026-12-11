import { randomBytes } from "node:crypto";
import {
  closeSync,
  type Dirent,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { CommandProfile } from "@talos/adapters/command-policy";
import { isObject } from "@talos/adapters/machine-protocol";
import { runnerContained } from "./contained";
import { readSmallJson } from "./json-file";
import { CODEX_MCP_SERVER } from "./mcp";

/**
 * An Antigravity CLI account's home (ADR 0143). `agy` documents no folder of its own to move, so the account's folder
 * is its whole `HOME`: settings in `.gemini/antigravity-cli/settings.json`, MCP servers, agents, rules, skills, hooks
 * and plugins under `.gemini/config/`, and, with no D-Bus session to reach a keyring, its sign-in in its private
 * secrets file there too (antigravity.google/docs: install, cli/reference, mcp, subagents, changelog 1.2.x–1.4.x, read
 * 2026-11-04).
 */

const settingsFile = (home: string) => path.join(home, ".gemini", "antigravity-cli", "settings.json");
const configDir = (home: string) => path.join(home, ".gemini", "config");

/** The agent Lodi's turns run as (`--agent`): no built-in tool, our server's alone. */
export const AGY_CHAT_AGENT = "agenteschat-chat";

/** How the account signs in (`auth.type`): a personal Google account, or Gemini Enterprise. */
export type AgyAuth = "oauth-personal" | "oauth-business";

const isAgyAuth = (v: unknown): v is AgyAuth => v === "oauth-business" || v === "oauth-personal";

function readSettings(home: string): Record<string, unknown> {
  try {
    const v = JSON.parse(readFileSync(settingsFile(home), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** The account's sign-in type as its settings say it; null when they say none. */
export function agyAuthOf(home: string): AgyAuth | null {
  const auth = readSettings(home).auth;
  const type = auth && typeof auth === "object" ? (auth as Record<string, unknown>).type : undefined;
  return isAgyAuth(type) ? type : null;
}

/** Written whole, then renamed, when it isn't that already (600). Unique temp name prevents concurrent turn races. */
function writeIfChanged(file: string, text: string) {
  try {
    if (lstatSync(file).isFile() && readFileSync(file, "utf8") === text) return;
  } catch {
    // not there yet
  }
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * What a `work` turn may run outside the CLI's sandbox, which has no network (ADR 0143, addendum 2026-11-17). Asked
 * for by the model with `BypassSandbox`, a command headless mode can't confirm is soft-denied and the turn ends; an
 * allow rule (`command(<program>)`) runs it outside instead (tried with CLI 1.5.10 on `curl …` and
 * `cd /tmp && curl …`). Programs that fetch and send over the network, never a shell or an interpreter, which would
 * lift the sandbox for anything.
 */
export const AGY_NETWORK_COMMANDS = ["curl", "wget", "git", "gh", "yt-dlp"] as const;

/**
 * The account's `settings.json`, written before every turn on it: its sign-in type (and the Google Cloud project the
 * CLI saved for an Enterprise seat) kept, everything else ours. Terminal commands in the sandbox, nothing outside the
 * turn's folder, our server's tools without asking, no AI credits spent past the plan's quota. Slash commands stay on
 * here: turns pass `--disable-slash-commands`, and `/usage` and `/logout` must reach the CLI, not the model.
 * `gcp`: the seat's project from the home whose sign-in this one copies. `profile`: a `work` turn also gets
 * `AGY_NETWORK_COMMANDS`.
 */
export function writeAgySettings(
  home: string,
  auth?: AgyAuth,
  gcp?: Record<string, unknown>,
  profile?: CommandProfile,
) {
  const was = readSettings(home);
  const free = profile === "work" && runnerContained();
  const kept = auth ?? agyAuthOf(home) ?? "oauth-personal";
  const seat = gcp ?? (isObject(was.gcp) ? was.gcp : undefined);
  const settings = {
    auth: { type: kept },
    ...(kept === "oauth-business" && seat ? { gcp: seat } : {}),
    // In a contained runner a `work` turn has the whole box, with the network (doug-0080).
    ...(free
      ? { toolPermission: "always-proceed", enableTerminalSandbox: false, allowNonWorkspaceAccess: true }
      : { toolPermission: "proceed-in-sandbox", enableTerminalSandbox: true, allowNonWorkspaceAccess: false }),
    useG1Credits: false,
    showTips: false,
    showFeedbackSurvey: false,
    notifications: false,
    artifactReviewPolicy: "always-proceed",
    permissions: {
      allow: [
        `mcp(${CODEX_MCP_SERVER}/*)`,
        ...(profile === "work" ? AGY_NETWORK_COMMANDS.map((c) => `command(${c})`) : []),
      ],
    },
  };
  writeIfChanged(settingsFile(home), `${JSON.stringify(settings, null, 2)}\n`);
  mkdirSync(agyRuntimeDir(home), { recursive: true, mode: 0o700 });
}

/**
 * Where the CLI keeps its Google sign-in when it reaches no keyring: plain JSON with the access and refresh tokens,
 * written whole (600) and refreshed in place, tied to neither the OS user nor the computer (Antigravity CLI 1.5.0,
 * read off its binary 2026-11-11). Google's refresh answers carry no new refresh token, so copies of it never sign
 * each other out.
 */
export const AGY_SIGN_IN_FILE = ".gemini/antigravity-cli/antigravity-oauth-token";
const MAX_SIGN_IN_CHARS = 64_000;

/**
 * Asks the CLI to keep its sign-in in that file even where a keyring answers (Antigravity CLI 1.5.16: "Using file-based
 * token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set"; ADR 0143, addendum 2026-11-27). Off Linux it is what
 * keeps each account's sign-in out of the computer user's one keychain (macOS) or Credential Manager (Windows).
 */
export const AGY_FILE_TOKEN_ENV: Readonly<Record<string, string>> = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "true" };

/** The first Antigravity CLI known to honor `AGY_FILE_TOKEN_ENV` (read off its binary); an older one is refused off Linux. */
export const AGY_FILE_TOKEN_VERSION = "1.5.16";

/** `version` (`agy 1.5.16`, `1.5.16`) is at least `AGY_FILE_TOKEN_VERSION`; a line with no version in it is not. */
export function agyKeepsFileToken(version: string): boolean {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) return false;
  const want = AGY_FILE_TOKEN_VERSION.split(".").map(Number);
  const have = m.slice(1, 4).map(Number);
  for (let i = 0; i < 3; i++) if ((have[i] ?? 0) !== (want[i] ?? 0)) return (have[i] ?? 0) > (want[i] ?? 0);
  return true;
}

/**
 * Where the account's home keeps the CLI's sign-in file: `AGY_SIGN_IN_FILE` on Linux, macOS and Windows alike (the
 * home's `.gemini`, Antigravity CLI 1.5.18 on GitHub's Windows and macOS runners with the runner's env, 2026-11-27).
 * Null when the home holds none, or holds something else there: the CLI kept the sign-in elsewhere (a keychain), or
 * has none.
 */
export function agySignInPathIn(home: string): string | null {
  try {
    return lstatSync(path.join(home, AGY_SIGN_IN_FILE)).isFile() ? AGY_SIGN_IN_FILE : null;
  } catch {
    return null;
  }
}

/** Where the CLI writes its logs under its home (`cli-*.log`, `acp-login-*.log`, `acp-server-*.log`). */
const AGY_LOG_DIR = ".gemini/antigravity-cli/log";
/** The line the CLI logs when it took `AGY_FILE_TOKEN_ENV` (1.5.16 on Linux, 1.5.18 on macOS and Windows). */
export const AGY_FILE_TOKEN_LOG = "Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set";
/** How much of each log's end is read for it. */
const LOG_TAIL = 512 * 1024;
const RECENT_LOG_TAIL = 256 * 1024;
const AGY_RECENT_WINDOW_MS = 10 * 60_000;

const FILE_TOKEN_LOG_NAME = /^(?:cli|acp-[a-z0-9-]+).*\.log$/;
const ACCOUNT_CONTINUE_URL =
  /https:\/\/accounts\.google\.com\/(?:v\d+\/)?signin\/(?:continue\?|[^\s<>"'`)\]}\\]*auth_success_gemini)[^\s<>"'`)\]}\\]*/giu;
const NETWORK_AUTH_LOG = /token validation failed due to network error|token may still be valid/i;
const PROMPT_MARKER = "Sending user message to conversation ";
const EXECUTOR_ERROR_IN_LOG = /\bagent executor error: [^\n]+|\bError \d{3}, Message: [^\n]+/gu;

function readLogTail(file: string, maxBytes: number): string {
  const st = lstatSync(file);
  if (!st.isFile() || st.size === 0) return "";
  const len = Math.min(st.size, maxBytes);
  const buf = Buffer.allocUnsafe(len);
  const fd = openSync(file, "r");
  try {
    const read = readSync(fd, buf, 0, len, st.size - len);
    return buf.subarray(0, read).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** Regular `.log` files written under `AGY_LOG_DIR` at or after `sinceMs`, newest first (bounded tails). */
export function agyRecentLogs(home: string, sinceMs: number, maxBytes = RECENT_LOG_TAIL): string[] {
  const dir = path.join(home, AGY_LOG_DIR);
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: { file: string; mtimeMs: number }[] = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith(".log")) continue;
    const file = path.join(dir, e.name);
    try {
      const st = lstatSync(file);
      if (st.isFile() && st.mtimeMs >= sinceMs) files.push({ file, mtimeMs: st.mtimeMs });
    } catch {
      // gone meanwhile
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const tails: string[] = [];
  for (const { file } of files) {
    try {
      const tail = readLogTail(file, maxBytes);
      if (tail) tails.push(tail);
    } catch {
      // gone or unreadable meanwhile
    }
  }
  return tails;
}

/**
 * The CLI said, in a log in the account's home (`cli*.log`, `acp-login*.log`, `acp-server*.log`), that it keeps its
 * sign-in in its file because it was told to: off Linux, a sign-in is trusted only with it (fail closed: no log, or no
 * such line, is no). Never through a link.
 */
export function agyTookFileToken(home: string): boolean {
  const dir = path.join(home, AGY_LOG_DIR);
  let names: Dirent[];
  try {
    names = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of names) {
    if (!e.isFile() || !FILE_TOKEN_LOG_NAME.test(e.name)) continue;
    try {
      if (readLogTail(path.join(dir, e.name), LOG_TAIL).includes(AGY_FILE_TOKEN_LOG)) return true;
    } catch {
      // gone meanwhile
    }
  }
  return false;
}

function googleAccountContinueUrl(text: string): string | null {
  const matches = text.match(ACCOUNT_CONTINUE_URL);
  if (!matches) return null;
  for (let i = matches.length - 1; i >= 0; i--) {
    const raw = matches[i]?.replace(/[.,;:]+$/, "");
    if (!raw) continue;
    try {
      const u = new URL(raw);
      if (u.protocol === "https:" && u.hostname.toLowerCase() === "accounts.google.com") return u.toString();
    } catch {
      // not a valid URL
    }
  }
  return null;
}

/**
 * Google's account verification or appeal URL from the turn's text, or (when the CLI omitted the link from its card)
 * from recent Antigravity logs under `home` (`VALIDATION_REQUIRED` / `Verify your account to continue`).
 */
export function agyVerificationLink(text: string, home?: string, sinceMs?: number): string | null {
  const fromText = googleAccountContinueUrl(text);
  if (fromText) return fromText;
  if (!home) return null;
  for (const log of agyRecentLogs(home, sinceMs ?? Date.now() - AGY_RECENT_WINDOW_MS)) {
    if (!/VALIDATION_REQUIRED|Verify your account to continue/iu.test(log)) continue;
    const unescaped = log
      .replace(/\\+u0026/gu, "&")
      .replace(/\\+u003d/gu, "=")
      .replace(/\\+\//gu, "/")
      .replace(/\\+"/gu, '"');
    const found = googleAccountContinueUrl(unescaped);
    if (found) return found;
  }
  return null;
}

/** Whether recent Antigravity logs show auth/token checks failed only because Google was unreachable. */
export function agyLogHasNetworkAuthError(home: string, sinceMs: number): boolean {
  return agyRecentLogs(home, sinceMs).some((log) => NETWORK_AUTH_LOG.test(log));
}

/** Last underlying executor or API error recorded for `sessionId` (or the latest turn) in recent Antigravity logs. */
export function agyLogExecutorError(home: string, sessionId: string | null, sinceMs: number): string | null {
  const logs = agyRecentLogs(home, sinceMs);
  if (sessionId) {
    const marker = `${PROMPT_MARKER}${sessionId}`;
    for (const log of logs) {
      const at = log.lastIndexOf(marker);
      if (at < 0) continue;
      const next = log.indexOf(PROMPT_MARKER, at + marker.length);
      const slice = log.slice(at, next < 0 ? undefined : next);
      const hit = slice.match(EXECUTOR_ERROR_IN_LOG)?.at(-1)?.trim();
      return hit ? hit.slice(0, 500) : null;
    }
  }
  for (const log of logs) {
    const lastPrompt = log.lastIndexOf(PROMPT_MARKER);
    const slice = lastPrompt >= 0 ? log.slice(lastPrompt) : log;
    const hit = slice.match(EXECUTOR_ERROR_IN_LOG)?.at(-1)?.trim();
    if (hit) return hit.slice(0, 500);
  }
  return null;
}

/** A Gemini sign-in as root hands it to a turn (`agy_auth`): the CLI's sign-in file, and its settings' part of it. */
export interface AgySignIn {
  auth: Record<string, unknown>;
  type: AgyAuth;
  /** An Enterprise seat's Google Cloud project, as the CLI saved it in its settings. */
  gcp?: Record<string, unknown>;
}

/** The sign-in `v` holds (a grant off root's frame); null when it holds none. */
export function agySignInFrom(v: unknown): AgySignIn | null {
  if (!isObject(v) || !isObject(v.auth) || !isAgyAuth(v.type) || (v.gcp !== undefined && !isObject(v.gcp))) return null;
  if (JSON.stringify(v.auth).length + JSON.stringify(v.gcp ?? {}).length > MAX_SIGN_IN_CHARS) return null;
  return { auth: v.auth, type: v.type, ...(v.type === "oauth-business" && v.gcp ? { gcp: v.gcp } : {}) };
}

/** The sign-in an account's home keeps; null when its CLI kept none in its file. Never through a link or a pipe. */
export function agySignInOf(home: string): AgySignIn | null {
  return agySignInFrom({
    auth: readSmallJson(path.join(home, AGY_SIGN_IN_FILE), MAX_SIGN_IN_CHARS),
    type: agyAuthOf(home) ?? "oauth-personal",
    gcp: readSettings(home).gcp,
  });
}

/**
 * Which Google account the home's sign-in is: the CLI writes it beside the tokens as `id_token_email` (Antigravity CLI
 * 1.5.x, read off a sign-in file 2026-12-08). Only that word is read, never a token; nothing when the file says none.
 * Without it every Gemini login looked like any other, and one account signed in again became "Gemini 2".
 */
export function agyIdentity(home: string): { email?: string } {
  const file = readSmallJson(path.join(home, AGY_SIGN_IN_FILE), MAX_SIGN_IN_CHARS);
  const email = isObject(file) ? file.id_token_email : undefined;
  return typeof email === "string" && email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email) ? { email } : {};
}

/** A copy of that sign-in in another home: its settings first, then its file. */
export function placeAgySignIn(home: string, signIn: AgySignIn) {
  writeAgySettings(home, signIn.type, signIn.gcp);
  writeIfChanged(path.join(home, AGY_SIGN_IN_FILE), JSON.stringify(signIn.auth));
}

/** Turns of this process on a copy, by home. */
const holding = new Map<string, number>();

/**
 * In an agent's worker: its copy of a sign-in root keeps, placed for a turn and gone once its last turn on it ends
 * (`release`), so the agent's user keeps no Google sign-in between turns. A worker killed mid-turn leaves its copy
 * until that agent's next worker starts (`dropAgySignIns`), even if the account is removed meanwhile.
 */
export function holdAgySignIn(home: string, signIn: AgySignIn): () => void {
  placeAgySignIn(home, signIn);
  holding.set(home, (holding.get(home) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (holding.get(home) ?? 1) - 1;
    if (left > 0) return void holding.set(home, left);
    holding.delete(home);
    try {
      rmSync(path.join(home, AGY_SIGN_IN_FILE), { force: true });
    } catch {
      // the turn's own shell may have put anything there, and the turn it ends already ended
    }
  };
}

/**
 * A worker starting, before any turn of its own: the copies `holdAgySignIn` left in the agent's folders for Gemini
 * accounts (`dir`, one folder per account) when its last worker was killed mid-turn go. One worker per agent runs at a
 * time, so none of them is in use.
 */
export function dropAgySignIns(dir: string) {
  let ids: string[] = [];
  try {
    ids = readdirSync(dir);
  } catch {
    // no Gemini account here yet
  }
  for (const id of ids) {
    try {
      rmSync(path.join(dir, id, AGY_SIGN_IN_FILE), { force: true });
    } catch {
      // not an account's folder: its own shell may have put anything there
    }
  }
}

/**
 * The account's own `XDG_RUNTIME_DIR`: with the computer user's, a D-Bus client finds its session bus at
 * `$XDG_RUNTIME_DIR/bus` even with no `DBUS_SESSION_BUS_ADDRESS`, and every account would share one keyring.
 */
export const agyRuntimeDir = (home: string) => path.join(home, ".run");

/**
 * What a turn could leave in the account's home that a later turn (another agent's, or Lodi's) would load as its
 * own, outside every tool and the chat guard: global rules, skills, agents, hooks, plugins and their lists, project
 * settings, the ADC switch, and the rules files `agy` reads beside `.gemini/config`. Removed before every turn; the
 * sandbox keeps a turn's commands out of the home anyway.
 */
export const AGY_PLANTED = [
  ".gemini/config/agents",
  ".gemini/config/skills",
  ".gemini/config/rules",
  ".gemini/config/plugins",
  ".gemini/config/projects",
  ".gemini/config/hooks.json",
  ".gemini/config/config.json",
  ".gemini/config/skills.json",
  ".gemini/config/rules.json",
  ".gemini/config/plugins.json",
  ".gemini/config/agents.json",
  ".gemini/config/GEMINI.md",
  ".gemini/config/AGENTS.md",
  ".gemini/GEMINI.md",
  ".gemini/AGENTS.md",
] as const;

/** The most tool names loaded up front: past it, the CLI loads them on demand as it would by itself. */
const AGY_EAGER_MAX = 300;

/**
 * `mcp_config.json` with our server alone: `agentes-runner mcp`, the run and its token from the env it inherits.
 * `tools`: the run's tools, loaded up front (`eager`, Antigravity CLI 1.5.10; a `*` isn't read): the CLI otherwise
 * loads an MCP server's tools on demand, through `call_mcp_tool` and a schema file per tool the model reads first.
 */
export function agyMcpConfig(command: string[] | undefined, tools: readonly string[] = []): string {
  const [bin, ...args] = command ?? [];
  const names = tools.filter((t) => /^[\w.-]{1,128}$/.test(t)).slice(0, AGY_EAGER_MAX);
  const server = {
    command: bin ?? "agentes-runner",
    args: [...args, "mcp"],
    timeoutSeconds: 360,
    ...(names.length ? { tools: Object.fromEntries(names.map((n) => [n, { eager: true }])) } : {}),
  };
  return `${JSON.stringify({ mcpServers: { [CODEX_MCP_SERVER]: server } }, null, 2)}\n`;
}

/** Lodi's agent: none of the CLI's tools, no commands, never a subagent; it answers through our server. */
export const agyChatAgent = (): string =>
  [
    "---",
    `name: ${AGY_CHAT_AGENT}`,
    "description: Answers the team in TALOS through the agentes tools only.",
    "tools: []",
    "mainAgent: true",
    "subagent: false",
    "commandExecutionPolicy: off",
    "---",
    "Use only the agentes tools. Never read or write files, run commands, browse or start other agents.",
    "",
  ].join("\n");

/** Clean extra agent definitions without deleting `agenteschat-chat/agent.md` out from under concurrent turns. */
function cleanAgyAgentsDir(dir: string) {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(dir);
  } catch {
    return;
  }
  if (!st.isDirectory()) {
    rmSync(dir, { recursive: true, force: true });
    return;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name);
    if (entry.name !== AGY_CHAT_AGENT) {
      rmSync(child, { recursive: true, force: true });
      continue;
    }
    try {
      if (!lstatSync(child).isDirectory()) {
        rmSync(child, { recursive: true, force: true });
        continue;
      }
      for (const inner of readdirSync(child, { withFileTypes: true })) {
        const innerPath = path.join(child, inner.name);
        if (inner.name !== "agent.md" || !lstatSync(innerPath).isFile()) {
          rmSync(innerPath, { recursive: true, force: true });
        }
      }
    } catch {
      // gone meanwhile
    }
  }
}

/**
 * Before a turn: what an earlier turn planted dropped (keeping `agenteschat-chat/agent.md` in place so concurrent
 * right-hand turns never lose it mid-start), then our settings, our server alone and Lodi's agent written (each only
 * when it differs). `profile`: a `work` turn's commands may leave the sandbox for the network (`AGY_NETWORK_COMMANDS`);
 * any other turn's never. `tools`: the run's, loaded up front (`agyMcpConfig`).
 */
export function prepareAgyHome(
  home: string,
  command: string[] | undefined,
  profile?: CommandProfile,
  tools?: readonly string[],
) {
  for (const rel of AGY_PLANTED) {
    const abs = path.join(home, rel);
    if (rel === ".gemini/config/agents") cleanAgyAgentsDir(abs);
    else rmSync(abs, { recursive: true, force: true });
  }
  writeAgySettings(home, undefined, undefined, profile);
  writeIfChanged(path.join(configDir(home), "mcp_config.json"), agyMcpConfig(command, tools));
  writeIfChanged(path.join(configDir(home), "agents", AGY_CHAT_AGENT, "agent.md"), agyChatAgent());
}
