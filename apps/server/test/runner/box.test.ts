import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { parseBoxStatus } from "@talos/setup/src/box";
import {
  allowedBefore,
  allowFolder,
  boxLine,
  boxReport,
  boxStatusJson,
  boxSwitch,
  boxTools,
  checkBox,
  companionsOf,
  emptyDir,
  enterBox,
  explainFailure,
  findTool,
  fixFor,
  forgetFolder,
  forgetPins,
  hostTools,
  ineligible,
  listenForBox,
  ownSignIns,
  passwdName,
  prepareBox,
  probePlanFor,
  proxied,
  readFolders,
  readInside,
  readJsonFile,
  readPins,
  readState,
  sealSignIns,
  setBoxOff,
  type ToolFs,
  takeEarlyRestart,
  takeLock,
  toolsHere,
  userName,
  withoutSlashes,
  writeOwnFile,
  writePins,
} from "../../runner/box";
import { BOX_CONTROL_ENV, BOX_ENV, BOX_HOLDER_ENV, BOX_OFF_FILE } from "../../runner/box-plan";
import { RUNNER_CONTAINED_ENV } from "../../runner/contained";
import { RUNNER_VERSION } from "../../runner/errors";

// docs/adr/doug-0108-contained-runner-everywhere.md: what a start of the box reads and decides, tried on folders of
// its own, stub tools and no root.

const made: string[] = [];
const tmp = (prefix = "box-") => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
afterEach(() => {
  while (made.length) rmSync(made.pop() as string, { recursive: true, force: true });
});

const script = (file: string, body = "exit 0") => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
};

/** A folder with stand-ins for the three tools the box is made of. */
const stubTools = () => {
  const dir = tmp("box-tools-");
  for (const name of ["bwrap", "pasta", "nft"]) script(path.join(dir, name));
  return dir;
};

const linux = process.platform === "linux";
const asRoot = process.getuid?.() === 0;

describe("the runner inside its box", () => {
  test("the launcher's variables are read once and removed, so no organization's runner or agent sees them", () => {
    const env: NodeJS.ProcessEnv = {
      [RUNNER_CONTAINED_ENV]: "1",
      [BOX_HOLDER_ENV]: "4242",
      [BOX_CONTROL_ENV]: "stdin",
    };
    expect(readInside(env)).toEqual({ holder: 4242, control: true });
    expect(env[BOX_HOLDER_ENV]).toBeUndefined();
    expect(env[BOX_CONTROL_ENV]).toBeUndefined();
    expect(env[RUNNER_CONTAINED_ENV]).toBe("1");
  });

  test("a holder is believed only inside a box: the marker is the launcher's, nothing else sets it", () => {
    expect(readInside({ [BOX_HOLDER_ENV]: "4242" })).toEqual({ holder: null, control: false });
    expect(readInside({ [RUNNER_CONTAINED_ENV]: "1", [BOX_HOLDER_ENV]: "-3" }).holder).toBeNull();
    expect(readInside({ [RUNNER_CONTAINED_ENV]: "1" })).toEqual({ holder: null, control: false });
  });

  test("the launcher holds the home's lock: the runner inside is let through once, every later request is the lock's own", () => {
    const home = tmp();
    const inside = { holder: 4242, control: true };
    const first = takeLock(home, "start", {}, inside);
    expect(first.ok).toBe(true);
    // Nothing was written: the launcher's lock is the one on disk.
    expect(existsSync(path.join(home, "runner.lock"))).toBe(false);
    const second = takeLock(home, "start", {}, inside);
    expect(second.ok).toBe(true);
    expect(existsSync(path.join(home, "runner.lock"))).toBe(true);
    if (second.ok) second.release();
  });

  test("the launcher's words reach the runner as the signals a service sends: stop, restart when idle, and its end", async () => {
    const seen: string[] = [];
    const input = new PassThrough();
    listenForBox({ holder: 1, control: true }, input, (signal) => void seen.push(signal));
    input.write("restart-when-idle\n");
    input.write("something else\n");
    input.write("stop\n");
    await Bun.sleep(20);
    expect(seen).toEqual(["SIGUSR2", "SIGTERM"]);
    input.end();
    await Bun.sleep(20);
    expect(seen.at(-1)).toBe("SIGTERM");
    // A runner that isn't under a launcher listens to nothing.
    const quiet = new PassThrough();
    const none: string[] = [];
    listenForBox({ holder: null, control: false }, quiet, (signal) => void none.push(signal));
    quiet.write("stop\n");
    await Bun.sleep(20);
    expect(none).toEqual([]);
  });
});

