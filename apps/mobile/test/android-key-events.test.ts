import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The config plugin is plain CommonJS (expo prebuild loads it); only its pure part is tested here.
const { withHardwareKeyEvents } = require("../plugins/with-android-key-events") as {
  withHardwareKeyEvents: (contents: string) => string;
};

const TEMPLATE = `package app.talos.development

import android.app.Application
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint

import expo.modules.ApplicationLifecycleDispatcher

class MainApplication : Application() {
  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }
}
`;

describe("Android hardware key events", () => {
  test("enables React Native key events after SoLoader loads and before the runtime is used", () => {
    const out = withHardwareKeyEvents(TEMPLATE);
    expect(out).toContain("import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags");
    expect(out).toContain("ReactNativeFeatureFlagsProvider by releaseDefaults");
    expect(out).toContain("override fun enableKeyEvents(): Boolean = true");
    expect(out).toContain("override fun enableImperativeFocus(): Boolean = true");
    expect(out).toContain("ReactNativeFeatureFlags.dangerouslyForceOverride");
    expect(out.indexOf("loadReactNative(this)")).toBeLessThan(
      out.indexOf("ReactNativeFeatureFlags.dangerouslyForceOverride"),
    );
    expect(out.indexOf("ReactNativeFeatureFlags.dangerouslyForceOverride")).toBeLessThan(
      out.indexOf("ApplicationLifecycleDispatcher.onApplicationCreate"),
    );
  });

  test("runs twice without adding twice", () => {
    const once = withHardwareKeyEvents(TEMPLATE);
    expect(withHardwareKeyEvents(once)).toBe(once);
  });

  test("is wired into prebuild and refuses a MainApplication it does not recognize", () => {
    expect(readFileSync(join(import.meta.dir, "../app.config.ts"), "utf8")).toContain(
      "./plugins/with-android-key-events",
    );
    expect(() => withHardwareKeyEvents("class MainApplication")).toThrow("imports");
  });
});
