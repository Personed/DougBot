import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CLEANING_VERSION, contentDigest, IMAGE_RULES } from "../packages/engine/scripts/doug-team-image";
import { sealHouseBundle } from "../packages/engine/src/doug-team/sealed-bundle";
import { TEST_DOUG_TEAM_TEXTS } from "../packages/engine/test/doug-team-texts";

const root = resolve(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "talos-publish-"));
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

// A stand-in for docker that records every call. The state's files say what buildx answers: `builder` (it exists),
// `platforms` (what it can build) and `published` (the platforms under the pushed tag).
const stubDocker = `#!/usr/bin/env bash
set -euo pipefail
state=$STUB_STATE
printf '%s\\n' "docker $*" >>"$state/calls"
case "$*" in
"run --rm -i --network none -v "*) exec bun "$STUB_ROOT/packages/engine/scripts/doug-team-image.ts" --check ;;
"buildx build "*) git get-tar-commit-id <.source-offer/commit.tar >"$state/exported" ;;
"buildx inspect --bootstrap "*) echo "Name: $3"; echo "Platforms: $(cat "$state/platforms")" ;;
"buildx inspect "*) [[ -f $state/builder ]] ;;
"buildx create "*) touch "$state/builder" ;;
"buildx imagetools inspect "*)
  echo "Name: $4"
  while read -r p; do echo "  Platform:    $p"; done <"$state/published" ;;
esac
`;

// The texts as the cleaning makes them, from the tests' stand-ins: never the real ones.
const standIns = {
  agents: TEST_DOUG_TEAM_TEXTS.agents,
  skills: Object.fromEntries(
    Object.entries(TEST_DOUG_TEAM_TEXTS.skills).filter(([slug]) => !IMAGE_RULES.withheld.includes(slug)),
  ),
};
const cleaned = JSON.stringify({
  ...standIns,
  cleaned: { version: CLEANING_VERSION, sha256: contentDigest(standIns) },
});
const check = "docker run --rm -i --network none -v ";

let runs = 0;
function machine(opts: {
  builder?: boolean;
  platforms: string;
  published?: string[];
  texts?: string | null;
  sealed?: Uint8Array | Buffer;
}) {
  runs += 1;
  const repo = join(dir, `repo-${runs}`);
  const state = join(dir, `state-${runs}`);
  const bin = join(dir, `bin-${runs}`);
  mkdirSync(join(repo, "deploy"), { recursive: true });
  mkdirSync(state);
  mkdirSync(bin);
  copyFileSync(join(root, "deploy/publish-image.sh"), join(repo, "deploy/publish-image.sh"));
  git(repo, "init", "--quiet");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "first");
  const commit = git(repo, "rev-parse", "HEAD");
  const builtAt = git(repo, "log", "-1", "--format=%cI");
  if (opts.sealed !== undefined) {
    mkdirSync(join(repo, ".doug-texts"));
    writeFileSync(join(repo, ".doug-texts/texts.enc"), opts.sealed);
  } else if (opts.texts !== null) {
    mkdirSync(join(repo, ".doug-texts"));
    writeFileSync(join(repo, ".doug-texts/texts.json"), opts.texts ?? cleaned);
  }
  writeFileSync(join(bin, "docker"), stubDocker);
  chmodSync(join(bin, "docker"), 0o755);
  writeFileSync(join(state, "calls"), "");
  writeFileSync(join(state, "platforms"), opts.platforms);
  writeFileSync(join(state, "published"), `${(opts.published ?? []).join("\n")}\n`);
  if (opts.builder) writeFileSync(join(state, "builder"), "");
  return {
    commit,
    builtAt,
    /** The commit of the export the build saw, and whether the export is still there afterwards. */
    exported: () => readFileSync(join(state, "exported"), "utf8").trim(),
    exportLeft: () => existsSync(join(repo, ".source-offer/commit.tar")),
    publish(args: string[] = []) {
      const run = Bun.spawnSync(["bash", join(repo, "deploy/publish-image.sh"), ...args], {
        cwd: dir,
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, STUB_STATE: state, STUB_ROOT: root },
      });
      const calls = readFileSync(join(state, "calls"), "utf8").split("\n").filter(Boolean);
      return { code: run.exitCode, out: `${run.stdout}${run.stderr}`, calls };
    },
  };
}

