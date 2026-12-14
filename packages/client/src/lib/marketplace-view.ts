import type { MarketplaceBotView, MarketplaceOperationView, MarketplaceSkillView } from "../marketplace/types";

/** What the search reads of an item, as the server's own search does. The web and the phone read the Marketplace alike. */
type Item = MarketplaceBotView | MarketplaceSkillView | MarketplaceOperationView;

/** Every word of the query in the text, ignoring case and accents: the kit's `matchesWords`, which this package can't import. */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const matchesWords = (text: string, query: string) => {
  const hay = fold(text);
  return fold(query)
    .split(/\s+/)
    .every((word) => hay.includes(word));
};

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

/** The handle an operation's member would get, as the server makes it (`projectSlug` in the engine). */
export function handleExample(project: string, key: string) {
  const plain = project
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let slug = plain;
  if (plain.length > 19) {
    const cut = plain.slice(0, 19);
    const atWord = cut.lastIndexOf("-");
    slug = (atWord >= 4 ? cut.slice(0, atWord) : cut).replace(/-+$/, "");
  }
  return `${slug || "proj"}-${key}`;
}
