/**
 * The servers this app opens and the one open now (`servers.json` in the app's config folder): TALOS Cloud, a server
 * of the person's own (an https address, or plain http on this computer), or several. The main window loads the
 * current one.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ServerFile } from "../shared/types";
import { cookieHeader, dropForOrigin, isLoopbackHost, readAll, sentTo } from "./cookies";
import { hooks } from "./hooks";
import { goodId, hasControlOrSpace } from "./ids";
import { appConfigDir } from "./paths";
import { DEFAULT_PARTITION, partitionFor } from "./sessions";

/** TALOS Cloud: the app's cloud server is this fork's own site. */
export const CLOUD_SERVER = "https://talos.app";
const FILE = "servers.json";
/** Servers kept in the list; choosing another past this drops the oldest that isn't open. */
export const MAX_SERVERS = 20;

// ───────────────────────────── addresses ─────────────────────────────

/**
 * The origin of an address the app may open: https with a host, or plain http on this computer's own loopback (nothing
 * on the network sees it there); never with a user or password. Null for anything else.
 */
export function originOf(url: string): string | null {
  if (url.length > 2048 || hasControlOrSpace(url)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (!parsed.hostname) return null;
  // An address, not a name that starts like one (`127.evil.example`).
  const loopback = isLoopbackHost(parsed.hostname);
  if (parsed.protocol === "https:") return parsed.origin;
  if (parsed.protocol === "http:" && loopback) return parsed.origin;
  return null;
}

/** A server on this computer (`http://127.0.0.1:…`, `localhost`): `originOf` takes plain http only there. */
export const isLoopback = (origin: string): boolean => origin.startsWith("http://");

/**
 * What may follow a chosen server's origin: its sign-in or sign-up page, a new workspace (`/onboarding`, the welcome
 * window's "Add a workspace"), or a link's one-time sign-in (`/desktop/handover#token=`) or owner claim
 * (`/owner#claim=`), whose secrets the page takes out at once. And the server's accounts: its sign-in for one more
 * beside those signed in (`/login?add=1`), or its first page as one of them (`/?as=<id>`).
 */
export function pagePathAllowed(page: string): boolean {
  const secret = (s: string) => s.length >= 20 && s.length <= 200 && /^[A-Za-z0-9_-]+$/.test(s);
  if (page === "/login" || page === "/signup" || page === "/onboarding" || page === "/login?add=1") return true;
  if (page.startsWith("/?as=")) return goodId(page.slice("/?as=".length));
  if (page.startsWith("/desktop/handover#token=")) return secret(page.slice("/desktop/handover#token=".length));
  if (page.startsWith("/owner#claim=")) return secret(page.slice("/owner#claim=".length));
  return false;
}

/**
 * Whether agents may work on this computer for `origin`: any server elsewhere, TALOS Cloud included (people bring
 * their own computers there too), never a server on this computer itself, the server here included at its Tailscale
 * address (`serverHere`: its own computer is set up with it).
 */
export const agentsHere = (origin: string, serverHere: boolean): boolean => !isLoopback(origin) && !serverHere;

// ───────────────────────────── the list ─────────────────────────────

export const emptyFile = (): ServerFile => ({ current: null, servers: [] });

/** `origin` joins the list (once) and becomes the current one. */
export function chooseIn(file: ServerFile, origin: string): ServerFile {
  const servers = file.servers.includes(origin) ? [...file.servers] : [...file.servers, origin];
  while (servers.length > MAX_SERVERS) {
    // The oldest that no window shows.
    let at = servers.findIndex((s) => s !== origin && !file.open?.includes(s));
    if (at < 0) at = servers.findIndex((s) => s !== origin);
    if (at < 0) break;
    servers.splice(at, 1);
  }
  const out: ServerFile = { current: origin, servers };
  if (file.open) out.open = file.open.filter((s) => servers.includes(s));
  return out;
}

/** `old` is known by `next` now, in its place (the server here's address moves with reach). */
export function replaceIn(file: ServerFile, old: string, next: string): ServerFile {
  const at = file.servers.indexOf(old);
  if (at < 0) return file;
  const swapped = [...file.servers];
  swapped[at] = next;
  // Already in the list too: it stays once, in its first place.
  let seen = false;
  const servers = swapped.filter((s) => {
    if (s !== next) return true;
    const keep = !seen;
    seen = true;
    return keep;
  });
  const out: ServerFile = { current: file.current === old ? next : file.current, servers };
  if (file.open) out.open = [...new Set(file.open.map((s) => (s === old ? next : s)))];
  return out;
}

/** `origin` leaves the list; when it was open, the first one left opens instead (or none: the first run). */
export function removeFrom(file: ServerFile, origin: string): ServerFile {
  const servers = file.servers.filter((s) => s !== origin);
  const out: ServerFile = { current: file.current === origin ? (servers[0] ?? null) : file.current, servers };
  if (file.open) out.open = file.open.filter((s) => s !== origin);
  return out;
}

/** The servers some window shows, as the list keeps them for the next start: only servers of the list, each once. */
export function openIn(file: ServerFile, open: readonly string[]): ServerFile {
  const kept = [...new Set(open)].filter((s) => file.servers.includes(s));
  return { ...file, open: kept };
}

let state: ServerFile = emptyFile();
let afterChange: (() => void) | null = null;
const path = (): string => join(appConfigDir(), FILE);

/** The workspaces' reader asks again whenever an address moves or a server leaves (it registers once). */
export function onServersChanged(callback: (() => void) | null): void {
  afterChange = callback;
}

/** The list on disk; null before the first start wrote it, or when it can't be read. */
function read(): { file: ServerFile; raw: string } | null {
  let raw: string;
  let parsed: unknown;
  try {
    raw = readFileSync(path(), "utf8");
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { current, servers, open } = parsed as { current?: unknown; servers?: unknown; open?: unknown };
  if (!Array.isArray(servers) || !servers.every((s) => typeof s === "string")) return null;
  if (current !== null && current !== undefined && typeof current !== "string") return null;
  // Anything that isn't an address the app may open is dropped, whoever wrote it.
  const kept = (servers as string[]).filter((s) => originOf(s) === s);
  const file: ServerFile = {
    current: typeof current === "string" && kept.includes(current) ? current : null,
    servers: kept,
  };
  // The windows open at the last quit: servers of the list only.
  if (Array.isArray(open))
    file.open = [...new Set(open.filter((s): s is string => typeof s === "string" && kept.includes(s)))];
  return { file, raw };
}

function write(file: ServerFile): void {
  const target = path();
  try {
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    writeFileSync(tmp, JSON.stringify(file, null, 2));
    renameSync(tmp, target);
  } catch {
    // The list stays in memory; the next change writes it again.
  }
}

/** At start: the list as it was, or none yet (no `servers.json`: the first run). */
export function load(): void {
  const existing = read();
  state = existing ? existing.file : emptyFile();
  if (!existing || existing.raw !== JSON.stringify(state, null, 2)) write(state);
}

export const get = (): ServerFile => ({
  current: state.current,
  servers: [...state.servers],
  ...(state.open ? { open: [...state.open] } : {}),
});

/** The server the main window opens now. */
export function current(): URL | null {
  if (!state.current) return null;
  try {
    return new URL(state.current);
  } catch {
    return null;
  }
}

/** `origin` becomes the server the main window opens. */
export function choose(origin: string): void {
  state = chooseIn(state, origin);
  write(state);
  hooks.serversChanged();
}

export function replace(old: string, next: string): void {
  state = replaceIn(state, old, next);
  write(state);
  // The windows on the old address are that server's still, at its new one.
  hooks.serverMoved(old, next);
  hooks.serversChanged();
  // The site's workspace menu lists the new address now, never the old one for a minute.
  afterChange?.();
}

export function remove(origin: string): void {
  state = removeFrom(state, origin);
  write(state);
  hooks.serversChanged();
}

/** The servers some window shows now, kept for the next start (written only when it changed). */
export function setOpen(open: readonly string[]): void {
  const next = openIn(state, open);
  if (JSON.stringify(next.open) === JSON.stringify(state.open ?? [])) return;
  state = next;
  write(state);
}

/** The cookies `origin`'s windows sent to it go. */
export const dropCookies = (origin: string): Promise<void> => dropForOrigin(origin);

/**
 * Whether a server's cookies are its own to drop: a server on an address of its own, or one on this computer's loopback
 * with a session of its own (sessions.ts). In the default session, cookies are per host, not per port: on this
 * computer they are also the other servers' here, so they stay.
 */
export const ownCookies = (origin: string, partition: string = partitionFor(origin)): boolean =>
  !isLoopback(origin) || partition !== DEFAULT_PARTITION;

// ───────────────────────────── the commands ─────────────────────────────

/** The origin a page's address is on (`""` when it has none). */
export function originOfPage(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/**
 * The welcome window, the popover or Preferences chose a server (the person confirmed it there): the window that shows
 * it comes forward, or one opens on it beside the others (docs/adr/doug-0156-desktop-multi-server-windows.md), on
 * `page` when given. `newWindow`: in another window even when one shows it.
 */
export async function chooseServer(
  server: string,
  page: string | null,
  options: { newWindow?: boolean } = {},
): Promise<void> {
  const origin = originOf(server);
  if (!origin || origin !== server) throw "not a server address";
  if (page !== null && !pagePathAllowed(page)) throw "not a page to open";
  choose(origin);
  try {
    await hooks.showUrl(new URL(`${origin}${page ?? ""}`).toString(), { newWindow: options.newWindow === true });
  } catch (error) {
    throw typeof error === "string" ? error : "not a URL";
  }
}

/**
 * A server leaves the list: the windows' sign-in there goes with it (its cookies; the account and the server stay),
 * and its windows close, but the last window, which moves to the server open now, or hides when none is left.
 */
export async function removeServer(server: string): Promise<void> {
  const partition = partitionFor(server);
  remove(server);
  if (ownCookies(server, partition)) await dropCookies(server);
  // Its workspaces leave the windows' list now, not at the next minute's read.
  afterChange?.();
  await hooks.serverRemoved(server);
  if (!current()) hooks.hideMain();
}

/**
 * "Sign out of this server" (Preferences › Servers): the server ends the window's session there (as the phone signs
 * out: no `Origin`, `X-Agentes-Client: mobile`), its cookies go (not on this computer, where they are shared by
 * port), and it stays in the list, signed out; a window on it goes to its sign-in.
 */
export async function signOut(server: string): Promise<void> {
  if (!state.servers.includes(server)) throw "not a server of this app";
  let url: URL;
  try {
    url = new URL(server);
  } catch {
    throw "not a URL";
  }
  const showing = hooks.openOrigins().includes(server);
  const cookies = (await readAll(server)).filter((c) => sentTo(c, url));
  const cookie = cookieHeader(cookies.map((c) => [c.name, c.value] as const));
  if (cookie) {
    try {
      await fetch(`${server}/api/auth/sign-out`, {
        method: "POST",
        headers: { Cookie: cookie, "X-Agentes-Client": "mobile", "Content-Type": "application/json" },
        body: "{}",
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // The server may be away: the window's own sign-in goes all the same.
    }
  }
  if (ownCookies(server)) await dropCookies(server);
  afterChange?.();
  if (showing) await hooks.showUrl(`${server}/login`);
}