const amd64WithArm = "linux/amd64, linux/amd64/v2, linux/arm64, linux/386";

describe("deploy/publish-image.sh", () => {
  test("the build gets the commit's export for the source offer, and none stays behind", () => {
    const at = machine({ platforms: amd64WithArm, published: ["linux/amd64", "linux/arm64"] });
    expect(at.publish().code).toBe(0);
    expect(at.exported()).toBe(at.commit);
    expect(at.exportLeft()).toBe(false);
  });

  test("first run: makes its builder, then pushes one tag for amd64 and arm64 with the commit in the image", () => {
    const at = machine({ platforms: amd64WithArm, published: ["linux/amd64", "linux/arm64", "unknown/unknown"] });
    const { code, out, calls } = at.publish();
    expect(out).toContain(
      `Published ghcr.io/talosapp/talos:doug-${at.commit} and :latest for linux/amd64,linux/arm64.`,
    );
    expect(code).toBe(0);
    expect(out).not.toContain("WITHOUT the Doug team");
    expect(calls[0]).toStartWith(check);
    expect(calls[0]).toContain("oven/bun:1.4.4 bun /engine/scripts/doug-team-image.ts --check");
    expect(calls.slice(1)).toEqual([
      "docker buildx inspect talos-multiarch",
      "docker buildx create --name talos-multiarch --driver docker-container",
      "docker buildx inspect --bootstrap talos-multiarch",
      `docker buildx build --builder talos-multiarch --platform linux/amd64,linux/arm64 --build-arg DOUG_COMMIT=${at.commit} --build-arg DOUG_BUILT_AT=${at.builtAt} --tag ghcr.io/talosapp/talos:doug-${at.commit} --tag ghcr.io/talosapp/talos:latest --output type=image,push=true .`,
      "docker buildx imagetools inspect ghcr.io/talosapp/talos:latest",
    ]);
  });

  test("a builder that exists is reused; a platform marked with * still counts", () => {
    const at = machine({
      builder: true,
      platforms: "linux/amd64*, linux/arm64*",
      published: ["linux/amd64", "linux/arm64/v8"],
    });
    const { code, calls } = at.publish();
    expect(code).toBe(0);
    expect(calls.some((c) => c.startsWith("docker buildx create"))).toBe(false);
  });

  test("without the emulation for arm64 it stops before building and says how to install it", () => {
    const at = machine({ builder: true, platforms: "linux/amd64, linux/amd64/v2, linux/386" });
    const { code, out, calls } = at.publish();
    expect(code).toBe(1);
    expect(out).toContain("This machine can't build linux/arm64");
    expect(out).toContain("apt-get install -y qemu-user-static binfmt-support");
    expect(calls.some((c) => c.startsWith("docker buildx build"))).toBe(false);
  });

  test("a push whose tag lacks a platform fails", () => {
    const at = machine({ builder: true, platforms: amd64WithArm, published: ["linux/amd64", "unknown/unknown"] });
    const { code, out } = at.publish();
    expect(code).toBe(1);
    expect(out).toContain("ghcr.io/talosapp/talos:latest was published without linux/arm64.");
  });

  test("--dry-run builds every platform and pushes nothing", () => {
    const at = machine({ builder: true, platforms: amd64WithArm });
    const { code, out, calls } = at.publish(["--dry-run"]);
    expect(code).toBe(0);
    expect(out).toContain("dry run: nothing pushed");
    expect(calls.find((c) => c.startsWith("docker buildx build"))).toContain("--output type=image,push=false .");
    expect(calls.some((c) => c.includes("imagetools"))).toBe(false);
  });

  /** Published all the same, with the warning at the start and at the end. */
  function publishedWithout(texts: string | null, why: string, sealed?: Uint8Array | Buffer) {
    const at = machine({
      builder: true,
      platforms: amd64WithArm,
      published: ["linux/amd64", "linux/arm64"],
      texts,
      sealed,
    });
    const { code, out, calls } = at.publish();
    expect(code).toBe(0);
    expect(out.split("WARNING: this image goes WITHOUT the Doug team:").length - 1).toBe(2);
    expect(out).toContain(why);
    expect(out.trim().split("\n").at(-1)).toContain("WITHOUT the Doug team");
    expect(calls.find((c) => c.startsWith("docker buildx build"))).toContain("--output type=image,push=true .");
    return calls;
  }

  test("without the texts it publishes without the team, and says so", () => {
    const calls = publishedWithout(null, ".doug-texts/texts.enc or .doug-texts/texts.json");
    expect(calls.some((c) => c.startsWith(check))).toBe(false);
  });

  test("the original, which the cleaning never marked, publishes without the team", () => {
    publishedWithout(JSON.stringify(TEST_DOUG_TEAM_TEXTS), "the original is never published");
    publishedWithout(JSON.stringify(standIns), "the original is never published");
  });

  test("a broken file publishes without the team", () => {
    publishedWithout("{ broken", "was not accepted (refused: the file is not JSON)");
  });

  test("a sealed bundle publishes with the team and no warning", () => {
    const sealed = sealHouseBundle(TEST_DOUG_TEAM_TEXTS, "a".repeat(64));
    const at = machine({
      builder: true,
      platforms: amd64WithArm,
      published: ["linux/amd64", "linux/arm64"],
      texts: null,
      sealed,
    });
    const { code, out, calls } = at.publish();
    expect(code).toBe(0);
    expect(out).not.toContain("WITHOUT the Doug team");
    expect(calls[0]).toStartWith(check);
  });

  test("a corrupt sealed file publishes without the team", () => {
    publishedWithout(null, ".doug-texts/texts.enc was not accepted", Buffer.from("not-sealed"));
  });

  test("the check runs on the Bun the Dockerfile builds with", () => {
    const script = readFileSync(join(root, "deploy/publish-image.sh"), "utf8");
    const bun = /oven\/bun:[\d.]+/.exec(readFileSync(join(root, "Dockerfile"), "utf8"))?.[0] as string;
    expect(script).toContain(`${bun} \\\n`);
  });

  test("anything else is refused", () => {
    const { code, out } = machine({ platforms: amd64WithArm }).publish(["--force"]);
    expect(code).toBe(2);
    expect(out).toContain("usage: deploy/publish-image.sh [--dry-run]");
  });
});

// The Dockerfile's half of it: Bun runs only on the building machine's platform, so the other platform's image never
// needs Bun under QEMU (an amd64 Bun crashes there on boot, and builds under it are fragile).
describe("Dockerfile for every platform", () => {
  const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8");
  const [build = "", image = ""] = dockerfile.split(/^FROM oven\/bun:[\d.]+\n/m);

  test("the build stage runs on the builder's platform and installs the packages for the image's", () => {
    expect(build).toMatch(/^FROM --platform=\$BUILDPLATFORM oven\/bun:[\d.]+ AS build$/m);
    expect(build).toContain("ARG TARGETARCH");
    expect(build).toContain('bun install --frozen-lockfile --ignore-scripts --os=linux --cpu="$(');
  });

  test("the image's stage copies the build and runs no Bun while building", () => {
    expect(image).toContain("COPY --from=build /app /app");
    const runs = image.match(/^RUN .*$/gm) ?? [];
    expect(runs.length).toBeGreaterThan(0);
    // The bun user (`-o bun`) is fine; the bun program as a command isn't.
    for (const run of runs) expect(run).not.toMatch(/(^RUN|&&|;|\|)\s*bunx?\s/);
  });
});
