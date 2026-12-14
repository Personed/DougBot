/**
 * The workspace's data catalog (docs/adr/doug-0152-data-foundation.md): one entry per data source agents read, a
 * connected app or a database, kept in `organization_settings.data_catalog` (`EXTRA_COLUMNS`). An entry says the
 * source's business domain, the person responsible for it, what it is, its dictionary (terms and what they mean), its
 * classification and how long its data is kept at the source.
 *
 * The classification is not a label alone. The Tool Gateway reads it on every call of the source's tools:
 * - `confidencial`: what the source answers is masked (CPF, CNPJ, cards, e-mails, phones, PIX keys and the workspace's
 *   own DLP terms) before any model reads it.
 * - `sensivel`: masked as well, and every call waits for a person's approval, whatever the agent's approvals level.
 * - every cataloged call writes its source, domain and classification on its `tool.call` audit row (lineage).
 * - the listed tools carry the source's description and dictionary, so agents read the business's own words.
 */

import { and, type Database, type Executor, eq, isNull, schema } from "@talos/db";
import { z } from "zod";
import { recordAudit } from "./audit";
import { caches } from "./cache";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { canAccessGovernance, getGuardrailsConfig } from "./guardrails";
import { type DlpConfig, scanDlpText } from "./guardrails-dlp";
import { requirePermission } from "./organizations";

const { connectorConnections, dbConnections, organizationSettings, organizationMembers } = schema;

// ── Types ────────────────────────────────────────────────────────────────────

/** Protocol 3 of the Data Foundation: public, internal, confidential or sensitive. */
export type DataClassification = "publica" | "interna" | "confidencial" | "sensivel";
export const DATA_CLASSIFICATIONS: readonly DataClassification[] = ["publica", "interna", "confidencial", "sensivel"];

/** A data source agents read: a workspace connection (connected app) or a database connection. */
export type DataSourceKind = "connection" | "database";
export const DATA_SOURCE_KINDS: readonly DataSourceKind[] = ["connection", "database"];

export interface DataDictionaryTerm {
  term: string;
  meaning: string;
}

export interface DataCatalogEntry {
  kind: DataSourceKind;
  sourceId: string;
  /** The business domain ("Financeiro", "Contratos"). */
  domain: string;
  /** The person responsible for the source (a member's id), or nobody yet. */
  ownerUserId: string | null;
  classification: DataClassification | null;
  /** What the source is and what it holds, in the business's words. */
  description: string;
  dictionary: DataDictionaryTerm[];
  /** How long the source keeps its data, in days (documented; the source applies it). */
  retentionDays: number | null;
  updatedAt: string;
  updatedByUserId: string | null;
}

export interface DataCatalog {
  entries: DataCatalogEntry[];
}

export const DATA_CATALOG_LIMITS = {
  entries: 500,
  domain: 80,
  description: 1000,
  terms: 60,
  term: 80,
  meaning: 300,
  /** Ten years: longer is a legal hold, said in the description. */
  retentionDays: 3650,
} as const;

// ── Normalization ────────────────────────────────────────────────────────────

const termSchema = z.object({
  term: z.string().trim().min(1).max(DATA_CATALOG_LIMITS.term),
  meaning: z.string().trim().max(DATA_CATALOG_LIMITS.meaning),
});

/** What a person changes in one entry: every field optional, `null` clears. */
export const dataCatalogPatchSchema = z
  .object({
    domain: z.string().trim().max(DATA_CATALOG_LIMITS.domain).optional(),
    ownerUserId: z.string().min(1).nullable().optional(),
    classification: z.enum(["publica", "interna", "confidencial", "sensivel"]).nullable().optional(),
    description: z.string().trim().max(DATA_CATALOG_LIMITS.description).optional(),
    dictionary: z.array(termSchema).max(DATA_CATALOG_LIMITS.terms).optional(),
    retentionDays: z.number().int().min(1).max(DATA_CATALOG_LIMITS.retentionDays).nullable().optional(),
  })
  .strict();
