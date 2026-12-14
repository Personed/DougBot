/**
 * Explicit composer skill mentions (`/skill:<slug>` and `$<slug>`, docs/adr/doug-0172-composer-slash-commands.md).
 *
 * Parity with T3 Code's `skillMentions` + inline `$` trigger: ignores fenced/inline code spans and
 * numeric/currency dollar expressions (`$50`, `$10k`, `R$100`, `$5-10`, `$20/month`), and instructs the agent
 * to load matched skills via `load_skill` without ever inlining raw or protected skill bodies (`doug-0063`).
 */

const SLUG_CHARS = "[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}";
const DOLLAR_SLUG = '(?:^|[\\s([{"\'“‘])\\$([a-zA-Z][a-zA-Z0-9_-]{0,63})(?=$|[\\s.,;:!?\\])}"”’])';
const SLASH_SKILL = new RegExp(`(?:^|[\\s([{"'“‘])/skill:(${SLUG_CHARS})(?=$|[\\s.,;:!?\\])}"”’])`, "g");

const CURRENCY_TOKEN_RE = /^\d+(?:[.,_]\d+)*(?:[kmb])?(?:[-–]\d+(?:[.,_]\d+)*(?:[kmb])?)?(?:\/[a-zA-Z]{1,16})?$/i;

/** Returns true for tokens right after `$` that represent prices or quantities (`$50`, `$10k`, `$9.99`, `$5-10`). */
export function isCurrencyAmountToken(rawAfterDollar: string): boolean {
  const token = rawAfterDollar.trim();
  if (!token) return false;
  if (/^\d/.test(token)) return true;
  return CURRENCY_TOKEN_RE.test(token);
}

/** Masks fenced code blocks and inline code spans while preserving string length for surrounding boundaries. */
function stripCodeSegments(text: string): string {
  const withoutFences = text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (m) => " ".repeat(m.length));
  return withoutFences.replace(/`[^`\n]+`/g, (m) => " ".repeat(m.length));
}

/** Extracts unique lowercased skill slugs invoked via `/skill:<slug>` or `$<slug>` outside code blocks. */
export function extractSkillMentions(text: string): string[] {
  if (!text) return [];
  const clean = stripCodeSegments(text);
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | undefined) => {
    const slug = raw?.trim().toLowerCase();
    if (!slug || isCurrencyAmountToken(slug) || seen.has(slug)) return;
    seen.add(slug);
    found.push(slug);
  };

  for (const match of clean.matchAll(SLASH_SKILL)) add(match[1]);
  const dollarRe = new RegExp(DOLLAR_SLUG, "g");
  for (const match of clean.matchAll(dollarRe)) add(match[1]);

  return found;
}

export interface RequestedSkillRef {
  slug: string;
  description?: string;
}

/** Resolves extracted mentions against the agent's available skills and built-in knowledge (without leaking hidden bodies). */
export function resolveRequestedSkills(
  text: string,
  available: readonly { slug?: string; name?: string; description?: string }[],
  defaultKnowledge: readonly { slug: string; description: string }[] = [],
): RequestedSkillRef[] {
  const slugs = extractSkillMentions(text);
  if (slugs.length === 0) return [];
  const bySlug = new Map<string, RequestedSkillRef>();
  for (const s of available) {
    const slug = (s.slug ?? s.name ?? "").trim().toLowerCase();
    if (!slug || bySlug.has(slug)) continue;
    bySlug.set(slug, { slug, ...(s.description ? { description: s.description } : {}) });
  }
  for (const k of defaultKnowledge) {
    const slug = k.slug.trim().toLowerCase();
    if (!slug || bySlug.has(slug)) continue;
    bySlug.set(slug, { slug, description: k.description });
  }
  const matched: RequestedSkillRef[] = [];
  for (const slug of slugs) {
    const hit = bySlug.get(slug);
    if (hit) matched.push(hit);
  }
  return matched;
}

/** Turn-level directive asking the agent to call `load_skill` for explicitly requested skills. */
export function requestedSkillsBlock(matched: readonly RequestedSkillRef[]): string {
  if (matched.length === 0) return "";
  const lines = matched.map((m) =>
    m.description ? `- \`${m.slug}\`: ${m.description.replace(/\s+/g, " ").trim().slice(0, 160)}` : `- \`${m.slug}\``,
  );
  return [
    "# Requested skills",
    "The person explicitly invoked these skills in this message. Call `load_skill` for each before acting or answering:",
    ...lines,
  ].join("\n");
}
