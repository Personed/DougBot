/**
 * A runner installed with the terminal's command keeps up with its server on its own (docs/adr/doug-0164-runner-updates-itself.md).
 *
 * The server says in `welcome` which bundle it hands out (`runner.sha256`). A runner that may update itself and runs
 * another restarts at a stopping point (`restartWhenIdle`); its service starts it again, and that start, outside any
 * box, takes the server's bundle before anything runs (`updateAtStart`). The runner inside a box only asks for the
 * restart: the file it runs from is read-only there, and nothing inside a box writes what the next start trusts.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { StoredConfig } from "./config";
import { RUNNER_BUNDLE, TALOS_BUNDLE } from "./names";

/** `off` (or `0`, `false`, `no`) in the service's environment keeps this runner as it is. */
export const AUTO_UPDATE_ENV = "TALOS_RUNNER_AUTO_UPDATE";

/** How long a start waits for the server's bundle before it goes on with the one it has. */
export const UPDATE_FETCH_MS = 30_000;

/** A restart for a bundle that didn't come (the download failed at start) isn't asked again before this. */
export const RETRY_AFTER_MS = 6 * 60 * 60_000;

/** Where the last restart asked for an update is noted, in the runner's home. */
export const AUTO_UPDATE_FILE = "auto-update.json";

export interface UpdateSituation {
  env: Record<string, string | undefined>;
  stored: Pick<StoredConfig, "managedBy" | "mode"> | null;
  compiled: boolean;
  /** The file this runner runs from (`selfCommand`'s script). */
  script: string | undefined;
}

/**
 * Why this runner doesn't update itself, or null when it does: the desktop app and the server's own computer update
 * it themselves, a root runner never takes code from the server, a single executable is replaced whole, and only a
 * service starts it again after the restart.
 */
export function autoUpdateRefusal(s: UpdateSituation): string | null {
  const off = s.env[AUTO_UPDATE_ENV]?.trim().toLowerCase();
  if (off && ["off", "0", "false", "no"].includes(off)) return `${AUTO_UPDATE_ENV}=${off}`;
  if (s.stored?.managedBy === "desktop") return "the desktop app updates it";
  if (s.stored?.managedBy === "host") return "the server's computer updates it";
  if (s.stored?.mode === "system") return "a root runner is updated with the installer";
  if (s.compiled) return "a single executable is replaced whole";
  // A runner run from its sources (or anything but the installed bundle) is never written over with the bundle.
  if (!s.script || ![TALOS_BUNDLE, "agentes-runner.mjs"].includes(path.basename(s.script))) {
    return "it doesn't run from the installed bundle";
  }
  if (!s.env.AGENTES_RUNNER_SERVICE) return "no service starts it again";
  return null;
}

export const digestOf = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The file's digest, or null when it can't be read. */
export function fileDigest(file: string): string | null {
  try {
    return digestOf(readFileSync(file));
  } catch {
    return null;
  }
}

/** What a download must look like before it replaces the runner (the same check `update` makes). */
export const looksLikeRunner = (text: string) => text.startsWith("#!") && text.includes("agentes-runner");

export type UpdateOutcome = { kind: "updated"; digest: string } | { kind: "same" } | { kind: "failed"; why: string };

/** Takes the server's bundle over `script` when it differs. Never throws: a start goes on whatever happens here. */
export async function updateScript(o: {
  server: string;
  script: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): Promise<UpdateOutcome> {
  const url = `${o.server.replace(/\/+$/, "")}/runner/${RUNNER_BUNDLE}`;
  let text: string;
  try {
    const res = await (o.fetch ?? fetch)(url, { signal: AbortSignal.timeout(o.timeoutMs ?? UPDATE_FETCH_MS) });
    if (!res.ok) return { kind: "failed", why: `the server answered ${res.status}` };
    text = await res.text();
  } catch (error) {
    return {
      kind: "failed",
      why: error instanceof Error && error.name === "TimeoutError" ? "timed out" : "unreachable",
    };
  }
  if (!looksLikeRunner(text)) return { kind: "failed", why: "what came isn't the runner" };
  const digest = digestOf(text);
  if (digest === fileDigest(o.script)) return { kind: "same" };
  const next = `${o.script}.new`;
  try {
    writeFileSync(next, text, { mode: 0o755 });
    renameSync(next, o.script);
  } catch (error) {
    rmSync(next, { force: true });
    return {
      kind: "failed",
      why: `couldn't write ${path.basename(o.script)} (${(error as NodeJS.ErrnoException).code ?? "error"})`,
    };
  }
  return { kind: "updated", digest };
}

interface Tried {
  sha256: string;
  at: number;
}

function readTried(home: string): Tried | null {
  try {
    const t = JSON.parse(readFileSync(path.join(home, AUTO_UPDATE_FILE), "utf8")) as Partial<Tried>;
    return typeof t.sha256 === "string" && typeof t.at === "number" ? { sha256: t.sha256, at: t.at } : null;
  } catch {
    return null;
  }
}

/**
 * Whether the server's bundle (`served`) calls for a restart of this runner (`own`), noting it when it does. The same
 * bundle asked for again within `RETRY_AFTER_MS` means the start couldn't take it: no restart in a loop for it.
 */
export function restartForUpdate(o: {
  home: string;
  own: string | null;
  served: string | undefined;
  now: number;
}): boolean {
  if (!o.served || !o.own || o.served === o.own) return false;
  const tried = readTried(o.home);
  if (tried && tried.sha256 === o.served && o.now - tried.at < RETRY_AFTER_MS) return false;
  try {
    writeFileSync(path.join(o.home, AUTO_UPDATE_FILE), JSON.stringify({ sha256: o.served, at: o.now }));
  } catch {
    // Unnoted, the next welcome may ask again: still a restart at a stopping point, never a loop of failures alone.
  }
  return true;
}
