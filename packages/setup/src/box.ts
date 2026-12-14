/**
 * What the setup and the runner share about the runner's box (docs/adr/doug-0108-contained-runner-everywhere.md,
 * addendum 2026-12-05): AppArmor's hold on user namespaces and the profile that lets the box's network program make
 * one, what `box status --json` says, and what the setup tells a person of it. Plain functions: the disk and the
 * services are handed in.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import type { Text } from "./text/en";

/** "1" where AppArmor lets only the programs a profile names make a user namespace (Ubuntu 23.10 and newer). */
export const APPARMOR_USERNS_FILE = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
export const APPARMOR_DIR = "/etc/apparmor.d";
export const PASTA_PROFILE_NAME = "talos-pasta";

/**
 * pasta alone may make a user namespace, as Ubuntu allows a program that needs one (its own profiles for browsers and
 * container tools are shaped like this); the system's restriction stays on. What pasta starts keeps the profile, so
 * the box's bubblewrap needs none of its own. Ubuntu 24.04's passt package brings a profile for `passt` and not for
 * `pasta`.
 */
export const PASTA_PROFILE = `# TALOS: the agents' box (bubblewrap, pasta, nftables) needs pasta to make a user namespace.
# Only pasta; kernel.apparmor_restrict_unprivileged_userns stays as it is.
abi <abi/4.0>,
include <tunables/global>

profile ${PASTA_PROFILE_NAME} /usr/bin/pasta{,.avx2} flags=(unconfined) {
  userns,
  include if exists <local/${PASTA_PROFILE_NAME}>
}
`;

/** A line that opens a profile of pasta's, as `grep -E` reads it (the computers' installer) and as JavaScript does. */
export const PASTA_NAMED_ERE = "^[[:space:]]*(profile[[:space:]]|/).*bin/pasta.*\\{[[:space:]]*$";
const PASTA_NAMED = /^[ \t]*(profile[ \t]|\/).*bin\/pasta.*\{[ \t]*$/m;

export interface ProfileFs {
  /** A file's text; null when it can't be read (absent, a folder). */
  read(file: string): string | null;
  list(dir: string): string[];
}

export const realProfileFs: ProfileFs = {
  read: (file) => {
    try {
      // /proc's files say a size of 0 and still have text: only a folder is refused.
      return statSync(file).isDirectory() ? null : readFileSync(file, "utf8");
    } catch {
      return null;
    }
  },
  list: (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  },
};

export const appArmorRestricts = (fs: ProfileFs = realProfileFs) => fs.read(APPARMOR_USERNS_FILE)?.trim() === "1";

/** Whether AppArmor here refuses pasta a user namespace: it restricts them, and no profile is pasta's. */
export function pastaRefused(fs: ProfileFs = realProfileFs): boolean {
  if (!appArmorRestricts(fs)) return false;
  return !fs.list(APPARMOR_DIR).some((name) => PASTA_NAMED.test(fs.read(`${APPARMOR_DIR}/${name}`) ?? ""));
}

// ── What a look at the box says ─────────────────────────────────────────────

/** Why a box isn't on, as `box status --json` says it. */
export const BOX_REASONS = [
  "apparmor",
  "tools",
  "userns",
  "off",
  "selinux",
  "paused",
  "ineligible",
  "mount",
  "pasta-old",
  "bwrap-old",
  "firewall",
  "proxy",
  "reach",
  "programs",
  "server",
  /** The check passes and the runner that is up runs outside the box. */
  "not-running",
  "failed",
  /** The box couldn't be looked at. */
  "unchecked",
] as const;
export type BoxReason = (typeof BOX_REASONS)[number];

export interface BoxStatusJson {
  /** The box passed its check now and isn't put aside. */
  on: boolean;
  /** The runner that is up runs in a box. */
  running: boolean;
  reason?: BoxReason;
  /** The runner's own sentence (English), for what has no better words. */
  why?: string;
  /** The tools, hosts or programs the reason is about. */
  names?: string[];
  /** `paused`: until when. */
  until?: string;
}

const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 600) : undefined);

