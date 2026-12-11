/**
 * The rules every screen of a computer's CLI servers shares (docs/adr/doug-0152-cli-mcps.md): how Claude Code's list
 * groups, what a server's row says, and the "Adicionar servidor" form read before it goes to the computer. Pure: no
 * request, no words (each returns an i18n key under `cliMcps.`).
 */
import type {
  AddCliMcpInput,
  CliMcpDivergenceView,
  CliMcpEngineId,
  CliMcpServerView,
  CliMcpStatusId,
  CliMcpTransportId,
  MachineMcpsView,
} from "../cli-mcps/types";

/** The three CLIs, in the order the screens show them. */
export const CLI_MCP_ENGINE_ORDER: readonly CliMcpEngineId[] = ["claude", "codex", "opencode"];

/** Each CLI's mark among the providers' logos (`PROVIDER_MARKS`). */
export const CLI_MCP_LOGOS: Readonly<Record<CliMcpEngineId, string>> = {
  claude: "claude",
  codex: "openai",
  opencode: "opencode",
};

/** Each CLI's own name: a product's, the same in every language. */
export const CLI_MCP_ENGINE_NAMES: Readonly<Record<CliMcpEngineId, string>> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};

/** Where each CLI keeps its servers when the computer names no file of its own: the person's, then the project's. */
export const CLI_MCP_FILES: Readonly<Record<CliMcpEngineId, { user: string; project: string }>> = {
  claude: { user: "~/.claude.json", project: ".mcp.json" },
  codex: { user: "~/.codex/config.toml", project: ".codex/config.toml" },
  opencode: { user: "~/.config/opencode/opencode.json", project: "opencode.json" },
};

/** A server's name, a variable's and a header's, as the computer accepts them (mirror of `@talos/adapters`). */
const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const VAR = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER = /^[A-Za-z0-9-]{1,64}$/;
const BREAKS = /[\r\n\0]/;
/** Names that are the product's own servers on the computer: never added or removed from here. */
const OWN = new Set(["agentes", "agenteschat_agentes"]);

export interface ClaudeMcpGroups {
  /** The Claude account's connectors (claude.ai): turned on and off here, managed on claude.ai. */
  claudeAi: CliMcpServerView[];
  /** Servers that came with a plugin, by plugin. */
  plugins: { plugin: string; servers: CliMcpServerView[] }[];
  /** The person's own (user) and the project's. */
  own: CliMcpServerView[];
}

/** Claude Code's servers in its three groups, each by name. */
export function groupClaudeMcps(servers: readonly CliMcpServerView[]): ClaudeMcpGroups {
  const byName = (a: CliMcpServerView, b: CliMcpServerView) => a.name.localeCompare(b.name);
  const claudeAi = servers.filter((s) => s.source === "claude_ai").sort(byName);
  const own = servers.filter((s) => s.source === "user" || s.source === "project").sort(byName);
  const plugins = new Map<string, CliMcpServerView[]>();
  for (const s of servers) {
    if (s.source !== "plugin") continue;
    const key = s.plugin ?? s.name;
    plugins.set(key, [...(plugins.get(key) ?? []), s]);
  }
  return {
    claudeAi,
    own,
    plugins: [...plugins.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([plugin, list]) => ({ plugin, servers: list.sort(byName) })),
  };
}

/** Whether the workspace's turns load this server (on unless turned off here or in the CLI's own file). */
export function serverOn(view: MachineMcpsView, engine: CliMcpEngineId, server: CliMcpServerView): boolean {
  if (server.status === "disabled") return false;
  return !(view.disabled[engine] ?? []).includes(server.id);
}

export type ServerTone = "ok" | "warn" | "bad" | "muted";
/** A row's status word, a key under `cliMcps.status.`. */
export type ServerWord = "connected" | "needs_auth" | "failed" | "unchecked" | "off" | "disabled";

/** A server's row: its status word and tone. Off for the workspace reads first. */
export function serverVisual(status: CliMcpStatusId, on: boolean): { key: ServerWord; tone: ServerTone } {
  // Off in the CLI's own file wins: the workspace's switch can't load it either.
  if (status === "disabled") return { key: "disabled", tone: "muted" };
  if (!on) return { key: "off", tone: "muted" };
  if (status === "connected") return { key: "connected", tone: "ok" };
  if (status === "needs_auth") return { key: "needs_auth", tone: "warn" };
  if (status === "failed") return { key: "failed", tone: "bad" };
  return { key: "unchecked", tone: "muted" };
}

/** Which file a CLI keeps its servers in on this computer's system (key under `cliMcps.os.`). */
export function osScopeLabel(os: string | null | undefined): "mac" | "windows" | "linux" | "other" {
  const o = (os ?? "").toLowerCase();
  if (o.includes("darwin") || o.includes("mac")) return "mac";
  if (o.includes("win")) return "windows";
  if (o.includes("linux")) return "linux";
  return "other";
}

/**
 * A command line as a shell would split it, quotes and backslashes respected (no variables, no globs): null when a
 * quote is left open or nothing is there.
 */
export function parseCommandLine(line: string): { command: string; args: string[] } | null {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < line.length) word += line[++i];
      else word += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (c === "\\" && i + 1 < line.length) {
      word += line[++i];
      started = true;
    } else if (/\s/.test(c)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += c;
      started = true;
    }
  }
  if (quote) return null;
  if (started) words.push(word);
  const [command, ...args] = words;
  return command ? { command, args } : null;
}

