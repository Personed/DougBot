import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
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

const root = resolve(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "agentes-deploy-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** An executable stand-in on a PATH of its own. */
function stub(bin: string, name: string, script: string) {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, name), script);
  chmodSync(join(bin, name), 0o755);
}

describe("desktop release from production", () => {
  const bin = join(dir, "release-bin");
  const commit = "1a2b3c4".padEnd(40, "f");
  beforeAll(() => {
    stub(bin, "curl", `#!/bin/bash\nprintf '{"status":"%s","version":"2026.12.14-%s"}' "$STATUS" "$SHORT"\n`);
    stub(
      bin,
      "git",
      `#!/bin/bash
echo "git $*" >> "$CALLS"
case "$*" in
  *'rev-parse --verify refs/official/main') echo '${commit}' ;;
  *'rev-list -n 1 refs/official/tags/talos-desktop-v0.8.40') echo 'old' ;;
  *'merge-base --is-ancestor'*) exit 1 ;;
  *'diff --quiet'*) exit "$CHANGED" ;;
  *'rev-list --count'*) echo 1 ;;
  *'init -q --bare'*|*'fetch -q --no-tags'*|*'grep -q expected_sha:'*|*'log -1'*) exit 0 ;;
  *) exit 2 ;;
esac`,
    );
    stub(
      bin,
      "gh",
      `#!/bin/bash
echo "gh $*" >> "$CALLS"
case "$*" in
  'release list '*) echo '[{"tagName":"talos-desktop-v0.8.19"},{"tagName":"talos-desktop-v0.8.99","isDraft":true},{"tagName":"talos-desktop-v0.8.98","isPrerelease":true},{"tagName":"talos-desktop-v0.8.40","publishedAt":"2026-01-01T00:00:00Z"}]' ;;
  'run list '*) echo "$ACTIVE" ;;
  'workflow run '*) exit 0 ;;
  *) exit 2 ;;
esac`,
    );
  });
  function run(env: Record<string, string> = {}) {
    const state = mkdtempSync(join(dir, "release-"));
    const calls = join(state, "calls");
    writeFileSync(calls, "");
    const result = Bun.spawnSync(["bash", join(root, "deploy/desktop/auto-release.sh")], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        STATE_DIR: state,
        CALLS: calls,
        BUILD_REPO: "obsolete/builds",
        STATUS: "ok",
        SHORT: commit.slice(0, 7),
        ACTIVE: "0",
        CHANGED: "1",
        MIN_HOURS: "0",
        ...env,
      },
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString() + result.stdout.toString());
    const log = readFileSync(calls, "utf8");
    expect(log).not.toContain("obsolete/builds");
    expect(log).not.toContain(" push ");
    return log;
  }
  test("pins the deployed commit in one official dispatch, ignoring archived, draft and preview builds", () => {
    expect(run()).toContain(
      `gh workflow run desktop.yml -R TALOSAPP/talos --ref main -f release=auto -f platforms=all -f expected_sha=${commit}`,
    );
  });
  test("does not start while unhealthy, behind main, unchanged, already running or in dry-run mode", () => {
    for (const env of [
      { STATUS: "waiting" },
      { SHORT: "badcafe" },
      { CHANGED: "0" },
      { ACTIVE: "1" },
      { DRY_RUN: "1" },
    ]) {
      expect(run(env)).not.toContain("workflow run");
    }
  });
});

