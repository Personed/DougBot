/**
 * The AI incident register (docs/adr/doug-0152-auditable-ai-governance.md, part 2): what happened, how bad, why, what
 * fixed it and what keeps it from happening again, with the audit rows or the bulk operation it touched. Owners and
 * administrators file and change it; every change is an audit row. The first one, the twin sync's loop of 2026-11-17,
 * is filed by a boot step through `fileTwinLoopIncident`.
 */

import { and, type Database, desc, type Executor, eq, inArray, rowsOf, schema, sql } from "@talos/db";
import { recordAudit } from "../audit";
import { DATA_FOUNDATION_WINDOW_DAYS } from "../data-foundation";
import { NotFoundError, ValidationError } from "../errors";
import { requireGovernanceAdmin, requireGovernanceReader } from "./access";

const { agents, aiIncidentAuditLinks, aiIncidents, teamIncidents } = schema;

export const INCIDENT_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export const INCIDENT_STATUSES = ["open", "mitigated", "closed"] as const;
export const INCIDENT_LIMITS = { title: 200, text: 4000, links: 200 } as const;
export const OPERATIONAL_INCIDENT_KINDS = ["failed", "stalled", "could_not_start", "routine_failed"] as const;
export const OPERATIONAL_INCIDENT_STATUSES = ["reported", "retried", "escalated", "muted", "resolved"] as const;
export const OPERATIONAL_INCIDENTS_LIMIT = 50;

export interface AiIncidentLink {
  auditId: string | null;
  operationId: string | null;
}

export interface AiIncidentView {
  id: string;
  title: string;
  severity: schema.AiIncidentSeverity;
  status: schema.AiIncidentStatus;
  cause: string;
  fix: string;
  prevention: string;
  /** Filed by the system (a boot step), not by a person. */
  system: boolean;
  openedBy: string | null;
  openedAt: string;
  closedBy: string | null;
  closedAt: string | null;
  updatedAt: string;
  links: AiIncidentLink[];
}

export interface AiIncidentInput {
  title?: string;
  severity?: schema.AiIncidentSeverity;
  status?: schema.AiIncidentStatus;
  cause?: string;
  fix?: string;
  prevention?: string;
  /** Added to the incident's links (never removed: the register only grows). */
  links?: AiIncidentLink[];
}

export interface OperationalIncidentView {
  id: string;
  agentId: string;
  agentName: string | null;
  kind: schema.TeamIncidentKind;
  errorCode: string | null;
  summary: string;
  status: schema.TeamIncidentStatus;
  retryCount: number;
  createdAt: string;
  resolvedAt: string | null;
}

export interface OperationalIncidentsSummary {
  /** Operational incidents recorded in the last `windowDays` days (matches Data Foundation). */
  recentTotal: number;
  /** Operational incidents currently open (status not resolved or muted; matches Data Foundation). */
  openCount: number;
  windowDays: number;
}

export interface OperationalIncidentsResult {
  operationalIncidents: OperationalIncidentView[];
  operationalSummary: OperationalIncidentsSummary;
}

/** What part 1's `twinLoopIncident(orgId)` hands the boot step: the incident and the rows or operation it touched. */
export interface TwinLoopIncidentInput {
  title: string;
  severity: schema.AiIncidentSeverity;
  cause: string;
  fix: string;
  prevention: string;
  status?: schema.AiIncidentStatus;
  rows?: string[];
  operation?: string | null;
  operationId?: string | null;
}

/** The boot step's key: one twin-loop incident per workspace. */
export const TWIN_LOOP_INCIDENT_KEY = "twin_loop_2026_11";

function viewOf(r: typeof aiIncidents.$inferSelect, links: AiIncidentLink[]): AiIncidentView {
  return {
    id: r.id,
    title: r.title,
    severity: r.severity,
    status: r.status,
    cause: r.cause,
    fix: r.fix,
    prevention: r.prevention,
    system: r.systemKey !== null,
    openedBy: r.openedBy,
    openedAt: r.openedAt.toISOString(),
    closedBy: r.closedBy,
    closedAt: r.closedAt?.toISOString() ?? null,
    updatedAt: r.updatedAt.toISOString(),
    links,
  };
}

async function linksOf(db: Executor, incidentIds: string[]) {
  const out = new Map<string, AiIncidentLink[]>();
  if (incidentIds.length === 0) return out;
  const rows = await db
    .select()
    .from(aiIncidentAuditLinks)
    .where(inArray(aiIncidentAuditLinks.incidentId, incidentIds));
  for (const l of rows)
    out.set(l.incidentId, [...(out.get(l.incidentId) ?? []), { auditId: l.auditId, operationId: l.operationId }]);
  return out;
}

function cleanText(value: string | undefined, max: number, field: string) {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (text.length > max) throw new ValidationError(`${field} is longer than ${max} characters`);
  return text;
}

