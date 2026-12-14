/**
 * A person's first sign-in, end to end, in the app as it ships (docs/adr/doug-0104-desktop-electron.md): the server
 * that comes with the app runs here on 127.0.0.1 (as `server-smoke.ts` runs it), its first account and a workspace are
 * made through its API, the app opens on that server in a profile of its own, the person signs in through the real
 * page in the main window (the same Chromium debugging port `smoke-boot.ts` uses; the fuses leave nothing else), the
 * workspace opens, the app quits the way its menu does (`quit_app`), and the same profile opens again: still signed in.
 *
 *   bun apps/desktop/scripts/login-check.ts <runner binary | -> <native folder> [<the app's program>]
 *
 * `-` runs the server with the `bun` that runs this script (a developer's machine, no compiled runner). Without the
 * program it runs the built app from `out/` with the Electron in `node_modules` (build first). Exit 0 when it holds.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const [runnerArg, nativeArg, programArg] = process.argv.slice(2);
if (!runnerArg || !nativeArg) {
  console.error("usage: bun apps/desktop/scripts/login-check.ts <runner binary | -> <native folder> [<app program>]");
  process.exit(2);
}
const runner = runnerArg === "-" ? process.execPath : resolve(runnerArg);
const native = resolve(nativeArg);
const program = programArg ? resolve(programArg) : undefined;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const failures: string[] = [];
const check = (ok: boolean, what: string, detail?: unknown) => {
  if (!ok) failures.push(detail === undefined ? what : `${what}: ${JSON.stringify(detail)}`);
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`);
  return ok;
};

// ───────────────────────────── the server here ─────────────────────────────

const KEPT = [
  "PATH",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TZ",
  "SystemRoot",
  "SystemDrive",
  "windir",
  "ComSpec",
  "PATHEXT",
  "USERNAME",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramData",
  "TEMP",
  "TMP",
];
// Empty HOME / BUN_INSTALL + `--install=disable` ensure Bun never masks missing `server/node_modules` via global cache or npm.
const serverHome = mkdtempSync(join(tmpdir(), "talos-login-server-home-"));
const serverEnv: Record<string, string> = {
  BUN_BE_BUN: "1",
  HOME: serverHome,
  USERPROFILE: serverHome,
  BUN_INSTALL: join(serverHome, ".bun"),
  BUN_INSTALL_CACHE_DIR: join(serverHome, ".bun-cache"),
};
for (const key of KEPT) {
  const value = process.env[key];
  if (value !== undefined) serverEnv[key] = value;
}
const data = mkdtempSync(join(tmpdir(), "talos-login-server-"));
const server = Bun.spawn(
  [runner, "--install=disable", join(native, "server", "native.js"), "--until-stdin-ends", "--data", data],
  {
    cwd: data,
    env: serverEnv,
    stdin: "pipe",
    stdout: "inherit",
    stderr: "inherit",
  },
);

const profiles: string[] = [];
const cleanup = async () => {
  try {
    server.stdin.end();
  } catch {
    // already closed
  }
  const code = await Promise.race([server.exited, sleep(15_000).then(() => null)]);
  if (code === null) server.kill();
  for (const dir of [data, serverHome, ...profiles]) rmSync(dir, { recursive: true, force: true });
};
const fail = async (message: string): Promise<never> => {
  console.error(`login check: ${message}`);
  await cleanup();
  process.exit(1);
};

let url = "";
{
  const started = Date.now();
  while (!url) {
    if (server.exitCode !== null) await fail(`the server stopped before it answered (exit ${server.exitCode})`);
    if (Date.now() - started > 180_000) await fail("the server didn't answer within 3 minutes");
    try {
      const ready = JSON.parse(readFileSync(join(data, "server.json"), "utf8")) as { pid?: number; url?: string };
      if (ready.pid === server.pid && ready.url && (await fetch(`${ready.url}/api/health`)).ok) url = ready.url;
    } catch {
      // not written yet, or not listening yet
    }
    if (!url) await sleep(500);
  }
}
console.log(`server here at ${url}`);

const EMAIL = "first@example.com";
const PASSWORD = "correct horse battery";
let cookie = "";
const api = async (path: string, json: unknown, method = "POST") => {
  const res = await fetch(`${url}${path}`, {
    method,
    headers: { "content-type": "application/json", origin: url, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(json),
  });
  for (const c of res.headers.getSetCookie()) cookie = [cookie, c.split(";")[0]].filter(Boolean).join("; ");
  return res;
};
{
  const up = await api("/api/auth/sign-up/email", { email: EMAIL, password: PASSWORD, name: "First" });
  if (up.status !== 200) await fail(`the first account: ${up.status} ${await up.text()}`);
  const org = await api("/api/app/organizations", { name: "Acme", context: "Acme builds rockets." });
  if (org.status !== 200 && org.status !== 201) await fail(`the workspace: ${org.status} ${await org.text()}`);
}
const orgId = (
  (await (await fetch(`${url}/api/app/me`, { headers: { cookie } })).json()) as {
    organizations?: { id: string }[];
  }
).organizations?.[0]?.id;
check(Boolean(orgId), "the server has its first account and a workspace", orgId);
const pointAtScreen = process.argv[5] === "--pointer";
if (pointAtScreen) {
  const space = `/api/app/organizations/${orgId}`;
  const onboarded = await api(`${space}/onboarding`, { finished: true }, "PATCH");
  if (!onboarded.ok) await fail(`workspace setup: ${onboarded.status}`);
  const created = await api(`${space}/agents`, { name: "Lia", handle: "lia" });
  if (!created.ok) await fail(`second agent: ${created.status} ${await created.text()}`);
}

// ───────────────────────────── the app ─────────────────────────────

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
    const timer = setTimeout(() => done("(timed out)"), 10_000);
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

async function waitFor<T>(what: string, find: () => Promise<T | null | false>, ms = 60_000): Promise<T | null> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const found = await find();
    if (found) return found;
    await sleep(500);
  }
  check(false, `${what} (timed out)`);
  return null;
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const port = probe.port ?? 0;
  await probe.stop(true);
  return port;
}

const home = mkdtempSync(join(tmpdir(), "talos-login-"));
profiles.push(home);
const configDir = (() => {
  if (process.platform === "darwin") return join(home, "Library", "Application Support", "app.talos.desktop");
  if (process.platform === "win32") return join(home, "AppData", "Roaming", "app.talos.desktop");
  return join(home, ".config", "app.talos.desktop");
})();
mkdirSync(configDir, { recursive: true });
writeFileSync(join(configDir, "servers.json"), JSON.stringify({ current: url, servers: [url] }));

interface Run {
  child: ChildProcess;
  port: number;
  log: () => string;
}

async function launch(): Promise<Run> {
  const port = await freePort();
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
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
  const command = program ?? join(root, "node_modules", ".bin", "electron");
  const args = program ? flags : [...flags, join(root, "out", "main", "start.js")];
  const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"], cwd: root });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  return { child, port, log: () => output };
}

/** The app quits the way its menu does (the popover's `quit_app`), and the process ends. */
async function quit(run: Run): Promise<boolean> {
  // Listening before the call: the app may be gone before the call has answered.
  const gone = new Promise<boolean>((done) => run.child.once("exit", () => done(true)));
  // The menu bar's popover is made a moment after start: wait for it, as a person's click would.
  let asked = false;
  for (let attempt = 0; attempt < 30 && !asked; attempt++) {
    for (const page of await pages(run.port)) {
      if (page.url.startsWith(url)) continue;
      // A page listed a moment ago may be gone by now (the cover closes once it has faded): it isn't the popover.
      const label = await evaluate(page, "window.__talosElectron && window.__talosElectron.window").catch(() => null);
      if (label !== "popover") continue;
      const answer = await evaluate(
        page,
        "window.__talosElectron.invoke('quit_app').then(() => 'ok', (e) => 'refused ' + (e && e.message || e))",
      );
      console.log(`  quit_app: ${String(answer)}`);
      asked = true;
      break;
    }
    if (!asked) await sleep(500);
  }
  if (!asked) {
    console.log("  no popover to ask: the app is told to end (SIGTERM)");
    run.child.kill("SIGTERM");
  }
  const ended = await Promise.race([gone, sleep(45_000).then(() => false)]);
  if (!ended) {
    console.log(run.log().slice(-1500));
    run.child.kill("SIGKILL");
    await sleep(500);
  }
  return ended;
}

