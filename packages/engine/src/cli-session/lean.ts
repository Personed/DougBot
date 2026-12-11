import { and, desc, type Executor, eq, isNull, or, schema, sql } from "@talos/db";
import { STUDIO_HEADINGS } from "../chess-studio";
import { memoryReviewSettingsOf } from "../context/memory-review";
import { skillBodyOf } from "../doug-team/protected";
import { T3_CODER_HEADING } from "../t3-code/playbook";
import { contextSections } from "./turn-context";

/**
 * A lean context for a CLI session (docs/adr/doug-0068-agent-as-cli-session.md §12), measured against the lab: one
 * system text under `SYSTEM_BUDGET` characters, the agent's own instructions and its essential memory always in it,
 * the product's mechanics only as room allows, no skills menu (the CLI lists its own skills), and "# This turn" kept
 * to the time, the place and why it was called (memory found for the trigger is the agent's own `search_context`).
 */

/** Most characters of a CLI session's system text (the lab's whole is ~27k). */
export const SYSTEM_BUDGET = 30_000;
/** Most characters of the essential memory that goes in every session. */
export const ESSENTIAL_MEMORY_BUDGET = 8_000;
/** Most skills one agent's CLI holds, the ones of its job first. */
export const SKILLS_MAX_PER_AGENT = 20;
export const ESSENTIAL_HEADING = "# Your memory (essential)";
export const DELIVERY_HEADING = "# Delivering files";
/**
 * Every CLI session's rule on files (doug-0068 addendum 2026-12-01), the lab's own: a file the agent makes on its
 * computer is delivered by attaching it, never by a path or by its content pasted in the reply.
 */
export const DELIVERY_RULE = `${DELIVERY_HEADING}
A file you make or change on your computer (a script, a CSV, a chart, a document) reaches the person only when you attach it with upload_file (or save it with create_artifact) before your final answer, each file the work produced. A path on your computer is not something they can open: never answer with only a path, or with a file's content pasted instead of the file.`;

/** Sections a CLI session never reads in its system text: the CLI does these itself, or the agent asks for them. */
const LEFT_OUT: readonly RegExp[] = [
  /^Available skills/i, // the CLI's own skills (§6)
  /^Team memory/i, // searchable with search_context; essentials are the agent's own
  /^(Your teammates now|The team now|Their agents now)/i, // changes every turn: asked when needed
  /^Your open tasks/i,
  // The CLI lists `react` with its own description, which says the same (doug-0068 addendum 2026-12-05).
  /^Reacting$/i,
];

/**
 * Sections whose text follows the state of things (the place, the reminders waiting, what isn't set up): last, so a
 * new session's text starts with what is the same for every session of the agent and the provider's cached prefix
 * reaches further (doug-0068 addendum 2026-12-05).
 */
const VOLATILE = [
  /^Where you are/i,
  /^Keeping your word$/i,
  /^Not set up yet$/i,
  /^Memory review$/i,
  /^Your session$/i,
  /^Live meeting$/i,
  /^Secrets on your computer$/i,
  /^Saved in your Vault$/i,
];
const volatile = (heading: string) => VOLATILE.some((r) => r.test(heading));

/** A section a CLI session never reads in its system text (`LEFT_OUT`): not dropped for want of room. */
export const leftOutOfCli = (heading: string) => LEFT_OUT.some((r) => r.test(heading));

