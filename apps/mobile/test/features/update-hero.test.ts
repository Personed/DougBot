import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ServerUpdate, ServerUpdateNotice } from "@talos/client";
import { MAKER_WORDS } from "../../../../packages/i18n/test/maker-words";
import {
  dismissUpdateHero,
  formatReleaseDate,
  HERO_EYE_ROCK_HALF_MS,
  hasUpdateChangelog,
  heroEyeFrame,
  heroOverscroll,
  heroTopScrim,
  isUpdateHeroDismissed,
  parseChangelogSections,
  resetUpdateHeroDismissed,
  resolveUpdateHero,
  updateHeroWords,
} from "../../src/features/chats/update-hero";

const makeNotice = (over: Partial<ServerUpdateNotice> = {}): ServerUpdateNotice => ({
  current: { version: "1.4.15", commit: "1111111" },
  latest: { version: "1.4.16", commit: "2222222", date: "2026-12-03T12:00:00.000Z" },
  notes: ["Settings -> Credits shows credit packs clearly.", "Faster curtain launch"],
  howTo: { guideUrl: "https://docs.talos.com/update", command: "docker compose pull && docker compose up -d" },
  ...over,
});

const makeServerUpdate = (over: Partial<ServerUpdate> = {}): ServerUpdate => ({
  current: "1111111",
  latest: "2222222",
  available: true,
  behind: 4,
  changes: ["Fallback change"],
  updater: true,
  state: "idle",
  since: null,
  ...over,
});

describe("UpdateHero model & release date resolution", () => {
  test("formats release date cleanly in pt-BR and en without duplicating commit-only date labels", () => {
    resetUpdateHeroDismissed();
    const pt = resolveUpdateHero({ notice: makeNotice(), serverUpdate: makeServerUpdate(), locale: "pt-BR" });
    expect(pt).not.toBeNull();
    expect(pt?.version).toBe("1.4.16");
    expect(pt?.releaseDate).toBe(formatReleaseDate("2026-12-03T12:00:00.000Z", "pt-BR"));
    expect(pt?.releaseDate).toBeTruthy();

    const en = resolveUpdateHero({ notice: makeNotice(), serverUpdate: makeServerUpdate(), locale: "en" });
    expect(en?.releaseDate).toBe(formatReleaseDate("2026-12-03T12:00:00.000Z", "en"));

    const commitOnly = resolveUpdateHero({
      notice: makeNotice({
        latest: { version: null, commit: "abcdef1234", date: "2026-12-03T12:00:00.000Z" },
      }),
      serverUpdate: null,
      locale: "pt-BR",
    });
    expect(commitOnly?.version).toContain("abcdef1");
    expect(commitOnly?.releaseDate).toBeNull();

    expect(formatReleaseDate("not-a-date", "pt-BR")).toBeNull();
    expect(formatReleaseDate(null, "pt-BR")).toBeNull();
  });

  test("preserves up to 24 deduplicated notes and honors dismissal & changelog availability", () => {
    resetUpdateHeroDismissed();
    const thirtyNotes = Array.from({ length: 30 }, (_, i) => `Feature ${i + 1}`);
    const model = resolveUpdateHero({
      notice: makeNotice({ notes: [...thirtyNotes, "Feature 1", "  "] }),
      serverUpdate: makeServerUpdate(),
      locale: "pt-BR",
    });
    expect(model?.notes).toHaveLength(24);
    expect(model?.notes[0]).toBe("Feature 1");
    expect(model?.notes[23]).toBe("Feature 24");

    expect(hasUpdateChangelog({ notes: ["Item"], howTo: { guideUrl: null, command: null } })).toBe(true);
    expect(hasUpdateChangelog({ notes: [], howTo: { guideUrl: "https://docs.talos.com/update", command: null } })).toBe(
      true,
    );
    expect(hasUpdateChangelog({ notes: [], howTo: { guideUrl: "  ", command: null } })).toBe(false);
    expect(hasUpdateChangelog({ notes: [], howTo: { guideUrl: null, command: null } })).toBe(false);

    dismissUpdateHero("2222222");
    expect(isUpdateHeroDismissed("2222222")).toBe(true);
    expect(resolveUpdateHero({ notice: makeNotice(), serverUpdate: makeServerUpdate(), locale: "pt-BR" })).toBeNull();
    resetUpdateHeroDismissed();
  });
});

