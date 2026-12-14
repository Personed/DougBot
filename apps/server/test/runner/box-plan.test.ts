import { describe, expect, test } from "bun:test";
import {
  afterRun,
  BLOCKED_V4,
  BOX_CONTROL_ENV,
  BOX_HOLDER_ENV,
  type BoxFacts,
  type BoxState,
  BREAKER_AFTER,
  BREAKER_PAUSE_MS,
  boxEnv,
  boxPath,
  boxStatus,
  breakerOpen,
  bwrapArgs,
  chainArgs,
  DNS_FORWARD,
  firewallRules,
  HOST_BIN_AT,
  hostsFile,
  installCommand,
  isBlockedAddress,
  isLoopbackAddress,
  networkFor,
  OWN_SIGN_INS,
  PROBE_EXITS,
  PROBE_TAG,
  pastaArgs,
  probeSaid,
  probeScript,
  probeWhy,
  refusedForBox,
  resolvConf,
  STEADY_MS,
  seedClaudeConfig,
  serverAccess,
  toolRoot,
} from "../../runner/box-plan";

// docs/adr/doug-0108-contained-runner-everywhere.md: the box is a plain function of facts about the computer, so
// what it is made of is held here with no root, no bubblewrap and no network.

describe("the box's network", () => {
  test("it refuses the private ranges, a VPN's and the cloud's metadata, and lets the internet through", () => {
    for (const a of ["10.1.2.3", "172.17.0.1", "172.31.255.255", "192.168.1.1", "100.114.107.63", "169.254.169.254"]) {
      expect(isBlockedAddress(a)).toBe(true);
    }
    for (const a of ["1.1.1.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700:10::ac42:93f3"]) {
      expect(isBlockedAddress(a)).toBe(false);
    }
    for (const a of ["fd12::1", "fe80::1", "::ffff:10.0.0.1"]) expect(isBlockedAddress(a)).toBe(true);
    expect(isBlockedAddress("not an address")).toBe(false);
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("10.0.0.1")).toBe(false);
  });

  test("the firewall: loopback, the server's own port when it is private, then a refusal of every private range", () => {
    const plain = firewallRules();
    expect(plain).toContain('oifname "lo" accept');
    expect(plain).toContain("policy accept");
    for (const range of BLOCKED_V4) expect(plain).toContain(range);
    expect(plain).toContain("fc00::/7");
    expect(plain.indexOf("accept\n    ip daddr")).toBeGreaterThan(0);
    // The allowances come before the refusals, and name an address and a port, never a range.
    const allowed = firewallRules([
      { address: "192.168.1.50", port: 3000 },
      { address: "fd00::5", port: 443 },
    ]);
    expect(allowed).toContain("ip daddr 192.168.1.50 tcp dport 3000 accept");
    expect(allowed).toContain("ip6 daddr fd00::5 tcp dport 443 accept");
    expect(allowed.indexOf("192.168.1.50")).toBeLessThan(allowed.indexOf("reject"));
  });

  test("how the server is reached: public, on this computer, on the person's network, or on this computer's own address", () => {
    expect(serverAccess("https://app.example.com", ["104.20.23.154"], [])).toEqual({
      kind: "public",
      host: "app.example.com",
    });
    // A name that doesn't resolve now may at the next try: the internet is open.
    expect(serverAccess("https://app.example.com", [], []).kind).toBe("public");
    expect(serverAccess("http://127.0.0.1:3310", [], [])).toEqual({ kind: "loopback", host: "127.0.0.1", port: 3310 });
    expect(serverAccess("http://localhost:3000", ["::1"], [])).toEqual({
      kind: "loopback",
      host: "localhost",
      port: 3000,
    });
    expect(serverAccess("http://doug.lan:3000", ["192.168.1.50"], ["192.168.1.9"])).toEqual({
      kind: "private",
      host: "doug.lan",
      port: 3000,
      addresses: ["192.168.1.50"],
      named: true,
    });
    expect(serverAccess("http://100.114.107.63", [], []).kind).toBe("private");
    expect(serverAccess("http://192.168.1.9:3000", [], ["192.168.1.9"])).toEqual({
      kind: "own",
      host: "192.168.1.9",
      address: "192.168.1.9",
    });
    expect(serverAccess("not a url", [], [])).toEqual({ kind: "invalid" });
  });

  test("what the server's access asks of the network: a forwarded port, or an allowance, never both", () => {
    expect(networkFor({ kind: "loopback", host: "127.0.0.1", port: 3310 })).toEqual({ forward: [3310], allow: [] });
    expect(
      networkFor({ kind: "private", host: "d", port: 3000, addresses: ["192.168.1.50", "10.0.0.2"], named: true }),
    ).toEqual({
      forward: [],
      allow: [
        { address: "192.168.1.50", port: 3000 },
        { address: "10.0.0.2", port: 3000 },
      ],
    });
    expect(networkFor({ kind: "public", host: "x" })).toEqual({ forward: [], allow: [] });
  });

  test("pasta: foreground, no inbound port, only the named ports forwarded to the computer, the computer's resolver", () => {
    const args = pastaArgs([3310]);
    expect(args).toContain("--foreground");
    expect(args.slice(args.indexOf("-t"), args.indexOf("-t") + 2)).toEqual(["-t", "none"]);
    expect(args.slice(args.indexOf("-T"), args.indexOf("-T") + 2)).toEqual(["-T", "3310"]);
    expect(args).toContain("--no-map-gw");
    expect(args.slice(args.indexOf("--dns-forward"))).toEqual(["--dns-forward", DNS_FORWARD]);
    expect(pastaArgs([]).slice(pastaArgs([]).indexOf("-T"), pastaArgs([]).indexOf("-T") + 2)).toEqual(["-T", "none"]);
    expect(resolvConf()).toContain(`nameserver ${DNS_FORWARD}`);
  });

  test("the box's /etc/hosts pins a private server's name to its addresses, and only then", () => {
    const own = "127.0.0.1 localhost";
    expect(hostsFile(own, { kind: "public", host: "x" })).toBe(`${own}\n`);
    expect(
      hostsFile(own, { kind: "private", host: "doug.lan", port: 1, addresses: ["192.168.1.50"], named: true }),
    ).toBe(`${own}\n192.168.1.50 doug.lan\n`);
    expect(
      hostsFile(own, { kind: "private", host: "192.168.1.50", port: 1, addresses: ["192.168.1.50"], named: false }),
    ).toBe(`${own}\n`);
  });
});

