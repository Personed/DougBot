/**
 * Checks the built preloads (`out/preload/*.cjs`) the way the sandbox will run them: each one in a bare `node:vm`
 * context whose `require` knows only `electron` and the few modules a sandboxed preload may load, with a fake
 * `electron` that records what the preload exposes and which channel each call uses. It fails when a preload:
 *   - calls `import()` or requires anything but `electron`, `events`, `timers` and `url` (and their `node:` names);
 *   - exposes a global other than the ones it is meant to, or exposes it unfrozen;
 *   - lets a command through that its window's table doesn't list, or sends one on a channel other than its own;
 *   - doesn't refuse (with `forbidden_command`, and without touching IPC) a command it shouldn't pass.
 * Run after `electron-vite build` (`bun run verify:preload`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import {
  APP_EVENTS,
  APP_WINDOWS,
  CHANNELS,
  COVER_COMMANDS,
  MAIN_COMMANDS,
  WINDOW_COMMANDS,
} from "../electron/shared/commands";

const SANDBOX_MODULES = new Set(["electron", "events", "timers", "url", "node:events", "node:timers", "node:url"]);
const DIRECTORY = join(import.meta.dir, "..", "out", "preload");

interface IpcCall {
  method: "invoke" | "send" | "sendSync" | "on" | "removeListener";
  channel: string;
  args: unknown[];
}

interface Run {
  worlds: Map<string, unknown>;
  calls: IpcCall[];
  mainWorldScripts: number;
}

/** What a thrown value says. It may come from the preload's own context, where `Error` is another class than ours. */
function messageOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error)
    return String((error as { message: unknown }).message);
  return String(error);
}

const failures: string[] = [];
const fail = (message: string) => failures.push(message);

/** Runs one built preload with `sendSync` answering `sync` for each channel. */
function run(file: string, sync: Record<string, unknown>): Run {
  const source = readFileSync(join(DIRECTORY, file), "utf8");
  if (/\bimport\s*\(/.test(source)) fail(`${file} calls import().`);
  for (const [, specifier] of source.matchAll(/\brequire\(([^)]*)\)/g)) {
    const name = /^["']([^"']+)["']$/.exec(specifier ?? "")?.[1];
    if (name === undefined || !SANDBOX_MODULES.has(name)) {
      fail(`${file} calls require(${specifier}), which a sandboxed preload cannot load.`);
    }
  }
  const worlds = new Map<string, unknown>();
  const calls: IpcCall[] = [];
  let mainWorldScripts = 0;
  const window: Record<string, unknown> = {};
  const answer = { ok: true, value: null };
  const electron = {
    contextBridge: {
      exposeInMainWorld: (name: string, api: unknown) => {
        worlds.set(name, api);
        window[name] = api;
      },
      executeInMainWorld: (script: { func: (...args: unknown[]) => unknown; args?: unknown[] }) => {
        mainWorldScripts += 1;
        return script.func(...(script.args ?? []));
      },
    },
    ipcRenderer: {
      invoke: (channel: string, ...args: unknown[]) => {
        calls.push({ method: "invoke", channel, args });
        return Promise.resolve(answer);
      },
      send: (channel: string, ...args: unknown[]) => void calls.push({ method: "send", channel, args }),
      sendSync: (channel: string, ...args: unknown[]) => {
        calls.push({ method: "sendSync", channel, args });
        return sync[channel] ?? null;
      },
      on: (channel: string, ...args: unknown[]) => void calls.push({ method: "on", channel, args }),
      removeListener: (channel: string, ...args: unknown[]) =>
        void calls.push({ method: "removeListener", channel, args }),
    },
  };
  const module = { exports: {} };
  const context = {
    require: (name: string) => {
      if (name === "electron") return electron;
      throw new Error(`The verifier has no fake for ${name}.`);
    },
    module,
    exports: module.exports,
    window,
    console,
    URL,
    URLSearchParams,
    process: { platform: process.platform, versions: {}, env: {} },
  };
  try {
    runInNewContext(source, context, { filename: file });
  } catch (error) {
    fail(`${file} failed to load: ${messageOf(error)}`);
  }
  return { worlds, calls, mainWorldScripts };
}

type Invoke = (cmd: unknown, args?: unknown) => Promise<unknown>;

