/**
 * The runner's side of the Windows console e2e (`console-e2e.ts` starts it with no console window, as the desktop app
 * starts the runner). Each case goes through the runner's own code (`runner/spawn.ts`, `exec.ts`, `executors.ts`,
 * the task wrapper) and writes what it saw to the report; the console e2e decides.
 *
 * Ported from the lab app's Windows checks: the launcher's own checks (`process-launcher-e2e`: stdin, stdout,
 * stderr, exit code, kill, a missing program, 5 MB of output) and Claude's `.cmd` launcher (`claude-windows-cmd-e2e`:
 * npm's launcher starts the CLI with no cmd.exe between, another launcher through cmd.exe, the arguments arriving
 * unchanged, the CLI stopped with its tree), plus a console probe under each.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { killTree, runCommand } from "../../runner/exec";
import { cliSpawn } from "../../runner/executors";
import { execFileSync, spawn, spawnOutliving } from "../../runner/spawn";
import { WRAPPER_SOURCE } from "../../runner/tasks";
import { POWERSHELL, type Probe, pathOf, probeArgs, readProbe, withPath } from "./probes";

const [root = "", reportFile = ""] = process.argv.slice(2);
if (process.platform !== "win32" || !root || !reportFile) {
  process.stderr.write("Usage (Windows): bun console-host.ts <root> <report.json>\n");
  process.exit(2);
}

interface Case {
  name: string;
  passed: boolean;
  checks: Record<string, boolean>;
  probe?: Probe | null;
  details?: unknown;
  error?: string;
}

const cases: Case[] = [];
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

async function check(name: string, run: () => Promise<Omit<Case, "name" | "passed">>) {
  try {
    const got = await run();
    const passed = Object.values(got.checks).every(Boolean) && (got.probe === undefined || hidden(got.probe));
    cases.push({ name, passed, ...got });
  } catch (e) {
    cases.push({ name, passed: false, checks: {}, error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  }
  process.stdout.write(`${cases.at(-1)?.passed ? "pass" : "FAIL"}  ${name}\n`);
}

/** The probe ran and its console had no window. */
const hidden = (p: Probe | null | undefined) => !!p && p.hwnd === 0 && p.visible === false;

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function imageName(pid: number): string {
  const row = execFileSync("tasklist", ["/fo", "csv", "/nh", "/fi", `PID eq ${pid}`], { encoding: "utf8" });
  return /^"([^"]+)"/.exec(row.trim())?.[1]?.toLowerCase() ?? "";
}

