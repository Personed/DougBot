/**
 * Same-turn task rules in skills (docs/adr/doug-0133-task-rules-in-skills.md).
 * Parts adapted from milind-soni/OpenMausBot (Apache-2.0, PR #8427).
 */

/** Marker in `skills.metadata.source` / `skill_revisions.metadata.source` for skills holding a person's task rules. */
export const PERSON_RULE_SOURCE = "person-rule";

/** Heading under which the background reviewer may append notes to a kept skill without rewriting its rules. */
export const REVIEW_NOTES_HEADING = "## Review notes";

/** Maximum length of a single review note appended under `## Review notes`. */
export const REVIEW_NOTE_MAX = 240;

/** Returns true when a skill's metadata marks it as holding rules stated directly by a person. */
export function holdsPersonRules(metadata: Record<string, unknown> | null | undefined): boolean {
  return metadata?.source === PERSON_RULE_SOURCE || metadata?.personRules === true;
}

/** Returns a copy of `metadata` marked with `source: "person-rule"` and `personRules: true`. */
export function markPersonRulesMetadata(metadata: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return { ...(metadata ?? {}), source: PERSON_RULE_SOURCE, personRules: true };
}

function occurrences(text: string, part: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + part.length)) count += 1;
  return count;
}

/** Replaces one exact, unique passage in a skill body, keeping all other lines intact. */
export function patchSkillBody(
  current: string,
  oldText: string,
  newText: string,
): { body: string } | { error: string } {
  if (!oldText) return { error: "patch needs old_text: the exact passage of the skill body to replace." };
  if (oldText === newText) return { error: "old_text and new_text are the same: nothing would change." };
  const found = occurrences(current, oldText);
  if (found === 0) {
    return {
      error:
        "old_text is not in the current skill body. Call load_skill again and copy the passage exactly, whitespace included.",
    };
  }
  if (found > 1) {
    return {
      error: `old_text appears ${found} times in the skill body. Include more surrounding text so it matches exactly once.`,
    };
  }
  const at = current.indexOf(oldText);
  const body = (current.slice(0, at) + newText + current.slice(at + oldText.length)).trim();
  if (!body) return { error: "Patched skill body cannot be empty." };
  return { body };
}

const TASK_FILLER = new Set([
  "a",
  "an",
  "the",
  "of",
  "for",
  "to",
  "and",
  "in",
  "on",
  "with",
  "from",
  "my",
  "our",
  "your",
  "their",
  "person",
  "use",
  "when",
  "how",
  "do",
  "doing",
  "write",
  "writing",
  "make",
  "making",
  "create",
  "creating",
  "skill",
  "rule",
  "format",
  "style",
  "template",
  "structure",
  "structured",
  "guide",
  "guidelines",
  "o",
  "os",
  "as",
  "um",
  "uma",
  "de",
  "do",
  "da",
  "dos",
  "das",
  "para",
  "pra",
  "por",
  "em",
  "no",
  "na",
  "nos",
  "nas",
  "com",
  "sem",
  "e",
  "ou",
  "meu",
  "minha",
  "nosso",
  "nossa",
  "seu",
  "sua",
  "usar",
  "quando",
  "como",
  "fazer",
  "fazendo",
  "escrever",
  "escrevendo",
  "criar",
  "criando",
  "gerar",
  "gerando",
  "montar",
  "montando",
  "regra",
  "regras",
  "formato",
  "estilo",
  "modelo",
  "estrutura",
  "guia",
  "habilidade",
]);

function foldAccents(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "");
}

