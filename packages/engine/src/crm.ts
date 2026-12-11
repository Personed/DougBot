import type { PubSub } from "@talos/adapters";
import { and, type Database, desc, eq, inArray, isNotNull, isNull, type SQL, schema, sql } from "@talos/db";
import { recordAudit } from "./audit";
import { formatCsv, parseCsvRecords } from "./csv";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishListChanged } from "./events";
import { type KanbanActor, visibleBoardIdsFor } from "./kanban-access";
import { can, requireActiveMembership } from "./organizations";
import { publishWhatsAppChanged, requireWhatsAppUse } from "./whatsapp/accounts";

const {
  agents,
  crmCompanies,
  crmContacts,
  kanbanBoards,
  kanbanCardActivity,
  kanbanCards,
  kanbanLists,
  organizationMembers,
  whatsappAccounts,
  whatsappChats,
} = schema;

export const CRM_LIMITS = {
  companies: 5_000,
  contacts: 20_000,
  name: 160,
  domain: 120,
  segment: 120,
  notes: 20_000,
  role: 120,
  source: 120,
  tags: 30,
  tag: 60,
  csvRows: 1_000,
} as const;

export type CrmActor = KanbanActor;

export interface CrmDeps {
  db: Database;
  pubsub?: PubSub;
}

export type CrmDedupeMode = "merge" | "error" | "allow";

export interface CrmCompanyView {
  id: string;
  name: string;
  domain: string | null;
  segment: string | null;
  notes: string;
  values: Record<string, unknown>;
  ownerUserId: string | null;
  archivedAt: string | null;
  contactCount: number;
  cardCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CrmContactView {
  id: string;
  companyId: string | null;
  companyName: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  whatsappJid: string | null;
  role: string | null;
  source: string | null;
  tags: string[];
  values: Record<string, unknown>;
  ownerUserId: string | null;
  archivedAt: string | null;
  cardCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CrmLinkedCardSummary {
  id: string;
  boardId: string;
  boardName: string;
  listId: string;
  listName: string;
  title: string;
  done: boolean;
  archivedAt: string | null;
  values: Record<string, unknown>;
  updatedAt: string;
}

export interface CrmLinkedWhatsAppChat {
  id: string;
  accountId: string;
  accountLabel: string;
  jid: string;
  name: string;
  lastAt: string | null;
  lastText: string;
}

export type CrmTimelineItem =
  | {
      kind: "card_activity";
      id: string;
      at: string;
      boardId: string;
      boardName: string;
      cardId: string;
      cardTitle: string;
      actorType: "person" | "agent" | "system";
      actorId: string;
      activityKind: string;
      diff: Record<string, unknown>;
    }
  | {
      kind: "whatsapp_chat";
      id: string;
      at: string;
      chatId: string;
      accountId: string;
      accountLabel: string;
      jid: string;
      name: string;
      lastText: string;
    };

export interface CrmCompanyDetailView extends CrmCompanyView {
  contacts: CrmContactView[];
  cards: CrmLinkedCardSummary[];
}

export interface CrmContactDetailView extends CrmContactView {
  company: CrmCompanyView | null;
  cards: CrmLinkedCardSummary[];
  whatsappChats: CrmLinkedWhatsAppChat[];
  timeline: CrmTimelineItem[];
}

export interface CrmWhatsAppContextView {
  chat: {
    id: string;
    accountId: string;
    jid: string;
    name: string;
    crmContactId: string | null;
  };
  contact: CrmContactView | null;
  company: CrmCompanyView | null;
  cards: CrmLinkedCardSummary[];
  suggestedContacts: CrmContactView[];
}

type CompanyRow = typeof crmCompanies.$inferSelect;
type ContactRow = typeof crmContacts.$inferSelect;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[+\d\s().-]{6,32}$/;

const authorOf = (actor: CrmActor) =>
  actor.type === "person"
    ? { type: "person" as const, id: actor.userId }
    : { type: "agent" as const, id: actor.agentId };

const oneLine = (raw: string, max: number, what: string) => {
  const text = raw.replace(/\s+/g, " ").trim().slice(0, max);
  if (!text) throw new ValidationError(`Give the ${what} a name`, "crm.name");
  return text;
};

const optionalLine = (raw: string | null | undefined, max: number): string | null => {
  if (raw === undefined || raw === null) return null;
  const text = raw.replace(/\s+/g, " ").trim().slice(0, max);
  return text || null;
};

function cleanEmail(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const em = raw.trim().toLowerCase();
  if (!em) return null;
  if (em.length > 254 || !EMAIL_RE.test(em)) {
    throw new ValidationError("Invalid email address", "crm.email");
  }
  return em;
}

function cleanPhone(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const ph = raw.trim();
  if (!ph) return null;
  if (!PHONE_RE.test(ph) || ph.replace(/\D/g, "").length < 6) {
    throw new ValidationError("Invalid phone number", "crm.phone");
  }
  return ph;
}

function cleanJid(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const jid = raw.trim().toLowerCase();
  return jid ? jid.slice(0, 160) : null;
}

function cleanTags(tags: readonly string[] | undefined): string[] {
  if (!tags) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const t = raw.replace(/\s+/g, " ").trim().slice(0, CRM_LIMITS.tag);
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= CRM_LIMITS.tags) break;
  }
  return out;
}

function cleanValuesMap(values: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!values || typeof values !== "object" || Array.isArray(values)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values).slice(0, 40)) {
    const key = k.trim().slice(0, 80);
    if (!key || v === undefined || v === null) continue;
    if (typeof v === "string") out[key] = v.slice(0, 1000);
    else if (typeof v === "number" || typeof v === "boolean") out[key] = v;
  }
  return out;
}