function cleanInput(input: AiIncidentInput) {
  if (input.severity !== undefined && !INCIDENT_SEVERITIES.includes(input.severity)) {
    throw new ValidationError(`severity must be one of: ${INCIDENT_SEVERITIES.join(", ")}`);
  }
  if (input.status !== undefined && !INCIDENT_STATUSES.includes(input.status)) {
    throw new ValidationError(`status must be one of: ${INCIDENT_STATUSES.join(", ")}`);
  }
  const links = (input.links ?? []).filter((l) => l.auditId || l.operationId);
  if (links.length > INCIDENT_LIMITS.links) throw new ValidationError(`At most ${INCIDENT_LIMITS.links} links`);
  return {
    title: cleanText(input.title, INCIDENT_LIMITS.title, "title"),
    cause: cleanText(input.cause, INCIDENT_LIMITS.text, "cause"),
    fix: cleanText(input.fix, INCIDENT_LIMITS.text, "fix"),
    prevention: cleanText(input.prevention, INCIDENT_LIMITS.text, "prevention"),
    severity: input.severity,
    status: input.status,
    links,
  };
}

async function addLinks(db: Executor, orgId: string, incidentId: string, links: AiIncidentLink[]) {
  if (links.length === 0) return;
  await db
    .insert(aiIncidentAuditLinks)
    .values(links.map((l) => ({ incidentId, orgId, auditId: l.auditId, operationId: l.operationId })));
}

/** The register, newest first: the governance hub's readers. */
export async function listAiIncidents(db: Database, actorId: string, orgId: string): Promise<AiIncidentView[]> {
  await requireGovernanceReader(db, actorId, orgId);
  return aiIncidentsOf(db, orgId);
}

/** The register with no person's check, for the system's own reads (the evidence pack). */
export async function aiIncidentsOf(db: Executor, orgId: string): Promise<AiIncidentView[]> {
  const rows = await db
    .select()
    .from(aiIncidents)
    .where(eq(aiIncidents.orgId, orgId))
    .orderBy(desc(aiIncidents.openedAt), desc(aiIncidents.id));
  const links = await linksOf(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => viewOf(r, links.get(r.id) ?? []));
}

/**
 * Automatic operational incidents (`team_incidents`) with the same window and open counts as Data Foundation,
 * open ones first so active failures are never hidden behind older resolved rows.
 */
export async function listOperationalIncidents(
  db: Database,
  actorId: string,
  orgId: string,
  now = new Date(),
): Promise<OperationalIncidentsResult> {
  await requireGovernanceReader(db, actorId, orgId);
  return operationalIncidentsOf(db, orgId, now);
}

/** Operational incidents with no person's check, sharing Data Foundation's 30-day window and open predicate. */
export async function operationalIncidentsOf(
  db: Executor,
  orgId: string,
  now = new Date(),
): Promise<OperationalIncidentsResult> {
  const since = new Date(now.getTime() - DATA_FOUNDATION_WINDOW_DAYS * 86_400_000);
  const [countsResult, rows] = await Promise.all([
    db.execute(sql`
      select
        (select count(*) from ${teamIncidents} where ${teamIncidents.orgId} = ${orgId}
          and ${teamIncidents.createdAt} >= ${since})::int as "recentTotal",
        (select count(*) from ${teamIncidents} where ${teamIncidents.orgId} = ${orgId}
          and ${teamIncidents.status} not in ('resolved', 'muted'))::int as "openCount"
    `),
    db
      .select({
        id: teamIncidents.id,
        agentId: teamIncidents.targetAgentId,
        agentName: agents.name,
        kind: teamIncidents.kind,
        errorCode: teamIncidents.errorCode,
        detail: teamIncidents.detail,
        status: teamIncidents.status,
        retryCount: teamIncidents.retryCount,
        createdAt: teamIncidents.createdAt,
        updatedAt: teamIncidents.updatedAt,
      })
      .from(teamIncidents)
      .leftJoin(agents, and(eq(agents.orgId, teamIncidents.orgId), eq(agents.id, teamIncidents.targetAgentId)))
      .where(eq(teamIncidents.orgId, orgId))
      .orderBy(
        sql`case when ${teamIncidents.status} not in ('resolved', 'muted') then 0 else 1 end`,
        desc(teamIncidents.createdAt),
        desc(teamIncidents.id),
      )
      .limit(OPERATIONAL_INCIDENTS_LIMIT),
  ]);
  const [counts] = rowsOf<{ recentTotal?: number; openCount?: number }>(countsResult);
  return {
    operationalIncidents: rows.map((r) => ({
      id: r.id,
      agentId: r.agentId,
      agentName: r.agentName ?? null,
      kind: r.kind,
      errorCode: r.errorCode,
      summary: r.detail,
      status: r.status,
      retryCount: r.retryCount,
      createdAt: r.createdAt.toISOString(),
      resolvedAt: r.status === "resolved" ? r.updatedAt.toISOString() : null,
    })),
    operationalSummary: {
      recentTotal: counts?.recentTotal ?? 0,
      openCount: counts?.openCount ?? 0,
      windowDays: DATA_FOUNDATION_WINDOW_DAYS,
    },
  };
}

