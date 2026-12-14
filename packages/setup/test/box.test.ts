import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  APPARMOR_DIR,
  APPARMOR_USERNS_FILE,
  type BoxStatusJson,
  boxCommandFor,
  boxOutcome,
  boxSaid,
  PASTA_PROFILE,
  type ProfileFs,
  parseBoxStatus,
  pastaRefused,
  settleBox,
  simpleBoxCommands,
} from "../src/box";
import { setLang, TEXTS } from "../src/lang";
import { announced, checkRequirements, sshTarget, theEnd } from "../src/lib";

afterEach(() => setLang("en"));

/** The computer as AppArmor has it: the restriction's switch, and the files of /etc/apparmor.d. */
const computer = (restricts: string | null, profiles: Record<string, string> = {}): ProfileFs => ({
  read: (file) =>
    file === APPARMOR_USERNS_FILE
      ? restricts
      : file.startsWith(`${APPARMOR_DIR}/`)
        ? (profiles[file.slice(APPARMOR_DIR.length + 1)] ?? null)
        : null,
  list: (dir) => (dir === APPARMOR_DIR ? Object.keys(profiles) : []),
});

/** Ubuntu 24.04's own profile of passt: it names passt, never pasta, which is the box's. */
const NOBLE_PASST = `abi <abi/3.0>,
include <tunables/global>
profile passt /usr/bin/passt{,.avx2} {
  include <abstractions/passt>
  /usr/bin/pasta.avx2 ix,
}
`;

const commands = simpleBoxCommands({
  script: "http://127.0.0.1:3000/api/machines/install.sh",
  user: "talos",
  command: "/home/talos/.talos-runner/bin/talos-runner",
  unit: "talos-runner",
});
const TURN_ON =
  "curl -fsSL http://127.0.0.1:3000/api/machines/install.sh | sudo sh -s -- --requirements box && sudo systemctl --user -M talos@ restart talos-runner";

describe("AppArmor and the box's pasta", () => {
  test("refused where user namespaces are held and no profile is pasta's; Ubuntu 24.04's passt profile isn't one", () => {
    expect(pastaRefused(computer("1\n", { "usr.bin.passt": NOBLE_PASST }))).toBe(true);
    expect(pastaRefused(computer("0\n", { "usr.bin.passt": NOBLE_PASST }))).toBe(false);
    // A kernel with no such switch (Debian, Ubuntu 22.04).
    expect(pastaRefused(computer(null))).toBe(false);
    expect(pastaRefused(computer("1\n", { "talos-pasta": PASTA_PROFILE }))).toBe(false);
    expect(pastaRefused(computer("1\n", { "usr.bin.pasta": "profile pasta /usr/bin/pasta{,.avx2} {\n}\n" }))).toBe(
      false,
    );
    expect(PASTA_PROFILE).toContain("profile talos-pasta /usr/bin/pasta{,.avx2} flags=(unconfined) {\n  userns,");
  });

  test("with it refused, the box's tools alone make no box: the setup asks for the requirement again", () => {
    const here = (refused: boolean) =>
      checkRequirements({
        mac: false,
        simple: true,
        arch: "x64",
        exists: (p) => ["/usr/bin/bwrap", "/usr/bin/pasta", "/usr/sbin/nft"].includes(p),
        refused,
      }).find((c) => c.id === "box")?.present;
    expect(here(false)).toBe(true);
    expect(here(true)).toBe(false);
    expect(announced(["browser", "box", "codex"])).toEqual(["browser", "codex"]);
  });
});

