import type { EventEmitter } from "node:events";
import type { ChildProcess } from "./spawn";

/**
 * Process-group cleanup for CLI brains (`docs/adr/doug-0095-idle-cli-sessions-and-process-cleanup.md` §1):
 * Claude Code and Codex spawn stdio MCP servers in their own process group while launching agent shell commands
 * in separate process groups (`detached`). Starting the CLI as a POSIX process-group leader (`detached: true`)
 * and signaling `-pid` when the leader exits reaps any lingering MCP children within `GROUP_KILL_GRACE_MS`
 * without touching detached dev servers or Windows consoles (`taskkill /T /F` handles Windows trees).
 */
export const PROVIDER_PROCESS_GROUP = process.platform !== "win32";

export const GROUP_KILL_GRACE_MS = 2_000;

export interface EndProcessGroupOptions {
  graceMs?: number;
  platform?: NodeJS.Platform;
}

function signalProcessGroup(leader: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-leader, signal);
    return true;
  } catch {
    return false;
  }
}

export function endProcessGroupOnExit(child: ChildProcess, opts?: EndProcessGroupOptions): void {
  const platform = opts?.platform ?? process.platform;
  const leader = child.pid;
  if (
    platform === "win32" ||
    leader === undefined ||
    !Number.isInteger(leader) ||
    leader <= 1 ||
    leader === process.pid
  )
    return;
  const graceMs = opts?.graceMs ?? GROUP_KILL_GRACE_MS;
  let cleaned = false;
  const onExit = () => {
    if (cleaned) return;
    cleaned = true;
    if (!signalProcessGroup(leader, "SIGTERM")) return;
    const timer = setTimeout(() => {
      signalProcessGroup(leader, "SIGKILL");
    }, graceMs);
    timer.unref?.();
  };
  if (typeof child.exitCode === "number" || child.signalCode) {
    onExit();
    return;
  }
  (child as unknown as EventEmitter).once("exit", onExit);
}