export function phoneDigits(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\D/g, "");
}

function phonesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const da = phoneDigits(a);
  const db = phoneDigits(b);
  if (da.length < 6 || db.length < 6) return false;
  if (da === db) return true;
  if (da.length >= 10 && db.length >= 10) {
    return da.slice(-10) === db.slice(-10);
  }
  return false;
}

async function mayRead(db: Database, actor: CrmActor, orgId: string) {
  if (actor.type === "person") {
    await requireActiveMembership(db, actor.userId, orgId);
    return;
  }
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.id, actor.agentId), eq(agents.orgId, orgId)));
  if (!agent) throw new ForbiddenError();
}

async function mayChange(db: Database, actor: CrmActor, orgId: string) {
  if (actor.type === "person") {
    const membership = await requireActiveMembership(db, actor.userId, orgId);
    if (!can(membership, "post")) throw new ForbiddenError();
    return;
  }
  await mayRead(db, actor, orgId);
}

async function cleanOwnerUserId(
  db: Database,
  orgId: string,
  ownerUserId: string | null | undefined,
): Promise<string | null | undefined> {
  if (ownerUserId === undefined) return undefined;
  if (ownerUserId === null || ownerUserId === "") return null;
  const [member] = await db
    .select({ userId: organizationMembers.userId })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, ownerUserId)));
  if (!member) throw new ValidationError("Owner must be an organization member", "crm.owner");
  return member.userId;
}

async function cleanCompanyId(
  db: Database,
  orgId: string,
  companyId: string | null | undefined,
): Promise<string | null | undefined> {
  if (companyId === undefined) return undefined;
  if (companyId === null || companyId === "") return null;
  const [co] = await db
    .select({ id: crmCompanies.id })
    .from(crmCompanies)
    .where(and(eq(crmCompanies.orgId, orgId), eq(crmCompanies.id, companyId)));
  if (!co) throw new ValidationError("Company not found in workspace", "crm.company");
  return co.id;
}

async function companyRow(db: Database, orgId: string, companyId: string): Promise<CompanyRow> {
  const [row] = await db
    .select()
    .from(crmCompanies)
    .where(and(eq(crmCompanies.id, companyId), eq(crmCompanies.orgId, orgId)));
  if (!row) throw new NotFoundError("Company not found", "crm.not_found");
  return row;
}

async function contactRow(db: Database, orgId: string, contactId: string): Promise<ContactRow> {
  const [row] = await db
    .select()
    .from(crmContacts)
    .where(and(eq(crmContacts.id, contactId), eq(crmContacts.orgId, orgId)));
  if (!row) throw new NotFoundError("Contact not found", "crm.not_found");
  return row;
}