test("Windows signing accepts only the installers and feed checked by the Windows build", () => {
  type Job = { steps: { id?: string; run?: string; env?: { MANIFEST?: string } }[]; needs: string[] };
  const { jobs } = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/desktop.yml"), "utf8")) as {
    jobs: Record<string, Job>;
  };
  const pack = jobs.windows.steps.find((step) => step.id === "package")?.run;
  const verify = jobs["windows-sign"].steps.find((step) => step.env?.MANIFEST)?.run;
  if (!pack || !verify) throw new Error("missing Windows packaging or verification step");
  for (const job of ["windows-bridge", "publish"]) expect(jobs[job].needs).toContain("windows-sign");

  const cwd = mkdtempSync(join(dir, "windows-sign-"));
  const version = "9.9.9";
  const release = join(cwd, "apps/desktop/release");
  const checker = "apps/desktop/scripts/check-feed.ts";
  mkdirSync(release, { recursive: true });
  mkdirSync(join(cwd, "apps/desktop/scripts"), { recursive: true });
  copyFileSync(join(root, checker), join(cwd, checker));
  const files = ["x64", "arm64"].map((arch) => {
    const url = `TALOS_${version}_${arch}-setup.exe`;
    writeFileSync(join(release, url), arch);
    writeFileSync(join(release, `${url}.blockmap`), "map");
    return { url, sha512: createHash("sha512").update(arch).digest("base64"), size: arch.length };
  });
  const feed = JSON.stringify({ version, files });
  writeFileSync(join(release, "latest.yml"), feed);
  const output = join(cwd, "output");
  const run = (script: string, manifest = "") =>
    Bun.spawnSync(["bash", "-eo", "pipefail", "-c", script], {
      cwd,
      env: { PATH: process.env.PATH, VERSION: version, GITHUB_OUTPUT: output, MANIFEST: manifest },
    }).exitCode;
  expect(run(pack)).toBe(0);
  const manifest = readFileSync(output, "utf8")
    .trim()
    .replace(/^manifest=/, "");
  expect(run(verify, manifest)).toBe(0);
  writeFileSync(join(cwd, "out/latest.yml"), `${feed}\n`);
  expect(run(verify, manifest)).not.toBe(0);
  writeFileSync(join(cwd, "out/latest.yml"), feed);
  for (const { url } of files) {
    const installer = join(cwd, "out", url);
    writeFileSync(installer, "changed");
    expect(run(verify, manifest)).not.toBe(0);
    copyFileSync(join(release, url), installer);
  }
});

describe("desktop bridge fixtures", () => {
  const bin = join(dir, "bridge-bin");
  beforeAll(() => {
    stub(bin, "curl", `#!/bin/bash\nif [[ $SITE == down ]]; then exit 22; fi\nprintf site > "\${!#}"\n`);
    stub(bin, "gh", `#!/bin/bash\n[[ $REPOSITORY == up ]] || exit 1\nprintf "%s" "$*" > "\${!#}"\n`);
  });

  for (const [platform, file] of [
    ["Windows", "TALOS_0.8.19_x64-setup.exe"],
    ["Linux", "TALOS_0.8.19_amd64.AppImage"],
  ] as const) {
    test(`${platform} prefers the site, falls back to the exact release and fails if both are down`, () => {
      const temp = mkdtempSync(join(dir, "bridge fixture "));
      const output = join(temp, "output");
      const installer = join(temp, file);
      const fetchFixture = (site: string, repository: string) => {
        writeFileSync(output, "");
        return Bun.spawnSync(["bash", join(root, "deploy/desktop/bridge-fixture.sh")], {
          env: {
            PATH: `${bin}:${process.env.PATH}`,
            SITE: site,
            REPOSITORY: repository,
            RUNNER_OS: platform,
            RUNNER_TEMP: temp,
            GITHUB_REPOSITORY: "owner/builds",
            GITHUB_OUTPUT: output,
          },
        }).exitCode;
      };
      expect(fetchFixture("up", "down")).toBe(0);
      expect(readFileSync(installer, "utf8")).toBe("site");
      expect(fetchFixture("down", "up")).toBe(0);
      expect(readFileSync(installer, "utf8")).toBe(
        `release download talos-desktop-v0.8.19 --repo owner/builds --pattern ${file} --clobber --output ${installer}`,
      );
      expect(readFileSync(output, "utf8")).toBe(`installer=${installer}\n`);
      expect(fetchFixture("down", "down")).not.toBe(0);
      expect(readFileSync(output, "utf8")).toBe("");
    });
  }
});