describe("what the box shows of the computer", () => {
  const home = "/home/ana";

  test("the system is shown as it is; a tool of the home by the folder that holds it", () => {
    expect(toolRoot("/usr/bin/git", home)).toBe("visible");
    expect(toolRoot("/lib/x86_64-linux-gnu/libc.so", home)).toBe("visible");
    expect(toolRoot("/opt/google/chrome/chrome", home)).toBe("/opt/google");
    expect(toolRoot("/home/ana/.local/share/claude/versions/2.1.332", home)).toBe("/home/ana/.local/share/claude");
    expect(toolRoot("/home/ana/.local/lib/node_modules/@openai/codex/bin/codex.js", home)).toBe(
      "/home/ana/.local/lib/node_modules",
    );
    expect(toolRoot("/home/ana/.cargo/bin/rustup", home)).toBe("/home/ana/.cargo");
    expect(toolRoot("/home/ana/.nvm/versions/node/v22/bin/node", home)).toBe("/home/ana/.nvm");
  });

  test("a hidden folder that isn't a toolchain's is never shown whole: it holds a tool's logins as likely as its binary", () => {
    expect(toolRoot("/home/ana/.fly/bin/flyctl", home)).toBeNull();
    expect(toolRoot("/home/ana/.grok/downloads/grok-linux-x86_64", home)).toBeNull();
    expect(toolRoot("/home/ana/.ssh/id_ed25519", home)).toBeNull();
    expect(toolRoot("/home/ana/.claude/local/claude", home)).toBeNull();
    expect(toolRoot("/home/ana/projects/tool/bin/run", home)).toBeNull();
    expect(toolRoot("/home/ana/.local/bin/uv", home)).toBeNull();
    expect(toolRoot("/home/bob/.cargo/bin/x", home)).toBeNull();
    expect(toolRoot(home, home)).toBeNull();
  });

  test("a folder the owner shows may be neither the secrets nor the runner's own, nor the whole home", () => {
    const runner = "/home/ana/.talos-runner";
    expect(refusedForBox("/home/ana/work/tools", home, runner)).toBeNull();
    expect(refusedForBox("/srv/shared", home, runner)).toBeNull();
    expect(refusedForBox("work", home, runner)).toContain("whole path");
    expect(refusedForBox("/", home, runner)).not.toBeNull();
    expect(refusedForBox(home, home, runner)).not.toBeNull();
    expect(refusedForBox("/usr/local/share", home, runner)).toContain("system");
    expect(refusedForBox("/home/ana/.talos-runner/orgs", home, runner)).toContain("runner");
    expect(refusedForBox("/home/ana", home, runner)).not.toBeNull();
    for (const secret of [".ssh", ".vault", ".aws", ".config", ".gnupg"]) {
      expect(refusedForBox(`/home/ana/${secret}`, home, runner)).not.toBeNull();
      expect(refusedForBox(`/home/ana/${secret}/inside`, home, runner)).not.toBeNull();
    }
  });

  test("the PATH inside is the box's own bin, the shown tools, then the system's", () => {
    expect(boxPath(home, false)).toBe(
      "/home/ana/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    );
    expect(boxPath(home, true).split(":")[1]).toBe(HOST_BIN_AT);
  });

  test("the computer's own Claude Code and Codex are shown only with a login in them, their code-running config read-only", () => {
    const claude = OWN_SIGN_INS.find((o) => o.cli === "claude");
    const codex = OWN_SIGN_INS.find((o) => o.cli === "codex");
    expect(claude?.proof).toBe(".credentials.json");
    expect(codex?.proof).toBe("auth.json");
    for (const name of ["settings.json", "hooks", "plugins", "commands", "agents", "skills"]) {
      expect(claude?.readOnly).toContain(name);
    }
    for (const name of ["config.toml", "hooks", "prompts"]) expect(codex?.readOnly).toContain(name);
    // A login's own folder is never one of the tool folders.
    expect(toolRoot("/home/ana/.claude/local/claude", home)).toBeNull();
  });

  test("the box's ~/.claude.json carries the person's account names and nothing else of theirs", () => {
    const person = {
      oauthAccount: { emailAddress: "ana@example.com", organizationName: "Ana" },
      userID: "abc",
      projects: { "/home/ana/work": { allowedTools: [] } },
      mcpServers: { db: { env: { TOKEN: "secret" } } },
      numStartups: 40,
    };
    const seeded = seedClaudeConfig(person, null);
    expect(Object.keys(seeded).sort()).toEqual(["hasCompletedOnboarding", "oauthAccount", "userID"]);
    expect(JSON.stringify(seeded)).not.toContain("secret");
    // What the CLI wrote there meanwhile stays; the account follows the person.
    const later = seedClaudeConfig({ oauthAccount: { emailAddress: "bo@example.com" } }, { ...seeded, numStartups: 2 });
    expect(later).toMatchObject({ numStartups: 2, userID: "abc", oauthAccount: { emailAddress: "bo@example.com" } });
    expect(seedClaudeConfig("not an object", [1, 2])).toEqual({ hasCompletedOnboarding: true });
  });
});

const facts = (over: Partial<BoxFacts> = {}): BoxFacts => ({
  uid: 1000,
  gid: 1000,
  user: "ana",
  home: "/home/ana",
  lang: "C.UTF-8",
  runnerHome: "/home/ana/.talos-runner",
  boxDir: "/home/ana/.talos-runner/box",
  script: "/home/ana/.talos-runner/talos-runner.mjs",
  runtime: "/home/ana/.talos-runner/runtime/bun",
  readOnlyInHome: ["/home/ana/.talos-runner/bin", "/home/ana/.talos-runner/runtime"],
  top: [
    { path: "/bin", link: "usr/bin" },
    { path: "/lib", link: "usr/lib" },
  ],
  resolvAt: "/run/systemd/resolve/stub-resolv.conf",
  files: { resolv: "/home/ana/.talos-runner/box/resolv.conf" },
  devices: [],
  system: ["/opt/google"],
  workBases: ["/home/ana/talos"],
  rw: [],
  ro: [],
  own: [],
  toolRoots: ["/home/ana/.local/share/claude"],
  hide: [],
  hostBin: true,
  readOnlyFiles: [],
  command: ["/home/ana/.talos-runner/runtime/bun", "/home/ana/.talos-runner/talos-runner.mjs", "start"],
  service: "systemd",
  control: true,
  holder: 4242,
  ...over,
});

/** The values after each occurrence of `flag` in bubblewrap's argument list, `n` per occurrence. */
function after(args: string[], flag: string, n = 1): string[][] {
  const out: string[][] = [];
  args.forEach((a, i) => {
    if (a === flag) out.push(args.slice(i + 1, i + 1 + n));
  });
  return out;
}

describe("bubblewrap's arguments", () => {
  const args = bwrapArgs(facts());

  test("no sudo, no new privileges, its own processes; the system read-only; nothing of the computer's environment", () => {
    expect(args.slice(0, 3)).toEqual(["--die-with-parent", "--new-session", "--unshare-user"]);
    expect(args).toContain("--unshare-pid");
    expect(after(args, "--uid")).toEqual([["1000"]]);
    expect(after(args, "--ro-bind", 2)).toContainEqual(["/usr", "/usr"]);
    expect(after(args, "--ro-bind", 2)).toContainEqual(["/etc", "/etc"]);
    expect(after(args, "--symlink", 2)).toContainEqual(["usr/bin", "/bin"]);
    expect(args).toContain("--clearenv");
    expect(args.indexOf("--clearenv")).toBeLessThan(args.indexOf("--setenv"));
    // The network is the namespace pasta made, not a fresh empty one.
    expect(args).not.toContain("--unshare-net");
  });

  test("the home is the box's own folder; the real home is never bound, only what the agents work with", () => {
    const binds = after(args, "--bind", 2);
    expect(binds).toContainEqual(["/home/ana/.talos-runner/box/home", "/home/ana"]);
    expect(binds).not.toContainEqual(["/home/ana", "/home/ana"]);
    expect(after(args, "--bind-try", 2)).toContainEqual(["/home/ana/talos", "/home/ana/talos"]);
    expect(after(args, "--ro-bind-try", 2)).toContainEqual([
      "/home/ana/.local/share/claude",
      "/home/ana/.local/share/claude",
    ]);
    // The runner's own folder is the runner's; its launchers and runtime are read-only inside.
    expect(binds).toContainEqual(["/home/ana/.talos-runner", "/home/ana/.talos-runner"]);
    expect(after(args, "--ro-bind-try", 2)).toContainEqual([
      "/home/ana/.talos-runner/runtime",
      "/home/ana/.talos-runner/runtime",
    ]);
    expect(after(args, "--ro-bind-try", 2)).toContainEqual([
      "/home/ana/.talos-runner/talos-runner.mjs",
      "/home/ana/.talos-runner/talos-runner.mjs",
    ]);
  });

  test("the box's own files are the last mount: read-only, whatever was bound over them", () => {
    const last = args.lastIndexOf("--ro-bind");
    expect(args.slice(last, last + 3)).toEqual([
      "--ro-bind",
      "/home/ana/.talos-runner/box",
      "/home/ana/.talos-runner/box",
    ]);
    expect(last).toBeLessThan(args.indexOf("--clearenv"));
  });

  test("the environment: the runner's home, its service manager, the marker that lifts the CLIs' sandboxes, the launcher's pid", () => {
    const env = boxEnv(facts());
    expect(env).toMatchObject({
      HOME: "/home/ana",
      USER: "ana",
      XDG_RUNTIME_DIR: "/run/user/1000",
      AGENTES_RUNNER_HOME: "/home/ana/.talos-runner",
      AGENTES_RUNNER_SERVICE: "systemd",
      TALOS_RUNNER_CONTAINED: "1",
      [BOX_HOLDER_ENV]: "4242",
      [BOX_CONTROL_ENV]: "stdin",
    });
    expect(Object.keys(env).sort()).not.toContain("SSH_AUTH_SOCK");
    expect(env.PATH).toContain(HOST_BIN_AT);
    const probe = boxEnv(facts({ control: false, holder: 0, hostBin: false }));
    expect(probe[BOX_CONTROL_ENV]).toBeUndefined();
    expect(probe.PATH).not.toContain(HOST_BIN_AT);
    expect(after(args, "--setenv", 2)).toContainEqual(["TALOS_RUNNER_CONTAINED", "1"]);
    expect(args.slice(-3)[2]).toBe("start");
    expect(after(args, "--chdir")).toEqual([["/home/ana"]]);
  });

  test("a login that is there is shared read-write with its code-running config read-only over it", () => {
    const shared = bwrapArgs(
      facts({
        own: [
          {
            cli: "claude",
            dir: "/home/ana/.claude",
            readOnly: ["/home/ana/.claude/settings.json", "/home/ana/.claude/hooks"],
          },
        ],
        hide: ["/home/ana/.cargo/credentials.toml"],
      }),
    );
    const rw = after(shared, "--bind-try", 2).map((p) => p[0]);
    const ro = after(shared, "--ro-bind-try", 2).map((p) => p[0]);
    expect(rw).toContain("/home/ana/.claude");
    // The overlay comes after the folder it covers.
    const dirAt = shared.indexOf("/home/ana/.claude");
    expect(shared.indexOf("/home/ana/.claude/settings.json")).toBeGreaterThan(dirAt);
    expect(ro).toContain("/home/ana/.claude/settings.json");
    expect(ro).toContain("/home/ana/.claude/hooks");
    expect(after(shared, "--ro-bind-try", 2)).toContainEqual(["/dev/null", "/home/ana/.cargo/credentials.toml"]);
    // Nothing of the kind without a login.
    expect(args.join(" ")).not.toContain("/.claude");
  });

  test("the devices a computer has are passed through, the ones it lacks are skipped", () => {
    const withGpu = bwrapArgs(facts({ devices: ["/dev/dri"] }));
    expect(after(withGpu, "--dev-bind-try", 2)).toEqual([["/dev/dri", "/dev/dri"]]);
    expect(args).not.toContain("--dev-bind-try");
  });

  test("the chain: nftables loaded in the namespace pasta made, then bubblewrap, with the status on descriptor 9", () => {
    const chain = chainArgs({
      tools: { setpriv: "/usr/bin/setpriv", pasta: "/usr/bin/pasta", bwrap: "/usr/bin/bwrap", nft: "/usr/sbin/nft" },
      forward: [3310],
      rules: "/box/rules.nft",
      status: "/box/status.json",
      bwrap: ["--unshare-user", "true"],
    });
    expect(chain.slice(0, 4)).toEqual(["/usr/bin/setpriv", "--pdeathsig", "KILL", "/usr/bin/pasta"]);
    const dashes = chain.indexOf("--");
    expect(chain.slice(dashes + 1, dashes + 3)).toEqual(["/bin/sh", "-c"]);
    expect(chain.slice(dashes + 4)).toEqual([
      "sh",
      "/usr/sbin/nft",
      "/box/rules.nft",
      "/box/status.json",
      "/usr/bin/bwrap",
      "--unshare-user",
      "true",
    ]);
    // Without setpriv pasta is the first word.
    const plain = chainArgs({
      tools: { pasta: "/usr/bin/pasta", bwrap: "/usr/bin/bwrap", nft: "/usr/sbin/nft" },
      forward: [],
      rules: "r",
      status: "s",
      bwrap: [],
    });
    expect(plain[0]).toBe("/usr/bin/pasta");
  });

  test("bubblewrap's status file says whether the box came up and what ran in it ended with", () => {
    expect(boxStatus('{ "child-pid": 3, "ipc-namespace": 4026534551 }\n{ "exit-code": 75 }\n')).toEqual({
      started: true,
      exit: 75,
    });
    expect(boxStatus('{ "child-pid": 3 }')).toEqual({ started: true });
    expect(boxStatus("")).toEqual({ started: false });
  });
});

describe("a box that keeps failing is put aside", () => {
  const fresh: BoxState = { version: "1", failures: 0 };
  const quick = { exit: 1, ms: 3000, started: true };
  const t0 = Date.parse("2026-12-02T00:00:00Z");

  test("a steady run clears the count, and so does an end the service restarts on purpose", () => {
    const failing = afterRun(fresh, quick, t0, "1");
    expect(failing.failures).toBe(1);
    expect(afterRun(failing, { exit: 1, ms: STEADY_MS + 1, started: true }, t0, "1").failures).toBe(0);
    expect(afterRun(failing, { exit: 75, ms: 2000, started: true }, t0, "1").failures).toBe(0);
    expect(afterRun(failing, { exit: 0, ms: 2000, started: true }, t0, "1").failures).toBe(0);
    // A refusal the runner gives (token, outdated) is its own answer, not the box's failure.
    expect(afterRun(failing, { exit: 4, ms: 1000, started: true }, t0, "1").failures).toBe(0);
  });

  test("a box that never came up counts however long it took, and the third in a row puts it aside for an hour", () => {
    let state = fresh;
    for (let i = 1; i <= BREAKER_AFTER; i++) {
      state = afterRun(state, { exit: 1, ms: 90_000, started: false, why: "no namespaces" }, t0, "1");
      expect(state.failures).toBe(i);
    }
    expect(state.last).toBe("no namespaces");
    expect(state.pausedUntil).toBe(new Date(t0 + BREAKER_PAUSE_MS).toISOString());
    expect(breakerOpen(state, t0 + 1000, "1")).toBe(true);
    expect(breakerOpen(state, t0 + BREAKER_PAUSE_MS + 1, "1")).toBe(false);
  });

  test("a new version of the runner tries the box again", () => {
    let state: BoxState = { version: "1", failures: 0 };
    for (let i = 0; i < BREAKER_AFTER; i++) state = afterRun(state, quick, t0, "1");
    expect(breakerOpen(state, t0, "1")).toBe(true);
    expect(breakerOpen(state, t0, "2")).toBe(false);
    expect(afterRun(state, quick, t0, "2").failures).toBe(1);
  });
});

describe("what to do when the computer lacks a tool", () => {
  test("the command that installs it, where a package manager is known", () => {
    expect(installCommand(["bwrap", "pasta", "nft"], "apt")).toBe("sudo apt-get install -y bubblewrap passt nftables");
    expect(installCommand(["pasta"], "dnf")).toBe("sudo dnf install -y passt");
    expect(installCommand(["nft", "bwrap"], "pacman")).toBe("sudo pacman -S --needed nftables bubblewrap");
    expect(installCommand([], "apt")).toBeNull();
    expect(installCommand(["pasta"], null)).toBeNull();
  });
});

describe("the probe a box has to pass", () => {
  const plan = { server: "http://127.0.0.1:3310", reach: [], tools: [] };

  test("its exits say what failed, naming the host or program", () => {
    expect(probeWhy(PROBE_EXITS.server, {})).toContain("server");
    expect(probeWhy(PROBE_EXITS.reach, { reach: ["github.com", "api.anthropic.com"] })).toContain(
      "github.com, api.anthropic.com",
    );
    expect(probeWhy(PROBE_EXITS.tools, { tools: ["claude"] })).toContain(
      "claude runs on this computer but not in the box",
    );
    expect(probeWhy(PROBE_EXITS.tools, { tools: ["claude", "codex"] })).toContain(
      "claude, codex run on this computer but not in the box",
    );
    expect(probeWhy(PROBE_EXITS.tools, { tools: ["claude"] })).toContain("box allow <folder>");
    expect(probeWhy(PROBE_EXITS.marker, {})).toContain("marker");
    expect(probeWhy(7, {})).toContain("7");
    expect(probeWhy(undefined, {})).toContain("no exit code");
  });

  test("the probe's own words are read from its stderr, whatever else is there", () => {
    const stderr = [
      "Couldn't get any nameserver address",
      `${PROBE_TAG}${JSON.stringify({ reach: ["github.com"] })}`,
      "noise",
      `${PROBE_TAG}${JSON.stringify({ tools: ["claude", 7, "codex"] })}`,
      `${PROBE_TAG}{not json`,
    ].join("\n");
    expect(probeSaid(stderr)).toEqual({ reach: ["github.com"], tools: ["claude", "codex"] });
    expect(probeSaid("")).toEqual({});
  });

  /** Runs the probe's script as the box would, on this test's own runtime. */
  const run = (script: string, env: Record<string, string>) => {
    const r = Bun.spawnSync([process.execPath, "-e", script], {
      env: { ...process.env, ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { exit: r.exitCode, stderr: r.stderr.toString() };
  };

  test("it refuses a process that isn't in a box, and answers 0 when there is nothing to ask", () => {
    expect(run(probeScript({ server: null, reach: [], tools: [] }), { TALOS_RUNNER_CONTAINED: "0" }).exit).toBe(
      PROBE_EXITS.marker,
    );
    expect(run(probeScript({ server: null, reach: [], tools: [] }), { TALOS_RUNNER_CONTAINED: "1" }).exit).toBe(0);
  });

  test("a program that runs here must run there: one that doesn't is named, and the verdict is its own", () => {
    const ok = run(probeScript({ ...plan, server: null, tools: [{ name: process.execPath, args: ["--version"] }] }), {
      TALOS_RUNNER_CONTAINED: "1",
    });
    expect(ok.exit).toBe(0);
    const bad = run(
      probeScript({ ...plan, server: null, tools: [{ name: "no-such-program-for-the-box-probe", args: [] }] }),
      { TALOS_RUNNER_CONTAINED: "1" },
    );
    expect(bad.exit).toBe(PROBE_EXITS.tools);
    expect(probeSaid(bad.stderr).tools).toEqual(["no-such-program-for-the-box-probe"]);
  });

  test("a host that is reached here must be reached there: one that isn't is named; the server is asked last", async () => {
    // Nothing listens on port 9 of the loopback: refused at once.
    const lost = run(probeScript({ ...plan, server: null, reach: [["127.0.0.1", 9]] }), {
      TALOS_RUNNER_CONTAINED: "1",
    });
    expect(lost.exit).toBe(PROBE_EXITS.reach);
    expect(probeSaid(lost.stderr).reach).toEqual(["127.0.0.1"]);
    // A server that answers passes; one that doesn't is its own exit, and only after the rest passed.
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ ok: true }) });
    try {
      const up = await Bun.spawn(
        [
          process.execPath,
          "-e",
          probeScript({ ...plan, server: `http://127.0.0.1:${server.port}`, reach: [["127.0.0.1", server.port ?? 0]] }),
        ],
        { env: { ...process.env, TALOS_RUNNER_CONTAINED: "1" }, stdout: "pipe", stderr: "pipe" },
      ).exited;
      expect(up).toBe(0);
    } finally {
      server.stop(true);
    }
    const down = run(probeScript({ ...plan, server: "http://127.0.0.1:9" }), { TALOS_RUNNER_CONTAINED: "1" });
    expect(down.exit).toBe(PROBE_EXITS.server);
  });
});
