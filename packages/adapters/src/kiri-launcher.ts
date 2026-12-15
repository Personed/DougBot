import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SandboxLauncher } from "./sandbox-launcher";

/**
 * Agent computers in Kiri containers (ADR 0279). Kiri serves the Docker Engine API on its own socket; the server
 * speaks to that API directly through curl's Unix-socket transport, so Docker and its daemon are never needed. One
 * named container is one agent's whole computer: its runner, home, workspaces and XFCE screen live in its named
 * volume. Stopping that container is what makes an idle agent cost no CPU or memory; starting the same container
 * preserves its desktop and files.
 *
 * The single-use enrollment code is copied into the stopped container at `/home/bun/enroll` through the archive API;
 * the runner reads and removes it inside the container, while later restarts use the runner token already in the volume.
 */
export interface KiriCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}
export type KiriRun = (argv: string[], env: Record<string, string>) => Promise<KiriCommandResult> | KiriCommandResult;

export interface KiriLauncherOptions {
  image: string;
  serverUrl: string;
  /** Where one-time enrollment files are written on the host. */
  root: string;
  socket?: string;
  /** Memory one active agent computer may use, in MiB (stopped computers use none). */
  memoryMb?: number;
  /** CPUs one active agent computer may use, in Docker's fractional CPU units. */
  cpus?: number;
  /** curl is the transport for Kiri's Unix socket; it is not a Docker client. */
  command?: string;
  log?: (line: string) => void;
  run?: KiriRun;
  runSync?: (argv: string[], env: Record<string, string>) => KiriCommandResult;
  env?: Record<string, string>;
}

const LABEL = "talos.agent-computer";

const decode = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString("utf8");
  return String(value ?? "");
};

const systemRunSync = (argv: string[], env: Record<string, string>): KiriCommandResult => {
  const out = Bun.spawnSync(argv, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  return { exitCode: out.exitCode, stdout: decode(out.stdout), stderr: decode(out.stderr) };
};

const systemRun: KiriRun = async (argv, env) => {
  const proc = Bun.spawn(argv, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
};

const safePart = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, "");

export function containerServerUrl(serverUrl: string): { url: string; hostGateway: boolean } {
  try {
    const url = new URL(serverUrl);
    if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname))
      return { url: serverUrl, hostGateway: false };
    url.hostname = "host.docker.internal";
    return { url: url.toString().replace(/\/$/, ""), hostGateway: true };
  } catch {
    return { url: serverUrl, hostGateway: false };
  }
}

class EngineError extends Error {
  constructor(
    readonly status: number,
    body: string,
  ) {
    super(body);
  }
}

/** `repo:tag` as the image-create query's separate fields; a digest stays whole in `fromImage`. */
function imageQuery(image: string) {
  if (image.includes("@")) return `fromImage=${encodeURIComponent(image)}`;
  const slash = image.lastIndexOf("/");
  const colon = image.lastIndexOf(":");
  if (colon > slash) {
    return `fromImage=${encodeURIComponent(image.slice(0, colon))}&tag=${encodeURIComponent(image.slice(colon + 1))}`;
  }
  return `fromImage=${encodeURIComponent(image)}`;
}

/** One file as a tiny POSIX tar, for the container archive endpoint (no shared host path is needed). */
export function tarSingleFile(name: string, text: string, mode = 0o644): Buffer {
  const data = Buffer.from(text, "utf8");
  const header = Buffer.alloc(512);
  const octal = (offset: number, length: number, value: number) => {
    header.write(value.toString(8).padStart(length - 1, "0"), offset, length - 1, "ascii");
  };
  header.write(name, 0, 100, "ascii");
  octal(100, 8, mode);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, data.length);
  octal(136, 12, Math.floor(Date.now() / 1000));
  header.fill(0x20, 148, 156);
  header.write("0", 156, 1, "ascii");
  header.write("ustar", 257, 5, "ascii");
  header.write("00", 263, 2, "ascii");
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(sum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header.write("\0 ", 154, 2, "ascii");
  const blocks = Math.ceil(data.length / 512);
  return Buffer.concat([header, data, Buffer.alloc((blocks + 2) * 512 - data.length)]);
}

