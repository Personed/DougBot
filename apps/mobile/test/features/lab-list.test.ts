import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAKER_WORDS } from "../../../../packages/i18n/test/maker-words";
import { labHome, labKeyOf, pinnedKeys, splitUnreadLab, withoutPinnedLab } from "../../src/features/chats/lab-list";
import type { ConversationRow } from "../../src/features/chats/logic";
import {
  PINNED_DOUG_AVATAR,
  PINNED_DOUG_MIN_HEIGHT,
  PINNED_DOUG_RADIUS,
  pinnedDougSurface,
  pinnedDougWords,
  shouldShowPinnedDoug,
} from "../../src/features/chats/pinned-doug";

const dm = (
  type: "agent" | "person",
  id: string,
  at: string | null,
  channelId = `ch-${id}`,
  unread = 0,
): ConversationRow => ({
  kind: "dm",
  key: `d:${channelId}`,
  channelId,
  with: { type, id, name: id, handle: null },
  last: null,
  at,
  unread,
  working: false,
});
const group = (id: string, at: string | null): ConversationRow => ({
  kind: "channel",
  key: `c:${id}`,
  channelId: id,
  name: id,
  displayName: null,
  icon: null,
  topic: "",
  categoryId: null,
  last: null,
  at,
  unread: 0,
  mentions: 0,
});
const nameOf = (r: ConversationRow) => (r.kind === "dm" ? r.with.name : r.kind === "channel" ? r.name : "");
const NO_PINS = { agents: [], channels: [], people: [] };

