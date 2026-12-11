import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CookieEntry,
  cookieFor,
  cookiesHeaderFor,
  dropForOrigin,
  isLoopbackHost,
  removeWhere,
  setCookieJar,
  setCookieJarFor,
} from "../electron/main/cookies";
import { resetHooks } from "../electron/main/hooks";
import { configurePaths } from "../electron/main/paths";
import * as servers from "../electron/main/servers";
import { partitionFor, resetSessions, setIsHereForSessions } from "../electron/main/sessions";

const MAIN = join(import.meta.dir, "../electron/main");
const read = (file: string) => readFileSync(join(MAIN, file), "utf8");

// A crash report of the Tauri shell's 0.8.15 on macOS: the app aborted on the main thread in the web view's
// `ns_window()`, reached from the cookie reader, which ran every time the workspaces were asked. A web view out of its
// window at that moment took the whole app down. Electron's session answers on its own, with no window and no native call.
describe("the cookies are the default session's, read and removed without a window", () => {
  // A server on another loopback port has a session of its own (docs/adr/doug-0156-desktop-multi-server-windows.md):
  // only `sessions.ts` names one, from the origin, and every other file asks it for the session a server's pages use.
  test("they are Electron's default session's jar: a partition only where sessions.ts names it", () => {
    const cookies = read("cookies.ts");
    expect(cookies).toContain("session.defaultSession.cookies");
    for (const file of readdirSync(MAIN).filter((f) => f.endsWith(".ts") && f !== "sessions.ts")) {
      const source = read(file);
      expect({ file, partition: /fromPartition|partition:\s*["'`]/.test(source) }).toEqual({ file, partition: false });
    }
    expect(read("sessions.ts")).toContain("session.fromPartition(partition)");
    // Reading and removing go through the jar, never through a window's web contents or a native call.
    expect(cookies).not.toMatch(/webContents|getNativeWindowHandle|koffi|BrowserWindow/);
  });

  // The app's own windows never ask for a session; a server window takes the one `sessions.ts` names for its server.
  test("the app's windows use the default session, and a server window only the one its server's origin names", () => {
    for (const file of ["ui-windows.ts", "notch.ts"]) {
      expect(read(file)).not.toMatch(/partition|session:\s|incognito|fromPartition/);
    }
    for (const file of ["main-window.ts", "cover.ts"]) {
      expect(read(file)).not.toMatch(/session:\s|incognito|fromPartition/);
    }
    expect(read("main-window.ts")).toContain("sessions.partitionFor(origin)");
  });
});

describe("which cookie goes with a request", () => {
  const url = (text: string) => new URL(text);

  test("the same host, or the parent domain the cookie names", () => {
    expect(cookieFor("app.example.com", false, "/", url("https://app.example.com/org/x"))).toBe(true);
    expect(cookieFor(".example.com", false, "/", url("https://app.example.com/"))).toBe(true);
    expect(cookieFor("example.com", false, "/", url("https://example.com/"))).toBe(true);
    // A host that only ends in the same letters is another host.
    expect(cookieFor("example.com", false, "/", url("https://evilexample.com/"))).toBe(false);
    expect(cookieFor("example.com", false, "/", url("https://example.com.evil.net/"))).toBe(false);
    expect(cookieFor("app.example.com", false, "/", url("https://example.com/"))).toBe(false);
    expect(cookieFor(undefined, false, "/", url("https://example.com/"))).toBe(false);
  });

  test("an IP address matches itself and never a parent domain, a port or not", () => {
    expect(cookieFor("127.0.0.1", false, "/", url("http://127.0.0.1:4310/"))).toBe(true);
    // Cookies are per host, not per port: another server on this computer sees them too.
    expect(cookieFor("127.0.0.1", false, "/", url("http://127.0.0.1:3000/"))).toBe(true);
    expect(cookieFor("0.0.1", false, "/", url("http://127.0.0.1:4310/"))).toBe(false);
    expect(cookieFor("1", false, "/", url("http://127.0.0.1:4310/"))).toBe(false);
    expect(cookieFor("::1", false, "/", url("http://[::1]:4310/"))).toBe(true);
    expect(cookieFor("100.101.102.103", false, "/", url("http://100.101.102.103/"))).toBe(true);
    expect(cookieFor("101.102.103", false, "/", url("http://100.101.102.103/"))).toBe(false);
  });

  test("a secure cookie goes over https, and on this computer over http too: nowhere else", () => {
    expect(cookieFor("example.com", true, "/", url("https://example.com/"))).toBe(true);
    expect(cookieFor("example.com", true, "/", url("http://example.com/"))).toBe(false);
    expect(cookieFor("127.0.0.1", true, "/", url("http://127.0.0.1:4310/"))).toBe(true);
    expect(cookieFor("localhost", true, "/", url("http://localhost:3000/"))).toBe(true);
    expect(cookieFor("::1", true, "/", url("http://[::1]:4310/"))).toBe(true);
    // Only the loopback is this computer's: a private address elsewhere is not.
    expect(cookieFor("192.168.0.4", true, "/", url("http://192.168.0.4/"))).toBe(false);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("127.8.9.10")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("128.0.0.1")).toBe(false);
    expect(isLoopbackHost("localhost.evil.net")).toBe(false);
  });

  test("a cookie's path is a prefix of the request's", () => {
    expect(cookieFor("example.com", false, "/api", url("https://example.com/api/me"))).toBe(true);
    expect(cookieFor("example.com", false, "/api", url("https://example.com/org"))).toBe(false);
    expect(cookieFor("example.com", false, undefined, url("https://example.com/org"))).toBe(true);
  });
});

/** A jar that remembers what was asked of it. */
function jarWith(cookies: CookieEntry[]) {
  const removed: string[] = [];
  const kept = [...cookies];
  setCookieJar({
    get: async () => kept.map((c) => ({ ...c })),
    remove: async (address: string, name: string) => {
      removed.push(`${address} ${name}`);
      const at = kept.findIndex((c) => c.name === name && address.includes((c.domain ?? "").replace(/^\./, "")));
      if (at >= 0) kept.splice(at, 1);
    },
  });
  return { removed, kept };
}

const SESSION = (domain: string, secure = false): CookieEntry => ({
  name: `session-${domain}`,
  value: "x",
  domain,
  path: "/",
  secure,
});

describe("what the app asks of the jar", () => {
  afterEach(() => setCookieJar(null));

  test("the Cookie header is the window's cookies for that server, and for no other", async () => {
    jarWith([SESSION("a.example.com", true), SESSION("b.example.net", true), SESSION("127.0.0.1")]);
    expect(await cookiesHeaderFor(new URL("https://a.example.com/"))).toBe("session-a.example.com=x");
    expect(await cookiesHeaderFor(new URL("http://127.0.0.1:4310/"))).toBe("session-127.0.0.1=x");
    expect(await cookiesHeaderFor(new URL("https://c.example.org/"))).toBe("");
  });

  test("a server's cookies go, the others' stay, and a cookie that won't go changes nothing else", async () => {
    const { removed, kept } = jarWith([SESSION("a.example.com", true), SESSION("b.example.net", true)]);
    await dropForOrigin("https://a.example.com");
    expect(removed).toEqual(["https://a.example.com/ session-a.example.com"]);
    expect(kept.map((c) => c.domain)).toEqual(["b.example.net"]);
    setCookieJar({
      get: async () => [SESSION("a.example.com", true)],
      remove: async () => {
        throw new Error("no");
      },
    });
    await expect(removeWhere(() => true)).resolves.toBeUndefined();
  });

  test("with no session (before Electron is ready) there is nothing to read or remove", async () => {
    setCookieJar(null);
    expect(await cookiesHeaderFor(new URL("https://a.example.com/"))).toBe("");
    await expect(dropForOrigin("https://a.example.com")).resolves.toBeUndefined();
  });
});

describe("a server on this computer keeps its cookies when it leaves the list or signs out, and erasing takes them", () => {
  let home = "";
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "talos-cookies-"));
    const dir = join(home, "Library", "Application Support", "app.talos.desktop");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "servers.json"),
      JSON.stringify({ current: "https://a.example.com", servers: ["https://a.example.com", "http://127.0.0.1:4310"] }),
    );
    configurePaths({ home, platform: "darwin", env: {}, resources: null });
    // 4310 is the server here: it keeps the default session, whose cookies are shared by port.
    setIsHereForSessions((origin) => origin === "http://127.0.0.1:4310");
    servers.load();
  });
  afterEach(() => {
    configurePaths(null);
    resetHooks();
    setCookieJar(null);
    resetSessions();
    rmSync(home, { recursive: true, force: true });
  });

  test("another server on this computer has a jar of its own, and its cookies go with it (ADR doug-0156)", async () => {
    writeFileSync(
      join(home, "Library", "Application Support", "app.talos.desktop", "servers.json"),
      JSON.stringify({ current: "https://a.example.com", servers: ["https://a.example.com", "http://127.0.0.1:5173"] }),
    );
    servers.load();
    const { removed } = jarWith([SESSION("a.example.com", true)]);
    const own: string[] = [];
    setCookieJarFor(partitionFor("http://127.0.0.1:5173"), {
      get: async () => [SESSION("127.0.0.1")],
      remove: async (address: string, name: string) => {
        own.push(`${address} ${name}`);
      },
    });
    await servers.removeServer("http://127.0.0.1:5173");
    expect(own).toEqual(["http://127.0.0.1/ session-127.0.0.1"]);
    expect(removed).toEqual([]);
    setCookieJarFor(partitionFor("http://127.0.0.1:5173"), null);
  });

  test("removing the loopback server deletes no cookie (they are shared by port), a public one's go", async () => {
    const { removed } = jarWith([SESSION("a.example.com", true), SESSION("127.0.0.1")]);
    await servers.removeServer("http://127.0.0.1:4310");
    expect(removed).toEqual([]);
    await servers.removeServer("https://a.example.com");
    expect(removed).toEqual(["https://a.example.com/ session-a.example.com"]);
  });

  test("signing out of the loopback server deletes no cookie either; of a public one, its cookies go", async () => {
    const { removed } = jarWith([SESSION("a.example.com", true), SESSION("127.0.0.1")]);
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return new Response("{}");
    }) as typeof fetch;
    try {
      await servers.signOut("http://127.0.0.1:4310");
      expect(removed).toEqual([]);
      await servers.signOut("https://a.example.com");
      expect(removed).toEqual(["https://a.example.com/ session-a.example.com"]);
      // The server itself ends the session first.
      expect(asked).toEqual(["http://127.0.0.1:4310/api/auth/sign-out", "https://a.example.com/api/auth/sign-out"]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("erase and start over drops the cookies of every address of the server here, the loopback one too", () => {
    const local = read("local-server.ts");
    // Its addresses: the public one and the loopback one, read while the folder is there.
    expect(local).toMatch(/const list = addresses\(\);/);
    expect(local).toMatch(/\[publicUrl\(\), port === null \? null : loopbackUrl\(port\)\]/);
    // Dropped for each of them, whichever kind (the removal's own skip for the loopback is in `servers.removeServer`).
    expect(local).toMatch(/for \(const origin of list\) await servers\.dropCookies\(origin\);/);
    expect(read("servers.ts")).toContain(
      "export const dropCookies = (origin: string): Promise<void> => dropForOrigin(origin);",
    );
  });
});