/** `KEY=value` lines (variables) or `Name: value` lines (headers); blank lines skipped. Null on a line without one. */
export function parsePairs(text: string, kind: "env" | "headers"): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const at = kind === "env" ? line.indexOf("=") : line.search(/[:=]/);
    if (at <= 0) return null;
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

export interface AddMcpForm {
  name: string;
  engines: CliMcpEngineId[];
  transport: CliMcpTransportId;
  /** The whole command line, for stdio. */
  commandLine: string;
  url: string;
  /** `KEY=value` per line. */
  env: string;
  /** `Name: value` per line. */
  headers: string;
}

export type AddMcpField = "name" | "engines" | "command" | "url" | "env" | "headers";
/** Why a field can't go, a key under `cliMcps.form.`. */
export type AddMcpError =
  | "nameRequired"
  | "nameInvalid"
  | "nameTaken"
  | "enginesRequired"
  | "commandRequired"
  | "commandInvalid"
  | "urlRequired"
  | "urlInvalid"
  | "envInvalid"
  | "headersInvalid";

/**
 * The form read as the computer will: `errors` names each field that can't go (an i18n key under `cliMcps.form.`),
 * `input` is what to send when there is none. `taken` are the names already on the chosen CLIs.
 */
export function validateAddMcpForm(
  form: AddMcpForm,
  taken: ReadonlySet<string> = new Set(),
): { errors: Partial<Record<AddMcpField, AddMcpError>>; input: AddCliMcpInput | null } {
  const errors: Partial<Record<AddMcpField, AddMcpError>> = {};
  const name = form.name.trim();
  if (!name) errors.name = "nameRequired";
  else if (!NAME.test(name) || OWN.has(name)) errors.name = "nameInvalid";
  else if (taken.has(name)) errors.name = "nameTaken";
  const engines = CLI_MCP_ENGINE_ORDER.filter((e) => form.engines.includes(e));
  if (engines.length === 0) errors.engines = "enginesRequired";

  let command: { command: string; args: string[] } | null = null;
  let url = "";
  if (form.transport === "stdio") {
    command = BREAKS.test(form.commandLine) ? null : parseCommandLine(form.commandLine);
    if (!command) errors.command = form.commandLine.trim() ? "commandInvalid" : "commandRequired";
  } else {
    url = form.url.trim();
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {}
    if (!url) errors.url = "urlRequired";
    else if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:") || BREAKS.test(url))
      errors.url = "urlInvalid";
  }

  const env = form.transport === "stdio" ? parsePairs(form.env, "env") : {};
  if (!env || Object.entries(env).some(([k, v]) => !VAR.test(k) || BREAKS.test(v))) errors.env = "envInvalid";
  const headers = form.transport === "stdio" ? {} : parsePairs(form.headers, "headers");
  if (!headers || Object.entries(headers).some(([k, v]) => !HEADER.test(k) || BREAKS.test(v)))
    errors.headers = "headersInvalid";

  if (Object.keys(errors).length > 0) return { errors, input: null };
  const input: AddCliMcpInput =
    form.transport === "stdio"
      ? {
          name,
          engines,
          transport: "stdio",
          command: command?.command,
          args: command?.args ?? [],
          ...(env && Object.keys(env).length ? { env } : {}),
        }
      : {
          name,
          engines,
          transport: form.transport,
          url,
          ...(headers && Object.keys(headers).length ? { headers } : {}),
        };
  return { errors, input };
}

/** The names already on the chosen CLIs, so a new server doesn't replace one. */
export function takenNames(view: MachineMcpsView | null | undefined, engines: readonly CliMcpEngineId[]): Set<string> {
  const out = new Set<string>();
  for (const e of view?.snapshot?.engines ?? []) {
    if (!engines.includes(e.engine)) continue;
    for (const s of e.servers) if (s.source === "user" || s.source === "project") out.add(s.name);
  }
  return out;
}

/** User-file servers configured differently across installed CLIs on this computer. */
export function divergencesOf(view: MachineMcpsView | null | undefined): CliMcpDivergenceView[] {
  return view?.snapshot?.divergences ?? [];
}

/** Non-null when this `user` row is one of the servers diverging across installed CLIs. */
export function divergenceFor(
  view: MachineMcpsView | null | undefined,
  engine: CliMcpEngineId,
  server: Pick<CliMcpServerView, "name" | "source">,
): CliMcpDivergenceView | undefined {
  if (server.source !== "user") return undefined;
  return divergencesOf(view).find((d) => d.name === server.name && d.engines.includes(engine));
}

/** Non-null when a server is turned on for product turns in some engines and off in others. */
export function workspaceToggleMix(
  view: MachineMcpsView,
  name: string,
  engines: readonly CliMcpEngineId[],
): { on: CliMcpEngineId[]; off: CliMcpEngineId[] } | null {
  const on: CliMcpEngineId[] = [];
  const off: CliMcpEngineId[] = [];
  for (const engine of engines) {
    const row = view.snapshot?.engines
      .find((e) => e.engine === engine)
      ?.servers.find((s) => s.source === "user" && s.name === name);
    if (!row) continue;
    if (serverOn(view, engine, row)) on.push(engine);
    else off.push(engine);
  }
  return on.length > 0 && off.length > 0 ? { on, off } : null;
}