describe("Conversas as one list (the web's lab shape)", () => {
  test("a row's key is the web's: a: an agent, p: a person, c: a group", () => {
    expect(labKeyOf(dm("agent", "ada", null))).toBe("a:ada");
    expect(labKeyOf(dm("person", "rosa", null))).toBe("p:rosa");
    expect(labKeyOf(group("g1", null))).toBe("c:g1");
    expect([...pinnedKeys({ agents: ["x"], people: ["y"], channels: ["z"] })]).toEqual(["a:x", "p:y", "c:z"]);
  });

  test("the Doug first, then the pins, then everything by its last message, newest on top", () => {
    const rows = [
      dm("agent", "doug", "2026-11-20T10:00:00Z"),
      dm("agent", "ada", "2026-11-25T10:00:00Z"),
      dm("person", "rosa", "2026-11-26T10:00:00Z"),
      group("g1", "2026-11-24T10:00:00Z"),
      group("g2", "2026-11-26T12:00:00Z"),
      dm("agent", "never", null),
    ];
    const home = labHome(rows, { ...NO_PINS, channels: ["g1"] }, [], "doug", nameOf);
    expect(home.pinned.map((r) => r.key)).toEqual(["a:doug", "c:g1"]);
    expect(home.rest.map((r) => r.key)).toEqual(["c:g2", "p:rosa", "a:ada", "a:never"]);
  });

  test("a DM row wins over the same agent's starter; a category is a chip over one list, pins stay on top", () => {
    const rows = [
      dm("agent", "ada", "2026-11-25T10:00:00Z"),
      dm("agent", "ada", null, ""),
      group("g1", "2026-11-24T10:00:00Z"),
      group("g2", "2026-11-23T10:00:00Z"),
    ];
    const folders = [
      { id: "f1", name: "Clientes", items: ["c:g1", "c:g2"] },
      { id: "f2", name: "Vazia", items: [] },
    ];
    const all = labHome(rows, { ...NO_PINS, channels: ["g2"] }, folders, undefined, nameOf);
    expect(all.pinned.map((r) => r.key)).toEqual(["c:g2"]);
    expect(all.rest.map((r) => [r.key, r.at])).toEqual([
      ["a:ada", "2026-11-25T10:00:00Z"],
      ["c:g1", "2026-11-24T10:00:00Z"],
    ]);
    const clients = labHome(rows, { ...NO_PINS, channels: ["g2"] }, folders, undefined, nameOf, "f1");
    expect(clients.pinned.map((r) => r.key)).toEqual(["c:g2"]);
    expect(clients.rest.map((r) => r.key)).toEqual(["c:g1"]);
    const empty = labHome(rows, NO_PINS, folders, undefined, nameOf, "f2");
    expect([...empty.pinned, ...empty.rest]).toEqual([]);
  });

  test("Conversas follows the web's rule for who gets it, drops the widgets, and pins Doug #1 above the list", () => {
    const screen = readFileSync(join(import.meta.dir, "../../src/features/chats/ChatsScreen.tsx"), "utf8");
    expect(screen).toContain("const lab = labShape(org);");
    expect(screen).toMatch(
      /\{lab \? null :\s*\(\s*<SectionErrorBoundary component="HomeWidgets" screen="\/">\s*<HomeWidgets \/>\s*<\/SectionErrorBoundary>\s*\)\}/,
    );
    expect(screen).toContain("shouldShowPinnedDoug(");
    expect(screen).toContain("withoutPinnedLab(");
    expect(screen).toContain("<PinnedDougCard");
    expect(screen.indexOf("<PinnedDougCard")).toBeLessThan(screen.indexOf("labView ? ("));
    const menus = readFileSync(join(import.meta.dir, "../../src/features/chats/lab-menus.tsx"), "utf8");
    // The person's own categories, saved with their sidebar view, the same on every device.
    expect(menus).toContain("setView((now) => ({ ...now, folders: change(now.folders ?? []) }));");
  });

  test("Doug stays pinned #1 above unread rows in Todas and is never duplicated below", () => {
    expect(
      shouldShowPinnedDoug({ hasPinnedRow: true, pinnedUnread: 0, lab: true, unreadOnly: false, hasOpenFolder: false }),
    ).toBe(true);
    expect(
      shouldShowPinnedDoug({ hasPinnedRow: true, pinnedUnread: 3, lab: true, unreadOnly: false, hasOpenFolder: false }),
    ).toBe(true);
    expect(
      shouldShowPinnedDoug({
        hasPinnedRow: true,
        pinnedUnread: 0,
        lab: false,
        unreadOnly: false,
        hasOpenFolder: false,
      }),
    ).toBe(true);
    expect(
      shouldShowPinnedDoug({ hasPinnedRow: true, pinnedUnread: 0, lab: true, unreadOnly: true, hasOpenFolder: false }),
    ).toBe(false);
    expect(
      shouldShowPinnedDoug({ hasPinnedRow: true, pinnedUnread: 2, lab: true, unreadOnly: true, hasOpenFolder: false }),
    ).toBe(true);
    expect(
      shouldShowPinnedDoug({ hasPinnedRow: true, pinnedUnread: 1, lab: true, unreadOnly: false, hasOpenFolder: true }),
    ).toBe(false);
    expect(
      shouldShowPinnedDoug({
        hasPinnedRow: false,
        pinnedUnread: 0,
        lab: true,
        unreadOnly: false,
        hasOpenFolder: false,
      }),
    ).toBe(false);

    const rows = [
      dm("agent", "doug", "2026-11-20T10:00:00Z", "ch-doug", 2),
      dm("agent", "ada", "2026-11-25T10:00:00Z", "ch-ada", 1),
      dm("person", "rosa", "2026-11-26T10:00:00Z", "ch-rosa", 0),
      group("g1", "2026-11-24T10:00:00Z"),
    ];
    const home = labHome(rows, { ...NO_PINS, channels: ["g1"] }, [], "doug", nameOf);
    expect(home.pinned.map((r) => r.key)).toEqual(["a:doug", "c:g1"]);

    const withoutDoug = withoutPinnedLab(home, "doug");
    expect(withoutDoug.pinned.map((r) => r.key)).toEqual(["c:g1"]);
    expect(withoutDoug.rest.map((r) => r.key)).toEqual(["p:rosa", "a:ada"]);

    const split = splitUnreadLab(withoutDoug.pinned, withoutDoug.rest);
    expect(split.unread.map((r) => r.key)).toEqual(["a:ada"]);
    expect(split.pinned.map((r) => r.key)).toEqual(["c:g1"]);
    expect(split.rest.map((r) => r.key)).toEqual(["p:rosa"]);
    const allBelow = [...split.unread, ...split.pinned, ...split.rest].map((r) => r.key);
    expect(allBelow).not.toContain("a:doug");
    expect(withoutPinnedLab(home, undefined)).toEqual(home);
  });

  test("PinnedDougCard uses compact green-tinted Liquid Glass and TabScreen shrinks Conversas large title", () => {
    expect(PINNED_DOUG_AVATAR).toBe(36);
    expect(PINNED_DOUG_MIN_HEIGHT).toBeGreaterThanOrEqual(56);
    expect(PINNED_DOUG_MIN_HEIGHT).toBeLessThanOrEqual(60);
    expect(PINNED_DOUG_RADIUS).toBeGreaterThanOrEqual(18);
    expect(PINNED_DOUG_RADIUS).toBeLessThanOrEqual(20);

    const dark = pinnedDougSurface("dark");
    const light = pinnedDougSurface("light");
    expect(dark.tint).toBe("rgba(217, 119, 6, 0.11)");
    expect(light.tint).toBe("rgba(217, 119, 6, 0.14)");
    expect(dark.rim.borderTopColor).toBe("rgba(217, 119, 6, 0.28)");
    expect(light.rim.borderTopColor).toBe("rgba(180, 83, 9, 0.22)");
    expect(dark.rim.borderTopColor).not.toBe(dark.rim.borderBottomColor);
    expect(light.rim.borderTopColor).not.toBe(light.rim.borderBottomColor);

    for (const lang of ["pt-BR", "en"]) {
      const w = pinnedDougWords(lang);
      for (const text of [w.tag, w.quietFallback, w.pinnedCue]) {
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toContain(";");
        expect(text).not.toContain("—");
        expect(MAKER_WORDS.test(text)).toBe(false);
      }
    }

    const card = readFileSync(join(import.meta.dir, "../../src/features/chats/PinnedDougCard.tsx"), "utf8");
    expect(card).toContain("<Glass");
    expect(card).toContain("liquid");
    expect(card).toContain("intensity={34}");
    expect(card).toContain("usePlateEdge()");
    expect(card).toContain("<AgentFace");
    expect(card).toContain("size={PINNED_DOUG_AVATAR}");
    expect(card).toContain("<PressScale");
    expect(card).toContain("to={0.98}");
    expect(card).toContain("contentStyle={styles.pressContent}");
    expect(card).not.toContain("boxShadow");
    expect(card).not.toContain("BlurView");

    const tab = readFileSync(join(import.meta.dir, "../../src/features/shell/TabScreen.tsx"), "utf8");
    expect(tab).toContain("largeRow: { paddingHorizontal: PAGE_X, paddingTop: 10, paddingBottom: 8 }");
    expect(tab).toContain(
      "largeTitle: { fontFamily: DB_FONTES.titulo800, fontSize: 23, lineHeight: 28, letterSpacing: -0.55 }",
    );
  });
});
