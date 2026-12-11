import type { EventEmitter } from "node:events";
import { accessSync, constants, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import {
  CLI_MCP_DIFF_GROUPS,
  CLI_MCP_ENGINES,
  CLI_MCP_LIMITS,
  type CliMcpAddInput,
  type CliMcpDiffField,
  type CliMcpDiffGroup,
  type CliMcpDivergence,
  type CliMcpEngine,
  type CliMcpEngineConfigSummary,
  type CliMcpEngineSnapshot,
  type CliMcpRemoveInput,
  type CliMcpServer,
  type CliMcpSnapshot,
  type CliMcpStatus,
  type CliMcpSyncInput,
  type CliMcpTransport,
  type CliMcpWriteResult,
  LOCAL_MCP_VAR,
  localMcpNameOk,
  parseCliMcpSnapshot,
} from "@talos/adapters/machine-protocol";
import type { AcpMcpServer } from "./brain-opencode";
import { RunnerError } from "./errors";
import { cliSpawn } from "./executors";
import { CODEX_MCP_SERVER } from "./mcp";
import { spawn } from "./spawn";

/**
 * The coding CLIs' own MCP servers on this computer (docs/adr/doug-0152-cli-mcps.md): what Claude Code, Codex and
 * OpenCode load, read from their files and their own `mcp list`, written into their user files from the apps, and the
 * switches a workspace turn gets. Nothing secret leaves here: a server's `env` and `headers` values are never put in a
 * snapshot, a URL keeps only its origin and path, and token-like arguments and error words are masked.
 */

/** Our own bridge's names: never listed, added or removed here. */
const OWN_SERVERS = new Set(["agentes", CODEX_MCP_SERVER]);
/** The largest config file read (`.claude.json` also holds the CLI's projects). */
const CONFIG_MAX_BYTES = 4 * 1024 * 1024;
const LIST_TIMEOUT_MS = 25_000;
const PROBE_TIMEOUT_MS = 5_000;
const MASK = "•••";
export const CLAUDE_AI_MANAGE_URL = "https://claude.ai/customize/connectors";

/** What this module touches, injected by the tests (never a person's real files). */
export interface CliMcpDeps {
  homedir: string;
  platform: NodeJS.Platform | string;
  env: Record<string, string | undefined>;
  /** A file's text, or null (missing, too big, unreadable). */
  readFile(file: string): string | null;
  /** Written whole to a temporary file (mode 600) and renamed over `file`. */
  writeFileAtomic(file: string, text: string): void;
  /** Runs a program (no shell): its exit code (null: killed or never started) and output. */
  exec(
    command: string,
    args: string[],
    opts: { cwd: string; env: Record<string, string | undefined>; timeoutMs: number },
  ): Promise<{ code: number | null; stdout: string; stderr: string }>;
  /** Whether a program is on the PATH. */
  which(command: string): boolean;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now(): Date;
  /** The runner's home: the last checked snapshot is kept there (`cli-mcp-cache.json`). */
  runnerHome?: string;
}

// ── Redaction ────────────────────────────────────────────────────────────────

const SECRET_WORD = /(token|secret|key|password|passwd|pwd|auth|bearer|credential|session|cookie|signature)/i;
const TOKENISH =
  /^(?:sk-|sk_|pk_|rk_|ghp_|gho_|ghs_|ghu_|github_pat_|glpat-|xox[abprs]-|AKIA|AIza|ya29\.|eyJ|lin_api_|ntn_|secret_)\S*$|^[A-Za-z0-9_\-+/=.]{32,}$/;
const LONG_RANDOM = /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_-]{24,}$/;

const stripAnsi = (s: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the CLI's colors
  s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "");

/** A server's address as people may see it: origin and path, no userinfo, query or fragment, random-looking parts masked. */
export function sanitizeTargetUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  const path = url.pathname
    .split("/")
    .map((part) => {
      const decoded = (() => {
        try {
          return decodeURIComponent(part);
        } catch {
          return part;
        }
      })();
      return TOKENISH.test(decoded) || LONG_RANDOM.test(decoded) ? MASK : part;
    })
    .join("/");
  return `${url.protocol}//${url.host}${path === "/" ? "/" : path}`.slice(0, CLI_MCP_LIMITS.target);
}

/** A flag whose next argument is a request header (`mcp-remote --header "Authorization: Bearer …"`). */
const HEADER_FLAG = /^(?:-H|--header|--headers|--http-header)$/i;
/** `Name: value` as one argument: the name kept, the value masked. */
const HEADER_ARG = /^([A-Za-z0-9-]+)\s*:\s*\S/;
/** An auth scheme and its credential inside one argument (`Bearer abc`, `Basic dXNl…`). */
const AUTH_SCHEME = /\b(bearer|basic|token)\s+\S+/gi;

