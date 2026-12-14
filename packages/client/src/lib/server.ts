import { appDocsUrl } from "@talos/i18n/docs";
import type { FetchLike } from "../api/http";
import type { Instance } from "../api/types";

/**
 * Choosing a server in the phone and desktop apps ("Seu servidor"): the address a person types, the connect
 * link that the web app's QR code and the self-host setup print, and the check that an address is an
 * TALOS server these apps can talk to.
 */

// TALOS: the apps' cloud server is this fork's own site.
export const CLOUD_SERVER = "https://talos.app";

/**
 * A help page on the public docs site, in the reader's language, at a section. Every edition and app links there,
 * with only the page, the language and the section: no server, organization or person. Every language has every
 * page (`@talos/i18n` help test), so no English fallback here.
 *
 * TALOS: the page is this instance's own (`/docs/<page>` of its app, `appDocsUrl`), which shows it under its name
 * in the reader's own language, so `locale` picks nothing in the address.
 */
export const helpUrl = (slug: string, _locale: string, section?: string) => appDocsUrl(slug, section);

/** The app API contract these apps speak; a server serves its `minApi` up to its `api` (`GET /api/instance`). */
export const APP_API = 1;

/**
 * `address` without the slashes it ends with, read from the end. Not by `/\/+$/`: a person types the address, and
 * that pattern reads each run of slashes that doesn't end it again from each of its slashes, quadratic in its length.
 */
export function withoutTrailingSlashes(address: string): string {
  let end = address.length;
  while (end > 0 && address.charAt(end - 1) === "/") end--;
  return address.slice(0, end);
}

/** A workspace's Settings section on the server's website (from the phone, which has no such screen). */
export const webSettingsUrl = (server: string, orgId: string, section: string) =>
  `${withoutTrailingSlashes(server)}/org/${encodeURIComponent(orgId)}/settings/${section}`;

/**
 * `talos://connect?server=<origin>[&token=<one-time sign-in>][&claim=<owner claim>]` opens the phone or
 * the desktop app on that server. Legacy `agenteschat://` links are also read for backwards compatibility.
 */
const CONNECT_LINK = /^(?:talos|agenteschat):\/\/\/?connect\/?(?:\?(.*))?$/i;
/** A one-time sign-in or an owner claim inside a connect link. */
const LINK_SECRET = /^[A-Za-z0-9_-]{20,200}$/;
const MAX_LINK = 2048;

/** localhost and private IPv4 addresses: the only hosts a development build may reach over http. */
const LOCAL_HOST =
  /^(localhost|127(\.\d+){3}|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|[\w-]+\.local)$/i;
/** This computer itself: nothing on the network sees plain http there. */
const LOOPBACK_HOST = /^(localhost|127(\.\d+){3}|\[::1\])$/i;

/**
 * "agentes.tail1234.ts.net" or "https://chat.example.com/login" → the server's origin. Null when it can't be
 * one: not http(s), a space in it, a user or password in it, or http where it isn't allowed. `allowHttp: true`
 * (a development build) allows the local network; `"loopback"` (the desktop app) only this computer.
 */
