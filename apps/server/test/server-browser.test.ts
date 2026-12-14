import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import os from "node:os";
import path from "node:path";
import { createFakeUpstreamProxy } from "@talos/adapters";
import {
  agentBrowserEnv,
  createServerBrowser,
  findAgentBrowser,
  pagePolicy,
  parseAnswer,
  sessionOf,
  webAddress,
  withoutNetwork,
} from "../src/server-browser/driver";
import { type BrowserProxy, forwardedHead, startBrowserProxy, targetOf } from "../src/server-browser/proxy";

/** The Doug's browser on the server (docs/adr/doug-0062-doug-server-browser.md): its proxy and its driver. */

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
});

/** Sends `head` to the proxy and reads its whole answer (it closes after a refusal). */
async function ask(proxy: BrowserProxy, head: string): Promise<string> {
  const port = Number(new URL(proxy.url).port);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    let heard = "";
    socket.on("data", (d) => {
      heard += d.toString();
    });
    socket.on("end", () => resolve(heard));
    socket.on("error", reject);
    socket.write(head);
  });
}

const auth = (proxy: BrowserProxy) => {
  const u = new URL(proxy.url);
  return `Proxy-Authorization: Basic ${Buffer.from(`${u.username}:${u.password}`).toString("base64")}`;
};

test("a CONNECT and an absolute http request name their host and port; nothing else does", () => {
  expect(targetOf("CONNECT", "example.com:443")).toEqual({ host: "example.com", port: 443 });
  expect(targetOf("CONNECT", "[::1]:443")).toEqual({ host: "::1", port: 443 });
  expect(targetOf("GET", "http://Example.com/a?b=1")).toEqual({ host: "example.com", port: 80, path: "/a?b=1" });
  expect(targetOf("GET", "/relative")).toBeNull();
  expect(targetOf("GET", "ftp://example.com/")).toBeNull();
  expect(targetOf("GET", "http://user:pw@example.com/")).toBeNull();
});

test("a forwarded request loses the proxy's credentials and closes after its answer", () => {
  const head = forwardedHead(
    ["GET http://a.test/x HTTP/1.1", "Host: a.test", "Proxy-Authorization: Basic abc", "Connection: keep-alive"],
    "/x",
  );
  expect(head).toBe("GET /x HTTP/1.1\r\nHost: a.test\r\nConnection: close\r\n\r\n");
});

test("the proxy asks for its password, and never connects to a private address", async () => {
  const connected: string[] = [];
  const proxy = await startBrowserProxy({
    resolve: async (host) => (host === "inside.test" ? ["10.0.0.5"] : ["93.184.215.14"]),
    connectTo: (address, port) => {
      connected.push(`${address}:${port}`);
      return connect({ host: "127.0.0.1", port: 9 });
    },
  });
  cleanup.push(() => proxy.close());
  expect(await ask(proxy, "CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n")).toStartWith(
    "HTTP/1.1 407",
  );
  for (const target of ["127.0.0.1:443", "localhost:443", "169.254.169.254:80", "inside.test:443", "[::1]:443"]) {
    const answer = await ask(proxy, `CONNECT ${target} HTTP/1.1\r\n${auth(proxy)}\r\n\r\n`);
    expect(answer).toStartWith("HTTP/1.1 403");
  }
  expect(await ask(proxy, `CONNECT example.com:22 HTTP/1.1\r\n${auth(proxy)}\r\n\r\n`)).toStartWith("HTTP/1.1 403");
  expect(connected).toEqual([]);
});