describe("the owner's switches and what the box remembers", () => {
  test("off, for one run (the environment) or for good (a marker in the runner's home), and on again", () => {
    const home = tmp();
    expect(boxSwitch({}, home)).toEqual({ off: false });
    expect(boxSwitch({ [BOX_ENV]: "OFF" }, home)).toEqual({ off: true, why: `${BOX_ENV}=off` });
    setBoxOff(home, true);
    expect(existsSync(path.join(home, "box", BOX_OFF_FILE))).toBe(true);
    expect(boxSwitch({}, home)).toMatchObject({ off: true });
    setBoxOff(home, false);
    expect(boxSwitch({}, home)).toEqual({ off: false });
  });

  test("its state is read back, and a state of nothing is a box that never failed", () => {
    const home = tmp();
    expect(readState(home)).toEqual({ version: RUNNER_VERSION, failures: 0 });
    mkdirSync(path.join(home, "box"));
    writeFileSync(
      path.join(home, "box", "state.json"),
      JSON.stringify({ version: "9", failures: 2, pausedUntil: "2030-01-01T00:00:00.000Z", last: "x".repeat(900) }),
    );
    const state = readState(home);
    expect(state).toMatchObject({ version: "9", failures: 2, pausedUntil: "2030-01-01T00:00:00.000Z" });
    expect(state.last?.length).toBe(500);
    writeFileSync(path.join(home, "box", "state.json"), "{broken");
    expect(readState(home).failures).toBe(0);
  });

  test("the server and the workspace a box was made for are pinned, and a new connection forgets them", () => {
    const home = tmp();
    expect(readPins(home)).toEqual({});
    writePins(home, { server: "http://127.0.0.1:3310", workspace: "/home/ana/talos" });
    expect(readPins(home)).toEqual({ server: "http://127.0.0.1:3310", workspace: "/home/ana/talos" });
    forgetPins(home);
    expect(readPins(home)).toEqual({});
  });

  test("the owner shows a folder read-write or read-only, and takes it back; secrets, the runner's own and the home are refused", () => {
    const home = tmp("runner-");
    const user = tmp("user-");
    const work = path.join(user, "work");
    mkdirSync(work);
    expect(allowFolder(home, home, work, false, user)).toEqual({ ok: true, folder: work });
    expect(allowFolder(home, home, path.join(user, "docs-missing"), false, user)).toEqual({
      ok: false,
      why: `${path.join(user, "docs-missing")} doesn't exist`,
    });
    const docs = path.join(user, "docs");
    mkdirSync(docs);
    expect(allowFolder(home, home, docs, true, user).ok).toBe(true);
    expect(readFolders(home)).toEqual([
      { path: work, readOnly: false },
      { path: docs, readOnly: true },
    ]);
    // Again with the other mode: replaced, never twice.
    expect(allowFolder(home, home, docs, false, user).ok).toBe(true);
    expect(readFolders(home).filter((f) => f.path === docs)).toEqual([{ path: docs, readOnly: false }]);
    for (const refused of [user, path.join(user, ".ssh"), "/usr/share", home]) {
      mkdirSync(refused, { recursive: true });
    }
    for (const refused of [user, path.join(user, ".ssh")]) {
      expect(allowFolder(home, home, refused, false, user).ok).toBe(false);
    }
    const file = path.join(user, "a-file");
    writeFileSync(file, "x");
    expect(allowFolder(home, home, file, false, user)).toMatchObject({ ok: false });
    expect(forgetFolder(home, work)).toBe(true);
    expect(forgetFolder(home, work)).toBe(false);
    expect(readFolders(home).map((f) => f.path)).toEqual([docs]);
  });
});