export function normalizeServer(input: string, opts: { allowHttp?: boolean | "loopback" } = {}): string | null {
  const raw = input.trim();
  // Some URL parsers (Chromium's) keep a space in a host as `%20`: never an address.
  if (/\s/.test(raw)) return null;
  const schemed = /^[a-z][\w+.-]*:\/\//i.test(raw);
  let url: URL;
  try {
    url = new URL(schemed ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.username || url.password || !url.hostname) return null;
  // "127.0.0.1:4310" or "localhost:3000" typed as shown: a server on this computer answers plain http, never https.
  if (!schemed && opts.allowHttp && LOOPBACK_HOST.test(url.hostname)) return `http://${url.host}`;
  if (url.protocol === "https:") return url.origin;
  if (url.protocol !== "http:") return null;
  const allowed = opts.allowHttp === "loopback" ? LOOPBACK_HOST : opts.allowHttp === true ? LOCAL_HOST : null;
  return allowed?.test(url.hostname) ? url.origin : null;
}

/** A server on this computer itself (`http://127.0.0.1:4310`, `localhost`, `[::1]`). */
export function isLoopback(server: string): boolean {
  try {
    return LOOPBACK_HOST.test(new URL(server).hostname);
  } catch {
    return false;
  }
}

/** "https://box.tail1234.ts.net" → "box.tail1234.ts.net" (with the port, when it isn't the default). */
export function serverHost(server: string): string {
  try {
    return new URL(server).host;
  } catch {
    return server;
  }
}

/** "https://box.example.com:8443/x?y" → "https://box.example.com:8443". Null when it isn't an http(s) address. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** On a Tailscale network: only devices signed in to the same tailnet reach it. */
export function isTailnet(server: string): boolean {
  try {
    return new URL(server).hostname.toLowerCase().endsWith(".ts.net");
  } catch {
    return false;
  }
}

// A type, not an interface: routers take it as route params, which need an index signature.
export type ConnectLink = {
  server: string;
  /** A one-time sign-in from another device (the web app's "Open on your phone"). */
  token?: string;
  /** The owner claim the setup printed, while the server waits for its first account. */
  claim?: string;
};

// TALOS: stays `agenteschat://`; the phone app reads this link too (the QR code, the setup), and the desktop app
// answers to both schemes.
export function connectLink(server: string, { token, claim }: Omit<ConnectLink, "server"> = {}): string {
  const query = new URLSearchParams({ server });
  if (token) query.set("token", token);
  if (claim) query.set("claim", claim);
  return `agenteschat://connect?${query}`;
}

/**
 * The desktop app connects this computer with a connect link (`link`, as `ABCD-EFGH`) of `server`, after the
 * person confirms in the app; the link's maker still lets it join on the web.
 */
// TALOS: only the desktop app reads a pair link, so it carries the app's own scheme.
export const pairLink = (server: string, link: string) => `talos://pair?${new URLSearchParams({ server, link })}`;

/**
 * Whether the desktop app takes a `pairLink` of `server`: https, and not on this computer itself. The app drops any
 * other one without a word (plain http, and a server here, which comes with this computer already).
 */
export const appPairsWith = (server: string) => normalizeServer(server) !== null && !isLoopback(server);

/** A server at a plain http address that isn't this computer: an https address would let the app connect it. */
export const plainHttpServer = (server: string) => /^http:\/\//i.test(server.trim()) && !isLoopback(server);

/**
 * The server, one-time sign-in and owner claim of a connect link; null for any other text or code, a link over
 * 2 KB, or a token or claim that isn't one. Other parameters are ignored.
 */
export function parseConnectLink(raw: string, opts: { allowHttp?: boolean | "loopback" } = {}): ConnectLink | null {
  const text = raw.trim();
  if (text.length > MAX_LINK) return null;
  const match = CONNECT_LINK.exec(text);
  if (!match) return null;
  const query = new URLSearchParams(match[1] ?? "");
  const server = normalizeServer(query.get("server") ?? "", opts);
  if (!server) return null;
  const link: ConnectLink = { server };
  for (const key of ["token", "claim"] as const) {
    const value = query.get(key)?.trim();
    if (!value) continue;
    if (!LINK_SECRET.test(value)) return null;
    link[key] = value;
  }
  return link;
}

/**
 * The host of a typed address or a connect link that is refused only for being plain http: the phone needs https
 * there, and says so in place of "not a TALOS server". Null for anything else, an address the app takes included.
 */
export function needsHttps(input: string, opts: { allowHttp?: boolean | "loopback" } = {}): string | null {
  const text = input.trim();
  if (text.length > MAX_LINK) return null;
  const link = CONNECT_LINK.exec(text);
  const address = link ? (new URLSearchParams(link[1] ?? "").get("server") ?? "").trim() : text;
  if (!/^http:\/\//i.test(address) || normalizeServer(address, opts)) return null;
  const secure = normalizeServer(`https://${address.slice("http://".length)}`);
  return secure ? serverHost(secure) : null;
}

export type ServerProblem = "unreachable" | "certificate" | "not-agentes" | "server-too-old" | "app-too-old";
/** `server`: the address to use, or the one that failed (a server's own address can differ from the one typed). */
export type ServerCheck =
  | { ok: true; server: string; instance: Instance }
  | { ok: false; server: string; problem: ServerProblem };

/**
 * The names `GET /api/instance` answers with on a server these apps use: `talos` now, and `agentes.chat` from a
 * server (or an app build) before the rename. Both are accepted, so an app and a server may be updated in either
 * order without one refusing the other.
 */
const SERVER_NAMES = ["talos", "agentes.chat"] as const;

/** What `GET /api/instance` answered: a TALOS server these apps can use, or why not. */
export function readInstance(server: string, body: unknown): ServerCheck {
  const instance = (body ?? {}) as Partial<Instance>;
  if (!SERVER_NAMES.includes(instance.name as (typeof SERVER_NAMES)[number]) || typeof instance.api !== "number")
    return { ok: false, server, problem: "not-agentes" };
  if (instance.api < APP_API) return { ok: false, server, problem: "server-too-old" };
  if ((instance.minApi ?? 1) > APP_API) return { ok: false, server, problem: "app-too-old" };
  return { ok: true, server, instance: instance as Instance };
}

// ponytail: a failed request reaches JavaScript only as text (localized on iOS), so a certificate problem is
// told apart by its words and everything else, a name not found included, reads as "unreachable".
const CERTIFICATE = /certific|zertifikat|ssl|tls|trust anchor/i;

async function askInstance(server: string, fetchFn: FetchLike, timeoutMs: number): Promise<ServerCheck> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetchFn(`${server}/api/instance`, {
      headers: { accept: "application/json" },
      signal: abort.signal,
    });
    if (res.status >= 500) return { ok: false, server, problem: "unreachable" };
    return readInstance(server, res.ok ? await res.json().catch(() => null) : null);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return { ok: false, server, problem: CERTIFICATE.test(text) ? "certificate" : "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks a server (an origin from `normalizeServer`) whether these apps can use it. A server that names
 * another address as its own (`PUBLIC_URL`) is used there or not at all: its sign-in, realtime and
 * computer-pairing page accept only that address. That is an https address, or, for a server on this
 * computer, its own name for this computer (`http://localhost:3000` asked at `http://127.0.0.1:3000`).
 */
export async function checkServer(server: string, fetchFn: FetchLike = fetch, timeoutMs = 8000): Promise<ServerCheck> {
  const here = await askInstance(server, fetchFn, timeoutMs);
  if (!here.ok) return here;
  const own = normalizeServer(here.instance.url ?? "", { allowHttp: isLoopback(server) ? "loopback" : false });
  return own && own !== server ? askInstance(own, fetchFn, timeoutMs) : here;
}

/** Where a workspace lives, said before its counts: the Cloud, the server the desktop app runs here, or one's own. */
export type ServerPlace = "cloud" | "here" | "own";

/** The place of a server from `GET /api/instance`'s `cloud` (and, in the desktop app, whether it is the app's own). */
export const serverPlace = (cloud: boolean, thisComputer = false): ServerPlace =>
  cloud ? "cloud" : thisComputer ? "here" : "own";

/** Each place's line icon, the same on every surface. */
export const SERVER_PLACE_ICON = { cloud: "cloud", here: "computer", own: "globe" } as const;