/** Whether a call was refused as `forbidden_command` with no IPC. */
async function refuses(label: string, invoke: Invoke, run: Run, cmd: unknown): Promise<void> {
  const before = run.calls.length;
  let message: string | null = null;
  try {
    await invoke(cmd, {});
  } catch (error) {
    message = messageOf(error);
  }
  if (message !== "forbidden_command")
    fail(`${label}: ${String(cmd)} must be refused with forbidden_command; it gave ${message}.`);
  if (run.calls.length !== before) fail(`${label}: ${String(cmd)} reached IPC, which a refused call must not.`);
}

/** Whether a command goes out on the channel it should, once. */
async function passes(
  label: string,
  invoke: Invoke,
  run: Run,
  cmd: string,
  channel: string,
  args?: unknown,
): Promise<void> {
  const before = run.calls.length;
  try {
    await invoke(cmd, args ?? {});
  } catch (error) {
    fail(`${label}: ${cmd} threw ${messageOf(error)}.`);
    return;
  }
  const sent = run.calls.slice(before);
  const [call] = sent;
  if (sent.length !== 1 || call?.method !== "invoke" || call.channel !== channel) {
    fail(
      `${label}: ${cmd} must call ipcRenderer.invoke on ${channel}; it used ${sent.map((c) => `${c.method} ${c.channel}`).join(", ") || "no channel"}.`,
    );
  }
}

function onlyWorlds(file: string, run: Run, names: string[]) {
  for (const name of run.worlds.keys())
    if (!names.includes(name)) fail(`${file} exposes window.${name}, which it must not.`);
  for (const name of names) {
    const api = run.worlds.get(name);
    if (api === undefined) fail(`${file} does not expose window.${name}.`);
    else if (!Object.isFrozen(api)) fail(`${file}: window.${name} is not frozen.`);
  }
}

// The main window's preload: six calls, by the names the site uses.
{
  const file = "main-window.cjs";
  const info = { version: "9.9.9", platform: "mac", renderer: "gpu", system: null };
  const main = run(file, { [CHANNELS.bootInfo]: info });
  onlyWorlds(file, main, ["__agentesDesktop", "__TAURI_INTERNALS__"]);
  const desktop = main.worlds.get("__agentesDesktop") as Record<string, unknown> | undefined;
  for (const key of ["servers", "files", "connectorReturn", "workspaces", "appIcon", "localApps"]) {
    if (desktop?.[key] !== true) fail(`${file}: __agentesDesktop.${key} must be true.`);
  }
  if (desktop?.version !== info.version || desktop?.platform !== info.platform || desktop?.engine !== "electron") {
    fail(`${file}: __agentesDesktop doesn't carry what the main process said.`);
  }
  const internals = main.worlds.get("__TAURI_INTERNALS__") as
    | { invoke?: Invoke; metadata?: { currentWindow?: { label?: string } } }
    | undefined;
  if (internals?.metadata?.currentWindow?.label !== "main") fail(`${file}: the window's label must be "main".`);
  if (typeof internals?.invoke !== "function") fail(`${file}: __TAURI_INTERNALS__.invoke is missing.`);
  else {
    for (const [cmd, channel] of Object.entries(MAIN_COMMANDS))
      await passes(file, internals.invoke, main, cmd, channel);
    for (const bad of [
      "runners_list",
      "open_external",
      "local_server_status",
      "plugin:window|destroy",
      "constructor",
      "__proto__",
      7,
      undefined,
    ]) {
      await refuses(file, internals.invoke, main, bad);
    }
  }
  if (main.mainWorldScripts !== 1)
    fail(`${file} must run exactly one script in the page's world (the freezing); it ran ${main.mainWorldScripts}.`);
  // A page the main process doesn't know gets nothing.
  const stranger = run(file, {});
  if (stranger.worlds.size > 0)
    fail(`${file} exposes ${[...stranger.worlds.keys()].join(", ")} to a page the main process doesn't know.`);
}

// The cover: thirteen calls.
{
  const file = "cover.cjs";
  const cover = run(file, {});
  onlyWorlds(file, cover, ["__talosCover"]);
  const invoke = (cover.worlds.get("__talosCover") as { invoke?: Invoke } | undefined)?.invoke;
  if (typeof invoke !== "function") fail(`${file}: __talosCover.invoke is missing.`);
  else {
    for (const cmd of COVER_COMMANDS) await passes(file, invoke, cover, cmd, CHANNELS.coverInvoke);
    for (const bad of ["runners_list", "this_mac", "local_server_install", "quit_app", "constructor", 7, undefined]) {
      await refuses(file, invoke, cover, bad);
    }
  }
}

