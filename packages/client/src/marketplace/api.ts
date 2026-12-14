import { enc, type Requester } from "../api/http";
import type {
  ImportMarketplaceBotInput,
  ImportMarketplaceBotResult,
  ImportMarketplaceSkillInput,
  ImportMarketplaceSkillResult,
  ImportSharedMarketplaceItemInput,
  ImportSharedMarketplaceItemResult,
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
  MarketplaceShare,
  MarketplaceSkillSyncResult,
  PublicMarketplaceCard,
  PublicMarketplaceItem,
  PublishMarketplaceBotInput,
  PublishMarketplaceSkillInput,
  PublishMarketplaceVersionInput,
  SharedMarketplaceItem,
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
  /** A bot's or skill's public link (doug-0114 addendum 2026-12-10): published inside the workspace first if needed. */
  shareSource(orgId: string, source: { agentId: string } | { skillId: string }): Promise<MarketplaceShare>;
  shareListing(orgId: string, listingId: string): Promise<MarketplaceShare>;
  unshareListing(orgId: string, listingId: string): Promise<void>;
  /** The shared item a link names; no session needed. */
  shared(shareId: string): Promise<SharedMarketplaceItem>;
  /** Reports what a link shows; no session needed. */
  reportShared(shareId: string): Promise<void>;
  importShared(
    orgId: string,
    shareId: string,
    input?: ImportSharedMarketplaceItemInput,
  ): Promise<ImportSharedMarketplaceItemResult>;
  /** The public Marketplace (doug-0114 addendum 2026-12-10); no session needed. */
  publicCatalog(locale?: string): Promise<{ items: PublicMarketplaceCard[] }>;
  publicItem(itemId: string, locale?: string): Promise<PublicMarketplaceItem>;
}

const localeQuery = (locale?: string) => (locale ? `?${new URLSearchParams({ locale })}` : "");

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
    shareSource: (orgId, source) => request<MarketplaceShare>(`${base(orgId)}/share`, { json: source }),
    shareListing: (orgId, listingId) =>
      request<MarketplaceShare>(`${base(orgId)}/listings/${enc(listingId)}/share`, { json: {} }),
    unshareListing: (orgId, listingId) =>
      request<void>(`${base(orgId)}/listings/${enc(listingId)}/share`, { method: "DELETE" }),
    shared: (shareId) => request<SharedMarketplaceItem>(`/api/app/marketplace-share/${enc(shareId)}`),
    reportShared: (shareId) => request<void>(`/api/app/marketplace-share/${enc(shareId)}/report`, { json: {} }),
    importShared: (orgId, shareId, input = {}) =>
      request<ImportSharedMarketplaceItemResult>(`${base(orgId)}/shared/${enc(shareId)}/import`, { json: input }),
    publicCatalog: (locale) =>
      request<{ items: PublicMarketplaceCard[] }>(`/api/app/marketplace-public${localeQuery(locale)}`),
    publicItem: (itemId, locale) =>
      request<PublicMarketplaceItem>(`/api/app/marketplace-public/${enc(itemId)}${localeQuery(locale)}`),
  };
}
