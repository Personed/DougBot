/**
 * Windows e2e: nothing the runner starts opens a window (`bun apps/server/scripts/windows-e2e/console-e2e.ts
 * [<compiled runner.exe>]`, on Windows only; the Windows QA workflow runs it).
 *
 * A watch records every visible top-level window that appears (`EnumWindows`) while:
 * 1. `console-host.ts` runs the runner's own code with no console window of its own, as the desktop app starts the
 *    runner (`CREATE_NO_WINDOW`): agent commands, PowerShell, a CLI's `.cmd` launcher whose CLI starts its own
 *    shell, a background task; each with a probe that says whether its console got a window;
 * 2. the compiled runner (when given) does the same as the app's sidecar: `--version`, `doctor --json` (which looks
 *    for the CLIs, a stand-in `claude.cmd` on the PATH among them) and `task-wrapper`.
 * Any new window fails it. Then a control does it the old way (a detached child starting PowerShell), which must
 * show a window and be seen: the proof the watch and the probe can see one at all.
 */
import * as cp from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "../../runner/spawn";
import {
  encoded,
  type NewWindow,
  POWERSHELL,
  pathOf,
  probeArgs,
  readProbe,
  readWatch,
  watchScript,
  withPath,
} from "./probes";

if (process.platform !== "win32") {
  process.stderr.write("Windows only.\n");
  process.exit(2);
}

const runner = process.argv[2] ? path.resolve(process.argv[2]) : null;
const root = mkdtempSync(path.join(tmpdir(), "talos console e2e "));
const reportFile = path.resolve(process.env.CONSOLE_E2E_REPORT ?? "console-e2e-report.json");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(read: () => T | null, timeoutMs: number): Promise<T | null> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = read();
    if (v !== null) return v;
    if (Date.now() > end) return null;
    await sleep(50);
  }
}

