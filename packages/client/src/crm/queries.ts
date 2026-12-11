import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import type {
  CreateCrmCompanyInput,
  CreateCrmContactInput,
  CrmDedupeMode,
  UpdateCrmCompanyInput,
  UpdateCrmContactInput,
} from "./types";

export const crmKeys = {
  all: (orgId: string) => ["org", orgId, "crm"] as const,
  companies: (orgId: string, query?: Record<string, unknown>) =>
    ["org", orgId, "crm", "companies", query ?? {}] as const,
  company: (orgId: string, companyId: string) => ["org", orgId, "crm", "company", companyId] as const,
  contacts: (orgId: string, query?: Record<string, unknown>) => ["org", orgId, "crm", "contacts", query ?? {}] as const,
  contact: (orgId: string, contactId: string) => ["org", orgId, "crm", "contact", contactId] as const,
  whatsapp: (orgId: string, chatId: string) => ["org", orgId, "crm", "whatsapp", chatId] as const,
};

export function applyCrmEvent(qc: QueryClient, orgId: string, event: { type: string }) {
  if (event.type !== "crm.changed") return false;
  void qc.invalidateQueries({ queryKey: crmKeys.all(orgId) });
  return true;
}

export function useCrmCompanies(
  orgId: string,
  query: { q?: string; archived?: boolean; limit?: number; offset?: number } = {},
  enabled = true,
) {
  const api = useApi();
  return useQuery({
    queryKey: crmKeys.companies(orgId, query),
    queryFn: () => api.crm.listCompanies(orgId, query),
    enabled,
    staleTime: 15_000,
  });
}

export function useCrmCompany(orgId: string, companyId: string | null | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: crmKeys.company(orgId, companyId ?? ""),
    queryFn: () => api.crm.company(orgId, companyId ?? ""),
    enabled: Boolean(companyId),
    staleTime: 15_000,
  });
}

export function useCreateCrmCompany(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (input: CreateCrmCompanyInput) => api.crm.createCompany(orgId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: crmKeys.all(orgId) });
    },
  });
}

export function useUpdateCrmCompany(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ companyId, ...patch }: { companyId: string } & UpdateCrmCompanyInput) =>
      api.crm.updateCompany(orgId, companyId, patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: crmKeys.all(orgId) });
    },
  });
}

export function useDeleteCrmCompany(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (companyId: string) => api.crm.removeCompany(orgId, companyId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: crmKeys.all(orgId) });
    },
  });
}

export function useCrmContacts(
  orgId: string,
  query: {
    q?: string;
    companyId?: string;
    tag?: string;
    ownerUserId?: string;
    archived?: boolean;
    limit?: number;
    offset?: number;
  } = {},
  enabled = true,
) {
  const api = useApi();
  return useQuery({
    queryKey: crmKeys.contacts(orgId, query),
    queryFn: () => api.crm.listContacts(orgId, query),
    enabled,
    staleTime: 15_000,
  });
}

export function useCrmContact(orgId: string, contactId: string | null | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: crmKeys.contact(orgId, contactId ?? ""),
    queryFn: () => api.crm.contact(orgId, contactId ?? ""),
    enabled: Boolean(contactId),
    staleTime: 15_000,
  });
}

export function useCreateCrmContact(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (input: CreateCrmContactInput) => api.crm.createContact(orgId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: crmKeys.all(orgId) });
    },
  });
}

export function useUpdateCrmContact(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ contactId, ...patch }: { contactId: string } & UpdateCrmContactInput) =>
      api.crm.updateContact(orgId, contactId, patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: crmKeys.all(orgId) });
      void qc.invalidateQueries({ queryKey: ["org", orgId, "kanban"] });
    },
  });
}

export function useDeleteCrmContact(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (contactId: string) => api.crm.removeContact(orgId, contactId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: crmKeys.all(orgId) });
    },
  });
}

export function useMergeCrmContacts(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ contactId, targetId }: { contactId: string; targetId: string }) =>
      api.crm.mergeContact(orgId, contactId, targetId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: crmKeys.all(orgId) });
      void qc.invalidateQueries({ queryKey: ["org", orgId, "kanban"] });
    },
  });
}

export function useImportCrmContactsCsv(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (input: { csv: string; dedupe?: CrmDedupeMode }) => api.crm.importContactsCsv(orgId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: crmKeys.all(orgId) });
    },
  });
}

export function useWhatsAppCrm(orgId: string, chatId: string | null | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: crmKeys.whatsapp(orgId, chatId ?? ""),
    queryFn: () => api.crm.whatsappContext(orgId, chatId ?? ""),
    enabled: Boolean(chatId),
    staleTime: 10_000,
  });
}

export function useLinkWhatsAppContact(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ chatId, contactId }: { chatId: string; contactId: string | null }) =>
      api.crm.linkWhatsApp(orgId, chatId, contactId),
    onSuccess: (_res, { chatId }) => {
      void qc.invalidateQueries({ queryKey: crmKeys.whatsapp(orgId, chatId) });
      void qc.invalidateQueries({ queryKey: crmKeys.all(orgId) });
    },
  });
}
