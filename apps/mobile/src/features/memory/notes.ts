import type { Memory, WikiPageSummary } from "@talos/client";

/**
 * Memória's notes (the lab's notes page): the wiki's pages by title, and one note per agent that has memories in
 * force, by name; a search keeps what holds its words (a page by title or folder, an agent's by name or a memory).
 * Pure, so it is unit-tested.
 */
export function memoryNotes(
  pages: readonly WikiPageSummary[],
  memories: readonly Pick<Memory, "agentId" | "archived" | "text">[],
  nameOf: (agentId: string) => string,
  query: string,
): {
  pages: WikiPageSummary[];
  agents: { agentId: string; name: string; count: number; preview: string }[];
} {
  const q = query.trim().toLocaleLowerCase();
  const has = (...texts: (string | null | undefined)[]) =>
    !q || texts.some((s) => (s ?? "").toLocaleLowerCase().includes(q));
  const byAgent = new Map<string, string[]>();
  for (const m of memories) {
    if (m.archived) continue;
    byAgent.set(m.agentId, [...(byAgent.get(m.agentId) ?? []), m.text]);
  }
  const agents = [...byAgent.entries()]
    .map(([agentId, texts]) => ({ agentId, name: nameOf(agentId), texts }))
    .filter((a) => a.name && has(a.name, ...a.texts))
    .map((a) => ({
      agentId: a.agentId,
      name: a.name,
      count: a.texts.length,
      preview: (a.texts[0] ?? "").replace(/\s+/g, " ").slice(0, 90),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    pages: pages.filter((p) => has(p.title, p.folder)).sort((a, b) => a.title.localeCompare(b.title)),
    agents,
  };
}
