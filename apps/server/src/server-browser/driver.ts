import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { type BrowserBatchCommand, exeName, findSidecar, type SidecarSources } from "@talos/adapters";
import type { BrowserLink, BrowserReply } from "@talos/engine/browser/surface";
import type { PageWork } from "@talos/engine/design-check";
import type { ScreenImage } from "@talos/engine/screen/observation";
import type { ServerBrowser } from "@talos/engine/web-task";
import type { BrowserProxy } from "./proxy";

/**
 * The server's browser (docs/adr/doug-0062-doug-server-browser.md): `agent-browser` run by this process, one headless
 * Chrome per key (a person's place for the Doug, or a workspace's shared one), each with a profile folder of its own.
 * Its Chrome reaches the web only through the proxy (`proxy.ts`); its processes get an environment with nothing of
 * this server's (no key, no database address); the commands are the screen layer's own (`browser/surface.ts`), and
 * an `open` goes only to an http(s) address.
 */

/** What `agent-browser` answers to one command (`--json`). */
interface Answer {
  success: boolean;
  data: unknown;
  error?: string;
}

/** The commands the screen layer sends (`actionCommands`, `LOOK`, the settles) and the capture's: nothing else runs. */
const COMMANDS: ReadonlySet<string> = new Set([
  "open",
  "back",
  "press",
  "scroll",
  "wait",
  "click",
  "hover",
  "check",
  "uncheck",
  "fill",
  "select",
  "mouse",
  "keyboard",
  "eval",
  "snapshot",
  "get",
]);

/** The flags those commands come with (a wait's load and timeout, a script in base64): no global one. */
const FLAGS_OF: Readonly<Record<string, readonly string[]>> = { wait: ["--load", "--timeout"], eval: ["-b"] };

/** A Chrome nobody used for this long closes by itself (`--idle-timeout`). */
const IDLE = "10m";
/** Longest one command may take. */
const COMMAND_MAX_SECONDS = 120;

export interface ServerBrowserOptions {
  bin: string;
  /** Profiles and downloads, one folder per key. */
  dir: string;
  proxy: BrowserProxy;
  /** Most Chromes open at once: past it, the one used longest ago closes. */
  maxSessions: number;
  log?: { warn(message: string, data?: Record<string, unknown>): void };
  /** The Chrome it starts (`findChromeExecutable`); else `AGENT_BROWSER_EXECUTABLE_PATH`, else its own search. */
  chrome?: string | null;
  /** Tests: runs one `agent-browser` call. */
  spawn?: (args: string[], env: Record<string, string>, timeoutMs: number) => Promise<Answer>;
}

/**
 * Where `agent-browser` is: the option, a copy bundled beside the running program (the desktop app's `bin/`, the
 * native package's), the image's copy, then the PATH; null when none is found.
 */
export function findAgentBrowser(
  configured?: string,
  sources: SidecarSources & { exists?: (file: string) => boolean; which?: (name: string) => string | null } = {},
): string | null {
  const platform = sources.platform ?? process.platform;
  const exists = sources.exists ?? existsSync;
  const which = sources.which ?? ((name: string) => Bun.which(name));
  if (configured && exists(configured)) return configured;
  const bundled = findSidecar("agent-browser", { ...sources, platform, exists });
  if (bundled) return bundled;
  if (platform !== "win32" && exists("/usr/local/bin/agent-browser")) return "/usr/local/bin/agent-browser";
  return which("agent-browser") ?? (platform === "win32" ? which(exeName("agent-browser", platform)) : null);
}

/** Windows' own variables a program needs to start at all: none of them holds anything of this server's. */
const WINDOWS_SYSTEM_ENV = ["SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT"] as const;

/**
 * Everything `agent-browser` and its Chrome get: the PATH, a home of their own inside `dir`, and its settings; on
 * Windows also the per-user folders inside `dir` and the system's own variables. Never a key or an address of this
 * server's: a page that broke out of Chrome finds nothing in its environment.
 */
