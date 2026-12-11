import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import type {
  ImportMarketplaceBotInput,
  ImportMarketplaceSkillInput,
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
