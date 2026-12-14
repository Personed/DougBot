import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PlanAccountUsage, ServerUpdate, ServerUpdateNotice } from "@talos/client";
import { MAKER_WORDS } from "../../../../packages/i18n/test/maker-words";
import { unreadTopicsLine } from "../../src/features/chat/title-room";
import type { LabRow } from "../../src/features/chats/lab-list";
import { splitUnreadLab, unreadSectionWords } from "../../src/features/chats/lab-list";
import type { ConversationRow } from "../../src/features/chats/logic";
import {
  dismissUpdateHero,
  heroOverscroll,
  heroSubtitle,
  isUpdateHeroDismissed,
  resetUpdateHeroDismissed,
  resolveUpdateHero,
  updateHeroWords,
} from "../../src/features/chats/update-hero";
import { CURTAIN, curtainFrame } from "../../src/features/launch/curtain";
import { launchPhaseOf, launchWords } from "../../src/features/launch/launch-words";
import {
  formatReconnectElapsed,
  headerStatusWords,
  shouldShowReconnectPill,
} from "../../src/features/shell/header-status";
import {
  ringStrokeDashoffset,
  ringToneColor,
  selectHeaderUsage,
  usageRingWords,
} from "../../src/features/shell/usage-ring";
import { glassLook, specularGlassBox } from "../../src/ui/glass-look";

const account = (over: Partial<PlanAccountUsage> = {}): PlanAccountUsage => ({
  machineId: "m1",
  machineName: "MacBook",
  kind: "claude",
  accountId: "a1",
  label: "Pro",
  plan: "pro",
  provider: null,
  ownerName: "Ana",
  mine: true,
  email: "ana@example.com",
  signedOut: false,
  usage: {
    windows: [
      { kind: "five_hour", usedPercent: 32, resetsAt: new Date(Date.now() + 3600_000).toISOString(), parts: [] },
    ],
    at: new Date().toISOString(),
  },
  agents: [],
  monthTokens: 1000,
  ...over,
});

const notice = (over: Partial<ServerUpdateNotice> = {}): ServerUpdateNotice => ({
  current: { version: "1.0.0", commit: "1111111" },
  latest: { version: "1.1.0", commit: "2222222", date: "2026-12-04T00:00:00.000Z" },
  notes: ["Faster UI curtain entrance", "Header live usage ring"],
  howTo: { guideUrl: "https://docs.talos.com/update", command: "docker compose pull && docker compose up -d" },
  ...over,
});

const serverUp = (over: Partial<ServerUpdate> = {}): ServerUpdate => ({
  current: "1111111",
  latest: "2222222",
  available: true,
  behind: 3,
  changes: ["Upgrade"],
  updater: true,
  state: "idle",
  since: null,
  ...over,
});

const dmRow = (id: string, unread: number): LabRow => {
  const row: ConversationRow = {
    kind: "dm",
    key: `dm:${id}`,
    channelId: `c-${id}`,
    with: { type: "agent", id, name: id, handle: id },
    last: null,
    at: null,
    unread,
    working: false,
  };
  return { key: `a:${id}`, name: id, at: null, row };
};

describe("specularGlassBox & Addendum 2026-12-03 consistency", () => {
  test("applies directional top catchlight and bottom lip without boxShadow while preserving flat glassLook", () => {
    for (const scheme of ["dark", "light"] as const) {
      for (const kind of ["card", "clear", "green", "own", "plate"] as const) {
        const box = specularGlassBox(scheme, kind, 22);
        expect("boxShadow" in box).toBe(false);
        expect(box.borderTopColor).toBeTruthy();
        expect(box.borderBottomColor).toBeTruthy();
        expect(box.borderTopColor).not.toBe(box.borderBottomColor);
        expect(box.backgroundColor).toBe(glassLook(scheme, kind).solid);
      }
    }
    expect(specularGlassBox("light", "card", 22).borderTopColor).toBe("#FFFFFF");
    expect(specularGlassBox("light", "clear", 22).borderTopColor).toBe("#FFFFFF");
    expect(specularGlassBox("light", "plate", 22).borderTopColor).toBe("#FFFFFF");
  });

  test("new UI files never introduce boxShadow or BlurView", () => {
    for (const rel of [
      "../../src/features/chats/UpdateHero.tsx",
      "../../src/features/shell/HeaderStatusPill.tsx",
      "../../src/features/shell/HeaderUsageRing.tsx",
      "../../src/features/chat/NoAiBanner.tsx",
      "../../src/features/launch/LaunchSplash.tsx",
    ]) {
      const code = readFileSync(join(import.meta.dir, rel), "utf8");
      expect(code).not.toContain("boxShadow");
      expect(code).not.toContain("BlurView");
    }
  });
});