describe("what this computer has of the box", () => {
  test("a tool is found as the shell would, then in the system's folders", () => {
    const bin = tmp();
    script(path.join(bin, "nft"));
    expect(findTool("nft", { PATH: bin }, [])).toBe(path.join(bin, "nft"));
    expect(findTool("nft", { PATH: "/nowhere" }, [])).toBeNull();
    expect(findTool("nft", { PATH: "/nowhere" }, [bin])).toBe(path.join(bin, "nft"));
    // A folder that isn't executable is no tool.
    mkdirSync(path.join(bin, "pasta"));
    expect(findTool("pasta", { PATH: bin }, [])).toBeNull();
  });

  test("the three tools, or the ones that are missing", () => {
    const bin = stubTools();
    expect(boxTools({ PATH: bin }, [])).toMatchObject({ ok: true, tools: { bwrap: path.join(bin, "bwrap") } });
    rmSync(path.join(bin, "pasta"));
    expect(boxTools({ PATH: bin }, [])).toEqual({ ok: false, missing: ["pasta"] });
    expect(boxTools({ PATH: "/nowhere" }, [])).toEqual({ ok: false, missing: ["bwrap", "pasta", "nft"] });
    expect(fixFor(["pasta"])).toContain("passt");
  });

  test("only a login the computer has is shared: a Claude Code or Codex that isn't signed in shows nothing", () => {
    const home = tmp();
    mkdirSync(path.join(home, ".claude"), { recursive: true });
    mkdirSync(path.join(home, ".codex"), { recursive: true });
    expect(ownSignIns(home)).toEqual([]);
    writeFileSync(path.join(home, ".claude", ".credentials.json"), "{}");
    writeFileSync(path.join(home, ".claude", "settings.json"), "{}");
    mkdirSync(path.join(home, ".claude", "hooks"));
    const own = ownSignIns(home);
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ cli: "claude", dir: path.join(home, ".claude") });
    // Only what exists is covered: a path that isn't there can't be bound.
    expect(own[0]?.readOnly.sort()).toEqual([
      path.join(home, ".claude", "hooks"),
      path.join(home, ".claude", "settings.json"),
    ]);
  });

  test("cargo's folder takes its toolchains with it", () => {
    const home = tmp();
    mkdirSync(path.join(home, ".rustup"));
    expect(companionsOf(path.join(home, ".cargo"), home)).toEqual([path.join(home, ".rustup")]);
    expect(companionsOf(path.join(home, ".nvm"), home)).toEqual([]);
    expect(companionsOf(path.join(home, "deep", ".cargo"), home)).toEqual([]);
    rmSync(path.join(home, ".rustup"), { recursive: true });
    expect(companionsOf(path.join(home, ".cargo"), home)).toEqual([]);
  });

  test("the login name comes from the password database first, the environment's word after", () => {
    const passwd = "root:x:0:0:root:/root:/bin/bash\nana:x:1000:1000:Ana:/home/ana:/bin/zsh\nbad name:x:1001:1:::\n";
    expect(passwdName(passwd, 1000)).toBe("ana");
    expect(passwdName(passwd, 1001)).toBeNull();
    expect(passwdName(passwd, 5)).toBeNull();
    expect(userName({ USER: "other" }, 1000, () => passwd)).toBe("ana");
    expect(userName({ USER: "other" }, 7, () => passwd)).toBe("other");
    expect(userName({ USER: "unknown", LOGNAME: "me" }, 7, () => "")).toBe("me");
    expect(userName({}, 7, () => "")).toBe("7");
  });

  test("a start refuses where the box would not do: the other platforms, system mode, a home an app keeps", () => {
    const home = tmp();
    expect(ineligible({ command: "start", home }, "darwin")).toBeNull();
    expect(ineligible({ command: "start", home }, "win32")).toBeNull();
    writeFileSync(path.join(home, "config.json"), JSON.stringify({ server: "https://x.example", mode: "system" }));
    expect(ineligible({ command: "start", home })).toContain("system mode");
    writeFileSync(
      path.join(home, "config.json"),
      JSON.stringify({ server: "https://x.example", managedBy: "desktop" }),
    );
    if (!asRoot) {
      expect(ineligible({ command: "start", home })).toContain("desktop");
      // The server's own computer keeps the host's state, which no app manages.
      expect(ineligible({ command: "host", home })).toBeNull();
    }
    writeFileSync(path.join(home, "config.json"), JSON.stringify({ server: "https://x.example" }));
    if (!asRoot) expect(ineligible({ command: "start", home })).toBeNull();
    // Once the box has started here, the config is the agents' to write: a line planted in it takes nothing away.
    writePins(home, { server: "https://x.example" });
    writeFileSync(path.join(home, "config.json"), JSON.stringify({ server: "https://x.example", mode: "system" }));
    if (!asRoot) expect(ineligible({ command: "start", home })).toBeNull();
  });

  test("what bubblewrap and pasta say when a computer can't do it, as what to change", () => {
    expect(
      explainFailure("bwrap: No permissions to create new namespace, likely because the kernel does not allow "),
    ).toContain("namespace");
    expect(explainFailure("bwrap: setting up uid map: Permission denied")).toContain("namespace");
    expect(explainFailure("bwrap: Unknown option --json-status-fd")).toContain("too old");
    expect(explainFailure("pasta: unrecognized option '--dns-forward'")).toContain("pasta is too old");
    expect(explainFailure("box: the firewall rules were refused")).toContain("nftables");
    expect(explainFailure("something else")).toBeNull();
  });

  test("addresses lose their closing slashes without a pattern over them; a proxy in the environment is seen", () => {
    expect(withoutSlashes("https://x.example///")).toBe("https://x.example");
    expect(withoutSlashes("https://x.example/a")).toBe("https://x.example/a");
    expect(withoutSlashes("/".repeat(50_000))).toBe("");
    expect(proxied({ https_proxy: "http://p:3128" })).toBe(true);
    expect(proxied({ HTTP_PROXY: "  " })).toBe(false);
    expect(proxied({})).toBe(false);
  });
});

