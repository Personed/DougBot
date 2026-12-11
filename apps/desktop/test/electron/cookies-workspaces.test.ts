import { afterEach, describe, expect, test } from "bun:test";
import {
  type CookieEntry,
  type CookieJar,
  cookieFor,
  cookieHeader,
  cookiesHeaderFor,
  dropForOrigin,
  isLoopbackHost,
  setCookieJar,
} from "../../electron/main/cookies";
import * as w from "../../electron/main/workspaces";
import type { Org, ServerWorkspaces } from "../../electron/shared/types";

afterEach(() => setCookieJar(null));

describe("the window's cookies a server gets", () => {
  const url = (u: string) => new URL(u);
  test("the browser's rule, enough for our servers", () => {
    // The server on this computer, by its IP address.
    expect(cookieFor("127.0.0.1", false, "/", url("http://127.0.0.1:4310"))).toBe(true);
    expect(cookieFor("localhost", true, "/", url("http://localhost:3000"))).toBe(true);
    expect(cookieFor(".exemplo.com.br", true, "/", url("https://agentes.exemplo.com.br"))).toBe(true);
    expect(cookieFor("agentes.exemplo.com.br", true, undefined, url("https://agentes.exemplo.com.br/x"))).toBe(true);
    // Another host, a secure cookie over plain http elsewhere, another path: not sent.
    expect(cookieFor("agentes-1.tail1234.ts.net", true, "/", url("https://agentes.tail1234.ts.net"))).toBe(false);
    expect(cookieFor("chat.example.com", true, "/", url("http://chat.example.com"))).toBe(false);
    expect(cookieFor("127.0.0.1", false, "/api/auth", url("http://127.0.0.1:4310/"))).toBe(false);
    expect(cookieFor(undefined, false, "/", url("http://127.0.0.1:4310"))).toBe(false);
    // An IP address never takes a parent domain's cookie.
    expect(cookieFor("0.0.1", false, "/", url("http://127.0.0.1:4310"))).toBe(false);
    expect(cookieFor("::1", false, "/", url("http://[::1]:4310"))).toBe(true);
  });

  test("this computer's own addresses", () => {
    for (const host of ["localhost", "127.0.0.1", "127.9.9.9", "[::1]", "::1"]) expect(isLoopbackHost(host)).toBe(true);
    for (const host of ["127.evil.example", "127.0.0.1.evil.example", "128.0.0.1", "example.com", "[::2]"]) {
      expect(isLoopbackHost(host)).toBe(false);
    }
  });

  test("the Cookie header leaves out what could break a request", () => {
    const header = cookieHeader([
      ["__Secure-better-auth.session_token", "abc.def"],
      ["x", "a;b"],
      ["", "v"],
      ["theme", "dark"],
      ["ctl", "a\nb"],
    ]);
    expect(header).toBe("__Secure-better-auth.session_token=abc.def; theme=dark");
  });

  test("read from the session's jar for one server, and removed from it", async () => {
    const jar: CookieEntry[] = [
      { name: "s", value: "1", domain: "127.0.0.1", path: "/", secure: false },
      { name: "t", value: "2", domain: ".talos.app", path: "/", secure: true },
      { name: "u", value: "3", domain: "other.example", path: "/", secure: true },
    ];
    const removed: Array<[string, string]> = [];
    const fake: CookieJar = {
      get: async () => jar.filter((c) => !removed.some(([, name]) => name === c.name)),
      remove: async (u, name) => void removed.push([u, name]),
    };
    setCookieJar(fake);
    expect(await cookiesHeaderFor(url("http://127.0.0.1:4310"))).toBe("s=1");
    expect(await cookiesHeaderFor(url("https://talos.app"))).toBe("t=2");
    await dropForOrigin("https://talos.app");
    expect(removed).toEqual([["https://talos.app/", "t"]]);
    expect(await cookiesHeaderFor(url("https://talos.app"))).toBe("");
  });
});

const org = (id: string, unread: number): Org => ({
  id,
  name: id.toUpperCase(),
  logo: null,
  unread,
  waiting: 0,
  pair: false,
});
const server = (s: string, signedIn: boolean, orgs: Org[]): ServerWorkspaces => ({
  server: s,
  signedIn,
  orgs,
  here: false,
  agentsHere: false,
});

