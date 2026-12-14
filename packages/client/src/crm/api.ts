import { enc, type FileRequester, type Requester } from "../api/http";
import type {
  CreateCrmCompanyInput,
  CreateCrmContactInput,
  CrmCompany,
  CrmCompanyDetail,
  CrmContact,
  CrmContactDetail,
  CrmDedupeMode,
  CrmWhatsAppContext,
  UpdateCrmCompanyInput,
  UpdateCrmContactInput,
} from "./types";

/** Internal CRM API (`/api/app/organizations/{orgId}/crm…`). */
export interface CrmApi {
  listCompanies(
    orgId: string,
    query?: { q?: string; archived?: boolean; limit?: number; offset?: number },
  ): Promise<{ companies: CrmCompany[]; total: number; hasMore: boolean }>;
  company(orgId: string, companyId: string): Promise<CrmCompanyDetail>;
  createCompany(orgId: string, input: CreateCrmCompanyInput): Promise<CrmCompany>;
  updateCompany(orgId: string, companyId: string, patch: UpdateCrmCompanyInput): Promise<CrmCompany>;
  removeCompany(orgId: string, companyId: string): Promise<void>;

  listContacts(
    orgId: string,
    query?: {
      q?: string;
      companyId?: string;
      tag?: string;
      ownerUserId?: string;
      archived?: boolean;
      limit?: number;
      offset?: number;
    },
  ): Promise<{ contacts: CrmContact[]; total: number; hasMore: boolean }>;
  duplicates(
    orgId: string,
    query: { email?: string; phone?: string; whatsappJid?: string; excludeId?: string },
  ): Promise<{ contacts: CrmContact[] }>;
  contact(orgId: string, contactId: string): Promise<CrmContactDetail>;
  createContact(orgId: string, input: CreateCrmContactInput): Promise<CrmContact & { merged?: boolean }>;
  updateContact(orgId: string, contactId: string, patch: UpdateCrmContactInput): Promise<CrmContact>;
  removeContact(orgId: string, contactId: string): Promise<void>;
  mergeContact(orgId: string, contactId: string, targetId: string): Promise<CrmContact>;
  exportContactsCsv(orgId: string, options?: { archived?: boolean }): Promise<string>;
  importContactsCsv(
    orgId: string,
    input: { csv: string; dedupe?: CrmDedupeMode },
  ): Promise<{ created: number; merged: number; skipped: number; errors: { row: number; message: string }[] }>;

  whatsappContext(orgId: string, chatId: string): Promise<CrmWhatsAppContext>;
  linkWhatsApp(orgId: string, chatId: string, contactId: string | null): Promise<CrmWhatsAppContext>;
}

const org = (orgId: string) => `/api/app/organizations/${enc(orgId)}/crm`;

export function createCrmApi(request: Requester, files?: Pick<FileRequester, "text">): CrmApi {
  return {
    listCompanies: (orgId, query) =>
      request<{ companies: CrmCompany[]; total: number; hasMore: boolean }>(`${org(orgId)}/companies`, {
        query: query
          ? {
              ...(query.q !== undefined && { q: query.q }),
              ...(query.archived !== undefined && { archived: String(query.archived) }),
              ...(query.limit !== undefined && { limit: query.limit }),
              ...(query.offset !== undefined && { offset: query.offset }),
            }
          : undefined,
      }),
    company: (orgId, companyId) => request<CrmCompanyDetail>(`${org(orgId)}/companies/${enc(companyId)}`),
    createCompany: (orgId, input) => request<CrmCompany>(`${org(orgId)}/companies`, { json: input }),
    updateCompany: (orgId, companyId, patch) =>
      request<CrmCompany>(`${org(orgId)}/companies/${enc(companyId)}`, { method: "PATCH", json: patch }),
    removeCompany: (orgId, companyId) =>
      request<void>(`${org(orgId)}/companies/${enc(companyId)}`, { method: "DELETE" }),

    listContacts: (orgId, query) =>
      request<{ contacts: CrmContact[]; total: number; hasMore: boolean }>(`${org(orgId)}/contacts`, {
        query: query
          ? {
              ...(query.q !== undefined && { q: query.q }),
              ...(query.companyId !== undefined && { companyId: query.companyId }),
              ...(query.tag !== undefined && { tag: query.tag }),
              ...(query.ownerUserId !== undefined && { ownerUserId: query.ownerUserId }),
              ...(query.archived !== undefined && { archived: String(query.archived) }),
              ...(query.limit !== undefined && { limit: query.limit }),
              ...(query.offset !== undefined && { offset: query.offset }),
            }
          : undefined,
      }),
    duplicates: (orgId, query) => request<{ contacts: CrmContact[] }>(`${org(orgId)}/contacts/duplicates`, { query }),
    contact: (orgId, contactId) => request<CrmContactDetail>(`${org(orgId)}/contacts/${enc(contactId)}`),
    createContact: (orgId, input) =>
      request<CrmContact & { merged?: boolean }>(`${org(orgId)}/contacts`, { json: input }),
    updateContact: (orgId, contactId, patch) =>
      request<CrmContact>(`${org(orgId)}/contacts/${enc(contactId)}`, { method: "PATCH", json: patch }),
    removeContact: (orgId, contactId) =>
      request<void>(`${org(orgId)}/contacts/${enc(contactId)}`, { method: "DELETE" }),
    mergeContact: (orgId, contactId, targetId) =>
      request<CrmContact>(`${org(orgId)}/contacts/${enc(contactId)}/merge`, { json: { targetId } }),
    exportContactsCsv: (orgId, options) => {
      if (!files) throw new Error("CSV export requires HTTP file requester");
      return files.text(
        `${org(orgId)}/contacts/export.csv`,
        options?.archived !== undefined ? { archived: String(options.archived) } : undefined,
      );
    },
    importContactsCsv: (orgId, input) =>
      request<{ created: number; merged: number; skipped: number; errors: { row: number; message: string }[] }>(
        `${org(orgId)}/contacts/import-csv`,
        { json: input },
      ),

    whatsappContext: (orgId, chatId) => request<CrmWhatsAppContext>(`${org(orgId)}/whatsapp-chats/${enc(chatId)}`),
    linkWhatsApp: (orgId, chatId, contactId) =>
      request<CrmWhatsAppContext>(`${org(orgId)}/whatsapp-chats/${enc(chatId)}`, {
        method: "PATCH",
        json: { contactId },
      }),
  };
}