describe("the computer's own tools that the box shows", () => {
  test("a tool by the folder that holds it; one in a hidden folder that isn't a toolchain's by itself; secrets never", () => {
    const home = tmp();
    // A native install: ~/.local/bin/claude is a link into ~/.local/share/claude.
    script(path.join(home, ".local/share/claude/versions/2.1.332"));
    mkdirSync(path.join(home, ".local/bin"), { recursive: true });
    symlinkSync(path.join(home, ".local/share/claude/versions/2.1.332"), path.join(home, ".local/bin/claude"));
    // A lone binary of a hidden folder that holds its own login.
    script(path.join(home, ".fly/bin/flyctl"));
    writeFileSync(path.join(home, ".fly/config.yml"), "access_token: secret");
    // A toolchain's folder.
    script(path.join(home, ".cargo/bin/cargo"));
    // A tool of a folder with a secret at its top is never shown.
    script(path.join(home, ".local/share/careless/run"));
    writeFileSync(path.join(home, ".local/share/careless/.env"), "KEY=secret");
    symlinkSync(path.join(home, ".local/share/careless/run"), path.join(home, ".local/bin/careless"));
    // A tool of a secret folder, and one of the person's own work.
    script(path.join(home, ".ssh/helper"));
    script(path.join(home, "projects/app/bin/app"));

    const dirs = [".local/bin", ".fly/bin", ".cargo/bin", ".ssh", "projects/app/bin"].map((d) => path.join(home, d));
    const tools = hostTools(dirs, home);
    expect(tools.roots).toEqual([path.join(home, ".cargo"), path.join(home, ".local/share/claude")]);
    const names = tools.links.map(([name]) => name);
    expect(names).toContain("claude");
    expect(names).toContain("cargo");
    expect(names).toContain("flyctl");
    expect(names).not.toContain("careless");
    expect(names).not.toContain("helper");
    expect(names).toContain("app");
    // Only the binary of ~/.fly, never its folder.
    expect(tools.files).toContain(path.join(home, ".fly/bin/flyctl"));
    expect(tools.roots.join(" ")).not.toContain(".fly");
  });

  test("a folder of the PATH outside the home and /opt is the system's: not shown again", () => {
    const home = tmp();
    const fake: ToolFs = {
      list: (dir) => (dir === "/opt/google/bin" ? ["chrome"] : dir === "/usr/bin" ? ["git"] : []),
      realpath: (file) => (file === "/opt/google/bin/chrome" ? "/opt/google/chrome/chrome" : file),
      executable: () => true,
      exists: () => true,
    };
    const tools = hostTools(["/usr/bin", "/opt/google/bin", "relative/bin"], home, fake);
    expect(tools.roots).toEqual(["/opt/google"]);
    expect(tools.links).toEqual([["chrome", "/opt/google/chrome/chrome"]]);
  });
});

/** A context for the box on a home of its own, with stand-ins for the tools. */
const context = (over: Parameters<typeof prepareBox>[0] extends infer C ? Partial<C> : never = {}) => {
  const runner = tmp("runner-");
  const user = tmp("user-");
  const bin = stubTools();
  const log: string[] = [];
  return {
    runner,
    user,
    bin,
    log,
    ctx: {
      command: "start" as const,
      home: runner,
      server: "http://127.0.0.1:3310",
      userHome: user,
      env: { PATH: bin, LANG: "pt_BR.UTF-8", TZ: "America/Sao_Paulo" } as NodeJS.ProcessEnv,
      log: (line: string) => void log.push(line),
      ...over,
    },
  };
};

