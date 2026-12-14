/**
 * Complications and Smart Stack widgets for the Apple Watch (docs/adr/doug-0170-apple-watch.md), built only with
 * `TALOS_WATCH=1`. Shares the App Group `group.<bundle id>` so it reads the snapshot and cached faces without
 * talking to the network itself.
 * @type {import('@bacons/apple-targets/app.plugin').ConfigFunction}
 */
module.exports = (config) => ({
  type: "watch-widget",
  name: "DougWatchWidgets",
  displayName: "DougBot",
  bundleIdentifier: ".watchkitapp.widgets",
  deploymentTarget: "10.0",
  frameworks: ["SwiftUI", "WidgetKit", "AppIntents"],
  entitlements: {
    "com.apple.security.application-groups": [`group.${config.ios.bundleIdentifier}`],
  },
  // The stage and the green of the identity (apps/mobile/src/brand/tokens.ts).
  colors: { $accent: "#9CFA05", $widgetBackground: "#0A0A0A" },
});
