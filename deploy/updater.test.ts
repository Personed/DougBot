import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const script = join(root, "deploy/updater/update.sh");
const dir = mkdtempSync(join(tmpdir(), "talos-updater-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** An executable stand-in on a PATH of its own. */
function stub(bin: string, name: string, body: string) {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, name), body);
  chmodSync(join(bin, name), 0o755);
}

const bin = join(dir, "bin");
// docker: answers from files in $STUB_STATE and records every call, with TALOS_IMAGE when a call sets it.
stub(
  bin,
  "docker",
  `#!/usr/bin/env bash
state=$STUB_STATE
printf '%s\\n' "\${TALOS_IMAGE:+TALOS_IMAGE=$TALOS_IMAGE }\${WHATSAPP_GATEWAY_IMAGE:+WHATSAPP_GATEWAY_IMAGE=$WHATSAPP_GATEWAY_IMAGE }docker $*" >>"$state/calls"
printf '%s %s\\n' "$PWD" "\${COMPOSE_FILE:-}" >"$state/where"
val() { cat "$state/$1" 2>/dev/null; }
backup_ref=$(val backup_ref)
backup_ref=\${backup_ref:-ghcr.io/personed/backup:edge}
case "$*" in
*'"com.docker.compose.project"'*) echo talos ;;
*'"com.docker.compose.project.working_dir"'*) echo "\${STUB_LABEL_DIR:-$STUB_WORK}" ;;
*'"com.docker.compose.project.config_files"'*) echo "\${STUB_LABEL_FILES:-$STUB_WORK/docker-compose.yml}" ;;
*'.Config.Image'*) echo docker:cli ;;
*'.Mounts'*) echo /var/run/docker.sock ;;
"compose config --services") val services || printf 'postgres\\nupdater\\ntalos\\ncaddy\\n' ;;
"compose config --quiet") exit "$(val config_fails || echo 0)" ;;
"compose config")
  wired=
  old_ifs=$IFS; IFS=,
  uses_net=
  declares_net=
  for file in \${COMPOSE_FILE:-}; do
    grep -Eq '^[[:space:]]*UPDATER_COMPUTER_IMAGE:|^[[:space:]]*-[[:space:]]*UPDATER_COMPUTER_IMAGE=' "$file" 2>/dev/null && wired=1
    grep -q 'kiri-net' "$file" 2>/dev/null && uses_net=1
    grep -Eq '^[[:space:]]+kiri-net:' "$file" 2>/dev/null && declares_net=1
  done
  IFS=$old_ifs
  if [[ -n $uses_net && -z $declares_net ]]; then exit 1; fi
  [[ -n $wired ]] && printf '  updater:\\n    environment:\\n      UPDATER_COMPUTER_IMAGE: ghcr.io/personed/talos-computer:edge\\n'
  ;;
"compose up --force-recreate --detach --no-deps --wait"*)
  attempts=$(($(val kiri_up_attempts || echo 0)+1))
  echo "$attempts" >"$state/kiri_up_attempts"
  if [[ -n $(val kiri_up_fails) && $attempts -eq 1 ]]; then exit 1; fi
  ;;
"compose config --images backup") printf '%s\n' "$backup_ref" ;;
"compose ps --quiet talos") echo app1 ;;
"compose ps --quiet postgres") val postgres_container ;;
"compose ps --quiet whatsapp") val whatsapp_container ;;
"compose ps --all --quiet backup") val backup_container ;;
"inspect --format {{.Image}} app1") val running ;;
"inspect --format {{.Image}} wa1") val whatsapp_running ;;
"inspect --format {{.Image}} backup1") val backup_running ;;
-H*"pull --quiet "*) exit "$(val pull_fails || echo 0)" ;;
-H*"image prune --force "*) exit 0 ;;
"pull --quiet "*) exit "$(val pull_fails || echo 0)" ;;
"image inspect --format {{.Id}} $backup_ref") val backup_latest ;;
"image inspect --format {{.Id}} "*) val latest ;;
"compose pull --quiet whatsapp") exit "$(val whatsapp_pull_fails || echo 0)" ;;
"compose pull --quiet backup")
  if [[ -n $(val backup_pull_fails) ]]; then exit 1; fi
  if [[ -f $state/backup_pull_updates ]]; then cat "$state/backup_pull_updates" >"$state/backup_latest"; fi
  ;;
"compose run --rm --no-deps -T talos migrate") exit "$(val migrate_fails || echo 0)" ;;
"compose up --detach --remove-orphans --wait"*) [[ -n \${TALOS_IMAGE:-} ]] && exit 0; exit "$(val up_fails || echo 0)" ;;
esac
exit 0
`,
);
// wget: the app's health (always ready) or the compose file at its address ($STUB_STATE/served).
stub(
  bin,
  "wget",
  `#!/usr/bin/env bash
out=-
while [[ $# -gt 1 ]]; do
  [[ $1 == -O ]] && { out=$2; shift; }
  shift
done
case $1 in
*/api/health) printf '{"status":"ok","restart":"ready"}' ;;
*deploy/kiri/docker-compose.yml) [[ -f $STUB_STATE/served_kiri ]] || exit 1; cp "$STUB_STATE/served_kiri" "$out" ;;
*) [[ -f $STUB_STATE/served ]] || exit 1; cp "$STUB_STATE/served" "$out" ;;
esac
`,
);

