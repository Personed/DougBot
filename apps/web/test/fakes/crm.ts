/**
 * Test fake — Internal CRM (docs/adr/doug-0088-flexible-crm-boards.md):
 * `/crm/companies`, `/crm/contacts`, merge, CSV, and `/crm/whatsapp-chats/*`.
 */
import type {
  ApiClient,
  CrmCompany,
  CrmCompanyDetail,
  CrmContact,
  CrmContactDetail,
  CrmLinkedCard,
  CrmWhatsAppContext,
  KanbanBoard,
} from "@talos/client";
import { ApiError } from "@talos/client";
import { clone, mockId } from "./context";

export interface FakeWhatsAppChatSeed {
  id: string;
  accountId: string;
  accountLabel: string;
  jid: string;
  name: string;
  lastAt?: string | null;
  lastText?: string;
  crmContactId?: string | null;
}

export interface FakeCrm {
  client: ApiClient["crm"];
  companies: CrmCompany[];
  contacts: CrmContact[];
  whatsappChats: FakeWhatsAppChatSeed[];
  addCompany(input: Partial<CrmCompany> & { name: string }): CrmCompany;
  addContact(input: Partial<CrmContact> & { name: string }): CrmContact;
  seedWhatsAppChat(input: FakeWhatsAppChatSeed): void;
}

const notFound = () => new ApiError(404, "crm.not_found", "Not found");

function digits(v: string | null | undefined): string {
  return (v ?? "").replace(/\D+/g, "");
}

