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
  /** Stable, opaque scope for this installation on a potentially shared Kiri daemon. */
  installationId: string;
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
  env?: Record<string, string>;
}

const LABEL = "talos.agent-computer";
const INSTALLATION_LABEL = `${LABEL}.installation`;
const ORG_LABEL = `${LABEL}.org`;
const MACHINE_LABEL = `${LABEL}.machine`;
const REQUEST_TIMEOUT_MS = 3_000;
// Kiri gives an in-flight start 10s and a forced exit another 10s after the requested 2s grace.
const LIFECYCLE_TIMEOUT_MS = 30_000;
const IMAGE_PULL_TIMEOUT_MS = 90_000;
const SHUTDOWN_TIMEOUT_MS = 6_000;
const SHUTDOWN_CONCURRENCY = 8;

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
  const env = (opts.env ?? process.env) as Record<string, string>;
  if (!/^[a-f0-9]{64}$/.test(opts.installationId)) throw new Error("Kiri requires an opaque installation id");

  const resourceLabels = (orgId: string, machineId: string) => ({
    [LABEL]: "true",
    [INSTALLATION_LABEL]: opts.installationId,
    [ORG_LABEL]: orgId,
    [MACHINE_LABEL]: machineId,
  });
  const owned = (labels: Record<string, unknown> | undefined, orgId: string, machineId: string) =>
    Object.entries(resourceLabels(orgId, machineId)).every(([key, value]) => labels?.[key] === value);

  const curl = async (
    method: string,
    path: string,
    body?: unknown,
    timeoutMs = REQUEST_TIMEOUT_MS,
    raw?: { file: string; type: string },
  ) => {
    const args = [
      command,
      "--disable",
      "--silent",
      "--connect-timeout",
      "1",
      "--max-time",
      String(timeoutMs / 1000),
      "--show-error",
      "--unix-socket",
      socket,
      "--noproxy",
      "*",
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
    const out = await run(args, env);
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
  const api = async (
    method: string,
    path: string,
    ok: number[],
    body?: unknown,
    timeoutMs = method === "GET" ? REQUEST_TIMEOUT_MS : LIFECYCLE_TIMEOUT_MS,
  ) => {
    const out = await curl(method, path, body, timeoutMs);
    if (!ok.includes(out.status)) throw new EngineError(out.status, out.message || `Kiri answered ${out.status}`);
    return out;
  };

  const containerName = (machineId: string) => `talos-computer-${safePart(machineId)}`;
  const volumeName = (machineId: string) => `talos-computer-${safePart(machineId)}`;

  type Container = { Id: string; Image?: string; State: { Running: boolean } };
  const readContainer = async (orgId: string, machineId: string): Promise<Container | null> => {
    const name = encodeURIComponent(containerName(machineId));
    const out = await api("GET", `/containers/${name}/json`, [200, 404]);
    if (out.status === 404) return null;
    const found = JSON.parse(out.body) as Partial<Container> & { Config?: { Labels?: Record<string, unknown> } };
    if (!owned(found?.Config?.Labels, orgId, machineId)) throw new Error("Kiri container ownership does not match");
    if (typeof found.Id !== "string" || !found.Id || typeof found.State?.Running !== "boolean") {
      throw new Error("Kiri returned an incomplete container description");
    }
    return found as Container;
  };

  const readVolume = async (orgId: string, machineId: string): Promise<boolean> => {
    const name = volumeName(machineId);
    const out = await api("GET", `/volumes/${encodeURIComponent(name)}`, [200, 404]);
    if (out.status === 404) return false;
    const found = JSON.parse(out.body) as { Name?: unknown; Labels?: Record<string, unknown> };
    if (found?.Name !== name || !owned(found.Labels, orgId, machineId)) {
      throw new Error("Kiri volume ownership does not match");
    }
    return true;
  };

  const ensureVolume = async (orgId: string, machineId: string) => {
    if (await readVolume(orgId, machineId)) return;
    await api("POST", "/volumes/create", [201, 409], {
      Name: volumeName(machineId),
      Labels: resourceLabels(orgId, machineId),
    });
    if (!(await readVolume(orgId, machineId))) throw new Error("Kiri did not create the computer volume");
  };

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
      await api("POST", `/images/create?${imageQuery(opts.image)}`, [200, 201], {}, IMAGE_PULL_TIMEOUT_MS);
      return imageId();
    }
  };

  const createAndStart = async (input: { orgId: string; machineId: string; enrollCode?: string }) => {
    const { orgId, machineId } = input;
    let existing = await readContainer(orgId, machineId);
    await ensureVolume(orgId, machineId);
    const currentImage = await ensureImage();
    const name = containerName(machineId);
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
        Labels: resourceLabels(orgId, machineId),
        HostConfig: {
          Mounts: mounts,
          ...(server.hostGateway ? { ExtraHosts: ["host.docker.internal:host-gateway"] } : {}),
          ...limits,
          RestartPolicy: { Name: "no" },
        },
      });
    if (existing && currentImage && !existing.State.Running && existing.Image && existing.Image !== currentImage) {
      // The volume is retained. Never delete by name after checking an immutable container id.
      await api("DELETE", `/containers/${encodeURIComponent(existing.Id)}?force=true`, [204, 404]);
      existing = null;
    }
    let container: string;
    if (!existing) {
      try {
        const out = await create();
        const created = JSON.parse(out.body) as { Id?: unknown };
        if (typeof created?.Id !== "string" || !created.Id) throw new Error("Kiri did not return a container id");
        container = encodeURIComponent(created.Id);
      } catch (error) {
        // Another launch might win the name race. Ownership must still be verified.
        if (!(error instanceof EngineError) || error.status !== 409) throw error;
        existing = await readContainer(orgId, machineId);
        if (!existing) throw error;
        container = encodeURIComponent(existing.Id);
      }
    } else {
      container = encodeURIComponent(existing.Id);
    }
    if (existing && Object.keys(limits).length > 0) {
      await api("POST", `/containers/${container}/update`, [200], limits);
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
        await curl("PUT", `/containers/${container}/archive?path=/`, undefined, LIFECYCLE_TIMEOUT_MS, {
          file: tar,
          type: "application/x-tar",
        }).then((out) => {
          if (out.status !== 200) throw new EngineError(out.status, out.message || `Kiri answered ${out.status}`);
        });
      } finally {
        rmSync(tar, { force: true });
      }
    }
    await api("POST", `/containers/${container}/start`, [204, 304]);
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
    async stop(orgId, machineId) {
      if (!machineId) return;
      const found = await readContainer(orgId, machineId);
      if (found) await api("POST", `/containers/${encodeURIComponent(found.Id)}/stop?t=2`, [204, 304, 404]);
    },
    async running(orgId, machineId) {
      if (!machineId) return false;
      return (await readContainer(orgId, machineId))?.State.Running ?? false;
    },
    async purge(orgId, machineId) {
      if (!machineId) return;
      // Inspect both resources before deleting either, even when one is absent.
      const found = await readContainer(orgId, machineId);
      const volume = await readVolume(orgId, machineId);
      if (found) await api("DELETE", `/containers/${encodeURIComponent(found.Id)}?force=true`, [204, 404]);
      if (volume) await api("DELETE", `/volumes/${encodeURIComponent(volumeName(machineId))}`, [204, 404]);
      rmSync(join(opts.root, safePart(machineId)), { recursive: true, force: true });
    },
    async stopAll() {
      const deadline = performance.now() + SHUTDOWN_TIMEOUT_MS;
      try {
        const filters = encodeURIComponent(JSON.stringify({ label: [`${INSTALLATION_LABEL}=${opts.installationId}`] }));
        const listed = await api("GET", `/containers/json?filters=${filters}`, [200]);
        const rows = JSON.parse(listed.body) as { Id?: unknown; Labels?: Record<string, unknown> }[];
        if (!Array.isArray(rows)) throw new Error("Kiri returned an invalid container list");
        const stopIds = rows.flatMap(({ Id, Labels }) => {
          const orgId = Labels?.[ORG_LABEL];
          const machineId = Labels?.[MACHINE_LABEL];
          return typeof Id === "string" &&
            Id &&
            typeof orgId === "string" &&
            orgId &&
            typeof machineId === "string" &&
            machineId &&
            owned(Labels, orgId, machineId)
            ? [Id]
            : [];
        });
        let index = 0;
        let stopped = 0;
        await Promise.all(
          Array.from({ length: Math.min(SHUTDOWN_CONCURRENCY, stopIds.length) }, async () => {
            for (;;) {
              const left = Math.floor(deadline - performance.now());
              if (left <= 0) return;
              const id = stopIds[index++];
              if (!id) return;
              try {
                await api(
                  "POST",
                  `/containers/${encodeURIComponent(id)}/stop?t=2`,
                  [204, 304, 404],
                  undefined,
                  Math.min(REQUEST_TIMEOUT_MS, left),
                );
                stopped++;
              } catch {
                // A failed stop must neither hold up the other runners nor be reported as a success.
              }
            }
          }),
        );
        if (stopped !== stopIds.length)
          opts.log?.("kiri: some installation-owned computers did not stop during shutdown");
      } catch {
        opts.log?.("kiri: could not list installation-owned computers during shutdown");
      }
    },
  };
}
