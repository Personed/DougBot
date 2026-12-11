import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connectionActs, personalAllowed } from "@talos/client/lib/connected";
import { translator } from "./fixtures";

const src = (f: string) => readFileSync(join(import.meta.dir, "../../src", f), "utf8");

// The phone carries only what makes a personal connection exist there (ADR 0099 addendum): any member connects their
// own, who manages connectors chooses "Para quem", and a person's own is theirs to change. Others' personal rows,
// "Tirar de um agente" and moving one to the team stay on the web.
describe("Conectores on the phone: a member connects their own", () => {
  test("adding is any member's, not only who manages connectors'; GitHub stays the team's", () => {
    const screen = src("features/connectors/ConnectorsScreen.tsx");
    expect(screen).toContain("const mayAdd = !frozen;");
    expect(screen).toContain("if (!admin && connect && !personalAllowed(connect)) return;");
    // A person's own tile is marked, and said to a screen reader.
    expect(screen).toContain('const own = item.ownerUserId ? t("vault.tab.personal") : null;');
    expect(personalAllowed("github")).toBe(false);
    expect(personalAllowed("linear")).toBe(true);
  });

  test("what waits on the person is what they decide: the team's for who manages connectors, their own", () => {
    expect(connectionActs({ ownerUserId: "bia" }, "bia", false).change).toBe(true);
    expect(connectionActs({ ownerUserId: null }, "bia", false).change).toBe(false);
    expect(connectionActs({ ownerUserId: "walter" }, "bia", true).change).toBe(false);
    expect(src("features/connectors/ConnectorsScreen.tsx")).toContain(
      "const decides = (i: ConnectedItem) => !frozen && connectionActs(i, me, admin).change;",
    );
  });

  test("one connection's own screen speaks of it alone, and its person changes it", () => {
    const screen = src("features/connectors/ConnectionScreen.tsx");
    expect(screen).toContain('t("connectors.personal.noteOne")');
    expect(screen).toContain('connectionActs(item, me, can(org, "manage_connectors")).change');
  });

  test("a mailbox is changed by its person, or by who manages connectors when it has none", () => {
    expect(src("features/connectors/MailboxSheet.tsx")).toContain(
      'const acts = connectionActs(account, me, can(org, "manage_connectors"));',
    );
  });
});

describe("Connecting on the phone: Para quem and the closing line", () => {
  test("a personal connection says so on every call; the team's sends nothing new", () => {
    const sheet = src("features/connectors/ConnectSheet.tsx");
    expect(sheet).toContain("const mine = theirs ? { personal: true } : {};");
    expect(sheet.match(/\.\.\.mine/g)?.length).toBe(4);
    expect(sheet).toContain("const forWhom = !item && !teamOnly && members > 1;");
    expect(sheet).toContain('t("connectors.personal.teamLocked")');
    expect(sheet).toContain('t("connectors.personal.done")');
    // A connection already there is looked up among the person's own when they may not add the team's.
    expect(sheet).toContain("connectionOf(def, admin ? owned.team : owned.mine)");
  });

  test("the words, in Portuguese and English", async () => {
    const pt = await translator("pt-BR");
    const en = await translator("en");
    expect(pt("connectors.personal.done")).toBe("Seus agentes só usam quando você pede.");
    expect(en("connectors.personal.done")).toBe("Your agents use it only when you ask.");
    expect(pt("connectors.personal.of", { name: "Bia" })).toBe("Pessoal de Bia");
  });
});