const siteOf = (list: Target[]) => list.find((p) => p.url.startsWith(url));

/** Fills what the sign-in page asks for next (the address, then the password) until the workspace opens. */
const FILL = (email: string, password: string) => `(() => {
  const set = (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const visible = (el) => el && el.offsetParent !== null;
  const pass = document.querySelector('input[type=password]');
  const mail = document.querySelector('input[type=email]');
  const field = visible(pass) ? pass : visible(mail) && !mail.value ? mail : null;
  if (!field) return 'nothing';
  set(field, field === pass ? ${JSON.stringify(password)} : ${JSON.stringify(email)});
  const form = field.closest('form');
  if (!form) return 'no form';
  form.requestSubmit();
  return field === pass ? 'password' : 'email';
})()`;

// Signed in: the person's workspace, or the onboarding a workspace with nothing set up yet opens first.
const onWorkspace = `location.pathname.startsWith('/org/') || location.pathname.startsWith('/onboarding')`;

console.log("first launch: sign in through the page");
const first = await launch();
let signedIn = false;
try {
  const site = await waitFor("the main window loads the server", async () => siteOf(await pages(first.port)) ?? null);
  if (!site) {
    console.log(`pages: ${(await pages(first.port)).map((p) => p.url).join(" | ")}`);
    console.log(first.log().slice(-2000));
  }
  if (site) {
    const sawForm = await waitFor("the page asks who is signing in", async () => {
      const here = siteOf(await pages(first.port));
      if (!here) return null;
      return (await evaluate(here, "!!document.querySelector('input[type=email], input[type=password]')")) === true
        ? true
        : null;
    });
    check(Boolean(sawForm), "the page shows its sign-in form");
    const until = Date.now() + 90_000;
    while (Date.now() < until && !signedIn) {
      const here = siteOf(await pages(first.port));
      if (!here) {
        await sleep(500);
        continue;
      }
      if ((await evaluate(here, onWorkspace)) === true) {
        signedIn = true;
        break;
      }
      const did = await evaluate(here, FILL(EMAIL, PASSWORD));
      if (did !== "nothing") console.log(`  filled: ${String(did)}`);
      await sleep(1500);
    }
    check(signedIn, "after the sign-in the window is on the workspace", siteOf(await pages(first.port))?.url);
    if (signedIn) {
      const here = siteOf(await pages(first.port)) as Target;
      const me = await evaluate(
        here,
        "fetch('/api/app/me').then(r => r.ok ? r.json() : r.status).then(m => m.user ? m.user.email : m)",
      );
      check(me === EMAIL, "the page's session is the first account's", me);
      // The session cookie reaches the disk with the app's own cookie store: give it a moment, as a person would.
      await sleep(3000);
    }
  }
} finally {
  const ended = await quit(first);
  check(ended, "the app quits by itself when asked (quit_app)");
}
if (crashedIn(first.log())) check(false, "the first run threw nothing uncaught", first.log().slice(-1500));

