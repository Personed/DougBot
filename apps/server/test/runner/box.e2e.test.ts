import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkBox, execInBox, prepareBox, probeChain } from "../../runner/box";

/**
 * The real box on the computer that runs this test: bubblewrap, pasta and nftables, the real chain
 * (docs/adr/doug-0108-contained-runner-everywhere.md). Off by default, since a machine that runs tests (CI, a
 * container) rarely lets a user make namespaces or has a route for pasta to copy:
 *
 *   BOX_E2E=1 bun test apps/server/test/runner/box.e2e.test.ts
 *
 * It needs no root and no internet: the server is a stand-in on this computer's loopback.
 */
const on = process.env.BOX_E2E === "1" && process.platform === "linux";

const made: string[] = [];
const tmp = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
afterEach(() => {
  while (made.length) rmSync(made.pop() as string, { recursive: true, force: true });
});

/** What the box reports of itself, as one line on stderr: the server and another loopback port are the targets. */
const look = (server: string, other: number) => `
const fs = require("node:fs");
const net = require("node:net");
const server = ${JSON.stringify(server)};
const other = ${other};
const status = fs.readFileSync("/proc/self/status", "utf8");
const reach = (host, port) => new Promise((resolve) => {
  const s = net.connect({ host, port, timeout: 3000 });
  s.once("connect", () => { s.destroy(); resolve(true); });
  s.once("timeout", () => { s.destroy(); resolve("timeout"); });
  s.once("error", () => resolve(false));
});
(async () => {
  const out = {
    noNewPrivs: /NoNewPrivs:\\s+1/.test(status),
    contained: process.env.TALOS_RUNNER_CONTAINED,
    home: fs.readdirSync(process.env.HOME).sort(),
    serverUp: await fetch(server + "/api/health").then((r) => r.ok, () => false),
    otherLoopback: await reach("127.0.0.1", other),
    private10: await reach("10.0.0.1", 80),
    private192: await reach("192.168.1.1", 80),
    metadata: await reach("169.254.169.254", 80),
  };
  process.stderr.write("E2E " + JSON.stringify(out) + "\\n");
})();
`;

/** A server on the loopback in a process of its own: its port, and how to stop it. */
async function serve(): Promise<{ port: number; stop: () => void }> {
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      'const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ ok: true }) }); console.log(s.port); setInterval(() => {}, 1e6);',
    ],
    { stdout: "pipe", stderr: "ignore" },
  );
  const reader = child.stdout.getReader();
  const first = await reader.read();
  reader.releaseLock();
  return { port: Number(new TextDecoder().decode(first.value).trim()), stop: () => child.kill() };
}

describe.skipIf(!on)("the real box", () => {
  test("it passes its own check, and inside it: no sudo, a private home, the server's port alone, no private network", async () => {
    const runner = tmp("box-e2e-runner-");
    const user = tmp("box-e2e-user-");
    mkdirSync(path.join(user, ".ssh"));
    writeFileSync(path.join(user, ".ssh", "id_ed25519"), "secret");
    // Stand-ins in processes of their own: the check blocks this one while the box asks them.
    const server = await serve();
    const other = await serve();
    try {
      const base = {
        command: "start" as const,
        home: runner,
        server: `http://127.0.0.1:${server.port}`,
        userHome: user,
        // The system's tools alone: a CLI of the person's own home isn't shown to a box made for a home of its own.
        env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" } as NodeJS.ProcessEnv,
        log: () => undefined,
      };
      const checked = await checkBox(base, "start");
      if (!checked.ok) throw new Error(`no box here: ${checked.why} ${checked.fix ?? ""}`);
      const ready = await prepareBox(base, "look");
      if (!ready.ok) throw new Error(ready.why);

      const script = look(base.server, other.port);
      const run = probeChain(ready, [ready.facts.runtime, "-e", script], 30_000);
      expect(run.exit).toBe(0);
      const line = run.stderr.split("\n").find((l) => l.startsWith("E2E "));
      const seen = JSON.parse((line ?? "E2E {}").slice(4));
      expect(seen.noNewPrivs).toBe(true);
      expect(seen.contained).toBe("1");
      // The home is the box's own: the person's ~/.ssh isn't in it.
      expect(seen.home).not.toContain(".ssh");
      expect(seen.serverUp).toBe(true);
      // Only the server's port is forwarded from the box's loopback; the private ranges refuse at once.
      expect(seen.otherLoopback).toBe(false);
      expect(seen.private10).toBe(false);
      expect(seen.private192).toBe(false);
      expect(seen.metadata).toBe(false);
    } finally {
      server.stop();
      other.stop();
    }
  }, 60_000);

  test("`box exec` runs a command in the box and gives back its exit code", async () => {
    const runner = tmp("box-e2e-runner-");
    const user = tmp("box-e2e-user-");
    const code = await execInBox(
      {
        command: "start",
        home: runner,
        server: "http://127.0.0.1:9",
        userHome: user,
        env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" } as NodeJS.ProcessEnv,
        log: () => undefined,
      },
      ["/bin/sh", "-c", '[ "$TALOS_RUNNER_CONTAINED" = 1 ] && exit 7; exit 1'],
    );
    expect(code).toBe(7);
  }, 60_000);
});