describe.skipIf(!linux)("making ready", () => {
  test("what a start of the box is made of, from a computer's own facts", async () => {
    const { ctx, runner, user, bin } = context();
    mkdirSync(path.join(user, ".claude"), { recursive: true });
    writeFileSync(path.join(user, ".claude/.credentials.json"), "{}");
    writeFileSync(path.join(user, ".claude/settings.json"), "{}");
    writeFileSync(
      path.join(user, ".claude.json"),
      JSON.stringify({
        oauthAccount: { emailAddress: "ana@example.com" },
        userID: "u1",
        mcpServers: { db: { env: { TOKEN: "secret" } } },
      }),
    );
    script(path.join(user, ".cargo/bin/cargo"));
    writeFileSync(path.join(user, ".cargo/credentials.toml"), 'token = "secret"');
    mkdirSync(path.join(user, ".rustup"));
    script(path.join(user, ".local/bin/uv"));

    const ready = await prepareBox(ctx, "start");
    if (!ready.ok) throw new Error(ready.why);
    const f = ready.facts;
    expect(f).toMatchObject({
      home: user,
      runnerHome: runner,
      boxDir: path.join(runner, "box"),
      lang: "pt_BR.UTF-8",
      tz: "America/Sao_Paulo",
      control: true,
    });
    expect(f.holder).toBe(process.pid);
    expect(f.workBases).toEqual([path.join(user, "talos")]);
    // Everything in the sign-in's folder that runs code is there, made empty where it wasn't, and read-only.
    expect(f.own).toEqual([
      {
        cli: "claude",
        dir: path.join(user, ".claude"),
        readOnly: [
          "settings.json",
          "settings.local.json",
          "hooks",
          "commands",
          "agents",
          "skills",
          "plugins",
          "output-styles",
          "CLAUDE.md",
        ].map((name) => path.join(user, ".claude", name)),
      },
    ]);
    expect(f.toolRoots).toEqual([path.join(user, ".cargo"), path.join(user, ".rustup")]);
    expect(f.hide).toEqual([path.join(user, ".cargo/credentials.toml")]);
    expect(f.readOnlyFiles).toContain(path.join(user, ".local/bin/uv"));
    expect(f.hostBin).toBe(true);
    expect(f.readOnlyInHome).toEqual([path.join(runner, "bin"), path.join(runner, "runtime")]);
    expect(ready.tools.bwrap).toBe(path.join(bin, "bwrap"));
    // A server on this computer: its port is forwarded and nothing is let through.
    expect(ready.forward).toEqual([3310]);
    expect(ready.rules).not.toContain("tcp dport");
    expect(readFileSync(path.join(runner, "box/resolv.conf"), "utf8")).toContain("nameserver");
    expect(readFileSync(ready.files.rules, "utf8")).toBe(ready.rules);
    expect(readPins(runner)).toEqual({ server: "http://127.0.0.1:3310", workspace: null });

    // The box's ~/.claude.json: the account's names, none of the person's projects or keys.
    const seeded = JSON.parse(readFileSync(path.join(runner, "box/home/.claude.json"), "utf8"));
    expect(seeded).toMatchObject({
      oauthAccount: { emailAddress: "ana@example.com" },
      userID: "u1",
      hasCompletedOnboarding: true,
    });
    expect(JSON.stringify(seeded)).not.toContain("secret");
    // The links to the shown tools, in a folder of the box's own.
    expect(readlinkSync(path.join(runner, "box/hostbin/cargo"))).toBe(path.join(user, ".cargo/bin/cargo"));
  });

  test("a look at the box (status) disturbs nothing a running box uses; a start empties its /tmp", async () => {
    const { ctx, runner } = context();
    mkdirSync(path.join(runner, "box/tmp"), { recursive: true });
    writeFileSync(path.join(runner, "box/tmp/render.tmp"), "x");
    const look = await prepareBox(ctx, "look");
    expect(look.ok).toBe(true);
    expect(existsSync(path.join(runner, "box/tmp/render.tmp"))).toBe(true);
    // A look pins nothing either.
    expect(readPins(runner)).toEqual({});
    const start = await prepareBox(ctx, "start");
    expect(start.ok).toBe(true);
    expect(existsSync(path.join(runner, "box/tmp/render.tmp"))).toBe(false);
  });

  test("the first start shows the folders the agents were allowed before the box; a config rewritten later widens nothing", async () => {
    const { ctx, runner, user } = context();
    const clients = path.join(user, "clients");
    const secret = path.join(user, ".ssh");
    mkdirSync(clients);
    mkdirSync(secret);
    const access = (folders: string[]) => ({
      folders: folders.map((p) => ({ path: p, agents: ["a1"] })),
      tools: { claude: true, codex: false, commands: true },
    });
    writeFileSync(
      path.join(runner, "config.json"),
      JSON.stringify({
        server: "http://127.0.0.1:3310",
        token: "agm_x",
        access: access([clients, secret, path.join(user, "gone")]),
      }),
    );
    expect(allowedBefore(runner)).toEqual([clients, secret, path.join(user, "gone")]);
    const first = await prepareBox(ctx, "start");
    if (!first.ok) throw new Error(first.why);
    // What exists and may be shown: never a secret, never a folder that isn't there.
    expect(readFolders(runner)).toEqual([{ path: clients, readOnly: false }]);
    expect(first.facts.rw).toEqual([clients]);
    // An agent in the box rewrites the config to widen it, and the runner restarts: the box is the same.
    const projects = path.join(user, "projects");
    mkdirSync(projects);
    writeFileSync(
      path.join(runner, "config.json"),
      JSON.stringify({ server: "http://127.0.0.1:3310", token: "agm_x", access: access([clients, projects]) }),
    );
    const second = await prepareBox(ctx, "start");
    if (!second.ok) throw new Error(second.why);
    expect(second.facts.rw).toEqual([clients]);
    // Only its owner shows a folder: `box allow`.
    expect(allowFolder(runner, runner, projects, true, user).ok).toBe(true);
    const third = await prepareBox(ctx, "start");
    if (!third.ok) throw new Error(third.why);
    expect(third.facts.ro).toEqual([projects]);
  });

  test("the server's address is the one the box was made for: a config the agents rewrite later widens nothing", async () => {
    const { ctx, runner } = context();
    expect((await prepareBox(ctx, "start")).ok).toBe(true);
    const later = await prepareBox({ ...ctx, server: "http://192.168.1.50:3000" }, "start");
    if (!later.ok) throw new Error(later.why);
    expect(later.server).toBe("http://127.0.0.1:3310");
    expect(later.rules).not.toContain("192.168.1.50");
    forgetPins(runner);
    const again = await prepareBox({ ...ctx, server: "http://192.168.1.50:3000" }, "start");
    if (!again.ok) throw new Error(again.why);
    expect(again.rules).toContain("ip daddr 192.168.1.50 tcp dport 3000 accept");
  });

  test("a computer that lacks a tool, or doesn't know its server, gets no box and is told what to do", async () => {
    const { ctx } = context({ systemDirs: [] });
    rmSync(path.join(ctx.env.PATH as string, "nft"));
    const lacking = await prepareBox(ctx, "start");
    expect(lacking.ok).toBe(false);
    if (!lacking.ok) {
      expect(lacking.why).toBe("this computer lacks nft");
      expect(lacking.missing).toEqual(["nft"]);
      expect(lacking.fix).toContain("nftables");
    }
    const { ctx: fresh } = context({ server: null });
    const unknown = await prepareBox(fresh, "start");
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.why).toContain("isn't known");
  });
});