/** The line of `box status --json` in what the command printed; null when there is none (it failed, or says it no way). */
export function parseBoxStatus(stdout: string): BoxStatusJson | null {
  for (const line of stdout.split("\n").reverse()) {
    if (!line.startsWith("{")) continue;
    try {
      const v = JSON.parse(line) as Record<string, unknown>;
      if (typeof v.on !== "boolean" || typeof v.running !== "boolean") continue;
      const reason = BOX_REASONS.find((r) => r === v.reason);
      const names = Array.isArray(v.names) ? v.names.filter((n): n is string => typeof n === "string") : [];
      return {
        on: v.on,
        running: v.running,
        ...(reason ? { reason } : {}),
        ...(text(v.why) ? { why: text(v.why) as string } : {}),
        ...(names.length ? { names: names.slice(0, 20) } : {}),
        ...(text(v.until) ? { until: text(v.until) as string } : {}),
      };
    } catch {
      // not the line
    }
  }
  return null;
}

export type BoxOutcome = { on: true } | { on: false; reason: BoxReason; why: string; names: string[]; until?: string };

/** The box is on only when its check passes and the runner that is up is in it. */
export function boxOutcome(status: BoxStatusJson | null): BoxOutcome {
  if (!status) return { on: false, reason: "unchecked", why: "", names: [] };
  if (status.on && status.running) return { on: true };
  return {
    on: false,
    reason: status.on ? "not-running" : (status.reason ?? "failed"),
    why: status.why ?? "",
    names: status.names ?? [],
    ...(status.until ? { until: status.until } : {}),
  };
}

/**
 * What became of the box once the computer is up: looked at, and, where it works but the runner that is up is outside
 * it (one set up before its box could be made), the runner restarted once and looked at again.
 */
export async function settleBox(io: {
  look: () => Promise<BoxStatusJson | null>;
  restart: () => Promise<boolean>;
}): Promise<BoxOutcome> {
  let status = await io.look();
  if (status?.on && !status.running && (await io.restart())) status = await io.look();
  return boxOutcome(status);
}

export interface BoxCommands {
  /** The computers' installer's requirements step for the box, run by an administrator. */
  requirements: string;
  /** Restarts the runner. */
  restart: string;
  /** `talos-runner`, run as the runner's user. */
  runner: string;
  /** The runner's log. */
  log: string;
}

/** The commands for a simple computer: the runner is the user `user`'s own service `unit`. */
export function simpleBoxCommands(p: { script: string; user: string; command: string; unit: string }): BoxCommands {
  return {
    requirements: `curl -fsSL ${p.script} | sudo sh -s -- --requirements box`,
    restart: `sudo systemctl --user -M ${p.user}@ restart ${p.unit}`,
    runner: `sudo -iu ${p.user} ${p.command}`,
    log: `sudo journalctl _SYSTEMD_USER_UNIT=${p.unit}.service -n 50`,
  };
}

/** What to type: `on` turns the box on, `look` says what is missing; null where nothing does (SELinux). */
export function boxCommandFor(reason: BoxReason, c: BoxCommands): { kind: "on" | "look"; command: string } | null {
  if (reason === "selinux") return null;
  if (reason === "apparmor" || reason === "tools") return { kind: "on", command: `${c.requirements} && ${c.restart}` };
  if (reason === "off" || reason === "paused") return { kind: "on", command: `${c.runner} box on && ${c.restart}` };
  if (reason === "not-running") return { kind: "look", command: c.log };
  return { kind: "look", command: `${c.runner} box status` };
}

/**
 * What the setup says of the box: the line as the computer comes up, what the end repeats when it is off (why, and
 * what to type), and the result's `box`.
 */
export function boxSaid(outcome: BoxOutcome, commands: BoxCommands, words: Text["agentsBox"]) {
  if (outcome.on) return { ok: true, line: words.on, last: null, result: { on: true as const } };
  const why = words.why[outcome.reason]({
    names: outcome.names.join(", "),
    said: outcome.why,
    until: outcome.until ?? "",
  });
  const how = boxCommandFor(outcome.reason, commands);
  const next = how ? (how.kind === "on" ? words.turnOn(how.command) : words.look(how.command)) : words.noWay;
  return {
    ok: false,
    line: words.offNow,
    last: `${words.off(why)}\n${next}`,
    result: { on: false as const, reason: outcome.reason, command: how?.command ?? null },
  };
}