function csvCell(raw: string): string {
  const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export function createFakeCrm(
  log: (method: string, ...args: unknown[]) => void,
  now: () => Date,
  me: () => string | null,
  boards: () => KanbanBoard[],
): FakeCrm {
  const companies: CrmCompany[] = [];
  const contacts: CrmContact[] = [];
  const whatsappChats: FakeWhatsAppChatSeed[] = [];
  const stamp = () => now().toISOString();

  const linkedCardsFor = (
    predicate: (c: KanbanBoard["lists"][number]["cards"][number]) => boolean,
  ): CrmLinkedCard[] => {
    const out: CrmLinkedCard[] = [];
    for (const board of boards()) {
      for (const list of board.lists) {
        for (const card of list.cards) {
          if (!predicate(card)) continue;
          out.push({
            id: card.id,
            boardId: board.id,
            boardName: board.name,
            listId: list.id,
            listName: list.name,
            title: card.title,
            done: card.done,
            archivedAt: card.archivedAt ?? null,
            values: clone(card.values ?? {}),
            updatedAt: card.updatedAt,
          });
        }
      }
    }
    return out;
  };

  const withCompanyCounts = (co: CrmCompany): CrmCompany => ({
    ...clone(co),
    contactCount: contacts.filter((c) => !c.archivedAt && c.companyId === co.id).length,
    cardCount: linkedCardsFor((card) => !card.archivedAt && card.companyId === co.id).length,
  });

  const withContactCounts = (ct: CrmContact): CrmContact => {
    const co = ct.companyId ? (companies.find((x) => x.id === ct.companyId) ?? null) : null;
    return {
      ...clone(ct),
      companyName: co?.name ?? ct.companyName ?? null,
      cardCount: linkedCardsFor((card) => !card.archivedAt && card.contactId === ct.id).length,
    };
  };

  const findDupes = (q: {
    email?: string | null;
    phone?: string | null;
    whatsappJid?: string | null;
    excludeId?: string;
  }) => {
    const email = q.email?.trim().toLowerCase() ?? "";
    const phoneDigits = digits(q.phone);
    const jid = q.whatsappJid?.trim() ?? "";
    return contacts.filter((c) => {
      if (q.excludeId && c.id === q.excludeId) return false;
      if (email && c.email?.trim().toLowerCase() === email) return true;
      if (phoneDigits && digits(c.phone) === phoneDigits) return true;
      if (jid && c.whatsappJid === jid) return true;
      return false;
    });
  };

  const fake: FakeCrm = {
    companies,
    contacts,
    whatsappChats,
    addCompany(input) {
      const ts = stamp();
      const row: CrmCompany = {
        id: input.id ?? mockId("crmco"),
        name: input.name,
        domain: input.domain ?? null,
        segment: input.segment ?? null,
        notes: input.notes ?? "",
        values: input.values ?? {},
        ownerUserId: input.ownerUserId ?? me() ?? "u-me",
        archivedAt: input.archivedAt ?? null,
        contactCount: 0,
        cardCount: 0,
        createdAt: ts,
        updatedAt: ts,
      };
      companies.push(row);
      return row;
    },
    addContact(input) {
      const ts = stamp();
      const co = input.companyId ? companies.find((c) => c.id === input.companyId) : null;
      const row: CrmContact = {
        id: input.id ?? mockId("crmct"),
        companyId: input.companyId ?? null,
        companyName: co?.name ?? input.companyName ?? null,
        name: input.name,
        email: input.email ?? null,
        phone: input.phone ?? null,
        whatsappJid: input.whatsappJid ?? null,
        role: input.role ?? null,
        source: input.source ?? null,
        tags: [...(input.tags ?? [])],
        values: input.values ?? {},
        ownerUserId: input.ownerUserId ?? me() ?? "u-me",
        archivedAt: input.archivedAt ?? null,
        cardCount: 0,
        createdAt: ts,
        updatedAt: ts,
      };
      contacts.push(row);
      return row;
    },
    seedWhatsAppChat(input) {
      whatsappChats.push({ ...input });
    },
    client: {
      listCompanies: async (_orgId, query = {}) => {
        const q = query.q?.trim().toLowerCase() ?? "";
        const filtered = companies.filter((c) => {
          if (
            query.archived === true
              ? !c.archivedAt
              : query.archived === false || query.archived === undefined
                ? Boolean(c.archivedAt)
                : false
          ) {
            return false;
          }
          if (q && !c.name.toLowerCase().includes(q) && !(c.domain ?? "").toLowerCase().includes(q)) return false;
          return true;
        });
        const offset = query.offset ?? 0;
        const limit = query.limit ?? 50;
        const slice = filtered.slice(offset, offset + limit).map(withCompanyCounts);
        return { companies: slice, total: filtered.length, hasMore: offset + slice.length < filtered.length };
      },
      company: async (_orgId, companyId) => {
        const co = companies.find((c) => c.id === companyId);
        if (!co) throw notFound();
        const detail: CrmCompanyDetail = {
          ...withCompanyCounts(co),
          contacts: contacts.filter((c) => !c.archivedAt && c.companyId === co.id).map(withContactCounts),
          cards: linkedCardsFor((card) => card.companyId === co.id),
        };
        return detail;
      },
      createCompany: async (orgId, input) => {
        log("crm.createCompany", orgId, input);
        return withCompanyCounts(fake.addCompany(input));
      },
      updateCompany: async (orgId, companyId, patch) => {
        log("crm.updateCompany", orgId, companyId, patch);
        const co = companies.find((c) => c.id === companyId);
        if (!co) throw notFound();
        const { archived, ...rest } = patch;
        Object.assign(co, rest);
        if (archived !== undefined) co.archivedAt = archived ? stamp() : null;
        co.updatedAt = stamp();
        return withCompanyCounts(co);
      },
      removeCompany: async (orgId, companyId) => {
        log("crm.removeCompany", orgId, companyId);
        const at = companies.findIndex((c) => c.id === companyId);
        if (at < 0) throw notFound();
        companies.splice(at, 1);
      },
      listContacts: async (_orgId, query = {}) => {
        const q = query.q?.trim().toLowerCase() ?? "";
        const filtered = contacts.filter((c) => {
          if (
            query.archived === true
              ? !c.archivedAt
              : query.archived === false || query.archived === undefined
                ? Boolean(c.archivedAt)
                : false
          ) {
            return false;
          }
          if (query.companyId && c.companyId !== query.companyId) return false;
          if (query.tag && !c.tags.includes(query.tag)) return false;
          if (query.ownerUserId && c.ownerUserId !== query.ownerUserId) return false;
          if (
            q &&
            !c.name.toLowerCase().includes(q) &&
            !(c.email ?? "").toLowerCase().includes(q) &&
            !(c.phone ?? "").toLowerCase().includes(q)
          ) {
            return false;
          }
          return true;
        });
        const offset = query.offset ?? 0;
        const limit = query.limit ?? 50;
        const slice = filtered.slice(offset, offset + limit).map(withContactCounts);
        return { contacts: slice, total: filtered.length, hasMore: offset + slice.length < filtered.length };
      },
      duplicates: async (_orgId, query) => ({
        contacts: findDupes(query).map(withContactCounts),
      }),
      contact: async (_orgId, contactId) => {
        const ct = contacts.find((c) => c.id === contactId);
        if (!ct) throw notFound();
        const company = ct.companyId ? (companies.find((x) => x.id === ct.companyId) ?? null) : null;
        const linkedChats = whatsappChats
          .filter((ch) => ch.crmContactId === ct.id)
          .map((ch) => ({
            id: ch.id,
            accountId: ch.accountId,
            accountLabel: ch.accountLabel,
            jid: ch.jid,
            name: ch.name,
            lastAt: ch.lastAt ?? null,
            lastText: ch.lastText ?? "",
          }));
        const detail: CrmContactDetail = {
          ...withContactCounts(ct),
          company: company ? withCompanyCounts(company) : null,
          cards: linkedCardsFor((card) => card.contactId === ct.id),
          whatsappChats: linkedChats,
          timeline: linkedChats.map((ch) => ({
            kind: "whatsapp_chat",
            id: `wa_${ch.id}`,
            at: ch.lastAt ?? ct.updatedAt,
            chatId: ch.id,
            accountId: ch.accountId,
            accountLabel: ch.accountLabel,
            jid: ch.jid,
            name: ch.name,
            lastText: ch.lastText,
          })),
        };
        return detail;
      },
      createContact: async (orgId, input) => {
        log("crm.createContact", orgId, input);
        const dupes = input.dedupe === "allow" ? [] : findDupes(input);
        if (dupes.length > 0 && input.dedupe !== "merge") {
          throw new ApiError(409, "crm.duplicate_contact", "Duplicate contact");
        }
        if (dupes.length > 0 && input.dedupe === "merge") {
          const target = dupes[0]!;
          target.email ??= input.email ?? null;
          target.phone ??= input.phone ?? null;
          target.whatsappJid ??= input.whatsappJid ?? null;
          target.companyId ??= input.companyId ?? null;
          target.updatedAt = stamp();
          return { ...withContactCounts(target), merged: true };
        }
        return withContactCounts(fake.addContact(input));
      },
      updateContact: async (orgId, contactId, patch) => {
        log("crm.updateContact", orgId, contactId, patch);
        const ct = contacts.find((c) => c.id === contactId);
        if (!ct) throw notFound();
        const { archived, ...rest } = patch;
        Object.assign(ct, rest);
        if (archived !== undefined) ct.archivedAt = archived ? stamp() : null;
        ct.updatedAt = stamp();
        return withContactCounts(ct);
      },
      removeContact: async (orgId, contactId) => {
        log("crm.removeContact", orgId, contactId);
        const at = contacts.findIndex((c) => c.id === contactId);
        if (at < 0) throw notFound();
        contacts.splice(at, 1);
      },
      mergeContact: async (orgId, sourceId, targetId) => {
        log("crm.mergeContact", orgId, sourceId, targetId);
        const survivor = contacts.find((c) => c.id === targetId);
        const loserIdx = contacts.findIndex((c) => c.id === sourceId);
        if (!survivor || loserIdx < 0) throw notFound();
        const loser = contacts[loserIdx]!;
        survivor.email ??= loser.email;
        survivor.phone ??= loser.phone;
        survivor.whatsappJid ??= loser.whatsappJid;
        survivor.companyId ??= loser.companyId;
        survivor.tags = Array.from(new Set([...survivor.tags, ...loser.tags]));
        for (const b of boards()) {
          for (const l of b.lists) {
            for (const card of l.cards) {
              if (card.contactId === loser.id) card.contactId = survivor.id;
            }
          }
        }
        for (const ch of whatsappChats) {
          if (ch.crmContactId === loser.id) ch.crmContactId = survivor.id;
        }
        contacts.splice(loserIdx, 1);
        survivor.updatedAt = stamp();
        return withContactCounts(survivor);
      },
      exportContactsCsv: async (orgId, options) => {
        log("crm.exportContactsCsv", orgId, options);
        const rows = [["name", "email", "phone", "role", "company", "source", "tags"].map(csvCell).join(",")];
        for (const ct of contacts) {
          if (!options?.archived && ct.archivedAt) continue;
          const co = ct.companyId ? (companies.find((c) => c.id === ct.companyId)?.name ?? "") : "";
          rows.push(
            [ct.name, ct.email ?? "", ct.phone ?? "", ct.role ?? "", co, ct.source ?? "", ct.tags.join("; ")]
              .map(csvCell)
              .join(","),
          );
        }
        return rows.join("\n");
      },
      importContactsCsv: async (orgId, input) => {
        log("crm.importContactsCsv", orgId, input);
        const lines = parseCsvLines(input.csv);
        if (lines.length < 2) return { created: 0, merged: 0, skipped: 0, errors: [] };
        const header = lines[0]!.map((h) => h.trim().toLowerCase());
        let created = 0;
        let merged = 0;
        let skipped = 0;
        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i]!;
          const rec: Record<string, string> = {};
          header.forEach((h, idx) => {
            rec[h] = (cols[idx] ?? "").trim();
          });
          const name = rec["name"] || rec["nome"] || cols[0] || "";
          if (!name) {
            skipped++;
            continue;
          }
          const dupes = findDupes({ email: rec["email"] || null, phone: rec["phone"] || rec["telefone"] || null });
          if (dupes.length > 0 && input.dedupe === "merge") {
            merged++;
          } else if (dupes.length > 0) {
            skipped++;
          } else {
            fake.addContact({ name, email: rec["email"] || null, phone: rec["phone"] || rec["telefone"] || null });
            created++;
          }
        }
        return { created, merged, skipped, errors: [] };
      },
      whatsappContext: async (_orgId, chatId) => {
        const ch = whatsappChats.find((x) => x.id === chatId);
        if (!ch) throw notFound();
        const contact = ch.crmContactId ? (contacts.find((c) => c.id === ch.crmContactId) ?? null) : null;
        const company = contact?.companyId ? (companies.find((c) => c.id === contact.companyId) ?? null) : null;
        const phoneDigits = digits(ch.jid.split("@")[0]);
        const suggestedContacts = contact
          ? []
          : contacts
              .filter(
                (c) => !c.archivedAt && (c.whatsappJid === ch.jid || (phoneDigits && digits(c.phone) === phoneDigits)),
              )
              .map(withContactCounts);
        const ctx: CrmWhatsAppContext = {
          chat: {
            id: ch.id,
            accountId: ch.accountId,
            jid: ch.jid,
            name: ch.name,
            crmContactId: ch.crmContactId ?? null,
          },
          contact: contact ? withContactCounts(contact) : null,
          company: company ? withCompanyCounts(company) : null,
          cards: contact ? linkedCardsFor((card) => card.contactId === contact.id) : [],
          suggestedContacts,
        };
        return ctx;
      },
      linkWhatsApp: async (orgId, chatId, contactId) => {
        log("crm.linkWhatsApp", orgId, chatId, contactId);
        const ch = whatsappChats.find((x) => x.id === chatId);
        if (!ch) throw notFound();
        if (contactId && !contacts.some((c) => c.id === contactId)) throw notFound();
        ch.crmContactId = contactId;
        return fake.client.whatsappContext(orgId, chatId);
      },
    },
  };
  return fake;
}
