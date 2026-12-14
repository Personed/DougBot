/**
 * The one way the runner starts a program. Every file under `runner/` starts its processes through here
 * (`test/runner/spawn-gate.test.ts` holds it), so two rules hold for all of them on Windows:
 *
 * - No console window. The desktop app starts the runner with no console window of its own
 *   (`CREATE_NO_WINDOW`), and a console program started without `windowsHide` would get a window of its
 *   own: a PowerShell or cmd window popping up on every command an agent runs. `windowsHide` is always on
 *   (libuv's `CREATE_NO_WINDOW` when no stdio is inherited, and `SW_HIDE`): the child gets a console with no
 *   window, which everything it starts in turn inherits, so a CLI's own shells stay hidden too.
 * - No `detached` unless the child must outlive the runner (`spawnOutliving`). On Windows `detached` is
 *   `DETACHED_PROCESS`: the child has no console at all, so every console program it starts (Claude Code's
 *   shells, git, node) opens a new, visible window, which is what `windowsHide` can't reach. Process groups
 *   don't exist there either: a tree is stopped with `taskkill /T` (`killTree` in `exec.ts`), and a child that
 *   isn't detached ends with the runner (libuv's job object), as a brain's should. Elsewhere `detached` keeps
 *   its meaning: its own process group, which `killTree` signals whole.
 *
 * The same approach as the lab app's single process launcher (one place that spawns, `windowsHide` always).
 */
import * as cp from "node:child_process";
import { promisify } from "node:util";

export type {
  ChildProcess,
  ChildProcessWithoutNullStreams,
  ExecFileException,
  SpawnOptions,
} from "node:child_process";

type Options = Record<string, unknown> & { detached?: unknown; windowsHide?: unknown };

/** The options a spawn goes with here: `windowsHide` on, and on Windows no `detached` unless it must outlive. */
export function runnerSpawnOptions<T extends object | null | undefined>(
  options: T,
  outlive = false,
  platform: NodeJS.Platform = process.platform,
): Options {
  const out: Options = { ...(options as Options | null | undefined), windowsHide: true };
  if (platform === "win32" && !outlive && "detached" in out) delete out.detached;
  return out;
}

/**
 * The call's arguments with its options put right: `(file, args?, options?, callback?)`, the options in place
 * or added where Node looks for them (after the args, before a callback).
 */
function withOptions(rest: unknown[], outlive: boolean): unknown[] {
  const out = [...rest];
  // The args (an array, or an undefined one with more after it), then the options.
  const i = Array.isArray(out[0]) || (out[0] == null && out.length > 1) ? 1 : 0;
  if (i === 1 && out[0] == null) out[0] = [];
  const at = out[i];
  if (typeof at === "function") out.splice(i, 0, runnerSpawnOptions(undefined, outlive));
  else out[i] = runnerSpawnOptions(at as object | null | undefined, outlive);
  return out;
}

/** `child_process.spawn`, with no console window and no `detached` on Windows. */
export const spawn = ((command: string, ...rest: unknown[]) =>
  (cp.spawn as (...a: unknown[]) => cp.ChildProcess)(command, ...withOptions(rest, false))) as typeof cp.spawn;

/**
 * `spawn` for a child that must outlive the runner (a task's wrapper): `detached` as asked on every platform.
 * On Windows that child has no console, so whatever it starts must go with `windowsHide` itself.
 */
export const spawnOutliving = ((command: string, ...rest: unknown[]) =>
  (cp.spawn as (...a: unknown[]) => cp.ChildProcess)(command, ...withOptions(rest, true))) as typeof cp.spawn;

/** `child_process.spawnSync`, with no console window. */
export const spawnSync = ((command: string, ...rest: unknown[]) =>
  (cp.spawnSync as (...a: unknown[]) => unknown)(command, ...withOptions(rest, false))) as typeof cp.spawnSync;

/** `child_process.execFile`, with no console window (also through `util.promisify`). */
export const execFile = ((file: string, ...rest: unknown[]) =>
  (cp.execFile as (...a: unknown[]) => cp.ChildProcess)(file, ...withOptions(rest, false))) as typeof cp.execFile;
const promisedExecFile = (cp.execFile as unknown as Record<symbol, unknown>)[promisify.custom];
if (typeof promisedExecFile === "function") {
  Object.defineProperty(execFile, promisify.custom, {
    value: (file: string, ...rest: unknown[]) => promisedExecFile(file, ...withOptions(rest, false)),
  });
}

/** `child_process.execFileSync`, with no console window. */
export const execFileSync = ((file: string, ...rest: unknown[]) =>
  (cp.execFileSync as (...a: unknown[]) => unknown)(file, ...withOptions(rest, false))) as typeof cp.execFileSync;

/** `Bun.spawn`, with no console window and no `detached` on Windows. */
export const bunSpawn = ((cmd: string[], options?: object) =>
  Bun.spawn(cmd, runnerSpawnOptions(options) as Parameters<typeof Bun.spawn>[1])) as typeof Bun.spawn;
