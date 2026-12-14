import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

function runGit(args: string[], cwd: string): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", timeout: 60_000 });
}

test("sync-vertra-deploy-branch publishes only the lean archive tree and is idempotent", () => {
  const temp = mkdtempSync(join(tmpdir(), "vertra-deploy-branch-test-"));
  try {
    const bare = join(temp, "remote.git");
    runGit(["init", "--bare", bare], temp);
    const script = resolve(root, "scripts/sync-vertra-deploy-branch.sh");
    const prebuiltUrl =
      "https://github.com/Personed/TALOS/releases/download/vertra-latest/talos-vertra-prebuilt-testsha-linux-x64.tar.gz";
    const runSync = () =>
      execFileSync(script, ["deploy/vertra-test", bare], {
        cwd: root,
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, TALOS_PREBUILT_URL: prebuiltUrl },
      });

    expect(runSync()).toContain("deploy/vertra-test synced from");
    expect(runSync()).toContain("deploy/vertra-test already matches");

    const firstLine = runGit(
      ["--git-dir", bare, "rev-list", "--parents", "-n", "1", "deploy/vertra-test"],
      temp,
    ).trim();
    expect(firstLine.split(/\s+/)).toHaveLength(1);

    const clone = join(temp, "artifact-clone");
    runGit(["clone", "--branch", "deploy/vertra-test", bare, clone], temp);
    writeFileSync(join(clone, "artifact-marker.txt"), "external");
    runGit(["-C", clone, "add", "artifact-marker.txt"], temp);
    runGit(
      [
        "-C",
        clone,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-q",
        "-m",
        "external artifact change",
      ],
      temp,
    );
    runGit(["-C", clone, "push", "-q", "origin", "HEAD:deploy/vertra-test"], temp);
    expect(runSync()).toContain("deploy/vertra-test synced from");

    expect(Number(runGit(["--git-dir", bare, "rev-list", "--count", "deploy/vertra-test"], temp).trim())).toBe(3);
    const finalLine = runGit(
      ["--git-dir", bare, "rev-list", "--parents", "-n", "1", "deploy/vertra-test"],
      temp,
    ).trim();
    expect(finalLine.split(/\s+/)).toHaveLength(2);

    const generatedTemplate = runGit(["--git-dir", bare, "show", "deploy/vertra-test:vertracloud.template.yaml"], temp);
    expect(generatedTemplate).toContain(`TALOS_PREBUILT_URL: ${prebuiltUrl}`);
    expect(generatedTemplate).toContain("build: sh scripts/vertra-build-prebuilt.sh");
    const generatedWrapper = runGit(
      ["--git-dir", bare, "show", "deploy/vertra-test:scripts/vertra-build-prebuilt.sh"],
      temp,
    );
    expect(generatedWrapper).toContain(`TALOS_PREBUILT_URL='${prebuiltUrl}'`);

    const listing = runGit(["--git-dir", bare, "ls-tree", "-r", "--name-only", "deploy/vertra-test"], temp);
    const files = new Set(listing.split("\n").filter(Boolean));
    expect(files.size).toBeGreaterThan(4000);
    expect(files.has("artifact-marker.txt")).toBe(false);
    for (const required of [
      "package.json",
      "bun.lock",
      "vertracloud.template.yaml",
      "scripts/vertra-build.sh",
      "gateway/whatsmeow/main.go",
      "apps/server/src/main.ts",
      "docs/legal/terms.en.md",
    ]) {
      expect(files.has(required)).toBe(true);
    }
    for (const excluded of [
      ".github/workflows/ci.yml",
      "apps/mobile/package.json",
      "apps/desktop/package.json",
      "apps/extension/package.json",
      "apps/server/test/harness.ts",
      "packages/db/migrations/0000_init.sql",
    ]) {
      expect(files.has(excluded)).toBe(false);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 120_000);