describe("curtain morph launch entrance", () => {
  test("maps session and org loading phases cleanly", () => {
    expect(launchPhaseOf({ sessionPending: true, signedIn: false, orgLoading: true })).toBe("servers");
    expect(launchPhaseOf({ sessionPending: false, signedIn: true, orgLoading: true })).toBe("connecting");
    expect(launchPhaseOf({ sessionPending: false, signedIn: true, orgLoading: false })).toBe("ready");
    expect(launchPhaseOf({ sessionPending: false, signedIn: false, orgLoading: true })).toBe("ready");
  });

  test("stays full-screen before exit, translates via GPU cleanly into UpdateHero or off-screen with zero sliver", () => {
    const idle = curtainFrame(0, 852, 320, true, false, 120);
    expect(idle.curtainTotalHeight).toBe(852 + CURTAIN.heroRadius);
    expect(idle.curtainTranslateY).toBe(0);
    expect(idle.visibleBottomY).toBe(852 + CURTAIN.heroRadius);
    expect(idle.curtainOpacity).toBe(1);
    expect(idle.contentOpacity).toBe(1);
    expect(idle.statusOpacity).toBe(1);
    expect(idle.dougScale).toBe(1);
    expect(idle.done).toBe(false);

    const midHero = curtainFrame(0.5, 852, 320, true, false, 120);
    expect(midHero.curtainTotalHeight).toBe(852 + CURTAIN.heroRadius);
    expect(midHero.curtainTranslateY).toBeLessThan(0);
    expect(midHero.visibleBottomY).toBeGreaterThan(320);
    expect(midHero.visibleBottomY).toBeLessThan(852);
    expect(midHero.statusOpacity).toBe(0);
    expect(midHero.dougScale).toBeCloseTo((1 + CURTAIN.dougScaleEnd) / 2, 4);
    expect(midHero.done).toBe(false);

    const endHero = curtainFrame(1, 852, 320, true, false, 120);
    expect(endHero.visibleBottomY).toBeCloseTo(320, 3);
    expect(endHero.curtainOpacity).toBe(0);
    expect(endHero.contentOpacity).toBe(0);
    expect(endHero.dougScale).toBeCloseTo(CURTAIN.dougScaleEnd, 4);
    expect(endHero.done).toBe(true);

    const endOffscreen = curtainFrame(1, 852, 320, false, false, 120);
    expect(endOffscreen.curtainTranslateY).toBe(-(852 + CURTAIN.heroRadius));
    expect(endOffscreen.visibleBottomY).toBe(0);
    expect(endOffscreen.curtainOpacity).toBe(0);
    expect(endOffscreen.contentOpacity).toBe(0);
    expect(endOffscreen.done).toBe(true);

    const red = curtainFrame(0.5, 852, 320, false, true, 120);
    expect(red.curtainTranslateY).toBe(0);
    expect(red.dougTranslateY).toBe(0);
    expect(red.dougScale).toBe(1);
    expect(red.curtainOpacity).toBeCloseTo(0.5, 3);
    expect(red.contentOpacity).toBeCloseTo(0.5, 3);
  });

  test("guards adversarial NaN and Infinity numbers without throwing or returning NaN", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -100, 0]) {
      const f = curtainFrame(bad, bad, bad, true, false, bad);
      for (const [k, v] of Object.entries(f)) {
        if (k === "done") expect(typeof v).toBe("boolean");
        else expect(Number.isFinite(v as number)).toBe(true);
      }
    }
  });
});

