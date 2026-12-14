// The Apple Watch app's switch (docs/adr/doug-0170-apple-watch.md): `TALOS_WATCH=1` passes `watch` before
// `watch-widget` through a single `./plugins/with-apple-targets` run; without it the build keeps only what was before.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "..");
const WRAPPER = "./plugins/with-apple-targets";

type Plugin = string | [string, unknown?];

/** The config read in a process of its own, so each switch is read as a build reads it. */
function config(env: { TALOS_APPLE_TARGETS?: string; TALOS_WATCH?: string }): { plugins: Plugin[] } {
  const vars = { ...process.env };
  delete vars.TALOS_APPLE_TARGETS;
  delete vars.TALOS_WATCH;
  for (const [key, value] of Object.entries(env)) if (value) vars[key] = value;
  const out = Bun.spawnSync({
    cmd: ["bun", "-e", "const c=require('./app.config.ts').default;console.log(JSON.stringify(c({config:{}})))"],
    cwd: APP,
    env: vars,
  });
  return JSON.parse(out.stdout.toString());
}

const rawAppleTargetEntries = (plugins: Plugin[]) =>
  plugins.filter((p) => p === "@bacons/apple-targets" || (Array.isArray(p) && p[0] === "@bacons/apple-targets"));

function targetList(plugins: Plugin[]): string[] {
  expect(rawAppleTargetEntries(plugins)).toEqual([]);
  const wrapped = plugins.filter((p) => p === WRAPPER || (Array.isArray(p) && p[0] === WRAPPER));
  expect(wrapped.length).toBeLessThanOrEqual(1);
  if (wrapped.length === 0) return [];
  const entry = wrapped[0];
  return Array.isArray(entry) ? ((entry[1] as { targets?: string[] } | undefined)?.targets ?? []) : [];
}

describe("TALOS_WATCH", () => {
  test("off, no target plugin unless the lock screen's, and never the watch's", () => {
    expect(targetList(config({}).plugins)).toEqual([]);
    const lockScreen = targetList(config({ TALOS_APPLE_TARGETS: "1" }).plugins);
    expect(lockScreen).toEqual(["live-activity", "notification-service"]);
    for (const value of ["0", "true"]) {
      const out = JSON.stringify(config({ TALOS_APPLE_TARGETS: "1", TALOS_WATCH: value }));
      expect(out).toBe(JSON.stringify(config({ TALOS_APPLE_TARGETS: "1" })));
    }
  });

  test("on, single wrapper plugin with watch strictly before watch-widget", () => {
    for (const appleTargets of ["", "1"]) {
      const targets = targetList(config({ TALOS_APPLE_TARGETS: appleTargets, TALOS_WATCH: "1" }).plugins);
      expect(targets.indexOf("watch")).toBeGreaterThanOrEqual(0);
      expect(targets.indexOf("watch")).toBeLessThan(targets.indexOf("watch-widget"));
      expect(targets).toEqual([
        ...(appleTargets === "1" ? ["live-activity", "notification-service"] : []),
        "watch",
        "watch-widget",
      ]);
    }
  });

  test("on, the only difference is adding the two watch targets", () => {
    for (const appleTargets of ["", "1"]) {
      const off = config({ TALOS_APPLE_TARGETS: appleTargets });
      const on = config({ TALOS_APPLE_TARGETS: appleTargets, TALOS_WATCH: "1" });
      const stripWatch = (plugins: Plugin[]) =>
        plugins.flatMap((p) => {
          if (!Array.isArray(p) || p[0] !== WRAPPER) return [p];
          const remaining = ((p[1] as { targets?: string[] }).targets ?? []).filter(
            (name) => name !== "watch" && name !== "watch-widget",
          );
          return remaining.length > 0 ? [[WRAPPER, { targets: remaining }] as Plugin] : [];
        });
      on.plugins = stripWatch(on.plugins);
      expect(on).toEqual(off);
    }
  });

  test("the plugin, target configs, and opaque 1024 PNG icon are present", () => {
    expect(existsSync(join(APP, "plugins/with-apple-targets.js"))).toBe(true);
    expect(existsSync(join(APP, "scripts/watch-assets.ts"))).toBe(true);
    expect(existsSync(join(APP, "targets/watch/expo-target.config.js"))).toBe(true);
    expect(existsSync(join(APP, "targets/watch-widget/expo-target.config.js"))).toBe(true);
    const icon = join(APP, "targets/watch/watch-icon.png");
    expect(statSync(icon).size).toBeGreaterThan(0);
    const bytes = readFileSync(icon);
    expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    // IHDR: width and height, then colour type 2 (RGB, no alpha: Apple refuses an icon with one).
    expect(bytes.readUInt32BE(16)).toBe(1024);
    expect(bytes.readUInt32BE(20)).toBe(1024);
    expect(bytes[25]).toBe(2);
  });
});