describe("what the setup says of the box", () => {
  const status = (more: Partial<BoxStatusJson>): BoxStatusJson => ({ on: false, running: false, ...more });

  test("on only when the check passes and the runner that is up is in it", () => {
    expect(boxOutcome(status({ on: true, running: true }))).toEqual({ on: true });
    expect(boxOutcome(status({ on: true, running: false }))).toMatchObject({ on: false, reason: "not-running" });
    expect(boxOutcome(status({ on: false, running: true, reason: "apparmor" }))).toMatchObject({ reason: "apparmor" });
    expect(boxOutcome(null)).toMatchObject({ on: false, reason: "unchecked" });
    expect(parseBoxStatus("Box: on.\n")).toBeNull();
    expect(
      parseBoxStatus('noise\n{"on":false,"running":false,"reason":"reach","why":"x","names":["github.com",3]}\n'),
    ).toEqual({ on: false, running: false, reason: "reach", why: "x", names: ["github.com"] });
    expect(parseBoxStatus('{"on":false,"running":false,"reason":"made-up"}')).toEqual({ on: false, running: false });
  });

  test("a box that works with the runner outside it restarts the runner once, and the answer is what is then true", async () => {
    let restarts = 0;
    const looks = [status({ on: true }), status({ on: true, running: true })];
    expect(
      await settleBox({
        look: async () => looks.shift() as BoxStatusJson,
        restart: async () => {
          restarts++;
          return true;
        },
      }),
    ).toEqual({ on: true });
    expect(restarts).toBe(1);
    // A box that doesn't work restarts nothing.
    await settleBox({
      look: async () => status({ reason: "apparmor" }),
      restart: async () => {
        restarts++;
        return true;
      },
    });
    expect(restarts).toBe(1);
  });

  test("off: why in the reader's words and the command that turns it on, in Portuguese and English", () => {
    const outcome = boxOutcome(status({ reason: "apparmor", why: "AppArmor lets only…" }));
    const pt = boxSaid(outcome, commands, TEXTS.pt.agentsBox);
    expect(pt.ok).toBe(false);
    expect(pt.last).toStartWith("A caixa ficou desligada porque o AppArmor não deixa o programa de rede da caixa");
    expect(pt.last).toContain(`\nPara ligar:\n$ ${TURN_ON}`);
    expect(pt.result).toEqual({ on: false, reason: "apparmor", command: TURN_ON });
    const en = boxSaid(outcome, commands, TEXTS.en.agentsBox);
    expect(en.last).toStartWith("The box stayed off because AppArmor doesn't let the box's network program (pasta)");
    expect(en.last).toContain(`\nTo turn it on:\n$ ${TURN_ON}`);
    // Where nothing turns it on, it says so; where it takes looking, the command looks.
    expect(boxSaid(boxOutcome(status({ reason: "selinux" })), commands, TEXTS.pt.agentsBox).last).toContain(
      "Neste computador ainda não há como ligar.",
    );
    expect(boxCommandFor("reach", commands)).toEqual({
      kind: "look",
      command: "sudo -iu talos /home/talos/.talos-runner/bin/talos-runner box status",
    });
    expect(boxCommandFor("off", commands)?.command).toContain("box on && sudo systemctl");
    expect(boxSaid({ on: true }, commands, TEXTS.pt.agentsBox)).toMatchObject({ ok: true, last: null });
  });

  test("the end repeats it, and the result carries it", () => {
    const said = boxSaid(boxOutcome(status({ reason: "apparmor" })), commands, TEXTS.en.agentsBox);
    const end = theEnd({
      network: "local",
      url: "http://localhost:3000",
      app: null,
      keyExpiry: null,
      choices: null,
      failed: null,
      ssh: sshTarget({}),
      box: said,
    });
    expect(end.steps.at(-1)).toBe(said.last as string);
    expect(end.result).toMatchObject({ box: { on: false, reason: "apparmor" } });
  });
});

/**
 * A whole run of the setup on a Linux machine that gives the agents one user (simple mode), as root: nothing of the
 * computer running this is read or written. `/home/talos` is a folder of the test's; AppArmor holds user namespaces
 * as on Ubuntu 24.04; the commands that touch users and services answer from the test; `talos-runner box status
 * --json` answers `box`, once per look.
 */