describe("UpdateHero resolution, session dismissal & overscroll reaction", () => {
  test("unifies outdated notice with one-click updater and respects session dismissal", () => {
    resetUpdateHeroDismissed();
    const m = resolveUpdateHero({ notice: notice(), serverUpdate: serverUp(), locale: "pt-BR" });
    expect(m).toMatchObject({
      key: "2222222",
      version: "1.1.0",
      canOneClick: true,
      state: "idle",
      notes: ["Faster UI curtain entrance", "Header live usage ring"],
    });

    dismissUpdateHero("2222222");
    expect(isUpdateHeroDismissed("2222222")).toBe(true);
    expect(resolveUpdateHero({ notice: notice(), serverUpdate: serverUp(), locale: "pt-BR" })).toBeNull();
    resetUpdateHeroDismissed();

    expect(
      resolveUpdateHero({ notice: notice(), serverUpdate: serverUp({ state: "done" }), locale: "pt-BR" }),
    ).toBeNull();
    expect(resolveUpdateHero({ notice: null, serverUpdate: null, locale: "en" })).toBeNull();
  });

  test("while the server is behind, the card never says the new things are already on it", () => {
    for (const lang of ["pt-BR", "en"]) {
      const w = updateHeroWords(lang);
      const idle = heroSubtitle(w, { updating: false, failed: false });
      const pinned = heroSubtitle(w, { updating: false, failed: false, pinned: true });
      for (const line of [idle, pinned]) expect(line).not.toMatch(/já disponíve|ready on your server|already/i);
      expect(idle).toMatch(lang === "en" ? /doesn't run it yet/ : /ainda não está nela/);
      expect(pinned).toMatch(lang === "en" ? /held on an earlier version/ : /preso numa versão anterior/);
      expect(heroSubtitle(w, { updating: true, failed: false, pinned: true })).toBe(w.subtitleUpdating);
      expect(heroSubtitle(w, { updating: false, failed: true })).toBe(w.subtitleFailed);
    }
  });

  test("heroOverscroll drives Doug happiness past 26pt pull and stays inert with reduced motion or NaN", () => {
    expect(heroOverscroll(0)).toEqual({
      pull: 0,
      glowExtra: 0,
      dougLift: 0,
      happy: false,
      lookY: 0,
      face: "idle",
    });
    expect(heroOverscroll(Number.NaN).face).toBe("idle");
    expect(heroOverscroll(-60, true).glowExtra).toBe(0);

    const mid = heroOverscroll(-42);
    expect(mid.happy).toBe(true);
    expect(mid.face).toBe("happy");
    expect(mid.lookY).toBeLessThan(0);
    expect(mid.glowExtra).toBeGreaterThan(0);
    expect(mid.dougLift).toBeLessThan(0);
  });
});

describe("header reconnect pill & concentric AI usage ring", () => {
  test("reconnect pill visibility and elapsed formatter", () => {
    expect(shouldShowReconnectPill("idle", false)).toBe(false);
    expect(shouldShowReconnectPill("connecting", false)).toBe(false);
    expect(shouldShowReconnectPill("connecting", true)).toBe(true);
    expect(shouldShowReconnectPill("reconnecting", false)).toBe(true);
    expect(shouldShowReconnectPill("open", true)).toBe(false);

    expect(formatReconnectElapsed(1)).toBe("0:01");
    expect(formatReconnectElapsed(65)).toBe("1:05");
    expect(formatReconnectElapsed(-5)).toBe("0:00");
    expect(formatReconnectElapsed(Number.NaN)).toBe("0:00");
  });

  test("selectHeaderUsage picks tightest signed-in account and computes concentric ring arcs", () => {
    const future = new Date(Date.now() + 3600_000).toISOString();
    expect(selectHeaderUsage([])).toBeNull();
    expect(selectHeaderUsage([account({ signedOut: true }), account({ usage: null })])).toBeNull();

    const selected = selectHeaderUsage([
      account({
        accountId: "low",
        usage: { windows: [{ kind: "five_hour", usedPercent: 18, resetsAt: future, parts: [] }], at: future },
      }),
      account({
        accountId: "high",
        kind: "codex",
        usage: {
          windows: [
            { kind: "five_hour", usedPercent: 86, resetsAt: future, parts: [] },
            { kind: "seven_day", usedPercent: 44, resetsAt: future, parts: [] },
          ],
          at: future,
        },
      }),
    ]);

    expect(selected).toMatchObject({
      markId: "codex",
      outerPercent: 86,
      innerPercent: 44,
      level: "almost",
    });

    const arc = ringStrokeDashoffset(50, 14);
    expect(arc.dashOffset).toBeCloseTo(arc.circumference * 0.5, 4);
    expect(ringStrokeDashoffset(Number.NaN, 14).dashOffset).toBeCloseTo(arc.circumference, 4);
    expect(ringToneColor("ok", "dark")).toBe("#D97706");
    expect(ringToneColor("critical", "light")).not.toBe(ringToneColor("ok", "light"));
  });
});

describe("Não lidas section separation & unread topics header line", () => {
  test("splitUnreadLab moves unread rows to the top without duplicating entries", () => {
    const split = splitUnreadLab([dmRow("doug", 0), dmRow("rosa", 2)], [dmRow("sony", 3), dmRow("dev", 0)]);
    expect(split.unread.map((r) => r.key)).toEqual(["a:rosa", "a:sony"]);
    expect(split.pinned.map((r) => r.key)).toEqual(["a:doug"]);
    expect(split.rest.map((r) => r.key)).toEqual(["a:dev"]);
  });

  test("unreadTopicsLine handles zero, singular, and plural in pt and en", () => {
    expect(unreadTopicsLine("pt-BR", 0)).toBeNull();
    expect(unreadTopicsLine("pt-BR", Number.NaN)).toBeNull();
    expect(unreadTopicsLine("pt-BR", 1)).toBe("1 tópico não lido");
    expect(unreadTopicsLine("pt-BR", 4)).toBe("4 tópicos não lidos");
    expect(unreadTopicsLine("en", 1)).toBe("1 unread topic");
    expect(unreadTopicsLine("en", 2)).toBe("2 unread topics");
  });
});

describe("copy hygiene across all new helpers", () => {
  test("contains no semicolons, em dashes, or disallowed maker words", () => {
    const samples: string[] = [];
    for (const lang of ["pt-BR", "en"]) {
      const lw = launchWords(lang);
      const uw = updateHeroWords(lang);
      const hw = headerStatusWords(lang);
      const rw = usageRingWords(lang);
      const sw = unreadSectionWords(lang);
      samples.push(
        lw.servers,
        lw.connecting,
        uw.badge,
        uw.title("2026.12"),
        uw.subtitleDefault,
        uw.subtitlePinned,
        uw.subtitleUpdating,
        uw.subtitleFailed,
        uw.update,
        uw.updating,
        uw.later,
        uw.whatsNew,
        uw.hideNotes,
        hw.reconnecting,
        rw.a11y("Claude", 42),
        sw.unread,
        sw.all,
        unreadTopicsLine(lang, 1) ?? "",
        unreadTopicsLine(lang, 3) ?? "",
      );
    }
    for (const text of samples) {
      expect(text).not.toContain(";");
      expect(text).not.toContain("—");
      expect(MAKER_WORDS.test(text)).toBe(false);
    }
  });
});

describe("Liquid Glass primitive and fixed/floating chrome audit", () => {
  const src = (rel: string) => readFileSync(join(import.meta.dir, "../../", rel), "utf8");

  test("Glass exposes native GlassView, availability guard, liquidStyle and liquidTint", () => {
    const glass = src("src/ui/Glass.tsx");
    expect(glass).toContain("GlassView");
    expect(glass).toContain("isLiquidGlassAvailable");
    expect(glass).toContain("liquidStyle");
    expect(glass).toContain("liquidTint");
  });

  test("eligible fixed/floating chrome surfaces outside scrolling rows use <Glass liquid", () => {
    for (const rel of [
      "src/ui/Toast.tsx",
      "src/ui/Sheet.tsx",
      "src/ui/FloatingMenu.tsx",
      "src/ui/IconButton.tsx",
      "src/features/chat/DatePill.tsx",
      "src/features/files/VideoPlayer.tsx",
      "src/features/computer/Cover.tsx",
      "src/features/review/DesignEditor.tsx",
      "app/(auth)/scan.tsx",
    ]) {
      expect(src(rel)).toMatch(/<Glass\b[^>]*\bliquid\b/s);
    }
  });

  test("upgraded header, date pill and daily strip surfaces never add BlurView or boxShadow", () => {
    for (const rel of [
      "src/features/chat/DatePill.tsx",
      "src/features/shell/HeaderStatusPill.tsx",
      "src/features/chats/TodayStrip.tsx",
    ]) {
      const code = src(rel);
      expect(code).not.toContain("BlurView");
      expect(code).not.toContain("boxShadow");
    }
  });
});
