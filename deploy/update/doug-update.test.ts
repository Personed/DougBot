import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// doug-update.sh against a stand-in for docker: `compose exec agentes sh -c …` runs here with FILES_DIR pointing at a
// folder of the test, the image ids live in files, and every call is recorded (docs/adr/doug-0063-update-from-the-app.md).
const script = resolve(import.meta.dir, "doug-update.sh");
let dir: string;
let files: string;
let state: string;

const DOCKER = `#!/bin/sh
S="$STATE"
echo "$*" >> "$S/calls"
if [ "$1" = compose ]; then shift
  case "$1" in
    config) cat "$S/services" 2>/dev/null ;;
    exec)
      shift; [ "$1" = -T ] && shift; svc=$1; shift
      # The database answers to the names in its own environment, whatever this install chose.
      if [ "$svc" = postgres ]; then
        case "$*" in *'-U "$POSTGRES_USER" -d "$POSTGRES_DB"'*) echo DUMP; exit 0 ;; esac
        exit 1
      fi
      [ -f "$S/services" ] && ! grep -qx "$svc" "$S/services" && exit 1
      [ -f "$S/down" ] && exit 1
      shift 2; FILES_DIR="$FILES" sh -c "$1"; exit $? ;;
    ps) echo c1 ;;
    pull) cp "$S/published" "$S/pulled" ;;
    kill) touch "$S/signalled" ;;
    up) if [ -f "$S/pulled" ]; then cp "$S/pulled" "$S/running"; fi ;;
  esac
  exit 0
fi
case "$1" in
  inspect)
    case "$3" in
      *Config.Image*) echo ghcr.io/talosapp/talos:latest ;;
      *State.Health*) if [ -f "$S/sick" ] && [ "$(cat "$S/running")" = "$(cat "$S/published")" ]; then echo unhealthy; else echo healthy; fi ;;
      *) cat "$S/running" ;;
    esac ;;
  image)
    case "$4" in
      *Config.Env*) echo "DOUG_COMMIT=commit-of-$5" ;;
      *) cat "$S/pulled" 2>/dev/null || cat "$S/running" ;;
    esac ;;
  tag) [ "$2" = talos-previous:latest ] && cp "$S/previous" "$S/pulled"; [ "$3" = talos-previous:latest ] && echo "$2" > "$S/previous" ;;
esac
exit 0
`;

function run(arg: string) {
  return Bun.spawnSync(["sh", script, arg], {
    env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, DOUG_DIR: dir, STATE: state, FILES: files },
  });
}
const read = (f: string) => readFileSync(join(files, ".doug-update", f), "utf8");
const calls = () => readFileSync(join(state, "calls"), "utf8");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "doug-update-sh-"));
  files = join(dir, "files");
  state = join(dir, "state");
  mkdirSync(files);
  mkdirSync(state);
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "docker"), DOCKER);
  writeFileSync(join(dir, "bin", "sleep"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(dir, "bin", "docker"), 0o755);
  chmodSync(join(dir, "bin", "sleep"), 0o755);
  writeFileSync(join(state, "running"), "sha256:old\n");
  writeFileSync(join(state, "published"), "sha256:new\n");
  writeFileSync(join(state, "calls"), "");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ask = () => {
  mkdirSync(join(files, ".doug-update"), { recursive: true });
  writeFileSync(join(files, ".doug-update", "request"), JSON.stringify({ at: new Date().toISOString() }));
};

test("a pass with nothing asked only answers the app", () => {
  expect(run("run").exitCode).toBe(0);
  expect(JSON.parse(read("agent")).at).toMatch(/^\d{4}-\d\d-\d\dT/);
  expect(calls()).not.toContain("pull");
});

test("a server that isn't up: nothing to answer, no error", () => {
  writeFileSync(join(state, "down"), "");
  expect(run("run").exitCode).toBe(0);
  expect(existsSync(join(files, ".doug-update", "agent"))).toBe(false);
});

test("asked: backup, the stopping point, the new image, done; the request is used once", () => {
  ask();
  expect(run("run").exitCode).toBe(0);
  expect(existsSync(join(files, ".doug-update", "request"))).toBe(false);
  expect(readFileSync(join(state, "running"), "utf8").trim()).toBe("sha256:new");
  const status = JSON.parse(read("status"));
  expect(status).toMatchObject({ state: "done", from: "commit-of-sha256:old", to: "commit-of-sha256:new" });
  const order = calls();
  expect(order.indexOf("compose pull")).toBeLessThan(order.indexOf("compose exec -T postgres"));
  expect(order.indexOf("pg_dump")).toBeLessThan(order.indexOf("compose up -d agentes"));
  expect(readFileSync(join(dir, "update.log"), "utf8")).toContain(
    "updated: commit-of-sha256:old -> commit-of-sha256:new",
  );
  expect(readFileSync(join(dir, "backups", readdirSync(join(dir, "backups"))[0] as string), "utf8")).toBe("DUMP\n");

  writeFileSync(join(state, "calls"), "");
  run("run");
  expect(calls()).not.toContain("pull");
});

test("the same image published: nothing swapped", () => {
  writeFileSync(join(state, "published"), "sha256:old\n");
  ask();
  run("run");
  expect(JSON.parse(read("status")).state).toBe("done");
  expect(calls()).not.toContain("compose up");
  expect(calls()).not.toContain("pg_dump");
});

test("a new image that doesn't come up healthy: back to the old one, failed", () => {
  writeFileSync(join(state, "sick"), "");
  ask();
  expect(run("run").exitCode).toBe(0);
  expect(readFileSync(join(state, "running"), "utf8").trim()).toBe("sha256:old");
  expect(JSON.parse(read("status")).state).toBe("failed");
  expect(calls()).toContain("tag talos-previous:latest ghcr.io/talosapp/talos:latest");
});

test("today's compose file names the app `talos`: the updater answers it and updates it", () => {
  writeFileSync(join(state, "services"), "postgres\ntalos\nupdater\n");
  ask();
  expect(run("run").exitCode).toBe(0);
  expect(JSON.parse(read("status")).state).toBe("done");
  expect(calls()).toContain("compose up -d talos");
  expect(calls()).not.toContain("agentes");
});