/** Runs a program as the app runs the runner (no console window, pipes), its output kept; its exit code. */
function run(file: string, args: string[], env: NodeJS.ProcessEnv = process.env, timeoutMs = 300_000) {
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout?.on("data", (c: Buffer) => {
      out += c.toString();
      process.stdout.write(c);
    });
    child.stderr?.on("data", (c: Buffer) => {
      out += c.toString();
      process.stderr.write(c);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    const events = child as unknown as NodeJS.EventEmitter;
    events.once("error", (e: Error) => {
      clearTimeout(timer);
      resolve({ code: null, out: `${out}${e.message}` });
    });
    events.once("close", (code: number | null) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

/** Starts the window watch; `stop()` ends it and gives the windows that appeared. */
async function watch(name: string) {
  const dir = path.join(root, `watch-${name}`);
  mkdirSync(dir, { recursive: true });
  const log = path.join(dir, "windows.log");
  const ready = path.join(dir, "ready");
  const stopFile = path.join(dir, "stop");
  const child = spawn(
    POWERSHELL,
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded(watchScript(log, ready, stopFile))],
    {
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let err = "";
  child.stderr?.on("data", (c: Buffer) => {
    err += c.toString();
  });
  if (!(await waitFor(() => (existsSync(ready) ? true : null), 60_000)))
    throw new Error(`The window watch did not start: ${err}`);
  return {
    async stop(): Promise<NewWindow[]> {
      await sleep(1500);
      writeFileSync(stopFile, "");
      await new Promise((r) => (child as unknown as NodeJS.EventEmitter).once("close", r));
      return readWatch(log).map((w) => ({ ...w, image: imageOf(w.pid) }));
    },
  };
}

function imageOf(pid: number): string {
  try {
    const row = cp.execFileSync("tasklist", ["/fo", "csv", "/nh", "/fi", `PID eq ${pid}`], {
      encoding: "utf8",
      windowsHide: true,
    });
    return /^"([^"]+)"/.exec(row.trim())?.[1] ?? "(gone)";
  } catch {
    return "(gone)";
  }
}

const report: Record<string, unknown> = { root };
const failures: string[] = [];

// ── 1. The runner's code, with no console window of its own ─────────────────────────────────────────────────────
{
  const w = await watch("runner-code");
  const hostReport = path.join(root, "host-report.json");
  const host = await run(process.execPath, [
    path.join(import.meta.dir, "console-host.ts"),
    path.join(root, "host"),
    hostReport,
  ]);
  const windows = await w.stop();
  const cases = existsSync(hostReport) ? JSON.parse(readFileSync(hostReport, "utf8")) : null;
  report.runnerCode = { exit: host.code, windows, cases };
  if (host.code !== 0 || !cases?.passed) failures.push("runner code: a case failed (see runnerCode.cases)");
  if (windows.length) failures.push(`runner code: ${windows.length} window(s) appeared`);
}

// ── 2. The compiled runner, as the desktop app starts its sidecar ───────────────────────────────────────────────
if (runner) {
  const w = await watch("compiled-runner");
  const home = path.join(root, "runner home");
  const bin = path.join(root, "cli bin");
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const probeOut = path.join(root, "doctor-claude-probe.json");
  // A stand-in Claude Code the doctor finds on the PATH: it starts PowerShell as a CLI's shell would, then says its version.
  writeFileSync(
    path.join(bin, "claude-stand-in.cjs"),
    [
      'const cp = require("node:child_process");',
      `cp.spawnSync(${JSON.stringify(POWERSHELL)}, ${JSON.stringify(probeArgs(probeOut))}, { stdio: "ignore" });`,
      'process.stdout.write("2.1.300 (Claude Code)\\n");',
    ].join("\n"),
  );
  writeFileSync(path.join(bin, "claude.cmd"), `@"${process.execPath}" "%~dp0claude-stand-in.cjs" %*\r\n`);
  const env = { ...withPath(process.env, `${bin};${pathOf(process.env)}`), AGENTES_RUNNER_HOME: home };
  const version = await run(runner, ["--version"], env);
  const doctor = await run(runner, ["doctor", "--json"], env);
  // A background task through the compiled runner's own wrapper (`task-wrapper`, detached as the runner starts it).
  const task = path.join(root, "compiled task");
  mkdirSync(task, { recursive: true });
  const taskProbe = path.join(task, "probe.json");
  writeFileSync(
    path.join(task, "spec.json"),
    JSON.stringify({
      file: process.env.ComSpec ?? "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", `"echo from-compiled-task& "${POWERSHELL}" ${probeArgs(taskProbe).join(" ")}"`],
      verbatim: true,
      cwd: task,
      maxSeconds: 120,
    }),
  );
  const wrapped = await run(runner, ["task-wrapper", task], env, 120_000);
  const windows = await w.stop();
  const exit = existsSync(path.join(task, "exit.json"))
    ? JSON.parse(readFileSync(path.join(task, "exit.json"), "utf8"))
    : null;
  const taskOut = existsSync(path.join(task, "stdout.log")) ? readFileSync(path.join(task, "stdout.log"), "utf8") : "";
  const doctorProbe = readProbe(probeOut);
  const taskProbeRead = readProbe(taskProbe);
  report.compiledRunner = {
    version: version.code,
    versionOut: version.out.trim(),
    doctor: doctor.code,
    doctorProbe,
    task: { exit, out: taskOut, probe: taskProbeRead, wrapperExit: wrapped.code },
    windows,
  };
  if (version.code !== 0) failures.push("compiled runner: --version failed");
  if (!doctorProbe) failures.push("compiled runner: doctor did not start the stand-in claude.cmd");
  else if (doctorProbe.hwnd !== 0 || doctorProbe.visible)
    failures.push("compiled runner: doctor's CLI probe had a window");
  if (exit?.exitCode !== 0 || !taskOut.includes("from-compiled-task"))
    failures.push("compiled runner: task-wrapper failed");
  if (taskProbeRead?.hwnd !== 0 || taskProbeRead.visible)
    failures.push("compiled runner: the task's console had a window");
  if (windows.length) failures.push(`compiled runner: ${windows.length} window(s) appeared`);
}

// ── 3. The control: the old way must show a window, and be seen ────────────────────────────────────────────────
{
  const w = await watch("control");
  const out = path.join(root, "control-probe.json");
  // A detached child (no console, as `detached: true` gives on Windows) starting PowerShell with no windowsHide.
  const child = cp.spawn(
    process.execPath,
    [
      "-e",
      `require("node:child_process").spawn(${JSON.stringify(POWERSHELL)}, ${JSON.stringify(probeArgs(out))}, { stdio: "ignore" }).on("exit", () => process.exit(0))`,
    ],
    { detached: true, stdio: "ignore", windowsHide: true },
  );
  child.unref();
  const probe = await waitFor(() => readProbe(out), 60_000);
  await sleep(2000);
  const windows = await w.stop();
  report.control = { probe, windows };
  // The probe's own word is the proof; the watch's is the second one, which a desktop GitHub doesn't show may lack.
  if (!probe?.visible) failures.push("control: the old way showed no window, so the probes prove nothing here");
  report.controlWatchSawIt = windows.length > 0;
}

report.failures = failures;
report.passed = failures.length === 0;
writeFileSync(reportFile, JSON.stringify(report, null, 2));
process.stdout.write(`\n${JSON.stringify({ passed: report.passed, failures }, null, 2)}\nReport: ${reportFile}\n`);
try {
  rmSync(root, { recursive: true, force: true });
} catch {}
process.exit(failures.length ? 1 : 0);
