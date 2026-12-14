/**
 * "Found" on Connect: where a TALOS server may be. This computer first (a server installed from the terminal
 * writes `~/.agentes/server.json`; the usual ports otherwise), then the person's Tailscale network when its
 * command-line tool answers: the setup's default name, `talos.<the tailnet>` (and the older `agentes.<the tailnet>`), and online devices whose name starts
 * with "talos" or "agentes". Only addresses: the welcome window asks each one whether it is a server. No scan of the local
 * network: servers listen on their own machine, and plain http across it is refused.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Candidate } from "../shared/types";
import { httpWithin } from "./loopback-http";
import { homeDir, hostOrgsRoots, SERVER_FOLDER } from "./paths";
import { isLoopback, originOf } from "./servers";
import { statusJson } from "./tailscale";

/** Devices named agentes… on the tailnet, at most. */
const MAX_PEERS = 5;
/** How long a program on a loopback port here gets to answer whether it is the page's server. */
const PROBE_WAIT_MS = 2000;
/** Where the native server and a Docker install answer on this computer, when nothing says otherwise. */
export const LOCAL = ["http://127.0.0.1:4310", "http://127.0.0.1:3000"];
/** How long a "served here" answer is kept. */
export const SERVED_HERE_TTL_MS = 120_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** This computer: `server.json`'s own addresses first, then the usual ports. */
export function here(home: string): string[] {
  const out: string[] = [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(home, SERVER_FOLDER, "server.json"), "utf8"));
    if (isRecord(parsed)) {
      for (const key of ["publicUrl", "url"]) {
        const value = parsed[key];
        const origin = typeof value === "string" ? originOf(value) : null;
        if (origin) out.push(origin);
      }
    }
  } catch {
    // No server.json: only the usual ports.
  }
  out.push(...LOCAL);
  return out;
}

/** The names a server's machine goes by on a tailnet: the installer's `talos`, and `agentes` from the older installs. */
const TAILNET_NAMES = ["talos", "agentes"];

/** The tailnet, from `tailscale status --json`: `talos.<suffix>` then `agentes.<suffix>`, then online peers named talos… or agentes…. */
export function tailnetServers(status: Record<string, unknown>): string[] {
  const current = status.CurrentTailnet;
  const raw =
    (typeof status.MagicDNSSuffix === "string" ? status.MagicDNSSuffix : null) ??
    (isRecord(current) && typeof current.MagicDNSSuffix === "string" ? current.MagicDNSSuffix : "");
  const suffix = raw.replace(/^\.+|\.+$/g, "");
  const out: string[] = [];
  if (suffix) for (const name of TAILNET_NAMES) out.push(`https://${name}.${suffix}`);
  if (isRecord(status.Peer)) {
    let taken = 0;
    for (const peer of Object.values(status.Peer)) {
      if (!isRecord(peer) || peer.Online !== true) continue;
      if (typeof peer.HostName !== "string") continue;
      const host = peer.HostName.toLowerCase();
      if (!TAILNET_NAMES.some((name) => host.startsWith(name))) continue;
      if (taken >= MAX_PEERS) break;
      taken += 1;
      if (typeof peer.DNSName === "string") out.push(`https://${peer.DNSName.replace(/\.+$/, "")}`);
    }
  }
  return out.filter((s) => originOf(s) === s);
}

/**
 * The servers the setup's service for this computer's own agents works for, by the loopback address its homes keep
 * (on a Mac it keeps them in `~/.agentes-runner/host`, or `~/.dougbot-runner/host` under upstream DougBot's names).
 */
export function hostServers(): string[] {
  const out: string[] = [];
  for (const root of hostOrgsRoots()) {
    let entries: string[];
    try {
      entries = readdirSync(root);
    } catch {
      continue;
    }
    for (const entry of entries) {
      try {
        const config: unknown = JSON.parse(readFileSync(join(root, entry, "config.json"), "utf8"));
        if (isRecord(config) && config.managedBy === "host" && typeof config.server === "string") {
          const origin = originOf(config.server);
          if (origin && !out.includes(origin)) out.push(origin);
        }
      } catch {
        // A home with no readable config isn't one.
      }
    }
  }
  return out;
}

/** The loopback ports a server on this computer may answer on: `here`'s, then those of the service's homes. */
export function localPorts(home: string): number[] {
  const ports: number[] = [];
  for (const server of [...here(home), ...hostServers()]) {
    if (!isLoopback(server)) continue;
    const url = new URL(server);
    const port = url.port ? Number(url.port) : 80;
    if (!ports.includes(port)) ports.push(port);
  }
  return ports;
}

const served = new Map<string, { at: number; value: boolean }>();

/**
 * Whether `origin` is a server on this computer that people reach at another address (Tailscale, a domain): a server
 * answering on a loopback port here gives it as its own. Its own computer is set up on its own, as a loopback
 * server's is, so the app doesn't pair this computer with it a second time. An SSH tunnel to that server on one of
 * those ports reads the same while it is open: "This Mac" hides then, the safe way round.
 */
export async function servedHere(home: string, origin: string, now: number = Date.now()): Promise<boolean> {
  const key = `${home}\u0000${origin}`;
  const known = served.get(key);
  if (known && now - known.at < SERVED_HERE_TTL_MS) return known.value;
  let value = false;
  for (const port of localPorts(home)) {
    const answer = await httpWithin(port, "GET", "/api/instance", null, PROBE_WAIT_MS);
    if (answer?.status !== 200) continue;
    try {
      const instance: unknown = JSON.parse(answer.body);
      if (isRecord(instance) && instance.url === origin) {
        value = true;
        break;
      }
    } catch {
      // Not a server.
    }
  }
  served.set(key, { at: now, value });
  return value;
}

/** For tests. */
export const forgetServedHere = (): void => served.clear();

export function find(home: string, status: Record<string, unknown> | null): Candidate[] {
  const out: Candidate[] = [];
  const add = (server: string, where: Candidate["where"]) => {
    if (!out.some((c) => c.server === server)) out.push({ server, where });
  };
  for (const s of here(home)) add(s, "here");
  for (const s of status ? tailnetServers(status) : []) add(s, "tailnet");
  return out;
}

export async function discover(): Promise<Candidate[]> {
  return find(homeDir(), await statusJson());
}