export function createKiriSandboxLauncher(opts: KiriLauncherOptions): SandboxLauncher {
  const socket = opts.socket ?? "/run/kiri/docker.sock";
  const command = opts.command ?? "curl";
  const run = opts.run ?? systemRun;
  const runSync = opts.runSync ?? systemRunSync;
  const env = (opts.env ?? process.env) as Record<string, string>;

  const curl = async (
    method: string,
    path: string,
    body?: unknown,
    sync = false,
    raw?: { file: string; type: string },
  ) => {
    const args = [
      command,
      "--silent",
      "--show-error",
      "--unix-socket",
      socket,
      "-X",
      method,
      "-H",
      raw ? `Content-Type: ${raw.type}` : "Content-Type: application/json",
      "-w",
      "\n%{http_code}",
    ];
    if (raw) args.push("--data-binary", `@${raw.file}`);
    else if (body !== undefined) args.push("--data-binary", JSON.stringify(body));
    args.push(`http://localhost${path}`);
    const out = sync ? runSync(args, env) : await run(args, env);
    if (out.exitCode !== 0) throw new Error(out.stderr.trim() || `curl to Kiri failed (${out.exitCode})`);
    const cut = out.stdout.lastIndexOf("\n");
    const status = Number(out.stdout.slice(cut + 1).trim());
    const text = cut >= 0 ? out.stdout.slice(0, cut) : "";
    let message = text.trim();
    try {
      const parsed = JSON.parse(text) as { message?: unknown };
      if (typeof parsed.message === "string") message = parsed.message;
    } catch {
      // An empty or plain-text body is fine.
    }
    return { status, body: text, message };
  };
  const api = async (method: string, path: string, ok: number[], body?: unknown, sync = false) => {
    const out = await curl(method, path, body, sync);
    if (!ok.includes(out.status)) throw new EngineError(out.status, out.message || `Kiri answered ${out.status}`);
    return out;
  };

  const containerName = (machineId: string) => `talos-computer-${safePart(machineId)}`;
  const volumeName = (machineId: string) => `talos-computer-${safePart(machineId)}`;

  const shellCommand = (server: string) =>
    [
      "mkdir -p /home/bun/runner /home/bun/agentes",
      "if [ -f /home/bun/enroll ]; then",
      `  bun /app/apps/web/dist/runner/agentes-runner.mjs pair --server '${server.replaceAll("'", "'\\''")}' --enroll-file /home/bun/enroll --home /home/bun/runner --dir /home/bun/agentes || exit $?`,
      "fi",
      "if [ -f /home/bun/runner/config.json ]; then",
      "  for tool in browser desktop terminal; do",
      "    bun /app/apps/web/dist/runner/agentes-runner.mjs tools enable $tool --home /home/bun/runner || exit $?",
      "  done",
      "fi",
      "exec bun /app/apps/web/dist/runner/agentes-runner.mjs start --home /home/bun/runner",
    ].join("\n");

  const imageId = async () => {
    const out = await api("GET", `/images/${opts.image}/json`, [200]);
    try {
      const parsed = JSON.parse(out.body) as { Id?: unknown };
      return typeof parsed.Id === "string" ? parsed.Id : undefined;
    } catch {
      return undefined;
    }
  };

  const ensureImage = async () => {
    try {
      return await imageId();
    } catch (error) {
      if (!(error instanceof EngineError) || error.status !== 404) throw error;
      opts.log?.(`kiri: pulling ${opts.image}`);
      await api("POST", `/images/create?${imageQuery(opts.image)}`, [200, 201], {});
      return imageId();
    }
  };

  const createAndStart = async (input: { orgId: string; machineId: string; enrollCode?: string }) => {
    const currentImage = await ensureImage();
    const name = containerName(input.machineId);
    const server = containerServerUrl(opts.serverUrl);
    const mounts: Record<string, unknown>[] = [
      { Type: "volume", Source: volumeName(input.machineId), Target: "/home/bun" },
    ];
    const limits = {
      ...(opts.memoryMb ? { Memory: opts.memoryMb * 1024 * 1024, MemorySwap: opts.memoryMb * 1024 * 1024 } : {}),
      ...(opts.cpus ? { NanoCpus: Math.round(opts.cpus * 1_000_000_000) } : {}),
    };
    const create = () =>
      api("POST", `/containers/create?name=${encodeURIComponent(name)}`, [201], {
        Image: opts.image,
        Entrypoint: ["/bin/sh"],
        Cmd: ["-lc", shellCommand(server.url)],
        // The image's server healthcheck would only report every agent computer as unhealthy: the runner serves no HTTP.
        Healthcheck: { Test: ["NONE"] },
        Labels: {
          [LABEL]: "true",
          [`${LABEL}.org`]: input.orgId,
          [`${LABEL}.machine`]: input.machineId,
        },
        HostConfig: {
          Mounts: mounts,
          ...(server.hostGateway ? { ExtraHosts: ["host.docker.internal:host-gateway"] } : {}),
          ...limits,
          RestartPolicy: { Name: "no" },
        },
      });
    let existed = false;
    try {
      await create();
    } catch (error) {
      // A stopped container is the computer asleep, not an error: start it again in place.
      if (!(error instanceof EngineError) || error.status !== 409) throw error;
      existed = true;
      if (currentImage) {
        const existing = await api("GET", `/containers/${encodeURIComponent(name)}/json`, [200]);
        try {
          const parsed = JSON.parse(existing.body) as { Image?: unknown; State?: { Running?: unknown } };
          // The computer's pairing, files and desktop state live in its volume. Once it is asleep its container is
          // disposable, so an outdated one is replaced with the current image instead of pinning every old image.
          if (parsed.State?.Running !== true && typeof parsed.Image === "string" && parsed.Image !== currentImage) {
            await api("DELETE", `/containers/${encodeURIComponent(name)}?force=true`, [204, 404]);
            await create();
            existed = false;
          }
        } catch (parseError) {
          if (parseError instanceof EngineError) throw parseError;
          // An unreadable inspect answer is not a reason to lose the existing computer: start it as it is.
        }
      }
    }
    // Containers created before limits existed keep their volume and pairing, but their HostConfig is immutable;
    // Docker's update endpoint applies the current limits to them without recreating the computer.
    if (existed && Object.keys(limits).length > 0) {
      await api("POST", `/containers/${encodeURIComponent(name)}/update`, [200], limits);
    }
    if (input.enrollCode) {
      // The Docker archive API copies the one-time code into the stopped container. Unlike a bind mount, this
      // still works when the server itself runs in a container: no path inside that container is mistaken for one
      // on Kiri's host. The tar is only the transport and is removed after the upload.
      const dir = join(opts.root, safePart(input.machineId));
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      const tar = join(dir, "enroll.tar");
      writeFileSync(tar, tarSingleFile("home/bun/enroll", `${input.enrollCode}\n`), { mode: 0o600 });
      chmodSync(tar, 0o600);
      try {
        await curl("PUT", `/containers/${encodeURIComponent(name)}/archive?path=/`, undefined, false, {
          file: tar,
          type: "application/x-tar",
        }).then((out) => {
          if (out.status !== 200) throw new EngineError(out.status, out.message || `Kiri answered ${out.status}`);
        });
      } finally {
        rmSync(tar, { force: true });
      }
    }
    await api("POST", `/containers/${encodeURIComponent(name)}/start`, [204, 304]);
  };

  return {
    async launch(input) {
      if (!input.machineId) throw new Error("Kiri agent computers need their machine id");
      await createAndStart({ orgId: input.orgId, machineId: input.machineId, enrollCode: input.enrollCode });
    },
    async start(orgId, machineId) {
      if (!machineId) throw new Error("Kiri agent computers need their machine id");
      await createAndStart({ orgId, machineId });
    },
    stop(orgId, machineId) {
      if (!machineId) return;
      try {
        const query = encodeURIComponent(containerName(machineId));
        // The reconciler is synchronous here; a local Unix-socket stop request returns immediately enough for it.
        const out = runSync(
          [
            command,
            "--silent",
            "--show-error",
            "--unix-socket",
            socket,
            "-X",
            "POST",
            "-w",
            "\n%{http_code}",
            `http://localhost/containers/${query}/stop?t=2`,
          ],
          env,
        );
        if (out.exitCode !== 0) throw new Error(out.stderr.trim() || `curl to Kiri failed (${out.exitCode})`);
      } catch (err) {
        opts.log?.(`kiri: stop ${containerName(machineId)}: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    running(orgId, machineId) {
      if (!machineId) return false;
      try {
        const query = encodeURIComponent(containerName(machineId));
        const out = runSync(
          [
            command,
            "--silent",
            "--show-error",
            "--unix-socket",
            socket,
            "-w",
            "\n%{http_code}",
            `http://localhost/containers/${query}/json`,
          ],
          env,
        );
        if (out.exitCode !== 0) return false;
        const cut = out.stdout.lastIndexOf("\n");
        if (Number(out.stdout.slice(cut + 1).trim()) !== 200) return false;
        const parsed = JSON.parse(out.stdout.slice(0, cut)) as { State?: { Running?: unknown } };
        return parsed.State?.Running === true;
      } catch {
        return false;
      }
    },
    async purge(_orgId, machineId) {
      if (!machineId) return;
      const container = encodeURIComponent(containerName(machineId));
      const volume = encodeURIComponent(volumeName(machineId));
      // 404 is already gone: the purge job must be idempotent before it is retried.
      await api("DELETE", `/containers/${container}?force=true`, [204, 404]);
      await api("DELETE", `/volumes/${volume}`, [204, 404]);
      rmSync(join(opts.root, safePart(machineId)), { recursive: true, force: true });
    },
    stopAll() {
      try {
        const listed = runSync(
          [
            command,
            "--silent",
            "--show-error",
            "--unix-socket",
            socket,
            "-w",
            "\n%{http_code}",
            `http://localhost/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ label: [LABEL] }))}`,
          ],
          env,
        );
        if (listed.exitCode !== 0) return;
        const cut = listed.stdout.lastIndexOf("\n");
        if (Number(listed.stdout.slice(cut + 1).trim()) !== 200) return;
        const rows = JSON.parse(listed.stdout.slice(0, cut)) as { Id?: unknown }[];
        for (const row of rows) {
          if (typeof row.Id !== "string") continue;
          runSync(
            [
              command,
              "--silent",
              "--show-error",
              "--unix-socket",
              socket,
              "-X",
              "POST",
              `http://localhost/containers/${encodeURIComponent(row.Id)}/stop?t=2`,
            ],
            env,
          );
        }
      } catch {
        // The server is stopping; a missing Kiri socket must never hold that up.
      }
    },
  };
}
