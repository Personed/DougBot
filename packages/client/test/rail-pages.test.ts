import { describe, expect, test } from "bun:test";
import { moveRailPage, RAIL_DEFAULT, RAIL_PAGES, railSplit, withRailPage } from "../src/lib/rail-pages";

const pages = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (list: { id: string }[]) => list.map((p) => p.id);
const all = pages(...RAIL_PAGES);

describe("the rail's pages (doug-0045's addendum of 2026-12-08)", () => {
  test("never chosen: the default on the bar, the rest under …", () => {
    const { bar, more } = railSplit(all, null);
    expect(ids(bar)).toEqual([...RAIL_DEFAULT]);
    expect(ids(more)).toEqual(RAIL_PAGES.filter((id) => !RAIL_DEFAULT.includes(id)));
  });

  test("chosen: Início first, then the person's order; a page not here waits hidden", () => {
    const { bar, more } = railSplit(pages("home", "review", "whatsapp", "drive", "team"), [
      "drive",
      "whatsapp",
      "gone",
    ]);
    expect(ids(bar)).toEqual(["home", "drive", "whatsapp"]);
    expect(ids(more)).toEqual(["review", "team"]);
  });

  test("a page goes on (at the end) and comes off; Início never moves", () => {
    const on = withRailPage(null, "apps", true);
    expect(on).toEqual([...RAIL_DEFAULT.filter((id) => id !== "home"), "apps"]);
    expect(withRailPage(on, "whatsapp", false)).not.toContain("whatsapp");
    expect(withRailPage(["drive"], "home", false)).toEqual(["drive"]);
    expect(railSplit(pages("home", "drive"), []).bar.map((p) => p.id)).toEqual(["home"]);
  });

  test("moves among the pages shown, past one that isn't here", () => {
    const saved = ["issues", "whatsapp", "drive"];
    // WhatsApp isn't here: Arquivos goes up past it, before Tarefas.
    expect(moveRailPage(saved, ["home", "issues", "drive"], "drive", -1)).toEqual(["drive", "issues", "whatsapp"]);
    expect(moveRailPage(saved, ["home", "issues", "drive"], "issues", -1)).toEqual(saved);
    expect(moveRailPage(saved, ["home", "issues", "drive"], "drive", 1)).toEqual(saved);
  });
});
