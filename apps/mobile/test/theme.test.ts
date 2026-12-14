import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import appConfig from "../app.config";
import { CORES_BOTS } from "../src/brand/tokens";
import { CURTAIN } from "../src/features/launch/curtain";
import { contrastRatio } from "../src/lib/nav";
import { accentInk, appColors } from "../src/ui/palette";
import {
  nativeColorSchemeFor,
  parseThemePreference,
  readThemePreference,
  resolveThemeScheme,
  saveThemePreference,
  THEME_PREFERENCES,
} from "../src/ui/theme-pref";

const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");

describe("theme preference resolution and persistence", () => {
  test("parses stored preferences and falls back to system for missing or invalid values", () => {
    expect(parseThemePreference("system")).toBe("system");
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("dark")).toBe("dark");
    expect(parseThemePreference(null)).toBe("system");
    expect(parseThemePreference(undefined)).toBe("system");
    expect(parseThemePreference("auto")).toBe("system");
    expect(parseThemePreference("")).toBe("system");
  });

  test("resolves effective scheme from preference and OS color scheme", () => {
    expect(resolveThemeScheme("system", "dark")).toBe("dark");
    expect(resolveThemeScheme("system", "light")).toBe("light");
    expect(resolveThemeScheme("system", null)).toBe("light");
    expect(resolveThemeScheme("system", undefined)).toBe("light");
    expect(resolveThemeScheme("light", "dark")).toBe("light");
    expect(resolveThemeScheme("light", "light")).toBe("light");
    expect(resolveThemeScheme("dark", "light")).toBe("dark");
    expect(resolveThemeScheme("dark", "dark")).toBe("dark");
  });

  test("maps preference to React Native Appearance.setColorScheme override", () => {
    expect(nativeColorSchemeFor("system")).toBe("auto");
    expect(nativeColorSchemeFor("light")).toBe("light");
    expect(nativeColorSchemeFor("dark")).toBe("dark");
  });

  test("reads and saves preference synchronously across restarts", () => {
    const store = new Map<string, string>();
    const asyncWrites: Array<[string, string]> = [];
    const readSync = (key: string) => store.get(key) ?? null;
    const writeSync = (key: string, value: string) => {
      store.set(key, value);
    };
    const writeAsync = async (key: string, value: string) => {
      asyncWrites.push([key, value]);
    };

    expect(readThemePreference(readSync)).toBe("system");
    for (const pref of THEME_PREFERENCES) {
      saveThemePreference(pref, writeSync, writeAsync);
      expect(readThemePreference(readSync)).toBe(pref);
    }
    expect(asyncWrites).toEqual([
      ["theme", "system"],
      ["theme", "light"],
      ["theme", "dark"],
    ]);
  });

  test("account sheet places Aparência segmented control right above Sair and theme syncs native layers", () => {
    const sheet = src("features/shell/SettingsSheet.tsx");
    const appearanceAt = sheet.indexOf('t("mobile.me.appearance")');
    const segmentedAt = sheet.indexOf("<Segmented");
    const signOutAt = sheet.indexOf('key="signOut"');
    expect(appearanceAt).toBeGreaterThan(0);
    expect(segmentedAt).toBeGreaterThan(appearanceAt);
    expect(signOutAt).toBeGreaterThan(segmentedAt);

    const theme = src("ui/theme.tsx");
    expect(theme).toContain("readThemePreference(readValueSync");
    expect(theme).toContain("Appearance.setColorScheme");
    expect(theme).toContain("SystemUI.setBackgroundColorAsync");

    const storage = src("lib/storage.ts");
    expect(storage).toContain("STORED.theme");
    expect(storage).toContain("DEVICE_PREFS");
  });

  test("splash launch matches frame 1 of the Vidro Lima curtain in both themes to prevent launch flash", () => {
    const config = appConfig({ config: {} } as never);
    const splash = config.plugins?.find((p) => Array.isArray(p) && p[0] === "expo-splash-screen") as
      | [string, { imageWidth: number; backgroundColor: string; dark: { backgroundColor: string } }]
      | undefined;
    expect(splash?.[1].imageWidth).toBe(CURTAIN.splashHead);
    expect(splash?.[1].backgroundColor).toBe("#D97706");
    expect(splash?.[1].dark.backgroundColor).toBe("#D97706");
  });
});

describe("light mode contrast tokens", () => {
  test("every core light ink token passes WCAG AA 4.5:1 on the stage and raised cards", () => {
    const light = appColors("light");
    for (const surface of [light.bg, light.raised]) {
      expect(contrastRatio(light.ink, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light.ink2, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light.muted, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light.faint, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light.greenText, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light.amber, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light.danger, surface)).toBeGreaterThanOrEqual(4.5);
    }
    // Badge/chip text on attention and warning fills must stay >= 4.5:1 in both themes.
    for (const scheme of ["light", "dark"] as const) {
      const c = appColors(scheme);
      expect(contrastRatio(c.onAttention, c.attention)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.onWarn, c.warn)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("accentInk makes every bot color AA readable as text in light mode and preserves it in dark", () => {
    const light = appColors("light");
    for (const hex of Object.values(CORES_BOTS)) {
      expect(accentInk(hex, "dark")).toBe(hex);
      const readable = accentInk(hex, "light");
      expect(contrastRatio(readable, light.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(readable, light.raised)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
