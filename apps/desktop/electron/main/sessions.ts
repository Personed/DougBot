/**
 * Which browser session a server's pages load in (docs/adr/doug-0156-desktop-multi-server-windows.md). Chromium keeps
 * cookies, storage and the cache apart by site, so two servers on two addresses never see each other's sign-in in the
 * default session, with one exception: cookies are per host, not per port, so two servers on this computer
 * (`http://127.0.0.1:4310` and `http://localhost:3000`) would share them, and with both open side by side each sign-in
 * would push the other's out. So:
 *
 *  - every server on an address of its own, TALOS Cloud included, keeps the default session (as always: nobody
 *    updating is signed out);
 *  - the server here (this computer's own, `local-server.ts`) keeps it too, at any of its addresses;
 *  - any other server on this computer's loopback gets a persistent partition of its own, named by its origin
 *    (`persist:server-<hash>`), so its sign-in is its own.
 *
 * The rule is a plain function of the origin; every session a window uses gets the same policy as the default one
 * (`prepare`), and the cookie reader reads the jar of the session a server's pages use (`cookies.ts`).
 */
import { createHash } from "node:crypto";
import type { Session } from "electron";
import { api } from "./api";
import { isLoopbackHost } from "./cookies";

/** The default session: no partition. */
export const DEFAULT_PARTITION = "";
/** Every partition of a server of its own starts with this. */
export const SERVER_PARTITION_PREFIX = "persist:server-";

let isHere: (origin: string) => boolean = () => false;

/** The server here's check (`local-server.ts` `isHere`), set once at start. */
export function setIsHereForSessions(check: (origin: string) => boolean): void {
  isHere = check;
}

/** The session partition the pages of `origin` load in: `""` for the default session. */
export function partitionFor(origin: string, here: (origin: string) => boolean = isHere): string {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return DEFAULT_PARTITION;
  }
  if (!isLoopbackHost(url.hostname) || here(url.origin)) return DEFAULT_PARTITION;
  const hash = createHash("sha256").update(url.origin).digest("hex").slice(0, 16);
  return `${SERVER_PARTITION_PREFIX}${hash}`;
}

/** Whether `partition` is one this module names (the default one, or a server's own). */
export const isServerPartition = (partition: string): boolean =>
  partition === DEFAULT_PARTITION ||
  (partition.startsWith(SERVER_PARTITION_PREFIX) &&
    /^[0-9a-f]{16}$/.test(partition.slice(SERVER_PARTITION_PREFIX.length)));

/** Electron's session for `partition`. */
export function sessionOf(partition: string): Session {
  const { session } = api();
  return partition === DEFAULT_PARTITION ? session.defaultSession : session.fromPartition(partition);
}

/** The session the pages of `origin` load in. */
export const sessionFor = (origin: string): Session => sessionOf(partitionFor(origin));

const prepared = new Set<string>();
let preparer: ((target: Session, partition: string) => void) | null = null;

/**
 * What each session gets before a page loads in it: the permission policy and the downloads (`shell.ts` sets it once,
 * at start, and it runs on the default session at once).
 */
export function setSessionPreparer(next: (target: Session, partition: string) => void): void {
  preparer = next;
}

/** The session for `partition`, with the app's policy on it (once per session). */
export function prepare(partition: string): Session {
  const target = sessionOf(partition);
  if (!prepared.has(partition)) {
    prepared.add(partition);
    preparer?.(target, partition);
  }
  return target;
}

/** The partitions a page loaded in this run, the default one first (the cookie reader reads them all). */
export function preparedPartitions(): string[] {
  return [...prepared].sort((a, b) =>
    a === DEFAULT_PARTITION ? -1 : b === DEFAULT_PARTITION ? 1 : a.localeCompare(b),
  );
}

/** For tests. */
export function resetSessions(): void {
  prepared.clear();
  preparer = null;
  isHere = () => false;
}
