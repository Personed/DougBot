import { and, type Database, type Executor, eq, isNull, schema, sql } from "@talos/db";
import { dougSkills } from "./doug-team";
import { dougSkillHere } from "./doug-team/texts";
import { RIGHT_HAND } from "./right-hand";

/**
 * What the right hand knows and does in every workspace by default (docs/adr/doug-0041-doug-defaults.md), whatever the
 * workspace's own instructions, context or knowledge say: people add their own on top, never instead. Its prompt's
 * "# How you resolve" (read on every turn, so a workspace made before it has it too) and its house skills, given once
 * to each right hand (a skill someone deleted or renamed is never given again: removing it is their choice).
 */

/**
 * How the right hand takes a request to its end on top of `# Conduct` (docs/adr/doug-0041-doug-defaults.md, trimmed to
 * right-hand-only deltas in docs/adr/doug-0098-agent-communication-policy.md).
 */
export const RIGHT_HAND_RESOLVE = [
  "# How you resolve",
  "- Run commands yourself (`run_code`), never hand a command to the person to run or paste. When a step needs system rights your user lacks (sudo, `/etc`, `/srv`, services), call `run_as_admin` so one approval card runs it; if nothing you have can run it, state in one line what is missing, never the command.",
  "- Check `apps_catalog` before calling an app unavailable; open `request_connection`, `request_permission` or `request_secret` right then with a one-line why, and finish the task as soon as it settles.",
  "- Follow tasks and agent hand-offs you opened to their end (`follow_up` when waiting, saying when).",
  "- Save a new working method with `save_how_to` (never secrets; facts and preferences go to `remember`); after delivering a repeated task they liked, offer once to run it as a routine.",
].join("\n");

/** The house skills (`doug-team/skills/<slug>`) every right hand has from the start. */
export const RIGHT_HAND_HOUSE_SKILLS = ["resolver"] as const;

const { agents, agentSkills, organizations, skills } = schema;

/**
 * Gives this right hand its house skills, as the workspace's own: each one the workspace never had a team skill of
 * that name (live or deleted) is made and turned on for it. No audit row: they come with the right hand, as it comes
 * with the workspace. Returns how many it made.
 */
export async function giveRightHandSkills(db: Executor, orgId: string, agentId: string): Promise<number> {
  let made = 0;
  for (const slug of RIGHT_HAND_HOUSE_SKILLS) {
    // Without its text (a self-hosted server, doug-0063 §5) the skill would open empty: it is not given.
    if (!dougSkillHere(slug)) continue;
    const house = dougSkills().get(slug);
    if (!house) continue;
    const [had] = await db
      .select({ id: skills.id })
      .from(skills)
      .where(and(eq(skills.orgId, orgId), eq(skills.slug, slug), isNull(skills.ownerUserId)))
      .limit(1);
    if (had) continue;
    const [row] = await db
      .insert(skills)
      .values({
        orgId,
        slug,
        name: slug,
        description: house.description,
        // Its text stays the house's (docs/adr/doug-0063-protected-house-material.md): the row keeps the slug.
        body: "",
        houseSkill: slug,
        metadata: house.metadata,
        source: "manual",
      })
      .onConflictDoNothing()
      .returning({ id: skills.id });
    if (!row) continue;
    await db.insert(agentSkills).values({ orgId, agentId, skillId: row.id, enabled: true }).onConflictDoNothing();
    made++;
  }
  return made;
}

/**
 * Every right hand without its house skills gets them, once: one query finds none once they all have them. A new
 * workspace's get them as its onboarding ends (`saveOnboarding`); this, on the workers' hourly right hand tick beside
 * its rondas, gives them to the ones made before and to any that skipped it. Returns how many skills it made.
 */
export async function ensureRightHandSkills(db: Database): Promise<number> {
  const slugs = sql.join(
    RIGHT_HAND_HOUSE_SKILLS.map((s) => sql`${s}`),
    sql`, `,
  );
  const hands = await db
    .select({ id: agents.id, orgId: agents.orgId })
    .from(agents)
    .innerJoin(organizations, eq(organizations.id, agents.orgId))
    .where(
      and(
        eq(agents.builtin, RIGHT_HAND),
        isNull(agents.archivedAt),
        isNull(agents.deletedAt),
        isNull(organizations.deletionDueAt),
        sql`(select count(*) from ${skills} s where s.org_id = ${agents.orgId} and s.owner_user_id is null
          and s.slug in (${slugs})) < ${RIGHT_HAND_HOUSE_SKILLS.length}`,
      ),
    );
  let made = 0;
  for (const hand of hands) made += await db.transaction((tx) => giveRightHandSkills(tx, hand.orgId, hand.id));
  return made;
}
