import { enc, type Requester } from "../api/http";
import type {
  ImportMarketplaceBotInput,
  ImportMarketplaceBotResult,
  ImportMarketplaceSkillInput,
  ImportMarketplaceSkillResult,
  InstallMarketplaceOperationInput,
  InstallMarketplaceOperationResult,
  MarketplaceAgentSyncResult,
  MarketplaceBotPublishPreview,
  MarketplaceCatalogQuery,
  MarketplaceCatalogView,
  MarketplaceFeedSubmission,
  MarketplaceListingSummary,
  MarketplaceOrgSyncResult,
  MarketplaceOriginView,
  MarketplaceSkillSyncResult,
  PublishMarketplaceBotInput,
  PublishMarketplaceSkillInput,
  PublishMarketplaceVersionInput,
} from "./types";

/** Marketplace of Bots and Skills (docs/adr/doug-0114-marketplace-bots-skills.md). */
export interface MarketplaceApi {
  catalog(orgId: string, query?: MarketplaceCatalogQuery): Promise<MarketplaceCatalogView>;
  importBot(orgId: string, itemId: string, input?: ImportMarketplaceBotInput): Promise<ImportMarketplaceBotResult>;
  installOperation(
    orgId: string,
    itemId: string,
    input: InstallMarketplaceOperationInput,
  ): Promise<InstallMarketplaceOperationResult>;
  importSkill(
    orgId: string,
    itemId: string,
    input?: ImportMarketplaceSkillInput,
  ): Promise<ImportMarketplaceSkillResult>;
  previewBotPublish(orgId: string, agentId: string): Promise<MarketplaceBotPublishPreview>;
  publishBot(orgId: string, input: PublishMarketplaceBotInput): Promise<MarketplaceListingSummary>;
  publishSkill(orgId: string, input: PublishMarketplaceSkillInput): Promise<MarketplaceListingSummary>;
  publishVersion(
    orgId: string,
    listingId: string,
    input?: PublishMarketplaceVersionInput,
  ): Promise<MarketplaceListingSummary>;
  deleteListing(orgId: string, listingId: string): Promise<void>;
  /** Sends a listing to every TALOS server, through the feed's review (docs/adr/doug-0151-marketplace-feed.md). */
  sendToFeed(orgId: string, listingId: string): Promise<MarketplaceFeedSubmission>;
  syncAgent(orgId: string, agentId: string): Promise<MarketplaceAgentSyncResult>;
  syncSkill(orgId: string, skillId: string): Promise<MarketplaceSkillSyncResult>;
  syncAll(orgId: string): Promise<MarketplaceOrgSyncResult>;
  setAgentAutoUpdate(
    orgId: string,
    agentId: string,
    autoUpdate: boolean,
  ): Promise<{ marketplace: MarketplaceOriginView | null }>;
  setSkillAutoUpdate(
    orgId: string,
    skillId: string,
    autoUpdate: boolean,
  ): Promise<{ marketplace: MarketplaceOriginView | null }>;
}

const base = (orgId: string) => `/api/app/organizations/${enc(orgId)}/marketplace`;

export function createMarketplaceApi(request: Requester): MarketplaceApi {
  return {
    catalog: (orgId, query) =>
      request<MarketplaceCatalogView>(base(orgId), {
        query: query
          ? {
              kind: query.kind,
              category: query.category,
              q: query.q,
              locale: query.locale,
            }
          : undefined,
      }),
    importBot: (orgId, itemId, input = {}) =>
      request<ImportMarketplaceBotResult>(`${base(orgId)}/bots/${enc(itemId)}/import`, { json: input }),
    installOperation: (orgId, itemId, input) =>
      request<InstallMarketplaceOperationResult>(`${base(orgId)}/operations/${enc(itemId)}/install`, { json: input }),
    importSkill: (orgId, itemId, input = {}) =>
      request<ImportMarketplaceSkillResult>(`${base(orgId)}/skills/${enc(itemId)}/import`, { json: input }),
    previewBotPublish: (orgId, agentId) =>
      request<MarketplaceBotPublishPreview>(`${base(orgId)}/publish-preview/bot/${enc(agentId)}`),
    publishBot: (orgId, input) => request<MarketplaceListingSummary>(`${base(orgId)}/publish/bot`, { json: input }),
    publishSkill: (orgId, input) => request<MarketplaceListingSummary>(`${base(orgId)}/publish/skill`, { json: input }),
    publishVersion: (orgId, listingId, input = {}) =>
      request<MarketplaceListingSummary>(`${base(orgId)}/listings/${enc(listingId)}/versions`, { json: input }),
    sendToFeed: (orgId, listingId) =>
      request<MarketplaceFeedSubmission>(`${base(orgId)}/listings/${enc(listingId)}/feed`, { json: {} }),
    deleteListing: (orgId, listingId) =>
      request<void>(`${base(orgId)}/listings/${enc(listingId)}`, { method: "DELETE" }),
    syncAgent: (orgId, agentId) =>
      request<MarketplaceAgentSyncResult>(`${base(orgId)}/agents/${enc(agentId)}/sync`, { method: "POST", json: {} }),
    syncSkill: (orgId, skillId) =>
      request<MarketplaceSkillSyncResult>(`${base(orgId)}/skills/${enc(skillId)}/sync`, { method: "POST", json: {} }),
    syncAll: (orgId) => request<MarketplaceOrgSyncResult>(`${base(orgId)}/sync`, { method: "POST", json: {} }),
    setAgentAutoUpdate: (orgId, agentId, autoUpdate) =>
      request<{ marketplace: MarketplaceOriginView | null }>(`${base(orgId)}/agents/${enc(agentId)}/auto-update`, {
        method: "PUT",
        json: { autoUpdate },
      }),
    setSkillAutoUpdate: (orgId, skillId, autoUpdate) =>
      request<{ marketplace: MarketplaceOriginView | null }>(`${base(orgId)}/skills/${enc(skillId)}/auto-update`, {
        method: "PUT",
        json: { autoUpdate },
      }),
  };
}
