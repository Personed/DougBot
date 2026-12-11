import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { glassHeaderOptions } from "../../src/lib/nav";
import {
  androidGlassBarTint,
  barTint,
  bottomEdgeGlowLook,
  glassInk,
  headerCarbonLook,
  STAGE_AMBIENT_SHADER,
  stageAmbientUniforms,
  stageLook,
} from "../../src/ui/glass-look";
import {
  BOTTOM_GLOW_CYCLE_MS,
  BOTTOM_GLOW_HALF_MS,
  bottomEdgeBeamGeometry,
  CARBON_HEADER_SHADER,
  carbonHeaderUniforms,
  HEADER_OVERSCROLL,
  headerBackdropHeight,
  IOS_TAB_PILL_SEARCH_RIGHT_INSET,
  IOS_TAB_PILL_SIDE_INSET,
  TOP_BOTTOM,
  TOP_GAP,
  TOP_ROW,
  tabBarUnderGlowLayout,
  tabHeaderHeight,
} from "../../src/ui/motion/header-polish";

const mobileFile = (rel: string) => readFileSync(join(import.meta.dir, "../..", rel), "utf8");

/** WCAG relative luminance for an RGB triple (0..255). */
function luminance(rgb: readonly [number, number, number]): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of an `rgba(...)` or `#rrggbb` foreground composited over an opaque RGB background. */
function contrastOn(fgCss: string, bg: readonly [number, number, number]): number {
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 1;
  if (fgCss.startsWith("#")) {
    r = Number.parseInt(fgCss.slice(1, 3), 16);
    g = Number.parseInt(fgCss.slice(3, 5), 16);
    b = Number.parseInt(fgCss.slice(5, 7), 16);
  } else {
    const nums = (fgCss.match(/[\d.]+/g) ?? []).map(Number);
    [r = 0, g = 0, b = 0, a = 1] = nums;
  }
  const blended: [number, number, number] = [a * r + (1 - a) * bg[0], a * g + (1 - a) * bg[1], a * b + (1 - a) * bg[2]];
  const [hi, lo] = [luminance(blended), luminance(bg)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("tab header top breathing room & backdrop geometry", () => {
  test("adds 12 pt above and below the header row consistently and guards invalid insets", () => {
    expect(TOP_GAP).toBe(12);
    expect(TOP_ROW).toBe(40);
    expect(TOP_BOTTOM).toBe(12);
    expect(tabHeaderHeight(52)).toBe(116);
    expect(tabHeaderHeight(0)).toBe(64);
    expect(tabHeaderHeight(-10)).toBe(64);
    expect(tabHeaderHeight(Number.NaN)).toBe(64);
  });

  test("backdrop covers down past the daily card when present, and past the title row otherwise", () => {
    const withDaily = headerBackdropHeight(52, true);
    const withoutDaily = headerBackdropHeight(52, false);
    expect(withDaily).toBeGreaterThan(withoutDaily);
    expect(withDaily).toBeGreaterThan(tabHeaderHeight(52) + 80);
    expect(withoutDaily).toBeGreaterThan(tabHeaderHeight(52) + 50);
  });

  test("carbon header shader uniforms are always finite and non-NaN", () => {
    expect(CARBON_HEADER_SHADER).toContain("half4 main(float2 p)");
    for (const scheme of ["dark", "light"] as const) {
      for (const [w, h, ov] of [
        [390, 220, HEADER_OVERSCROLL],
        [0, 0, 0],
        [-100, -50, -20],
        [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN],
      ] as const) {
        const u = carbonHeaderUniforms(scheme, w, h, ov);
        const flat = [
          ...u.uSize,
          u.uOverscroll,
          u.uVisibleH,
          ...u.uBase,
          ...u.uWeaveLight,
          ...u.uWeaveDark,
          ...u.uGlow,
          ...u.uStage,
        ];
        expect(flat.every((n) => typeof n === "number" && Number.isFinite(n))).toBe(true);
        expect(u.uSize[0]).toBeGreaterThan(0);
        expect(u.uSize[1]).toBeGreaterThan(0);
        expect(u.uVisibleH).toBeGreaterThan(0);
        expect(u.uOverscroll).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe("dark and light theme tokens & AA contrast", () => {
  test("header carbon + green glow keeps AA (>= 4.5:1) for title, subtitle and daily card in dark and light", () => {
    const smooth = (t: number) => {
      const c = Math.max(0, Math.min(1, t));
      return c * c * (3 - 2 * c);
    };
    const headerGlowWeight = (x: number, y: number, w: number, vh: number) => {
      const gx = x / (w * 1.2);
      const gy = y / (vh * 0.9);
      const coreSoft = smooth(1 - Math.hypot(gx, gy) / 0.6);
      const ax = x / (w * 1.05);
      const ay = y / (vh * 1.15);
      const haloSoft = smooth(1 - Math.hypot(ax, ay) / 0.92);
      return Math.min(1, coreSoft * 0.65 + haloSoft * 0.35);
    };
    for (const scheme of ["dark", "light"] as const) {
      const carbon = headerCarbonLook(scheme);
      const ink = glassInk(scheme);
      // Sample the header text region (~52 pt from left, ~76 pt from top on a 390 x 228 backdrop),
      // where the workspace title and "TALOS" subtitle sit over the carbon weave + top-left glow.
      const base = carbon.baseRgb.map((c) => c * 255) as [number, number, number];
      const glowRgb = carbon.glow.slice(0, 3).map((c) => c * 255) as [number, number, number];
      const glowAlpha = carbon.glow[3] * headerGlowWeight(52, 76, 390, 228);
      const textBg: [number, number, number] = [
        base[0] * (1 - glowAlpha) + glowRgb[0] * glowAlpha,
        base[1] * (1 - glowAlpha) + glowRgb[1] * glowAlpha,
        base[2] * (1 - glowAlpha) + glowRgb[2] * glowAlpha,
      ];
      // Worst-case pixel right at the top-left corner (full glow alpha over base).
      const cornerBg: [number, number, number] = [
        base[0] * (1 - carbon.glow[3]) + glowRgb[0] * carbon.glow[3],
        base[1] * (1 - carbon.glow[3]) + glowRgb[1] * carbon.glow[3],
        base[2] * (1 - carbon.glow[3]) + glowRgb[2] * carbon.glow[3],
      ];
      expect(contrastOn(ink.ink, cornerBg)).toBeGreaterThanOrEqual(7);
      expect(contrastOn(ink.ink, textBg)).toBeGreaterThanOrEqual(7);
      expect(contrastOn(ink.ink3, textBg)).toBeGreaterThanOrEqual(4.5);
      // Dual-layer focal glow reaches gently into the daily/decisions card region (~60 pt, 145 pt).
      expect(headerGlowWeight(60, 145, 390, 228)).toBeGreaterThan(0);
    }
  });

  test("bottom edge glow has distinct dark and light palettes with transparent ends and bright center", () => {
    const dark = bottomEdgeGlowLook("dark");
    const light = bottomEdgeGlowLook("light");
    expect(dark.line[0]).toMatch(/, 0\)$/);
    expect(dark.line[4]).toMatch(/, 0\)$/);
    expect(light.line[0]).toMatch(/, 0\)$/);
    expect(light.line[4]).toMatch(/, 0\)$/);
    expect(dark.line[2]).not.toBe(light.line[2]);
    expect(BOTTOM_GLOW_CYCLE_MS).toBe(5000);
    expect(BOTTOM_GLOW_HALF_MS).toBe(2500);
  });
});

describe("bottom edge beam geometry & platform tab bar layout", () => {
  test("computes finite beam travel with centered rest position and handles invalid widths", () => {
    const g = bottomEdgeBeamGeometry(358, 0.1);
    expect(g.insetX).toBeCloseTo(35.8, 3);
    expect(g.trackWidth).toBeCloseTo(286.4, 3);
    expect(g.beamWidth).toBeGreaterThan(0);
    expect(g.travel).toBeGreaterThan(0);
    // Beam stays strictly inside `[0, trackWidth]` across its entire travel so ends always feather to zero alpha.
    expect(g.startX).toBeGreaterThanOrEqual(0);
    expect(g.startX + g.travel + g.beamWidth).toBeLessThanOrEqual(g.trackWidth + 1e-6);
    // Centered rest position puts the beam center dead in the middle of the track.
    expect(g.restX + g.beamWidth / 2).toBeCloseTo(g.trackWidth / 2, 5);

    for (const bad of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      const z = bottomEdgeBeamGeometry(bad, Number.NaN);
      expect(Object.values(z).every((n) => Number.isFinite(n))).toBe(true);
      expect(z.trackWidth).toBe(0);
    }
  });

  test("draws the subtle under-bar glow only behind floating native tabs (iOS 26+ and web), reserving room for iOS 26 detached Search", () => {
    const withSearch = {
      bottom: 12,
      leftInset: IOS_TAB_PILL_SIDE_INSET,
      rightInset: IOS_TAB_PILL_SEARCH_RIGHT_INSET,
      insetFraction: 0.12,
    };
    const withoutSearch = {
      bottom: 12,
      leftInset: IOS_TAB_PILL_SIDE_INSET,
      rightInset: IOS_TAB_PILL_SIDE_INSET,
      insetFraction: 0.12,
    };

    expect(withSearch.rightInset).toBeGreaterThan(withSearch.leftInset);
    expect(withoutSearch.rightInset).toBe(withoutSearch.leftInset);

    expect(tabBarUnderGlowLayout("ios", "26.0")).toEqual(withSearch);
    expect(tabBarUnderGlowLayout("ios", "26.0", true)).toEqual(withSearch);
    expect(tabBarUnderGlowLayout("ios", "27.0", true)).toEqual(withSearch);
    expect(tabBarUnderGlowLayout("ios", "26.0", false)).toEqual(withoutSearch);
    expect(tabBarUnderGlowLayout("ios", "27.0", false)).toEqual(withoutSearch);

    expect(tabBarUnderGlowLayout("ios", "18.4")).toBeNull();
    expect(tabBarUnderGlowLayout("ios", "18.4", false)).toBeNull();
    expect(tabBarUnderGlowLayout("android", 35)).toBeNull();
    expect(tabBarUnderGlowLayout("android", 35, false)).toBeNull();

    const web = { bottom: 14, leftInset: 12, rightInset: 12, insetFraction: 0.12 };
    expect(tabBarUnderGlowLayout("web", "")).toEqual(web);
    expect(tabBarUnderGlowLayout("web", "", true)).toEqual(web);
    expect(tabBarUnderGlowLayout("web", "", false)).toEqual(web);
  });

  test("keeps finite beam travel strictly within the shortened iOS 26 pill width without bleeding under the Search circle", () => {
    const layout = tabBarUnderGlowLayout("ios", "26.0", true);
    expect(layout).not.toBeNull();
    if (!layout) return;

    for (const screenWidth of [320, 375, 390, 428]) {
      const pillWidth = screenWidth - layout.leftInset - layout.rightInset;
      const g = bottomEdgeBeamGeometry(pillWidth, layout.insetFraction);
      expect(Object.values(g).every((n) => Number.isFinite(n))).toBe(true);
      expect(g.trackWidth).toBeGreaterThan(0);
      expect(g.beamWidth).toBeGreaterThan(0);
      expect(g.travel).toBeGreaterThan(0);

      const minScreenX = layout.leftInset + g.insetX + g.startX;
      const maxScreenX = layout.leftInset + g.insetX + g.startX + g.travel + g.beamWidth;
      expect(minScreenX).toBeGreaterThanOrEqual(layout.leftInset);
      expect(maxScreenX).toBeLessThanOrEqual(screenWidth - layout.rightInset + 1e-6);
    }
  });
});

describe("performance, animation lifecycle, and safety guards", () => {
  test("HeaderCarbonBackdrop is completely static with no timers, animations, or BlurView", () => {
    const src = mobileFile("src/ui/HeaderCarbonBackdrop.tsx");
    expect(src).toContain("Skia.RuntimeEffect.Make(CARBON_HEADER_SHADER)");
    for (const forbidden of [
      "useSharedValue",
      "useFrameCallback",
      "withRepeat",
      "withTiming",
      "setInterval",
      "setTimeout",
      "BlurView",
      "boxShadow",
    ]) {
      expect(src).not.toContain(forbidden);
    }
  });

  test("BottomEdgeGlow runs on UI thread via Reanimated, pauses off-screen/background, respects Reduce Motion", () => {
    const src = mobileFile("src/ui/motion/BottomEdgeGlow.tsx");
    expect(src).toContain("withRepeat(");
    expect(src).toContain("withTiming(");
    expect(src).toContain("cancelAnimation(progress)");
    expect(src).toContain("useStillMotion(");
    expect(src).toContain("useAppActive()");
    for (const forbidden of ["setInterval", "setTimeout", "BlurView", "boxShadow", "requestAnimationFrame"]) {
      expect(src).not.toContain(forbidden);
    }
  });

  test("all tab screens, launch splash, daily card, and tab bar are wired consistently", () => {
    const tab = mobileFile("src/features/shell/TabScreen.tsx");
    expect(tab).toContain("tabHeaderHeight(safe.top)");
    expect(tab).toContain("safe.top + TOP_GAP");
    expect(tab).toContain("paddingBottom: TOP_BOTTOM");
    expect(tab).toContain("useReducedTransparency()");
    expect(tab).toContain("<Glass");
    expect(tab).toContain("tint={barTint(scheme, true)}");
    expect(tab).toContain("androidGlassBarTint(scheme)");
    expect(tab).not.toContain("{ backgroundColor: barTint(scheme, false) }");
    // All tab screens sit directly on the clean Stage ambient surface without carbon-fiber weave texture.
    expect(tab).not.toContain("<HeaderCarbonBackdrop");
    expect(tab).toContain("<BottomEdgeGlow");
    expect(tab).toContain("tabBarUnderGlowLayout");
    expect(tab).toContain("searchTabShown");
    expect(tab).toContain("underBarGlow.leftInset");
    expect(tab).toContain("underBarGlow.rightInset");
    expect(tab).not.toContain("BlurView");

    const splash = mobileFile("src/features/launch/LaunchSplash.tsx");
    expect(splash).toContain("insets.top + TOP_GAP + (TOP_ROW - HEADER_LOGO) / 2");

    const daily = mobileFile("src/features/chats/HomeDailyBar.tsx");
    expect(daily).toContain("<BottomEdgeGlow");
    expect(daily).toContain("dailyCardFill");
    expect(daily).not.toContain("boxShadow");

    // NativeTabs remains completely untouched (system native bar, no custom bar or overlay in _layout).
    const tabsLayout = mobileFile("app/(app)/(tabs)/_layout.tsx");
    expect(tabsLayout).toContain("<NativeTabs");
    expect(tabsLayout).not.toContain("BottomEdgeGlow");
  });
});

describe("frosted glass header bars (tab and chat)", () => {
  test("glassHeaderOptions configures frosted material blur on iOS, translucent tint on Android, and backdrop blur on web", () => {
    for (const scheme of ["dark", "light"] as const) {
      const material = scheme === "dark" ? "systemChromeMaterialDark" : "systemChromeMaterialLight";

      const ios26 = glassHeaderOptions(scheme, "ios", "26.0");
      expect(ios26).toEqual({
        headerTransparent: true,
        headerShadowVisible: false,
        headerStyle: { backgroundColor: "transparent" },
        headerBlurEffect: material,
        scrollEdgeEffects: { top: "hidden", bottom: "hidden", left: "hidden", right: "hidden" },
      });

      const ios18 = glassHeaderOptions(scheme, "ios", "18.4");
      expect(ios18).toEqual({
        headerTransparent: true,
        headerShadowVisible: false,
        headerStyle: { backgroundColor: "transparent" },
        headerBlurEffect: material,
      });
      expect(ios18.scrollEdgeEffects).toBeUndefined();

      const android = glassHeaderOptions(scheme, "android", 35);
      expect(android).toEqual({
        headerTransparent: true,
        headerShadowVisible: false,
        headerStyle: { backgroundColor: androidGlassBarTint(scheme) },
      });
      expect(android.headerBlurEffect).toBeUndefined();

      const web = glassHeaderOptions(scheme, "web", "");
      expect(web).toEqual({
        headerTransparent: true,
        headerShadowVisible: false,
        headerStyle: { backgroundColor: barTint(scheme, true), backdropFilter: "blur(16px) saturate(180%)" },
      });
    }
  });

  test("chat route and screen keep frosted glass options and safe top bar inset", () => {
    const layout = mobileFile("app/(app)/_layout.tsx");
    expect(layout).toContain("const glassPushed = useGlassPushedOptions();");
    expect(layout).toContain('<Stack.Screen name="chat/[channelId]" options={{ ...pushed, ...glassPushed }} />');

    const chat = mobileFile("src/features/chat/ChatScreen.tsx");
    expect(chat).toContain("const iosBarHeight = useClearBarTop();");
    expect(chat).toContain('const headerHeight = peeking ? 0 : Platform.OS === "ios" ? iosBarHeight : barHeight;');
    expect(chat).toContain("<PushedHeader title={pill ?? title} glass actions={barActionsShown} />");
    expect(chat).not.toContain("BlurView");

    const parts = mobileFile("src/features/shared/parts.tsx");
    expect(parts).toContain("glassHeaderOptions(scheme, Platform.OS, Platform.Version)");
    expect(parts).not.toContain("BlurView");
  });
});

describe("pull to refresh moves only the Doug", () => {
  test("the carbon backdrop is outside the list, goes up with a scroll and stays still on a pull", async () => {
    const { backdropShift } = await import("../../src/ui/motion/header-polish");
    expect(backdropShift(0)).toBe(0);
    expect(backdropShift(-120)).toBe(0);
    expect(backdropShift(80)).toBe(-80);
    expect(backdropShift(Number.NaN)).toBe(0);
    const tab = mobileFile("src/features/shell/TabScreen.tsx");
    const list = tab.slice(tab.indexOf("<Animated.ScrollView\n"), tab.indexOf("</Animated.ScrollView>"));
    expect(list).not.toContain("<HeaderCarbonBackdrop");
  });
});

describe("stage ambient glows (top-left green & bottom-right silver)", () => {
  const smooth = (t: number) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };

  test("STAGE_AMBIENT_SHADER compiles cleanly as SkSL text and uniforms are always finite and non-NaN", () => {
    expect(STAGE_AMBIENT_SHADER).toContain("half4 main(float2 p)");
    for (const scheme of ["dark", "light"] as const) {
      for (const [w, h] of [
        [390, 844],
        [0, 0],
        [-100, -50],
        [Number.NaN, Number.POSITIVE_INFINITY],
      ] as const) {
        const u = stageAmbientUniforms(scheme, w, h);
        const flat = [
          ...u.uSize,
          ...u.uBase,
          ...u.uTopLeftGlow,
          ...u.uTopLeftRadii,
          ...u.uBottomRightGlow,
          ...u.uBottomRightRadii,
        ];
        expect(flat.every((n) => typeof n === "number" && Number.isFinite(n))).toBe(true);
        expect(u.uSize[0]).toBeGreaterThan(0);
        expect(u.uSize[1]).toBeGreaterThan(0);
        for (const r of [...u.uTopLeftRadii, ...u.uBottomRightRadii]) {
          expect(r).toBeGreaterThan(0);
          expect(r).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  test("stage glow tokens stay bounded, non-invasive mid-list, and keep AA/AAA contrast", () => {
    for (const scheme of ["dark", "light"] as const) {
      const look = stageLook(scheme);
      const ink = glassInk(scheme);
      const base = look.baseRgb.map((v) => v * 255) as [number, number, number];
      expect(look.topLeftGreen.rgba[3]).toBeGreaterThan(0);
      expect(look.topLeftGreen.rgba[3]).toBeLessThanOrEqual(0.22);
      expect(look.bottomRightSilver.rgba[3]).toBeGreaterThan(0);
      expect(look.bottomRightSilver.rgba[3]).toBeLessThanOrEqual(scheme === "dark" ? 0.16 : 0.8);
      expect(look.topLeftGreen.fallback[2]).toMatch(/, 0\)$/);
      expect(look.bottomRightSilver.fallback[2]).toMatch(/, 0\)$/);

      const w = 390;
      const h = 844;
      const sample = (x: number, y: number): [number, number, number] => {
        const gx = x / (w * look.topLeftGreen.radii[0]);
        const gy = y / (h * look.topLeftGreen.radii[1]);
        const ga = look.topLeftGreen.rgba[3] * smooth(1 - Math.hypot(gx, gy));
        const sx = (w - x) / (w * look.bottomRightSilver.radii[0]);
        const sy = (h - y) / (h * look.bottomRightSilver.radii[1]);
        const sa = look.bottomRightSilver.rgba[3] * smooth(1 - Math.hypot(sx, sy));
        const greenRgb = look.topLeftGreen.rgba.slice(0, 3).map((v) => v * 255) as [number, number, number];
        const silverRgb = look.bottomRightSilver.rgba.slice(0, 3).map((v) => v * 255) as [number, number, number];
        return [0, 1, 2].map((i) => {
          const withGreen = (base[i] ?? 0) * (1 - ga) + (greenRgb[i] ?? 0) * ga;
          return withGreen * (1 - sa) + (silverRgb[i] ?? 0) * sa;
        }) as [number, number, number];
      };

      // Top-left green glow reaches behind the decisions card at (60, 150) and keeps high contrast in header text.
      const cardGx = 60 / (w * look.topLeftGreen.radii[0]);
      const cardGy = 150 / (h * look.topLeftGreen.radii[1]);
      expect(smooth(1 - Math.hypot(cardGx, cardGy))).toBeGreaterThan(0);
      expect(contrastOn(ink.ink, sample(0, 0))).toBeGreaterThanOrEqual(7);
      expect(contrastOn(ink.ink, sample(52, 76))).toBeGreaterThanOrEqual(7);
      expect(contrastOn(ink.ink3, sample(52, 76))).toBeGreaterThanOrEqual(4.5);

      // Middle of the list stays pure stage without glow wash.
      const midSx = (w - 195) / (w * look.bottomRightSilver.radii[0]);
      const midSy = (h - 422) / (h * look.bottomRightSilver.radii[1]);
      expect(Math.hypot(midSx, midSy)).toBeGreaterThan(1);
      expect(sample(195, 422)).toEqual(base);

      // Bottom-right silver glow sits behind the floating search/tab region and preserves AA/AAA text contrast.
      const cornerBg = sample(w, h);
      expect(contrastOn(ink.ink, cornerBg)).toBeGreaterThanOrEqual(7);
      expect(contrastOn(ink.ink3, cornerBg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("Stage.tsx uses full-bleed elliptical radial glows with zero Skia canvas, timers, animations, BlurView, or boxShadow", () => {
    const stage = mobileFile("src/ui/Stage.tsx");
    expect(stage).toContain("<RadialGradient");
    expect(stage).toContain("stageRadialStops");
    expect(stage).toContain("radial-gradient(");
    expect(stage).toContain('pointerEvents="none"');
    for (const forbidden of [
      "<Canvas",
      "Skia.RuntimeEffect",
      "useWindowDimensions",
      "useSharedValue",
      "useFrameCallback",
      "withRepeat",
      "withTiming",
      "setInterval",
      "setTimeout",
      "BlurView",
      "boxShadow",
    ]) {
      expect(stage).not.toContain(forbidden);
    }
  });
});