describe("parseChangelogSections", () => {
  test("groups plain lines into a localized Novo / New section and strips bullet markers", () => {
    expect(parseChangelogSections([], "pt-BR")).toEqual([]);
    expect(parseChangelogSections(["   ", ""], "en")).toEqual([]);

    expect(parseChangelogSections(["- First feature", "* Second feature", "• Third"], "pt-BR")).toEqual([
      { key: "new", title: "Novo", items: ["First feature", "Second feature", "Third"] },
    ]);
    expect(parseChangelogSections(["- First feature"], "en")).toEqual([
      { key: "new", title: "New", items: ["First feature"] },
    ]);
  });

  test("preserves explicit markdown and standalone category headings while dropping empty sections", () => {
    const sections = parseChangelogSections(
      [
        "## Novo",
        "- Credit packs view",
        "## Alterado",
        "## Corrigido",
        "- Reconnect timer reset",
        "### Extras",
        "Faster scroll",
      ],
      "pt-BR",
    );
    expect(sections).toEqual([
      { key: "new", title: "Novo", items: ["Credit packs view"] },
      { key: "fixed", title: "Corrigido", items: ["Reconnect timer reset"] },
      { key: "heading:extras", title: "Extras", items: ["Faster scroll"] },
    ]);

    const standalone = parseChangelogSections(
      ["Novo:", "New agent card", "Alterado:", "Tighter spacing", "Fixed:", "No flicker"],
      "pt-BR",
    );
    expect(standalone).toEqual([
      { key: "new", title: "Novo", items: ["New agent card"] },
      { key: "changed", title: "Alterado", items: ["Tighter spacing"] },
      { key: "fixed", title: "Corrigido", items: ["No flicker"] },
    ]);
  });

  test("groups conventional commit prefixes in canonical Novo -> Alterado -> Corrigido order", () => {
    const sections = parseChangelogSections(
      [
        "fix(mobile): prevent duplicate notification update",
        "feat: add Wear OS app tile",
        "perf: throttle secondary resume reads",
        "Plain highlight note",
      ],
      "pt-BR",
    );
    expect(sections).toEqual([
      { key: "new", title: "Novo", items: ["Add Wear OS app tile", "Plain highlight note"] },
      { key: "changed", title: "Alterado", items: ["Throttle secondary resume reads"] },
      { key: "fixed", title: "Corrigido", items: ["Prevent duplicate notification update"] },
    ]);
  });
});

describe("giant rocking & blinking eye worklet math", () => {
  test("heroEyeFrame drives rocking tilt, horizontal glance, squint blinks, and pull-to-refresh reaction", () => {
    expect(HERO_EYE_ROCK_HALF_MS).toBeGreaterThan(0);

    expect(heroEyeFrame(0, 0, 0)).toEqual({
      rotateDeg: 0,
      translateX: 0,
      translateY: 0,
      scaleX: 1,
      scaleY: 1,
    });

    const left = heroEyeFrame(-1, 0, 0);
    const right = heroEyeFrame(1, 0, 0);
    expect(left.rotateDeg).toBe(-4.5);
    expect(right.rotateDeg).toBe(4.5);
    expect(left.translateX).toBe(-4.5);
    expect(right.translateX).toBe(4.5);
    expect(left.translateY).toBeLessThan(0);

    const blinking = heroEyeFrame(0.4, 1, 0);
    expect(blinking.scaleY).toBeCloseTo(0.11, 4);
    expect(blinking.scaleX).toBeGreaterThan(1.1);

    const pulled = heroEyeFrame(0, 0, 0.8);
    expect(pulled.translateY).toBeLessThan(-4);
    expect(pulled.scaleY).toBeLessThan(0.8);
    expect(pulled.scaleX).toBeGreaterThan(1);

    expect(heroOverscroll(-45).happy).toBe(true);
    expect(heroEyeFrame(1, 1, 1, true)).toEqual({
      rotateDeg: 0,
      translateX: 0,
      translateY: 0,
      scaleX: 1,
      scaleY: 1,
    });
  });

  test("guards NaN and Infinity numbers on UI-thread eye worklets", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const eye = heroEyeFrame(bad, bad, bad);
      for (const value of Object.values(eye)) {
        expect(Number.isFinite(value)).toBe(true);
      }
      const pull = heroOverscroll(bad);
      expect(Number.isFinite(pull.pull)).toBe(true);
      expect(Number.isFinite(pull.glowExtra)).toBe(true);
      expect(Number.isFinite(pull.dougLift)).toBe(true);
      expect(Number.isFinite(pull.lookY)).toBe(true);
    }
  });
});