/** One argument as people may see it: a URL cleaned, a token, a header's or a secret flag's value masked. */
function sanitizeArg(arg: string, previous: string | undefined): string {
  if (previous && /^-{1,2}[\w-]+$/.test(previous) && SECRET_WORD.test(previous)) return MASK;
  if (previous && /^(bearer|basic)$/i.test(previous)) return MASK;
  const header = HEADER_ARG.exec(arg);
  if (
    header?.[1] &&
    !/^https?:/i.test(arg) &&
    ((previous && HEADER_FLAG.test(previous)) || SECRET_WORD.test(header[1]))
  )
    return `${header[1]}: ${MASK}`;
  const headerFlag = /^(--header|--http-header)=([A-Za-z0-9-]+)\s*:/i.exec(arg);
  if (headerFlag?.[1] && headerFlag[2]) return `${headerFlag[1]}=${headerFlag[2]}: ${MASK}`;
  const flag = /^(-{1,2}[\w-]+)=(.*)$/.exec(arg);
  if (flag?.[1] && SECRET_WORD.test(flag[1])) return `${flag[1]}=${MASK}`;
  const assign = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(arg);
  if (assign?.[1] && SECRET_WORD.test(assign[1])) return `${assign[1]}=${MASK}`;
  if (/^https?:\/\//i.test(arg)) return sanitizeTargetUrl(arg) || MASK;
  if (TOKENISH.test(arg) || LONG_RANDOM.test(arg)) return MASK;
  return arg.replace(AUTH_SCHEME, (_m, scheme: string) => `${scheme} ${MASK}`);
}

/** A stdio server's command line as people may see it (`npx -y @acme/mcp --token •••`). */
export function sanitizeStdioTarget(command: string, args: readonly string[] = []): string {
  const words = [command, ...args].filter((w) => typeof w === "string" && w !== "");
  const out = words.map((w, i) => (i === 0 ? w : sanitizeArg(w, words[i - 1])));
  return out
    .map((w) => (/\s/.test(w) ? JSON.stringify(w) : w))
    .join(" ")
    .slice(0, CLI_MCP_LIMITS.target);
}

/** A failure's words with no token, header value or address query in them, on one line. */
export function sanitizeError(raw: string): string {
  return (
    stripAnsi(raw)
      // `Authorization: Bearer abc`, `"access_token": "abc"`, `api_key=abc`: the value after the scheme masked.
      .replace(
        /(authorization|bearer|token|api[-_]?key|secret|password)(["']?\s*[:=]\s*|\s+)((?:bearer|basic|token)\s+)?("[^"]*"|'[^']*'|[^\s,;}]+)/gi,
        (_m, key: string, sep: string, scheme: string | undefined) => `${key}${sep}${scheme ?? ""}${MASK}`,
      )
      .replace(/https?:\/\/[^\s"'<>)]+/gi, (u) => sanitizeTargetUrl(u) || MASK)
      .split(/\s+/)
      .map((w) => {
        const bare = w.replace(/[.,;:)"'}\]]+$/, "").replace(/^["'([{]+/, "");
        return (TOKENISH.test(bare) || LONG_RANDOM.test(bare)) && !w.includes("/") && !w.includes(MASK) ? MASK : w;
      })
      .join(" ")
      .trim()
      .slice(0, CLI_MCP_LIMITS.error)
  );
}

// ── Config files ─────────────────────────────────────────────────────────────

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Comments and trailing commas out of a JSONC text, strings (an `https://` inside one) left alone. */
export function stripJsonComments(text: string): string {
  let out = "";
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const c = text[i] as string;
    if (inString) {
      out += c;
      if (c === "\\") {
        out += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (c === '"') inString = false;
      i++;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return withoutTrailingCommas(out);
}

/** `[1, 2,]` and `{"a": 1,}` read as JSON: a comma before a closing bracket dropped, never one inside a string. */
function withoutTrailingCommas(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (inString) {
      out += c;
      if (c === "\\") {
        out += text[i + 1] ?? "";
        i++;
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j] as string)) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += c;
  }
  return out;
}

function readJsonFile(deps: CliMcpDeps, file: string, jsonc = false): Json | null {
  const text = deps.readFile(file);
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(jsonc ? stripJsonComments(text) : text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const shown = (deps: CliMcpDeps, file: string) =>
  file.startsWith(`${deps.homedir}/`) || file.startsWith(`${deps.homedir}\\`)
    ? `~${file.slice(deps.homedir.length).replace(/\\/g, "/")}`
    : file;

export const claudeConfigFile = (deps: CliMcpDeps) => join(deps.env.CLAUDE_CONFIG_DIR || deps.homedir, ".claude.json");
export const codexConfigFile = (deps: CliMcpDeps) =>
  join(deps.env.CODEX_HOME || join(deps.homedir, ".codex"), "config.toml");
export const opencodeConfigDir = (deps: Pick<CliMcpDeps, "env" | "homedir">) =>
  join(deps.env.XDG_CONFIG_HOME || join(deps.homedir, ".config"), "opencode");
/** OpenCode's global file: `opencode.json`, or `opencode.jsonc` when only that one is there. */
export function opencodeConfigFile(deps: CliMcpDeps): string {
  const dir = opencodeConfigDir(deps);
  const json = join(dir, "opencode.json");
  const jsonc = join(dir, "opencode.jsonc");
  return deps.readFile(json) === null && deps.readFile(jsonc) !== null ? jsonc : json;
}

/** A server as a CLI's file keeps it, read into one shape. */
interface ServerDef {
  transport: CliMcpTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  bearerTokenEnvVar?: string;
  envHttpHeaders?: Record<string, string>;
  enabled?: boolean;
}

const stringMap = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!isRecord(v)) return out;
  for (const [k, val] of Object.entries(v)) if (typeof val === "string") out[k] = val;
  return out;
};

function claudeDef(v: unknown): ServerDef | null {
  if (!isRecord(v)) return null;
  const type = v.type;
  const url = typeof v.url === "string" ? v.url : undefined;
  const command = typeof v.command === "string" ? v.command : undefined;
  if (!url && !command) return null;
  const transport: CliMcpTransport = type === "sse" ? "sse" : type === "http" || (url && !command) ? "http" : "stdio";
  return {
    transport,
    ...(command ? { command, args: strings(v.args) } : {}),
    ...(url ? { url } : {}),
    env: stringMap(v.env),
    headers: stringMap(v.headers),
  };
}

const serverTarget = (def: ServerDef) =>
  def.transport === "stdio" ? sanitizeStdioTarget(def.command ?? "", def.args ?? []) : sanitizeTargetUrl(def.url ?? "");

const nameOk = (name: string) => localMcpNameOk(name) && !OWN_SERVERS.has(name);

function serversOf(v: unknown, read: (def: unknown) => ServerDef | null): Map<string, ServerDef> {
  const out = new Map<string, ServerDef>();
  if (!isRecord(v)) return out;
  for (const [name, raw] of Object.entries(v)) {
    if (!nameOk(name)) continue;
    const def = read(raw);
    if (def) out.set(name, def);
    if (out.size >= CLI_MCP_LIMITS.servers) break;
  }
  return out;
}

// ── Claude Code ──────────────────────────────────────────────────────────────

/** Claude Code's status words → ours. */
function claudeStatus(words: string): { status: CliMcpStatus; error?: string } {
  const w = stripAnsi(words)
    .trim()
    .replace(/^[^\w\s]\s*/, "");
  if (/^connected\b/i.test(w)) return { status: "connected" };
  if (/^(needs auth|authentication required|needs authentication)/i.test(w)) return { status: "needs_auth" };
  if (/^(failed|error)/i.test(w)) {
    const error = sanitizeError(w);
    return { status: "failed", ...(error ? { error } : {}) };
  }
  if (/disabled/i.test(w)) return { status: "disabled" };
  if (/not checked|pending|connecting|checking/i.test(w)) return { status: "unchecked" };
  return { status: "unchecked" };
}

/** Where a `claude mcp list` line's state begins: ` - `, a mark maybe (`✔`, `✘`, `⏸`, `!`…), then a state word. */
const CLAUDE_STATE_AT =
  / - (?=(?:[^\w\s]\s*)?(?:connected|needs auth|needs authentication|authentication required|failed|error|disabled|not checked|pending|connecting|checking)\b)/i;

/**
 * `claude mcp list`'s lines:`claude.ai Linear: https://… - ✓ Connected`, `plugin:github:github: https://… (HTTP) - !
 * Needs authentication`, `name: npx -y pkg - ✗ Failed to connect`. `projectNames`: the `.mcp.json` servers, so a row
 * says where it comes from.
 */
export function parseClaudeMcpList(stdout: string, projectNames: ReadonlySet<string> = new Set()): CliMcpServer[] {
  const out: CliMcpServer[] = [];
  const seen = new Set<string>();
  for (const raw of stripAnsi(stdout).split(/\r?\n/)) {
    const line = raw.trim();
    const colon = line.indexOf(": ");
    if (colon <= 0) continue;
    // The state starts at the first ` - ` before a state word: a failure's own words may hold ` - ` too.
    const said = CLAUDE_STATE_AT.exec(line.slice(colon + 2));
    if (!said) continue;
    const dash = colon + 2 + said.index;
    const label = line.slice(0, colon).trim();
    let target = line.slice(colon + 2, dash).trim();
    const { status, error } = claudeStatus(line.slice(dash + 3));
    let transport: CliMcpTransport = "stdio";
    const tagged = /\s+\((HTTP|SSE|STDIO)\)$/i.exec(target);
    if (tagged?.[1]) {
      transport = tagged[1].toLowerCase() === "sse" ? "sse" : tagged[1].toLowerCase() === "http" ? "http" : "stdio";
      target = target.slice(0, tagged.index).trim();
    } else if (/^https?:\/\//i.test(target)) transport = "http";
    const shownTarget =
      transport === "stdio"
        ? sanitizeStdioTarget(target.split(/\s+/)[0] ?? "", target.split(/\s+/).slice(1))
        : sanitizeTargetUrl(target);
    let server: CliMcpServer;
    if (label.startsWith("claude.ai ")) {
      const name = label.slice("claude.ai ".length).trim();
      if (!name) continue;
      server = {
        id: `claude.ai ${name}`,
        name,
        source: "claude_ai",
        transport,
        target: shownTarget,
        status,
        manageUrl: CLAUDE_AI_MANAGE_URL,
      };
    } else if (label.startsWith("plugin:")) {
      const [, plugin = "", name = ""] = label.split(":");
      if (!plugin || !name) continue;
      server = {
        id: `plugin:${plugin}:${name}`,
        name,
        plugin,
        source: "plugin",
        transport,
        target: shownTarget,
        status,
        ...(status === "needs_auth" ? { authCommand: `claude mcp login plugin:${plugin}:${name}` } : {}),
      };
    } else {
      if (!nameOk(label)) continue;
      const source = projectNames.has(label) ? "project" : "user";
      server = {
        id: label,
        name: label,
        source,
        transport,
        target: shownTarget,
        status,
        ...(status === "needs_auth" ? { authCommand: `claude mcp login ${label}` } : {}),
        ...(source === "user" ? { removable: true } : {}),
      };
    }
    if (error) server.error = error;
    if (seen.has(server.id)) continue;
    seen.add(server.id);
    out.push(server);
    if (out.length >= CLI_MCP_LIMITS.servers) break;
  }
  return out;
}

/** The folder `claude mcp list` runs in: the project, else one the person trusted, else home. */
function claudeCwd(deps: CliMcpDeps, config: Json | null, projectDir?: string): string {
  if (projectDir) return projectDir;
  const projects = isRecord(config?.projects) ? config.projects : {};
  if (isRecord(projects[deps.homedir])) return deps.homedir;
  for (const [dir, p] of Object.entries(projects)) {
    if (isRecord(p) && p.hasTrustDialogAccepted === true) {
      try {
        if (statSync(dir).isDirectory()) return dir;
      } catch {}
    }
  }
  return deps.homedir;
}

function staticClaude(
  deps: CliMcpDeps,
  config: Json | null,
  cwd: string,
): { user: Map<string, ServerDef>; project: Map<string, ServerDef> } {
  const user = serversOf(config?.mcpServers, claudeDef);
  const projectFile = readJsonFile(deps, join(cwd, ".mcp.json"));
  const project = serversOf(projectFile?.mcpServers, claudeDef);
  return { user, project };
}

export async function inspectClaudeMcps(
  deps: CliMcpDeps,
  opts: { check?: boolean; projectDir?: string; cached?: CliMcpEngineSnapshot } = {},
): Promise<CliMcpEngineSnapshot> {
  const file = claudeConfigFile(deps);
  const config = readJsonFile(deps, file);
  const installed = deps.which("claude");
  const cwd = claudeCwd(deps, config, opts.projectDir);
  const { user, project } = staticClaude(deps, config, cwd);
  const staticRows = (): CliMcpServer[] => [
    ...[...user].map(
      ([name, def]): CliMcpServer => ({
        id: name,
        name,
        source: "user",
        transport: def.transport,
        target: serverTarget(def),
        status: "unchecked",
        removable: true,
      }),
    ),
    ...[...project]
      .filter(([name]) => !user.has(name))
      .map(
        ([name, def]): CliMcpServer => ({
          id: name,
          name,
          source: "project",
          transport: def.transport,
          target: serverTarget(def),
          status: "unchecked",
        }),
      ),
  ];
  const base = { engine: "claude" as const, installed, configPath: shown(deps, file) };
  if (opts.check && installed) {
    const run = await deps
      .exec("claude", ["mcp", "list"], {
        cwd,
        env: { ...deps.env, TERM: "dumb", NO_COLOR: "1" },
        timeoutMs: LIST_TIMEOUT_MS,
      })
      .catch(() => null);
    if (run && run.code === 0) {
      const listed = parseClaudeMcpList(run.stdout, new Set(project.keys()));
      const ids = new Set(listed.map((s) => s.id));
      const rest = staticRows().filter((s) => !ids.has(s.id));
      return {
        ...base,
        servers: [...listed, ...rest].slice(0, CLI_MCP_LIMITS.servers),
        checkedAt: deps.now().toISOString(),
      };
    }
  }
  // Without a check: the files now, the states and the account's and plugins' servers from the last check.
  const rows = withCached(staticRows(), opts.cached);
  const kept = (opts.cached?.servers ?? []).filter((s) => s.source === "claude_ai" || s.source === "plugin");
  return {
    ...base,
    servers: [...kept, ...rows].slice(0, CLI_MCP_LIMITS.servers),
    ...(opts.cached?.checkedAt ? { checkedAt: opts.cached.checkedAt } : {}),
  };
}

/** The last checked state of each server still in the files. */
function withCached(rows: CliMcpServer[], cached?: CliMcpEngineSnapshot): CliMcpServer[] {
  if (!cached) return rows;
  const byId = new Map(cached.servers.map((s) => [s.id, s]));
  return rows.map((row) => {
    if (row.status === "disabled") return row;
    const was = byId.get(row.id);
    if (!was) return row;
    return {
      ...row,
      status: was.status,
      ...(was.error ? { error: was.error } : {}),
      ...(was.authCommand ? { authCommand: was.authCommand } : {}),
    };
  });
}

// ── Codex ────────────────────────────────────────────────────────────────────

/** `[a.b."c-d"]` → `["a", "b", "c-d"]`; null for a line that isn't a table header. */
export function tomlHeaderPath(line: string): string[] | null {
  const m = /^\s*\[\s*([^[\]]+?)\s*\]\s*(#.*)?$/.exec(line);
  if (!m?.[1] || line.trim().startsWith("[[")) return null;
  const out: string[] = [];
  const text = m[1];
  let i = 0;
  while (i < text.length) {
    while (text[i] === " " || text[i] === "\t") i++;
    if (text[i] === '"' || text[i] === "'") {
      const q = text[i];
      let j = i + 1;
      let key = "";
      while (j < text.length && text[j] !== q) {
        if (q === '"' && text[j] === "\\" && j + 1 < text.length) {
          key += text[j + 1];
          j += 2;
          continue;
        }
        key += text[j];
        j++;
      }
      out.push(key);
      i = j + 1;
    } else {
      let j = i;
      while (j < text.length && text[j] !== "." && text[j] !== " ") j++;
      out.push(text.slice(i, j));
      i = j;
    }
    while (text[i] === " " || text[i] === "\t") i++;
    if (text[i] === ".") i++;
  }
  return out.length ? out : null;
}

/** One TOML value of the kinds Codex's servers use: a string, a boolean, a number or an array of strings. */
function tomlValue(raw: string): unknown {
  const v = raw.trim().replace(/\s+#.*$/, "");
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'")) return v.slice(1, v.lastIndexOf("'"));
  if (v.startsWith("{")) {
    // An inline table of strings (`env = { A = "1" }`).
    const table: Record<string, string> = {};
    const re = /("[^"]+"|'[^']+'|[A-Za-z0-9_-]+)\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/g;
    for (let m = re.exec(v); m; m = re.exec(v)) {
      const value = tomlValue(m[2] ?? "");
      if (m[1] && typeof value === "string") table[m[1].replace(/^["']|["']$/g, "")] = value;
    }
    return table;
  }
  if (v.startsWith("[")) {
    const items: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
    for (let m = re.exec(v); m; m = re.exec(v)) {
      try {
        items.push(m[1] !== undefined ? (JSON.parse(`"${m[1]}"`) as string) : (m[2] ?? ""));
      } catch {
        items.push(m[1] ?? "");
      }
    }
    return items;
  }
  return v;
}

/** Whether a `key = [` line's array is closed on it (brackets inside strings not counted). */
function arrayClosed(line: string): boolean {
  let depth = 0;
  let quote: string | null = null;
  const start = line.indexOf("=");
  for (let i = start + 1; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "#") break;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return true;
  }
  return false;
}

/** `[mcp_servers.<name>]` tables of Codex's `config.toml` (its `env` and `http_headers` sub-tables too). */
export function parseCodexConfigToml(text: string): Map<string, ServerDef> {
  const tables = new Map<string, Json>();
  let current: { name: string; sub?: string } | null = null;
  const lines = text.split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    let line = lines[n] as string;
    // An array over several lines (`args = [` … `]`) read as one.
    if (/^\s*[^=[#]+=\s*\[/.test(line) && !arrayClosed(line)) {
      while (n + 1 < lines.length && !arrayClosed(line)) line += ` ${(lines[++n] as string).replace(/\s+#.*$/, "")}`;
    }
    const header = tomlHeaderPath(line);
    if (header) {
      current =
        header[0] === "mcp_servers" && header[1] ? { name: header[1], ...(header[2] ? { sub: header[2] } : {}) } : null;
      if (current && !tables.has(current.name)) tables.set(current.name, {});
      continue;
    }
    if (!current) continue;
    const kv = /^\s*("[^"]+"|'[^']+'|[A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv?.[1] || kv[2] === undefined) continue;
    const key = kv[1].replace(/^["']|["']$/g, "");
    const table = tables.get(current.name) as Json;
    if (current.sub) {
      const sub = isRecord(table[current.sub]) ? (table[current.sub] as Json) : {};
      sub[key] = tomlValue(kv[2]);
      table[current.sub] = sub;
    } else table[key] = tomlValue(kv[2]);
  }
  const out = new Map<string, ServerDef>();
  for (const [name, t] of tables) {
    if (!nameOk(name)) continue;
    const url = typeof t.url === "string" ? t.url : undefined;
    const command = typeof t.command === "string" ? t.command : undefined;
    if (!url && !command) continue;
    const bearerTokenEnvVar = typeof t.bearer_token_env_var === "string" ? t.bearer_token_env_var.trim() : undefined;
    const envHttpHeaders = stringMap(t.env_http_headers);
    out.set(name, {
      transport: url ? "http" : "stdio",
      ...(command ? { command, args: strings(t.args) } : {}),
      ...(url ? { url } : {}),
      env: stringMap(t.env),
      headers: stringMap(t.http_headers),
      ...(bearerTokenEnvVar ? { bearerTokenEnvVar } : {}),
      ...(Object.keys(envHttpHeaders).length ? { envHttpHeaders } : {}),
      ...(t.enabled === false ? { enabled: false } : {}),
    });
    if (out.size >= CLI_MCP_LIMITS.servers) break;
  }
  return out;
}

/** `codex mcp list --json`'s rows (stdout only: stderr carries Codex's warnings). */
function parseCodexList(stdout: string): { name: string; def: ServerDef; auth?: string; bearerEnv?: string }[] | null {
  const start = stdout.indexOf("[");
  if (start < 0) return null;
  let rows: unknown;
  try {
    rows = JSON.parse(stdout.slice(start));
  } catch {
    return null;
  }
  if (!Array.isArray(rows)) return null;
  const out: { name: string; def: ServerDef; auth?: string; bearerEnv?: string }[] = [];
  for (const r of rows) {
    if (!isRecord(r) || typeof r.name !== "string" || !nameOk(r.name)) continue;
    const t = isRecord(r.transport) ? r.transport : {};
    const http = t.type === "streamable_http" || t.type === "http" || typeof t.url === "string";
    const def: ServerDef = http
      ? { transport: "http", url: typeof t.url === "string" ? t.url : "", headers: stringMap(t.http_headers) }
      : {
          transport: "stdio",
          command: typeof t.command === "string" ? t.command : "",
          args: strings(t.args),
          env: stringMap(t.env),
        };
    if (r.enabled === false) def.enabled = false;
    out.push({
      name: r.name,
      def,
      ...(typeof r.auth_status === "string" ? { auth: r.auth_status } : {}),
      ...(typeof t.bearer_token_env_var === "string" ? { bearerEnv: t.bearer_token_env_var } : {}),
    });
    if (out.length >= CLI_MCP_LIMITS.servers) break;
  }
  return out;
}

/** An HTTP server tried for 5 s: 401/403 asks to sign in, 2xx/400/405/406 answers, anything else fails. */
export async function probeHttp(
  deps: CliMcpDeps,
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: CliMcpStatus; error?: string }> {
  try {
    const res = await deps.fetch(url, {
      method: "GET",
      headers: { accept: "application/json, text/event-stream", ...headers },
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    await res.body?.cancel().catch(() => {});
    if (res.status === 401 || res.status === 403) return { status: "needs_auth" };
    if ((res.status >= 200 && res.status < 300) || [400, 405, 406].includes(res.status)) return { status: "connected" };
    return { status: "failed", error: `HTTP ${res.status}` };
  } catch (err) {
    const error = sanitizeError(err instanceof Error ? err.message : String(err)) || "unreachable";
    return { status: "failed", error };
  }
}

/** A stdio server's program can start here (found on the PATH, or a path that is there). */
function stdioCheck(deps: CliMcpDeps, command: string): { status: CliMcpStatus; error?: string } {
  return command && deps.which(command)
    ? { status: "connected" }
    : { status: "failed", error: `${sanitizeStdioTarget(command)}: command not found`.slice(0, CLI_MCP_LIMITS.error) };
}

async function checkDef(
  deps: CliMcpDeps,
  def: ServerDef,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: CliMcpStatus; error?: string }> {
  if (def.transport === "stdio") return stdioCheck(deps, def.command ?? "");
  return probeHttp(deps, def.url ?? "", { ...(def.headers ?? {}), ...extraHeaders });
}

export async function inspectCodexMcps(
  deps: CliMcpDeps,
  opts: { check?: boolean; cached?: CliMcpEngineSnapshot } = {},
): Promise<CliMcpEngineSnapshot> {
  const file = codexConfigFile(deps);
  const installed = deps.which("codex");
  const fromFile = parseCodexConfigToml(deps.readFile(file) ?? "");
  let rows: { name: string; def: ServerDef; auth?: string; bearerEnv?: string }[] = [...fromFile].map(
    ([name, def]) => ({
      name,
      def,
    }),
  );
  if (opts.check && installed) {
    const run = await deps
      .exec("codex", ["mcp", "list", "--json"], {
        cwd: deps.homedir,
        env: { ...deps.env, NO_COLOR: "1" },
        timeoutMs: LIST_TIMEOUT_MS,
      })
      .catch(() => null);
    const listed = run && run.code === 0 ? parseCodexList(run.stdout) : null;
    if (listed) rows = listed;
  }
  const servers: CliMcpServer[] = [];
  for (const { name, def, auth, bearerEnv } of rows) {
    const base: CliMcpServer = {
      id: name,
      name,
      source: "user",
      transport: def.transport,
      target: serverTarget(def),
      status: "unchecked",
      removable: true,
      ...(def.transport !== "stdio" ? { authCommand: `codex mcp login ${name}` } : {}),
    };
    if (def.enabled === false) servers.push({ ...base, status: "disabled" });
    else if (auth === "not_logged_in") servers.push({ ...base, status: "needs_auth" });
    else if (opts.check) {
      const token = bearerEnv ? deps.env[bearerEnv] : undefined;
      const r = await checkDef(deps, def, token ? { authorization: `Bearer ${token}` } : {});
      servers.push({ ...base, status: r.status, ...(r.error ? { error: r.error } : {}) });
    } else servers.push(base);
  }
  const checked = opts.check ? servers : withCached(servers, opts.cached);
  // The login command only where it can help: a remote server that asks for it.
  const out = checked.map((s) => (s.status === "needs_auth" || s.transport === "stdio" ? s : withoutAuth(s)));
  return {
    engine: "codex",
    installed,
    configPath: shown(deps, file),
    servers: out,
    ...(opts.check
      ? { checkedAt: deps.now().toISOString() }
      : opts.cached?.checkedAt
        ? { checkedAt: opts.cached.checkedAt }
        : {}),
  };
}

const withoutAuth = ({ authCommand: _a, ...rest }: CliMcpServer): CliMcpServer => rest;

// ── OpenCode ─────────────────────────────────────────────────────────────────

/** Off in OpenCode's own file: `enabled: false` (OpenCode 1) or `disabled: true` (OpenCode 2, which drops `enabled`). */
const opencodeOff = (v: Json) => v.enabled === false || v.disabled === true;

function opencodeDef(v: unknown): ServerDef | null {
  if (!isRecord(v)) return null;
  if (v.type === "local" || (Array.isArray(v.command) && v.type !== "remote")) {
    const [command = "", ...args] = strings(v.command);
    if (!command) return null;
    return {
      transport: "stdio",
      command,
      args,
      env: stringMap(v.environment),
      ...(opencodeOff(v) ? { enabled: false } : {}),
    };
  }
  if (v.type === "remote" || typeof v.url === "string") {
    if (typeof v.url !== "string") return null;
    return {
      transport: "http",
      url: v.url,
      headers: stringMap(v.headers),
      ...(opencodeOff(v) ? { enabled: false } : {}),
    };
  }
  return null;
}

/** A `servers` entry that holds server definitions (OpenCode 2's container), not a server of that name. */
const isServersContainer = (v: unknown) =>
  isRecord(v) && !("type" in v) && !("command" in v) && !("url" in v) && Object.values(v).some(isRecord);

/** OpenCode's servers: `mcp.servers.<name>` (OpenCode 2) and `mcp.<name>` (OpenCode 1), the first winning. */
export function opencodeServersOf(config: Json | null): Map<string, ServerDef> {
  const mcp = isRecord(config?.mcp) ? config.mcp : {};
  const out = new Map<string, ServerDef>();
  if (isServersContainer(mcp.servers)) for (const [k, v] of serversOf(mcp.servers, opencodeDef)) out.set(k, v);
  const v1 = Object.fromEntries(Object.entries(mcp).filter(([k, v]) => !(k === "servers" && isServersContainer(v))));
  for (const [k, v] of serversOf(v1, opencodeDef)) if (!out.has(k)) out.set(k, v);
  return out;
}

function readOpencodeConfig(deps: CliMcpDeps, file: string): Json | null {
  return readJsonFile(deps, file, true);
}

export async function inspectOpencodeMcps(
  deps: CliMcpDeps,
  opts: { check?: boolean; projectDir?: string; cached?: CliMcpEngineSnapshot } = {},
): Promise<CliMcpEngineSnapshot> {
  const file = opencodeConfigFile(deps);
  const installed = deps.which("opencode");
  const user = opencodeServersOf(readOpencodeConfig(deps, file));
  const project = opts.projectDir
    ? opencodeServersOf(readOpencodeConfig(deps, join(opts.projectDir, "opencode.json")))
    : new Map<string, ServerDef>();
  const entries: [string, ServerDef, "user" | "project"][] = [
    ...[...user].map(([n, d]): [string, ServerDef, "user"] => [n, d, "user"]),
    ...[...project].filter(([n]) => !user.has(n)).map(([n, d]): [string, ServerDef, "project"] => [n, d, "project"]),
  ];
  // What OpenCode itself says, when it lists rows (`opencode mcp list`): a word per known name.
  let said = new Map<string, { status: CliMcpStatus; error?: string }>();
  if (opts.check && installed && entries.length > 0) {
    // OpenCode 2's `mcp list` asks its background service (and starts it) unless told `--standalone`.
    const major = await opencodeMajor(deps);
    const run = await deps
      .exec("opencode", ["mcp", "list", ...(major !== null && major >= 2 ? ["--standalone"] : [])], {
        cwd: opts.projectDir ?? deps.homedir,
        env: { ...deps.env, NO_COLOR: "1" },
        timeoutMs: LIST_TIMEOUT_MS,
      })
      .catch(() => null);
    if (run && run.code === 0)
      said = parseOpencodeList(
        run.stdout,
        entries.map(([n]) => n),
      );
  }
  const servers: CliMcpServer[] = [];
  for (const [name, def, source] of entries) {
    const base: CliMcpServer = {
      id: name,
      name,
      source,
      transport: def.transport,
      target: serverTarget(def),
      status: "unchecked",
      ...(source === "user" ? { removable: true } : {}),
    };
    if (def.enabled === false) {
      servers.push({ ...base, status: "disabled" });
      continue;
    }
    if (!opts.check) {
      servers.push(base);
      continue;
    }
    const r = said.get(name) ?? (await checkDef(deps, def));
    servers.push({
      ...base,
      status: r.status,
      ...(r.error ? { error: r.error } : {}),
      ...(r.status === "needs_auth" && def.transport !== "stdio" ? { authCommand: `opencode mcp auth ${name}` } : {}),
    });
  }
  return {
    engine: "opencode",
    installed,
    configPath: shown(deps, file),
    servers: opts.check ? servers : withCached(servers, opts.cached),
    ...(opts.check
      ? { checkedAt: deps.now().toISOString() }
      : opts.cached?.checkedAt
        ? { checkedAt: opts.cached.checkedAt }
        : {}),
  };
}

/** `opencode mcp list`'s rows: a known name and a state word on one line. */
export function parseOpencodeList(
  stdout: string,
  names: string[],
): Map<string, { status: CliMcpStatus; error?: string }> {
  const out = new Map<string, { status: CliMcpStatus; error?: string }>();
  for (const raw of stripAnsi(stdout).split(/\r?\n/)) {
    const line = raw.trim();
    const name = names.find((n) =>
      new RegExp(`(^|[\\s●○✓✗•])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|:|$)`).test(line),
    );
    if (!name || out.has(name)) continue;
    if (/needs[ _]auth|unauthori[sz]ed|needs_client_registration/i.test(line)) out.set(name, { status: "needs_auth" });
    else if (/disabled/i.test(line)) out.set(name, { status: "disabled" });
    else if (/failed|error/i.test(line)) {
      const error = sanitizeError(line.slice(line.indexOf(name) + name.length).replace(/^[\s:–-]+/, ""));
      out.set(name, { status: "failed", ...(error ? { error } : {}) });
    } else if (/connected|✓/i.test(line)) out.set(name, { status: "connected" });
  }
  return out;
}

// ── Writes ───────────────────────────────────────────────────────────────────

const HEADER_NAME = /^[A-Za-z0-9-]+$/;
const BAD_CHARS = /[\r\n\0]/;

/** The add form's input checked as the files take it; throws `bad_request` with what is wrong. */
export function validateAddInput(input: CliMcpAddInput): CliMcpAddInput {
  const bad = (m: string) => new RunnerError("bad_request", m);
  if (typeof input.name !== "string" || !nameOk(input.name)) throw bad("That name can't be used for a server.");
  const engines = [...new Set(Array.isArray(input.engines) ? input.engines : [])].filter((e) =>
    (CLI_MCP_ENGINES as readonly string[]).includes(e),
  );
  if (engines.length === 0) throw bad("Choose at least one CLI.");
  const transport = input.transport;
  if (transport !== "stdio" && transport !== "http" && transport !== "sse") throw bad("Unknown transport.");
  const env = isRecord(input.env) ? stringMap(input.env) : {};
  const headers = isRecord(input.headers) ? stringMap(input.headers) : {};
  for (const [k, v] of Object.entries(env)) {
    if (!LOCAL_MCP_VAR.test(k) || BAD_CHARS.test(v)) throw bad(`The variable ${k.slice(0, 64)} can't be used.`);
  }
  for (const [k, v] of Object.entries(headers)) {
    if (!HEADER_NAME.test(k) || BAD_CHARS.test(v)) throw bad(`The header ${k.slice(0, 64)} can't be used.`);
  }
  if (transport === "stdio") {
    const command = typeof input.command === "string" ? input.command.trim() : "";
    const args = strings(input.args);
    if (!command || BAD_CHARS.test(command) || args.some((a) => BAD_CHARS.test(a)))
      throw bad("The command can't be empty or hold line breaks.");
    return { name: input.name, engines, transport, command, args, env };
  }
  const url = typeof input.url === "string" ? input.url.trim() : "";
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {}
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:") || BAD_CHARS.test(url))
    throw bad("The address must start with http:// or https://.");
  return { name: input.name, engines, transport, url, headers };
}

function updateJson(deps: CliMcpDeps, file: string, jsonc: boolean, change: (config: Json) => boolean | undefined) {
  const text = deps.readFile(file);
  let config: Json = {};
  if (text?.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonc ? stripJsonComments(text) : text);
    } catch {
      throw new RunnerError("bad_request", `${shown(deps, file)} isn't valid JSON: fix it on the computer first.`);
    }
    if (!isRecord(parsed)) throw new RunnerError("bad_request", `${shown(deps, file)} isn't a JSON object.`);
    config = parsed;
  }
  if (change(config) === false) return;
  deps.writeFileAtomic(file, `${JSON.stringify(config, null, 2)}\n`);
}

export function addClaudeMcp(deps: CliMcpDeps, input: CliMcpAddInput) {
  updateJson(deps, claudeConfigFile(deps), false, (config) => {
    const servers = isRecord(config.mcpServers) ? config.mcpServers : {};
    servers[input.name] =
      input.transport === "stdio"
        ? { type: "stdio", command: input.command, args: input.args ?? [], env: input.env ?? {} }
        : {
            type: input.transport,
            url: input.url,
            ...(input.headers && Object.keys(input.headers).length ? { headers: input.headers } : {}),
          };
    config.mcpServers = servers;
    return true;
  });
}

export function removeClaudeMcp(deps: CliMcpDeps, name: string): boolean {
  let removed = false;
  updateJson(deps, claudeConfigFile(deps), false, (config) => {
    if (isRecord(config.mcpServers) && name in config.mcpServers) {
      delete config.mcpServers[name];
      removed = true;
    }
    return removed;
  });
  return removed;
}

/** A TOML key: bare when it can be, else quoted. */
export const tomlKey = (key: string) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key));
const tomlString = (v: string) => JSON.stringify(v);

/** Codex's file without `[mcp_servers.<name>]` and its sub-tables; every other line and comment kept. */
export function withoutCodexServer(text: string, name: string): { text: string; removed: boolean } {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let skipping = false;
  let removed = false;
  for (const line of lines) {
    const header = tomlHeaderPath(line);
    if (header) skipping = header[0] === "mcp_servers" && header[1] === name;
    if (skipping) {
      removed = true;
      continue;
    }
    out.push(line);
  }
  // No run of blank lines where the table was.
  const joined = out.join("\n").replace(/\n{3,}/g, "\n\n");
  return { text: joined, removed };
}

export function codexServerToml(input: CliMcpAddInput): string {
  const key = `mcp_servers.${tomlKey(input.name)}`;
  const lines = [`[${key}]`];
  if (input.transport === "stdio") {
    lines.push(`command = ${tomlString(input.command ?? "")}`);
    lines.push(`args = [${(input.args ?? []).map(tomlString).join(", ")}]`);
  } else lines.push(`url = ${tomlString(input.url ?? "")}`);
  const env = input.transport === "stdio" ? (input.env ?? {}) : {};
  if (Object.keys(env).length) {
    lines.push("", `[${key}.env]`, ...Object.entries(env).map(([k, v]) => `${tomlKey(k)} = ${tomlString(v)}`));
  }
  const headers = input.transport === "stdio" ? {} : (input.headers ?? {});
  if (Object.keys(headers).length) {
    lines.push(
      "",
      `[${key}.http_headers]`,
      ...Object.entries(headers).map(([k, v]) => `${tomlKey(k)} = ${tomlString(v)}`),
    );
  }
  return lines.join("\n");
}

export function addCodexMcp(deps: CliMcpDeps, input: CliMcpAddInput) {
  const file = codexConfigFile(deps);
  const { text } = withoutCodexServer(deps.readFile(file) ?? "", input.name);
  const kept = text.replace(/\s+$/, "");
  deps.writeFileAtomic(file, `${kept ? `${kept}\n\n` : ""}${codexServerToml(input)}\n`);
}

export function removeCodexMcp(deps: CliMcpDeps, name: string): boolean {
  const file = codexConfigFile(deps);
  const before = deps.readFile(file);
  if (before === null) return false;
  const { text, removed } = withoutCodexServer(before, name);
  if (removed) deps.writeFileAtomic(file, `${text.replace(/\s+$/, "")}\n`);
  return removed;
}

/** OpenCode 2 when `opencode --version` says 2 or more; null when it can't tell. */
async function opencodeMajor(deps: CliMcpDeps): Promise<number | null> {
  if (!deps.which("opencode")) return null;
  const run = await deps
    .exec("opencode", ["--version"], { cwd: deps.homedir, env: deps.env, timeoutMs: 10_000 })
    .catch(() => null);
  const m = run && /(\d+)\.\d+/.exec(run.stdout);
  return m?.[1] ? Number(m[1]) : null;
}

export async function addOpencodeMcp(deps: CliMcpDeps, input: CliMcpAddInput) {
  const file = opencodeConfigFile(deps);
  const major = await opencodeMajor(deps);
  updateJson(deps, file, true, (config) => {
    const mcp = isRecord(config.mcp) ? config.mcp : {};
    const def =
      input.transport === "stdio"
        ? {
            type: "local",
            command: [input.command ?? "", ...(input.args ?? [])],
            ...(input.env && Object.keys(input.env).length ? { environment: input.env } : {}),
          }
        : {
            type: "remote",
            url: input.url,
            ...(input.headers && Object.keys(input.headers).length ? { headers: input.headers } : {}),
          };
    // OpenCode 2 keeps `mcp.servers` (as its own `mcp add --global` writes, no on/off field: it reads `disabled`) and
    // still reads OpenCode 1's `mcp.<name>` beside it; OpenCode 1 reads only the latter, with `enabled`.
    if (isServersContainer(mcp.servers) || (major !== null && major >= 2)) {
      const servers = isRecord(mcp.servers) && isServersContainer(mcp.servers) ? mcp.servers : {};
      servers[input.name] = def;
      mcp.servers = servers;
      if (input.name !== "servers") delete mcp[input.name];
    } else mcp[input.name] = { ...def, enabled: true };
    if (!config.$schema && !Object.keys(config).length) config.$schema = "https://opencode.ai/config.json";
    config.mcp = mcp;
    return true;
  });
}

export function removeOpencodeMcp(deps: CliMcpDeps, name: string): boolean {
  const file = opencodeConfigFile(deps);
  if (deps.readFile(file) === null) return false;
  let removed = false;
  updateJson(deps, file, true, (config) => {
    const mcp = isRecord(config.mcp) ? config.mcp : null;
    if (!mcp) return false;
    if (isServersContainer(mcp.servers) && isRecord(mcp.servers) && name in mcp.servers) {
      delete mcp.servers[name];
      removed = true;
    }
    if (name in mcp && !(name === "servers" && isServersContainer(mcp.servers))) {
      delete mcp[name];
      removed = true;
    }
    return removed;
  });
  return removed;
}

// ── Per turn ─────────────────────────────────────────────────────────────────

/** A name as Claude Code puts it in a tool's name: anything outside `[A-Za-z0-9_-]` becomes `_`. */
const toolPart = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");

/**
 * A Claude Code turn's switches for the servers turned off (`cliMcp.disabled`): the `--disallowedTools` patterns, the
 * project servers it leaves out (`disabledMcpjsonServers`) and whether every account connector is off
 * (`ENABLE_CLAUDEAI_MCP_SERVERS=false`). `knownClaudeAiIds`: the account's connectors as last listed.
 */
export function claudeDisabledToolsFor(
  disabledIds: readonly string[],
  knownClaudeAiIds: readonly string[] = [],
): { disallowedTools: string[]; disabledMcpjsonServers: string[]; disableAllClaudeAi: boolean } {
  const tools: string[] = [];
  const mcpjson: string[] = [];
  const off = new Set(disabledIds);
  for (const id of off) {
    if (typeof id !== "string" || !id || id.length > CLI_MCP_LIMITS.id) continue;
    if (id.startsWith("claude.ai ")) {
      const name = toolPart(`claude_ai_${id.slice("claude.ai ".length).trim()}`);
      tools.push(`mcp__${name}__*`, `mcp__${name}`);
    } else if (id.startsWith("plugin:")) {
      const [, plugin = "", server = ""] = id.split(":");
      if (plugin && server) {
        const name = `plugin_${toolPart(plugin)}_${toolPart(server)}`;
        tools.push(`mcp__${name}__*`, `mcp__${name}`);
      }
    } else if (nameOk(id)) {
      tools.push(`mcp__${toolPart(id)}__*`, `mcp__${toolPart(id)}`);
      mcpjson.push(id);
    }
  }
  const disableAllClaudeAi = knownClaudeAiIds.length > 0 && knownClaudeAiIds.every((id) => off.has(id));
  return { disallowedTools: tools, disabledMcpjsonServers: mcpjson, disableAllClaudeAi };
}

/**
 * A Codex turn's `-c` overrides turning the servers off. Codex splits a `-c` path on every dot and reads no quotes in
 * it, so a bare name goes as `mcp_servers.<name>.enabled=false` and the others (`acme.api`) in one inline table,
 * `mcp_servers={"acme.api"={enabled=false}}`, which Codex merges into its file's servers (sent first: one set after a
 * dotted override replaces it). `present`: the servers in the
 * turn's Codex file: one named there no longer would make Codex refuse its whole config (`invalid transport`).
 */
export function codexDisabledOverrides(disabledIds: readonly string[], present?: ReadonlySet<string>): string[] {
  const ids = [...new Set(disabledIds)]
    .filter((id) => typeof id === "string" && nameOk(id) && (!present || present.has(id)))
    .sort();
  const bare = ids.filter((id) => /^[A-Za-z0-9_-]+$/.test(id));
  const quoted = ids.filter((id) => !bare.includes(id));
  // The inline table first: set after a dotted override, it would replace that one.
  return [
    ...(quoted.length
      ? [`mcp_servers={${quoted.map((id) => `${JSON.stringify(id)}={enabled=false}`).join(",")}}`]
      : []),
    ...bare.map((id) => `mcp_servers.${id}.enabled=false`),
  ];
}

/** The servers a Codex home's `config.toml` defines now (`codexHome`: the turn's `CODEX_HOME`). */
export function codexServerNames(
  codexHome: string,
  deps: Pick<CliMcpDeps, "readFile"> = { readFile: readSmall },
): Set<string> {
  return new Set(parseCodexConfigToml(deps.readFile(join(codexHome, "config.toml")) ?? "").keys());
}

/** OpenCode's own servers for an ACP session (`mcpServers`): its file's enabled ones, less those turned off. */
export function opencodeEnabledAcpServers(
  disabledIds: readonly string[],
  configDir?: string,
  deps: Pick<CliMcpDeps, "readFile"> = { readFile: readSmall },
): AcpMcpServer[] {
  const dir = configDir ?? opencodeConfigDir({ env: process.env, homedir: osHomedir() });
  const json = join(dir, "opencode.json");
  const text = deps.readFile(json) ?? deps.readFile(join(dir, "opencode.jsonc"));
  let config: Json | null = null;
  try {
    const parsed: unknown = text ? JSON.parse(stripJsonComments(text)) : null;
    config = isRecord(parsed) ? parsed : null;
  } catch {}
  const off = new Set(disabledIds);
  const out: AcpMcpServer[] = [];
  for (const [name, def] of opencodeServersOf(config)) {
    if (def.enabled === false || off.has(name) || !nameOk(name)) continue;
    if (def.transport === "stdio") {
      out.push({
        name,
        command: def.command ?? "",
        args: def.args ?? [],
        env: Object.entries(def.env ?? {}).map(([k, value]) => ({ name: k, value })),
      });
    } else {
      out.push({
        type: "http",
        name,
        url: def.url ?? "",
        headers: Object.entries(def.headers ?? {}).map(([k, value]) => ({ name: k, value })),
      });
    }
  }
  return out;
}

// ── Cache and the runtime ────────────────────────────────────────────────────

export const cliMcpCacheFile = (runnerHome: string) => join(runnerHome, "cli-mcp-cache.json");

export function readCliMcpCache(deps: Pick<CliMcpDeps, "readFile">, runnerHome?: string): CliMcpSnapshot | null {
  if (!runnerHome) return null;
  const text = deps.readFile(cliMcpCacheFile(runnerHome));
  if (!text) return null;
  try {
    return parseCliMcpSnapshot(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The account's connectors as last listed here: a turn turns them all off with one variable. */
export function cachedClaudeAiIds(runnerHome: string | undefined): string[] {
  const cache = readCliMcpCache({ readFile: readSmall }, runnerHome);
  return (cache?.engines.find((e) => e.engine === "claude")?.servers ?? [])
    .filter((s) => s.source === "claude_ai")
    .map((s) => s.id);
}

function readSmall(file: string): string | null {
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > CONFIG_MAX_BYTES) return null;
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function onPath(command: string, env: Record<string, string | undefined>, platform: string): boolean {
  if (command.includes("/") || command.includes("\\")) return isExec(command);
  const dirs = (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : delimiter).filter(Boolean);
  const exts = platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").map((e) => e.toLowerCase()) : [""];
  return dirs.some((dir) => exts.some((ext) => isExec(join(dir, command + ext))));
}

function isExec(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function runProgram(
  command: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string | undefined>; timeoutMs: number },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let done = false;
    const run = cliSpawn([command], args, opts.env.PATH ?? opts.env.Path);
    const child = spawn(run.file, run.args, {
      cwd: opts.cwd,
      env: { ...opts.env, ...(run.env ?? {}) } as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "pipe"],
      ...(run.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout: stdout.slice(0, 1_000_000), stderr: stderr.slice(0, 100_000) });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(null);
    }, opts.timeoutMs);
    child.stdout?.on("data", (d: Buffer) => {
      if (stdout.length < 1_000_000) stdout += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < 100_000) stderr += d.toString("utf8");
    });
    const events = child as unknown as EventEmitter;
    events.on("error", () => finish(null));
    events.on("close", (code: number | null) => finish(code));
  });
}

/** The real computer's dependencies. */
export function defaultCliMcpDeps(runnerHome?: string): CliMcpDeps {
  const env = process.env;
  return {
    homedir: osHomedir(),
    platform: process.platform,
    env,
    readFile: readSmall,
    writeFileAtomic: (file, text) => {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmp, text, { mode: 0o600 });
      renameSync(tmp, file);
    },
    exec: runProgram,
    which: (command) => onPath(command, process.env, process.platform),
    fetch: (url, init) => fetch(url, init),
    now: () => new Date(),
    ...(runnerHome ? { runnerHome } : {}),
  };
}

export interface CliMcpRuntime {
  list(check?: boolean): Promise<CliMcpSnapshot>;
  add(input: CliMcpAddInput): Promise<CliMcpWriteResult>;
  remove(input: CliMcpRemoveInput): Promise<CliMcpWriteResult>;
  sync(input: CliMcpSyncInput): Promise<CliMcpWriteResult>;
}

const claudeUserDefs = (deps: CliMcpDeps): Map<string, ServerDef> =>
  serversOf(readJsonFile(deps, claudeConfigFile(deps))?.mcpServers, claudeDef);
const codexUserDefs = (deps: CliMcpDeps): Map<string, ServerDef> =>
  parseCodexConfigToml(deps.readFile(codexConfigFile(deps)) ?? "");
const opencodeUserDefs = (deps: CliMcpDeps): Map<string, ServerDef> =>
  opencodeServersOf(readOpencodeConfig(deps, opencodeConfigFile(deps)));

function userDefsFor(deps: CliMcpDeps, engine: CliMcpEngine): Map<string, ServerDef> {
  if (engine === "claude") return claudeUserDefs(deps);
  if (engine === "codex") return codexUserDefs(deps);
  return opencodeUserDefs(deps);
}

/** Map values to ephemeral equivalence labels (`A`, `B`, `C`) in engine order; null when all equal. */
function assignGroups(pairs: [CliMcpEngine, string][]): Record<CliMcpEngine, CliMcpDiffGroup> | null {
  const labels = new Map<string, CliMcpDiffGroup>();
  const out: Partial<Record<CliMcpEngine, CliMcpDiffGroup>> = {};
  for (const [engine, val] of pairs) {
    let label = labels.get(val);
    if (!label) {
      label = CLI_MCP_DIFF_GROUPS[Math.min(labels.size, CLI_MCP_DIFF_GROUPS.length - 1)] as CliMcpDiffGroup;
      labels.set(val, label);
    }
    out[engine] = label;
  }
  return labels.size > 1 ? (out as Record<CliMcpEngine, CliMcpDiffGroup>) : null;
}

/** Lowercased header -> comparable source (`lit:<v>`, `env:<VAR>`, `bearer:<VAR>`), never crossing secrets out. */
function effectiveHeadersOf(def: ServerDef): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(def.headers ?? {})) out.set(k.toLowerCase(), `lit:${v}`);
  for (const [k, v] of Object.entries(def.envHttpHeaders ?? {})) {
    const lk = k.toLowerCase();
    if (!out.has(lk)) out.set(lk, `env:${v}`);
  }
  if (def.bearerTokenEnvVar && !out.has("authorization")) out.set("authorization", `bearer:${def.bearerTokenEnvVar}`);
  return out;
}

function remoteUrlParts(raw: string): { base: string; querySig: string } {
  const trimmed = raw.trim();
  const base = (sanitizeTargetUrl(trimmed) || trimmed).replace(/\/+$/, "") || "/";
  try {
    const u = new URL(trimmed);
    const normPath = u.pathname.replace(/\/+$/, "") || "/";
    const sanitizedPath = new URL(base).pathname.replace(/\/+$/, "") || "/";
    const search = JSON.stringify(
      [...u.searchParams.entries()].sort(([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv)),
    );
    const hiddenPath = normPath !== sanitizedPath ? normPath : "";
    return { base, querySig: JSON.stringify([u.username, u.password, hiddenPath, search, u.hash]) };
  } catch {
    return { base, querySig: trimmed };
  }
}

function recordGroup(
  summary: Partial<Record<CliMcpEngine, CliMcpEngineConfigSummary>>,
  groupKey: string,
  groups: Record<CliMcpEngine, CliMcpDiffGroup>,
) {
  for (const [engine, grp] of Object.entries(groups) as [CliMcpEngine, CliMcpDiffGroup][]) {
    const s = summary[engine];
    if (!s) continue;
    s.valueGroup ??= {};
    s.valueGroup[groupKey] = grp;
  }
}

function compareStdioDefs(
  entries: [CliMcpEngine, ServerDef][],
  summary: Partial<Record<CliMcpEngine, CliMcpEngineConfigSummary>>,
  fields: Set<CliMcpDiffField>,
  diffEnvKeys: string[],
) {
  if (new Set(entries.map(([, d]) => (d.command ?? "").trim())).size > 1) fields.add("command");
  if (new Set(entries.map(([, d]) => JSON.stringify(d.args ?? []))).size > 1) {
    fields.add("args");
    if (new Set(entries.map(([e]) => summary[e]?.target ?? "")).size === 1) {
      const grp = assignGroups(entries.map(([e, d]) => [e, JSON.stringify(d.args ?? [])]));
      if (grp) recordGroup(summary, "args", grp);
    }
  }
  if (new Set(entries.map(([e]) => JSON.stringify(summary[e]?.envKeys ?? []))).size > 1) fields.add("env_keys");
  const allEnvKeys = [...new Set(entries.flatMap(([, d]) => Object.keys(d.env ?? {})))].sort();
  for (const k of allEnvKeys) {
    const withKey = entries.filter(([, d]) => d.env !== undefined && Object.hasOwn(d.env, k));
    if (withKey.length < 2) continue;
    const grp = assignGroups(withKey.map(([e, d]) => [e, d.env?.[k] ?? ""]));
    if (!grp) continue;
    fields.add("env_values");
    diffEnvKeys.push(k);
    recordGroup(summary, `env:${k}`, grp);
  }
}

function compareRemoteDefs(
  entries: [CliMcpEngine, ServerDef][],
  summary: Partial<Record<CliMcpEngine, CliMcpEngineConfigSummary>>,
  fields: Set<CliMcpDiffField>,
  diffHeaderKeys: string[],
) {
  const parts = entries.map(([e, d]) => [e, remoteUrlParts(d.url ?? "")] as const);
  if (new Set(parts.map(([, p]) => p.base)).size > 1) fields.add("url");
  const queryGrp = assignGroups(parts.map(([e, p]) => [e, p.querySig]));
  if (queryGrp) {
    fields.add("url_query");
    recordGroup(summary, "url_query", queryGrp);
  }
  const headerMaps = new Map(entries.map(([e, d]) => [e, effectiveHeadersOf(d)]));
  if (new Set(entries.map(([e]) => JSON.stringify(summary[e]?.headerKeys ?? []))).size > 1) fields.add("header_keys");
  const allHeaderKeys = [...new Set(entries.flatMap(([e]) => [...(headerMaps.get(e)?.keys() ?? [])]))].sort();
  for (const k of allHeaderKeys) {
    const withKey = entries.filter(([e]) => headerMaps.get(e)?.has(k));
    if (withKey.length < 2) continue;
    const grp = assignGroups(withKey.map(([e]) => [e, headerMaps.get(e)?.get(k) ?? ""]));
    if (!grp) continue;
    fields.add("header_values");
    diffHeaderKeys.push(k);
    recordGroup(summary, `header:${k}`, grp);
  }
}

/**
 * Compare `user` servers sharing the same name across installed CLIs, purely in memory on this computer.
 * Secret values (`env`, `headers`, `url_query`, redacted `args`) never leave: differing values get only an ephemeral
 * `A`/`B`/`C` equivalence label for this snapshot.
 */
export function computeCliMcpDivergences(
  defsByEngine: Partial<Record<CliMcpEngine, Map<string, ServerDef>>>,
  installed: ReadonlySet<CliMcpEngine>,
): CliMcpDivergence[] {
  const active = CLI_MCP_ENGINES.filter((e) => installed.has(e) && defsByEngine[e]);
  const counts = new Map<string, number>();
  for (const engine of active) {
    for (const name of defsByEngine[engine]?.keys() ?? []) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const names = [...counts.entries()]
    .filter(([, n]) => n >= 2)
    .map(([name]) => name)
    .sort()
    .slice(0, CLI_MCP_LIMITS.servers);

  const out: CliMcpDivergence[] = [];
  for (const name of names) {
    const entries: [CliMcpEngine, ServerDef][] = [];
    const byEngine: Partial<Record<CliMcpEngine, CliMcpEngineConfigSummary>> = {};
    for (const engine of active) {
      const def = defsByEngine[engine]?.get(name);
      if (!def) continue;
      entries.push([engine, def]);
      byEngine[engine] = {
        transport: def.transport,
        target: serverTarget(def),
        envKeys: Object.keys(def.env ?? {}).sort(),
        headerKeys: [...effectiveHeadersOf(def).keys()].sort(),
        ...(def.enabled === false ? { disabledInFile: true } : {}),
      };
    }
    const fields = new Set<CliMcpDiffField>();
    const diffEnvKeys: string[] = [];
    const diffHeaderKeys: string[] = [];
    // `http` and `sse` both act as remote servers in file config comparison (Codex/OpenCode merge them).
    if (new Set(entries.map(([, d]) => (d.transport === "stdio" ? "stdio" : "remote"))).size > 1) {
      fields.add("transport");
    }
    if (entries.some(([, d]) => d.enabled === false) && entries.some(([, d]) => d.enabled !== false)) {
      fields.add("disabled_in_file");
    }
    const stdio = entries.filter(([, d]) => d.transport === "stdio");
    if (stdio.length >= 2) compareStdioDefs(stdio, byEngine, fields, diffEnvKeys);
    const remote = entries.filter(([, d]) => d.transport !== "stdio");
    if (remote.length >= 2) compareRemoteDefs(remote, byEngine, fields, diffHeaderKeys);
    if (fields.size === 0) continue;
    out.push({
      name,
      engines: entries.map(([e]) => e),
      fields: [...fields],
      byEngine,
      ...(diffEnvKeys.length ? { diffEnvKeys } : {}),
      ...(diffHeaderKeys.length ? { diffHeaderKeys } : {}),
    });
  }
  return out;
}

function addInputFromDef(name: string, toEngines: CliMcpEngine[], def: ServerDef): CliMcpAddInput {
  if (def.bearerTokenEnvVar || (def.envHttpHeaders && Object.keys(def.envHttpHeaders).length > 0)) {
    throw new RunnerError(
      "bad_request",
      "This Codex server reads headers from environment variables; copy it with explicit headers instead.",
    );
  }
  return validateAddInput({
    name,
    engines: toEngines,
    transport: def.transport,
    ...(def.transport === "stdio"
      ? { command: def.command ?? "", args: def.args ?? [], env: def.env ?? {} }
      : { url: def.url ?? "", headers: def.headers ?? {} }),
  });
}

/** `cli_mcp.*` for this computer: one write at a time, the last check kept in the runner's home. */
export function createCliMcp(partial: Partial<CliMcpDeps> = {}, opts: { projectDir?: string } = {}): CliMcpRuntime {
  const deps: CliMcpDeps = { ...defaultCliMcpDeps(partial.runnerHome), ...partial };
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work, work);
    chain = next.catch(() => {});
    return next;
  };
  const list = async (check = false): Promise<CliMcpSnapshot> => {
    const cache = readCliMcpCache(deps, deps.runnerHome);
    const cached = (engine: CliMcpEngine) => cache?.engines.find((e) => e.engine === engine);
    const [claude, codex, opencode] = await Promise.all([
      inspectClaudeMcps(deps, {
        check,
        ...(opts.projectDir ? { projectDir: opts.projectDir } : {}),
        ...withCache(cached("claude")),
      }),
      inspectCodexMcps(deps, { check, ...withCache(cached("codex")) }),
      inspectOpencodeMcps(deps, {
        check,
        ...(opts.projectDir ? { projectDir: opts.projectDir } : {}),
        ...withCache(cached("opencode")),
      }),
    ]);
    const installed = new Set<CliMcpEngine>([claude, codex, opencode].filter((e) => e.installed).map((e) => e.engine));
    const divergences = computeCliMcpDivergences(
      {
        ...(installed.has("claude") ? { claude: claudeUserDefs(deps) } : {}),
        ...(installed.has("codex") ? { codex: codexUserDefs(deps) } : {}),
        ...(installed.has("opencode") ? { opencode: opencodeUserDefs(deps) } : {}),
      },
      installed,
    );
    const snapshot: CliMcpSnapshot = {
      supported: true,
      platform: String(deps.platform),
      engines: [claude, codex, opencode],
      ...(divergences.length ? { divergences } : {}),
      at: deps.now().toISOString(),
    };
    if (check && deps.runnerHome) {
      try {
        deps.writeFileAtomic(cliMcpCacheFile(deps.runnerHome), JSON.stringify(snapshot));
      } catch {}
    }
    return snapshot;
  };
  const write = (
    engines: readonly CliMcpEngine[],
    one: (engine: CliMcpEngine) => Promise<void>,
  ): Promise<CliMcpWriteResult> =>
    serial(async () => {
      const results: CliMcpWriteResult["results"] = [];
      for (const engine of engines) {
        try {
          await one(engine);
          results.push({ engine, ok: true });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          results.push({ engine, ok: false, error: sanitizeError(message) || "failed" });
        }
      }
      return { results, snapshot: await list(false) };
    });
  const writeOne = async (engine: CliMcpEngine, input: CliMcpAddInput) => {
    if (engine === "claude") addClaudeMcp(deps, input);
    else if (engine === "codex") addCodexMcp(deps, input);
    else await addOpencodeMcp(deps, input);
  };
  return {
    list: (check) => list(check === true),
    add: async (raw) => {
      const input = validateAddInput(raw);
      return write(input.engines, (engine) => writeOne(engine, input));
    },
    remove: async (raw) => {
      const name = typeof raw?.name === "string" ? raw.name : "";
      if (!nameOk(name)) throw new RunnerError("bad_request", "That name can't be used for a server.");
      const engines = [...new Set(Array.isArray(raw.engines) ? raw.engines : [])].filter((e) =>
        (CLI_MCP_ENGINES as readonly string[]).includes(e),
      );
      if (engines.length === 0) throw new RunnerError("bad_request", "Choose at least one CLI.");
      return write(engines, async (engine) => {
        const removed =
          engine === "claude"
            ? removeClaudeMcp(deps, name)
            : engine === "codex"
              ? removeCodexMcp(deps, name)
              : removeOpencodeMcp(deps, name);
        if (!removed) throw new RunnerError("not_found", "That server isn't in this CLI's own file.");
      });
    },
    sync: async (raw) => {
      const name = typeof raw?.name === "string" ? raw.name : "";
      if (!nameOk(name)) throw new RunnerError("bad_request", "That name can't be used for a server.");
      const fromEngine = raw?.fromEngine;
      if (!fromEngine || !(CLI_MCP_ENGINES as readonly string[]).includes(fromEngine)) {
        throw new RunnerError("bad_request", "Choose the CLI to copy from.");
      }
      const toEngines = [...new Set(Array.isArray(raw?.toEngines) ? raw.toEngines : [])].filter(
        (e): e is CliMcpEngine => (CLI_MCP_ENGINES as readonly string[]).includes(e) && e !== fromEngine,
      );
      if (toEngines.length === 0) throw new RunnerError("bad_request", "Choose at least one other CLI.");
      return serial(async () => {
        const def = userDefsFor(deps, fromEngine).get(name);
        if (!def) throw new RunnerError("not_found", "That server isn't in the source CLI's own file.");
        const input = addInputFromDef(name, toEngines, def);
        const results: CliMcpWriteResult["results"] = [];
        for (const engine of toEngines) {
          try {
            await writeOne(engine, input);
            results.push({ engine, ok: true });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            results.push({ engine, ok: false, error: sanitizeError(message) || "failed" });
          }
        }
        return { results, snapshot: await list(false) };
      });
    },
  };
}

const withCache = (c: CliMcpEngineSnapshot | undefined) => (c ? { cached: c } : {});
