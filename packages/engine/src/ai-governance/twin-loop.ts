/**
 * The boot step that files the 2026-11-17 twin loop in the incident register of each workspace it touched
 * (docs/adr/doug-0152-auditable-ai-governance.md: part 1 describes it, part 2 files it). Idempotent: one incident per
 * workspace (`TWIN_LOOP_INCIDENT_KEY`). It links the incident to the annotations part 1 wrote over the loop's rows and
 * to the cleanup's bulk operation where the trail has one, never to the thousands of rows themselves.
 */

import { and, type Database, eq, gte, inArray, isNotNull, lte, schema, sql } from "@talos/db";
import { TWIN_LOOP_KEY, type TwinLoopIncident, twinLoopIncident } from "../audit-chain";
import { fileTwinLoopIncident, INCIDENT_LIMITS, type TwinLoopIncidentInput } from "./incidents";

const { auditLog } = schema;

/** The `audit.annotated` rows part 1 wrote over the loop (and over its cleanup) in a workspace. */
async function annotationRows(db: Database, orgId: string): Promise<string[]> {
  const rows = await db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, orgId),
        eq(auditLog.action, "audit.annotated"),
        sql`${auditLog.details}->>'key' in (${TWIN_LOOP_KEY}, ${`${TWIN_LOOP_KEY}:cleanup`})`,
      ),
    )
    .orderBy(auditLog.id);
  return rows.map((r) => r.id);
}

/** The bulk operation the cleanup's rows were written in, when they were written as exactly one. */
async function cleanupOperation(db: Database, orgId: string, incident: TwinLoopIncident): Promise<string | null> {
  const span = incident.rows.find((r) => r.filter?.actions?.includes("connector.disconnected"));
  if (!span) return null;
  const ops = await db
    .selectDistinct({ id: auditLog.operationId })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, orgId),
        gte(auditLog.id, span.fromId),
        lte(auditLog.id, span.toId),
        inArray(auditLog.action, span.filter?.actions ?? []),
        isNotNull(auditLog.operationId),
      ),
    )
    .limit(2);
  return ops.length === 1 ? (ops[0]?.id ?? null) : null;
}

/** Part 1's description as part 2's input: the dates and the rows' count in the cause, links kept few. */
export function twinLoopIncidentInput(
  incident: TwinLoopIncident,
  links: { rows: string[]; operationId: string | null },
): TwinLoopIncidentInput {
  const touched = incident.rows.reduce((n, r) => n + r.count, 0);
  const cause =
    `From ${incident.occurredFrom.slice(0, 10)} to ${incident.occurredTo.slice(0, 10)} (UTC). ${incident.cause} ` +
    `It wrote ${touched} audit rows in this workspace, covered by the linked annotations.`;
  return {
    title: incident.title,
    severity: incident.severity,
    status: "closed",
    cause: cause.slice(0, INCIDENT_LIMITS.text),
    fix: incident.fix.slice(0, INCIDENT_LIMITS.text),
    prevention: incident.prevention.slice(0, INCIDENT_LIMITS.text),
    rows: links.rows.slice(0, INCIDENT_LIMITS.links - 1),
    operationId: links.operationId,
  };
}

/** Files the incident in every workspace part 1 annotated for the loop. Returns how many it filed now. */
export async function fileTwinLoopIncidents(db: Database): Promise<number> {
  const orgs = await db
    .selectDistinct({ orgId: auditLog.orgId })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.action, "audit.annotated"),
        sql`${auditLog.details}->>'key' in (${TWIN_LOOP_KEY}, ${`${TWIN_LOOP_KEY}:cleanup`})`,
      ),
    );
  let filed = 0;
  for (const { orgId } of orgs) {
    const incident = await twinLoopIncident(db, orgId);
    if (!incident) continue;
    const input = twinLoopIncidentInput(incident, {
      rows: await annotationRows(db, orgId),
      operationId: await cleanupOperation(db, orgId, incident),
    });
    if (await fileTwinLoopIncident(db, orgId, input)) filed++;
  }
  return filed;
}
