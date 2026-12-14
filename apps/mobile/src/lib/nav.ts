import { light } from "@talos/tokens";
import { androidGlassBarTint, barTint } from "../ui/glass-look";
import type { Scheme } from "../ui/palette";

/**
 * Pure helpers for the native navigation (tab bar, headers, sheets). No React Native imports, so the
 * unit tests can load them.
 */

/** The text of a tab's badge: nothing at zero, the count up to 99, then "99+". */
export function tabBadge(count: number): string | undefined {
  if (!Number.isFinite(count) || count <= 0) return undefined;
  return count > 99 ? "99+" : String(Math.floor(count));
}

/**
 * iOS before 26 has no Liquid Glass: a transparent native header needs a blur of its own there.
 * `version` is `Platform.Version` (a string like "18.4" on iOS, the API level number on Android).
 */
export function needsHeaderBlur(os: string, version: string | number): boolean {
  if (os !== "ios") return false;
  const major = Number.parseInt(String(version), 10);
  return Number.isFinite(major) && major < 26;
}

export { contrastRatio } from "@talos/ui/sky/math";

/**
 * The unread badge of the tab bar: a classic red with white text in both themes. iOS always draws badge
 * text in white (UIKit has no text color for tab badges), so the background must be dark enough for it;
 * the light theme's danger red is, and it stays legible on the dark bar too.
 */
export const TAB_BADGE = { background: light.danger, text: "#ffffff" } as const;

/** A quick double tap's two presses fall within this. */
export const AGAIN_MS = 600;

/**
 * `push` that takes the same screen pushed again within `AGAIN_MS` as the same tap (a double tap): it goes once, so
 * Back never shows that screen again. Another screen, or the same one later, goes as asked.
 */
export function pushOnce<A extends unknown[]>(push: (...args: A) => void, now: () => number = Date.now) {
  let last: { to: string; at: number } | null = null;
  return (...args: A) => {
    const to = JSON.stringify(args[0]);
    const at = now();
    if (last && last.to === to && at - last.at < AGAIN_MS) return;
    last = { to, at };
    push(...args);
  };
}

/** An iPhone's navigation bar under the status bar, in points. */
export const IOS_NAV_BAR = 44;

/**
 * Where a screen's own top content starts under a clear iOS bar: the bar's height as the stack reports it, but never
 * less than the status bar and a bar. On a pushed screen the stack has reported 0 (seen on iOS 26 under the clear,
 * scroll-under bar), which laid the screen's tabs behind the status bar and the back button. Elsewhere 0: Android's
 * bar is opaque and already holds its room.
 */
export function clearBarTop(os: string, reported: number, insetTop: number): number {
  if (os !== "ios") return 0;
  return Math.max(Number.isFinite(reported) ? reported : 0, insetTop + IOS_NAV_BAR);
}

export interface GlassHeaderBarOptions {
  headerTransparent: true;
  headerShadowVisible: false;
  headerStyle: { backgroundColor: string; backdropFilter?: string };
  headerBlurEffect?: "systemChromeMaterialDark" | "systemChromeMaterialLight";
  scrollEdgeEffects?: { top: "hidden"; bottom: "hidden"; left: "hidden"; right: "hidden" };
}

/**
 * Navigation bar options for pushed screens with frosted glass over scroll-under content (conversations):
 * transparent background + native material blur on iOS (hiding overlapping iOS 26 scrollEdgeEffects),
 * translucent tint on Android where native header blur is unavailable, and backdrop-filter blur on web.
 */
export function glassHeaderOptions(scheme: Scheme, os: string, version: string | number): GlassHeaderBarOptions {
  const base = {
    headerTransparent: true as const,
    headerShadowVisible: false as const,
    headerStyle: { backgroundColor: "transparent" },
  };
  if (os === "android") {
    return { ...base, headerStyle: { backgroundColor: androidGlassBarTint(scheme) } };
  }
  if (os === "web") {
    return {
      ...base,
      headerStyle: { backgroundColor: barTint(scheme, true), backdropFilter: "blur(16px) saturate(180%)" },
    };
  }
  const isLiquidGlass = os === "ios" && !needsHeaderBlur(os, version);
  return {
    ...base,
    headerBlurEffect: scheme === "dark" ? "systemChromeMaterialDark" : "systemChromeMaterialLight",
    ...(isLiquidGlass
      ? { scrollEdgeEffects: { top: "hidden", bottom: "hidden", left: "hidden", right: "hidden" } }
      : null),
  };
}