describe("UpdateHero copy & structural guards", () => {
  test("provides crisp pt and en strings without semicolons, em dashes, or disallowed maker words", () => {
    const pt = updateHeroWords("pt-BR");
    expect(pt.title("1.4.16")).toBe("TALOS 1.4.16 chegou");
    expect(pt.subtitleDefault).toBe("Seu servidor ainda não está nela. Atualize para receber as novidades.");
    expect(pt.update).toBe("Atualizar");
    expect(pt.later).toBe("Depois");
    expect(pt.whatsNew).toBe("Novidades");
    expect(pt.hideNotes).toBe("Ocultar");
    expect(pt.sectionNew).toBe("Novo");
    expect(pt.sectionChanged).toBe("Alterado");
    expect(pt.sectionFixed).toBe("Corrigido");
    expect(pt.fullChangelog).toBe("Changelog completo");

    for (const lang of ["pt-BR", "en"]) {
      const w = updateHeroWords(lang);
      const strings = [
        w.badge,
        w.title("1.4.16"),
        w.subtitleDefault,
        w.subtitleUpdating,
        w.subtitleFailed,
        w.update,
        w.updating,
        w.later,
        w.whatsNew,
        w.hideNotes,
        w.changelogTitle("1.4.16"),
        w.sectionNew,
        w.sectionChanged,
        w.sectionFixed,
        w.fullChangelog,
        w.emptyNotes,
      ];
      for (const s of strings) {
        expect(s).not.toContain(";");
        expect(s).not.toContain("—");
        expect(MAKER_WORDS.test(s)).toBe(false);
      }
    }
  });

  test("UpdateHero keeps error boundary, still-motion pausing, full-bleed layout, and no boxShadow/BlurView", () => {
    const hero = readFileSync(join(import.meta.dir, "../../src/features/chats/UpdateHero.tsx"), "utf8");
    const chats = readFileSync(join(import.meta.dir, "../../src/features/chats/ChatsScreen.tsx"), "utf8");

    expect(hero).toContain('<SectionErrorBoundary component="UpdateHeroDougFace" silent>');
    expect(hero).toContain("useStillMotion(");
    expect(hero).toContain("export function UpdateHero(");
    expect(hero).toContain("export function UpdateHeroChangelog(");
    expect(hero).not.toContain("boxShadow");
    expect(hero).not.toContain("BlurView");

    expect(chats).toContain("<UpdateHero");
    expect(chats).toContain("<UpdateHeroChangelog");
    expect(chats).toContain("notesOpen={notesOpen}");
    // The page under the open notes rests, and a screen reader stays in the notes.
    expect(chats).toContain("<LivePause paused={notesShown}>");
    expect(chats).toContain("accessibilityElementsHidden={notesShown}");
  });
});

describe("the dark theme's shade over the hero's top", () => {
  const alpha = (color: string) => Number(/([\d.]+)\)$/.exec(color)?.[1]);

  test("holds AA behind the header's controls, then leaves in short steps, never as a hard band", () => {
    for (const controls of [60, 84, 104, 111]) {
      const scrim = heroTopScrim(controls);
      // Held to the row's foot, at the strength the light title needs over the lime.
      expect((scrim.locations[1] ?? 0) * scrim.height).toBeCloseTo(controls, 5);
      expect(alpha(scrim.colors[1] ?? "")).toBeGreaterThanOrEqual(0.56);
      expect(scrim.height - controls).toBeGreaterThanOrEqual(60);
      expect(alpha(scrim.colors.at(-1) ?? "")).toBe(0);
      for (let i = 1; i < scrim.colors.length; i++) {
        expect(scrim.locations[i] ?? 0).toBeGreaterThan(scrim.locations[i - 1] ?? 0);
        const drop = alpha(scrim.colors[i - 1] ?? "") - alpha(scrim.colors[i] ?? "");
        expect(drop).toBeGreaterThan(0);
        expect(drop).toBeLessThanOrEqual(0.23);
      }
    }
    expect(Number.isFinite(heroTopScrim(Number.NaN).height)).toBe(true);
  });
});
