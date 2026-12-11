import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * A workspace's computer on this server's own host (`MACHINE_PROVISIONING=server`, docs/adr/doug-0068-agent-as-cli-session.md,
 * addendum 2026-11-27): the same runner people install, the same protocol, started by the server with the workspace's
 * single-use code. Each workspace has its own folder (its runner's home and its agents' folders); the runner gives each
 * agent its own folder and, when it runs as root on Linux, its own OS user (system mode, ADR 0059), and kills a
 * turn's whole process group when it ends.
 */
export interface SandboxLauncher {
  /** Pairs a workspace's runner with `enrollCode` and keeps it running; again for the same workspace: started again. */
  launch(input: { orgId: string; enrollCode: string }): Promise<void>;
  /** Whether the workspace's runner is running now (started and not exited). */
  running(orgId: string): boolean;
  /** Stops every runner it started (the server is stopping). */
  stopAll(): void;
}

/** A started process: when it ends, and how to stop it. */
export interface SandboxProcess {
  exited: Promise<number>;
  kill(): void;
}

const bunSpawn = (argv: string[], env: Record<string, string | undefined>): SandboxProcess =>
  Bun.spawn(argv, { env, stdin: "ignore", stdout: "inherit", stderr: "inherit" });

export interface ProcessSandboxOptions {
  /** One folder per workspace under it. */
  root: string;
  /** The server the runners connect to (`PUBLIC_URL`). */
  serverUrl: string;
  /** The runner command (`SERVER_SANDBOX_RUNNER`), argv[0] and fixed args. */
  command: string[];
  /** Tests: how a process starts (default `Bun.spawn`). */
  spawn?: (argv: string[], env: Record<string, string | undefined>) => SandboxProcess;
  log?: (line: string) => void;
}

const SAFE_ORG = /^[0-9a-f-]{36}$/i;

/** The runner's home and its agents' folder for one workspace. */
export const sandboxPaths = (root: string, orgId: string) => {
  const dir = path.join(root, orgId);
  return { dir, home: path.join(dir, "runner"), workspace: path.join(dir, "agents"), enroll: path.join(dir, "enroll") };
};

export function createProcessSandboxLauncher(opts: ProcessSandboxOptions): SandboxLauncher {
  const run = opts.spawn ?? bunSpawn;
  const live = new Map<string, SandboxProcess>();
  const log = opts.log ?? (() => {});
  const [bin = "agentes-runner", ...fixed] = opts.command;
  const step = (args: string[], home: string) =>
    run([bin, ...fixed, ...args, "--home", home], { ...process.env, AGENTES_RUNNER_HOME: home });
  return {
    async launch({ orgId, enrollCode }) {
      if (!SAFE_ORG.test(orgId)) throw new Error("not a workspace id");
      live.get(orgId)?.kill();
      const p = sandboxPaths(opts.root, orgId);
      for (const d of [p.dir, p.home, p.workspace]) mkdirSync(d, { recursive: true, mode: 0o700 });
      // The code goes in a file the runner reads once and removes (`--enroll-file`), never in an argument.
      writeFileSync(p.enroll, enrollCode, { mode: 0o600 });
      chmodSync(p.enroll, 0o600);
      const paired = await step(
        ["pair", "--server", opts.serverUrl, "--enroll-file", p.enroll, "--dir", p.workspace],
        p.home,
      ).exited.catch(() => 1);
      if (paired !== 0) {
        log(`sandbox ${orgId.slice(0, 8)}: pairing failed (${paired})`);
        return;
      }
      const runner = step(["start"], p.home);
      live.set(orgId, runner);
      void runner.exited.then((code) => {
        if (live.get(orgId) === runner) live.delete(orgId);
        log(`sandbox ${orgId.slice(0, 8)}: runner exited (${code})`);
      });
    },
    running: (orgId) => live.has(orgId),
    stopAll() {
      for (const child of live.values()) child.kill();
      live.clear();
    },
  };
}
