import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import type {
  ImportMarketplaceBotInput,
  ImportMarketplaceSkillInput,
  ImportSharedMarketplaceItemInput,
  InstallMarketplaceOperationInput,
  MarketplaceCatalogQuery,
  PublishMarketplaceBotInput,
  PublishMarketplaceSkillInput,
  PublishMarketplaceVersionInput,
} from "./types";

/**
 * React Query hooks for the Marketplace of Bots and Skills (docs/adr/doug-0114-marketplace-bots-skills.md). A refused
 * write is said by the screen that asked, in the Marketplace's own words (`silent`).
 */

export function useMarketplaceCatalog(orgId: string, query?: MarketplaceCatalogQuery, enabled = true) {
  const api = useApi();
  const filters = {
    kind: query?.kind ?? "all",
    category: query?.category ?? "",
    q: query?.q ?? "",
    locale: query?.locale ?? "",
  };
  return useQuery({
    queryKey: [...keys.marketplace(orgId), filters] as const,
    queryFn: () => api.marketplace.catalog(orgId, query),
    enabled: Boolean(orgId) && enabled,
    staleTime: 30_000,
  });
}

export function useMarketplaceBotPublishPreview(orgId: string, agentId: string | null | undefined, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: [...keys.marketplace(orgId), "publish-preview", agentId ?? ""] as const,
    queryFn: () => api.marketplace.previewBotPublish(orgId, agentId as string),
    enabled: Boolean(orgId) && Boolean(agentId) && enabled,
  });
}

export function useImportMarketplaceBot(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ itemId, input }: { itemId: string; input?: ImportMarketplaceBotInput }) =>
      api.marketplace.importBot(orgId, itemId, input),
    onSuccess: (result) => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.team(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agentSkills(orgId, result.agent.id) });
    },
  });
}

/** Installs an operation's whole team; the agents, routines and sidebar change at once. */
export function useInstallMarketplaceOperation(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ itemId, input }: { itemId: string; input: InstallMarketplaceOperationInput }) =>
      api.marketplace.installOperation(orgId, itemId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.team(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
      void qc.invalidateQueries({ queryKey: keys.routines(orgId) });
      void qc.invalidateQueries({ queryKey: keys.sidebarView(orgId) });
    },
  });
}

export function useImportMarketplaceSkill(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ itemId, input }: { itemId: string; input?: ImportMarketplaceSkillInput }) =>
      api.marketplace.importSkill(orgId, itemId, input),
    onSuccess: (result, variables) => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.team(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
      const touched = new Set([
        ...(variables.input?.agentIds ?? []),
        ...result.assignedAgentIds,
        ...result.alreadyAssignedAgentIds,
      ]);
      for (const agentId of touched) {
        void qc.invalidateQueries({ queryKey: keys.agentSkills(orgId, agentId) });
      }
    },
  });
}

export function usePublishMarketplaceBot(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (input: PublishMarketplaceBotInput) => api.marketplace.publishBot(orgId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
    },
  });
}

export function usePublishMarketplaceSkill(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (input: PublishMarketplaceSkillInput) => api.marketplace.publishSkill(orgId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
    },
  });
}

export function useDeleteMarketplaceListing(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (listingId: string) => api.marketplace.deleteListing(orgId, listingId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agentPages(orgId) });
    },
  });
}

/** Sends a listing to every TALOS server's Marketplace, once the feed's reviewers approve it. */
export function useSendMarketplaceToFeed(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (listingId: string) => api.marketplace.sendToFeed(orgId, listingId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) }),
  });
}

export function usePublishMarketplaceVersion(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ listingId, input }: { listingId: string; input?: PublishMarketplaceVersionInput }) =>
      api.marketplace.publishVersion(orgId, listingId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agentPages(orgId) });
    },
  });
}

export function useSyncMarketplaceAgent(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (agentId: string) => api.marketplace.syncAgent(orgId, agentId),
    onSuccess: (_res, agentId) => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.team(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agentDetail(orgId, agentId) });
      void qc.invalidateQueries({ queryKey: keys.memory(orgId, agentId) });
      void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agentSkills(orgId, agentId) });
    },
  });
}

