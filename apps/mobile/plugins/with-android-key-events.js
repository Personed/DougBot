/**
 * Expo config plugin: hardware keyboard events on Android. React Native can dispatch W3C key events from a
 * focused view, behind `enableKeyEvents`; live block sliders use them so DPAD arrows adjust the value instead of
 * only moving focus away, and `enableImperativeFocus` lets them take focus back. React Native's generated entry point
 * applies the release defaults inside `loadReactNative` before an app gets a hook, so the injected code replaces them
 * once before the runtime is used, delegates every other flag to that same release provider and logs whether anything
 * was read first. The generated native project is never committed, so the override is written here.
 */
const { withMainApplication } = require("expo/config-plugins");

const MARK = "// talos: hardware key events for focusable controls";

function withHardwareKeyEvents(contents) {
  if (contents.includes(MARK)) return contents;
  const imports =
    "import android.util.Log\n" +
    "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags\n" +
    "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsProvider\n" +
    "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsOverrides_RNOSS_Canary_Android\n" +
    "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsOverrides_RNOSS_Experimental_Android\n" +
    "import com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsOverrides_RNOSS_Stable_Android\n";
  if (!contents.includes("import expo.modules.ApplicationLifecycleDispatcher")) {
    throw new Error("with-android-key-events: Expo application imports not found");
  }
  let out = contents.replace(
    "import expo.modules.ApplicationLifecycleDispatcher",
    `${imports}\nimport expo.modules.ApplicationLifecycleDispatcher`,
  );
  const line = "    loadReactNative(this)";
  if (!out.includes(line)) throw new Error("with-android-key-events: loadReactNative call not found");
  out = out.replace(
    line,
    `${line}\n    ${MARK}\n    val releaseDefaults: ReactNativeFeatureFlagsProvider = when (DefaultNewArchitectureEntryPoint.releaseLevel) {\n      ReleaseLevel.EXPERIMENTAL -> ReactNativeFeatureFlagsOverrides_RNOSS_Experimental_Android()\n      ReleaseLevel.CANARY -> ReactNativeFeatureFlagsOverrides_RNOSS_Canary_Android()\n      else -> ReactNativeFeatureFlagsOverrides_RNOSS_Stable_Android()\n    }\n    val accessedFlags = ReactNativeFeatureFlags.dangerouslyForceOverride(object : ReactNativeFeatureFlagsProvider by releaseDefaults {\n      override fun enableKeyEvents(): Boolean = true\n      override fun enableImperativeFocus(): Boolean = true\n    })\n    if (accessedFlags != null) Log.w("TalosFeatureFlags", "key events override after reads: $accessedFlags")`,
  );
  return out;
}

module.exports = (config) =>
  withMainApplication(config, (cfg) => {
    if (cfg.modResults.language !== "kt") throw new Error("with-android-key-events: expected a Kotlin MainApplication");
    cfg.modResults.contents = withHardwareKeyEvents(cfg.modResults.contents);
    return cfg;
  });

module.exports.withHardwareKeyEvents = withHardwareKeyEvents;