// The app's windows: each one's own table, and the events.
for (const label of APP_WINDOWS) {
  const file = "app.cjs";
  const app = run(file, { [CHANNELS.windowLabel]: label });
  onlyWorlds(`${file} (${label})`, app, ["__talosElectron"]);
  const bridge = app.worlds.get("__talosElectron") as
    | {
        window?: string;
        invoke?: Invoke;
        on?: (event: string, cb: unknown) => unknown;
        resize?: (w: unknown, h: unknown) => void;
      }
    | undefined;
  if (bridge?.window !== label) fail(`${file} (${label}): window must be ${label}.`);
  if (typeof bridge?.invoke !== "function") fail(`${file} (${label}): invoke is missing.`);
  else {
    const allowed = WINDOW_COMMANDS[label];
    for (const cmd of allowed) await passes(`${file} (${label})`, bridge.invoke, app, cmd, CHANNELS.invoke);
    const forbidden = [...new Set(Object.values(WINDOW_COMMANDS).flat())].filter((cmd) => !allowed.includes(cmd));
    for (const bad of [...forbidden.slice(0, 5), "this_mac", "page_ready", "cover_hide", "constructor", 7, undefined]) {
      await refuses(`${file} (${label})`, bridge.invoke, app, bad);
    }
  }
  if (typeof bridge?.on !== "function") fail(`${file} (${label}): on is missing.`);
  else {
    for (const event of APP_EVENTS) {
      const before = app.calls.length;
      const off = bridge.on(event, () => {});
      if (typeof off !== "function") fail(`${file} (${label}): on(${event}) must give an unsubscribe.`);
      else (off as () => void)();
      const sent = app.calls.slice(before).map((c) => `${c.method} ${c.channel}`);
      if (sent.join() !== `on ${CHANNELS.event},removeListener ${CHANNELS.event}`) {
        fail(
          `${file} (${label}): on(${event}) must listen on ${CHANNELS.event} and remove it; it used ${sent.join(", ")}.`,
        );
      }
    }
    let refused = false;
    try {
      bridge.on("not://an-event", () => {});
    } catch {
      refused = true;
    }
    if (!refused) fail(`${file} (${label}): on() must refuse an event the main process never sends.`);
  }
  if (typeof bridge?.resize !== "function") fail(`${file} (${label}): resize is missing.`);
  else {
    const before = app.calls.length;
    bridge.resize(380, 520);
    bridge.resize("380", {});
    const sent = app.calls.slice(before);
    if (sent.length !== 1 || sent[0]?.method !== "send" || sent[0].channel !== CHANNELS.resize) {
      fail(`${file} (${label}): resize must send ${CHANNELS.resize} once, and only for numbers.`);
    }
  }
}
{
  const stranger = run("app.cjs", {});
  if (stranger.worlds.size > 0)
    fail(`app.cjs exposes ${[...stranger.worlds.keys()].join(", ")} to a window the main process doesn't know.`);
}

// Standalone Mini-App window preload: one frozen global, fixed IPC channels only.
{
  const file = "local-app-window.cjs";
  const localWin = run(file, {});
  onlyWorlds(file, localWin, ["__talosLocalApp"]);
  const bridge = localWin.worlds.get("__talosLocalApp") as Record<string, unknown> | undefined;
  for (const fn of ["openChat", "install", "uninstall", "addToDesktop", "removeFromDesktop", "listInstalled"]) {
    if (typeof bridge?.[fn] !== "function") fail(`${file}: __talosLocalApp.${fn} must be a function.`);
  }
}

if (failures.length > 0) {
  process.stderr.write(
    `The built preloads do not match their contracts:\n${failures.map((f) => `  ${f}`).join("\n")}\n`,
  );
  process.exit(1);
}
process.stdout.write(
  `The built preloads match their contracts: ${Object.keys(MAIN_COMMANDS).length} calls for the main window, ` +
    `${COVER_COMMANDS.length} for the cover, ${APP_WINDOWS.length} app windows with their own tables.\n`,
);
