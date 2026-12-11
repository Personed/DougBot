import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const template = readFileSync(resolve(root, "vertracloud.template.yaml"), "utf8");
const serviceNames = [...template.matchAll(/^ {2}([a-z0-9-]+):\n {4}source:/gm)].map(([, name]) => name);

function gitFiles(args: string[]): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (!listed.success) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  return new TextDecoder().decode(listed.stdout).split("\0").filter(Boolean);
}

describe("Vertra unified-service template", () => {
  test("keeps /app/data writable by uid 1000 in the Docker runtime", () => {
    const dockerfile = readFileSync(resolve(root, "Dockerfile"), "utf8");
    const dataDir = dockerfile.indexOf("RUN install -d -o bun -g bun /app/data /app/data/files");
    const user = dockerfile.indexOf("USER bun");
    expect(dataDir).toBeGreaterThanOrEqual(0);
    expect(user).toBeGreaterThan(dataDir);
    expect(dockerfile).toContain('VOLUME ["/app/data"]');
  });

  test("is one Bun service with the embedded gateway sharing /app/data over loopback", () => {
    expect(serviceNames).toEqual(["talos"]);
    expect(template).toContain("source: { type: code, path: . }");
    expect(template).toContain("language: bun");
    expect(template).toContain("web: required");
    for (const line of [
      "DATABASE_URL: sqlite:////app/data/talos.db",
      "FILES_DIR: /app/data/files",
      "WHATSAPP_GATEWAY_URL: http://127.0.0.1:8080",
      "WHATSAPP_HOOK_URL: http://127.0.0.1:80",
      "WHATSAPP_GATEWAY_EXECUTABLE: /app/whatsmeow-gateway",
      "WHATSAPP_GATEWAY_DATA_DIR: /app/data",
      'WHATSAPP_GATEWAY_KEY: "{{secrets.whatsapp_gateway_key}}"',
    ]) {
      expect(template).toContain(line);
    }
    expect(template).toContain("secrets: [talos_secret, whatsapp_gateway_key]");
  });

  test("leaves Vertra-owned runtime variables to the platform and binds only the published service", () => {
    const env = template.split("    env:\n")[1]?.split("\n    healthcheck:")[0] ?? "";
    expect(env).not.toMatch(/^ {6}(PORT|HOST|NODE_ENV|HOME|USER|PATH):/m);
    expect(template).toContain("start: PORT=80 ./talos-server");
    expect(template).toContain("build: sh scripts/vertra-build.sh");
  });

  test("builds the gateway where the service starts it and verifies the fallback Go toolchain", () => {
    const build = readFileSync(resolve(root, "scripts/vertra-build.sh"), "utf8");
    expect(build).toContain("gateway_out=$" + "{2:-/app/whatsmeow-gateway}");
    expect(build).toContain("go_version=1.27.5");
    expect(build).toContain("sha256sum -c -");
    expect(build).toContain("CGO_ENABLED=0");
  });

  test("keeps deploy/vertra generation wired to main without force-pushing the artifact", () => {
    const workflow = readFileSync(resolve(root, ".github/workflows/vertra-deploy.yml"), "utf8");
    expect(workflow).toContain("branches: [main]");
    expect(workflow).toContain("scripts/sync-vertra-deploy-branch.sh deploy/vertra origin");
    expect(workflow).toContain("contents: write");
    expect(workflow).toContain("cancel-in-progress: false");

    const sync = readFileSync(resolve(root, "scripts/sync-vertra-deploy-branch.sh"), "utf8");
    expect(sync).toContain("--exclude-from=.vertraignore");
    expect(sync).toContain("95000000");
    expect(sync).not.toContain("push --force");
    expect(sync).not.toContain("--force-with-lease");
  });

  test("keeps the uncompressed code-service archive inside the conservative deploy budget", () => {
    expect(existsSync(resolve(root, ".vertraignore"))).toBe(true);
    const tracked = gitFiles([]);
    const ignored = new Set(gitFiles(["-c", "-i", "--exclude-from=.vertraignore"]));
    for (const path of [
      "apps/desktop/package.json",
      "apps/extension/package.json",
      "apps/mobile/package.json",
      "apps/server/test/harness.ts",
      "packages/db/migrations/0000_init.sql",
      "packages/i18n/src/locales/es.source.json",
    ]) {
      expect(ignored.has(path)).toBe(true);
    }

    const included = tracked.filter((path) => !ignored.has(path));
    if (!included.includes(".vertraignore")) included.push(".vertraignore");
    for (const path of [
      "package.json",
      "bun.lock",
      "scripts/vertra-build.sh",
      "gateway/whatsmeow/main.go",
      "apps/server/src/main.ts",
      "apps/web/src/legal/text.ts",
      "docs/legal/terms.en.md",
      "packages/db/migrations-sqlite/0000_sqlite_baseline.sql",
      "packages/i18n/src/locales/es.json",
    ]) {
      expect(included).toContain(path);
    }

    const bytes = included.reduce((total, path) => total + statSync(resolve(root, path)).size, 0);
    expect(bytes).toBeLessThan(95_000_000);
  });
});
