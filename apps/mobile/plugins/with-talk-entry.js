/**
 * Expo config plugin: the app's shortcuts on Android (a long press on its icon: Talk, Dictate), which the launcher,
 * Samsung's routines and key apps offer too. Their activity isn't exported (modules/talk-entry): the system opens it
 * for the app. A shortcuts file names the app's package, which each variant has its own, so it is written here; and
 * every launcher entry points at it, as any of the icons (./with-app-icons) may be the one on.
 * Listed before ./with-app-icons in app.config.ts: the last plugin's manifest change runs first.
 */
const fs = require("node:fs");
const path = require("node:path");
const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

const LAUNCHER = "android.intent.category.LAUNCHER";
const META = "android.app.shortcuts";
const ACTIVITY = "app.talos.talkentry.TalkActivity";
const SHORTCUTS = [
  { id: "talk", icon: "mic", action: "app.talos.talkentry.VOICE" },
  { id: "dictate", icon: "pen", action: "app.talos.talkentry.DICTATE" },
];

const isLauncher = (a) =>
  (a["intent-filter"] ?? []).some((f) => (f.category ?? []).some((c) => c.$?.["android:name"] === LAUNCHER));

/** The manifest with every launcher entry pointing at the shortcuts file. Run again, it gives the same. */
function launcherShortcuts(manifest) {
  const app = manifest.manifest.application?.[0];
  const entries = [...(app?.activity ?? []), ...(app?.["activity-alias"] ?? [])].filter(isLauncher);
  if (entries.length === 0) throw new Error("with-talk-entry: no launcher entry in AndroidManifest.xml");
  for (const entry of entries)
    entry["meta-data"] = [
      ...(entry["meta-data"] ?? []).filter((m) => m.$?.["android:name"] !== META),
      { $: { "android:name": META, "android:resource": "@xml/doug_talk_shortcuts" } },
    ];
  return manifest;
}

const shortcutsXml = (pkg) => `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
${SHORTCUTS.map(
  ({ id, icon, action }) => `  <shortcut
      android:shortcutId="doug_${id}"
      android:enabled="true"
      android:icon="@drawable/doug_talk_shortcut_${icon}"
      android:shortcutShortLabel="@string/doug_talk_${id}"
      android:shortcutLongLabel="@string/doug_talk_${id}_long">
    <intent android:action="${action}" android:targetPackage="${pkg}" android:targetClass="${ACTIVITY}" />
  </shortcut>`,
).join("\n")}
</shortcuts>
`;

const withTalkEntry = (config) =>
  withDangerousMod(
    withAndroidManifest(config, (c) => {
      c.modResults = launcherShortcuts(c.modResults);
      return c;
    }),
    [
      "android",
      async (c) => {
        const dir = path.join(c.modRequest.platformProjectRoot, "app/src/main/res/xml");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "doug_talk_shortcuts.xml"), shortcutsXml(c.android.package));
        return c;
      },
    ],
  );

module.exports = withTalkEntry;
module.exports.launcherShortcuts = launcherShortcuts;
module.exports.shortcutsXml = shortcutsXml;