function crashedIn(log: string) {
  return /Uncaught Exception|JavaScript error occurred in the main process|UnhandledPromiseRejection|uncaughtException|unhandledRejection|child-process-gone|App threw an error during load/.test(
    log,
  );
}

console.log("second launch: the same profile");
if (signedIn) {
  const second = await launch();
  try {
    const opened = await waitFor("the window opens on the workspace without asking again", async () => {
      const here = siteOf(await pages(second.port));
      return here && (await evaluate(here, onWorkspace)) === true ? here : null;
    });
    check(Boolean(opened), "reopened, the person is still signed in");
    if (opened) {
      const me = await evaluate(
        opened,
        "fetch('/api/app/me').then(r => r.ok ? r.json() : r.status).then(m => m.user ? m.user.email : m)",
      );
      check(me === EMAIL, "and it is the same account", me);
      if (me === EMAIL && pointAtScreen) {
        try {
          const { checkPointer } = await import("./pointer-check");
          await checkPointer(() => pages(second.port), evaluate);
        } catch (error) {
          check(false, "pointing at the screen", String(error));
        }
      }
    }
  } finally {
    check(await quit(second), "the app quits again");
  }
  if (crashedIn(second.log())) check(false, "the second run threw nothing uncaught", second.log().slice(-1500));
}

await cleanup();
if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("\nlogin check: all good");