export function agentBrowserEnv(options: {
  dir: string;
  sockets: string;
  chrome?: string | null;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}): Record<string, string> {
  const platform = options.platform ?? process.platform;
  const source = options.env ?? process.env;
  const p = platform === "win32" ? path.win32 : path.posix;
  const home = p.join(options.dir, "home");
  const chrome = options.chrome || source.AGENT_BROWSER_EXECUTABLE_PATH;
  const env: Record<string, string> = {
    PATH: source.PATH ?? source.Path ?? (platform === "win32" ? "" : "/usr/local/bin:/usr/bin:/bin"),
    HOME: home,
    AGENT_BROWSER_SOCKET_DIR: options.sockets,
    AGENT_BROWSER_HEADLESS: "1",
    AGENT_BROWSER_NO_WEBMCP: "1",
    ...(chrome ? { AGENT_BROWSER_EXECUTABLE_PATH: chrome } : {}),
  };
  if (platform !== "win32") return env;
  const temp = p.join(options.dir, "temp");
  Object.assign(env, {
    USERPROFILE: home,
    LOCALAPPDATA: p.join(home, "AppData", "Local"),
    APPDATA: p.join(home, "AppData", "Roaming"),
    TEMP: temp,
    TMP: temp,
  });
  // Windows' environment is case-blind: `SystemRoot` and `SYSTEMROOT` are one variable.
  const upper = new Map(Object.entries(source).map(([k, v]) => [k.toUpperCase(), v]));
  for (const key of WINDOWS_SYSTEM_ENV) {
    const value = upper.get(key);
    if (value) env[key] = value;
  }
  return env;
}

/**
 * What a piece's page may load while the server works on it (doug-0010, addenda 2026-12-09): only what it carries
 * inlined, like the editor's frame. The network never answers; the page's own scripts run unless `scripts` is false
 * (an edit works on the page as written, never on what its scripts drew).
 */
export const pagePolicy = (scripts: boolean) =>
  `default-src 'none'; img-src data: blob:; media-src data: blob:; font-src data:; style-src 'unsafe-inline' data:; script-src ${scripts ? "'unsafe-inline'" : "'none'"}`;

/** The page with that policy as its first word, before anything it loads, keeping its doctype first. */
export function withoutNetwork(html: string, scripts = true): string {
  const meta = `<meta http-equiv="Content-Security-Policy" data-dd-policy content="${pagePolicy(scripts)}">`;
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + meta + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return doctype[0] + meta + html.slice(doctype[0].length);
  return meta + html;
}

/** The session pieces are worked on in, one at a time, closed after each. */
const PAGE_KEY = "design-check";

/** A key's session name: short (a socket's path has at most 103 bytes) and the same for the same key. */
export const sessionOf = (key: string) => `d${createHash("sha256").update(key).digest("hex").slice(0, 20)}`;

/** Only a web address is opened: never `file:`, `chrome:`, `data:` or `javascript:`. */
export function webAddress(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** One answer from `agent-browser`'s output: its JSON line, or why it failed. */
export function parseAnswer(stdout: string, stderr: string, exitCode: number | null): Answer {
  const text = stdout.trim();
  for (const candidate of [text, text.split("\n").at(-1) ?? ""]) {
    if (!candidate) continue;
    try {
      const v = JSON.parse(candidate) as { success?: unknown; data?: unknown; error?: unknown };
      if (typeof v.success === "boolean") {
        return { success: v.success, data: v.data ?? null, ...(typeof v.error === "string" ? { error: v.error } : {}) };
      }
    } catch {
      // not JSON
    }
  }
  const why = (stderr.trim() || text).split("\n").find((l) => l.trim()) ?? `agent-browser exited with ${exitCode}`;
  return { success: false, data: null, error: why.slice(0, 2000) };
}

function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = bytes[i + 1] as number;
    const length = ((bytes[i + 2] as number) << 8) | (bytes[i + 3] as number);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return {
        height: ((bytes[i + 5] as number) << 8) | (bytes[i + 6] as number),
        width: ((bytes[i + 7] as number) << 8) | (bytes[i + 8] as number),
      };
    }
    i += 2 + length;
  }
  return null;
}

function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || png.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

const STALE = /stale|unknown ref|ref\b.*\b(not found|no longer|invalid)|no element (for|matches) ref/i;
const failure = (error: string): BrowserReply => ({
  ok: false,
  text: STALE.test(error)
    ? `stale_ref: ${error}\nThe page changed, so that number no longer points at anything: name the element in words.`
    : `The browser said: ${error}`,
});

