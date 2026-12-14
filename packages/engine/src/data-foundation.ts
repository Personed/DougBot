/**
 * The Data Foundation (docs/adr/doug-0152-data-foundation.md): the 15 protocols a data governance program asks of every
 * stage of an architecture, each read against what this workspace has on now. Numbers and words only: the apps say
 * each protocol, its status and its facts in the reader's language.
 *
 * Status:
 * - `active`: the control runs on every call, or the workspace filled what the protocol asks for.
 * - `partial`: some of it runs, or the workspace filled part of it (the reason is in the ADR, per protocol).
 * - `gap`: the workspace hasn't set it up yet (a catalog with nothing in it).
 */

import { type Database, type Executor, rowsOf, schema, sql } from "@talos/db";
import { type DataSourceView, dataSourcesOf } from "./data-catalog";
import { ForbiddenError } from "./errors";
import { canAccessGovernance, getGuardrailsConfig } from "./guardrails";
import { requirePermission } from "./organizations";

const { agents, aiIncidents, approvals, auditLog, orgRoles, skillRevisions, teamIncidents } = schema;

export const DATA_FOUNDATION_PROTOCOLS = [
  "catalog",
  "dictionary",
  "classification",
  "lgpd",
  "rbac",
  "masking",
  "lineage",
  "auditTrail",
  "quality",
  "versioning",
  "retention",
  "accessApproval",
  "observability",
  "cybersecurity",
  "agentGovernance",
] as const;
export type DataFoundationProtocol = (typeof DATA_FOUNDATION_PROTOCOLS)[number];
export type DataFoundationStatus = "active" | "partial" | "gap";

export interface DataFoundationItem {
  protocol: DataFoundationProtocol;
  /** 1 to 15, as the protocols are numbered. */
  number: number;
  status: DataFoundationStatus;
  /** The numbers behind the status, by name; the apps' line for the protocol reads them. */
  facts: Record<string, number | string>;
}

export interface DataFoundationReport {
  items: DataFoundationItem[];
  /** Sources agents can read, and how many have an entry. */
  sources: number;
  cataloged: number;
  /** The days the activity counts look back. */
  windowDays: number;
  generatedAt: string;
}

export const DATA_FOUNDATION_WINDOW_DAYS = 30;

/** The workspace's counts over the window, in one round trip. */
async function counts(db: Executor, orgId: string, since: Date) {
  const [row] = rowsOf<Record<string, number>>(
    await db.execute(sql`
      select
        (select count(*) from ${auditLog} where ${auditLog.orgId} = ${orgId} and ${auditLog.createdAt} >= ${since})::int as audit,
        (select count(*) from ${auditLog} where ${auditLog.orgId} = ${orgId} and ${auditLog.createdAt} >= ${since}
           and ${auditLog.action} = 'tool.call')::int as "toolCalls",
        (select count(*) from ${auditLog} where ${auditLog.orgId} = ${orgId} and ${auditLog.createdAt} >= ${since}
           and ${auditLog.action} = 'tool.call' and ${auditLog.details} ? 'data')::int as "tracedCalls",
        (select count(*) from ${auditLog} where ${auditLog.orgId} = ${orgId} and ${auditLog.createdAt} >= ${since}
           and ${auditLog.action} = 'guardrails.dlp_detected')::int as "dlpDetections",
        (select count(*) from ${auditLog} where ${auditLog.orgId} = ${orgId} and ${auditLog.createdAt} >= ${since}
           and ${auditLog.action} = 'data_catalog.masked')::int as "maskedAnswers",
        (select count(*) from ${auditLog} where ${auditLog.orgId} = ${orgId} and ${auditLog.createdAt} >= ${since}
           and ${auditLog.action} = 'guardrail.prompt_injection')::int as "promptInjections",
        (select count(*) from ${auditLog} where ${auditLog.orgId} = ${orgId} and ${auditLog.createdAt} >= ${since}
           and (${auditLog.details}->>'refusal') like 'guardrail_%')::int as "guardrailRefusals",
        (select count(*) from ${approvals} where ${approvals.orgId} = ${orgId} and ${approvals.createdAt} >= ${since})::int as approvals,
        (select count(*) from ${teamIncidents} where ${teamIncidents.orgId} = ${orgId} and ${teamIncidents.createdAt} >= ${since})::int as incidents,
        (select count(*) from ${teamIncidents} where ${teamIncidents.orgId} = ${orgId}
           and ${teamIncidents.status} not in ('resolved', 'muted'))::int as "openIncidents",
        (select count(*) from ${aiIncidents} where ${aiIncidents.orgId} = ${orgId} and ${aiIncidents.openedAt} >= ${since})::int as "formalIncidents",
        (select count(*) from ${aiIncidents} where ${aiIncidents.orgId} = ${orgId}
           and ${aiIncidents.status} <> 'closed')::int as "openFormalIncidents",
        (select count(*) from ${skillRevisions} where ${skillRevisions.orgId} = ${orgId})::int as "skillRevisions",
        (select count(*) from ${orgRoles} where ${orgRoles.orgId} = ${orgId})::int as roles,
        (select count(*) from ${agents} where ${agents.orgId} = ${orgId} and ${agents.deletedAt} is null
           and ${agents.archivedAt} is null)::int as agents
    `),
  );
  return row ?? {};
}

