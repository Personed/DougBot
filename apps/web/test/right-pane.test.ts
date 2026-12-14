import { beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { historyTop, initialHistoryTop } from "@/components/DesktopTitleBar";
import {
  clampPane,
  DEFAULT_WIDTH,
  keyRightPane,
  MAX_WIDTH,
  MIN_WIDTH,
  paneLimits,
  parsePaneWidth,
} from "@/lib/right-pane-width";
import { isSettingsPath, lastNonSettings, rememberNonSettings } from "@/lib/settings-return";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";

describe("the docked right pane's width", () => {
  test("its limits follow the window: never past half of it, never under the narrowest that reads", () => {
    expect(paneLimits(1920)).toEqual({ min: MIN_WIDTH, def: DEFAULT_WIDTH, max: MAX_WIDTH });
    expect(paneLimits(1100)).toEqual({ min: MIN_WIDTH, def: DEFAULT_WIDTH, max: 550 });
    // A window too narrow for half to hold the default: the default shrinks with it, the minimum stays.
    expect(paneLimits(700)).toEqual({ min: MIN_WIDTH, def: 350, max: 350 });
    expect(paneLimits(400)).toEqual({ min: MIN_WIDTH, def: MIN_WIDTH, max: MIN_WIDTH });
  });

  test("a drag or a key lands inside them, in whole pixels; ← widens, since the edge is on the pane's left", () => {
    const limits = paneLimits(1440);
    expect(clampPane(100, limits)).toBe(MIN_WIDTH);
    expect(clampPane(10_000, limits)).toBe(MAX_WIDTH);
    expect(clampPane(401.6, limits)).toBe(402);
    expect(clampPane(Number.NaN, limits)).toBe(DEFAULT_WIDTH);
    expect(keyRightPane("ArrowLeft", false, 400, limits)).toBe(416);
    expect(keyRightPane("ArrowRight", true, 400, limits)).toBe(336);
    expect(keyRightPane("Home", false, 400, limits)).toBe(MIN_WIDTH);
    expect(keyRightPane("End", false, 400, limits)).toBe(MAX_WIDTH);
    expect(keyRightPane("Enter", false, 400, limits)).toBeNull();
  });

  test("a stored width is read back only as whole pixels", () => {
    expect(parsePaneWidth("420")).toBe(420);
    expect(parsePaneWidth(null)).toBeNull();
    expect(parsePaneWidth("4e2")).toBeNull();
    expect(parsePaneWidth("-420")).toBeNull();
  });
});

describe("the settings' Voltar", () => {
  beforeEach(() => sessionStore.remove(STORAGE_KEYS.settingsReturn));

  test("knows a settings page by its address, any of its pages", () => {
    expect(isSettingsPath("/org/o1/settings")).toBe(true);
    expect(isSettingsPath("/org/o1/settings/general")).toBe(true);
    expect(isSettingsPath("/org/o1/settings_/computers/m1")).toBe(true);
    expect(isSettingsPath("/org/o1/settingsx")).toBe(false);
    expect(isSettingsPath("/org/o1/c/settings")).toBe(false);
  });

  test("goes back to the last page outside the settings in that workspace, never another's", () => {
    expect(lastNonSettings("o1")).toBeNull();
    rememberNonSettings("/org/o1/c/geral?thread=t1#m2");
    rememberNonSettings("/org/o1/settings/general");
    rememberNonSettings("/org/o1/settings/members?tab=roles");
    expect(lastNonSettings("o1")).toBe("/org/o1/c/geral?thread=t1#m2");
    expect(lastNonSettings("o2")).toBeNull();
    // Outside any workspace (the sign-in) leaves it as it was.
    rememberNonSettings("/login");
    expect(lastNonSettings("o1")).toBe("/org/o1/c/geral?thread=t1#m2");
  });
});

describe("the title bar's arrows", () => {
  test("a new page drops what was ahead; a step back or forward keeps it", () => {
    // Three pages, then back twice: forward still leads to the third.
    let top = 0;
    top = historyTop(top, 1, "PUSH");
    top = historyTop(top, 2, "PUSH");
    top = historyTop(top, 1, "BACK");
    top = historyTop(top, 0, "BACK");
    expect(top).toBe(2);
    // A link from there: what was ahead is gone.
    top = historyTop(top, 1, "PUSH");
    expect(top).toBe(1);
    // A replace moves nothing.
    expect(historyTop(top, 1, "REPLACE")).toBe(1);
    expect(historyTop(top, 3, "GO")).toBe(3);
  });

  test("ignores a stored top from another tab when this tab holds a single page", () => {
    expect(initialHistoryTop(0, "3", 1)).toBe(0);
    expect(initialHistoryTop(0, "3", 4)).toBe(3);
    expect(initialHistoryTop(4, "2", 5)).toBe(4);
    expect(initialHistoryTop(1, null, 2)).toBe(1);
  });
});
