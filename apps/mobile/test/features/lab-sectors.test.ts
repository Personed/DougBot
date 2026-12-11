import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sectorFolders, sectorTab } from "@talos/client/lib/lab-list";
import { movePin, pinnedOrder } from "@talos/client/lib/sidebar-view";
import { labHome, pinStep, withoutPinnedLab } from "../../src/features/chats/lab-list";
import type { ConversationRow } from "../../src/features/chats/logic";
import {
  labParts,
  openSectorOf,
  PARTS_OPEN_UP_TO,
  partOpen,
  partSummary,
  partsOpenByDefault,
  REST_PART,
  sectorPart,
  sectorsShown,
  setAllParts,
  togglePart,
} from "../../src/features/chats/sectors";

// The web's #497 (the team's sectors as Conversas' chips and parts), #472 (the pinned in the person's order) and #466
// (a file taken off a task) on the phone.

const dm = (type: "agent" | "person", id: string, at: string | null, unread = 0): ConversationRow => ({
  kind: "dm",
  key: `d:ch-${id}`,
  channelId: `ch-${id}`,
  with: { type, id, name: id, handle: null },
  last: null,
  at,
  unread,
  working: false,
});
const group = (id: string, at: string | null, unread = 0, mentions = 0): ConversationRow => ({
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
  unread,
  mentions,
});
const nameOf = (r: ConversationRow) => (r.kind === "dm" ? r.with.name : r.kind === "channel" ? r.name : "");
const NO_PINS = { agents: [], channels: [], people: [] };

const rows = [
  dm("agent", "doug", "2026-12-09T11:00:00Z"),
  dm("agent", "luna", "2026-12-09T10:42:00Z", 2),
  group("geral", "2026-12-09T10:40:00Z", 1, 1),
  dm("agent", "marco", "2026-12-09T10:30:00Z"),
  dm("agent", "teo", "2026-12-09T09:15:00Z"),
  dm("person", "paula", "2026-12-08T18:00:00Z"),
  dm("agent", "solto", null),
];
const sectors = [
  { id: "atd", name: "Atendimento", agentIds: ["teo", "luna"] },
  { id: "vendas", name: "Vendas", agentIds: ["marco"] },
  { id: "vazio", name: "Financeiro", agentIds: ["ninguem"] },
];

describe("the team's sectors in Conversas", () => {
  test("only a sector with an agent the list shows gets a chip; a chip gone falls back to Todas", () => {
    const shown = sectorsShown(sectors, rows);
    expect(shown.map((s) => s.id)).toEqual(["atd", "vendas"]);
    expect(openSectorOf(sectorTab("vendas"), shown)?.name).toBe("Vendas");
    expect(openSectorOf(sectorTab("vazio"), shown)).toBeNull();
    expect(openSectorOf("unread", shown)).toBeNull();
    expect(openSectorOf(null, shown)).toBeNull();
  });

  test("a sector's chip lists its agents alone, newest first, its pinned on top, never the Doug", () => {
    const atd = sectors[0];
    if (!atd) throw new Error("no sector");
    const inDoug = { ...atd, agentIds: [...atd.agentIds, "doug"] };
    const list = withoutPinnedLab(
      labHome(rows, { ...NO_PINS, agents: ["teo"] }, sectorFolders([inDoug]), "doug", nameOf, sectorTab("atd")),
      "doug",
    );
    expect(list.pinned.map((r) => r.key)).toEqual(["a:teo"]);
    expect(list.rest.map((r) => r.key)).toEqual(["a:luna"]);
  });

  test("Todas stands in parts: each sector, then everything else; with no sector, one list", () => {
    const todas = labHome(rows, NO_PINS, [], "doug", nameOf);
    const parts = labParts(todas.rest, sectorsShown(sectors, rows));
    expect(parts?.sectors.map((s) => [s.sector.id, s.rows.map((r) => r.key)])).toEqual([
      ["atd", ["a:luna", "a:teo"]],
      ["vendas", ["a:marco"]],
    ]);
    expect(parts?.rest.map((r) => r.key)).toEqual(["c:geral", "p:paula", "a:solto"]);
    expect(labParts(todas.rest, [])).toBeNull();
  });

  test("a part is open by default on a small team, and remembers the person's tap either way", () => {
    expect(partsOpenByDefault(PARTS_OPEN_UP_TO)).toBe(true);
    expect(partsOpenByDefault(PARTS_OPEN_UP_TO + 1)).toBe(false);
    const id = sectorPart("atd");
    // Open by default: a tap closes it, another opens it, and nothing is left stored.
    const closed = togglePart([], id, true);
    expect(partOpen(closed, id, true)).toBe(false);
    expect(togglePart(closed, id, true)).toEqual([]);
    // Closed by default (a long team): a tap opens it and that is remembered.
    const opened = togglePart([], id, false);
    expect(opened).toEqual([`+${id}`]);
    expect(partOpen(opened, id, false)).toBe(true);
    expect(partOpen(togglePart(opened, id, false), id, false)).toBe(false);
  });

  test("Recolher todos and Expandir todos say every part, whatever its default", () => {
    const ids = [sectorPart("atd"), sectorPart("vendas"), REST_PART];
    const shut = setAllParts([`+${sectorPart("atd")}`, "group:other"], ids, false);
    for (const id of ids) {
      expect(partOpen(shut, id, true)).toBe(false);
      expect(partOpen(shut, id, false)).toBe(false);
    }
    expect(shut).toContain("group:other");
    const all = setAllParts(shut, ids, true);
    for (const id of ids) expect(partOpen(all, id, false)).toBe(true);
  });

  test("a closed part says how many messages wait in it, a mention, and who of it works", () => {
    const todas = labHome(rows, NO_PINS, [], "doug", nameOf);
    const rest = todas.rest;
    expect(partSummary(rest, new Set(["teo", "paula"]))).toEqual({ unread: 3, mention: true, working: ["teo"] });
    expect(partSummary([], new Set())).toEqual({ unread: 0, mention: false, working: [] });
  });

  test("the screen wires the chips, the parts, their menu and the Doug's rule", () => {
    const screen = readFileSync(join(import.meta.dir, "../../src/features/chats/ChatsScreen.tsx"), "utf8");
    expect(screen).toContain("hasOpenFolder: Boolean(openFolder || openSector)");
    expect(screen).toContain("labMenus.partsMenu(");
    expect(screen).toContain("useCollapsedSections<string>(STORED.sectorParts, null)");
    const menus = readFileSync(join(import.meta.dir, "../../src/features/chats/lab-menus.tsx"), "utf8");
    expect(menus).toContain('t("sidebarAgents.collapseAll")');
    expect(menus).toContain('t("sidebarAgents.expandAll")');
    expect(menus).toContain('can(org, "manage_agents")');
  });
});