test("a public host is reached at the address that was checked", async () => {
  const upstream = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, data) {
        if (data.toString().startsWith("GET /hello")) socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi");
      },
    },
  });
  cleanup.push(() => upstream.stop(true));
  const connected: string[] = [];
  const proxy = await startBrowserProxy({
    resolve: async () => ["93.184.215.14"],
    connectTo: (address, port) => {
      connected.push(`${address}:${port}`);
      return connect({ host: "127.0.0.1", port: upstream.port });
    },
  });
  cleanup.push(() => proxy.close());
  const answer = await ask(
    proxy,
    `GET http://example.com/hello HTTP/1.1\r\nHost: example.com\r\n${auth(proxy)}\r\n\r\n`,
  );
  expect(answer).toContain("hi");
  expect(connected).toEqual(["93.184.215.14:80"]);
});

test("session names fit a socket's path; only web addresses open; answers are read from the last JSON line", () => {
  expect(sessionOf("org:doug:person")).toMatch(/^d[0-9a-f]{20}$/);
  expect(sessionOf("a")).not.toBe(sessionOf("b"));
  expect(webAddress("https://a.test/")).toBe(true);
  for (const bad of [
    "file:///etc/passwd",
    "chrome://settings",
    "javascript:alert(1)",
    "data:text/html,x",
    "https://u:p@a.test/",
  ])
    expect(webAddress(bad)).toBe(false);
  expect(parseAnswer('warning\n{"success":true,"data":{"a":1}}', "", 0)).toEqual({ success: true, data: { a: 1 } });
  expect(parseAnswer("", "Chrome failed to start\n", 1)).toEqual({
    success: false,
    data: null,
    error: "Chrome failed to start",
  });
});

test("the driver runs only the screen layer's commands, with this server's environment left out", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "srvbrowser-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const calls: { args: string[]; env: Record<string, string> }[] = [];
  process.env.DOUG_TEST_SECRET = "must-not-leak";
  cleanup.push(() => {
    delete process.env.DOUG_TEST_SECRET;
  });
  const browser = createServerBrowser({
    bin: "/bin/false",
    dir,
    proxy: {
      url: "http://talos:pw@127.0.0.1:1",
      urlFor: (o) => `http://o.${o}:pw@127.0.0.1:1`,
      close: async () => {},
    },
    maxSessions: 1,
    spawn: async (args, env) => {
      calls.push({ args, env });
      return { success: true, data: {} };
    },
  });
  const link = browser.link("org:doug:ana");
  expect(await link.act({ command: "open", args: ["file:///etc/passwd"], timeoutSeconds: 5 })).toMatchObject({
    ok: false,
  });
  expect(await link.act({ command: "screenshot", args: ["/etc/x.png"], timeoutSeconds: 5 })).toMatchObject({
    ok: false,
  });
  expect(
    await link.act({ command: "open", args: ["https://a.test", "--cdp", "9222"], timeoutSeconds: 5 }),
  ).toMatchObject({
    ok: false,
  });
  expect(calls).toEqual([]);
  expect(await link.act({ command: "wait", args: ["--load", "domcontentloaded"], timeoutSeconds: 5 })).toEqual({
    ok: true,
    data: {},
  });
  const [first] = calls;
  expect(first?.args).toContain("--proxy");
  expect(first?.args.slice(-3)).toEqual(["wait", "--load", "domcontentloaded"]);
  expect(Object.values(first?.env ?? {})).not.toContain("must-not-leak");
  expect(Object.keys(first?.env ?? {}).sort()).toEqual(
    ["AGENT_BROWSER_HEADLESS", "AGENT_BROWSER_NO_WEBMCP", "AGENT_BROWSER_SOCKET_DIR", "HOME", "PATH"].sort(),
  );
  // A second person's browser past the limit closes the first one's Chrome.
  await browser.link("org:doug:bia").act({ command: "snapshot", args: [], timeoutSeconds: 5 });
  expect(calls.some((c) => c.args.join(" ") === `--session ${sessionOf("org:doug:ana")} --json close`)).toBe(true);
});

