/**
 * This computer as the server here's own computer for agents, with no code: the server knows `HOST_COMPUTER_TOKEN`
 * (`local-server.ts` wrote it), and `agentes-runner host --once` trades it for one connection per organization the
 * server serves here, written as homes in `~/.agentes-runner/orgs/<orgId>` (`managedBy: "host"`, pointing at the
 * loopback address) without starting anything. The app then runs each home's runner itself, as it runs every home
 * (`Runners.rescan`). It syncs when the server answers, every minute, at once when the site reports a new
 * organization, and with `--rotate` for a home whose token the server refused. A new home gets the app's first
 * tools from the popover (`host://new`).
 */
import { execFile } from "node:child_process";
import { validHomeId } from "./ids";
import { cancelled, checkTailnet, ensureServed, folder, isRunning, loopback } from "./local-server";
import { isMac, runnerBinary, runnerRoot } from "./paths";
import { runProgram } from "./process";
import { runners } from "./runners";
import { emitTo } from "./windows";

const EVERY_MS = 60_000;
/** `host --once` answers in a second or two: past this it is stuck (it holds the sync's lock meanwhile), and the next minute's sync tries again. */
const SYNC_WAIT_MS = 60_000;
export const NEW_HOME_EVENT = "host://new";

/** This computer's name for the server (Settings › Computers): the Mac's own, else its host name (null: the runner takes the host's). */
export function computerName(): Promise<string | null> {
  if (!isMac()) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("scutil", ["--get", "ComputerName"], { encoding: "utf8" }, (error, stdout) => {
      const name = error ? "" : stdout.trim();
      resolve(name && Array.from(name).length <= 64 ? name : null);
    });
  });
}

/** The one JSON line of `host --once`: the homes written (`fresh`: made now) and the organizations gone. */
export function parse(stdout: string): { homes: Array<[string, boolean]>; gone: string[] } | null {
  const line = stdout
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.startsWith("{"));
  if (!line) return null;
  let value: { status?: unknown; homes?: unknown; gone?: unknown };
  try {
    value = JSON.parse(line) as typeof value;
  } catch {
    return null;
  }
  if (value.status !== "on" || !Array.isArray(value.homes)) return null;
  const id = (v: unknown): string | null => (typeof v === "string" && validHomeId(v) ? v : null);
  const homes: Array<[string, boolean]> = [];
  for (const home of value.homes as Array<{ orgId?: unknown; new?: unknown }>) {
    const orgId = id(home?.orgId);
    if (orgId) homes.push([orgId, home.new === true]);
  }
  const gone = Array.isArray(value.gone)
    ? (value.gone as unknown[]).map(id).filter((v): v is string => v !== null)
    : [];
  return { homes, gone };
}

/** One sync at a time (the runner takes no lock of its own for `--once`). */
let running: Promise<void> = Promise.resolve();

/** One sync now, then the homes it wrote run and the gone ones stop. Nothing while the server here isn't up. */
export function syncNow(rotate: readonly string[] = []): Promise<void> {
  const next = running.then(() => sync(rotate)).catch(() => {});
  running = next;
  return next;
}

async function sync(rotate: readonly string[]): Promise<void> {
  if (!isRunning()) return;
  const runner = runnerBinary();
  const server = loopback();
  if (!runner || !server) return;
  // A home this sync wrote in the folder shared with the agentes.chat app goes on in DougBot's own, never made anew.
  // If any home is still waiting for an exiting runner to release its lock, skip this tick rather than rotating tokens.
  if (runners.moveOwnHomes().waiting > 0) return;
  const args = ["host", "--once", "--server", server, "--token-file", folder().hostToken(), "--state", runnerRoot()];
  const name = await computerName();
  if (name) args.push("--name", name);
  for (const org of rotate) args.push("--rotate", org);
  let ran: Awaited<ReturnType<typeof runProgram>>;
  try {
    ran = await runProgram(runner, args, SYNC_WAIT_MS, cancelled);
  } catch {
    return;
  }
  const result = parse(ran.out);
  if (!result) return;
  for (const org of result.gone) await runners.remove(org).catch(() => {});
  await runners.rescan();
  for (const org of rotate.filter((o) => result.homes.some(([id]) => id === o))) await runners.restart(org);
  for (const [org, fresh] of result.homes) {
    if (fresh && runners.has(org)) emitTo("popover", NEW_HOME_EVENT, org);
  }
}

let wake: (() => void) | null = null;
let woken = false;

/** A sync soon (the server answered, the site has a new organization). */
export function trigger(): void {
  woken = true;
  wake?.();
}

/**
 * Every minute, or sooner when woken, for as long as the app runs (and Tailscale shares the server here again once it
 * can, with reach on).
 */
export function start(): void {
  void (async () => {
    for (;;) {
      if (!woken) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, EVERY_MS);
          function done() {
            clearTimeout(timer);
            wake = null;
            resolve();
          }
          wake = done;
        });
      }
      woken = false;
      if (runners.isQuitting()) return;
      // Tailscale turned off here since: its line says nobody else reaches it, until it is shared again.
      await checkTailnet().catch(() => {});
      await ensureServed().catch(() => {});
      await syncNow([]);
    }
  })();
}