describe("the pinned rows in the person's order", () => {
  const pins = { agents: ["ada", "bia"], people: ["rosa"], channels: ["g1"] };
  const pinned = [
    dm("agent", "ada", "2026-12-01T10:00:00Z"),
    dm("agent", "bia", "2026-12-09T10:00:00Z"),
    dm("person", "rosa", "2026-12-05T10:00:00Z"),
    group("g1", "2026-12-08T10:00:00Z"),
  ];

  test("the order set on the web wins over the latest message", () => {
    const order = ["c:g1", "a:ada", "p:rosa", "a:bia"];
    expect(labHome(pinned, pins, [], undefined, nameOf, null, order).pinned.map((r) => r.key)).toEqual(order);
    // With no order saved, as they were pinned: agents, people, groups.
    expect(labHome(pinned, pins, [], undefined, nameOf).pinned.map((r) => r.key)).toEqual([
      "a:ada",
      "a:bia",
      "p:rosa",
      "c:g1",
    ]);
  });

  test("Mover para cima / para baixo: one row up or down among the shown, none past either end", () => {
    const order = pinnedOrder(pins, []);
    const shown = order;
    expect(pinStep(order, shown, "a:ada", -1)).toBeNull();
    expect(pinStep(order, shown, "c:g1", 1)).toBeNull();
    expect(pinStep(order, shown, "x:none", 1)).toBeNull();
    const down = pinStep(order, shown, "a:ada", 1);
    expect(down).not.toBeNull();
    const moved = movePin(pins, [], "a:ada", down ?? 0);
    expect(moved?.pinOrder).toEqual(["a:bia", "a:ada", "p:rosa", "c:g1"]);
    const up = pinStep(order, shown, "c:g1", -1);
    expect(movePin(pins, [], "c:g1", up ?? 0)?.pinOrder).toEqual(["a:ada", "a:bia", "c:g1", "p:rosa"]);
  });

  test("a pin with no row shown keeps its place when a shown one steps over it", () => {
    const order = pinnedOrder(pins, []);
    // Rosa was never written to: her row isn't shown, Bia steps down past Rosa's place to after the group.
    const shown = ["a:ada", "a:bia", "c:g1"];
    const to = pinStep(order, shown, "a:bia", 1);
    expect(movePin(pins, [], "a:bia", to ?? 0)?.pinOrder).toEqual(["a:ada", "p:rosa", "c:g1", "a:bia"]);
  });

  test("the phone saves the order and takes an unpinned row out of it, as the web", () => {
    const src = readFileSync(join(import.meta.dir, "../../src/features/chats/pins.ts"), "utf8");
    expect(src).toContain("pinOrder: now.pinOrder?.filter((k) => k !== key)");
    expect(src).toContain("movePin(");
  });
});

describe("a file taken off a task", () => {
  test("the task's Ligados offers each file's × through the issue's PATCH", () => {
    const src = readFileSync(join(import.meta.dir, "../../src/features/issues/IssueScreen.tsx"), "utf8");
    expect(src).toContain("patch: { removeFiles: [a.id] }");
    expect(src).toContain('t("common.removeName", { name: a.title })');
  });
});
