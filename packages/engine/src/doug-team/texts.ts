/**
 * The Doug team's texts (docs/adr/doug-0063-protected-house-material.md §5): each template's instructions and each house
 * skill's body. They are not in this repository: the roster (names, roles, routines, which skills, descriptions) is, in
 * `agents/*.md` and `skills/<slug>/SKILL.md` with no body, and the server gets the texts at boot from where
 * `DOUG_TEAM_TEXTS` says (`loadDougTeamTexts`). Without them the Doug team is not offered, and the apps say why
 * (`dougTeamTrouble`). No imports: the tests'
 * preload sets them too.
 */

export interface DougTeamTexts {
  /** Each template's instructions, by its handle. */
  agents: Readonly<Record<string, string>>;
  /** Each house skill's body, by its slug. */
  skills: Readonly<Record<string, string>>;
  /**
   * A house skill's other files (its references), by slug and then by path relative to the skill's folder
   * (`references/tom.md`): read only by the server, like the body (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md).
   * Absent when the bundle has none.
   */
  skillFiles?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

let current: DougTeamTexts | null = null;
const listeners = new Set<() => void>();

/** The texts the server has, or null when it was given none. */
export const dougTeamTexts = () => current;

/**
 * Whether the Doug team can be made here: its texts were given, the right hand's among them (`doug`, the template the
 * team is led by). A bundle may lack others: those agents and skills are left out, the rest is offered.
 */
export const dougTeamTextsLoaded = () => dougAgentHere("doug");

/** Whether a template's instructions are among the texts. */
export const dougAgentHere = (handle: string) => Boolean(current?.agents[handle]?.trim());

/** Whether a house skill's text is among the texts. */
export const dougSkillHere = (slug: string) => Boolean(current?.skills[slug]?.trim());

/** When the texts were last taken away, or when this process started while it never had them. */
let awaySince = new Date();

/** Where the present absence starts: what was said of the texts being away before it was of an earlier one. */
export const dougTeamAwaySince = () => awaySince;

/** Sets the texts (at boot, or a test's preload); null takes them away. */
export function setDougTeamTexts(texts: DougTeamTexts | null) {
  if (current && !texts) awaySince = new Date();
  current = texts;
  if (texts) trouble = null;
  for (const l of listeners) l();
}

/**
 * Why a server that should have the team can't offer it, said to people instead of leaving the team out in silence
 * (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md, addendum 2026-12-05). `opening`: the relay is being
 * asked for the key. `no_workspace`: the relay answers, and hands the key once the server has a workspace.
 * `relay_unreachable`: it gave no answer. `relay_refused`: it answered without releasing the key.
 * `relay_off`: the texts are sealed and neither a key nor the relay is here. `unreadable`:
 * they couldn't be read or opened.
 */
export const DOUG_TEAM_TROUBLES = [
  "opening",
  "no_workspace",
  "relay_unreachable",
  "relay_refused",
  "relay_off",
  "unreadable",
] as const;
export type DougTeamTrouble = (typeof DOUG_TEAM_TROUBLES)[number];

let trouble: { cause: DougTeamTrouble; retry?: () => Promise<void>; nextTryAt: Date | null } | null = null;

/**
 * Said at boot and after each try. `asking` is given while the server goes on asking: `retry` asks now, for a person
 * who tries again, and `nextTryAt` is when it asks by itself. Without it, the answer stands until a restart. Null:
 * nothing to say.
 */
export function setDougTeamTrouble(
  cause: DougTeamTrouble | null,
  asking?: { retry: () => Promise<void>; nextTryAt?: Date | null },
) {
  trouble = cause ? { cause, retry: asking?.retry, nextTryAt: asking?.nextTryAt ?? null } : null;
}

/** Why the team isn't offered, or null: it is, or this server was never given it. */
export const dougTeamTrouble = () => (dougTeamTextsLoaded() ? null : (trouble?.cause ?? null));

/**
 * Where the house's texts stand, for the screens: here; on their way (the server goes on asking, next at
 * `nextTryAt`, null while a try is the first one); or not coming until something changes and the server restarts.
 */
export type DougTextsState =
  | { state: "ready" }
  | { state: "waiting"; cause: DougTeamTrouble; nextTryAt: Date | null }
  | { state: "refused"; cause: DougTeamTrouble };

/** Null: this server was never given the texts, so there is nothing to say of them. */
export function dougTextsState(): DougTextsState | null {
  if (dougTeamTextsLoaded()) return { state: "ready" };
  if (!trouble) return null;
  const { cause, retry, nextTryAt } = trouble;
  return retry ? { state: "waiting", cause, nextTryAt } : { state: "refused", cause };
}

/** Asks again now where that can change anything; resolves once the answer is in. */
export async function retryDougTeam() {
  if (!dougTeamTextsLoaded()) await trouble?.retry?.();
}

/** Called whenever the texts change: what read them (the parsed templates, the fingerprints) reads them again. */
export function onDougTeamTexts(listener: () => void) {
  listeners.add(listener);
}

/** A Markdown file's body: what follows its frontmatter, or the whole file without one. */
export const bodyOf = (text: string) => {
  const m = /^---\n[\s\S]*?\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n?/g, "\n"));
  return (m ? (m[1] ?? "") : text).trim();
};

/**
 * Whether a skill file's path stays inside its skill's folder: relative, with no `..`, no empty or `.` part and no
 * backslash, so nothing that serves it by path can be walked out of the skill.
 */
export function safeSkillFilePath(path: string) {
  if (!path || path.length > 200 || path.startsWith("/") || path.includes("\\") || path.includes("\0")) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/**
 * The texts as a bundle carries them (`{ agents, skills, skillFiles? }`, strings by handle and slug, and a skill's other
 * files by slug and relative path), or a thrown error. A bundle without `skillFiles` reads as before.
 */
export function textsOfBundle(value: unknown): DougTeamTexts {
  const o = (value ?? {}) as Record<string, unknown>;
  const map = (v: unknown, what: string) => {
    if (!v || typeof v !== "object") throw new Error(`The Doug team's texts have no ${what}`);
    const out: Record<string, string> = {};
    for (const [k, s] of Object.entries(v)) if (typeof s === "string") out[k] = bodyOf(s);
    return out;
  };
  const texts: DougTeamTexts = { agents: map(o.agents, "agents"), skills: map(o.skills, "skills") };
  if (o.skillFiles === undefined || o.skillFiles === null) return texts;
  if (typeof o.skillFiles !== "object" || Array.isArray(o.skillFiles))
    throw new Error("The Doug team's texts have skill files that are not by skill");
  const skillFiles: Record<string, Record<string, string>> = {};
  for (const [slug, files] of Object.entries(o.skillFiles as Record<string, unknown>)) {
    if (!files || typeof files !== "object" || Array.isArray(files))
      throw new Error("The Doug team's texts have a skill's files that are not by path");
    const kept: Record<string, string> = {};
    for (const [path, text] of Object.entries(files as Record<string, unknown>))
      if (typeof text === "string" && safeSkillFilePath(path)) kept[path] = text.replace(/\r\n?/g, "\n");
    if (Object.keys(kept).length > 0) skillFiles[slug] = kept;
  }
  return Object.keys(skillFiles).length > 0 ? { ...texts, skillFiles } : texts;
}