const exactly = (heading: string) => new RegExp(`^${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");

/** Sections that always stay, in this order of priority: who the agent is and how it works (doug-0068 §12, doug-0098). */
const FIRST = [
  /^Your (own )?instructions/i,
  // What the agent is for, a few lines (docs/adr/doug-0162-agent-goal.md).
  /^Your goal$/i,
  /^The house's material$/i,
  /^The house's material is unavailable/i,
  /^Your memory \(essential\)/i,
  /^Conduct$/i,
  /^Follow through$/i,
  /^Security & data$/i,
  /^Approvals$/i,
  /^How you work/i,
  /^Delivering files$/i,
  /^How you resolve/i,
  // The rest of the system's own rules: short, and every agent's (doug-0142 §4).
  /^(Chat format|How to reply)/i,
  /^Instinct mode$/i,
  /^About (the organization|the person)/i,
  /^Instructions for /i,
  /^Rules people gave you/i,
  /^Where you are/i,
  // The date and the person's language: a line, never dropped for a playbook.
  /^Now$/i,
  /^What you can do/i,
  // Credentials already held or saved in the Vault: never dropped even on large coding playbooks.
  /^Secrets on your computer$/i,
  /^Saved in your Vault$/i,
  // A studio's or the coder's playbook (doug-0142 §4): kept before any unranked section (a long skills list, the
  // team), and in part when the room runs out.
  ...Object.values(STUDIO_HEADINGS).map(exactly),
  exactly(T3_CODER_HEADING),
  // Two short notes on the list above, before any unranked section.
  /^Writing to the wiki$/i,
  /^Your computer's tools$/i,
];

/** Least room worth keeping the start of a ranked section that doesn't fit whole (doug-0142 §4). */
const PART_MIN = 600;
/** What ends a section kept only in part, so the agent knows the rest exists. */
export const PART_CUT_MARK = "\n[… the rest of this section did not fit]";

const rank = (heading: string) => {
  const i = FIRST.findIndex((r) => r.test(heading));
  return i === -1 ? FIRST.length : i;
};

/**
 * The system text cut to its budget: the left-out sections gone, then sections kept by priority (the preamble and
 * the `FIRST` ones, then the rest in their own order) while they fit; a `FIRST` one that doesn't fit whole keeps its
 * first lines and says the rest is missing (`cut`). What is kept stays in its original order, the `VOLATILE` ones
 * moved last, so the text is the same for the same inputs.
 */
export function leanSystem(system: string, budget = SYSTEM_BUDGET): { text: string; dropped: string[]; cut: string[] } {
  const sections = [...contextSections(system)].filter(([heading]) => !leftOutOfCli(heading));
  const order = sections
    .map(([heading, text], i) => ({ heading, text, i, r: heading === "" ? -1 : rank(heading) }))
    .sort((a, b) => a.r - b.r || a.i - b.i);
  let room = budget;
  const kept = new Map<number, string>();
  const dropped: string[] = [];
  /** Ranked sections kept only in part. */
  const cut: string[] = [];
  for (const s of order) {
    if (s.text.length + 2 <= room) {
      kept.set(s.i, s.text);
      room -= s.text.length + 2;
    } else if (s.r === 0 && room > 100) {
      // Never drop the agent's own instructions completely if they exceed the remaining budget.
      kept.set(s.i, s.text.slice(0, room - 2).trimEnd());
      room = 0;
    } else if (s.r > 0 && s.r < FIRST.length && room >= PART_MIN) {
      // A ranked section keeps its start, whole lines up to the room left, rather than vanishing (doug-0142 §4).
      const head = s.text.slice(0, room - 2 - PART_CUT_MARK.length);
      const text = `${head.slice(0, Math.max(head.lastIndexOf("\n"), 0)).trimEnd()}${PART_CUT_MARK}`;
      kept.set(s.i, text);
      cut.push(s.heading);
      room -= text.length + 2;
    } else dropped.push(s.heading);
  }
  const left = [...contextSections(system).keys()].filter(leftOutOfCli);
  const ordered = [
    ...sections.map((s, i) => [s, i] as const).filter(([[h]]) => !volatile(h)),
    ...sections.map((s, i) => [s, i] as const).filter(([[h]]) => volatile(h)),
  ];
  return {
    text: ordered
      .flatMap(([, i]) => {
        const text = kept.get(i);
        return text !== undefined ? [text] : [];
      })
      .join("\n\n"),
    dropped: [...left, ...dropped],
    cut,
  };
}

/**
 * The agent's essential memory: its own active items (pinned first, then the most used and the newest), whole, up to
 * `ESSENTIAL_MEMORY_BUDGET`, only what may be read in this conversation (an item tied to channels only in them;
 * never a person's own items). Null when it has none.
 */
export async function essentialMemory(
  db: Executor,
  where: { orgId: string; agentId: string; channelId: string },
  budget = ESSENTIAL_MEMORY_BUDGET,
): Promise<string | null> {
  const { contextItems } = schema;
  const reviewActive = (await memoryReviewSettingsOf(db, where.orgId)).interval > 0;
  const rows = await db
    .select({ kind: contextItems.kind, title: contextItems.title, content: contextItems.content })
    .from(contextItems)
    .where(
      and(
        eq(contextItems.orgId, where.orgId),
        eq(contextItems.status, "active"),
        eq(contextItems.disputed, false),
        or(
          eq(contextItems.agentId, where.agentId),
          and(eq(contextItems.scopeType, "agent"), eq(contextItems.scopeId, where.agentId)),
        ),
        sql`${contextItems.scopeType} <> 'person'`,
        sql`${contextItems.kind} in ('fact', 'decision', 'preference', 'rule', 'note')`,
        reviewActive ? or(eq(contextItems.inclusion, "essential"), eq(contextItems.pinned, true)) : undefined,
        or(
          sql`cardinality(${contextItems.channelIds}) = 0`,
          sql`${where.channelId}::uuid = any(${contextItems.channelIds})`,
        ),
        isNull(contextItems.supersededBy),
      ),
    )
    .orderBy(
      sql`(${contextItems.inclusion} = 'essential') desc nulls last`,
      desc(contextItems.pinned),
      desc(contextItems.useCount),
      desc(contextItems.updatedAt),
    )
    .limit(200);
  const lines: string[] = [];
  let room = budget;
  for (const r of rows) {
    const text = r.content.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const line = `- ${r.title ? `${r.title.trim()}: ` : ""}${text}`;
    if (line.length + 1 > room) continue;
    lines.push(line);
    room -= line.length + 1;
  }
  return lines.length > 0
    ? `${ESSENTIAL_HEADING}\nWhat you keep in mind in every conversation. For anything else, search your memory with search_context before you decide.\n${lines.join("\n")}`
    : null;
}

/**
 * The skills enabled for the agent's job, for its CLI to hold (§6): the ones it made or learned, then those used
 * most, then house skills, up to `SKILLS_MAX_PER_AGENT`. Resolves protected house skill bodies via `skillBodyOf` and
 * omits only skills with an empty body.
 */
export async function jobSkills(db: Executor, orgId: string, agentId: string) {
  const { agentSkills, skillRevisions, skills } = schema;
  const rows = await db
    .select({
      slug: skills.slug,
      houseSkill: skills.houseSkill,
      description: sql<string>`coalesce(${skillRevisions.description}, ${skills.description})`,
      body: sql<string>`coalesce(${skillRevisions.body}, ${skills.body})`,
    })
    .from(agentSkills)
    .innerJoin(skills, eq(skills.id, agentSkills.skillId))
    .leftJoin(
      skillRevisions,
      and(eq(skillRevisions.skillId, skills.id), eq(skillRevisions.revision, agentSkills.installedRevision)),
    )
    .where(
      and(
        eq(agentSkills.orgId, orgId),
        eq(agentSkills.agentId, agentId),
        eq(agentSkills.enabled, true),
        isNull(skills.deletedAt),
      ),
    )
    .orderBy(
      sql`coalesce((coalesce(${skillRevisions.metadata}, ${skills.metadata})->>'personRules')::boolean, false) desc`,
      sql`(${skills.ownerAgentId} = ${agentId}::uuid) desc nulls last`,
      desc(skills.useCount),
      sql`(${skills.houseSkill} is not null) desc`,
      skills.slug,
    )
    .limit(SKILLS_MAX_PER_AGENT);
  return rows
    .map((r) => ({
      slug: r.slug,
      description: r.description,
      body: skillBodyOf({ houseSkill: r.houseSkill, body: r.body }),
    }))
    .filter((s) => s.body.trim().length > 0);
}