export type DataCatalogPatch = z.infer<typeof dataCatalogPatchSchema>;

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** One stored entry as the code reads it; null when it names no source. Never throws: a bad row reads as empty. */
function normalizeEntry(raw: unknown): DataCatalogEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const kind = DATA_SOURCE_KINDS.includes(r.kind as DataSourceKind) ? (r.kind as DataSourceKind) : null;
  const sourceId = typeof r.sourceId === "string" && r.sourceId ? r.sourceId : null;
  if (!kind || !sourceId) return null;
  const classification = DATA_CLASSIFICATIONS.includes(r.classification as DataClassification)
    ? (r.classification as DataClassification)
    : null;
  const dictionary = Array.isArray(r.dictionary)
    ? r.dictionary
        .flatMap((t) => {
          const parsed = termSchema.safeParse(t);
          return parsed.success ? [parsed.data] : [];
        })
        .slice(0, DATA_CATALOG_LIMITS.terms)
    : [];
  const days = typeof r.retentionDays === "number" && Number.isInteger(r.retentionDays) ? r.retentionDays : null;
  return {
    kind,
    sourceId,
    domain: str(r.domain, DATA_CATALOG_LIMITS.domain),
    ownerUserId: typeof r.ownerUserId === "string" && r.ownerUserId ? r.ownerUserId : null,
    classification,
    description: str(r.description, DATA_CATALOG_LIMITS.description),
    dictionary,
    retentionDays: days && days > 0 && days <= DATA_CATALOG_LIMITS.retentionDays ? days : null,
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : new Date(0).toISOString(),
    updatedByUserId: typeof r.updatedByUserId === "string" ? r.updatedByUserId : null,
  };
}

/** The stored JSON as the code reads it: unknown keys dropped, one entry per source (the last one wins). */
export function normalizeDataCatalog(raw: unknown): DataCatalog {
  const list = raw && typeof raw === "object" ? (raw as { entries?: unknown }).entries : null;
  const bySource = new Map<string, DataCatalogEntry>();
  for (const item of Array.isArray(list) ? list : []) {
    const entry = normalizeEntry(item);
    if (entry) bySource.set(`${entry.kind}:${entry.sourceId}`, entry);
  }
  return { entries: [...bySource.values()].slice(0, DATA_CATALOG_LIMITS.entries) };
}

// ── Reading ──────────────────────────────────────────────────────────────────

const cacheKey = (orgId: string) => `${orgId}:data-catalog`;

/** The workspace's catalog, cached per process (`caches.orgs`) and dropped by every write here. */
export async function getDataCatalog(db: Executor, orgId: string): Promise<DataCatalog> {
  return (await caches.orgs.getOrLoad(cacheKey(orgId), async () => {
    const [row] = await db
      .select({ dataCatalog: organizationSettings.dataCatalog })
      .from(organizationSettings)
      .where(eq(organizationSettings.orgId, orgId));
    return normalizeDataCatalog(row?.dataCatalog);
  })) as DataCatalog;
}

/**
 * The entry of the source a tool reaches: a database's tools and a connection's tools both carry the source's id as
 * `connectionId` (the two id spaces are separate uuids, so the first match is the only one).
 */
export function catalogEntryOf(catalog: DataCatalog, connectionId: string | null | undefined): DataCatalogEntry | null {
  if (!connectionId) return null;
  return catalog.entries.find((e) => e.sourceId === connectionId) ?? null;
}

/** Whether what this source answers is masked before a model reads it. */
export const masksResults = (entry: DataCatalogEntry | null) =>
  entry?.classification === "confidencial" || entry?.classification === "sensivel";

/** Whether every call of this source waits for a person. */
export const asksForAccess = (entry: DataCatalogEntry | null) => entry?.classification === "sensivel";

/**
 * The masking a classified source's answers get: every built-in detector on, with the workspace's own DLP terms, in
 * `redact`, whatever the workspace's DLP mode says about what leaves.
 */
