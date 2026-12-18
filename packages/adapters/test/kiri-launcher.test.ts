import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { containerServerUrl, createKiriSandboxLauncher } from "../src/kiri-launcher";

const dirs: string[] = [];
function root() {
  const dir = mkdtempSync(path.join(tmpdir(), "kiri-launcher-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Call = { argv: string[]; method: string; url: string; body?: unknown };
function parseCall(argv: string[]): Call {
  const url = argv.find((part) => part.startsWith("http://localhost/")) ?? "";
  const bodyIndex = argv.indexOf("--data-binary");
  const body = bodyIndex >= 0 ? argv[bodyIndex + 1] : undefined;
  return {
    argv,
    method: argv[argv.indexOf("-X") + 1] ?? "GET",
    url: url.slice("http://localhost".length),
    ...(body && !body.startsWith("@") ? { body: JSON.parse(body) as unknown } : {}),
  };
}
const parseCalls = (calls: string[][]) => calls.map(parseCall);
const reply = (body: unknown, status: number) => ({
  exitCode: 0,
  stdout: `${typeof body === "string" ? body : JSON.stringify(body)}\n${status}`,
  stderr: "",
});

const installationId = "a".repeat(64);
const labels = {
  "talos.agent-computer": "true",
  "talos.agent-computer.installation": installationId,
  "talos.agent-computer.org": "org-1",
  "talos.agent-computer.machine": "machine-1",
};
const volume = () => reply({ Name: "talos-computer-machine-1", Labels: labels }, 200);
const container = (state: boolean, image = "image-old") =>
  reply({ Id: "container-id", Image: image, Config: { Labels: labels }, State: { Running: state } }, 200);

describe("Kiri agent computer launcher", () => {
  test("creates and starts one labeled container without putting the enrollment code in its command", async () => {
    const raw: string[][] = [];
    let archiveBytes = "";
    let pulled = false;
    let volumeCreated = false;
    const run = (argv: string[]) => {
      raw.push(argv);
      const call = parseCall(argv);
      if (call.url === "/containers/talos-computer-machine-1/json") return reply({}, 404);
      if (call.url === "/volumes/talos-computer-machine-1") return volumeCreated ? volume() : reply({}, 404);
      if (call.url === "/volumes/create") {
        volumeCreated = true;
        return reply({}, 201);
      }
      if (call.url.startsWith("/images/talos:test/json")) {
        return pulled ? reply({ Id: "image-current" }, 200) : reply({ message: "missing" }, 404);
      }
      if (call.url.startsWith("/images/create")) {
        pulled = true;
        return reply({}, 200);
      }
      if (call.url.startsWith("/containers/create")) return reply({ Id: "container-id" }, 201);
      if (call.url.includes("/archive")) {
        const file = argv.find((part) => part.startsWith("@"))?.slice(1);
        archiveBytes = file ? readFileSync(file, "latin1") : "";
        return reply({}, 200);
      }
      if (call.url.includes("/start")) return reply("", 204);
      return reply({}, 200);
    };
    const launcher = createKiriSandboxLauncher({
      image: "talos:test",
      installationId,
      serverUrl: "http://127.0.0.1:3000",
      root: root(),
      memoryMb: 512,
      cpus: 0.75,
      run,
    });

    await launcher.launch({ orgId: "org-1", machineId: "machine-1", enrollCode: "secret-enroll" });

    const calls = parseCalls(raw);
    const create = calls.find((call) => call.url.startsWith("/containers/create"));
    expect(create).toBeTruthy();
    expect(calls.some((call) => call.url.startsWith("/images/create"))).toBe(true);
    expect(calls.some((call) => call.url === "/containers/container-id/start")).toBe(true);
    const body = create?.body as {
      Labels: Record<string, string>;
      HostConfig: {
        Mounts: { Type: string; Source: string; Target: string; ReadOnly?: boolean }[];
        ExtraHosts?: string[];
        Memory?: number;
        MemorySwap?: number;
        NanoCpus?: number;
      };
      Cmd: string[];
      User?: string;
      Healthcheck?: { Test: string[] };
    };
    expect(decodeURIComponent(create?.url ?? "")).toContain("name=talos-computer-machine-1");
    expect(body.Labels).toEqual(labels);
    expect(calls.find(({ url }) => url === "/volumes/create")?.body).toEqual({
      Name: "talos-computer-machine-1",
      Labels: labels,
    });
    expect(body.HostConfig.ExtraHosts).toEqual(["host.docker.internal:host-gateway"]);
    expect(body.HostConfig.Mounts).toEqual([
      { Type: "volume", Source: "talos-computer-machine-1", Target: "/home/bun" },
    ]);
    expect(body.HostConfig.Memory).toBe(512 * 1024 * 1024);
    expect(body.HostConfig.MemorySwap).toBe(512 * 1024 * 1024);
    expect(body.HostConfig.NanoCpus).toBe(750_000_000);
    expect(JSON.stringify(body)).not.toContain("secret-enroll");
    expect(calls.some((call) => call.url === "/containers/container-id/archive?path=/")).toBe(true);
    expect(archiveBytes.slice(0, 100).replace(/\0.*$/, "")).toBe("home/bun/enroll");
    expect(archiveBytes).toContain("secret-enroll");
    expect(body.User).toBeUndefined();
    expect(body.Healthcheck).toEqual({ Test: ["NONE"] });
    expect(body.Cmd.join(" ")).toContain("http://host.docker.internal:3000");
    expect(body.Cmd[1]).not.toContain("--system");
    expect(body.Cmd[1]).toContain("tools enable $tool");
    // A replacement enrollment code must pair even when the volume still has the revoked pairing's config.
    expect(body.Cmd[1]).toContain("if [ -f /home/bun/enroll ]; then");
    expect(body.Cmd[1]).not.toContain("/home/bun/enroll ] &&");
    expect(body.Cmd[1]).not.toContain("then;");
    expect(body.Cmd[1]).not.toContain("fi;");
  });

  test("applies current memory and CPU limits to a computer created before them", async () => {
    const raw: string[][] = [];
    const run = (argv: string[]) => {
      raw.push(argv);
      const call = parseCall(argv);
      if (call.url.startsWith("/images/talos:test/json")) return reply({}, 200);
      if (call.url === "/containers/talos-computer-machine-1/json") return container(true);
      if (call.url === "/volumes/talos-computer-machine-1") return volume();
      if (call.url.includes("/update")) return reply({ Warnings: [] }, 200);
      return reply("", 204);
    };
    const launcher = createKiriSandboxLauncher({
      image: "talos:test",
      installationId,
      serverUrl: "https://talos.example",
      root: root(),
      memoryMb: 512,
      cpus: 0.75,
      run,
    });

    await launcher.start("org-1", "machine-1");

    const update = parseCalls(raw).find((call) => call.url === "/containers/container-id/update");
    expect(update?.method).toBe("POST");
    expect(update?.body).toEqual({ Memory: 512 * 1024 * 1024, MemorySwap: 512 * 1024 * 1024, NanoCpus: 750_000_000 });
    expect(parseCalls(raw).some((call) => call.url === "/containers/container-id/start")).toBe(true);
  });

  test("replaces only a sleeping container whose image is outdated, keeping its volume", async () => {
    const raw: string[][] = [];
    const run = (argv: string[]) => {
      raw.push(argv);
      const call = parseCall(argv);
      if (call.url.startsWith("/images/talos:test/json")) return reply({ Id: "image-new" }, 200);
      if (call.url === "/volumes/talos-computer-machine-1") return volume();
      if (call.url.startsWith("/containers/create")) return reply({ Id: "container-id" }, 201);
      if (call.url === "/containers/talos-computer-machine-1/json") {
        return container(false);
      }
      return reply("", 204);
    };
    const launcher = createKiriSandboxLauncher({
      image: "talos:test",
      installationId,
      serverUrl: "https://talos.example",
      root: root(),
      memoryMb: 512,
      cpus: 0.75,
      run,
    });

    await launcher.start("org-1", "machine-1");

    const calls = parseCalls(raw);
    expect(calls.map((call) => [call.method, call.url])).toContainEqual([
      "DELETE",
      "/containers/container-id?force=true",
    ]);
    expect(calls.some((call) => call.method === "DELETE" && call.url.startsWith("/volumes/"))).toBe(false);
    expect(calls.filter((call) => call.url.startsWith("/containers/create"))).toHaveLength(1);
    expect(calls.some((call) => call.url === "/containers/container-id/update")).toBe(false);
    expect(calls.some((call) => call.url === "/containers/container-id/start")).toBe(true);
  });

  test("a running outdated computer is left alone until it sleeps", async () => {
    const raw: string[][] = [];
    const run = (argv: string[]) => {
      raw.push(argv);
      const call = parseCall(argv);
      if (call.url.startsWith("/images/talos:test/json")) return reply({ Id: "image-new" }, 200);
      if (call.url === "/volumes/talos-computer-machine-1") return volume();
      if (call.url === "/containers/talos-computer-machine-1/json") {
        return container(true);
      }
      return reply("", 204);
    };
    const launcher = createKiriSandboxLauncher({
      image: "talos:test",
      installationId,
      serverUrl: "https://talos.example",
      root: root(),
      run,
    });

    await launcher.start("org-1", "machine-1");

    const calls = parseCalls(raw);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    expect(calls.some((call) => call.url === "/containers/container-id/start")).toBe(true);
  });

  test("starts, stops and inspects the same named container", async () => {
    const raw: string[][] = [];
    let created = false;
    const run = (argv: string[]) => {
      raw.push(argv);
      const call = parseCall(argv);
      if (call.url.startsWith("/images/talos:test/json")) return reply({}, 200);
      if (call.url === "/volumes/talos-computer-machine-1") return volume();
      if (call.url.startsWith("/containers/create")) {
        created = true;
        return reply({ Id: "container-id" }, 201);
      }
      if (call.url.endsWith("/json")) return created ? container(true) : reply({}, 404);
      return reply("", 204);
    };
    const launcher = createKiriSandboxLauncher({
      image: "talos:test",
      installationId,
      serverUrl: "https://talos.example",
      root: root(),
      run,
    });

    await launcher.start("org-1", "machine-1");
    expect(await launcher.running("org-1", "machine-1")).toBe(true);
    await launcher.stop("org-1", "machine-1");

    const calls = parseCalls(raw);
    expect(calls.some((call) => decodeURIComponent(call.url).includes("name=talos-computer-machine-1"))).toBe(true);
    expect(calls.some((call) => call.url === "/containers/container-id/start")).toBe(true);
    expect(calls.some((call) => call.url === "/containers/talos-computer-machine-1/json")).toBe(true);
    expect(calls.some((call) => call.url === "/containers/container-id/stop?t=2")).toBe(true);
  });

  test("purges the container, its volume and its enrollment state", async () => {
    const raw: string[][] = [];
    const run = (argv: string[]) => {
      raw.push(argv);
      const call = parseCall(argv);
      if (call.method === "GET" && call.url.endsWith("/json")) return container(true);
      if (call.method === "GET" && call.url.startsWith("/volumes/")) return volume();
      return reply("", 204);
    };
    const state = root();
    const machineState = path.join(state, "machine-1");
    mkdirSync(machineState, { recursive: true });
    const launcher = createKiriSandboxLauncher({
      image: "talos:test",
      installationId,
      serverUrl: "https://talos.example",
      root: state,
      run,
    });

    await launcher.purge?.("org-1", "machine-1");

    const calls = parseCalls(raw);
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", "/containers/talos-computer-machine-1/json"],
      ["GET", "/volumes/talos-computer-machine-1"],
      ["DELETE", "/containers/container-id?force=true"],
      ["DELETE", "/volumes/talos-computer-machine-1"],
    ]);
    expect(existsSync(machineState)).toBe(false);
  });

  test("translates only loopback server URLs to the host gateway", () => {
    expect(containerServerUrl("http://127.0.0.1:3000")).toEqual({
      url: "http://host.docker.internal:3000",
      hostGateway: true,
    });
    expect(containerServerUrl("https://talos.example")).toEqual({ url: "https://talos.example", hostGateway: false });
  });
});
