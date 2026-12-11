import type { PromptSkillEntry } from "../context/skill-rules";
import { LOCAL_SCRIPTS_KNOWLEDGE } from "./local-scripts";
import type { DefaultKnowledge } from "./types";
import { WEB_SCRAPING_KNOWLEDGE } from "./web-scraping";

/**
 * Built-in knowledge (docs/adr/doug-0162-default-agent-knowledge.md): guides that live in code, never in a
 * workspace's skills, offered to every agent that may load skills. Named only in `load_skill`'s description, listed
 * under "# Available skills" only when the conversation calls for one, and given to a Claude Code session as a skill
 * folder. A workspace skill of the same slug always takes its place.
 */

export { LOCAL_SCRIPTS_KNOWLEDGE, matchesLocalScripts } from "./local-scripts";
export type { DefaultKnowledge } from "./types";
export { matchesWebScraping, WEB_SCRAPING_KNOWLEDGE } from "./web-scraping";

/** How long the built-in names inside `load_skill`'s description may be: that description goes into every run. */
export const DEFAULT_KNOWLEDGE_HINT_MAX_CHARS = 160;
/** How long one guide may be. */
export const DEFAULT_KNOWLEDGE_BODY_MAX = 64 * 1024;

export const DEFAULT_KNOWLEDGE: readonly DefaultKnowledge[] = [WEB_SCRAPING_KNOWLEDGE, LOCAL_SCRIPTS_KNOWLEDGE];

export function defaultKnowledgeBySlug(name: string): DefaultKnowledge | null {
  const slug = name.trim().toLowerCase();
  return DEFAULT_KNOWLEDGE.find((k) => k.slug === slug) ?? null;
}

/** The built-in names for `load_skill`'s description, whole entries only, within `DEFAULT_KNOWLEDGE_HINT_MAX_CHARS`. */
export function defaultKnowledgeHint(): string {
  let out = "";
  for (const k of DEFAULT_KNOWLEDGE) {
    const next = out ? `${out}, ${k.hint}` : k.hint;
    if (next.length > DEFAULT_KNOWLEDGE_HINT_MAX_CHARS) break;
    out = next;
  }
  return out;
}

/** The built-in knowledge a conversation's words call for. */
export function matchingDefaultKnowledge(text: string): DefaultKnowledge[] {
  if (!text.trim()) return [];
  return DEFAULT_KNOWLEDGE.filter((k) => k.matches(text));
}

const lowered = (names: Iterable<string>) => new Set([...names].map((n) => n.trim().toLowerCase()));

/** The skills to list, with the built-in knowledge the words call for after them, unless a skill has its slug. */
export function withMatchingDefaultKnowledge<T extends PromptSkillEntry>(
  skills: readonly T[],
  contextText: string,
): PromptSkillEntry[] {
  const taken = lowered(skills.map((s) => s.name));
  const extra = matchingDefaultKnowledge(contextText)
    .filter((k) => !taken.has(k.slug))
    .map((k) => ({ name: k.slug, description: k.description }));
  return [...skills, ...extra];
}

/** The built-in knowledge as skill folders for a Claude Code session, except the slugs a workspace skill holds. */
export function defaultKnowledgeCliSkills(
  existingSlugs: ReadonlySet<string>,
): { slug: string; description: string; body: string }[] {
  const taken = lowered(existingSlugs);
  return DEFAULT_KNOWLEDGE.filter((k) => !taken.has(k.slug)).map((k) => ({
    slug: k.slug,
    description: k.description,
    body: k.body,
  }));
}

/** The line a CLI turn reads when its words call for built-in knowledge, or "". */
export function defaultKnowledgeTurnHint(entries: readonly DefaultKnowledge[]): string {
  if (entries.length === 0) return "";
  return `# Built-in knowledge\nRelevant default knowledge for this task: load ${entries.map((e) => `\`${e.slug}\``).join(", ")} with \`load_skill\` before acting.`;
}
