/**
 * The app on Apple Watch (docs/adr/doug-0170-apple-watch.md), added to the iOS project by @bacons/apple-targets at
 * `expo prebuild` only with `TALOS_WATCH=1`. Signed with the app's team like the lock screen's targets, and sharing
 * the App Group `group.<bundle id>` with the phone's app and the watch's widgets (the snapshot and the agents' faces).
 * Named "DougWatch", not the app's name: two targets of one name made EAS sign the app with an extension's profile.
 * @type {import('@bacons/apple-targets/app.plugin').ConfigFunction}
 */
module.exports = (config) => ({
  type: "watch",
  name: "DougWatch",
  displayName: "DougBot",
  bundleIdentifier: ".watchkitapp",
  deploymentTarget: "10.0",
  icon: "./watch-icon.png",
  frameworks: ["SwiftUI", "WatchKit", "WatchConnectivity", "AVFoundation", "WidgetKit", "AppIntents"],
  entitlements: {
    "com.apple.security.application-groups": [`group.${config.ios.bundleIdentifier}`],
  },
  // The green of the identity (apps/mobile/src/brand/tokens.ts).
  colors: { $accent: "#9CFA05" },
});
