import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { BrainTurnRequest } from "@talos/adapters/machine-protocol";

/**
 * An agent's skills as Claude Code loads its own (docs/adr/doug-0068-agent-as-cli-session.md §6): a plugin folder the
 * runner owns (never the agent's folder, which the agent can write, so nothing planted there loads), one
 * `skills/<slug>/SKILL.md` per skill, passed with `--plugin-dir`. Written again whole for each process that starts;
 * the CLI reads it when it starts, so a changed skill reaches the next process (and its words the turn's context
 * update, §3).
 */

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Most skills one turn carries, and the most text of one skill. */
export const SKILLS_MAX = 100;
export const SKILL_BODY_MAX = 64 * 1024;
const DESCRIPTION_MAX = 1024;

export type CliSkill = NonNullable<BrainTurnRequest["skills"]>[number];

/** The skills a request may carry: well formed and within their limits; anything else is dropped. */
export function cliSkillsOf(skills: unknown): CliSkill[] {
  if (!Array.isArray(skills)) return [];
  const seen = new Set<string>();
  const out: CliSkill[] = [];
  for (const s of skills.slice(0, SKILLS_MAX)) {
    if (typeof s !== "object" || s === null) continue;
    const { slug, description, body } = s as Record<string, unknown>;
    if (typeof slug !== "string" || !SLUG.test(slug) || seen.has(slug)) continue;
    if (typeof description !== "string" || typeof body !== "string" || body.length > SKILL_BODY_MAX) continue;
    seen.add(slug);
    out.push({ slug, description: description.replace(/\s+/g, " ").trim().slice(0, DESCRIPTION_MAX), body });
  }
  return out;
}

/** A skill's SKILL.md: the frontmatter Claude Code reads (its name, when to use it), then its text. */
export const skillMarkdown = (s: CliSkill) =>
  `---\nname: ${s.slug}\ndescription: ${JSON.stringify(s.description)}\n---\n\n${s.body.trim()}\n`;

/**
 * Writes the agent's skills plugin under `root` (`<runner home>/brains/skills/<agent>`, mode 700/600) and returns its
 * folder, or null when there are none (an old folder is removed).
 */
export function writeSkillsPlugin(root: string, agentId: string, skills: readonly CliSkill[]): string | null {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(agentId)) return null;
  const dir = path.join(root, "skills", agentId);
  rmSync(dir, { recursive: true, force: true });
  if (skills.length === 0) return null;
  mkdirSync(path.join(dir, ".claude-plugin"), { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(dir, ".claude-plugin", "plugin.json"),
    `${JSON.stringify({ name: "agent-skills", version: "1.0.0", description: "This agent's skills." })}\n`,
    { mode: 0o600 },
  );
  for (const s of skills) {
    const folder = path.join(dir, "skills", s.slug);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(folder, "SKILL.md"), skillMarkdown(s), { mode: 0o600 });
  }
  return dir;
}