const OLD = "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const NEW = "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const OLD_WHATSAPP = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const OLD_BACKUP = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const NEW_BACKUP = "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const OLD_COMPOSE = "services:\n  talos: {}\n";
const OLD_KIRI = `# Agent computers in Kiri (ADR 0279), over the install's docker-compose.yml:
services:
  talos:
    environment:
      MACHINE_PROVISIONING: kiri
      KIRI_AGENT_IMAGE: ghcr.io/personed/talos:edge
`;
const NEW_KIRI = `# Agent computers in Kiri (ADR 0279), over the install's docker-compose.yml:
services:
  talos:
    environment:
      MACHINE_PROVISIONING: kiri
      KIRI_AGENT_IMAGE: ghcr.io/personed/talos-computer:edge
  updater:
    environment:
      UPDATER_COMPUTER_IMAGE: ghcr.io/personed/talos-computer:edge
`;
const NEW_COMPOSE =
  "services:\n  talos:\n    environment:\n      DATABASE_URL: sqlite:////app/data/talos.db\n  updater: {}\n";

let n = 0;
let state = "";
let work = "";

beforeEach(() => {
  n += 1;
  state = join(dir, `state-${n}`);
  work = join(dir, `work-${n}`);
  mkdirSync(state, { recursive: true });
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "docker-compose.yml"), OLD_COMPOSE);
  writeFileSync(join(state, "running"), `${OLD}\n`);
  writeFileSync(join(state, "latest"), `${NEW}\n`);
  writeFileSync(join(state, "served"), NEW_COMPOSE);
  writeFileSync(join(state, "served_kiri"), NEW_KIRI);
  writeFileSync(join(state, "backup_latest"), `${OLD_BACKUP}\n`);
  writeFileSync(join(state, "backup_running"), `${OLD_BACKUP}\n`);
  writeFileSync(join(state, "backup_container"), "backup1\n");
});

function run(env: Record<string, string> = {}) {
  const result = Bun.spawnSync(["sh", script], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      STUB_STATE: state,
      STUB_WORK: work,
      UPDATER_ONCE: "1",
      UPDATER_SELF: "self1",
      UPDATER_STATE: join(state, "updater"),
      UPDATER_PROJECT: work,
      UPDATER_TICK: "0",
      ...env,
    },
  });
  const out = result.stdout.toString() + result.stderr.toString();
  if (result.exitCode !== 0) throw new Error(out);
  return { out, calls: existsSync(join(state, "calls")) ? readFileSync(join(state, "calls"), "utf8") : "" };
}
const compose = () => readFileSync(join(work, "docker-compose.yml"), "utf8");
const skip = () => join(state, "updater", "skip");