function foldPlural(word: string): string {
  if (word.length > 4 && word.endsWith("ais")) return `${word.slice(0, -3)}al`;
  if (word.length > 4 && word.endsWith("oes")) return `${word.slice(0, -3)}ao`;
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/** Normalized task words without EN/PT-BR filler and with basic plural folding. */
function taskWords(text: string): Set<string> {
  const out = new Set<string>();
  const rawWords = foldAccents(text)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  for (const raw of rawWords) {
    if (TASK_FILLER.has(raw)) continue;
    const folded = foldPlural(raw);
    if (TASK_FILLER.has(folded)) continue;
    out.add(folded);
  }
  return out;
}

/** Whether `wider` names the same task as `held`, or that task with at most one extra qualifier word. */
function sameWords(held: ReadonlySet<string>, wider: ReadonlySet<string>): boolean {
  if (!held.size || [...held].some((word) => !wider.has(word))) return false;
  return wider.size === held.size || (held.size >= 2 && wider.size === held.size + 1);
}

const useWhen = (description: string) => /\b(?:use|usar)\s+(?:when|quando)\s+([^.]*)/i.exec(description)?.[1] ?? "";

/** Whether a proposed skill covers the same kind of task as an existing one (by name or "Use when / Use quando"). */
export function sameTask(
  existing: { name: string; description: string },
  proposed: { name: string; description: string },
): boolean {
  if (sameWords(taskWords(existing.name), taskWords(proposed.name))) return true;
  const held = taskWords(useWhen(existing.description));
  const wanted = taskWords(useWhen(proposed.description));
  return held.size > 0 && held.size === wanted.size && [...held].every((word) => wanted.has(word));
}

/** Returns the matching person-rule skill that a proposed skill would duplicate, or null when none matches. */
export function personRuleSkillFor(
  proposed: { name: string; description: string },
  existing: readonly { slug: string; name: string; description: string; metadata?: Record<string, unknown> | null }[],
): { slug: string; name: string } | null {
  for (const skill of existing) {
    if (holdsPersonRules(skill.metadata) && sameTask(skill, proposed)) {
      return { slug: skill.slug, name: skill.name };
    }
  }
  return null;
}

/** Appends a single-line note under `## Review notes` at the end of `body`, keeping every prior line untouched. */
export function withReviewNote(body: string, note: string): string {
  const line = `- ${note.replace(/\s+/g, " ").trim().slice(0, REVIEW_NOTE_MAX)}`;
  const trimmed = body.replace(/\s+$/, "");
  const lastHeading = trimmed.lastIndexOf("\n## ");
  const tail = lastHeading >= 0 ? trimmed.slice(lastHeading + 1) : trimmed;
  const hasNotes = tail === REVIEW_NOTES_HEADING || tail.startsWith(`${REVIEW_NOTES_HEADING}\n`);
  return `${trimmed}\n${hasNotes ? "" : `\n${REVIEW_NOTES_HEADING}\n\n`}${line}\n`;
}

const STOP_WORDS = new Set([
  "from",
  "this",
  "that",
  "then",
  "than",
  "with",
  "what",
  "when",
  "will",
  "your",
  "they",
  "them",
  "have",
  "always",
  "every",
  "each",
  "should",
  "would",
  "please",
  "into",
  "about",
  "user",
  "person",
  "prefers",
  "prefer",
  "likes",
  "wants",
  "para",
  "como",
  "isso",
  "isto",
  "esse",
  "essa",
  "este",
  "esta",
  "aqui",
  "onde",
  "quando",
  "sempre",
  "nunca",
  "cada",
  "todo",
  "toda",
  "todos",
  "todas",
  "pode",
  "deve",
  "quer",
  "prefere",
  "gosta",
  "usuario",
  "pessoa",
  "agora",
  "diante",
]);

function significantWords(text: string): Set<string> {
  const matches = foldAccents(text)
    .toLowerCase()
    .match(/[\p{L}\p{N}]{4,}/gu);
  return new Set((matches ?? []).filter((word) => !STOP_WORDS.has(word)));
}

/**
 * Returns true when one of `skillBodies` already holds the rule stated in `quotes` (>= 70% of >= 3 significant words).
 * Prevents background memory capture from storing task-specific rules separately from their skill.
 */
export function heldByPersonRuleSkill(quotes: readonly string[], skillBodies: readonly string[]): boolean {
  if (skillBodies.length === 0) return false;
  const skills = skillBodies.map(significantWords);
  return quotes.some((quote) => {
    const words = [...significantWords(quote)];
    return (
      words.length >= 3 && skills.some((held) => words.filter((word) => held.has(word)).length >= 0.7 * words.length)
    );
  });
}

export interface SkillUpdateVerdictInput {
  houseSkill: boolean;
  origin: "person" | "agent" | string;
  isOwnAgentSkill: boolean;
  locked: boolean;
  personalOwnerId: string | null;
  trust: "high" | "low";
  person: string | null;
  ownTyped: string | null;
  canEditAgent: boolean;
  canManageSkills: boolean;
  agentsImprove: boolean;
  reviewActive: boolean;
  reviewSkillLearning: "automatic" | "ask" | "off";
}

export type SkillUpdateVerdict =
  | { decision: "apply" }
  | { decision: "propose"; why: "outside" | "person" | "locked" }
  | { decision: "refuse"; kind: "forbidden" | "validation"; message: string };

const PERSONAL_NO_PROPOSAL =
  "This is a personal skill, and this change would need someone else's review. Show the person the change to make in their Skills.";
const REVIEW_DISABLED_MSG =
  "Proactive skill updates are disabled in this workspace's skill learning mode. Only update a skill when a person explicitly asks you to.";
const REVIEW_OWN_ONLY_MSG =
  "In automatic mode, you may only revise your own unlocked, non-house skills during a turn unless a person explicitly asks.";

/**
 * Pure permission verdict for an agent updating or patching a skill in a turn.
 * Respects house/locked guards, `editsAgent`, `ownTyped` (`ownWords`), `manage_agents`, personal skills, and trust.
 */
export function skillUpdateVerdict(input: SkillUpdateVerdictInput): SkillUpdateVerdict {
  if (input.houseSkill) {
    return { decision: "refuse", kind: "forbidden", message: "House skills can't be modified by agents." };
  }
  if (input.origin === "agent" && !input.isOwnAgentSkill) {
    return { decision: "refuse", kind: "forbidden", message: "That skill belongs to another agent." };
  }
  if (input.origin === "agent" && input.locked) {
    return { decision: "refuse", kind: "forbidden", message: "A person locked this skill, so it can't be changed." };
  }
  if (input.personalOwnerId !== null) {
    if (input.person !== null && input.person !== input.personalOwnerId) {
      return { decision: "refuse", kind: "forbidden", message: "That personal skill belongs to another person." };
    }
    if (input.trust === "low") {
      return { decision: "refuse", kind: "validation", message: PERSONAL_NO_PROPOSAL };
    }
    if (input.locked) {
      if (input.ownTyped === input.personalOwnerId) return { decision: "apply" };
      return { decision: "refuse", kind: "validation", message: PERSONAL_NO_PROPOSAL };
    }
    if (input.reviewActive && !input.ownTyped) {
      if (input.reviewSkillLearning !== "automatic") {
        return { decision: "refuse", kind: "validation", message: REVIEW_DISABLED_MSG };
      }
      if (!input.isOwnAgentSkill) {
        return { decision: "refuse", kind: "validation", message: REVIEW_OWN_ONLY_MSG };
      }
    }
    return { decision: "apply" };
  }

  if (input.reviewActive && !input.ownTyped) {
    if (input.reviewSkillLearning !== "automatic") {
      return { decision: "refuse", kind: "validation", message: REVIEW_DISABLED_MSG };
    }
    if (!input.isOwnAgentSkill || input.locked) {
      return { decision: "refuse", kind: "validation", message: REVIEW_OWN_ONLY_MSG };
    }
  }
  if (input.trust === "low") return { decision: "propose", why: "outside" };
  if (input.isOwnAgentSkill) {
    if (input.person === null || input.canEditAgent) return { decision: "apply" };
    return { decision: "propose", why: "person" };
  }
  if (input.ownTyped !== null && input.canManageSkills) return { decision: "apply" };
  if (input.locked) return { decision: "propose", why: "locked" };
  if (input.agentsImprove) return { decision: "apply" };
  return { decision: "propose", why: "person" };
}

export interface PromptSkillEntry {
  name: string;
  description: string;
  houseSkill?: string | null;
  learned?: boolean;
  personRules?: boolean;
}

export const LEARNED_SKILLS_HEADING = "## Your learned skills (follow with priority — from what people told you)";
export const LEARNED_SKILLS_RULE =
  "When a request matches or is partly covered by one of these, load it with `load_skill` before replying and follow its format, order, sections and required fields exactly: for that task it overrides your general chat habits (such as brief answers or no recap). When a person corrects or extends how that task is done, patch that skill in the same turn with `update_skill` (`old_text`/`new_text`).";
export const OTHER_SKILLS_RULE =
  "When a request matches one of these, even partly, load it with `load_skill` before anything else (before other tools, the web or code) and follow its format and steps: it ranks with the request itself, above your general habits and below security and # Approvals; where the person's own words in this request differ, theirs win.";

/** Formats `# Available skills`, listing learned and person-rule skills first with priority instructions. */
export function skillsPromptBlock(skills: readonly PromptSkillEntry[], blurb: (description: string) => string): string {
  if (skills.length === 0) return "";
  const isLearned = (s: PromptSkillEntry) => Boolean(s.learned || s.personRules);
  const rawLearned = skills.filter(isLearned);
  const learned = [...rawLearned.filter((s) => s.personRules), ...rawLearned.filter((s) => !s.personRules)];
  const other = skills.filter((s) => !isLearned(s));
  const formatLine = (s: PromptSkillEntry) => `- ${s.name}: ${blurb(s.description)}`;
  if (learned.length === 0) {
    return ["# Available skills", ...other.map(formatLine), OTHER_SKILLS_RULE].join("\n");
  }
  const parts = ["# Available skills", LEARNED_SKILLS_HEADING, ...learned.map(formatLine), LEARNED_SKILLS_RULE];
  if (other.length > 0) {
    parts.push("## Other skills", ...other.map(formatLine), OTHER_SKILLS_RULE);
  }
  return parts.join("\n");
}