test("a clean capture is a full-page PNG with its address, not an annotated judge image", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dbb-capture-"));
  const calls: string[][] = [];
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const size = new DataView(png.buffer);
  size.setUint32(16, 800);
  size.setUint32(20, 600);
  const browser = createServerBrowser({
    bin: "agent-browser",
    dir,
    proxy: { url: "http://u:p@127.0.0.1:1", urlFor: () => "http://u:p@127.0.0.1:1", close: async () => {} },
    maxSessions: 1,
    spawn: async (args) => {
      calls.push(args);
      const command = args[args.indexOf("--json") + 1];
      if (command === "screenshot") {
        expect(args).toContain("--full");
        expect(args).not.toContain("--annotate");
        await Bun.write(args[args.indexOf("screenshot") + 1] ?? "", png);
      }
      if (command === "eval") return { success: true, data: { result: [800, 600, "https://shop.example/catalog"] } };
      return { success: true, data: {} };
    },
  });
  cleanup.push(async () => {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const shot = await browser.link("org:agent:shared").capture({ clean: true, fullPage: true });
  expect(shot).toMatchObject({
    width: 800,
    height: 600,
    viewport: { width: 800, height: 600 },
    url: "https://shop.example/catalog",
  });
  expect(shot?.data).toBe(Buffer.from(png).toString("base64"));
  expect(shot?.marks).toEqual([]);
  expect(calls.some((args) => args.includes("screenshot"))).toBe(true);
});

test("the image ships the agent-browser release the runner pins, checked by its hash", async () => {
  const { AGENT_BROWSER_SHA256, AGENT_BROWSER_VERSION } = await import("@talos/adapters");
  const dockerfile = await Bun.file(path.join(import.meta.dir, "../../../Dockerfile")).text();
  expect(dockerfile).toContain(`/releases/download/v${AGENT_BROWSER_VERSION}/agent-browser-`);
  expect(dockerfile).toContain(`target=linux-x64; sha=${AGENT_BROWSER_SHA256["linux-x64"]}`);
  expect(dockerfile).toContain(`target=linux-arm64; sha=${AGENT_BROWSER_SHA256["linux-arm64"]}`);
});

test("a workspace's session leaves through its fixed IP (doug-0075); the shared user and a failure go the own way", async () => {
  const fixed = createFakeUpstreamProxy("socks5");
  cleanup.push(() => void fixed.close());
  const fixedIp = await fixed.upstream();
  const own: string[] = [];
  const orgId = "11111111-2222-3333-4444-555555555555";
  const proxy = await startBrowserProxy({
    resolve: async () => ["93.184.215.14"],
    connectTo: (address, port) => {
      if (address === "127.0.0.1") return connect({ host: address, port });
      own.push(`${address}:${port}`);
      return connect({ host: "127.0.0.1", port: 9 });
    },
    upstream: async (id) => (id === orgId ? fixedIp : null),
  });
  cleanup.push(() => proxy.close());
  const as = (url: string) => {
    const u = new URL(url);
    return `Proxy-Authorization: Basic ${Buffer.from(`${u.username}:${u.password}`).toString("base64")}`;
  };
  const socket = connect({ host: "127.0.0.1", port: Number(new URL(proxy.url).port) });
  cleanup.push(() => void socket.destroy());
  let heard = "";
  socket.on("data", (d) => {
    heard += d.toString();
  });
  socket.write(`CONNECT loja.com.br:443 HTTP/1.1\r\n${as(proxy.urlFor(orgId))}\r\n\r\n`);
  for (let i = 0; i < 200 && !heard.includes("\r\n\r\n"); i++) await Bun.sleep(5);
  expect(heard).toStartWith("HTTP/1.1 200");
  expect(fixed.seen).toEqual([{ host: "loja.com.br", port: 443 }]);
  expect(own).toEqual([]);
  // Another workspace, or a made-up user, never borrows it.
  expect(
    await ask(
      proxy,
      `CONNECT loja.com.br:443 HTTP/1.1\r\n${as(proxy.urlFor("99999999-2222-3333-4444-555555555555"))}\r\n\r\n`,
    ),
  ).not.toStartWith("HTTP/1.1 200 Connection");
  expect(fixed.seen).toHaveLength(1);
  const forged = `Proxy-Authorization: Basic ${Buffer.from(`o.${orgId}:wrong`).toString("base64")}`;
  expect(await ask(proxy, `CONNECT loja.com.br:443 HTTP/1.1\r\n${forged}\r\n\r\n`)).toStartWith("HTTP/1.1 407");
});

test("the driver reads a field's attribute (ADR 0144 §12) and nothing else with `get`", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dbb-get-"));
  const ran: string[][] = [];
  const browser = createServerBrowser({
    bin: "agent-browser",
    dir,
    proxy: { url: "http://u:p@127.0.0.1:1", urlFor: () => "http://u:p@127.0.0.1:1", close: async () => {} },
    maxSessions: 1,
    spawn: async (args) => {
      ran.push(args);
      return { success: true, data: { value: "password" } };
    },
  });
  cleanup.push(async () => {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const link = browser.link("person");
  const get = (args: string[]) => link.act({ command: "get", args, timeoutSeconds: 5 });
  expect(await get(["attr", "@e1", "type"])).toEqual({ ok: true, data: { value: "password" } });
  const before = ran.length;
  for (const args of [["url"], ["html", "body"], ["cdp-url"], ["attr", "@e1"]]) {
    expect((await get(args)).ok).toBe(false);
  }
  expect(ran).toHaveLength(before);
});

test("a piece's page is measured with no network, in a Chrome of its own, one at a time (doug-0010)", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dbb-measure-"));
  const ran: string[][] = [];
  const pages: string[] = [];
  let busy = 0;
  let overlapped = false;
  const browser = createServerBrowser({
    bin: "agent-browser",
    dir,
    proxy: { url: "http://u:p@127.0.0.1:1", urlFor: () => "http://u:p@127.0.0.1:1", close: async () => {} },
    maxSessions: 3,
    spawn: async (args) => {
      ran.push(args);
      const command = args[args.indexOf("--json") + 1];
      if (command === "open") {
        busy++;
        if (busy > 1) overlapped = true;
        const url = args.at(-1) ?? "";
        expect(url).toStartWith("file://");
        pages.push(readFileSync(new URL(url), "utf8"));
        await Bun.sleep(5);
        return { success: true, data: {} };
      }
      if (command === "eval") {
        busy--;
        const script = Buffer.from(args.at(-1) ?? "", "base64").toString();
        return { success: true, data: { result: { ran: script } } };
      }
      return { success: true, data: {} };
    },
  });
  cleanup.push(async () => {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const [a, b] = await Promise.all([
    browser.measurePage?.("<!doctype html><html><head><title>x</title></head><body>A</body></html>", "1 + 1"),
    browser.measurePage?.("<p>B</p>", "2 + 2"),
  ]);
  expect(a).toEqual({ ran: "1 + 1" });
  expect(b).toEqual({ ran: "2 + 2" });
  expect(overlapped).toBe(false);
  expect(pages[0]).toStartWith(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy"`);
  expect(pages[1]).toStartWith("<meta http-equiv");
  // Each page is gone and its Chrome closed once measured.
  expect(readdirSync(path.join(dir, "pages"))).toEqual([]);
  const session = sessionOf("design-check");
  expect(ran.filter((args) => args.join(" ") === `--session ${session} --json close`)).toHaveLength(2);
  expect(existsSync(dir)).toBe(true);
});

test("the policy keeps the doctype first and lets in only what the page carries", () => {
  expect(pagePolicy(true)).toStartWith("default-src 'none'");
  expect(pagePolicy(true)).not.toMatch(/https?:|\*/);
  expect(pagePolicy(true)).toContain("script-src 'unsafe-inline'");
  // An edit works on the page as written: its scripts never run.
  expect(pagePolicy(false)).toContain("script-src 'none'");
  expect(withoutNetwork("<p>x</p>", false)).toContain("script-src 'none'");
  expect(withoutNetwork("<!DOCTYPE html>\n<p>x</p>")).toStartWith("<!DOCTYPE html><meta");
  expect(withoutNetwork("<html><HEAD lang=pt><title>t</title>")).toContain("<HEAD lang=pt><meta");
  expect(withoutNetwork("<header>x</header>")).toStartWith("<meta");
});

test("a piece is edited and pictured in one Chrome: scripts off then on, each picture read and removed", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dbb-work-"));
  const seen: string[] = [];
  const browser = createServerBrowser({
    bin: "agent-browser",
    dir,
    proxy: { url: "http://u:p@127.0.0.1:1", urlFor: () => "http://u:p@127.0.0.1:1", close: async () => {} },
    maxSessions: 3,
    spawn: async (args) => {
      const command = args[args.indexOf("--json") + 1] ?? "";
      if (command === "open") seen.push(readFileSync(new URL(args.at(-1) ?? ""), "utf8"));
      if (command === "screenshot") {
        const file = args.at(-1) ?? "";
        expect(args.at(-2)).toBe('[data-dd-shot="0"]');
        await Bun.write(file, new Uint8Array([1, 2, 3]));
      }
      if (command === "eval") return { success: false, data: null, error: "boom" };
      return { success: true, data: {} };
    },
  });
  cleanup.push(async () => {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const pictured = await browser.pageWork?.(async (page) => {
    await page.open("<p>a</p>", false);
    await page.open("<p>b</p>", true);
    return page.shot('[data-dd-shot="0"]');
  });
  expect(pictured).toEqual(new Uint8Array([1, 2, 3]));
  expect(seen[0]).toContain("script-src 'none'");
  expect(seen[1]).toContain("script-src 'unsafe-inline'");
  expect(readdirSync(path.join(dir, "pages"))).toEqual([]);
  // A script that fails ends the work with nothing.
  expect(await browser.pageWork?.((page) => page.eval("1"))).toBeNull();
});

test("agent-browser: the option, a copy beside the running program, the image's, then the PATH (.exe on Windows)", () => {
  const on = (files: string[], programs: Record<string, string> = {}, platform: NodeJS.Platform = "linux") => ({
    platform,
    exists: (file: string) => files.includes(file),
    which: (name: string) => programs[name] ?? null,
  });
  const linux = { execPath: "/opt/dougbot/runtime/bun", argv1: "/opt/dougbot/server/native.js" };
  expect(findAgentBrowser("/set/agent-browser", { ...linux, ...on(["/set/agent-browser"]) })).toBe(
    "/set/agent-browser",
  );
  // The native package's bin/, one up from its Bun.
  expect(
    findAgentBrowser("/nowhere", {
      ...linux,
      ...on(["/opt/dougbot/bin/agent-browser", "/usr/local/bin/agent-browser"]),
    }),
  ).toBe("/opt/dougbot/bin/agent-browser");
  expect(findAgentBrowser(undefined, { ...linux, ...on(["/usr/local/bin/agent-browser"]) })).toBe(
    "/usr/local/bin/agent-browser",
  );
  expect(
    findAgentBrowser(undefined, { ...linux, ...on([], { "agent-browser": "/home/a/.bun/bin/agent-browser" }) }),
  ).toBe("/home/a/.bun/bin/agent-browser");
  expect(findAgentBrowser(undefined, { ...linux, ...on([]) })).toBeNull();
  // The desktop app's server: its Bun is the app's runner, in the app's own bin/.
  const app = "C:\\Program Files\\DougBot\\resources\\bin";
  expect(
    findAgentBrowser(undefined, {
      execPath: `${app}\\agentes-runner.exe`,
      argv1: "C:\\Users\\ana\\.agentes\\app\\1\\server\\native.js",
      ...on([`${app}\\agent-browser.exe`], {}, "win32"),
    }),
  ).toBe(`${app}\\agent-browser.exe`);
  expect(
    findAgentBrowser(undefined, {
      execPath: "C:\\bun\\bun.exe",
      argv1: undefined,
      ...on([], { "agent-browser.exe": "C:\\tools\\agent-browser.exe" }, "win32"),
    }),
  ).toBe("C:\\tools\\agent-browser.exe");
});

test("agent-browser's environment: the same few keys on a Mac and Linux, Windows' folders inside its own", () => {
  const secrets = { DATABASE_URL: "postgres://secret", DOUGBOT_SECRET: "s3cret", PATH: "/usr/bin" };
  const posix = agentBrowserEnv({ dir: "/var/b", sockets: "/tmp/dbb-1", platform: "darwin", env: secrets });
  expect(posix).toEqual({
    PATH: "/usr/bin",
    HOME: "/var/b/home",
    AGENT_BROWSER_SOCKET_DIR: "/tmp/dbb-1",
    AGENT_BROWSER_HEADLESS: "1",
    AGENT_BROWSER_NO_WEBMCP: "1",
  });
  expect(
    agentBrowserEnv({ dir: "/var/b", sockets: "/s", chrome: "/c/chrome", platform: "linux", env: secrets })
      .AGENT_BROWSER_EXECUTABLE_PATH,
  ).toBe("/c/chrome");
  const win = agentBrowserEnv({
    dir: "C:\\Temp\\dougbot-browser",
    sockets: "C:\\Temp\\dbb-0",
    chrome: "C:\\Chrome\\chrome.exe",
    platform: "win32",
    env: {
      ...secrets,
      Path: "C:\\Windows",
      SystemRoot: "C:\\Windows",
      windir: "C:\\Windows",
      ComSpec: "C:\\Windows\\cmd.exe",
      PATHEXT: ".EXE",
      USERPROFILE: "C:\\Users\\ana",
      APPDATA: "C:\\Users\\ana\\AppData\\Roaming",
    },
  });
  const home = "C:\\Temp\\dougbot-browser\\home";
  expect(win).toEqual({
    PATH: "/usr/bin",
    HOME: home,
    AGENT_BROWSER_SOCKET_DIR: "C:\\Temp\\dbb-0",
    AGENT_BROWSER_HEADLESS: "1",
    AGENT_BROWSER_NO_WEBMCP: "1",
    AGENT_BROWSER_EXECUTABLE_PATH: "C:\\Chrome\\chrome.exe",
    USERPROFILE: home,
    LOCALAPPDATA: `${home}\\AppData\\Local`,
    APPDATA: `${home}\\AppData\\Roaming`,
    TEMP: "C:\\Temp\\dougbot-browser\\temp",
    TMP: "C:\\Temp\\dougbot-browser\\temp",
    SYSTEMROOT: "C:\\Windows",
    WINDIR: "C:\\Windows",
    COMSPEC: "C:\\Windows\\cmd.exe",
    PATHEXT: ".EXE",
  });
  expect(Object.values(win)).not.toContain("s3cret");
});

test("the Chrome found at boot is the one agent-browser starts", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dbb-chrome-"));
  const envs: Record<string, string>[] = [];
  const browser = createServerBrowser({
    bin: "agent-browser",
    dir,
    chrome: "/opt/chrome/chrome",
    proxy: { url: "http://u:p@127.0.0.1:1", urlFor: () => "http://u:p@127.0.0.1:1", close: async () => {} },
    maxSessions: 1,
    spawn: async (_args, env) => {
      envs.push(env);
      return { success: true, data: {} };
    },
  });
  cleanup.push(async () => {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await browser.link("person").act({ command: "snapshot", args: [], timeoutSeconds: 5 });
  expect(envs[0]?.AGENT_BROWSER_EXECUTABLE_PATH).toBe("/opt/chrome/chrome");
  expect(envs[0]?.HOME).toBe(path.join(dir, "home"));
});
