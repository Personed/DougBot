import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  iosCompactTabLabel,
  iosTabLabelSize,
  nativeTabBarChrome,
  tabLabelSize,
  tabTriggerAccessibilityLabel,
} from "../../src/features/shell/places";

const PT = ["Conversas", "Gestão", "Revisão", "Ferramentas"];
/** What the bar draws, in dp: the sp asked times the phone's text size. */
const drawn = (labels: string[], width: number, scale: number) => (tabLabelSize(labels, width, scale) ?? 0) * scale;

/** At Android's largest text the bar's words ended in "…": "Conv…", "Ferra…". */
describe("the tab bar's words at large text", () => {
  test("the bar keeps its own size at the system's normal text and under", () => {
    expect(tabLabelSize(PT, 411, 1)).toBeUndefined();
    expect(tabLabelSize(PT, 411, 0.85)).toBeUndefined();
    expect(tabLabelSize([], 411, 2)).toBeUndefined();
    expect(tabLabelSize(PT, 0, 2)).toBeUndefined();
  });

  test("at 200% the words grow, only as far as the longest one fits its place", () => {
    const big = drawn(PT, 411, 2);
    expect(big).toBeGreaterThan(12);
    expect(big).toBeLessThan(16);
    // "Ferramentas" in Android's face is under 6 ems: it fits its quarter of the screen.
    for (const width of [320, 360, 411]) expect(drawn(PT, width, 2) * 6).toBeLessThanOrEqual(width / 4 - 6);
    // A narrower screen, smaller words; never under the floor, however long a word is.
    expect(drawn(PT, 320, 2)).toBeLessThan(big);
    expect(drawn(["Armazenamentos compartilhados", "b", "c", "d"], 320, 2)).toBeCloseTo(10, 1);
  });

  test("short words grow as the phone asks", () => {
    expect(drawn(["Chat", "Beta"], 411, 1.3)).toBeCloseTo(12 * 1.3, 1);
  });

  test("a wide script counts as wide", () => {
    expect(drawn(["チャットとレビュー", "b", "c", "d"], 360, 2)).toBeLessThan(
      drawn(["Revisão", "b", "c", "d"], 360, 2),
    );
  });

  test("Android's bar is given the size, for its words selected or not", () => {
    const layout = readFileSync(join(import.meta.dir, "../../app/(app)/(tabs)/_layout.tsx"), "utf8");
    expect(layout).toContain('Platform.OS === "android"');
    expect(layout).toContain("tabLabelSize(");
    expect(layout).toContain("default: { color: colors.faint, ...sized }, selected: { color: colors.ink, ...sized }");
  });
});