async function simpleRun(lang: "pt" | "en", box: BoxStatusJson[]) {
  const dir = mkdtempSync(join(tmpdir(), "setup-box-"));
  const bin = join(dir, "bin");
  const root = join(dir, "root");
  mkdirSync(bin);
  mkdirSync(join(root, "home/talos"), { recursive: true });
  const fake = (name: string, text: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  fake(
    "docker",
    `case "$*" in
  "version --format"*) echo 27.0.0 ;;
  "compose version --short") echo 2.30.0 ;;
  "compose exec -T talos bun -e"*) echo '{"health":{"status":"ok","version":"1.0.0"},"firstRun":true}' ;;
esac`,
  );
  fake("systemctl", `echo "systemctl $*" >> "${dir}/log"; echo "systemd 255"`);
  fake("apt-get", "exit 0");
  fake("id", "echo 1001");
  fake("useradd", "exit 0");
  fake("loginctl", "exit 0");
  fake("journalctl", "echo '2026-12-05T00:00:00.000Z serving 0 organizations'");
  for (const [i, answer] of box.entries()) writeFileSync(join(dir, `box-${i}`), `${JSON.stringify(answer)}\n`);
  fake(
    "runuser",
    `case "$*" in
  *"box status --json"*)
    n=$(cat "${dir}/looks" 2>/dev/null || echo 0); echo $((n + 1)) > "${dir}/looks"
    [ -f "${dir}/box-$n" ] || n=$((n - 1))
    cat "${dir}/box-$n" ;;
  *) cat >/dev/null ;;
esac`,
  );
  copyFileSync(join(import.meta.dir, "../../../docker-compose.yml"), join(dir, "docker-compose.yml"));
  const script = `const fs = require("node:fs");
const FAKE = ${JSON.stringify(root)};
const moved = (p) => typeof p === "string" && p.startsWith("/home/talos") ? FAKE + p : p;
const here = new Set(["/run/systemd/system", "/run/user/1001/bus", "/opt/google/chrome/chrome", "/usr/bin/Xtigervnc",
  "/usr/bin/xfce4-session", "/usr/local/bin/claude", "/usr/local/bin/codex", "/usr/bin/bwrap", "/usr/bin/pasta", "/usr/sbin/nft"]);
const gone = new Set(["/home/agentes/.agentes-runner", "/var/lib/agentes-runner/config.json"]);
const exists = fs.existsSync, readFile = fs.readFileSync, writeFile = fs.writeFileSync, chmod = fs.chmodSync, stat = fs.statSync, list = fs.readdirSync;
fs.existsSync = (p) => here.has(p) ? true : gone.has(p) || String(p).startsWith("/usr/bin/chromium") ? false : exists(moved(p));
fs.readFileSync = (p, ...a) => p === "/proc/sys/kernel/apparmor_restrict_unprivileged_userns" ? "1\\n" : readFile(moved(p), ...a);
fs.statSync = (p, ...a) => p === "/proc/sys/kernel/apparmor_restrict_unprivileged_userns" ? { isDirectory: () => false } : stat(moved(p), ...a);
fs.readdirSync = (p, ...a) => p === "/etc/apparmor.d" ? [] : list(moved(p), ...a);
fs.writeFileSync = (p, ...a) => writeFile(moved(p), ...a);
fs.chmodSync = (p, ...a) => chmod(moved(p), ...a);
fs.chownSync = () => {};
process.getuid = () => 0;
Object.defineProperty(process, "platform", { value: "linux" });
globalThis.fetch = async () => new Response("exit 0\\n");
const { main } = await import(${JSON.stringify(join(import.meta.dir, "../src/cli.ts"))});
process.exitCode = await main(["--network", "local", "--email", "skip", "--telemetry", "off", "--computer", "yes",
  "--requirements", "all", "--lang", ${JSON.stringify(lang)}]);`;
  try {
    const child = Bun.spawn([process.execPath, "-e", script], {
      cwd: dir,
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, NO_COLOR: "1", COLUMNS: "400" },
      stdin: new Blob([""]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const log = (() => {
      try {
        return readFileSync(join(dir, "log"), "utf8");
      } catch {
        return "";
      }
    })();
    return { out: out + err, code, log };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform !== "linux")("a whole run, in simple mode", () => {
  test("the box off: never announced as installed, and the end says why and what to type", async () => {
    const run = await simpleRun("pt", [{ on: false, running: false, reason: "apparmor" }]);
    expect([run.code, run.out]).toEqual([0, run.out]);
    expect(run.out).toContain("Caixa de proteção do computador dos agentes: desligada.");
    expect(run.out).toContain("A caixa ficou desligada porque o AppArmor");
    expect(run.out).toContain("--requirements box && sudo systemctl --user -M talos@ restart talos-runner");
    expect(run.out).not.toContain("ligada (conferida agora)");
    // Neither "installed" nor "already here" names the box.
    for (const line of run.out.split("\n").filter((l) => /Instalado para os agentes|Já existe aqui/.test(l))) {
      expect(line).not.toMatch(/box|caixa/i);
    }
  }, 60_000);

  test("a box that works with the runner outside it: restarted, looked at again, then said on", async () => {
    const run = await simpleRun("en", [
      { on: true, running: false },
      { on: true, running: true },
    ]);
    expect([run.code, run.out]).toEqual([0, run.out]);
    expect(run.log).toContain("systemctl --user -M talos@ restart talos-runner");
    expect(run.out).toContain("Agents' computer's box: on (checked now)");
    expect(run.out).not.toContain("stayed off");
    expect(run.out).not.toMatch(/Installed for the agents:[^\n]*box/);
  }, 60_000);
});
