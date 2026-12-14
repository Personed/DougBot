/**
 * `talos://` links (and `agenteschat://`, which servers and the phone app's QR codes still emit): the setup's end, a
 * QR code's link, a teammate's. The welcome window shows them, with the server in large type, and nothing changes
 * before the person confirms there. The main process keeps only the newest link until the window takes it
 * (`takeLink`), and passes nothing it didn't check is one of ours. A connector's sign-in that the browser hands back
 * (`talos://desktop/connectors/oauth`) goes to the window of the server whose workspace it names instead (with
 * several open side by side, docs/adr/doug-0156-desktop-multi-server-windows.md), which finishes it with its own session. A
 * pair link (`talos://pair?server=&link=`, the web's "Open the TALOS app") goes there too, rebuilt from its two
 * checked fields: the window asks the server who made the link (`pairLinkInfo`) and pairs this computer only after the
 * person confirms there, and then the link's maker still lets it in on the web.
 * On macOS a link reaches the running app as an event; on Windows and Linux as a second launch's arguments.
 */
import { readFileSync } from "node:fs";
import type { LinkInfo } from "../shared/types";
import { hooks } from "./hooks";
import { computerName } from "./host-sync";
import { hasControl } from "./ids";
import { buildLocalAppPageUrl, parseLocalAppLink } from "./local-apps/link";
import { isHere } from "./local-server";
import { agentsHere, originOf } from "./servers";
import { emitTo } from "./windows";
import { list as workspacesList } from "./workspaces";

/** This app's own scheme; links only this app reads are made with it. */
export const SCHEME = "talos";
/** Servers and the phone app's QR code still emit this scheme, so the app answers to both. */
export const LEGACY_SCHEME = "agenteschat";
/** A connect link is short (a server and a token or a claim); anything longer isn't one. */
const MAX_LINK = 2048;
/** A connect link's code: 8 of these, shown as `ABCD-EFGH`. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const INFO_TIMEOUT_MS = 10_000;
const INFO_BODY_MAX = 64 * 1024;

const isOurs = (scheme: string): boolean => scheme === `${SCHEME}:` || scheme === `${LEGACY_SCHEME}:`;

/** One of ours, of a size a link can be. */
export const accept = (url: URL): boolean => isOurs(url.protocol) && url.href.length <= MAX_LINK;

/** "Voltar ao app" on a page the browser shows for the app: the app's window comes to the front; nothing else is read from the link. */
export const isOpenApp = (url: URL): boolean => url.host === "open" && (url.pathname === "" || url.pathname === "/");

/** A connector's sign-in that the browser handed back (the server's `oauth/callback`). */
export const isConnectorReturn = (url: URL): boolean => url.host === "desktop" && url.pathname === "/connectors/oauth";

/** The page of `site` that finishes it (the site's `desktop.connector` route), with only its own fields. */
export function connectorPage(url: URL, site: URL): URL | null {
  if (!isConnectorReturn(url)) return null;
  const page = new URL("/desktop/connector", site);
  page.hash = "";
  page.search = "";
  for (const [key, value] of url.searchParams) {
    if (key === "org" || key === "state" || key === "code" || key === "error") page.searchParams.append(key, value);
  }
  return page;
}

/**
 * Which server a connector's return finishes on: the one whose workspaces hold its `org` (as the app last read them),
 * else the server of the window in front (`current`). The page there finishes it with that server's own session.
 */
export function connectorServer(
  url: URL,
  current: string | null,
  servers: ReadonlyArray<{ server: string; orgs: ReadonlyArray<{ id: string }> }>,
): string | null {
  const org = url.searchParams.get("org");
  const owner = org ? servers.find((s) => s.orgs.some((o) => o.id === org)) : undefined;
  if (owner) return owner.server;
  if (!current) return null;
  try {
    return new URL(current).origin;
  } catch {
    return null;
  }
}

/** A pair link's two fields: the server's origin and the code as the server stores it (`ABCDEFGH`). */
export interface PairLink {
  server: string;
  code: string;
}

/** `ABCD-EFGH` or `abcdefgh` → `ABCDEFGH`; null for anything else. */
export function linkCode(raw: string): string | null {
  const trimmed = raw.trim();
  let bare: string;
  if (trimmed.length === 8) bare = trimmed;
  else if (trimmed.length === 9 && trimmed[4] === "-") bare = trimmed.replace("-", "");
  else return null;
  bare = bare.toUpperCase();
  return bare.length === 8 && [...bare].every((c) => CODE_ALPHABET.includes(c)) ? bare : null;
}

/**
 * `talos://pair?server=<origin>&link=<code>`: a server the app may open (https, or http on loopback) and a connect
 * link's code. Other fields are ignored; null when it isn't one.
 */
export function pairLink(url: URL): PairLink | null {
  if (!isOurs(url.protocol) || url.host !== "pair" || !(url.pathname === "" || url.pathname === "/")) return null;
  const server = url.searchParams.get("server");
  const link = url.searchParams.get("link");
  if (server === null || link === null) return null;
  const origin = originOf(server.trim());
  const code = linkCode(link);
  return origin && code ? { server: origin, code } : null;
}

/** The link the welcome window takes: only its checked fields. */
export function pairUrl(pair: PairLink): string {
  const url = new URL("talos://pair");
  url.searchParams.append("server", pair.server);
  url.searchParams.append("link", pair.code);
  return url.toString();
}

/** A second launch carrying a link (Windows, Linux): the link is handled, the main window stays as it is. */
export const inArgs = (args: readonly string[]): boolean =>
  args.some((a) => a.startsWith("talos:") || a.startsWith("agenteschat:"));

