/**
 * Expo config plugin: the local network keys of Info.plist, in our words. expo-dev-client (expo-dev-launcher) adds
 * `NSBonjourServices` (`_expo._tcp`) and a usage text that says "Expo Dev Launcher uses the local network…" to
 * every variant, and a store build carried them. Only the development variant discovers Metro servers.
 * - development: left as the launcher made them.
 * - preview, production: no Bonjour services (the app browses for none). A person may point the app at a server of
 *   their own on a home or office network (https, a private address or a `.local` name), and iOS then asks for local
 *   network access, so the description stays, in the app's own words: `NSLocalNetworkUsageDescription` in
 *   assets/locales/*.json (every ready language), `LOCAL_NETWORK_USE` as the base text.
 */
const { withInfoPlist } = require("expo/config-plugins");

const LOCAL_NETWORK_USE = "To connect to a TALOS server of your own on your home or office network.";

/** The plist after this plugin (pure): a new object, the input untouched. */
function withoutDevLauncherKeys(plist, variant) {
  const out = { ...plist };
  if (variant === "development") return out;
  delete out.NSBonjourServices;
  out.NSLocalNetworkUsageDescription = LOCAL_NETWORK_USE;
  return out;
}

module.exports = function withLocalNetwork(config, props = {}) {
  const variant = props.variant ?? process.env.APP_VARIANT ?? "production";
  return withInfoPlist(config, (c) => {
    c.modResults = withoutDevLauncherKeys(c.modResults, variant);
    return c;
  });
};
module.exports.withoutDevLauncherKeys = withoutDevLauncherKeys;
module.exports.LOCAL_NETWORK_USE = LOCAL_NETWORK_USE;