describe("workspaces across servers", () => {
  test("workspaces from /me", () => {
    const me = {
      organizations: [
        { id: "o-1", name: "  Acme ", logo: "/api/app/org-logos/o-1/a.png", permissions: ["post", "pair_computers"] },
        { id: "o-2", name: "Norte", logo: null, permissions: ["post"] },
        { id: "o-3", name: "Setting up", onboarding: { step: 1 } },
        { id: "../x", name: "Bad" },
        { id: "o-4", name: "" },
      ],
    };
    expect(w.parseMe(me)).toEqual([
      { id: "o-1", name: "Acme", logo: "/api/app/org-logos/o-1/a.png", pair: true },
      { id: "o-2", name: "Norte", logo: null, pair: false },
    ]);
    expect(w.parseMe({})).toEqual([]);
  });

  test("accounts from /device-accounts", () => {
    const body = {
      accounts: [
        {
          current: true,
          user: { id: "u1", name: " Ana ", email: "ana@example.com", image: null },
          organizations: [{ id: "o-1", name: "Acme", logo: null, permissions: ["pair_computers"] }],
          unread: [{ orgId: "o-1", unread: 2, waiting: 1 }],
        },
        { current: false, user: { id: "u2", name: "Bia", email: "bia@example.com" }, organizations: [], unread: [] },
        { current: false, user: { id: "../x", name: "Bad", email: "bad@example.com" } },
        { current: false, user: { id: "u3", name: "", email: "none@example.com" } },
      ],
    };
    const accounts = w.parseAccounts(body);
    expect(accounts).toHaveLength(2);
    expect([accounts[0]?.userId, accounts[0]?.name, accounts[0]?.current]).toEqual(["u1", "Ana", true]);
    expect(accounts[0]?.orgs).toEqual([{ id: "o-1", name: "Acme", logo: null, pair: true }]);
    expect(accounts[0]?.counts.get("o-1")).toEqual([2, 1]);
    expect([accounts[1]?.email, accounts[1]?.current]).toEqual(["bia@example.com", false]);
    expect(w.parseAccounts({})).toEqual([]);
  });

  test("counts from /me/unread", () => {
    const counts = w.parseUnread({
      organizations: [{ orgId: "o-1", unread: 3, waiting: 1 }, { orgId: "../x", unread: 9 }, { orgId: "o-2" }],
    });
    expect(counts.get("o-1")).toEqual([3, 1]);
    expect(counts.get("o-2")).toEqual([0, 0]);
    expect(counts.size).toBe(2);
  });

  test("only new unread elsewhere is told", () => {
    const open = "https://app.agentes.chat";
    const own = "https://agentes.exemplo.com.br";
    const before = [server(open, true, [org("a", 1)]), server(own, true, [org("b", 2), org("c", 5)])];
    const after = [server(open, true, [org("a", 9)]), server(own, true, [org("b", 4), org("c", 3), org("d", 7)])];
    const told = w.news(before, after, open);
    // The server open isn't told, nor fewer unread, nor a workspace seen first now.
    expect(told).toHaveLength(1);
    expect([told[0]?.[0], told[0]?.[1].id, told[0]?.[2]]).toEqual([own, "b", 2]);
    expect(w.news(before, after, null)).toEqual([]);
    expect(w.news([server(own, false, [])], after, open)).toEqual([]);
  });

  test("news of an account the window is not on", () => {
    const account = (id: string, current: boolean, unread: number) => ({
      userId: id,
      name: id,
      email: `${id}@example.com`,
      current,
      orgs: [org("o-1", unread)],
    });
    const at = (accounts: ReturnType<typeof account>[]): ServerWorkspaces => ({
      ...server("https://agentes.exemplo.com.br", true, []),
      accounts,
    });
    const before = [at([account("u1", true, 1), account("u2", false, 1)])];
    const after = [at([account("u1", true, 5), account("u2", false, 3), account("u3", false, 9)])];
    const told = w.accountNews(before, after);
    expect(told).toHaveLength(1);
    expect([told[0]?.[1], told[0]?.[2].id, told[0]?.[3]]).toEqual(["u2", "o-1", 2]);
    // The window moved to another account there: its workspaces are another person's, not news.
    const moved = [{ ...server("https://x.example.com", true, [org("a", 9)]), accounts: [account("u2", true, 0)] }];
    const was = [{ ...server("https://x.example.com", true, [org("a", 1)]), accounts: [account("u1", true, 0)] }];
    expect(w.news(was, moved, "https://elsewhere.example.com")).toEqual([]);
  });

  test("a server that stopped answering is offline since the first time", () => {
    const last = server("https://agentes.exemplo.com.br", true, []);
    const first = w.unreachable(last, 1_000);
    expect(first.offlineSince).toBe(1_000);
    expect(first.signedIn).toBe(true);
    expect(w.unreachable(first, 61_000).offlineSince).toBe(1_000);
  });

  test("the notification's words", () => {
    const labels = {
      serversCloud: "TALOS",
      serverTitle: "O TALOS neste Mac",
      workspaceNewsOne: "1 notificação nova",
      workspaceNewsMany: "{count} notificações novas",
    };
    expect(w.noticeText(labels, "https://agentes.exemplo.com.br", false, "Oficina", 3)).toEqual([
      "Oficina · agentes.exemplo.com.br",
      "3 notificações novas",
    ]);
    expect(w.noticeText(labels, "https://talos.app", false, "Acme", 1)).toEqual(["Acme · TALOS", "1 notificação nova"]);
    expect(w.noticeText(labels, "https://macbook-air.tail1234.ts.net", true, "Oficina", 1)).toEqual([
      "Oficina · O TALOS neste Mac",
      "1 notificação nova",
    ]);
    expect(w.noticeText({}, "https://talos.app", false, "Acme", 1)).toBeNull();
    expect(w.serverName("http://127.0.0.1:4310", "TALOS", null)).toBe("127.0.0.1:4310");
  });

  test("only the devices' paths go with the session", () => {
    const org = "/api/app/organizations/o-1";
    for (const [method, path] of [
      ["GET", "/api/app/me"],
      ["GET", `${org}/devices`],
      ["GET", `${org}/members`],
      ["GET", `${org}/roles`],
      ["GET", `${org}/notifications`],
      ["GET", `${org}/agents`],
      ["POST", `${org}/channels/c-1/messages`],
      ["GET", `${org}/approvals/a-1`],
      ["POST", `${org}/approvals/decide`],
      ["PATCH", `${org}/devices/computers/m-1`],
      ["PATCH", `${org}/devices/phones/p-1`],
      ["POST", `${org}/devices/phones/p-1/stop`],
      ["POST", `${org}/machines/device/K7Q4ZP/confirm`],
    ] as const) {
      expect({ method, path, ok: w.sitePathAllowed(method, path) }).toEqual({ method, path, ok: true });
    }
    for (const [method, path] of [
      ["PATCH", "/api/app/me"],
      ["POST", `${org}/machines/device/K7Q-4ZP/confirm`],
      ["POST", `${org}/machines/device/K7Q4ZP/deny`],
      ["GET", `${org}/machines/device/K7Q4ZP/confirm`],
      ["DELETE", `${org}/devices/computers/m-1`],
      ["POST", `${org}/devices/connect-links`],
      ["GET", `${org}/devices?x=1`],
      ["GET", `${org}/devices/`],
      ["PATCH", `${org}/devices/phones/../stop`],
      ["GET", "/api/app/organizations/../x/devices"],
      ["GET", `${org}/channels`],
      ["POST", `${org}/devices/phones/p%2F1/stop`],
      ["GET", org],
    ] as const) {
      expect({ method, path, ok: w.sitePathAllowed(method, path) }).toEqual({ method, path, ok: false });
    }
  });

  test("the loop asks every minute, a list is stale after 30 seconds and the focus asks at most every 15", () => {
    w.resetWorkspaces();
    expect(w.neverRead()).toBe(true);
    expect(w.stale(1_000_000)).toBe(true);
    expect(w.EVERY_MS).toBe(60_000);
    expect(w.FOCUS_GAP_MS).toBe(15_000);
    expect(w.STALE_MS).toBe(30_000);
  });

  test("the welcome window's mode is taken once", () => {
    w.setWelcomeMode("add");
    expect(w.takeWelcomeMode()).toBe("add");
    expect(w.takeWelcomeMode()).toBeNull();
  });
});