/** Files an incident (owners and administrators). */
export async function createAiIncident(
  db: Database,
  actorId: string,
  orgId: string,
  input: AiIncidentInput & { title: string; severity: schema.AiIncidentSeverity },
): Promise<AiIncidentView> {
  await requireGovernanceAdmin(db, actorId, orgId);
  const clean = cleanInput(input);
  const title = clean.title;
  if (!title) throw new ValidationError("An incident needs a title");
  const status = clean.status ?? "open";
  const now = new Date();
  const row = await db.transaction(async (tx) => {
    const [made] = await tx
      .insert(aiIncidents)
      .values({
        orgId,
        title,
        severity: input.severity,
        status,
        cause: clean.cause ?? "",
        fix: clean.fix ?? "",
        prevention: clean.prevention ?? "",
        openedBy: actorId,
        openedAt: now,
        ...(status === "closed" ? { closedBy: actorId, closedAt: now } : {}),
      })
      .returning();
    if (!made) throw new Error("incident insert returned nothing");
    await addLinks(tx, orgId, made.id, clean.links);
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "ai.incident_filed",
      target: { type: "ai_incident", id: made.id },
      details: { title: made.title, severity: made.severity, status, links: clean.links.length },
    });
    return made;
  });
  return viewOf(row, clean.links);
}

/** Changes an incident: fields given replace theirs, links given are added; closing records who and when. */
export async function updateAiIncident(
  db: Database,
  actorId: string,
  orgId: string,
  incidentId: string,
  input: AiIncidentInput,
): Promise<AiIncidentView> {
  await requireGovernanceAdmin(db, actorId, orgId);
  const clean = cleanInput(input);
  if (clean.title === "") throw new ValidationError("An incident needs a title");
  const [current] = await db
    .select()
    .from(aiIncidents)
    .where(and(eq(aiIncidents.orgId, orgId), eq(aiIncidents.id, incidentId)));
  if (!current) throw new NotFoundError("Incident not found");
  const now = new Date();
  const closing = clean.status === "closed" && current.status !== "closed";
  const reopening = clean.status !== undefined && clean.status !== "closed" && current.status === "closed";
  const fields = {
    ...(clean.title !== undefined ? { title: clean.title } : {}),
    ...(clean.severity !== undefined ? { severity: clean.severity } : {}),
    ...(clean.status !== undefined ? { status: clean.status } : {}),
    ...(clean.cause !== undefined ? { cause: clean.cause } : {}),
    ...(clean.fix !== undefined ? { fix: clean.fix } : {}),
    ...(clean.prevention !== undefined ? { prevention: clean.prevention } : {}),
  };
  const row = await db.transaction(async (tx) => {
    const [saved] = await tx
      .update(aiIncidents)
      .set({
        ...fields,
        ...(closing ? { closedBy: actorId, closedAt: now } : {}),
        ...(reopening ? { closedBy: null, closedAt: null } : {}),
        updatedAt: now,
      })
      .where(eq(aiIncidents.id, incidentId))
      .returning();
    if (!saved) throw new NotFoundError("Incident not found");
    await addLinks(tx, orgId, incidentId, clean.links);
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "ai.incident_updated",
      target: { type: "ai_incident", id: incidentId },
      details: { title: saved.title, changed: Object.keys(fields), status: saved.status, links: clean.links.length },
    });
    return saved;
  });
  return viewOf(row, (await linksOf(db, [incidentId])).get(incidentId) ?? []);
}

/**
 * Files the twin sync's loop of 2026-11-17 in a workspace it touched, once (keyed by `TWIN_LOOP_INCIDENT_KEY`): an
 * idempotent boot step. `incident` is what part 1's `twinLoopIncident(orgId)` returns; the system is its actor.
 * Returns the incident's id, or null when it was filed before.
 */
export async function fileTwinLoopIncident(
  db: Database,
  orgId: string,
  incident: TwinLoopIncidentInput,
): Promise<string | null> {
  const status = incident.status ?? "closed";
  const operationId = incident.operationId ?? incident.operation ?? null;
  const links: AiIncidentLink[] = [
    ...(incident.rows ?? []).map((auditId) => ({ auditId, operationId: null })),
    ...(operationId ? [{ auditId: null, operationId }] : []),
  ];
  return db.transaction(async (tx) => {
    const now = new Date();
    const [made] = await tx
      .insert(aiIncidents)
      .values({
        orgId,
        title: incident.title.slice(0, INCIDENT_LIMITS.title),
        severity: incident.severity,
        status,
        cause: incident.cause,
        fix: incident.fix,
        prevention: incident.prevention,
        systemKey: TWIN_LOOP_INCIDENT_KEY,
        openedBy: null,
        openedAt: now,
        ...(status === "closed" ? { closedAt: now } : {}),
      })
      .onConflictDoNothing()
      .returning({ id: aiIncidents.id });
    if (!made) return null;
    await addLinks(tx, orgId, made.id, links);
    await recordAudit(tx, {
      orgId,
      actor: { type: "system", id: null },
      action: "ai.incident_filed",
      target: { type: "ai_incident", id: made.id },
      details: {
        title: incident.title,
        severity: incident.severity,
        status,
        links: links.length,
        key: TWIN_LOOP_INCIDENT_KEY,
      },
    });
    return made.id;
  });
}
