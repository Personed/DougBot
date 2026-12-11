import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Chromium launcher & CDP client for `meeting-bot` (docs/adr/doug-0126-meeting-bot.md).
 *
 * Security & policy invariants:
 * - Explicit own flag list that NEVER includes `AutomationControlled` (zero disguise).
 * - Forces WebRTC non-proxied UDP disabled in both flags and Chrome `Preferences`.
 * - Optionally attaches the static 1 FPS TALOS logo `.y4m` virtual camera file.
 * - Handles COOP/COEP renderer swaps (Microsoft Teams v2) by re-attaching CDP automatically.
 * - Strictly enforces per-platform allowed navigation hosts (no `file:`, `data:`, `chrome:`, popups, or downloads).
 */

export const FORBIDDEN_CHROME_FLAGS = ["AutomationControlled"] as const;

export const ALLOWED_PLATFORM_HOSTS: Record<"google_meet" | "microsoft_teams" | "fixture", RegExp[]> = {
  google_meet: [/^meet\.google\.com$/i, /^accounts\.google\.com$/i],
  microsoft_teams: [
    /^teams\.live\.com$/i,
    /^teams\.microsoft\.com$/i,
    /^login\.microsoftonline\.com$/i,
    /^login\.live\.com$/i,
  ],
  fixture: [/^127\.0\.0\.1$/i, /^localhost$/i],
};

export function isAllowedNavigationUrl(
  platform: "google_meet" | "microsoft_teams" | "fixture",
  rawUrl: string,
): boolean {
  if (rawUrl === "about:blank") return true;
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  const expectedProto = platform === "fixture" ? ["http:", "https:"] : ["https:"];
  if (!expectedProto.includes(u.protocol)) return false;
  return ALLOWED_PLATFORM_HOSTS[platform].some((re) => re.test(u.hostname));
}

export function buildMeetingChromeFlags(opts: {
  userDataDir: string;
  debugPort: number;
  proxyUrl: string;
  logoY4mPath?: string | null;
  lang?: string;
  /** Test-only for local loopback RTCPeerConnection fixture without TURN. Never true in production. */
  allowLocalUdpForTest?: boolean;
}): string[] {
  const flags = [
    `--user-data-dir=${opts.userDataDir}`,
    `--remote-debugging-port=${opts.debugPort}`,
    `--proxy-server=${opts.proxyUrl}`,
    "--proxy-bypass-list=<-loopback>",
    ...(opts.allowLocalUdpForTest ? [] : ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"]),
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    ...(opts.logoY4mPath ? [`--use-file-for-fake-video-capture=${opts.logoY4mPath}`] : []),
    "--autoplay-policy=no-user-gesture-required",
    "--disable-notifications",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    `--lang=${opts.lang ?? "pt-BR"}`,
    "--window-size=1280,720",
    "about:blank",
  ];

  for (const flag of flags) {
    for (const forbidden of FORBIDDEN_CHROME_FLAGS) {
      if (flag.includes(forbidden)) {
        throw new Error(`Forbidden stealth flag in meeting-bot: ${flag}`);
      }
    }
  }
  return flags;
}

export class CdpClient {
  private ws: WebSocket;
  private id = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Set<(params: unknown) => void>>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
        method?: string;
        params?: unknown;
      };
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message ?? "CDP error"));
        else p.resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("CDP websocket error")), { once: true });
    });
    return new CdpClient(ws);
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.id;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method: string, fn: (params: unknown) => void) {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(fn);
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const res = await this.send<{ result?: { value?: T }; exceptionDetails?: { text?: string } }>("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Page eval error: ${res.exceptionDetails.text ?? "exception"}`);
    }
    return res.result?.value as T;
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

export async function getProcessTreePssMb(rootPid: number): Promise<number> {
  const proc = Bun.spawn(["ps", "-eo", "pid,ppid"], { stdout: "pipe" });
  const text = await new Response(proc.stdout).text();
  const children = new Map<number, number[]>();
  for (const line of text.trim().split("\n").slice(1)) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid) continue;
    const list = children.get(ppid ?? 0) ?? [];
    list.push(pid);
    children.set(ppid ?? 0, list);
  }
  let totalPssKb = 0;
  const stack = [rootPid];
  const seen = new Set<number>();
  while (stack.length > 0) {
    const p = stack.pop()!;
    if (seen.has(p)) continue;
    seen.add(p);
    try {
      const smaps = readFileSync(`/proc/${p}/smaps_rollup`, "utf8");
      const m = /^Pss:\s+(\d+)\s+kB/m.exec(smaps);
      if (m?.[1]) totalPssKb += Number(m[1]);
    } catch {}
    for (const c of children.get(p) ?? []) stack.push(c);
  }
  return Math.round((totalPssKb / 1024) * 10) / 10;
}

