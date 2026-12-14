/**
 * Windows e2e: the PowerShell installer in a home whose path has letters outside ASCII (`bun
 * apps/server/scripts/windows-e2e/installer-utf8.ts <powershell|pwsh> [<home>]`, on Windows only; the Windows runner
 * workflow runs it under Windows PowerShell 5.1 and under PowerShell 7).
 *
 * The real installer text runs as `irm | iex` runs it, against a server of this script's own that serves a stand-in
 * runner (it only records how it was started), with this computer's Bun in the runtime folder so nothing is
 * downloaded. Then, for a home like `C:\Users\Public\José Müller\runner-home`:
 * - the launcher `bin\agentes-runner.cmd` is plain ASCII and finds its own folder (`%~dp0`), and both it and
 *   `talos-runner.cmd` start the runner from there;
 * - the start script `bin\agentes-runner-start.ps1` is UTF-8 with a byte order mark, and the runner it starts (by the
 *   scheduled task, or by the Startup folder's `.cmd` where tasks are refused) reads the home back letter for letter.
 */
import * as cp from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { installScriptPowerShell, RUNNER_BUN_VERSION } from "../../runner/install-script";

if (process.platform !== "win32") {
  console.log("installer-utf8: Windows only");
  process.exit(0);
}

const shell = process.argv[2] === "pwsh" ? "pwsh" : "powershell";
const NAME = `Jos\u00e9 M\u00fcller`;
const home = process.argv[3] ?? path.join("C:\\Users\\Public", NAME, `runner-home-${shell}`);
const work = path.join(path.dirname(home), `served-${shell}`);
rmSync(home, { recursive: true, force: true });
mkdirSync(path.join(work, "runner"), { recursive: true });
mkdirSync(path.join(home, "runtime"), { recursive: true });

// The stand-in runner: `pair` succeeds; `start` and `status` write down the home they were started with.
writeFileSync(
  path.join(work, "runner", "agentes-runner.mjs"),
  `import { writeFileSync } from "node:fs";
import path from "node:path";
const home = process.env.AGENTES_RUNNER_HOME ?? "";
const verb = process.argv[2];
if (verb === "start" || verb === "status") writeFileSync(path.join(home, verb + ".txt"), home, "utf8");
if (verb === "start") await new Promise((r) => setTimeout(r, 2000));
`,
);
// This computer's Bun is the pinned one as far as the installer can tell: it is kept, not downloaded.
copyFileSync(process.execPath, path.join(home, "runtime", "bun.exe"));
const bunVersion = cp.spawnSync(process.execPath, ["--version"], { encoding: "utf8" }).stdout.trim();

const server = Bun.serve({
  port: 0,
  fetch: (req) => {
    const file = path.join(work, new URL(req.url).pathname);
    return existsSync(file) ? new Response(Bun.file(file)) : new Response("no", { status: 404 });
  },
});
const installer = installScriptPowerShell(`http://127.0.0.1:${server.port}`, { link: "AAAA-BBBB" }).replace(
  `$BunVersion = '${RUNNER_BUN_VERSION}'`,
  `$BunVersion = '${bunVersion}'`,
);
const script = path.join(work, "install.ps1");
writeFileSync(script, installer, "ascii");

const failures: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

const run = cp.spawnSync(
  shell,
  ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `Get-Content -Raw '${script}' | Invoke-Expression`],
  { encoding: "utf8", env: { ...process.env, AGENTES_RUNNER_HOME: home }, timeout: 180_000 },
);
console.log(run.stdout, run.stderr);
check(/Done in/.test(run.stdout), "the installer reaches its last line");

const bin = path.join(home, "bin");
const launcher = readFileSync(path.join(bin, "agentes-runner.cmd"));
check(
  launcher.every((b) => b < 128),
  "the launcher is plain ASCII",
);
check(launcher.toString("ascii").includes("%~dp0"), "the launcher finds its own folder");
check(existsSync(path.join(bin, "talos-runner.cmd")), "the talos-runner launcher is beside it");

const start = readFileSync(path.join(bin, "agentes-runner-start.ps1"));
check([...start.subarray(0, 3)].join() === "239,187,191", "the start script has a UTF-8 byte order mark");
check(start.subarray(3).toString("utf8").includes(NAME), "the start script keeps the user's letters");

// Each launcher starts the runner from its own folder, whatever the path.
for (const name of ["agentes-runner.cmd", "talos-runner.cmd"]) {
  rmSync(path.join(home, "status.txt"), { force: true });
  cp.spawnSync("cmd.exe", ["/d", "/c", path.join(bin, name), "status"], { encoding: "utf8", timeout: 60_000 });
  const said = existsSync(path.join(home, "status.txt")) ? readFileSync(path.join(home, "status.txt"), "utf8") : "";
  check(said === home, `${name} starts the runner with the home ${home}`);
}

// The background start: by the scheduled task, or the Startup folder's .cmd, either way from that start script.
const deadline = Date.now() + 40_000;
while (!existsSync(path.join(home, "start.txt")) && Date.now() < deadline) await Bun.sleep(500);
const started = existsSync(path.join(home, "start.txt")) ? readFileSync(path.join(home, "start.txt"), "utf8") : "";
check(started === home, "the runner started in the background sees the home letter for letter");

const startup = cp
  .spawnSync(shell, ["-NoProfile", "-Command", "[Environment]::GetFolderPath('Startup')"], {
    encoding: "utf8",
  })
  .stdout.trim();
const startupCmd = path.join(startup, "agentes-runner.cmd");
if (existsSync(startupCmd)) {
  const bytes = readFileSync(startupCmd);
  check(
    bytes.toString("latin1").startsWith("@echo off"),
    "the Startup .cmd has no byte order mark in front of @echo off",
  );
  check(bytes.toString("utf8").includes("chcp 65001"), "the Startup .cmd reads its path as UTF-8");
  rmSync(startupCmd, { force: true });
}
cp.spawnSync(shell, [
  "-NoProfile",
  "-Command",
  "Unregister-ScheduledTask -TaskName 'agentes-runner' -Confirm:$false -ErrorAction SilentlyContinue",
]);
server.stop(true);
if (failures.length) {
  console.error(`\n${failures.length} failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
