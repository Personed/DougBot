/**
 * "Run TALOS on this computer", end to end, in the app as it ships (docs/adr/doug-0104-desktop-electron.md): the
 * packaged app opens in a home of its own, the welcome window asks for the setup through the app's own bridge (the
 * `local_server_install` call its button makes), and every step must end done: the database, the server answering as
 * the app's child, the owner's account and this computer as the agents' computer. On failure it prints what "Copy
 * details" copies (`local_server_diagnostics`). The home can be named like a person (`--home-name "José Müller"`).
 *
 *   bun apps/desktop/scripts/setup-check.ts <the app's program> [--home-name <name>]
 *
 * Exit 0 when the setup finished and the server here answers.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const programArg = args[0];
if (!programArg) {
  console.error("usage: bun apps/desktop/scripts/setup-check.ts <app program> [--home-name <name>]");
  process.exit(2);
}
const program = resolve(programArg);
const nameAt = args.indexOf("--home-name");
const homeName = nameAt >= 0 ? args[nameAt + 1] : undefined;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

async function pages(port: number): Promise<Target[]> {
  try {
    return ((await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Target[]).filter((t) => t.type === "page");
  } catch {
    return [];
  }
}

async function evaluate(target: Target, expression: string): Promise<unknown> {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((open, bad) => {
    socket.onopen = () => open();
    socket.onerror = () => bad(new Error("socket"));
  });
  return await new Promise<unknown>((done) => {
    const timer = setTimeout(() => done("(timed out)"), 15_000);
    socket.onmessage = (message) => {
      const answer = JSON.parse(String(message.data)) as {
        id: number;
        result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } };
      };
      if (answer.id !== 1) return;
      clearTimeout(timer);
      socket.close();
      done(
        answer.result?.exceptionDetails
          ? `(exception) ${answer.result.exceptionDetails.text}`
          : answer.result?.result?.value,
      );
    };
    socket.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, awaitPromise: true, returnByValue: true },
      }),
    );
  });
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const port = probe.port ?? 0;
  await probe.stop(true);
  return port;
}

// A home of its own: `~/.agentes` (the server here), the app's settings and the runners' homes all live under it.
const base = homeName ? join(tmpdir(), homeName) : tmpdir();
mkdirSync(base, { recursive: true });
const home = mkdtempSync(join(base, "talos-setup-"));
console.log(`home: ${home}`);

const port = await freePort();
const env: Record<string, string | undefined> = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_DATA_HOME: join(home, ".local", "share"),
  XDG_CACHE_HOME: join(home, ".cache"),
  APPDATA: join(home, "AppData", "Roaming"),
  LOCALAPPDATA: join(home, "AppData", "Local"),
};
delete env.ELECTRON_RUN_AS_NODE;
const flags =
  process.platform === "linux"
    ? ["--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`]
    : process.platform === "darwin"
      ? ["--use-mock-keychain", `--remote-debugging-port=${port}`]
      : [`--remote-debugging-port=${port}`];
// Opened from the Start menu or the Dock, the app's folder is where it runs.
const child: ChildProcess = spawn(program, flags, { env, stdio: ["ignore", "pipe", "pipe"], cwd: dirname(program) });
let output = "";
for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk: Buffer) => (output += chunk.toString()));

let ok = false;
let details = "";
try {
  let welcome: Target | null = null;
  for (let until = Date.now() + 90_000; !welcome && Date.now() < until; ) {
    for (const page of await pages(port)) {
      if ((await evaluate(page, "window.__talosElectron && window.__talosElectron.window")) === "welcome") {
        welcome = page;
        break;
      }
    }
    if (!welcome) await sleep(500);
  }
  if (!welcome) throw new Error(`no welcome window; pages: ${(await pages(port)).map((p) => p.url).join(" | ")}`);
  console.log("welcome window: asking for the setup");
  const started = Date.now();
  await evaluate(
    welcome,
    `(() => {
      window.__setupCheck = { state: 'running' };
      window.__talosElectron
        .invoke('local_server_install', { choice: { name: 'Setup Check', email: 'setup-check@example.com', reach: false, usage: false } })
        .then(() => { window.__setupCheck = { state: 'done' }; },
              (e) => { window.__setupCheck = { state: 'failed', why: String(e && e.message || e) }; });
      return 'asked';
    })()`,
  );
  let state: { state: string; why?: string } = { state: "running" };
  while (state.state === "running" && Date.now() - started < 8 * 60_000) {
    await sleep(2000);
    const read = await evaluate(welcome, "window.__setupCheck");
    if (read && typeof read === "object") state = read as typeof state;
  }
  console.log(
    `setup: ${state.state}${state.why ? ` (${state.why})` : ""} after ${((Date.now() - started) / 1000).toFixed(0)} s`,
  );
  ok = state.state === "done";
  for (const page of await pages(port)) {
    const text = await evaluate(
      page,
      "window.__talosElectron ? window.__talosElectron.invoke('local_server_diagnostics').catch((e) => '(refused) ' + e) : null",
    );
    if (typeof text === "string") {
      details = text;
      break;
    }
  }
} catch (error) {
  console.log(`setup check: ${error instanceof Error ? error.message : String(error)}`);
}

console.log("──── Copy details ────");
console.log(details || "(none)");
if (!ok) {
  console.log("──── the app's output ────");
  console.log(output.slice(-4000));
}
child.kill();
await sleep(3000);
if (process.platform === "win32") spawn("taskkill", ["/IM", "agentes-runner.exe", "/T", "/F"], { stdio: "ignore" });
await sleep(1000);
try {
  rmSync(home, { recursive: true, force: true });
} catch {
  // A file still in use: the runner's temp folder goes with the machine.
}
console.log(ok ? "ok   the setup finished" : "FAIL the setup didn't finish");
process.exit(ok ? 0 : 1);
