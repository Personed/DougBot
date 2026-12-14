import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const ROOT = join(import.meta.dir, "..");
const MAIN = join(ROOT, "modules/talk-entry/android/src/main");
const manifest = readFileSync(join(MAIN, "AndroidManifest.xml"), "utf8");
const config = readFileSync(join(ROOT, "app.config.ts"), "utf8");
type Entry = { $: Record<string, string>; "intent-filter"?: unknown[]; "meta-data"?: { $: Record<string, string> }[] };
type Manifest = { manifest: { application: { activity?: Entry[]; "activity-alias"?: Entry[] }[] } };
const plugin = require("../plugins/with-talk-entry") as {
  launcherShortcuts(m: Manifest): Manifest;
  shortcutsXml(pkg: string): string;
};
const icons = require("../plugins/with-app-icons") as { launcherAliases(m: Manifest): Manifest; MADE_IDS: string[] };

/** One component's opening tag, by its class. */
const tag = (kind: string, name: string) =>
  new RegExp(`<${kind}\\s[^>]*android:name="app\\.talos\\.talkentry\\.${name}"[^>]*>`).exec(manifest)?.[0] ?? "";

describe("the phone's talk buttons on Android", () => {
  test("only the app opens the activity that starts the voice", () => {
    expect(tag("activity", "TalkActivity")).toContain('android:exported="false"');
    expect(tag("activity", "TalkAskActivity")).toContain('android:exported="false"');
    expect(tag("receiver", "TalkWidgetProvider")).toContain('android:exported="false"');
    expect(tag("service", "TalkTileService")).toContain("android.permission.BIND_QUICK_SETTINGS_TILE");
  });

  test("what any app can open is off at first and never starts the voice by itself", () => {
    for (const alias of ["TalkIcon", "TalkAssistant"]) {
      expect(tag("activity-alias", alias)).toContain('android:enabled="false"');
      expect(tag("activity-alias", alias)).toContain('android:targetActivity="app.talos.talkentry.TalkAskActivity"');
    }
    const doors = readFileSync(join(MAIN, "java/app/talos/talkentry/TalkActivities.kt"), "utf8");
    expect(doors).toContain("class TalkAskActivity : TalkDoorActivity(trusted = false)");
    expect([...doors.matchAll(/trusted = true/g)]).toHaveLength(1);
  });

  test("the second launcher entry stays behind the app's own", () => {
    expect(manifest).toMatch(/android:priority="-1">\s*<action android:name="android\.intent\.action\.MAIN"/);
  });

  test("no permission is asked for and the app's own window never shows over the lock screen", () => {
    expect(manifest).not.toContain("uses-permission");
    expect(manifest).not.toContain("showWhenLocked");
  });

  test("every language the app is in has every word", () => {
    const keys = (dir: string) =>
      [...readFileSync(join(MAIN, "res", dir, "strings.xml"), "utf8").matchAll(/name="(doug_talk_\w+)">[^<]+</g)].map(
        (m) => m[1],
      );
    const dirs = readdirSync(join(MAIN, "res")).filter((d) => d.startsWith("values") && d !== "values-night");
    expect(dirs).toHaveLength(readdirSync(join(ROOT, "assets/locales")).length);
    for (const dir of dirs) expect(keys(dir)).toEqual(keys("values"));
  });

  test("the shortcuts reach every icon's launcher entry, in each variant's package, once", () => {
    const main = (): Manifest => ({
      manifest: {
        application: [
          {
            activity: [
              {
                $: { "android:name": ".MainActivity" },
                "intent-filter": [{ category: [{ $: { "android:name": "android.intent.category.LAUNCHER" } }] }],
              },
            ],
          },
        ],
      },
    });
    const done = plugin.launcherShortcuts(plugin.launcherShortcuts(icons.launcherAliases(main())));
    const aliases = done.manifest.application[0]?.["activity-alias"] ?? [];
    expect(aliases).toHaveLength(5 + icons.MADE_IDS.length);
    for (const alias of aliases) expect(alias["meta-data"]).toHaveLength(1);
    const bare: Manifest = { manifest: { application: [{ activity: [{ $: { "android:name": ".MainActivity" } }] }] } };
    expect(() => plugin.launcherShortcuts(bare)).toThrow();
    const xml = plugin.shortcutsXml("app.talos.preview");
    expect([...xml.matchAll(/targetPackage="app\.talos\.preview"/g)]).toHaveLength(2);
    // The last plugin's manifest change runs first: the icons' entries must be there already.
    expect(config.indexOf("./plugins/with-talk-entry")).toBeLessThan(config.lastIndexOf("./plugins/with-app-icons"));
  });
});
