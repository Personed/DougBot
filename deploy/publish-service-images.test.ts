import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "dougbot-services-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const identity = {
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, ...identity } });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

// A stand-in for docker that records every call; a build of the folder named in `fails` fails.
const stubDocker = `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "docker $*" >>"$STUB_STATE/calls"
case "$*" in
"buildx inspect "*) [[ -f $STUB_STATE/builder ]] ;;
"buildx create "*) touch "$STUB_STATE/builder" ;;
"buildx build "*) [[ " $* " != *" deploy/$(cat "$STUB_STATE/fails") "* ]] ;;
esac
`;

let runs = 0;
function machine(fails = "") {
  runs += 1;
  const repo = join(dir, `repo-${runs}`);
  const state = join(dir, `state-${runs}`);
  const bin = join(dir, `bin-${runs}`);
  mkdirSync(join(repo, "deploy"), { recursive: true });
  mkdirSync(state);
  mkdirSync(bin);
  for (const script of ["publish-service-images.sh", "publish-meeting-images.sh"]) {
    copyFileSync(join(root, "deploy", script), join(repo, "deploy", script));
  }
  git(repo, "init", "--quiet");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "first");
  const commit = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(bin, "docker"), stubDocker);
  chmodSync(join(bin, "docker"), 0o755);
  writeFileSync(join(state, "calls"), "");
  writeFileSync(join(state, "fails"), fails || "none");
  const run = (script: string, args: string[] = []) => {
    const done = Bun.spawnSync(["bash", join(repo, "deploy", script), ...args], {
      cwd: dir,
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, STUB_STATE: state },
    });
    const calls = readFileSync(join(state, "calls"), "utf8").split("\n").filter(Boolean);
    const builds = calls.filter((call) => call.startsWith("docker buildx build "));
    return { code: done.exitCode, out: `${done.stdout}${done.stderr}`, calls, builds };
  };
  return { commit, run };
}

describe("deploy/publish-service-images.sh", () => {
  test("with no names it publishes backup, the meeting bot's two and the WhatsApp gateway as DougBot's, for both platforms", () => {
    const m = machine();
    const { code, builds, out } = m.run("publish-service-images.sh");
    expect(code).toBe(0);
    expect(builds.map((call) => call.split(" ").at(-1))).toEqual([
      "deploy/backup",
      "deploy/meeting-egress",
      "deploy/meeting-bot",
      ".",
    ]);
    expect(builds[3]).toContain("-f gateway/whatsmeow/Dockerfile");
    for (const [name, call] of [
      ["backup", builds[0]],
      ["whatsapp", builds[3]],
    ] as const) {
      expect(call).toContain("--platform linux/amd64,linux/arm64");
      expect(call).toContain(`-t ghcr.io/dougbotapp/${name}:doug-${m.commit} -t ghcr.io/dougbotapp/${name}:latest`);
      expect(call).toContain(`--label org.opencontainers.image.revision=${m.commit}`);
      expect(call).toContain("--output type=image,push=true");
      expect(out).toContain(`published ghcr.io/dougbotapp/${name}:doug-${m.commit}`);
    }
    expect(out).not.toContain("agentes-chat");
  });

  test("names pick the images, and --dry-run pushes none", () => {
    const { code, builds } = machine().run("publish-service-images.sh", ["--dry-run", "backup"]);
    expect(code).toBe(0);
    expect(builds).toHaveLength(1);
    expect(builds[0]).toEndWith("deploy/backup");
    expect(builds[0]).toContain("push=false");
  });

  test("one that fails keeps the others going, and the run fails naming it", () => {
    const { code, builds, out } = machine("backup").run("publish-service-images.sh");
    expect(builds).toHaveLength(4);
    expect(code).toBe(1);
    expect(out).toContain("not published: backup");
  });

  test("anything else is refused before building", () => {
    const { code, calls } = machine().run("publish-service-images.sh", ["agentes"]);
    expect(code).toBe(2);
    expect(calls).toEqual([]);
  });

  test("the meeting bot's older name publishes its two", () => {
    const { code, builds } = machine().run("publish-meeting-images.sh", ["--dry-run"]);
    expect(code).toBe(0);
    expect(builds.map((call) => call.split(" ").at(-1))).toEqual(["deploy/meeting-egress", "deploy/meeting-bot"]);
  });
});
