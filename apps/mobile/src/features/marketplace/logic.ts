import type {
  MarketplaceBotView,
  MarketplaceCatalogView,
  MarketplaceEditableAgent,
  MarketplaceOperationView,
  MarketplaceSkillView,
} from "@talos/client";
import { searchItems } from "@talos/client/lib/marketplace-view";
import type { missingDougAgents } from "@talos/client/lib/team-plan";
import { matchesWords } from "@talos/ui/search";

/**
 * The phone's Marketplace (docs/adr/doug-0114-marketplace-bots-skills.md), pure: which tab shows what, the search the
 * web does, and who a skill can still go to. Publishing stays on the web.
 */

export const MARKETPLACE_TABS = ["all", "operations", "bots", "skills"] as const;
export type MarketplaceTab = (typeof MARKETPLACE_TABS)[number];

export interface MarketplaceShown {
  operations: MarketplaceOperationView[];
  bots: MarketplaceBotView[];
  skills: MarketplaceSkillView[];
  /** The Doug team's highlight goes where bots show, as on the web. */
  doug: boolean;
  found: number;
}

/** What a tab and a search leave of the catalog, in the web's order: teams, bots, skills. */
export function marketplaceShown(catalog: MarketplaceCatalogView | undefined, tab: MarketplaceTab, query: string) {
  const has = (t: MarketplaceTab) => tab === "all" || tab === t;
  const operations = catalog && has("operations") ? searchItems(catalog.operations ?? [], query) : [];
  const bots = catalog && has("bots") ? searchItems(catalog.bots, query) : [];
  const skills = catalog && has("skills") ? searchItems(catalog.skills, query) : [];
  return {
    operations,
    bots,
    skills,
    doug: has("bots"),
    found: operations.length + bots.length + skills.length,
  } satisfies MarketplaceShown;
}

type DougCard = ReturnType<typeof missingDougAgents>[number];

/** The Doug team's cards a search leaves, by name, @, role and line, as the web's highlight. */
export const dougFound = (cards: readonly DougCard[], query: string) =>
  query.trim() ? cards.filter((m) => matchesWords([m.name, m.handle, m.role, m.line].join(" "), query)) : [...cards];

/** A bot that already has the skill, enabled by slug or given from the Marketplace. */
export const hasSkill = (skill: MarketplaceSkillView, agent: MarketplaceEditableAgent) =>
  agent.enabledSkillSlugs.includes(skill.slug) || skill.assignedAgentIds.includes(agent.id);

/** The faces of an operation's members, as the web draws them. */
export const operationFaces = (op: MarketplaceOperationView) =>
  op.members.map((m) => ({ key: m.key, name: m.title, handle: m.key, role: m.role, appearance: m.appearance }));
