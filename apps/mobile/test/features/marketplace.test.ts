import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  MarketplaceBotView,
  MarketplaceCatalogView,
  MarketplaceEditableAgent,
  MarketplaceOperationView,
  MarketplaceSkillView,
} from "@talos/client";
import { marketplaceWords } from "@talos/client/lib/marketplace-words";
import { TOOLS } from "../../src/features/chats/all-tools";
import { dougFound, hasSkill, marketplaceShown } from "../../src/features/marketplace/logic";

const bot = (over: Partial<MarketplaceBotView>): MarketplaceBotView =>
  ({
    id: "bot-1",
    slug: "sdr",
    name: "Sofia",
    handle: "sofia",
    role: "SDR",
    summary: "Qualifica leads",
    description: "",
    category: "sales",
    tags: [],
    skills: [],
    knowledge: [],
    ...over,
  }) as MarketplaceBotView;

const skill = (over: Partial<MarketplaceSkillView>): MarketplaceSkillView =>
  ({
    id: "skill-1",
    slug: "cold-email",
    name: "Cold email",
    summary: "Primeiro contato",
    description: "",
    category: "sales",
    tags: [],
    assignedAgentIds: [],
    ...over,
  }) as MarketplaceSkillView;

const operation = {
  id: "op-1",
  slug: "game",
  name: "Estúdio de jogos",
  summary: "",
  description: "",
  category: "engineering",
  tags: [],
  members: [],
} as unknown as MarketplaceOperationView;

const catalog = {
  categories: [],
  operations: [operation],
  bots: [bot({}), bot({ id: "bot-2", name: "Davi", handle: "davi", role: "Designer", category: "design" })],
  skills: [skill({})],
  editableAgents: [],
  permissions: { canImportBots: true, canInstallTeamSkills: true, canPublish: true },
} as MarketplaceCatalogView;

describe("the phone's Marketplace", () => {
  test("every tab shows what the web's does, the Doug team where bots show", () => {
    const all = marketplaceShown(catalog, "all", "");
    expect([all.operations.length, all.bots.length, all.skills.length, all.found, all.doug]).toEqual([
      1,
      2,
      1,
      4,
      true,
    ]);
    expect(marketplaceShown(catalog, "bots", "").doug).toBe(true);
    const skills = marketplaceShown(catalog, "skills", "");
    expect([skills.operations.length, skills.bots.length, skills.skills.length, skills.doug]).toEqual([0, 0, 1, false]);
    expect(marketplaceShown(catalog, "operations", "").found).toBe(1);
    expect(marketplaceShown(undefined, "all", "").found).toBe(0);
  });

  test("the search reads names, roles and handles, as the web's", () => {
    expect(marketplaceShown(catalog, "all", "designer").bots.map((b) => b.name)).toEqual(["Davi"]);
    expect(marketplaceShown(catalog, "all", "cold").skills.map((s) => s.name)).toEqual(["Cold email"]);
    expect(marketplaceShown(catalog, "all", "nada disso").found).toBe(0);
  });

  test("the Doug team's cards a search leaves, by name, @, role and line", () => {
    const cards = [
      { handle: "mark", name: "MARK", role: "Head de tráfego", line: "Campanhas pagas", adds: ["mark"], crew: 2 },
      { handle: "rosa", name: "ROSA", role: "Copy", line: "Textos que vendem", adds: ["rosa"], crew: 0 },
    ] as unknown as Parameters<typeof dougFound>[0];
    expect(dougFound(cards, "").map((m) => m.handle)).toEqual(["mark", "rosa"]);
    expect(dougFound(cards, "trafego").map((m) => m.handle)).toEqual(["mark"]);
  });

  test("a bot that has the skill already, by slug or from the Marketplace, can't get it again", () => {
    const agent = (over: Partial<MarketplaceEditableAgent>) =>
      ({ id: "a1", enabledSkillSlugs: [], ...over }) as MarketplaceEditableAgent;
    expect(hasSkill(skill({}), agent({}))).toBe(false);
    expect(hasSkill(skill({}), agent({ enabledSkillSlugs: ["cold-email"] }))).toBe(true);
    expect(hasSkill(skill({ assignedAgentIds: ["a1"] }), agent({}))).toBe(true);
  });

  test("it opens from Ferramentas as a pushed screen, under the web's key and words", () => {
    expect(TOOLS.find((t) => t.key === "marketplace")?.href).toBe("/marketplace");
    const layout = readFileSync(join(import.meta.dir, "../../app/(app)/_layout.tsx"), "utf8");
    expect(layout).toContain('<Stack.Screen name="marketplace" options={{ ...pushed, ...scrollUnder }} />');
    expect(marketplaceWords("pt-BR").tabs.operations).toBe("Times");
    expect(marketplaceWords("en").doug.title).toBe("Doug team");
  });
});