describe("iOS 26 Liquid Glass tab bar selection capsule sizing", () => {
  test("compacts overlong tools words on iOS 26 beside Search while preserving short words and other places", () => {
    expect(iosCompactTabLabel("tools", "Ferramentas", "Mais")).toBe("Mais");
    expect(iosCompactTabLabel("tools", "Herramientas", "Más")).toBe("Más");
    expect(iosCompactTabLabel("tools", "Инструменты", "Ещё")).toBe("Ещё");
    expect(iosCompactTabLabel("tools", "Strumenti", "Altro")).toBe("Altro");
    expect(iosCompactTabLabel("tools", "Tools", "More")).toBe("Tools");
    expect(iosCompactTabLabel("tools", "Alat", "Lainnya")).toBe("Alat");
    expect(iosCompactTabLabel("tools", "ツール", "その他")).toBe("ツール");
    // Non-tools places are never compacted.
    expect(iosCompactTabLabel("chats", "Conversas", "Mais")).toBe("Conversas");
    expect(iosCompactTabLabel("portal", "Management", "More")).toBe("Management");
    expect(iosCompactTabLabel("review", "Revisão", "Mais")).toBe("Revisão");
    // Empty or longer fallback strings are ignored.
    expect(iosCompactTabLabel("tools", "Ferramentas", "")).toBe("Ferramentas");
    expect(iosCompactTabLabel("tools", "Ferramentas", "Configurações")).toBe("Ferramentas");
  });

  test("tightens fontSize cleanly beside Search when 10 pt capsules would invade adjacent slots", () => {
    expect(iosTabLabelSize(PT, 0, true)).toBeUndefined();
    expect(iosTabLabelSize(PT, -10, true)).toBeUndefined();
    expect(iosTabLabelSize(PT, Number.NaN, true)).toBeUndefined();
    expect(iosTabLabelSize(PT, Number.POSITIVE_INFINITY, true)).toBeUndefined();
    expect(iosTabLabelSize([], 428, true)).toBeUndefined();
    expect(iosTabLabelSize(PT, 100, true)).toBe(8);

    // Short labels on 428/440 pt or a full-width bar without Search keep UIKit's default 10 pt.
    expect(iosTabLabelSize(["Home", "New", "Radio", "More"], 428, true)).toBeUndefined();
    expect(iosTabLabelSize(["Home", "New", "Radio", "More"], 440, true)).toBeUndefined();
    expect(iosTabLabelSize(["Conversas", "Gestão", "Revisão", "Mais"], 428, false)).toBeUndefined();

    // Portuguese compacted bar and English bar tighten within [8, 10) across iPhone widths without dropping below 8.
    const ptCompact = ["Conversas", "Gestão", "Revisão", "Mais"];
    const enBar = ["Chats", "Management", "Review", "Tools"];
    for (const labels of [ptCompact, enBar]) {
      for (const width of [375, 390, 393, 428, 440]) {
        const size = iosTabLabelSize(labels, width, true);
        expect(size).toBeDefined();
        expect(size).toBeGreaterThanOrEqual(8);
        expect(size).toBeLessThan(10);
      }
    }

    // Geometric invariant: on a 428 pt iPhone (312 pt inner track), the sum of all 4 capsules stays <= 312 pt.
    const ptSize = iosTabLabelSize(ptCompact, 428, true) ?? 10;
    const emsOfChar = (ch: string) => {
      if (/[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFF60]/.test(ch)) return 1;
      if (/[mwMWшщюмжы]/.test(ch)) return 0.9;
      if (/[ijlIJİıfrt.,' -]/.test(ch)) return 0.42;
      return /\p{Lu}/u.test(ch) ? 0.72 : 0.6;
    };
    const sumCapsules = ptCompact.reduce(
      (sum, label) =>
        sum +
        42 +
        Math.max(
          2.6,
          [...label].reduce((e, c) => e + emsOfChar(c), 0),
        ) *
          ptSize,
      0,
    );
    expect(sumCapsules).toBeLessThanOrEqual(312);
  });

  test("omits pre-iOS-26 backgroundColor on Liquid Glass and restricts indicatorColor to Android", () => {
    expect(nativeTabBarChrome("ios", true, "#050505", "rgba(245, 158, 11, 0.16)")).toEqual({
      backgroundColor: undefined,
      indicatorColor: undefined,
    });
    expect(nativeTabBarChrome("ios", false, "#050505", "rgba(245, 158, 11, 0.16)")).toEqual({
      backgroundColor: "#050505",
      indicatorColor: undefined,
    });
    expect(nativeTabBarChrome("android", false, "#050505", "rgba(245, 158, 11, 0.16)")).toEqual({
      backgroundColor: "#050505",
      indicatorColor: "rgba(245, 158, 11, 0.16)",
    });
  });

  test("preserves full screen-reader label when a tab shows a compact bar label", () => {
    expect(tabTriggerAccessibilityLabel("Conversas", "Conversas", "9 esperando")).toBe("Conversas, 9 esperando");
    expect(tabTriggerAccessibilityLabel("Ferramentas", "Mais")).toBe("Ferramentas");
    expect(tabTriggerAccessibilityLabel("Gestão", "Gestão")).toBeUndefined();
  });

  test("_layout.tsx wires iOS 26 compaction, label sizing, chrome gating, and screen-reader labels", () => {
    const layout = readFileSync(join(import.meta.dir, "../../app/(app)/(tabs)/_layout.tsx"), "utf8");
    expect(layout).toContain("iosCompactTabLabel(");
    expect(layout).toContain("iosTabLabelSize(");
    expect(layout).toContain("nativeTabBarChrome(");
    expect(layout).toContain("tabTriggerAccessibilityLabel(");
    expect(layout).toContain('t("shell.more")');
    expect(layout).toContain("default: { color: colors.faint, ...sized }, selected: { color: colors.ink, ...sized }");
  });
});