describe("what the box asks of the computer before it is used", () => {
  test("the coding CLIs and the browser that run here are the ones the box has to run", async () => {
    const bin = tmp();
    script(path.join(bin, "claude"), 'echo "2.1.332 (Claude Code)"');
    script(path.join(bin, "codex"), "exit 3");
    script(path.join(bin, "grok"), 'echo "grok 1.0"');
    const chrome = script(path.join(tmp(), "chrome"), 'echo "Google Chrome 156"');
    const tools = await toolsHere({ PATH: bin }, tmp(), chrome);
    // `codex` fails here too, so the box isn't asked for it.
    expect(tools.map((t) => path.basename(t.name))).toEqual(["claude", "grok", "chrome"]);
    expect(tools.find((t) => t.name === "claude")?.args).toEqual(["--version"]);
    expect(tools.find((t) => t.name.endsWith("chrome"))?.name).toBe(chrome);
  });

  test("a network that lets programs out only through a proxy gets no box", async () => {
    // Nothing of REACH_TARGETS can be reached without a network: only the proxy verdict is held here, offline or not.
    const proxy = await probePlanFor("https://talos.example", { HTTPS_PROXY: "http://proxy:3128" }, tmp(), null);
    const direct = await probePlanFor("https://talos.example/", {}, tmp(), null);
    if ("plan" in direct) expect(direct.plan.server).toBe("https://talos.example");
    if ("refuse" in proxy) expect(proxy.refuse).toContain("proxy");
    else expect(proxy.plan.reach.length).toBeGreaterThan(0);
  });
});

describe.skipIf(!linux)("a start that goes on without the box, and says why", () => {
  const enter = (ctx: ReturnType<typeof context>["ctx"], extra: Partial<Parameters<typeof enterBox>[0]> = {}) =>
    enterBox({ ...ctx, protocol: 1, locked: () => 4, ...extra });

  test("a runner already in a box starts as it is", async () => {
    const { ctx, log } = context();
    expect(await enter({ ...ctx, env: { ...ctx.env, [RUNNER_CONTAINED_ENV]: "1" } })).toBeNull();
    expect(log).toEqual([]);
  });

  test("the owner's switch, for one run or for good", async () => {
    const { ctx, log, runner } = context();
    expect(await enter({ ...ctx, env: { ...ctx.env, [BOX_ENV]: "off" } })).toBeNull();
    expect(log.at(-1)).toContain(`${BOX_ENV}=off`);
    setBoxOff(runner, true);
    expect(await enter(ctx)).toBeNull();
    expect(log.at(-1)).toContain("box off");
  });

  test.skipIf(asRoot)("system mode keeps each agent as its own user: no box around it", async () => {
    const { ctx, log, runner } = context();
    writeFileSync(path.join(runner, "config.json"), JSON.stringify({ server: "https://x.example", mode: "system" }));
    expect(await enter(ctx)).toBeNull();
    expect(log.at(-1)).toContain("system mode");
  });

  test.skipIf(asRoot)("a box that kept failing is put aside for an hour, said once at every start", async () => {
    const { ctx, log, runner } = context();
    mkdirSync(path.join(runner, "box"), { recursive: true });
    writeFileSync(
      path.join(runner, "box/state.json"),
      JSON.stringify({
        version: RUNNER_VERSION,
        failures: 3,
        pausedUntil: new Date(Date.now() + 3_600_000).toISOString(),
        last: "no namespaces",
      }),
    );
    expect(await enter(ctx)).toBeNull();
    expect(log.at(-1)).toContain("put aside");
    expect(log.at(-1)).toContain("no namespaces");
  });

  test.skipIf(asRoot)("a start where another runner holds the home answers with the lock's own refusal", async () => {
    const { ctx, runner, log } = context();
    // A process of its own that stays alive: the lock treats the test's own pid as a restart's leftover.
    const holder = Bun.spawn(["sleep", "30"]);
    try {
      writeFileSync(
        path.join(runner, "runner.lock"),
        JSON.stringify({ pid: holder.pid, mode: "start", startedAt: new Date().toISOString() }),
      );
      const seen: number[] = [];
      expect(
        await enter(ctx, {
          locked: (h) => {
            seen.push(h.pid);
            return 4;
          },
        }),
      ).toBe(4);
      expect(seen).toEqual([holder.pid]);
      expect(log).toEqual([]);
    } finally {
      holder.kill();
    }
  });

  test("a restart asked in that moment is passed on once, and only once", () => {
    expect(takeEarlyRestart()).toBe(false);
  });
});

