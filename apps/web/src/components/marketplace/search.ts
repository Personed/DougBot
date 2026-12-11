import type { MarketplaceBotView, MarketplaceOperationView, MarketplaceSkillView } from "@talos/client";
import { matchesWords } from "@talos/ui";

/** What the search reads of an item, as the server's own search does. */
type Item = MarketplaceBotView | MarketplaceSkillView | MarketplaceOperationView;

const textOf = (item: Item) =>
  [
    item.name,
    item.slug,
    item.summary,
    item.description,
    item.category,
    ...item.tags,
    ...("handle" in item ? [item.handle, item.role, ...item.skills.flatMap((s) => [s.name, s.slug])] : []),
    ...("members" in item ? item.members.flatMap((m) => [m.title, m.role, ...m.skills.map((s) => s.name)]) : []),
  ].join(" ");

export const searchItems = <T extends Item>(items: T[], query: string): T[] =>
  query.trim() ? items.filter((item) => matchesWords(textOf(item), query)) : items;