let n = 0;
const fresh = (what: string) => {
  const dir = path.join(root, `${++n}-${what}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

interface Outcome {
  stdout: string;
  stdoutBytes: number;
  stderr: string;
  exit: { code: number | null; signal: string | null } | null;
  error: { message: string; code: string | null } | null;
}

/** A child as the lab's launcher e2e reads it. */
function settle(child: ReturnType<typeof spawn>): Promise<Outcome> {
  const o: Outcome = { stdout: "", stdoutBytes: 0, stderr: "", exit: null, error: null };
  child.stdout?.on("data", (c: Buffer) => {
    o.stdoutBytes += c.length;
    if (o.stdout.length < 4096) o.stdout += c.toString();
  });
  child.stderr?.on("data", (c: Buffer) => {
    o.stderr += c.toString();
  });
  const events = child as unknown as NodeJS.EventEmitter;
  return new Promise((resolve) => {
    events.once("close", (code: number | null, signal: string | null) => {
      o.exit = { code, signal };
      resolve(o);
    });
    events.once("error", (e: Error & { code?: string }) => {
      o.error = { message: e.message, code: e.code ?? null };
      setTimeout(() => resolve(o), 300);
    });
  });
}

const bun = process.execPath;
const node = (source: string) => [bun, ["-e", source]] as const;
const piped = { stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"] };

// ── The launcher's own checks (the lab's process-launcher-e2e) ────────────────────────────────────────────────────

await check("launcher: stdin in, stdout, stderr and the exit code back", async () => {
  const [file, args] = node(
    `let i="";process.stdin.on("data",c=>{i+=c;process.stdout.write(String(c).toUpperCase())});process.stdin.on("end",()=>{process.stderr.write("stderr:"+i.length);process.exit(7)})`,
  );
  const child = spawn(file, [...args], piped);
  const done = settle(child);
  child.stdin?.write("hello ");
  child.stdin?.end("launcher");
  const o = await done;
  return {
    checks: { stdout: o.stdout === "HELLO LAUNCHER", stderr: o.stderr === "stderr:14", exitCode: o.exit?.code === 7 },
    details: o,
  };
});

await check("launcher: kill ends the program", async () => {
  const [file, args] = node("process.stdout.write('started');process.stdin.resume()");
  const child = spawn(file, [...args], piped);
  const done = settle(child);
  await new Promise((r) => child.stdout?.once("data", r));
  const accepted = child.kill("SIGTERM");
  const o = await done;
  return { checks: { accepted, ended: o.exit !== null, killedFlag: child.killed }, details: o };
});

await check("launcher: a missing program gives ENOENT and no exit", async () => {
  const o = await settle(spawn("C:\\talos-missing\\program.exe", [], piped));
  return { checks: { enoent: o.error?.code === "ENOENT" }, details: o };
});

await check("launcher: 5 MB of output arrives complete", async () => {
  const bytes = 5 * 1024 * 1024;
  const [file, args] = node(`process.stdout.write(Buffer.alloc(${bytes},97),()=>process.exit(0))`);
  const o = await settle(spawn(file, [...args], piped));
  return { checks: { complete: o.stdoutBytes === bytes } };
});

// ── Agent commands (exec.ts: cmd.exe /d /s /c, as run_code and the agent's shell commands run) ──────────────────────

await check("exec: a plain command", async () => {
  const cwd = fresh("exec");
  const r = await runCommand({ command: "echo hello& ver", cwd, timeoutSeconds: 30 });
  return { checks: { exit0: r.exitCode === 0, output: r.stdout.includes("hello") }, details: r };
});

await check("exec: a PowerShell command (-NoProfile -NonInteractive)", async () => {
  const cwd = fresh("exec-ps");
  const out = path.join(cwd, "probe.json");
  const r = await runCommand({ command: `"${POWERSHELL}" ${probeArgs(out).join(" ")}`, cwd, timeoutSeconds: 60 });
  return { checks: { exit0: r.exitCode === 0 }, probe: readProbe(out), details: r };
});

await check("exec: cmd.exe starting PowerShell (a script's own shells)", async () => {
  const cwd = fresh("exec-cmd-ps");
  const out = path.join(cwd, "probe.json");
  const r = await runCommand({
    command: `cmd /c "ping -n 2 127.0.0.1 >nul & "${POWERSHELL}" ${probeArgs(out).join(" ")}"`,
    cwd,
    timeoutSeconds: 60,
  });
  return { checks: { exit0: r.exitCode === 0 }, probe: readProbe(out), details: r };
});

await check("PowerShell started directly", async () => {
  const out = path.join(fresh("ps"), "probe.json");
  const o = await settle(spawn(POWERSHELL, probeArgs(out), piped));
  return { checks: { exit0: o.exit?.code === 0 }, probe: readProbe(out), details: o };
});

// ── A CLI brain's `.cmd` launcher (the lab's claude-windows-cmd-e2e) ─────────────────────────────────────────────

/**
 * The stand-in CLI: records its pid, parent and argv, then starts PowerShell the way a CLI's shell tool does (Node's
 * spawn with no windowsHide), whose probe says whether it got a window. It stays until stopped.
 */
function standIn(record: string, probeOut: string) {
  return [
    'const fs = require("node:fs");',
    'const cp = require("node:child_process");',
    `const file = ${JSON.stringify(record)};`,
    'fs.writeFileSync(file + ".tmp", JSON.stringify({ pid: process.pid, ppid: process.ppid, argv: process.argv.slice(2) }));',
    'fs.renameSync(file + ".tmp", file);',
    `cp.spawn(${JSON.stringify(POWERSHELL)}, ${JSON.stringify(probeArgs(probeOut))}, { stdio: "ignore" });`,
    "process.stdin.resume();",
    "setInterval(() => {}, 1000);",
    "",
  ].join("\n");
}

const ARGV = ["--output-format", "stream-json", "--setting-sources=user,project,local", "", "a b", "100%", "%PATH%"];

const VARIANTS = [
  {
    name: "npm",
    throughCmd: false,
    install: (bin: string, source: string) => {
      const program = path.join(bin, "node_modules", "@anthropic-ai", "claude-code");
      mkdirSync(program, { recursive: true });
      writeFileSync(path.join(program, "cli.js"), source);
      const wrapper = path.join(bin, "claude.cmd");
      writeFileSync(
        wrapper,
        [
          "@ECHO off",
          "GOTO start",
          ":find_dp0",
          "SET dp0=%~dp0",
          "EXIT /b",
          ":start",
          "SETLOCAL",
          "CALL :find_dp0",
          `SET _prog=${bun}`,
          'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
          "",
        ].join("\r\n"),
      );
      return wrapper;
    },
  },
  {
    name: "other-wrapper",
    throughCmd: true,
    install: (bin: string, source: string) => {
      writeFileSync(path.join(bin, "stand-in.cjs"), source);
      const wrapper = path.join(bin, "claude.cmd");
      writeFileSync(wrapper, `@"${bun}" "%~dp0stand-in.cjs" %*\r\n`);
      return wrapper;
    },
  },
];

for (const variant of VARIANTS) {
  await check(`brain launcher (${variant.name}): started as brain.ts starts Claude Code`, async () => {
    const dir = fresh(`claude-${variant.name}`);
    const bin = path.join(dir, "Jane Doe", "npm");
    mkdirSync(bin, { recursive: true });
    const record = path.join(dir, "stand-in.json");
    const out = path.join(dir, "probe.json");
    variant.install(bin, standIn(record, out));
    const workspace = path.join(dir, "workspace");
    mkdirSync(workspace);
    const pathList = `${bin};${pathOf(process.env)}`;
    // As brain.ts does: cliSpawn on the bare name, then the runner's spawn with pipes and its verbatim flag.
    const run = cliSpawn(["claude"], ARGV, pathList);
    const child = spawn(run.file, run.args, {
      cwd: workspace,
      env: { ...withPath(process.env, pathList), ...run.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsVerbatimArguments: run.windowsVerbatimArguments,
    });
    const started = await waitFor(() => {
      try {
        return JSON.parse(readFileSync(record, "utf8")) as { pid: number; ppid: number; argv: string[] };
      } catch {
        return null;
      }
    }, 15_000);
    if (!started) throw new Error("The stand-in did not start.");
    const parent = imageName(started.ppid);
    const probe = await waitFor(() => readProbe(out), 30_000);
    killTree(child, "SIGTERM");
    const stopped = await waitFor(() => (running(started.pid) ? null : true), 15_000);
    return {
      checks: {
        launchedAs: variant.throughCmd ? /cmd\.exe$/i.test(run.file) : run.file === bun,
        parent: (parent === "cmd.exe") === variant.throughCmd,
        argvUnchanged: JSON.stringify(started.argv) === JSON.stringify(ARGV),
        stoppedWithTree: stopped === true,
      },
      probe,
      details: { run: { file: run.file, args: run.args }, argv: started.argv, parent },
    };
  });
}

// ── A background task (the wrapper outlives the runner: detached on Windows too) ──────────────────────────────────

await check("task wrapper: detached, its command's console still has no window", async () => {
  const dir = fresh("task");
  const out = path.join(dir, "probe.json");
  const wrapper = path.join(dir, "wrap.mjs");
  writeFileSync(wrapper, WRAPPER_SOURCE);
  const comspec = process.env.ComSpec ?? "C:\\Windows\\System32\\cmd.exe";
  writeFileSync(
    path.join(dir, "spec.json"),
    JSON.stringify({
      file: comspec,
      args: ["/d", "/s", "/c", `"echo from-task& "${POWERSHELL}" ${probeArgs(out).join(" ")}"`],
      verbatim: true,
      cwd: dir,
      maxSeconds: 120,
    }),
  );
  const child = spawnOutliving(bun, [wrapper, dir], { cwd: dir, stdio: "ignore", detached: true });
  (child as unknown as NodeJS.EventEmitter).on("error", () => {});
  child.unref();
  const exit = await waitFor(() => {
    const f = path.join(dir, "exit.json");
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as { exitCode?: number }) : null;
  }, 90_000);
  const logged = existsSync(path.join(dir, "stdout.log")) ? readFileSync(path.join(dir, "stdout.log"), "utf8") : "";
  return {
    checks: { ended: exit !== null, exit0: exit?.exitCode === 0, outputKept: logged.includes("from-task") },
    probe: readProbe(out),
    details: { exit, logged },
  };
});

writeFileSync(reportFile, JSON.stringify({ passed: cases.every((c) => c.passed), cases }, null, 2));
process.exit(0);