const companyView = (row: CompanyRow, contactCount = 0, cardCount = 0): CrmCompanyView => ({
  id: row.id,
  name: row.name,
  domain: row.domain ?? null,
  segment: row.segment ?? null,
  notes: row.notes,
  values: row.values ?? {},
  ownerUserId: row.ownerUserId ?? null,
  archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
  contactCount,
  cardCount,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const contactView = (row: ContactRow, companyName: string | null = null, cardCount = 0): CrmContactView => ({
  id: row.id,
  companyId: row.companyId ?? null,
  companyName,
  name: row.name,
  email: row.email ?? null,
  phone: row.phone ?? null,
  whatsappJid: row.whatsappJid ?? null,
  role: row.role ?? null,
  source: row.source ?? null,
  tags: row.tags ?? [],
  values: row.values ?? {},
  ownerUserId: row.ownerUserId ?? null,
  archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
  cardCount,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

// ── Companies ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ListCrmCompaniesQuery {
  q?: string;
  archived?: boolean;
  limit?: number;
  offset?: number;
}

export async function listCrmCompanies(
  db: Database,
  actor: CrmActor,
  orgId: string,
  query: ListCrmCompaniesQuery = {},
): Promise<{ companies: CrmCompanyView[]; total: number; hasMore: boolean }> {
  await mayRead(db, actor, orgId);
  const conditions: SQL[] = [eq(crmCompanies.orgId, orgId)];
  if (query.archived === true) conditions.push(isNotNull(crmCompanies.archivedAt));
  else conditions.push(isNull(crmCompanies.archivedAt));
  if (query.q && query.q.trim()) {
    const pattern = `%${query.q.trim()}%`;
    conditions.push(
      sql`(${crmCompanies.name} ilike ${pattern} or coalesce(${crmCompanies.domain}, '') ilike ${pattern} or coalesce(${crmCompanies.segment}, '') ilike ${pattern})`,
    );
  }
  const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  const [rows, countRows, visibleBoards] = await Promise.all([
    db
      .select()
      .from(crmCompanies)
      .where(and(...conditions))
      .orderBy(desc(crmCompanies.updatedAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(crmCompanies)
      .where(and(...conditions)),
    visibleBoardIdsFor(db, actor, orgId),
  ]);

  const total = Number(countRows[0]?.n ?? 0);
  const ids = rows.map((r) => r.id);
  const contactCounts = new Map<string, number>();
  const cardCounts = new Map<string, number>();

  if (ids.length > 0) {
    const [ctRows, cdRows] = await Promise.all([
      db
        .select({ companyId: crmContacts.companyId, n: sql<number>`count(*)::int` })
        .from(crmContacts)
        .where(and(eq(crmContacts.orgId, orgId), inArray(crmContacts.companyId, ids), isNull(crmContacts.archivedAt)))
        .groupBy(crmContacts.companyId),
      visibleBoards.size > 0
        ? db
            .select({ companyId: kanbanCards.companyId, boardId: kanbanCards.boardId })
            .from(kanbanCards)
            .where(
              and(eq(kanbanCards.orgId, orgId), inArray(kanbanCards.companyId, ids), isNull(kanbanCards.archivedAt)),
            )
        : Promise.resolve([]),
    ]);
    for (const c of ctRows) if (c.companyId) contactCounts.set(c.companyId, Number(c.n));
    for (const cd of cdRows) {
      if (cd.companyId && visibleBoards.has(cd.boardId)) {
        cardCounts.set(cd.companyId, (cardCounts.get(cd.companyId) ?? 0) + 1);
      }
    }
  }

  return {
    companies: rows.map((r) => companyView(r, contactCounts.get(r.id) ?? 0, cardCounts.get(r.id) ?? 0)),
    total,
    hasMore: offset + rows.length < total,
  };
}

export async function getCrmCompany(
  db: Database,
  actor: CrmActor,
  orgId: string,
  companyId: string,
): Promise<CrmCompanyDetailView> {
  await mayRead(db, actor, orgId);
  const co = await companyRow(db, orgId, companyId);
  const visibleBoards = await visibleBoardIdsFor(db, actor, orgId);

  const [contactRows, cardRows] = await Promise.all([
    db
      .select()
      .from(crmContacts)
      .where(and(eq(crmContacts.orgId, orgId), eq(crmContacts.companyId, co.id), isNull(crmContacts.archivedAt)))
      .orderBy(desc(crmContacts.updatedAt)),
    visibleBoards.size > 0
      ? db
          .select({ card: kanbanCards, boardName: kanbanBoards.name, listName: kanbanLists.name })
          .from(kanbanCards)
          .innerJoin(kanbanBoards, eq(kanbanCards.boardId, kanbanBoards.id))
          .innerJoin(kanbanLists, eq(kanbanCards.listId, kanbanLists.id))
          .where(
            and(
              eq(kanbanCards.orgId, orgId),
              eq(kanbanCards.companyId, co.id),
              inArray(kanbanCards.boardId, [...visibleBoards]),
            ),
          )
          .orderBy(desc(kanbanCards.updatedAt))
      : Promise.resolve([]),
  ]);

  const cards: CrmLinkedCardSummary[] = cardRows.map(({ card, boardName, listName }) => ({
    id: card.id,
    boardId: card.boardId,
    boardName,
    listId: card.listId,
    listName,
    title: card.title,
    done: card.done,
    archivedAt: card.archivedAt ? card.archivedAt.toISOString() : null,
    values: card.values ?? {},
    updatedAt: card.updatedAt.toISOString(),
  }));

  return {
    ...companyView(co, contactRows.length, cards.filter((c) => !c.archivedAt).length),
    contacts: contactRows.map((c) => contactView(c, co.name)),
    cards,
  };
}

export interface CrmCompanyInput {
  name: string;
  domain?: string | null;
  segment?: string | null;
  notes?: string;
  values?: Record<string, unknown>;
  ownerUserId?: string | null;
}

export async function createCrmCompany(
  deps: CrmDeps,
  actor: CrmActor,
  orgId: string,
  input: CrmCompanyInput,
): Promise<CrmCompanyView> {
  const { db } = deps;
  await mayChange(db, actor, orgId);
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(crmCompanies)
    .where(eq(crmCompanies.orgId, orgId));
  if (Number(count?.n ?? 0) >= CRM_LIMITS.companies)
    throw new ValidationError("This workspace has too many CRM companies", "crm.limit");
  const ownerUserId = await cleanOwnerUserId(db, orgId, input.ownerUserId);
  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(crmCompanies)
      .values({
        orgId,
        name: oneLine(input.name, CRM_LIMITS.name, "company"),
        domain: optionalLine(input.domain, CRM_LIMITS.domain)?.toLowerCase() ?? null,
        segment: optionalLine(input.segment, CRM_LIMITS.segment),
        notes: (input.notes ?? "").replace(/\r\n?/g, "\n").slice(0, CRM_LIMITS.notes),
        values: cleanValuesMap(input.values),
        ownerUserId: ownerUserId ?? null,
      })
      .returning();
    if (!row) throw new Error("company insert failed");
    await recordAudit(tx, {
      orgId,
      actor: authorOf(actor),
      action: "crm.company_created",
      target: { type: "crm_company", id: row.id },
      details: { name: row.name },
    });
    return row;
  });
  await publishListChanged(deps.pubsub, orgId, "crm");
  return companyView(created);
}

export interface UpdateCrmCompanyInput {
  name?: string;
  domain?: string | null;
  segment?: string | null;
  notes?: string;
  values?: Record<string, unknown>;
  ownerUserId?: string | null;
  archived?: boolean;
}

export async function updateCrmCompany(
  deps: CrmDeps,
  actor: CrmActor,
  orgId: string,
  companyId: string,
  patch: UpdateCrmCompanyInput,
): Promise<CrmCompanyView> {
  const { db } = deps;
  await mayChange(db, actor, orgId);
  const existing = await companyRow(db, orgId, companyId);
  const ownerUserId = await cleanOwnerUserId(db, orgId, patch.ownerUserId);
  const now = new Date();
  const [updated] = await db
    .update(crmCompanies)
    .set({
      ...(patch.name !== undefined && { name: oneLine(patch.name, CRM_LIMITS.name, "company") }),
      ...(patch.domain !== undefined && {
        domain: optionalLine(patch.domain, CRM_LIMITS.domain)?.toLowerCase() ?? null,
      }),
      ...(patch.segment !== undefined && { segment: optionalLine(patch.segment, CRM_LIMITS.segment) }),
      ...(patch.notes !== undefined && { notes: patch.notes.replace(/\r\n?/g, "\n").slice(0, CRM_LIMITS.notes) }),
      ...(patch.values !== undefined && { values: { ...existing.values, ...cleanValuesMap(patch.values) } }),
      ...(ownerUserId !== undefined && { ownerUserId }),
      ...(patch.archived === true && !existing.archivedAt && { archivedAt: now }),
      ...(patch.archived === false && existing.archivedAt && { archivedAt: null }),
      updatedAt: now,
    })
    .where(eq(crmCompanies.id, existing.id))
    .returning();
  await publishListChanged(deps.pubsub, orgId, "crm");
  return companyView(updated ?? existing);
}

export async function deleteCrmCompany(deps: CrmDeps, actor: CrmActor, orgId: string, companyId: string) {
  const { db } = deps;
  await mayChange(db, actor, orgId);
  const existing = await companyRow(db, orgId, companyId);
  await db.transaction(async (tx) => {
    await tx.delete(crmCompanies).where(eq(crmCompanies.id, existing.id));
    await recordAudit(tx, {
      orgId,
      actor: authorOf(actor),
      action: "crm.company_deleted",
      target: { type: "crm_company", id: existing.id },
      details: { name: existing.name },
    });
  });
  await publishListChanged(deps.pubsub, orgId, "crm");
}

// ── Contacts ──────────────────────────────────────────────────────────────────────────────────────────────────────

export async function findDuplicateContacts(
  db: Database,
  actor: CrmActor,
  orgId: string,
  match: { email?: string | null; phone?: string | null; whatsappJid?: string | null; excludeId?: string },
): Promise<CrmContactView[]> {
  await mayRead(db, actor, orgId);
  const email = cleanEmail(match.email);
  const jid = cleanJid(match.whatsappJid);
  const digits = phoneDigits(match.phone);
  if (!email && !jid && digits.length < 6) return [];

  const rows = await db
    .select()
    .from(crmContacts)
    .where(and(eq(crmContacts.orgId, orgId), isNull(crmContacts.archivedAt)));

  const matched = rows.filter((r) => {
    if (match.excludeId && r.id === match.excludeId) return false;
    if (email && r.email && r.email.toLowerCase() === email) return true;
    if (jid && r.whatsappJid && r.whatsappJid.toLowerCase() === jid) return true;
    if (digits.length >= 6 && phonesMatch(r.phone, digits)) return true;
    return false;
  });

  const companyIds = [...new Set(matched.flatMap((c) => (c.companyId ? [c.companyId] : [])))];
  const companyMap = new Map<string, string>();
  if (companyIds.length > 0) {
    const cos = await db
      .select({ id: crmCompanies.id, name: crmCompanies.name })
      .from(crmCompanies)
      .where(inArray(crmCompanies.id, companyIds));
    for (const co of cos) companyMap.set(co.id, co.name);
  }
  return matched.map((r) => contactView(r, r.companyId ? (companyMap.get(r.companyId) ?? null) : null));
}

export interface ListCrmContactsQuery {
  q?: string;
  companyId?: string;
  tag?: string;
  ownerUserId?: string;
  archived?: boolean;
  limit?: number;
  offset?: number;
}

export async function listCrmContacts(
  db: Database,
  actor: CrmActor,
  orgId: string,
  query: ListCrmContactsQuery = {},
): Promise<{ contacts: CrmContactView[]; total: number; hasMore: boolean }> {
  await mayRead(db, actor, orgId);
  const conditions: SQL[] = [eq(crmContacts.orgId, orgId)];
  if (query.archived === true) conditions.push(isNotNull(crmContacts.archivedAt));
  else conditions.push(isNull(crmContacts.archivedAt));
  if (query.companyId) conditions.push(eq(crmContacts.companyId, query.companyId));
  if (query.ownerUserId) conditions.push(eq(crmContacts.ownerUserId, query.ownerUserId));
  if (query.tag && query.tag.trim()) {
    conditions.push(sql`${query.tag.trim()} = any(${crmContacts.tags})`);
  }
  if (query.q && query.q.trim()) {
    const pattern = `%${query.q.trim()}%`;
    conditions.push(
      sql`(${crmContacts.name} ilike ${pattern} or coalesce(${crmContacts.email}, '') ilike ${pattern} or coalesce(${crmContacts.phone}, '') ilike ${pattern} or coalesce(${crmContacts.whatsappJid}, '') ilike ${pattern} or coalesce(${crmContacts.role}, '') ilike ${pattern} or coalesce(${crmContacts.source}, '') ilike ${pattern})`,
    );
  }

  const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  const [rows, countRows, visibleBoards] = await Promise.all([
    db
      .select()
      .from(crmContacts)
      .where(and(...conditions))
      .orderBy(desc(crmContacts.updatedAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(crmContacts)
      .where(and(...conditions)),
    visibleBoardIdsFor(db, actor, orgId),
  ]);

  const total = Number(countRows[0]?.n ?? 0);
  const companyIds = [...new Set(rows.flatMap((r) => (r.companyId ? [r.companyId] : [])))];
  const contactIds = rows.map((r) => r.id);
  const [companyRows, cardRows] = await Promise.all([
    companyIds.length > 0
      ? db
          .select({ id: crmCompanies.id, name: crmCompanies.name })
          .from(crmCompanies)
          .where(inArray(crmCompanies.id, companyIds))
      : Promise.resolve([]),
    contactIds.length > 0 && visibleBoards.size > 0
      ? db
          .select({ contactId: kanbanCards.contactId, boardId: kanbanCards.boardId })
          .from(kanbanCards)
          .where(
            and(
              eq(kanbanCards.orgId, orgId),
              inArray(kanbanCards.contactId, contactIds),
              isNull(kanbanCards.archivedAt),
            ),
          )
      : Promise.resolve([]),
  ]);
  const companyMap = new Map(companyRows.map((c) => [c.id, c.name]));
  const cardCounts = new Map<string, number>();
  for (const cd of cardRows) {
    if (cd.contactId && visibleBoards.has(cd.boardId)) {
      cardCounts.set(cd.contactId, (cardCounts.get(cd.contactId) ?? 0) + 1);
    }
  }

  return {
    contacts: rows.map((r) =>
      contactView(r, r.companyId ? (companyMap.get(r.companyId) ?? null) : null, cardCounts.get(r.id) ?? 0),
    ),
    total,
    hasMore: offset + rows.length < total,
  };
}

async function accessibleWhatsAppAccountMap(
  db: Database,
  actor: CrmActor,
  orgId: string,
): Promise<Map<string, typeof whatsappAccounts.$inferSelect>> {
  const accounts = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.orgId, orgId));
  const allowed = accounts.filter((acc) => {
    if (actor.type === "person") return acc.people.includes(actor.userId);
    if (acc.agentId === actor.agentId) return true;
    return Boolean(actor.onBehalfOfUserId && acc.people.includes(actor.onBehalfOfUserId));
  });
  return new Map(allowed.map((a) => [a.id, a]));
}

export async function getCrmContact(
  db: Database,
  actor: CrmActor,
  orgId: string,
  contactId: string,
): Promise<CrmContactDetailView> {
  await mayRead(db, actor, orgId);
  const ct = await contactRow(db, orgId, contactId);
  const [company, visibleBoards, waAccounts] = await Promise.all([
    ct.companyId ? companyRow(db, orgId, ct.companyId).catch(() => null) : Promise.resolve(null),
    visibleBoardIdsFor(db, actor, orgId),
    accessibleWhatsAppAccountMap(db, actor, orgId),
  ]);

  const cardRows =
    visibleBoards.size > 0
      ? await db
          .select({ card: kanbanCards, boardName: kanbanBoards.name, listName: kanbanLists.name })
          .from(kanbanCards)
          .innerJoin(kanbanBoards, eq(kanbanCards.boardId, kanbanBoards.id))
          .innerJoin(kanbanLists, eq(kanbanCards.listId, kanbanLists.id))
          .where(
            and(
              eq(kanbanCards.orgId, orgId),
              eq(kanbanCards.contactId, ct.id),
              inArray(kanbanCards.boardId, [...visibleBoards]),
            ),
          )
          .orderBy(desc(kanbanCards.updatedAt))
      : [];

  const cards: CrmLinkedCardSummary[] = cardRows.map(({ card, boardName, listName }) => ({
    id: card.id,
    boardId: card.boardId,
    boardName,
    listId: card.listId,
    listName,
    title: card.title,
    done: card.done,
    archivedAt: card.archivedAt ? card.archivedAt.toISOString() : null,
    values: card.values ?? {},
    updatedAt: card.updatedAt.toISOString(),
  }));

  const cardInfoById = new Map(cards.map((c) => [c.id, c]));
  const visibleCardIds = cards.map((c) => c.id);

  const [activityRows, rawChats] = await Promise.all([
    visibleCardIds.length > 0
      ? db
          .select()
          .from(kanbanCardActivity)
          .where(and(eq(kanbanCardActivity.orgId, orgId), inArray(kanbanCardActivity.cardId, visibleCardIds)))
          .orderBy(desc(kanbanCardActivity.createdAt))
          .limit(100)
      : Promise.resolve([]),
    waAccounts.size > 0
      ? db
          .select()
          .from(whatsappChats)
          .where(and(eq(whatsappChats.orgId, orgId), eq(whatsappChats.crmContactId, ct.id)))
          .orderBy(desc(whatsappChats.lastAt))
      : Promise.resolve([]),
  ]);

  const chats: CrmLinkedWhatsAppChat[] = rawChats
    .filter((ch) => waAccounts.has(ch.accountId))
    .map((ch) => ({
      id: ch.id,
      accountId: ch.accountId,
      accountLabel: waAccounts.get(ch.accountId)?.label ?? "",
      jid: ch.jid,
      name: ch.name,
      lastAt: ch.lastAt ? ch.lastAt.toISOString() : null,
      lastText: ch.lastText,
    }));

  const timeline: CrmTimelineItem[] = [
    ...activityRows.flatMap((act) => {
      const card = cardInfoById.get(act.cardId);
      if (!card) return [];
      return [
        {
          kind: "card_activity" as const,
          id: act.id,
          at: act.createdAt.toISOString(),
          boardId: act.boardId,
          boardName: card.boardName,
          cardId: act.cardId,
          cardTitle: card.title,
          actorType: act.actorType,
          actorId: act.actorId,
          activityKind: act.kind,
          diff: act.diff ?? {},
        },
      ];
    }),
    ...chats.map((ch) => ({
      kind: "whatsapp_chat" as const,
      id: ch.id,
      at: ch.lastAt ?? ct.updatedAt.toISOString(),
      chatId: ch.id,
      accountId: ch.accountId,
      accountLabel: ch.accountLabel,
      jid: ch.jid,
      name: ch.name,
      lastText: ch.lastText,
    })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return {
    ...contactView(ct, company?.name ?? null, cards.filter((c) => !c.archivedAt).length),
    company: company ? companyView(company) : null,
    cards,
    whatsappChats: chats,
    timeline,
  };
}

export interface CrmContactInput {
  name: string;
  companyId?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsappJid?: string | null;
  role?: string | null;
  source?: string | null;
  tags?: string[];
  values?: Record<string, unknown>;
  ownerUserId?: string | null;
  dedupe?: CrmDedupeMode;
}

export async function createCrmContact(
  deps: CrmDeps,
  actor: CrmActor,
  orgId: string,
  input: CrmContactInput,
): Promise<CrmContactView & { merged?: boolean }> {
  const { db } = deps;
  await mayChange(db, actor, orgId);
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(crmContacts)
    .where(eq(crmContacts.orgId, orgId));
  if (Number(count?.n ?? 0) >= CRM_LIMITS.contacts)
    throw new ValidationError("This workspace has too many CRM contacts", "crm.limit");

  const email = cleanEmail(input.email);
  const phone = cleanPhone(input.phone);
  const whatsappJid = cleanJid(input.whatsappJid);
  const dedupe: CrmDedupeMode = input.dedupe ?? "error";

  if (dedupe !== "allow") {
    const dups = await findDuplicateContacts(db, actor, orgId, { email, phone, whatsappJid });
    if (dups.length > 0) {
      const existing = dups[0]!;
      if (dedupe === "error") {
        throw new ConflictError("A contact with this email, phone or WhatsApp already exists", "crm.duplicate", {
          existingId: existing.id,
        });
      }
      // merge
      const updated = await updateCrmContact(deps, actor, orgId, existing.id, {
        ...(input.companyId !== undefined && !existing.companyId && { companyId: input.companyId }),
        ...(email && !existing.email && { email }),
        ...(phone && !existing.phone && { phone }),
        ...(whatsappJid && !existing.whatsappJid && { whatsappJid }),
        ...(input.role && !existing.role && { role: input.role }),
        ...(input.source && !existing.source && { source: input.source }),
        ...(input.tags && input.tags.length > 0 && { tags: [...existing.tags, ...input.tags] }),
        ...(input.values && { values: input.values }),
      });
      return { ...updated, merged: true };
    }
  }

  const [companyId, ownerUserId] = await Promise.all([
    cleanCompanyId(db, orgId, input.companyId),
    cleanOwnerUserId(db, orgId, input.ownerUserId),
  ]);

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(crmContacts)
      .values({
        orgId,
        companyId: companyId ?? null,
        name: oneLine(input.name, CRM_LIMITS.name, "contact"),
        email,
        phone,
        whatsappJid,
        role: optionalLine(input.role, CRM_LIMITS.role),
        source: optionalLine(input.source, CRM_LIMITS.source),
        tags: cleanTags(input.tags),
        values: cleanValuesMap(input.values),
        ownerUserId: ownerUserId ?? null,
      })
      .returning();
    if (!row) throw new Error("contact insert failed");
    await recordAudit(tx, {
      orgId,
      actor: authorOf(actor),
      action: "crm.contact_created",
      target: { type: "crm_contact", id: row.id },
      details: { name: row.name },
    });
    return row;
  });
  await publishListChanged(deps.pubsub, orgId, "crm");
  const company = created.companyId ? await companyRow(db, orgId, created.companyId).catch(() => null) : null;
  return contactView(created, company?.name ?? null);
}

export interface UpdateCrmContactInput {
  name?: string;
  companyId?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsappJid?: string | null;
  role?: string | null;
  source?: string | null;
  tags?: string[];
  values?: Record<string, unknown>;
  ownerUserId?: string | null;
  archived?: boolean;
}

export async function updateCrmContact(
  deps: CrmDeps,
  actor: CrmActor,
  orgId: string,
  contactId: string,
  patch: UpdateCrmContactInput,
): Promise<CrmContactView> {
  const { db } = deps;
  await mayChange(db, actor, orgId);
  const existing = await contactRow(db, orgId, contactId);
  const [companyId, ownerUserId] = await Promise.all([
    cleanCompanyId(db, orgId, patch.companyId),
    cleanOwnerUserId(db, orgId, patch.ownerUserId),
  ]);
  const email = patch.email === undefined ? undefined : cleanEmail(patch.email);
  const phone = patch.phone === undefined ? undefined : cleanPhone(patch.phone);
  const whatsappJid = patch.whatsappJid === undefined ? undefined : cleanJid(patch.whatsappJid);
  const now = new Date();

  const [updated] = await db
    .update(crmContacts)
    .set({
      ...(patch.name !== undefined && { name: oneLine(patch.name, CRM_LIMITS.name, "contact") }),
      ...(companyId !== undefined && { companyId }),
      ...(email !== undefined && { email }),
      ...(phone !== undefined && { phone }),
      ...(whatsappJid !== undefined && { whatsappJid }),
      ...(patch.role !== undefined && { role: optionalLine(patch.role, CRM_LIMITS.role) }),
      ...(patch.source !== undefined && { source: optionalLine(patch.source, CRM_LIMITS.source) }),
      ...(patch.tags !== undefined && { tags: cleanTags(patch.tags) }),
      ...(patch.values !== undefined && { values: { ...existing.values, ...cleanValuesMap(patch.values) } }),
      ...(ownerUserId !== undefined && { ownerUserId }),
      ...(patch.archived === true && !existing.archivedAt && { archivedAt: now }),
      ...(patch.archived === false && existing.archivedAt && { archivedAt: null }),
      updatedAt: now,
    })
    .where(eq(crmContacts.id, existing.id))
    .returning();

  const row = updated ?? existing;
  await publishListChanged(deps.pubsub, orgId, "crm");
  const company = row.companyId ? await companyRow(db, orgId, row.companyId).catch(() => null) : null;
  return contactView(row, company?.name ?? null);
}

export async function deleteCrmContact(deps: CrmDeps, actor: CrmActor, orgId: string, contactId: string) {
  const { db } = deps;
  await mayChange(db, actor, orgId);
  const existing = await contactRow(db, orgId, contactId);
  await db.transaction(async (tx) => {
    await tx.delete(crmContacts).where(eq(crmContacts.id, existing.id));
    await recordAudit(tx, {
      orgId,
      actor: authorOf(actor),
      action: "crm.contact_deleted",
      target: { type: "crm_contact", id: existing.id },
      details: { name: existing.name },
    });
  });
  await publishListChanged(deps.pubsub, orgId, "crm");
}

export async function mergeCrmContacts(
  deps: CrmDeps,
  actor: CrmActor,
  orgId: string,
  sourceId: string,
  targetId: string,
): Promise<CrmContactView> {
  if (sourceId === targetId) {
    throw new ValidationError("Cannot merge a contact into itself", "crm.merge_same");
  }
  const { db } = deps;
  await mayChange(db, actor, orgId);
  const [source, target] = await Promise.all([contactRow(db, orgId, sourceId), contactRow(db, orgId, targetId)]);

  const mergedTags = cleanTags([...(target.tags ?? []), ...(source.tags ?? [])]);
  const mergedValues = { ...(source.values ?? {}), ...(target.values ?? {}) };
  const now = new Date();

  const { updated, affectedAccounts } = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(crmContacts)
      .set({
        companyId: target.companyId ?? source.companyId,
        email: target.email ?? source.email,
        phone: target.phone ?? source.phone,
        whatsappJid: target.whatsappJid ?? source.whatsappJid,
        role: target.role ?? source.role,
        source: target.source ?? source.source,
        ownerUserId: target.ownerUserId ?? source.ownerUserId,
        tags: mergedTags,
        values: mergedValues,
        updatedAt: now,
      })
      .where(eq(crmContacts.id, target.id))
      .returning();

    await tx
      .update(kanbanCards)
      .set({ contactId: target.id, updatedAt: now })
      .where(and(eq(kanbanCards.orgId, orgId), eq(kanbanCards.contactId, source.id)));

    const repointedChats = await tx
      .update(whatsappChats)
      .set({ crmContactId: target.id })
      .where(and(eq(whatsappChats.orgId, orgId), eq(whatsappChats.crmContactId, source.id)))
      .returning({ accountId: whatsappChats.accountId });

    await tx.delete(crmContacts).where(eq(crmContacts.id, source.id));

    await recordAudit(tx, {
      orgId,
      actor: authorOf(actor),
      action: "crm.contact_merged",
      target: { type: "crm_contact", id: target.id },
      details: { mergedFromId: source.id, mergedFromName: source.name },
    });

    return {
      updated: row ?? target,
      affectedAccounts: [...new Set(repointedChats.map((c) => c.accountId))],
    };
  });

  await Promise.all([publishListChanged(deps.pubsub, orgId, "crm"), publishListChanged(deps.pubsub, orgId, "kanban")]);
  if (affectedAccounts.length > 0) {
    const accs = await db.select().from(whatsappAccounts).where(inArray(whatsappAccounts.id, affectedAccounts));
    for (const acc of accs) {
      await publishWhatsAppChanged(deps, acc, {});
    }
  }
  const company = updated.companyId ? await companyRow(db, orgId, updated.companyId).catch(() => null) : null;
  return contactView(updated, company?.name ?? null);
}

export async function exportCrmContactsCsv(
  db: Database,
  actor: CrmActor,
  orgId: string,
  options: { archived?: boolean } = {},
): Promise<{ filename: string; csv: string }> {
  const { contacts } = await listCrmContacts(db, actor, orgId, { archived: options.archived, limit: 200 });
  const headers = ["Name", "Email", "Phone", "WhatsApp JID", "Company", "Role", "Source", "Tags"];
  const rows = contacts.map((c) => [
    c.name,
    c.email ?? "",
    c.phone ?? "",
    c.whatsappJid ?? "",
    c.companyName ?? "",
    c.role ?? "",
    c.source ?? "",
    c.tags.join("; "),
  ]);
  return { filename: "crm-contacts.csv", csv: formatCsv(headers, rows) };
}

export async function importCrmContactsCsv(
  deps: CrmDeps,
  actor: CrmActor,
  orgId: string,
  input: { csv: string; dedupe?: CrmDedupeMode },
): Promise<{ created: number; merged: number; skipped: number; errors: { row: number; message: string }[] }> {
  const { db } = deps;
  await mayChange(db, actor, orgId);
  const { rows } = parseCsvRecords(input.csv, { maxRows: CRM_LIMITS.csvRows });
  const dedupe: CrmDedupeMode = input.dedupe ?? "merge";

  const existingCompanies = await db
    .select()
    .from(crmCompanies)
    .where(and(eq(crmCompanies.orgId, orgId), isNull(crmCompanies.archivedAt)));
  const companyByName = new Map(existingCompanies.map((c) => [c.name.trim().toLowerCase(), c.id]));

  const col = (r: Record<string, string>, names: readonly string[]): string => {
    for (const n of names) {
      for (const [k, v] of Object.entries(r)) {
        if (k.trim().toLowerCase() === n) return v.replace(/^'([=+\-@\t\r])/, "$1").trim();
      }
    }
    return "";
  };

  let created = 0;
  let merged = 0;
  let skipped = 0;
  const errors: { row: number; message: string }[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    try {
      const name = col(r, ["name", "nome"]);
      if (!name) throw new ValidationError("Missing contact name", "crm.name");
      const companyName = col(r, ["company", "empresa"]);
      let companyId: string | undefined;
      if (companyName) {
        const key = companyName.toLowerCase();
        companyId = companyByName.get(key);
        if (!companyId) {
          const co = await createCrmCompany(deps, actor, orgId, { name: companyName });
          companyId = co.id;
          companyByName.set(key, co.id);
        }
      }
      const tagsRaw = col(r, ["tags", "etiquetas"]);
      const tags = tagsRaw
        ? tagsRaw
            .split(/[;,]/)
            .map((t) => t.trim())
            .filter(Boolean)
        : [];
      const res = await createCrmContact(deps, actor, orgId, {
        name,
        companyId,
        email: col(r, ["email", "e-mail"]) || null,
        phone: col(r, ["phone", "telefone", "celular"]) || null,
        whatsappJid: col(r, ["whatsapp jid", "whatsapp", "jid"]) || null,
        role: col(r, ["role", "cargo"]) || null,
        source: col(r, ["source", "origem"]) || null,
        tags,
        dedupe,
      });
      if (res.merged) merged++;
      else created++;
    } catch (err) {
      if (err instanceof ConflictError) {
        skipped++;
      } else {
        errors.push({ row: i + 1, message: err instanceof Error ? err.message : "Invalid row" });
      }
    }
  }

  return { created, merged, skipped, errors };
}

// ── WhatsApp CRM Integration ──────────────────────────────────────────────────────────────────────────────────────

async function authorizedWhatsAppChat(db: Database, actor: CrmActor, orgId: string, chatId: string) {
  const [chat] = await db
    .select()
    .from(whatsappChats)
    .where(and(eq(whatsappChats.id, chatId), eq(whatsappChats.orgId, orgId)));
  if (!chat) throw new NotFoundError("WhatsApp conversation not found", "whatsapp.not_found");
  if (actor.type === "person") {
    const account = await requireWhatsAppUse(db, actor.userId, orgId, chat.accountId);
    return { chat, account };
  }
  const map = await accessibleWhatsAppAccountMap(db, actor, orgId);
  const account = map.get(chat.accountId);
  if (!account) throw new NotFoundError("WhatsApp conversation not found", "whatsapp.not_found");
  return { chat, account };
}

export async function linkWhatsAppChatToContact(
  deps: CrmDeps,
  actor: CrmActor,
  orgId: string,
  chatId: string,
  contactId: string | null,
): Promise<CrmWhatsAppContextView> {
  const { db } = deps;
  await mayChange(db, actor, orgId);
  const { chat, account } = await authorizedWhatsAppChat(db, actor, orgId, chatId);

  let contact: ContactRow | null = null;
  if (contactId) {
    contact = await contactRow(db, orgId, contactId);
  }

  await db.transaction(async (tx) => {
    await tx
      .update(whatsappChats)
      .set({ crmContactId: contact ? contact.id : null })
      .where(eq(whatsappChats.id, chat.id));
    if (contact && !contact.whatsappJid && chat.jid) {
      await tx
        .update(crmContacts)
        .set({ whatsappJid: chat.jid.toLowerCase(), updatedAt: new Date() })
        .where(eq(crmContacts.id, contact.id));
    }
    await recordAudit(tx, {
      orgId,
      actor: authorOf(actor),
      action: contact ? "crm.whatsapp_linked" : "crm.whatsapp_unlinked",
      target: { type: "whatsapp_chat", id: chat.id },
      details: { contactId: contact?.id ?? null },
    });
  });

  await Promise.all([
    publishWhatsAppChanged(deps, account, {
      chatId: chat.id,
      also: actor.type === "person" ? [actor.userId] : [],
    }),
    publishListChanged(deps.pubsub, orgId, "crm"),
  ]);

  return getWhatsAppChatCrm(db, actor, orgId, chat.id);
}

export async function getWhatsAppChatCrm(
  db: Database,
  actor: CrmActor,
  orgId: string,
  chatId: string,
): Promise<CrmWhatsAppContextView> {
  await mayRead(db, actor, orgId);
  const { chat } = await authorizedWhatsAppChat(db, actor, orgId, chatId);

  let contact: CrmContactView | null = null;
  let company: CrmCompanyView | null = null;
  let cards: CrmLinkedCardSummary[] = [];

  if (chat.crmContactId) {
    const detail = await getCrmContact(db, actor, orgId, chat.crmContactId).catch(() => null);
    if (detail) {
      contact = detail;
      company = detail.company;
      cards = detail.cards;
    }
  }

  const jidLocal = chat.jid.split("@")[0] ?? "";
  const suggestedContacts = await findDuplicateContacts(db, actor, orgId, {
    whatsappJid: chat.jid,
    phone: jidLocal.length >= 6 ? jidLocal : null,
    excludeId: contact?.id,
  });

  return {
    chat: {
      id: chat.id,
      accountId: chat.accountId,
      jid: chat.jid,
      name: chat.name,
      crmContactId: chat.crmContactId ?? null,
    },
    contact,
    company,
    cards,
    suggestedContacts,
  };
}
