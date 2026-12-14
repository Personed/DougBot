import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { embeddedWhatsmeowEnv, startEmbeddedWhatsmeowGateway } from "../src/embedded-whatsmeow";

const dirs: string[] = [];
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "talos-embedded-whatsmeow-"));
  dirs.push(dir);
  return dir;
}

function config(dir: string, port: number) {
  return {
    AGENTES_SECRET: "test-master-secret-that-is-long-enough-000",
    WHATSAPP_GATEWAY_EXECUTABLE: join(dir, "fake-gateway"),
    WHATSAPP_GATEWAY_DATA_DIR: join(dir, "data"),
    WHATSAPP_GATEWAY_KEY: "gateway-test-key",
    WHATSAPP_GATEWAY_URL: `http://127.0.0.1:${port}`,
  };
}

function fakeGateway(dir: string) {
  const file = join(dir, "fake-gateway");
  const server = join(dir, "fake-gateway.js");
  writeFileSync(
    server,
    `const [host, port] = (process.env.LISTEN_ADDR || "").split(":");
Bun.serve({ hostname: host, port: Number(port), fetch(req) {
  return new URL(req.url).pathname === "/health" ? new Response(String(process.pid)) : new Response("no", { status: 404 });
} });
`,
  );
  writeFileSync(file, `#!/bin/sh\nexec ${process.execPath} ${server}\n`);
  chmodSync(file, 0o755);
}

describe("embedded whatsmeow gateway", () => {
  test("gets only its own loopback environment on the shared data directory", () => {
    const dir = tempDir();
    const env = embeddedWhatsmeowEnv(config(dir, 18081));
    expect(env).toMatchObject({
      DATA_DIR: join(dir, "data"),
      WHATSAPP_DB: join(dir, "data", "whatsapp.db"),
      WHATSAPP_MEDIA_ROOT: join(dir, "data", "files"),
      WHATSAPP_GATEWAY_KEY: "gateway-test-key",
      WHATSAPP_STORE_KEY: expect.stringMatching(/^[0-9a-f]{64}$/),
      LISTEN_ADDR: "127.0.0.1:18081",
      GOGC: "20",
      GOMEMLIMIT: "180MiB",
    });
    expect(env.TALOS_SECRET).toBeUndefined();
    expect(env.AGENTES_SECRET).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.WHATSAPP_STORE_KEY).not.toBe("test-master-secret-that-is-long-enough-000");
  });

  test("starts a configured binary, answers health and stops it with the server", async () => {
    const dir = tempDir();
    fakeGateway(dir);
    const cfg = config(dir, 18082);
    const log = { info: () => undefined, warn: () => undefined };
    const gateway = await startEmbeddedWhatsmeowGateway(cfg, log);
    expect(gateway).not.toBeNull();
    closers.push(() => gateway?.close() ?? Promise.resolve());

    const res = await fetch("http://127.0.0.1:18082/health");
    expect(res.status).toBe(200);
    await res.body?.cancel();

    await gateway?.close();
    const closed = await fetch("http://127.0.0.1:18082/health").catch(() => null);
    expect(closed).toBeNull();
  });

  test("restarts the child after a crash", async () => {
    const dir = tempDir();
    fakeGateway(dir);
    const cfg = config(dir, 18083);
    const log = { info: () => undefined, warn: () => undefined };
    const gateway = await startEmbeddedWhatsmeowGateway(cfg, log);
    expect(gateway).not.toBeNull();
    closers.push(() => gateway?.close() ?? Promise.resolve());

    const pidOf = async () => {
      const res = await fetch("http://127.0.0.1:18083/health");
      return Number(await res.text());
    };
    const first = await pidOf();
    expect(first).toBeGreaterThan(0);
    process.kill(first, "SIGKILL");

    let second = 0;
    for (let i = 0; i < 50; i += 1) {
      await Bun.sleep(100);
      second = await pidOf().catch(() => 0);
      if (second > 0 && second !== first) break;
    }
    expect(second).toBeGreaterThan(0);
    expect(second).not.toBe(first);

    process.kill(second, "SIGKILL");
    let third = 0;
    for (let i = 0; i < 50; i += 1) {
      await Bun.sleep(100);
      third = await pidOf().catch(() => 0);
      if (third > 0 && third !== second) break;
    }
    expect(third).toBeGreaterThan(0);
    expect(third).not.toBe(second);
  });

  test("background startup does not hold the server while the child is not healthy yet", async () => {
    const dir = tempDir();
    const file = join(dir, "fake-gateway");
    writeFileSync(file, "#!/bin/sh\nsleep 30\n");
    chmodSync(file, 0o755);
    const log = { info: () => undefined, warn: () => undefined };
    const began = Date.now();
    const gateway = await startEmbeddedWhatsmeowGateway(config(dir, 18084), log, { waitForHealth: false });
    expect(Date.now() - began).toBeLessThan(1_000);
    expect(gateway).not.toBeNull();
    closers.push(() => gateway?.close() ?? Promise.resolve());
    await gateway?.close();
  });

  test("refuses a non-loopback or privileged embedded gateway address", () => {
    const dir = tempDir();
    expect(() => embeddedWhatsmeowEnv({ ...config(dir, 8080), WHATSAPP_GATEWAY_URL: "http://0.0.0.0:8080" })).toThrow(
      /127\.0\.0\.1/,
    );
    expect(() => embeddedWhatsmeowEnv({ ...config(dir, 8080), WHATSAPP_GATEWAY_URL: "http://127.0.0.1:80" })).toThrow(
      /high loopback port/,
    );
  });
});