const share = (n: number, of: number): DataFoundationStatus =>
  of > 0 && n >= of ? "active" : n > 0 ? "partial" : "gap";

/** The report itself, from the workspace's facts: pure, so the rules are tested without a database. */
export function dataFoundationItems(input: {
  sources: DataSourceView[];
  dlpMode: string;
  domainsMode: string;
  mandatoryApprovals: number;
  paused: boolean;
  n: Record<string, number>;
}): DataFoundationItem[] {
  const { sources, n } = input;
  const entries = sources.flatMap((s) => (s.entry ? [s.entry] : []));
  const total = sources.length;
  const classified = entries.filter((e) => e.classification).length;
  const described = entries.filter((e) => e.description || e.dictionary.length > 0).length;
  const owned = entries.filter((e) => e.ownerUserId).length;
  const retained = entries.filter((e) => e.retentionDays).length;
  const masked = entries.filter((e) => e.classification === "confidencial" || e.classification === "sensivel").length;
  const sensitive = entries.filter((e) => e.classification === "sensivel").length;
  const terms = entries.reduce((sum, e) => sum + e.dictionary.length, 0);
  const num = (k: string) => n[k] ?? 0;

  const status: Record<DataFoundationProtocol, [DataFoundationStatus, Record<string, number | string>]> = {
    catalog: [share(owned, total), { sources: total, cataloged: entries.length, owned }],
    dictionary: [share(described, total), { described, terms }],
    classification: [share(classified, total), { classified, sources: total }],
    lgpd: [
      input.dlpMode !== "off" || masked > 0 ? "active" : "partial",
      { dlpMode: input.dlpMode, masked, detections: num("dlpDetections") },
    ],
    rbac: ["active", { roles: num("roles"), agents: num("agents") }],
    masking: [
      input.dlpMode === "redact" || masked > 0 ? "active" : input.dlpMode !== "off" ? "partial" : "gap",
      { masked, maskedAnswers: num("maskedAnswers") },
    ],
    lineage: [
      total === 0 || classified > 0 ? "active" : "partial",
      { toolCalls: num("toolCalls"), traced: num("tracedCalls") },
    ],
    auditTrail: ["active", { audit: num("audit") }],
    // The delivery is checked against the goal and its proof on every run; the source's own data quality is the
    // source's to measure (ADR §Quality).
    quality: ["partial", { incidents: num("incidents"), formalIncidents: num("formalIncidents") }],
    // Skills, documents and files keep versions; a source's own records version at the source.
    versioning: ["partial", { skillRevisions: num("skillRevisions") }],
    retention: [share(retained, total), { retained, sources: total }],
    accessApproval: ["active", { approvals: num("approvals"), sensitive, mandatory: input.mandatoryApprovals }],
    observability: [
      "active",
      {
        incidents: num("incidents"),
        open: num("openIncidents"),
        formalIncidents: num("formalIncidents"),
        openFormal: num("openFormalIncidents"),
      },
    ],
    cybersecurity: [
      "active",
      {
        promptInjections: num("promptInjections"),
        refusals: num("guardrailRefusals"),
        domains: input.domainsMode,
      },
    ],
    agentGovernance: ["active", { agents: num("agents"), paused: input.paused ? 1 : 0 }],
  };
  return DATA_FOUNDATION_PROTOCOLS.map((protocol, i) => ({
    protocol,
    number: i + 1,
    status: status[protocol][0],
    facts: status[protocol][1],
  }));
}

/** The 15 protocols against this workspace now. Anyone who opens Governança (`canAccessGovernance`). */
export async function getDataFoundation(
  db: Database,
  actorId: string,
  orgId: string,
  now = new Date(),
): Promise<DataFoundationReport> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  if (!canAccessGovernance(membership)) {
    throw new ForbiddenError("Only administrators see the workspace's governance", "guardrails.forbidden");
  }
  const since = new Date(now.getTime() - DATA_FOUNDATION_WINDOW_DAYS * 86_400_000);
  const [sources, guardrails, n] = await Promise.all([
    dataSourcesOf(db, orgId),
    getGuardrailsConfig(db, orgId),
    counts(db, orgId, since),
  ]);
  const items = dataFoundationItems({
    sources,
    dlpMode: guardrails.dlp.mode,
    domainsMode: guardrails.domains.mode,
    mandatoryApprovals: guardrails.requireApproval.categories.length + guardrails.requireApproval.tools.length,
    paused: guardrails.pause.allAgents || guardrails.pause.autonomy || guardrails.pause.agentIds.length > 0,
    n,
  });
  return {
    items,
    sources: sources.length,
    cataloged: sources.filter((s) => s.entry).length,
    windowDays: DATA_FOUNDATION_WINDOW_DAYS,
    generatedAt: now.toISOString(),
  };
}