export interface BrowserHandle {
  eval<T = unknown>(expression: string): Promise<T>;
  navigate(url: string): Promise<void>;
  reload(): Promise<void>;
  pssMb(): Promise<number>;
  close(): Promise<void>;
}

async function waitForPageWs(port: number, timeoutMs = 15_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = (await res.json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
        const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
      }
    } catch {}
    await Bun.sleep(200);
  }
  throw new Error("Timed out waiting for Chrome DevTools");
}

export async function launchMeetingBrowser(opts: {
  chromeBin?: string;
  proxyUrl: string;
  proxyUser: string;
  proxyPass: string;
  displayNum: number;
  debugPort: number;
  pulseSink?: string;
  logoY4mPath?: string | null;
  preloadScript?: string;
  allowLocalUdpForTest?: boolean;
}): Promise<BrowserHandle> {
  const userDataDir = mkdtempSync(join(tmpdir(), "talos-meeting-"));
  const defaultProfile = join(userDataDir, "Default");
  mkdirSync(defaultProfile, { recursive: true });
  writeFileSync(
    join(defaultProfile, "Preferences"),
    JSON.stringify({
      ...(opts.allowLocalUdpForTest
        ? {}
        : {
            webrtc: {
              ip_handling_policy: "disable_non_proxied_udp",
              multiple_routes_enabled: false,
              nonproxied_udp_enabled: false,
            },
          }),
      download: { prompt_for_download: false, directory_upgrade: false },
      protocol_handler: { excluded_schemes: { msteams: true, ms_teams: true } },
    }),
  );

  const xvfb = Bun.spawn(["Xvfb", `:${opts.displayNum}`, "-screen", "0", "1280x720x24", "-nolisten", "tcp"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  await Bun.sleep(400);

  const chromeBin = opts.chromeBin || process.env.CHROME_BIN || "google-chrome";
  const flags = buildMeetingChromeFlags({
    userDataDir,
    debugPort: opts.debugPort,
    proxyUrl: opts.proxyUrl,
    logoY4mPath: opts.logoY4mPath,
    allowLocalUdpForTest: opts.allowLocalUdpForTest,
  });

  const chrome = Bun.spawn([chromeBin, ...flags], {
    env: {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: userDataDir,
      DISPLAY: `:${opts.displayNum}`,
      LANG: "pt_BR.UTF-8",
      XDG_CONFIG_HOME: join(userDataDir, "config"),
      XDG_CACHE_HOME: join(userDataDir, "cache"),
      ...(opts.pulseSink ? { PULSE_SINK: opts.pulseSink } : {}),
    },
    stdout: "ignore",
    stderr: "ignore",
  });

  let cdp: CdpClient | null = null;
  const attach = async () => {
    cdp?.close();
    const wsUrl = await waitForPageWs(opts.debugPort);
    const client = await CdpClient.connect(wsUrl);
    await client.send("Page.enable");
    await client.send("Runtime.enable");
    await client.send("Network.enable");
    await client.send("Page.setDownloadBehavior", { behavior: "deny" }).catch(() => {});
    await client.send("Fetch.enable", { handleAuthRequests: true });
    client.on("Fetch.authRequired", (params) => {
      const p = params as { requestId: string; authChallenge?: { source?: string } };
      if (p.authChallenge?.source === "Proxy") {
        void client.send("Fetch.continueWithAuth", {
          requestId: p.requestId,
          authChallengeResponse: { response: "ProvideCredentials", username: opts.proxyUser, password: opts.proxyPass },
        });
      } else {
        void client.send("Fetch.continueWithAuth", {
          requestId: p.requestId,
          authChallengeResponse: { response: "CancelAuth" },
        });
      }
    });
    client.on("Fetch.requestPaused", (params) => {
      const p = params as { requestId: string };
      void client.send("Fetch.continueRequest", { requestId: p.requestId });
    });
    if (opts.preloadScript) {
      await client.send("Page.addScriptToEvaluateOnNewDocument", { source: opts.preloadScript });
    }
    cdp = client;
    return client;
  };

  await attach();

  return {
    async eval<T = unknown>(expression: string): Promise<T> {
      try {
        return await cdp!.eval<T>(expression);
      } catch (err) {
        if (String(err).includes("Not attached") || String(err).includes("closed")) {
          await attach();
          return await cdp!.eval<T>(expression);
        }
        throw err;
      }
    },
    async navigate(url: string) {
      await cdp!.send("Page.navigate", { url });
    },
    async reload() {
      await cdp!.send("Page.reload", { ignoreCache: true });
    },
    async pssMb() {
      return getProcessTreePssMb(chrome.pid);
    },
    async close() {
      cdp?.close();
      try {
        chrome.kill();
      } catch {}
      try {
        xvfb.kill();
      } catch {}
      await Bun.sleep(250);
      rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}