export function useSyncMarketplaceSkill(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (skillId: string) => api.marketplace.syncSkill(orgId, skillId),
    onSuccess: (_res, skillId) => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skill(orgId, skillId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.team(orgId) });
    },
  });
}

export function useSyncMarketplaceOrg(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: () => api.marketplace.syncAll(orgId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.team(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agentPages(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
    },
  });
}

export function useSetMarketplaceAgentAutoUpdate(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ agentId, autoUpdate }: { agentId: string; autoUpdate: boolean }) =>
      api.marketplace.setAgentAutoUpdate(orgId, agentId, autoUpdate),
    onSuccess: (_res, { agentId }) => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agentDetail(orgId, agentId) });
    },
  });
}

export function useSetMarketplaceSkillAutoUpdate(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ skillId, autoUpdate }: { skillId: string; autoUpdate: boolean }) =>
      api.marketplace.setSkillAutoUpdate(orgId, skillId, autoUpdate),
    onSuccess: (_res, { skillId }) => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skill(orgId, skillId) });
    },
  });
}

/** A shared bot or skill's public page (doug-0114 addendum 2026-12-10): read without a session. */
export function useSharedMarketplaceItem(shareId: string) {
  const api = useApi();
  return useQuery({
    queryKey: ["marketplace-share", shareId] as const,
    queryFn: () => api.marketplace.shared(shareId),
    enabled: Boolean(shareId),
    retry: false,
    staleTime: 60_000,
  });
}

/** The Marketplace's grid (doug-0114 addendum 2026-12-10): for people signed in (addendum 2026-12-11). */
export function usePublicMarketplace(locale: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ["marketplace-public", locale] as const,
    queryFn: () => api.marketplace.publicCatalog(locale),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** One Marketplace item's page: open to all, its texts whole only for someone signed in. */
export function usePublicMarketplaceItem(itemId: string, locale: string) {
  const api = useApi();
  return useQuery({
    queryKey: ["marketplace-public", locale, itemId] as const,
    queryFn: () => api.marketplace.publicItem(itemId, locale),
    enabled: Boolean(itemId),
    retry: false,
    staleTime: 5 * 60_000,
  });
}

/** "Copiar link" on a bot or a skill, or on a listing: the listing's link, made once. */
export function useShareMarketplace(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (target: { agentId: string } | { skillId: string } | { listingId: string }) =>
      "listingId" in target
        ? api.marketplace.shareListing(orgId, target.listingId)
        : api.marketplace.shareSource(orgId, target),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) }),
  });
}

export function useUnshareMarketplace(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (listingId: string) => api.marketplace.unshareListing(orgId, listingId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) }),
  });
}

/** Reports what a shared link shows, to whoever can take it down. */
export function useReportSharedMarketplace() {
  const api = useApi();
  return useMutation({ mutationFn: (shareId: string) => api.marketplace.reportShared(shareId) });
}

/** Adds a shared bot or skill to one of the person's workspaces. */
export function useImportSharedMarketplace() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: ({
      orgId,
      shareId,
      input,
    }: {
      orgId: string;
      shareId: string;
      input?: ImportSharedMarketplaceItemInput;
    }) => api.marketplace.importShared(orgId, shareId, input),
    onSuccess: (_result, { orgId }) => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.team(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
    },
  });
}

/** Adds a public Marketplace item to one of the person's workspaces (the Marketplace's own import). */
export function useImportPublicMarketplace() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: async ({
      orgId,
      itemId,
      kind,
      locale,
    }: {
      orgId: string;
      itemId: string;
      kind: "bot" | "skill";
      locale?: string;
    }): Promise<{ kind: "bot"; agentId: string } | { kind: "skill" }> => {
      if (kind === "bot") {
        const done = await api.marketplace.importBot(orgId, itemId, { locale });
        return { kind: "bot", agentId: done.agent.id };
      }
      await api.marketplace.importSkill(orgId, itemId, { locale });
      return { kind: "skill" };
    },
    onSuccess: (_result, { orgId }) => {
      void qc.invalidateQueries({ queryKey: keys.marketplace(orgId) });
      void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.team(orgId) });
      void qc.invalidateQueries({ queryKey: keys.skills(orgId) });
    },
  });
}