export function createServerBrowser(options: ServerBrowserOptions): ServerBrowser & { close(): Promise<void> } {
  // An empty `dir` still gets a folder of its own, in the system's temporary folder.
  const dir = options.dir || path.join(os.tmpdir(), "dougbot-browser");
  // A short folder for the daemons' sockets, whatever `dir` is.
  const sockets = path.join(os.tmpdir(), `dbb-${process.getuid?.() ?? 0}`);
  const env = agentBrowserEnv({ dir, sockets, chrome: options.chrome });
  const made = [dir, sockets, env.HOME, env.LOCALAPPDATA, env.APPDATA, env.TEMP].filter((d): d is string => !!d);
  for (const d of made) mkdirSync(d, { recursive: true, mode: 0o700 });
  /** Sessions with a Chrome, the most recently used last. */
  const open = new Map<string, number>();

  const spawn =
    options.spawn ??
    (async (args: string[], e: Record<string, string>, timeoutMs: number): Promise<Answer> => {
      const p = Bun.spawn([options.bin, ...args], {
        env: e,
        stdout: "pipe",
        stderr: "pipe",
        stdin: "ignore",
        windowsHide: true,
      });
      const timer = setTimeout(() => p.kill(), timeoutMs);
      try {
        const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
        const code = await p.exited;
        return parseAnswer(out, err, code);
      } finally {
        clearTimeout(timer);
      }
    });

  /** Each session's proxy address: its workspace's (`urlFor`), so its pages may leave through its fixed IP. */
  const proxyOf = new Map<string, string>();
  /** Every call names its session's own profile, downloads and the proxy: a launch always has them. */
  const flags = (session: string) => [
    "--session",
    session,
    "--profile",
    path.join(dir, "profiles", session),
    "--download-path",
    path.join(dir, "downloads", session),
    "--proxy",
    proxyOf.get(session) ?? options.proxy.url,
    // Chrome skips a proxy for loopback by default: this sends loopback through it too, where it is refused.
    "--proxy-bypass",
    "<-loopback>",
    "--args",
    // No UDP around the proxy (WebRTC), and no /dev/shm, which a container keeps at 64 MB.
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp,--webrtc-ip-handling-policy=disable_non_proxied_udp,--disable-dev-shm-usage",
    "--idle-timeout",
    IDLE,
    "--json",
  ];

  async function closeSession(session: string) {
    open.delete(session);
    await spawn(["--session", session, "--json", "close"], env, 15_000).catch(() => undefined);
  }

  /** Marks the session used; past the limit, the one used longest ago closes. */
  async function touch(session: string) {
    open.delete(session);
    open.set(session, Date.now());
    while (open.size > options.maxSessions) {
      const oldest = open.keys().next().value as string;
      await closeSession(oldest);
    }
  }

  async function run(session: string, command: string, args: string[], seconds: number): Promise<Answer> {
    mkdirSync(path.join(dir, "profiles", session), { recursive: true, mode: 0o700 });
    mkdirSync(path.join(dir, "downloads", session), { recursive: true, mode: 0o700 });
    await touch(session);
    const timeoutMs = Math.min(COMMAND_MAX_SECONDS, Math.max(1, seconds)) * 1000 + 5000;
    return spawn([...flags(session), command, ...args], env, timeoutMs);
  }

  function refusal(c: BrowserBatchCommand): string | null {
    if (!COMMANDS.has(c.command)) return `${c.command} isn't a command of this browser`;
    const flagsOk = FLAGS_OF[c.command] ?? [];
    if (c.args.some((a) => a.startsWith("-") && !flagsOk.includes(a))) return "that flag isn't taken here";
    if (c.command === "open" && !webAddress(c.args[0] ?? "")) return "only http and https addresses open here";
    // A field's own attributes (ADR 0144 §12), nothing else `get` reads.
    if (c.command === "get" && (c.args[0] !== "attr" || c.args.length !== 3)) return "only a field's attribute is read";
    return null;
  }

  async function act(session: string, c: BrowserBatchCommand): Promise<BrowserReply> {
    const refused = refusal(c);
    if (refused) return { ok: false, text: refused };
    const r = await run(session, c.command, c.args, c.timeoutSeconds);
    return r.success ? { ok: true, data: r.data } : failure(r.error || "the command failed");
  }

  async function capture(
    session: string,
    opts: { forAgent?: boolean; clean?: boolean; fullPage?: boolean } = {},
  ): Promise<(ScreenImage & { url?: string }) | null> {
    const clean = opts.clean === true;
    const file = path.join(options.dir, `capture-${randomUUID()}.${clean ? "png" : "jpg"}`);
    try {
      const args = clean
        ? [file, ...(opts.fullPage === true ? ["--full"] : [])]
        : [file, "--annotate", "--screenshot-format", "jpeg", "--screenshot-quality", "70"];
      const shot = await run(session, "screenshot", args, 20);
      if (!shot.success || !existsSync(file)) return null;
      const bytes = new Uint8Array(readFileSync(file));
      const size = clean ? pngSize(bytes) : jpegSize(bytes);
      // What Jev takes: each side 280 to 1568 pixels. A clean screenshot is a file, not a judge image, so its size stands.
      if (!size || (!clean && (size.width < 280 || size.height < 280 || size.width > 1568 || size.height > 1568))) {
        return null;
      }
      const sized = await run(
        session,
        "eval",
        [clean ? "[innerWidth, innerHeight, location.href]" : "[innerWidth, innerHeight]"],
        5,
      );
      const inner = (sized.data as { result?: unknown } | null)?.result;
      const viewport =
        Array.isArray(inner) && typeof inner[0] === "number" && typeof inner[1] === "number"
          ? { width: inner[0], height: inner[1] }
          : size;
      const url =
        Array.isArray(inner) && typeof inner[2] === "string" && /^https?:/.test(inner[2]) ? inner[2] : undefined;
      const annotations = clean ? [] : ((shot.data as { annotations?: unknown[] } | null)?.annotations ?? []);
      const marks = annotations.flatMap((a) => {
        const m = a as { ref?: string; number?: number; role?: string; name?: string; box?: Record<string, number> };
        if (!m.ref || !m.box) return [];
        return [
          {
            ref: m.ref.replace(/^@/, ""),
            number: m.number ?? 0,
            role: m.role ?? "",
            ...(m.name ? { name: m.name } : {}),
            box: { x: m.box.x ?? 0, y: m.box.y ?? 0, width: m.box.width ?? 0, height: m.box.height ?? 0 },
          },
        ];
      });
      return {
        data: Buffer.from(bytes).toString("base64"),
        width: size.width,
        height: size.height,
        viewport,
        marks,
        ...(url ? { url } : {}),
      };
    } catch (error) {
      options.log?.warn("server browser: capture failed", { error: String(error).slice(0, 200) });
      return null;
    } finally {
      rmSync(file, { force: true });
    }
  }

  /**
   * A piece's page worked on (doug-0010, addenda 2026-12-09): each page written to a file of its own with no network,
   * opened in a Chrome of its own that closes after; scripts run and elements are pictured. One piece at a time; null
   * when anything failed.
   */
  let working: Promise<unknown> = Promise.resolve();
  async function workOnce<T>(work: (page: PageWork) => Promise<T>): Promise<T | null> {
    const session = sessionOf(PAGE_KEY);
    const pagesDir = path.join(dir, "pages");
    mkdirSync(pagesDir, { recursive: true, mode: 0o700 });
    const files: string[] = [];
    const page: PageWork = {
      async open(html, scripts) {
        const file = path.join(pagesDir, `${randomUUID()}.html`);
        files.push(file);
        writeFileSync(file, withoutNetwork(html, scripts), { mode: 0o600 });
        const opened = await run(session, "open", [pathToFileURL(file).href], 60);
        if (!opened.success) {
          options.log?.warn("server browser: a piece didn't open", { error: opened.error?.slice(0, 200) });
        }
        return opened.success;
      },
      async eval(script) {
        const r = await run(session, "eval", ["-b", Buffer.from(script).toString("base64")], 60);
        if (!r.success) throw new Error(`the page's script failed: ${(r.error ?? "").slice(0, 300)}`);
        return (r.data as { result?: unknown } | null)?.result ?? null;
      },
      async shot(selector) {
        const file = path.join(pagesDir, `${randomUUID()}.png`);
        files.push(file);
        const r = await run(session, "screenshot", [selector, file], 30);
        if (!r.success || !existsSync(file)) return null;
        return new Uint8Array(readFileSync(file));
      },
    };
    try {
      return await work(page);
    } catch (error) {
      options.log?.warn("server browser: work on a piece failed", { error: String(error).slice(0, 200) });
      return null;
    } finally {
      for (const file of files) rmSync(file, { force: true });
      await closeSession(session);
    }
  }
  const pageWork = <T>(work: (page: PageWork) => Promise<T>): Promise<T | null> => {
    const turn = working.then(() => workOnce(work));
    working = turn.catch(() => null);
    return turn.catch(() => null);
  };

  return {
    pageWork,
    measurePage: (html: string, script: string) =>
      pageWork(async (page) => ((await page.open(html, true)) ? page.eval(script) : null)),
    link(key: string, orgId?: string): BrowserLink {
      const session = sessionOf(key);
      if (orgId) proxyOf.set(session, options.proxy.urlFor(orgId));
      return {
        act: (c) => act(session, c),
        async batch(commands) {
          const out: BrowserReply[] = [];
          for (const c of commands) {
            const r = await act(session, c);
            out.push(r);
            if (!r.ok && !c.tolerate) break;
          }
          return out;
        },
        capture: (opts) => capture(session, opts),
      };
    },
    async close() {
      for (const session of [...open.keys()]) await closeSession(session);
      await options.proxy.close();
    },
  };
}