describe("deploy/updater/update.sh", () => {
  test("travels inside docker-compose.yml, as `bun run sync:updater` writes it", () => {
    const file = Bun.YAML.parse(readFileSync(join(root, "docker-compose.yml"), "utf8")) as {
      services: Record<string, { configs?: { source: string; target: string }[]; volumes?: string[] }>;
      configs: Record<string, { content: string }>;
      volumes: Record<string, unknown>;
    };
    // Compose turns $$ into $.
    expect(file.configs["updater-script"]?.content.replaceAll("$$", "$")).toBe(readFileSync(script, "utf8"));
    expect(file.services.updater?.configs).toEqual([{ source: "updater-script", target: "/updater/update.sh" }]);
    expect(file.services.updater?.volumes).toContain(".:/project");
    expect(Object.keys(file.volumes)).toContain("updater-state");
  });

  test("the same image: nothing more than a pull", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    const { calls } = run();
    expect(calls).toContain("docker pull --quiet ghcr.io/personed/talos:edge");
    expect(calls).not.toContain("compose pull --quiet backup");
    expect(calls).not.toContain("migrate");
    expect(calls).not.toContain("USR2");
    expect(compose()).toBe(OLD_COMPOSE);
  });

  test("a Kiri computer image is pulled only when the overlay names it", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    const without = run();
    expect(without.calls).not.toContain("ghcr.io/personed/talos-computer:edge");

    const computer = "ghcr.io/personed/talos-computer:edge";
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    const withComputer = run({ UPDATER_COMPUTER_IMAGE: computer });
    expect(withComputer.calls).toContain(`docker -H unix:///run/kiri/docker.sock pull --quiet ${computer}`);
    expect(withComputer.calls).toContain(
      "image prune --force --filter label=org.opencontainers.image.title=talos-computer",
    );
  });

  test("an old Kiri overlay is repaired even when the app is already current", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    writeFileSync(join(work, "docker-compose.kiri.yml"), OLD_KIRI);
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.kiri.yml")}`;
    const { calls } = run({ STUB_LABEL_FILES: files });
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(NEW_KIRI);
    expect(calls).not.toContain("talos migrate");
    // The server is recreated once for the overlay's new environment, and the updater at once for its Kiri socket mount.
    expect(calls).toContain("docker compose up --force-recreate --detach --no-deps --wait --wait-timeout 150 talos");
    expect(calls).toContain("docker run --detach --rm");
  });

  test("an updater-only override does not hide an old Kiri overlay", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    writeFileSync(join(work, "docker-compose.kiri.yml"), OLD_KIRI);
    const override =
      "services:\n  updater:\n    environment:\n      - UPDATER_COMPUTER_IMAGE=ghcr.io/personed/talos-computer:edge\n";
    writeFileSync(join(work, "docker-compose.override.yml"), override);
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.kiri.yml")},${join(work, "docker-compose.override.yml")}`;
    run({ STUB_LABEL_FILES: files });
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(NEW_KIRI);
    expect(readFileSync(join(work, "docker-compose.override.yml"), "utf8")).toBe(override);
  });

  test("AUTO_UPDATE_KIRI_COMPOSE_URL=off leaves an old Kiri overlay to the operator", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    writeFileSync(join(work, "docker-compose.kiri.yml"), OLD_KIRI);
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.kiri.yml")}`;
    const { calls } = run({ STUB_LABEL_FILES: files, AUTO_UPDATE_KIRI_COMPOSE_URL: "off" });
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(OLD_KIRI);
    expect(calls).not.toContain("docker run --detach --rm");
  });

  test("a failed server repair restores the old overlay and doesn't recreate the updater", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    writeFileSync(join(state, "kiri_up_fails"), "1");
    writeFileSync(join(work, "docker-compose.kiri.yml"), OLD_KIRI);
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.kiri.yml")}`;
    const { calls } = run({ STUB_LABEL_FILES: files });
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(OLD_KIRI);
    expect(calls.match(/compose up --force-recreate/g)).toHaveLength(2);
    expect(calls).not.toContain("docker run --detach --rm");
  });

  test("the same failed Kiri repair is not retried on the next tick", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    writeFileSync(join(state, "kiri_up_fails"), "1");
    writeFileSync(join(work, "docker-compose.kiri.yml"), OLD_KIRI);
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.kiri.yml")}`;
    run({ STUB_LABEL_FILES: files });
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(OLD_KIRI);

    rmSync(join(state, "kiri_up_fails"), { force: true });
    const callsBefore = readFileSync(join(state, "calls"), "utf8").length;
    run({ STUB_LABEL_FILES: files });
    const secondCalls = readFileSync(join(state, "calls"), "utf8").slice(callsBefore);
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(OLD_KIRI);
    expect(secondCalls).not.toContain("compose up --force-recreate");
  });

  test("a failed Kiri repair is tried again when the next app image arrives", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    writeFileSync(join(state, "kiri_up_fails"), "1");
    writeFileSync(join(work, "docker-compose.kiri.yml"), OLD_KIRI);
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.kiri.yml")}`;
    run({ STUB_LABEL_FILES: files });
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(OLD_KIRI);

    rmSync(join(state, "kiri_up_fails"), { force: true });
    writeFileSync(join(state, "latest"), `${NEW}\n`);
    run({ STUB_LABEL_FILES: files });
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(NEW_KIRI);
  });

  test("a current overlay using a network from an override is left alone", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    const current = `# Agent computers in Kiri (ADR 0279), over the install's docker-compose.yml:
services:
  talos:
    networks: [kiri-net]
    environment:
      MACHINE_PROVISIONING: kiri
      KIRI_AGENT_IMAGE: ghcr.io/personed/talos-computer:edge
  updater:
    environment:
      UPDATER_COMPUTER_IMAGE: ghcr.io/personed/talos-computer:edge
`;
    writeFileSync(join(work, "docker-compose.kiri.yml"), current);
    writeFileSync(join(work, "docker-compose.override.yml"), "networks:\n  kiri-net: {}\n");
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.kiri.yml")},${join(work, "docker-compose.override.yml")}`;
    const { calls } = run({ STUB_LABEL_FILES: files });
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(current);
    expect(calls).not.toContain("compose up --force-recreate");
  });

  test("an overlay already wiring the updater as a YAML list is not overwritten", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    const current = `# Agent computers in Kiri (ADR 0279), over the install's docker-compose.yml:
services:
  talos:
    environment:
      MACHINE_PROVISIONING: kiri
      KIRI_AGENT_IMAGE: ghcr.io/personed/talos-computer:edge
  updater:
    environment:
      - UPDATER_COMPUTER_IMAGE=ghcr.io/personed/talos-computer:edge
# operator's note stays here
`;
    writeFileSync(join(work, "docker-compose.kiri.yml"), current);
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.kiri.yml")}`;
    const { calls } = run({ STUB_LABEL_FILES: files });
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(current);
    expect(calls).not.toContain("compose up --force-recreate");
  });

  test("a current Kiri overlay is not downloaded over again when no app update is pending", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    const current = `${NEW_KIRI}# operator's note stays here\n`;
    writeFileSync(join(work, "docker-compose.kiri.yml"), current);
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.kiri.yml")}`;
    run({ STUB_LABEL_FILES: files });
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(current);
  });

  test("an unhealthy update rolls the Kiri overlay back with the compose file", () => {
    writeFileSync(join(work, "docker-compose.kiri.yml"), OLD_KIRI);
    writeFileSync(join(state, "up_fails"), "1");
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.kiri.yml")}`;
    const { out } = run({ STUB_LABEL_FILES: files });
    expect(out).toContain("going back");
    expect(readFileSync(join(work, "docker-compose.kiri.yml"), "utf8")).toBe(OLD_KIRI);
  });

  test("an override copied from the official overlay is still left alone", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    writeFileSync(join(work, "docker-compose.override.yml"), NEW_KIRI);
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.override.yml")}`;
    run({ STUB_LABEL_FILES: files });
    expect(readFileSync(join(work, "docker-compose.override.yml"), "utf8")).toBe(NEW_KIRI);
  });

  test("an operator's override that mentions Kiri but isn't the overlay is left alone", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    const override =
      "services:\n  talos:\n    environment:\n      KIRI_AGENT_IMAGE: example/custom:1\n      MACHINE_PROVISIONING: kiri\n";
    writeFileSync(join(work, "docker-compose.kiri.local.yml"), override);
    const files = `${join(work, "docker-compose.yml")},${join(work, "docker-compose.kiri.local.yml")}`;
    run({ STUB_LABEL_FILES: files });
    expect(readFileSync(join(work, "docker-compose.kiri.local.yml"), "utf8")).toBe(override);
  });

  test("the backup profile's moving image is pulled even when the app is already current", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    writeFileSync(join(state, "services"), "updater\ntalos\nbackup\n");
    writeFileSync(join(state, "backup_pull_updates"), `${NEW_BACKUP}\n`);
    const { calls } = run();
    expect(calls).toContain("compose pull --quiet backup");
    expect(calls).toContain("compose up --detach --no-deps backup");
    expect(calls).not.toContain("migrate");
  });

  test("a backup pull without a new image doesn't recreate one stopped by hand", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    writeFileSync(join(state, "services"), "updater\ntalos\nbackup\n");
    const { calls } = run();
    expect(calls).toContain("compose pull --quiet backup");
    expect(calls).not.toContain("compose up --detach --no-deps backup");
    expect(calls).not.toContain("migrate");
  });

  test("a backup image overridden in compose is the one compared after its pull", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    writeFileSync(join(state, "services"), "updater\ntalos\nbackup\n");
    writeFileSync(join(state, "backup_ref"), "ghcr.io/example/custom-backup:edge\n");
    writeFileSync(join(state, "backup_pull_updates"), `${NEW_BACKUP}\n`);
    const { calls } = run();
    expect(calls).toContain("image inspect --format {{.Id}} ghcr.io/example/custom-backup:edge");
    expect(calls).toContain("compose up --detach --no-deps backup");
    expect(calls).not.toContain("migrate");
  });

  test("a pinned backup image overridden in compose is held, like a pinned app image", () => {
    writeFileSync(join(state, "latest"), `${OLD}\n`);
    writeFileSync(join(state, "services"), "updater\ntalos\nbackup\n");
    writeFileSync(join(state, "backup_ref"), "ghcr.io/example/custom-backup:2\n");
    const { calls } = run();
    expect(calls).not.toContain("compose pull --quiet backup");
    expect(calls).not.toContain("compose up --detach --no-deps backup");
  });

  test("a backup pull failure doesn't hold back the app's update", () => {
    writeFileSync(join(state, "services"), "updater\ntalos\nbackup\n");
    writeFileSync(join(state, "backup_pull_fails"), "1\n");
    const { calls, out } = run();
    expect(out).toContain("couldn't reach ghcr.io/personed/backup:edge");
    expect(calls).not.toContain("compose up --detach --no-deps backup");
    expect(calls).toContain("compose run --rm --no-deps -T talos migrate");
  });

  test("a running PostgreSQL install is never swapped onto an empty SQLite database", () => {
    writeFileSync(join(state, "postgres_container"), "pg1\n");
    const { calls, out } = run();
    expect(calls).not.toContain("talos migrate");
    expect(calls).not.toContain("compose up --detach --remove-orphans");
    expect(compose()).toBe(OLD_COMPOSE);
    expect(readFileSync(skip(), "utf8")).toBe(`${NEW}\n`);
    expect(out).toContain("still runs PostgreSQL");
    expect(out).toContain("migrate its data to SQLite");
  });

  test("a new image: the compose file, the migration, the announced restart, the swap", () => {
    const { calls, out } = run();
    expect(compose()).toBe(NEW_COMPOSE);
    const order = [
      "docker compose run --rm --no-deps -T talos migrate",
      "docker exec app1 sh -c kill -USR2 1",
      // Every service but the updater itself, which a container of its own recreates after.
      "docker compose up --detach --remove-orphans --wait --wait-timeout 150 postgres talos caddy",
      "docker run --detach --rm",
    ].map((line) => calls.indexOf(line));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Never `docker kill`: a container signalled that way isn't restarted by Docker after a reboot.
    expect(calls).not.toContain("docker kill");
    expect(out).toContain("updated to 222222222222");
    expect(existsSync(skip())).toBe(false);
  });

  test("the WhatsApp gateway is pulled with the app and rolled back with it", () => {
    writeFileSync(join(state, "services"), "postgres\nupdater\ntalos\nwhatsapp\ncaddy\n");
    writeFileSync(join(state, "whatsapp_container"), "wa1\n");
    writeFileSync(join(state, "whatsapp_running"), `${OLD_WHATSAPP}\n`);
    writeFileSync(join(state, "up_fails"), "1");
    const { calls, out } = run();
    const pull = calls.indexOf("docker compose pull --quiet whatsapp");
    expect(pull).toBeGreaterThanOrEqual(0);
    expect(pull).toBeLessThan(calls.indexOf("talos migrate"));
    expect(calls).toContain(
      `TALOS_IMAGE=${OLD} WHATSAPP_GATEWAY_IMAGE=${OLD_WHATSAPP} docker compose up --detach --remove-orphans --wait --wait-timeout 150 postgres talos whatsapp caddy`,
    );
    expect(out).toContain("going back");
  });

  test("the WhatsApp gateway image unreachable: the app waits for both instead of updating alone", () => {
    writeFileSync(join(state, "services"), "updater\ntalos\nwhatsapp\n");
    writeFileSync(join(state, "whatsapp_pull_fails"), "1");
    const { calls, out } = run();
    expect(calls).not.toContain("talos migrate");
    expect(calls).not.toContain("compose up --detach");
    expect(out).toContain("couldn't reach ghcr.io/personed/whatsapp:edge");
  });

  test("the compose file unchanged: no recreating the updater", () => {
    writeFileSync(join(state, "served"), OLD_COMPOSE);
    const { calls } = run();
    expect(calls).toContain("docker compose up --detach --remove-orphans --wait");
    expect(calls).not.toContain("docker run --detach");
  });

  test("the compose file unreachable: the image is still updated with the file there", () => {
    rmSync(join(state, "served"));
    const { calls, out } = run();
    expect(out).toContain("couldn't download the compose file");
    expect(compose()).toBe(OLD_COMPOSE);
    expect(calls).toContain("docker compose up --detach --remove-orphans --wait");
  });

  test("a new compose file Compose can't read goes back to the one before", () => {
    writeFileSync(join(state, "config_fails"), "1");
    const { out } = run();
    expect(out).toContain("doesn't read with this .env");
    expect(compose()).toBe(OLD_COMPOSE);
  });

  test("a failed migration: the running version keeps serving and that image isn't tried again", () => {
    writeFileSync(join(state, "migrate_fails"), "1");
    const { calls } = run();
    expect(calls).not.toContain("USR2");
    expect(calls).not.toContain("compose up");
    expect(compose()).toBe(OLD_COMPOSE);
    expect(readFileSync(skip(), "utf8").trim()).toBe(NEW);
    rmSync(join(state, "calls"));
    expect(run().calls).not.toContain("migrate");
  });

  test("an unhealthy version: back to the image and compose file before, and never again", () => {
    writeFileSync(join(state, "up_fails"), "1");
    const { calls, out } = run();
    expect(calls).toContain(
      `TALOS_IMAGE=${OLD} docker compose up --detach --remove-orphans --wait --wait-timeout 150 postgres talos caddy`,
    );
    expect(out).toContain("is not healthy, going back to 111111111111");
    expect(compose()).toBe(OLD_COMPOSE);
    expect(readFileSync(skip(), "utf8").trim()).toBe(NEW);
    // The rolled-back app runs the old image by its id; the next look sees the same broken one and leaves it.
    rmSync(join(state, "calls"));
    expect(run().calls).not.toContain("migrate");
    // A newer version is tried.
    writeFileSync(join(state, "latest"), "sha256:3333\n");
    rmSync(join(state, "up_fails"));
    expect(run().calls).toContain("migrate");
    expect(existsSync(skip())).toBe(false);
  });

  test("Docker Desktop on Windows, from PowerShell: the directory at its mount, the updater left for a start by hand", () => {
    const { calls, out } = run({
      STUB_LABEL_DIR: "C:\\Users\\ana\\talos",
      STUB_LABEL_FILES: "C:\\Users\\ana\\talos\\docker-compose.yml,C:\\Users\\ana\\talos\\docker-compose.override.yml",
    });
    expect(compose()).toBe(NEW_COMPOSE);
    expect(readFileSync(join(state, "where"), "utf8").trim()).toBe(
      `${work} ${work}/docker-compose.yml,${work}/docker-compose.override.yml`,
    );
    expect(calls).toContain("docker compose up --detach --remove-orphans --wait");
    expect(calls).not.toContain("docker run --detach");
    expect(out).toContain("docker compose up -d, on this computer, starts the new one");
  });

  test("a held version, an image of this machine or AUTO_UPDATE=off: not even a pull", () => {
    for (const env of [
      { UPDATER_IMAGE: "ghcr.io/talosapp/talos:1.2.3" },
      { UPDATER_IMAGE: "ghcr.io/talosapp/talos@sha256:abc" },
      { UPDATER_IMAGE: "agentes:current" },
      { AUTO_UPDATE: "OFF" },
    ]) {
      rmSync(join(state, "calls"), { force: true });
      expect(run(env).calls).not.toContain("pull");
    }
    // Held, the log says so and how to let go, never that it is looking for a new version.
    for (const UPDATER_IMAGE of ["ghcr.io/talosapp/talos:doug-2d4a65f", "ghcr.io/talosapp/talos@sha256:abc"]) {
      const { out } = run({ UPDATER_IMAGE });
      expect(out).toContain(`not updating: TALOS_IMAGE holds this server on ${UPDATER_IMAGE}`);
      expect(out).toContain("remove the TALOS_IMAGE line from .env");
      expect(out).not.toContain("looking for a new version");
    }
    expect(run().out).toContain("looking for a new version");
    // `:edge` follows too.
    rmSync(join(state, "calls"), { force: true });
    expect(run({ UPDATER_IMAGE: "ghcr.io/talosapp/talos:edge" }).calls).toContain("pull");
  });

  test("the registry unreachable: tried again later, nothing touched", () => {
    writeFileSync(join(state, "pull_fails"), "1");
    const { calls, out } = run();
    expect(out).toContain("couldn't reach");
    expect(calls).not.toContain("image inspect");
  });
});