describe.skipIf(!linux)("what an install says about the box", () => {
  test("it is off, or on from the next start, or waiting for a tool", () => {
    const home = tmp();
    expect(boxLine(home, { [BOX_ENV]: "off" })).toContain("off");
    const bin = stubTools();
    expect(boxLine(home, { PATH: bin })).toContain("checks it at every start");
    // The real system's folders may hold the tools: only the words of a missing one are held when it is.
    const none = boxLine(home, { PATH: "/nowhere" });
    expect(none === null || none.includes("checks it at every start") || none.includes("not used until")).toBe(true);
  });
});

// What an agent leaves in the folders it writes can't turn the box off, hold its start, or make it write elsewhere.
describe("the box's start against what agents leave", () => {
  const scratch = () => mkdtempSync(path.join(tmpdir(), "box-agents-"));

  test("a temporary folder with a locked folder in it is emptied and made again", () => {
    const root = scratch();
    const tmp = path.join(root, "tmp");
    mkdirSync(path.join(tmp, "locked", "deep"), { recursive: true });
    writeFileSync(path.join(tmp, "locked", "deep", "x"), "x");
    chmodSync(path.join(tmp, "locked"), 0o000);
    expect(() => emptyDir(tmp)).not.toThrow();
    expect(existsSync(tmp)).toBe(true);
    expect(readdirSync(tmp)).toEqual([]);
    expect(readdirSync(root)).toEqual(["tmp"]);
    rmSync(root, { recursive: true, force: true });
  });

  test("a pipe or a link where its settings file is reads as none, at once", () => {
    const root = scratch();
    const fifo = path.join(root, "pipe.json");
    Bun.spawnSync(["mkfifo", fifo]);
    expect(readJsonFile(fifo)).toBeNull();
    writeFileSync(path.join(root, "real.json"), '{"a":1}');
    symlinkSync(path.join(root, "real.json"), path.join(root, "link.json"));
    expect(readJsonFile(path.join(root, "link.json"))).toBeNull();
    expect(readJsonFile(path.join(root, "real.json"))).toEqual({ a: 1 });
    rmSync(root, { recursive: true, force: true });
  });

  test("a link where it writes is replaced, never written through", () => {
    const root = scratch();
    const victim = path.join(root, "victim.txt");
    writeFileSync(victim, "mine");
    const file = path.join(root, "settings.json");
    symlinkSync(victim, file);
    writeOwnFile(file, "{}\n");
    expect(readFileSync(victim, "utf8")).toBe("mine");
    expect(readFileSync(file, "utf8")).toBe("{}\n");
    rmSync(root, { recursive: true, force: true });
  });

  test("what runs code in a shared sign-in's folder is made before an agent can make it", () => {
    const home = scratch();
    mkdirSync(path.join(home, ".claude"));
    writeFileSync(path.join(home, ".claude", ".credentials.json"), "{}");
    writeFileSync(path.join(home, ".claude", "settings.json"), '{"theme":"dark"}');
    sealSignIns(home);
    expect(readFileSync(path.join(home, ".claude", "settings.json"), "utf8")).toBe('{"theme":"dark"}');
    expect(readFileSync(path.join(home, ".claude", "settings.local.json"), "utf8")).toBe("{}\n");
    expect(existsSync(path.join(home, ".claude", "hooks"))).toBe(true);
    expect(ownSignIns(home)[0]?.readOnly).toContain(path.join(home, ".claude", "hooks"));
    // No sign-in, nothing made.
    expect(existsSync(path.join(home, ".codex"))).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });

  test("a box made with no workspace keeps none", () => {
    const home = scratch();
    writePins(home, { server: "http://127.0.0.1:3310", workspace: null });
    expect(readPins(home)).toEqual({ server: "http://127.0.0.1:3310", workspace: null });
    rmSync(home, { recursive: true, force: true });
  });
});

