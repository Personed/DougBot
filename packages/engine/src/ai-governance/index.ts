/**
 * The AI system in view (docs/adr/doug-0152-auditable-ai-governance.md, part 2): inventory, impact assessments,
 * access reviews, human oversight, data to providers and the incident register.
 */

import { and, eq, isNull, schema } from "@talos/db";
import type { NotificationDeps } from "../notifications";
import { openOrg } from "../standing";
import { openDueAccessReviews } from "./access-reviews";
import { askForAssessments } from "./assessments";

export * from "./access";
export * from "./access-reviews";
export * from "./assessments";
export * from "./data-classes";
export * from "./data-flows";
export * from "./incidents";
export * from "./inventory";
export * from "./never-ask";
export * from "./oversight";
export * from "./twin-loop";

/**
 * The workers' `aiGovernance` tick: opens the access reviews that are due, then asks for the impact assessments
 * missing, outgrown or overdue in every workspace with a live agent. Each notice once (its group key).
 */
export async function aiGovernanceTick(deps: NotificationDeps, now = new Date()) {
  const opened = await openDueAccessReviews(deps, now);
  const orgs = await deps.db
    .selectDistinct({ orgId: schema.agents.orgId })
    .from(schema.agents)
    // A workspace closed for deletion, held or suspended is asked nothing.
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.agents.orgId))
    .where(and(isNull(schema.agents.deletedAt), isNull(schema.agents.archivedAt), openOrg));
  let asked = 0;
  let overdue = 0;
  for (const { orgId } of orgs) {
    const done = await askForAssessments(deps, orgId, now);
    asked += done.asked;
    overdue += done.overdue;
  }
  return { opened, asked, overdue };
}