// deploy.sh itself, run against git repositories of its own and a stand-in for docker that records every call.
describe("deploy/deploy.sh", () => {
  const origin = join(dir, "origin.git");
  const bin = join(dir, "bin");
  const identity = {
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const commits = { first: "", second: "", third: "" };
  let runs = 0;

  function git(cwd: string, ...args: string[]): string {
    const run = Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, ...identity } });
    if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
    return run.stdout.toString().trim();
  }

  function commit(work: string, notes: string): string {
    writeFileSync(join(work, "notes"), notes);
    git(work, "add", "-A");
    git(work, "commit", "--quiet", "-m", notes);
    return git(work, "rev-parse", "HEAD");
  }

  beforeAll(() => {
    git(dir, "init", "--quiet", "--bare", "--initial-branch=main", origin);
    const work = join(dir, "work");
    git(dir, "clone", "--quiet", origin, work);
    mkdirSync(join(work, "deploy"), { recursive: true });
    copyFileSync(join(root, "deploy/deploy.sh"), join(work, "deploy/deploy.sh"));
    writeFileSync(join(work, ".gitignore"), ".env\n");
    commits.first = commit(work, "first");
    commits.second = commit(work, "second");
    // A later version whose compose file has a service the versions before it don't have.
    writeFileSync(join(work, "services"), "postgres\nagentes\nnewcomer\n");
    commits.third = commit(work, "third");
    git(work, "push", "--quiet", "origin", "HEAD:main");

    // `compose config` answers as for an .env with TALOS_IMAGE=agentes:current and no backup profile, or with the
    // services in the checkout's `services`, else the state's. A file in the state makes the app's health check fail.
    stub(
      bin,
      "docker",
      `#!/usr/bin/env bash
set -euo pipefail
state=$STUB_STATE
printf '%s\\n' "\${TALOS_IMAGE:+TALOS_IMAGE=$TALOS_IMAGE }docker $*" >>"$state/calls"
id_of() { awk -v tag="$1" '$1 == tag { id = $2 } END { if (id == "") exit 1; print id }' "$state/tags"; }
tag() { { grep -v "^$1 " "$state/tags" || true; echo "$1 $2"; } >"$state/tags.new" && mv "$state/tags.new" "$state/tags"; }
case "$*" in
"compose config --images") printf 'pgvector/pgvector:0.8.7-pg18\\nagentes:current\\n' ;;
"compose config --services") cat services 2>/dev/null || cat "$state/services" 2>/dev/null || printf 'postgres\\nagentes\\n' ;;
"image inspect --format "*) id_of "$5" ;;
"run --rm --network none --entrypoint cat agentes:current "*) cat "$state/team" 2>/dev/null ;;
"build "*" -") cat >"$state/dockerfile" && tag agentes:next sha256:versioned ;;
"compose up --detach --remove-orphans --wait "*) [[ ! -f $state/unhealthy ]] ;;
"build "*) { [[ ! -f .source-offer/commit.tar ]] || git get-tar-commit-id <.source-offer/commit.tar >"$state/exported"; } && tag agentes:next sha256:new ;;
"tag "*) tag "$3" "$(id_of "$2" || echo "$2")" ;;
"compose exec -T postgres psql "*)
  left=$(cat "$state/dumping")
  if ((left > 0)); then echo $((left - 1)) >"$state/dumping" && echo 1; fi ;;
esac
`,
    );
    stub(bin, "sleep", `#!/bin/sh\necho "sleep $*" >>"$STUB_STATE/calls"\n`);
  });

  /**
   * A server's checkout at `at` with this .env, where `agentes:current` is the image `sha256:old`, and the next
   * `dumping` looks at the database find a dump running.
   */
  function server(at: string, env: string, dumping = 0) {
    runs += 1;
    const path = join(dir, `server-${runs}`);
    const state = join(dir, `state-${runs}`);
    git(dir, "clone", "--quiet", origin, path);
    git(path, "checkout", "--quiet", "--detach", at);
    writeFileSync(join(path, ".env"), env);
    mkdirSync(state);
    writeFileSync(join(state, "tags"), "agentes:current sha256:old\n");
    writeFileSync(join(state, "calls"), "");
    writeFileSync(join(state, "dumping"), String(dumping));
    return {
      state,
      head: () => git(path, "rev-parse", "HEAD"),
      deploy(args: string[]) {
        const run = Bun.spawnSync(["bash", join(path, "deploy/deploy.sh"), ...args], {
          cwd: dir,
          env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, STUB_STATE: state, ...identity },
        });
        const calls = readFileSync(join(state, "calls"), "utf8").split("\n").filter(Boolean);
        return { code: run.exitCode, out: `${run.stdout}${run.stderr}`, calls };
      },
    };
  }

  const cloud = [
    "TALOS_IMAGE=agentes:current",
    "RUN_MIGRATIONS_ON_BOOT=false",
    "MACHINE_PROVISIONING=external",
    "S3_ENDPOINT=https://account.r2.cloudflarestorage.com",
    'S3_BUCKET="agentes-files"',
    "S3_ACCESS_KEY_ID=key",
    "S3_SECRET_ACCESS_KEY=secret",
  ];

  test("a Cloud server with its files' bucket: built, migrated before the switch, up with a wait past the image's start period", () => {
    const at = server(commits.first, `${cloud.join("\n")}\n`);
    const { code, out, calls } = at.deploy([commits.second]);
    expect({ code, out }).toMatchObject({ code: 0 });
    expect(at.head()).toBe(commits.second);
    // The image is told its commit and gets that commit's own export for the source offer (ADR doug-0125).
    expect(calls.find((call) => call.startsWith("docker build --tag agentes:next "))).toContain(
      `DOUG_COMMIT=${commits.second} `,
    );
    expect(readFileSync(join(at.state, "exported"), "utf8").trim()).toBe(commits.second);
    const steps = [
      "docker build --tag agentes:next --build-arg DOUG_COMMIT=",
      "TALOS_IMAGE=agentes:next docker compose run --rm talos migrate",
      "docker tag agentes:next agentes:current",
      "docker compose up --detach --remove-orphans --wait --wait-timeout ",
    ].map((step) => calls.findIndex((call) => call.startsWith(step)));
    expect(steps.filter((index) => index < 0)).toEqual([]);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    // A version that boots slowly but well is not rolled back: the wait outlasts the health check's start period.
    const wait = Number(/--wait-timeout (\d+)/.exec(calls[steps[3] ?? -1] ?? "")?.[1]);
    const startPeriod = Number(/--start-period=(\d+)s/.exec(readFileSync(join(root, "Dockerfile"), "utf8"))?.[1]);
    expect(startPeriod).toBeGreaterThan(0);
    expect(wait).toBeGreaterThan(startPeriod);
  });

  test("an image that went without the Doug team deploys, and the last lines say why", () => {
    const at = server(commits.first, `${cloud.join("\n")}\n`);
    writeFileSync(join(at.state, "team"), "WARNING: doug team: this image goes WITHOUT the Doug team: no texts\n");
    const { code, out } = at.deploy([commits.second]);
    expect(code).toBe(0);
    expect(out.trim().split("\n").at(-1)).toBe(
      "deploy: WARNING: doug team: this image goes WITHOUT the Doug team: no texts",
    );
  });

  test("a Cloud server without its files' bucket stops before anything is built: files would live on its disk alone", () => {
    for (const lacking of ["S3_BUCKET", "S3_SECRET_ACCESS_KEY"]) {
      const env = cloud.map((line) => (line.replace(/"/g, "").startsWith(`${lacking}=`) ? `${lacking}=` : line));
      const at = server(commits.first, `${env.join("\n")}\n`);
      const { code, out, calls } = at.deploy([commits.second]);
      expect(code).toBe(1);
      expect(out).toContain(`MACHINE_PROVISIONING=external, so files go to the S3_* bucket, and it lacks ${lacking}`);
      expect(out).toContain("Files already on this server's disk are not moved");
      expect(at.head()).toBe(commits.first);
      expect(calls.filter((call) => call.startsWith("docker build") || call.includes(" migrate"))).toEqual([]);
    }
    // A test server that keeps its files on its disk on purpose says so, and deploys without a bucket.
    const test = cloud.filter((line) => !line.startsWith("S3_")).concat("FILES_ON_DISK=accepted");
    expect(server(commits.first, `${test.join("\n")}\n`).deploy([commits.second]).code).toBe(0);
    // A self-hosted server keeps its files where it likes (FILES_DIR or Postgres).
    const selfHosted = server(commits.first, "TALOS_IMAGE=agentes:current\nRUN_MIGRATIONS_ON_BOOT=false\n");
    expect(selfHosted.deploy([commits.second]).code).toBe(0);
  });

  test("a version as the second argument goes into the image as APP_VERSION, through the commit's own script", () => {
    const env = "TALOS_IMAGE=agentes:current\nRUN_MIGRATIONS_ON_BOOT=false\n";
    const at = server(commits.first, env);
    const { code, out, calls } = at.deploy([commits.second, "2026.10.31.4"]);
    expect({ code, out }).toMatchObject({ code: 0 });
    expect(out).toContain("(2026.10.31.4) is live");
    const steps = [
      "docker build --tag agentes:next --build-arg DOUG_COMMIT=",
      "docker build --quiet --tag agentes:next -",
      "TALOS_IMAGE=agentes:next docker compose run --rm talos migrate",
    ].map((step) => calls.findIndex((call) => call.startsWith(step)));
    expect(steps.filter((index) => index < 0)).toEqual([]);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(readFileSync(join(at.state, "dockerfile"), "utf8")).toBe(
      "FROM agentes:next\nENV APP_VERSION=2026.10.31.4\n",
    );

    // Without one, the image is the commit's build alone, as before.
    const plain = server(commits.first, env).deploy([commits.second]);
    expect(plain.code).toBe(0);
    expect(plain.calls.filter((call) => call.endsWith(" -"))).toEqual([]);

    const bad = server(commits.first, env);
    const refused = bad.deploy([commits.second, "1.0; rm -rf /"]);
    expect(refused.code).toBe(2);
    expect(refused.out).toContain("not a version");
    expect(refused.calls).toEqual([]);
  });

  test("a rollback brings up the previous version's own services, never ones only the new compose file has", () => {
    const at = server(commits.second, "TALOS_IMAGE=agentes:current\nRUN_MIGRATIONS_ON_BOOT=false\n");
    writeFileSync(join(at.state, "unhealthy"), "");
    const run = at.deploy([commits.third]);
    expect(run.code).toBe(1);
    expect(at.head()).toBe(commits.second);
    expect(run.calls.filter((call) => call.startsWith("docker compose up --detach --remove-orphans --wait"))).toEqual([
      "docker compose up --detach --remove-orphans --wait --wait-timeout 150 postgres agentes newcomer",
      "docker compose up --detach --remove-orphans --wait --wait-timeout 150 postgres agentes",
    ]);
  });

  test("a dump in progress holds every table: the migration waits for it to end, and one that outlasts the wait stops the deploy", () => {
    const env = "TALOS_IMAGE=agentes:current\nRUN_MIGRATIONS_ON_BOOT=false\n";
    const looks = (calls: string[]) =>
      calls.flatMap((call) =>
        call.startsWith("docker compose exec -T postgres psql") ? ["look"] : call.startsWith("sleep ") ? [call] : [],
      );

    const at = server(commits.first, env, 2);
    const { code, out, calls } = at.deploy([commits.second]);
    expect({ code, out }).toMatchObject({ code: 0 });
    const migrate = calls.findIndex((call) => call.includes(" migrate"));
    expect(looks(calls.slice(0, migrate))).toEqual(["look", "sleep 10", "look", "sleep 10", "look"]);
    expect(looks(calls.slice(migrate))).toEqual([]);

    const stuck = server(commits.first, env, 1000);
    const run = stuck.deploy([commits.second]);
    expect(run.code).toBe(1);
    expect(run.out).toContain("a dump of the database is still running after 5 minutes");
    expect(run.calls.filter((call) => call.includes(" migrate") || call.startsWith("docker tag"))).toEqual([]);
    expect(stuck.head()).toBe(commits.first);
  });
});

// The backup service's schedule, with stand-ins for the clock, the bucket and the wait: the stand-in for `sleep`
// writes down how long the service would wait for its next dump, then stops it.
describe("deploy/backup/backup.sh", () => {
  const bin = join(dir, "backup-bin");
  // Thursday 2026-10-29, 10:20 UTC.
  const now = Date.UTC(2026, 9, 29, 10, 20) / 1000;

  beforeAll(() => {
    copyFileSync(join(root, "deploy/backup/backup.sh"), join(dir, "backup.sh"));
    chmodSync(join(dir, "backup.sh"), 0o755);
    // A dump from a moment ago is in the bucket, so the service goes straight to its schedule.
    stub(
      bin,
      "rclone",
      `#!/bin/sh\necho "$*" >>"$STUB_STATE/rclone"\ncase "$*" in *lsf*) echo agentes-20261029-100000.dump ;; esac\n`,
    );
    stub(bin, "date", `#!/bin/sh\ncase "$*" in *+%s*) echo "${now}" ;; *) exec /bin/date "$@" ;; esac\n`);
    stub(bin, "sleep", `#!/bin/sh\necho "$1" >"$STUB_STATE/sleep"\nkill -TERM "$PPID"\n`);
  });

  function schedule(hours?: string) {
    const state = mkdtempSync(join(dir, "backup-"));
    const run = Bun.spawnSync(["sh", join(dir, "backup.sh")], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        STUB_STATE: state,
        S3_BACKUP_BUCKET: "backups",
        ...(hours === undefined ? {} : { BACKUP_INTERVAL_HOURS: hours }),
      },
      timeout: 10_000,
    });
    return {
      err: run.stderr.toString(),
      maxAge: /--max-age (\S+)/.exec(readFileSync(join(state, "rclone"), "utf8"))?.[1],
      sleep: Number(readFileSync(join(state, "sleep"), "utf8")),
    };
  }

  test("a dump a day at 03:00 UTC by default; BACKUP_INTERVAL_HOURS dumps every that many hours from then", () => {
    // Until tomorrow 03:00; a dump younger than 26 hours at start counts.
    expect(schedule()).toMatchObject({ maxAge: "26h", sleep: 16 * 3600 + 40 * 60 });
    // Until 11:00.
    expect(schedule("1")).toMatchObject({ maxAge: "3h", sleep: 40 * 60 });
    // 03:00, 09:00, 15:00, 21:00: until 15:00.
    expect(schedule("6")).toMatchObject({ maxAge: "8h", sleep: 4 * 3600 + 40 * 60 });
  });

  test("an interval that isn't a whole number of hours says so and keeps a dump a day", () => {
    for (const hours of ["abc", "0", "1.5"]) {
      const run = schedule(hours);
      expect(run.err).toContain(`BACKUP_INTERVAL_HOURS=${hours} is not a whole number of hours`);
      expect(run).toMatchObject({ maxAge: "26h", sleep: 16 * 3600 + 40 * 60 });
    }
  });

  // One dump right away, with stand-ins for sqlite3, age and the bucket: what went up, and under which name.
  function once(recipient?: string, includeWhatsApp = false) {
    const state = mkdtempSync(join(dir, "once-"));
    const own = join(dir, "once-bin");
    stub(own, "sqlite3", `#!/bin/sh\nout=\${2#.backup }\necho plain >"$out"\n`);
    stub(own, "age", `#!/bin/sh\nprintf '%s\n' "$*" >>"$STUB_STATE/age"\n{ echo encrypted; cat; }\n`);
    stub(
      own,
      "rclone",
      `#!/bin/sh\nprintf '%s\\n' "$*" >>"$STUB_STATE/rclone"\ncase "$1" in copyto) cat "$2" >"$STUB_STATE/uploaded" ;; esac\n`,
    );
    writeFileSync(join(state, "talos.db"), "sqlite");
    if (includeWhatsApp) {
      writeFileSync(join(state, "whatsapp.db"), "sqlite");
      mkdirSync(join(state, "whatsapp_sessions", "tenant-a"), { recursive: true });
      writeFileSync(join(state, "whatsapp_sessions", "tenant-a", "session.db"), "session");
    }
    const run = Bun.spawnSync(["sh", join(dir, "backup.sh"), "now"], {
      env: {
        PATH: `${own}:${process.env.PATH}`,
        STUB_STATE: state,
        SQLITE_DB: join(state, "talos.db"),
        ...(includeWhatsApp ? { WHATSAPP_DB: join(state, "whatsapp.db") } : {}),
        S3_BACKUP_BUCKET: "backups",
        ...(recipient === undefined ? {} : { BACKUP_AGE_RECIPIENT: recipient }),
      },
      timeout: 10_000,
    });
    const read = (name: string) => (existsSync(join(state, name)) ? readFileSync(join(state, name), "utf8") : "");
    const calls = read("rclone").split("\n").filter(Boolean);
    return {
      code: run.exitCode,
      out: run.stdout.toString(),
      age: read("age"),
      uploaded: read("uploaded"),
      state,
      copytoAll: calls.filter((call) => call.startsWith("copyto")),
      copyto: calls.find((call) => call.startsWith("copyto")),
      // The retention, which covers both names so a bucket that switches encryption keeps its cleanup.
      retention: calls.find((call) => call.startsWith("delete")),
    };
  }

  test("BACKUP_AGE_RECIPIENT encrypts the dump to that public key and uploads it as .dump.age", () => {
    const run = once("age1test");
    expect({ code: run.code, uploaded: run.uploaded }).toEqual({
      code: 0,
      uploaded: "encrypted\nplain\n",
    });
    expect(run.age.trim()).toBe("--encrypt --recipient age1test");
    expect(run.copyto).toMatch(
      /^copyto \S+\/\.agentes-backup\.\d+\.dump\.age :s3:backups\/agentes-\d{8}-\d{6}\.dump\.age$/,
    );
    expect(run.out).toMatch(/agentes-\d{8}-\d{6}\.dump\.age uploaded/);
    expect(run.retention).toContain("--include agentes-*.dump.age");
  });

  test("BACKUP_AGE_RECIPIENT encrypts the WhatsApp companion as .tar.age", () => {
    const run = once("age1test", true);
    expect(run.code).toBe(0);
    expect(run.copytoAll).toHaveLength(2);
    expect(run.copytoAll[1]).toMatch(/agentes-whatsapp-\d{8}-\d{6}\.tar\.age$/);
    expect(run.age.split("\n").filter(Boolean)).toHaveLength(2);
    expect(run.retention).toContain("--include agentes-whatsapp-*.tar.age");
  });

  test("the WhatsApp database and session directory go up as a companion tar archive", () => {
    const run = once(undefined, true);
    expect(run.code).toBe(0);
    expect(run.copytoAll).toHaveLength(2);
    expect(run.copytoAll[0]).toMatch(/agentes-\d{8}-\d{6}\.dump$/);
    expect(run.copytoAll[1]).toMatch(/agentes-whatsapp-\d{8}-\d{6}\.tar$/);
    const listing = Bun.spawnSync(["tar", "-tf", join(run.state, "uploaded")], { timeout: 10_000 });
    expect(listing.exitCode).toBe(0);
    const files = listing.stdout.toString();
    expect(files).toContain("whatsapp.db");
    expect(files).toContain("whatsapp_sessions/tenant-a/session.db");
    expect(run.retention).toContain("--include agentes-whatsapp-*.tar ");
    expect(run.out).toContain("WhatsApp gateway state");
  });

  test("without BACKUP_AGE_RECIPIENT the dump goes up as SQLite's backup wrote it", () => {
    const run = once();
    expect({ code: run.code, age: run.age, uploaded: run.uploaded }).toEqual({
      code: 0,
      age: "",
      uploaded: "plain\n",
    });
    expect(run.copyto).toMatch(/^copyto \S+\/\.agentes-backup\.\d+\.dump :s3:backups\/agentes-\d{8}-\d{6}\.dump$/);
    expect(run.out).toMatch(/agentes-\d{8}-\d{6}\.dump uploaded/);
    expect(run.retention).toContain("--include agentes-*.dump ");
  });
});