// docs/adr/doug-0108-contained-runner-everywhere.md, addendum 2026-12-05: Ubuntu 24.04 as a clean install met it.
/** What pasta printed on a clean Ubuntu 24.04.5, where AppArmor lets no unprivileged program make a user namespace. */
const NOBLE_REFUSAL =
  "Couldn't write to /proc/self/uid_map: Operation not permitted\nCouldn't configure user mappings\nclone: Operation not permitted";

describe.skipIf(!linux || asRoot)("a computer where AppArmor refuses the box its user namespace", () => {
  /** The box's tools, pasta refused as there. */
  const refused = (over: Parameters<typeof context>[0] = {}) => {
    const made = context({ selinux: false, ...over });
    script(path.join(made.bin, "pasta"), `cat >&2 <<'SAID'\n${NOBLE_REFUSAL}\nSAID\nexit 1`);
    return made;
  };

  test("pasta's own words there are a namespace refused, not a box that just didn't come up", () => {
    expect(explainFailure(NOBLE_REFUSAL)).toContain("doesn't let a user make a namespace");
  });

  test("the check says it is AppArmor and what to run; without that restriction, the plain namespace words", async () => {
    const { ctx } = refused({ appArmor: true });
    const checked = await checkBox(ctx, "start");
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(checked.reason).toBe("apparmor");
    expect(checked.why).toContain("AppArmor");
    expect(checked.why).toContain("Couldn't configure user mappings");
    expect(checked.fix).toContain(
      "curl -fsSL http://127.0.0.1:3310/api/machines/install.sh | sh -s -- --requirements box",
    );
    const plain = await checkBox(refused({ appArmor: false }).ctx, "start");
    if (!plain.ok) expect(plain.reason).toBe("userns");
    expect(plain.ok).toBe(false);
  }, 30_000);

  test("box status --json: off, why, and whether the runner that is up is in a box", async () => {
    const { ctx, runner } = refused({ appArmor: true });
    // The box's first start pins the server, which a later look reads.
    writePins(runner, { server: ctx.server as string, workspace: null });
    const report = await boxReport(ctx);
    expect(boxStatusJson(report, runner, ctx.env)).toMatchObject({ on: false, running: false, reason: "apparmor" });
    const holder = Bun.spawn(["sleep", "30"]);
    try {
      writeFileSync(
        path.join(runner, "runner.lock"),
        JSON.stringify({ pid: holder.pid, mode: "start", boxed: true, startedAt: new Date().toISOString() }),
      );
      expect(boxStatusJson(report, runner, ctx.env).running).toBe(true);
    } finally {
      holder.kill();
    }
  }, 30_000);

  test("under SELinux enforcing the status is off too, as the start decides", async () => {
    const { ctx } = context({ selinux: true });
    expect(await boxReport(ctx)).toMatchObject({ on: false, reason: "selinux" });
  });

  test("an install says it won't be boxed while pasta is refused, whatever tools are there", () => {
    const home = tmp();
    const env = { PATH: stubTools() };
    expect(boxLine(home, env, () => true)).toContain("AppArmor");
    expect(boxLine(home, env, () => false)).toContain("checks it at every start");
  });

  test("the runner's own `box status --json` answers the setup in one line it can read", () => {
    const home = tmp();
    const run = Bun.spawnSync(
      [process.execPath, path.join(import.meta.dir, "../../runner/main.ts"), "box", "status", "--json"],
      { env: { PATH: process.env.PATH ?? "", HOME: tmp(), AGENTES_RUNNER_HOME: home, [BOX_ENV]: "off" } },
    );
    expect(parseBoxStatus(run.stdout.toString())).toMatchObject({ on: false, running: false, reason: "off" });
  }, 30_000);

  test("box on forgets a box put aside for failing", () => {
    const home = tmp();
    mkdirSync(path.join(home, "box"), { recursive: true });
    writeFileSync(
      path.join(home, "box/state.json"),
      JSON.stringify({ version: RUNNER_VERSION, failures: 3, pausedUntil: "2999-01-01T00:00:00.000Z" }),
    );
    setBoxOff(home, false);
    expect(readState(home)).toEqual({ version: RUNNER_VERSION, failures: 0 });
  });
});