/** The links an argument list carries. */
export function urlsIn(args: readonly string[]): string[] {
  return args.filter((a) => a.startsWith("talos:") || a.startsWith("agenteschat:"));
}

let pending: string | null = null;

/** The newest link, taken once by the welcome window. */
export function takeLink(): string | null {
  const link = pending;
  pending = null;
  return link;
}

let appReady = false;
const early: string[] = [];

/**
 * Links that arrive while the app starts (a Mac's `open-url` fires before it is ready when a link opened it, and a
 * second launch can reach a copy still starting): held, and handled once the windows exist (`markReady`), the newest
 * first. After that, handled at once.
 */
export function receiveWhenReady(urls: readonly string[]): Promise<void> {
  if (appReady) return receive(urls);
  early.push(...urls);
  return Promise.resolve();
}

/** The windows exist: the links held so far (and `more`, the cold start's own arguments) are handled. */
export async function markReady(more: readonly string[] = []): Promise<void> {
  appReady = true;
  const held = [...early.splice(0), ...more].reverse();
  if (held.length > 0) await receive(held);
}

/** Back to starting (tests). */
export function resetReady(): void {
  appReady = false;
  early.length = 0;
}

/** Links that arrived: the first of ours is handled. */
export async function receive(urls: readonly string[]): Promise<void> {
  const parsed: URL[] = [];
  for (const raw of urls) {
    try {
      parsed.push(new URL(raw));
    } catch {
      // Not a link.
    }
  }
  const url = parsed.find(accept);
  if (!url) return;
  if (isOpenApp(url)) {
    await hooks.openMain(null);
    return;
  }
  const appLink = parseLocalAppLink(url);
  if (appLink) {
    if (appLink.window) {
      await hooks.openLocalApp(appLink.orgId, appLink.appId);
    } else {
      const site = hooks.mainPageUrl();
      if (site) {
        try {
          const target = buildLocalAppPageUrl(new URL(site), appLink.orgId, appLink.appId, false);
          await hooks.showUrl(target.toString());
        } catch {
          // Ignore malformed current site URL.
        }
      }
    }
    return;
  }
  // On the server of the workspace it names (its window, made when none shows it), where that window is signed in:
  // its state is that person's there.
  if (isConnectorReturn(url)) {
    const server = connectorServer(url, hooks.mainPageUrl(), workspacesList());
    let target: URL | null = null;
    try {
      target = server ? connectorPage(url, new URL(server)) : null;
    } catch {
      target = null;
    }
    if (target) await hooks.showUrl(target.toString());
    return;
  }
  let next: string;
  if (url.host === "pair") {
    // A server on this computer is left out by its address only; one reached here at another address (`servedHere`)
    // would pair a second time, after its maker lets it in.
    const pair = pairLink(url);
    if (!pair || !agentsHere(pair.server, isHere(pair.server))) return;
    next = pairUrl(pair);
  } else {
    next = url.toString();
  }
  pending = next;
  await hooks.present("welcome");
  emitTo("welcome", "link://pending", null);
}

/** What the welcome window gets about a live connect link (`GET /api/machines/connect-links/{code}`, no session). */
function shownName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = Array.from(value.trim()).slice(0, 80).join("");
  return name && !hasControl(name) ? name : null;
}

/** The server's answer: the link's workspace and maker, or `link_expired` (unknown, used or expired: one answer). Throws the word. */
export function readLinkInfo(status: number, body: string): LinkInfo {
  if (status === 404) throw "link_expired";
  if (status !== 200) throw "unreachable";
  let value: { kind?: unknown; org?: { name?: unknown }; by?: { name?: unknown }; expiresAt?: unknown };
  try {
    value = JSON.parse(body) as typeof value;
  } catch {
    throw "unreachable";
  }
  const kind = value.kind;
  if (kind !== "computer" && kind !== "server") throw "unreachable";
  const org = shownName(value.org?.name);
  const by = shownName(value.by?.name);
  if (!org || !by) throw "unreachable";
  const expiresAt = typeof value.expiresAt === "string" && value.expiresAt.length <= 40 ? value.expiresAt : "";
  return { org, by, kind, expiresAt, computer: null };
}

/** This computer's name as people see it: the Mac's own, else the system's host name. */
async function ownComputerName(): Promise<string | null> {
  const candidates = [
    await computerName(),
    process.env.COMPUTERNAME ?? null,
    (() => {
      try {
        return readFileSync("/etc/hostname", "utf8");
      } catch {
        return null;
      }
    })(),
  ];
  for (const candidate of candidates) {
    const name = candidate?.trim();
    if (name && Array.from(name).length <= 64) return name;
  }
  return null;
}

/**
 * The welcome window's pair link: who made it and for which workspace, asked of its server over plain HTTPS (no
 * cookies: the link is the only thing it knows). Rejects with `link_expired`, or `unreachable`.
 */
export async function pairLinkInfo(server: string, code: string): Promise<LinkInfo> {
  let pair: PairLink | null = null;
  try {
    pair = pairLink(new URL(pairUrl({ server, code })));
  } catch {
    pair = null;
  }
  if (!pair) throw "bad link";
  let status: number;
  let text: string;
  try {
    const response = await fetch(`${pair.server}/api/machines/connect-links/${pair.code}`, {
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(INFO_TIMEOUT_MS),
    });
    status = response.status;
    text = (await response.text()).slice(0, INFO_BODY_MAX);
  } catch {
    throw "unreachable";
  }
  return { ...readLinkInfo(status, text), computer: await ownComputerName() };
}