export function catalogMasking(customTerms: string[]): DlpConfig {
  return {
    mode: "redact",
    detectors: { cpf: true, cnpj: true, creditCard: true, email: true, phoneBr: true, pixKey: true },
    customTerms,
    scope: "all_tools",
  };
}

/** A classified source's answer with every match replaced; the findings say what, never the data. */
export async function maskCatalogResult(db: Executor, orgId: string, entry: DataCatalogEntry | null, text: string) {
  if (!masksResults(entry) || !text) return { text, findings: [] as { detector: string; count: number }[] };
  const guardrails = await getGuardrailsConfig(db, orgId);
  const scan = scanDlpText(text, catalogMasking(guardrails.dlp.customTerms));
  return { text: scan.redacted, findings: scan.findings.map((f) => ({ detector: f.detector, count: f.count })) };
}

/** What a cataloged source adds to its tools' descriptions: the business's words, for the model. */
export function catalogToolNote(entry: DataCatalogEntry | null): string {
  if (!entry) return "";
  const lines: string[] = [];
  const head = [
    entry.domain ? `domain ${entry.domain}` : "",
    entry.classification ? `classified ${entry.classification}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  if (head) lines.push(`Data catalog: ${head}.`);
  if (entry.description) lines.push(entry.description);
  if (entry.dictionary.length > 0)
    lines.push(
      `Dictionary: ${entry.dictionary.map((t) => (t.meaning ? `${t.term} = ${t.meaning}` : t.term)).join("; ")}.`,
    );
  if (masksResults(entry)) lines.push("Personal data in its answers comes masked: never ask for it unmasked.");
  return lines.length ? `\n\n${lines.join("\n")}` : "";
}

/** What the `tool.call` audit row keeps of a cataloged source (lineage): words and ids, never content. */
export function catalogLineage(entry: DataCatalogEntry | null) {
  if (!entry) return null;
  return {
    kind: entry.kind,
    sourceId: entry.sourceId,
    ...(entry.domain ? { domain: entry.domain } : {}),
    classification: entry.classification,
  };
}

// ── The sources, listed for Governança ───────────────────────────────────────

export interface DataSourceView {
  kind: DataSourceKind;
  sourceId: string;
  /** The connection's or database's name, as people named it. */
  label: string;
  /** The connector's id (`github`, `gmail`) or the database's provider (`postgres`, `supabase`). */
  service: string;
  entry: DataCatalogEntry | null;
}

/**
 * Every workspace source agents can read (shared connections, not a person's own, and databases), each with its
 * entry. Anyone who opens Governança reads it; `configure` changes it.
 */
export async function listDataSources(db: Database, actorId: string, orgId: string): Promise<DataSourceView[]> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  if (!canAccessGovernance(membership)) {
    throw new ForbiddenError("Only administrators see the workspace's governance", "guardrails.forbidden");
  }
  return dataSourcesOf(db, orgId);
}

export async function dataSourcesOf(db: Executor, orgId: string): Promise<DataSourceView[]> {
  const [catalog, connections, databases] = await Promise.all([
    getDataCatalog(db, orgId),
    db
      .select({
        id: connectorConnections.id,
        label: connectorConnections.label,
        service: connectorConnections.connector,
      })
      .from(connectorConnections)
      .where(
        and(
          eq(connectorConnections.orgId, orgId),
          isNull(connectorConnections.revokedAt),
          isNull(connectorConnections.ownerUserId),
        ),
      ),
    db
      .select({ id: dbConnections.id, label: dbConnections.label, service: dbConnections.provider })
      .from(dbConnections)
      .where(and(eq(dbConnections.orgId, orgId), isNull(dbConnections.revokedAt))),
  ]);
  const entry = (kind: DataSourceKind, id: string) =>
    catalog.entries.find((e) => e.kind === kind && e.sourceId === id) ?? null;
  const views: DataSourceView[] = [
    ...connections.map((c) => ({
      kind: "connection" as const,
      sourceId: c.id,
      label: c.label,
      service: c.service,
      entry: entry("connection", c.id),
    })),
    ...databases.map((d) => ({
      kind: "database" as const,
      sourceId: d.id,
      label: d.label,
      service: d.service,
      entry: entry("database", d.id),
    })),
  ];
  return views.sort((a, b) => a.label.localeCompare(b.label));
}

// ── Writing ──────────────────────────────────────────────────────────────────

export const DATA_CATALOG_AUDIT = "data_catalog.updated";
/** A classified source's answer that came masked to the model: the detectors and counts, never the data. */
export const CATALOG_MASKED_AUDIT = "data_catalog.masked";

/**
 * Sets one source's entry (`configure`). The source must be the workspace's, the responsible person one of its
 * members. The audit keeps what changed by field name, the dictionary as a count.
 */
export async function setDataCatalogEntry(
  db: Database,
  actorId: string,
  orgId: string,
  kind: DataSourceKind,
  sourceId: string,
  patch: DataCatalogPatch,
): Promise<DataCatalogEntry> {
  await requirePermission(db, actorId, orgId, "configure");
  if (!DATA_SOURCE_KINDS.includes(kind)) throw new ValidationError("Unknown data source kind", "data_catalog.invalid");
  const parsed = dataCatalogPatchSchema.safeParse(patch);
  if (!parsed.success) {
    throw new ValidationError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join(". "),
      "data_catalog.invalid",
    );
  }
  const p = parsed.data;
  const sources = await dataSourcesOf(db, orgId);
  if (!sources.some((s) => s.kind === kind && s.sourceId === sourceId)) {
    throw new NotFoundError("Data source not found", "data_catalog.source_not_found");
  }
  if (p.ownerUserId) {
    const [member] = await db
      .select({ userId: organizationMembers.userId })
      .from(organizationMembers)
      .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, p.ownerUserId)));
    if (!member) throw new ValidationError("The responsible person must be a member", "data_catalog.owner_not_member");
  }
  const { before, after } = await db.transaction(async (tx) => {
    await tx.insert(organizationSettings).values({ orgId }).onConflictDoNothing();
    const [row] = await tx
      .select({ dataCatalog: organizationSettings.dataCatalog })
      .from(organizationSettings)
      .where(eq(organizationSettings.orgId, orgId))
      .for("update");
    const catalog = normalizeDataCatalog(row?.dataCatalog);
    const before = catalog.entries.find((e) => e.kind === kind && e.sourceId === sourceId) ?? null;
    if (!before && catalog.entries.length >= DATA_CATALOG_LIMITS.entries) {
      throw new ValidationError("The catalog is full", "data_catalog.full");
    }
    const base: DataCatalogEntry = before ?? {
      kind,
      sourceId,
      domain: "",
      ownerUserId: null,
      classification: null,
      description: "",
      dictionary: [],
      retentionDays: null,
      updatedAt: "",
      updatedByUserId: null,
    };
    const after: DataCatalogEntry = {
      ...base,
      ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)),
      updatedAt: new Date().toISOString(),
      updatedByUserId: actorId,
    };
    const entries = [...catalog.entries.filter((e) => e !== before), after];
    await tx
      .update(organizationSettings)
      .set({ dataCatalog: { entries } as unknown as Record<string, unknown>, updatedAt: new Date() })
      .where(eq(organizationSettings.orgId, orgId));
    return { before, after };
  });
  caches.orgs.delete(cacheKey(orgId));
  const changed = (Object.keys(p) as (keyof DataCatalogPatch)[]).filter(
    (k) => JSON.stringify(before?.[k] ?? null) !== JSON.stringify(after[k] ?? null),
  );
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: DATA_CATALOG_AUDIT,
    target: { type: kind === "database" ? "database" : "connection", id: sourceId },
    details: {
      changed,
      classification: { before: before?.classification ?? null, after: after.classification },
      ...(after.domain ? { domain: after.domain } : {}),
      terms: after.dictionary.length,
    },
  });
  return after;
}
