import { and, asc, type Database, eq, isNull, schema } from "@talos/db";
import { othersPersonalTools } from "./agent-audit";
import { getAgent } from "./agents";
import { requireChannelAccess } from "./channels";
import { slugifySkillName } from "./context/learned-skills";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishAgentsChanged } from "./events";
import { can, requirePermission } from "./organizations";
import {
  applyDraftChoices,
  draftWorkflowFromRun,
  type RunSkillChoices,
  type RunSkillDraft,
  type RunSkillExisting,
  renderRunSkillBody,
} from "./run-skill-draft";
import { type SkillDeps, type SkillDetail, saveSkill, setAgentSkills, skillsOf } from "./skills";

const { agentRuns, agentRunSteps, messages, skills } = schema;

export interface SaveRunSkillInput extends RunSkillChoices {
  personal?: boolean;
  defaultForNewAgents?: boolean;
}

function existingFromRow(row: {
  id: string;
  name: string;
  version: number;
  ownerUserId: string | null;
}): RunSkillExisting {
  return { id: row.id, name: row.name, version: row.version, ownerUserId: row.ownerUserId };
}

/**
 * Builds a reusable workflow draft from a completed run's real tool steps.
 * Authorizes via channel access and excludes any other member's personal tool calls.
 */
export async function draftRunSkill(
  db: Database,
  actorId: string,
  orgId: string,
  runId: string,
): Promise<RunSkillDraft> {
  const [run] = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
  if (!run) throw new NotFoundError("Run not found");

  await requireChannelAccess(db, actorId, orgId, run.channelId);
  const membership = await requirePermission(db, actorId, orgId, "read");
  const defaultOwner = can(membership, "manage_agents") ? null : actorId;

  const hiddenTools = await othersPersonalTools(db, orgId, runId, actorId);
  const rawSteps = await db
    .select({
      seq: agentRunSteps.seq,
      kind: agentRunSteps.kind,
      data: agentRunSteps.data,
    })
    .from(agentRunSteps)
    .where(eq(agentRunSteps.runId, runId))
    .orderBy(asc(agentRunSteps.seq));

  const personalToolUseIds = new Set(
    rawSteps.flatMap((s) =>
      s.kind === "tool_call" &&
      typeof s.data.personalOf === "string" &&
      s.data.personalOf !== actorId &&
      typeof s.data.toolUseId === "string"
        ? [s.data.toolUseId]
        : [],
    ),
  );

  const visibleSteps = rawSteps.filter((s) => {
    if (s.kind !== "tool_call" && s.kind !== "tool_result") return false;
    const name = typeof s.data.name === "string" ? s.data.name : "";
    const toolUseId = typeof s.data.toolUseId === "string" ? s.data.toolUseId : "";
    if (name && hiddenTools.has(name)) return false;
    if (toolUseId && personalToolUseIds.has(toolUseId)) return false;
    return true;
  });

  const [trigger] = await db
    .select({ body: messages.body })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.id, run.triggerMessageId)));

  const activeForScope = await db
    .select({
      id: skills.id,
      slug: skills.slug,
      name: skills.name,
      version: skills.version,
      ownerUserId: skills.ownerUserId,
      metadata: skills.metadata,
    })
    .from(skills)
    .where(and(eq(skills.orgId, orgId), isNull(skills.deletedAt), skillsOf(defaultOwner)));

  const existingRow = activeForScope.find((s) => (s.metadata as Record<string, unknown> | null)?.fromRunId === runId);
  const takenNames = new Set(activeForScope.map((s) => s.slug));

  const draft = draftWorkflowFromRun({
    runId,
    agentId: run.agentId,
    triggerText: trigger?.body ?? "",
    steps: visibleSteps,
    existingSkill: existingRow ? existingFromRow(existingRow) : null,
    takenNames,
  });

  if (draft.steps.length === 0) {
    throw new ValidationError("This reply has no reusable steps to save as a skill", "skill.run_no_steps");
  }

  return draft;
}

/**
 * Turns a run into a real TALOS Skill (`source: "manual"`) with `workflow.json` attached,
 * auto-enabling it on the originating agent when the caller has edit permission.
 */
export async function saveRunSkill(
  deps: SkillDeps,
  actorId: string,
  orgId: string,
  runId: string,
  input: SaveRunSkillInput = {},
): Promise<SkillDetail> {
  const membership = await requirePermission(deps.db, actorId, orgId, "read");
  const isManager = can(membership, "manage_agents");
  const personal = input.personal ?? !isManager;
  if (!isManager && !personal) {
    throw new ForbiddenError("Only people who manage agents can change the team's skills");
  }
  const owner = personal ? actorId : null;

  const draft = await draftRunSkill(deps.db, actorId, orgId, runId);
  const workflow = applyDraftChoices(draft, input);

  const name = input.name?.trim() ? slugifySkillName(input.name) : draft.suggestedName;
  if (!name) {
    throw new ValidationError(
      "name: kebab-case (lowercase letters, numbers and hyphens), up to 64 characters",
      "skill.invalid_name",
      { max: 64 },
    );
  }
  const description = (input.description?.trim() || draft.suggestedDescription).slice(0, 1024);

  // Refuse overwriting an unrelated active skill with the same slug under the target owner.
  const [collision] = await deps.db
    .select({ id: skills.id, metadata: skills.metadata })
    .from(skills)
    .where(and(eq(skills.orgId, orgId), eq(skills.slug, name), isNull(skills.deletedAt), skillsOf(owner)));

  if (collision && (collision.metadata as Record<string, unknown> | null)?.fromRunId !== runId) {
    throw new ConflictError(`A skill named ${name} already exists`, "skill.name_taken", { name });
  }

  const body = renderRunSkillBody(name, description, workflow);
  const workflowJson = new TextEncoder().encode(JSON.stringify(workflow, null, 2));

  const saved = await saveSkill(deps, actorId, orgId, {
    name,
    description,
    body,
    source: "manual",
    metadata: {
      workflow: true,
      tags: ["workflow"],
      fromRunId: runId,
      fromAgentId: draft.agentId,
    },
    files: [{ path: "workflow.json", data: workflowJson }],
    defaultForNewAgents: owner ? false : Boolean(input.defaultForNewAgents),
    owner,
  });

  const agent = await getAgent(deps.db, orgId, draft.agentId);
  if (agent && !agent.archivedAt) {
    try {
      await setAgentSkills(deps.db, actorId, orgId, agent.id, [{ skillId: saved.id, enabled: true }]);
      await publishAgentsChanged(deps.pubsub, orgId);
    } catch (err) {
      // A non-manager saving a personal skill from a shared team agent still keeps their skill.
      if (!(err instanceof ForbiddenError)) throw err;
    }
  }

  return saved;
}
