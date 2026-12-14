import { createRoute, z } from "@hono/zod-openapi";
import { NotFoundError, TooManyError } from "@talos/engine/errors";
import { submitListingToFeed } from "@talos/engine/marketplace/feed-client";
import { installMarketplaceOperation, OPERATION_PROJECT_MAX } from "@talos/engine/marketplace/operations";
import {
  PUBLIC_ITEM_ID,
  publicMarketplaceCatalog,
  publicMarketplaceItem,
} from "@talos/engine/marketplace/public-catalog";
import {
  deleteMarketplaceListing,
  importMarketplaceBot,
  importMarketplaceSkill,
  listMarketplaceCatalog,
  type MarketplaceDeps,
  previewBotPublish,
  publishBotToMarketplace,
  publishSkillToMarketplace,
} from "@talos/engine/marketplace/service";
import {
  importSharedMarketplaceItem,
  type MarketplaceShare as MarketplaceShareResult,
  previewOf,
  reportSharedItem,
  shareAddress,
  sharedMarketplaceItem,
  shareMarketplaceListing,
  shareMarketplaceSource,
  unshareMarketplaceListing,
} from "@talos/engine/marketplace/share";
import { SHARE_ID_PATTERN } from "@talos/engine/marketplace/share-id";
import {
  publishMarketplaceListingVersion,
  setMarketplaceAgentAutoUpdate,
  setMarketplaceSkillAutoUpdate,
  syncMarketplaceAgent,
  syncMarketplaceSkill,
  syncOrgMarketplaceInstalls,
} from "@talos/engine/marketplace/sync";
import { MARKETPLACE_CATEGORIES } from "@talos/engine/marketplace/types";
import { sessionUser } from "../../auth";
import { requestLimitIp } from "../../http/client-ip";
import { marketplaceFeedSourceOf } from "../../marketplace-feed";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";
import { MarketplaceOrigin } from "./schemas";

/**
 * Marketplace of Bots and Skills HTTP routes (docs/adr/doug-0114-marketplace-bots-skills.md).
 */

const tags = ["Marketplace"];

const MarketplaceCategory = z.enum(MARKETPLACE_CATEGORIES).openapi("MarketplaceCategory");

const MarketplaceAppearance = z
  .object({
    color: z.string(),
    eyes: z.string(),
    accessory: z.string(),
    shape: z.string().optional(),
  })
  .openapi("MarketplaceAppearance");

const MarketplaceKnowledgeItem = z
  .object({
    kind: z.enum(["rule", "lesson", "fact", "preference", "note"]),
    title: z.string(),
    content: z.string(),
    pinned: z.boolean().optional(),
  })
  .openapi("MarketplaceKnowledgeItem");

const MarketplaceBundledSkill = z
  .object({
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    body: z.string(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi("MarketplaceBundledSkill");

const MarketplaceBotReference = z
  .object({
    id: z.string(),
    name: z.string(),
    handle: z.string(),
  })
  .openapi("MarketplaceBotReference");

const MarketplaceFeedSubmission = z
  .object({
    state: z.enum(["pending", "approved", "rejected", "superseded"]),
    version: z.number().int().openapi({ description: "The listing's version that was sent." }),
    note: z.string().nullable().openapi({ description: "What the reviewer said, when they did." }),
    sentAt: z.string(),
  })
  .openapi("MarketplaceFeedSubmission", {
    description:
      "Where this workspace's listing stands on its way to every TALOS server (docs/adr/doug-0151-marketplace-feed.md).",
  });

const MarketplaceBotView = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    handle: z.string(),
    role: z.string(),
    summary: z.string(),
    description: z.string(),
    category: z.string(),
    tags: z.array(z.string()),
    appearance: MarketplaceAppearance.nullable(),
    instructions: z.string(),
    knowledge: z.array(MarketplaceKnowledgeItem),
    skills: z.array(MarketplaceBundledSkill),
    authorName: z.string(),
    source: z.enum(["builtin", "listing", "feed"]),
    visibility: z.enum(["curated", "org", "public"]),
    version: z.number().int(),
    installed: z.boolean(),
    installedAgentId: z.uuid().nullable(),
    installedVersion: z.number().int().nullable(),
    updateAvailable: z.boolean(),
    canPublishVersion: z.boolean(),
    sourceAgentId: z.uuid().nullable().optional(),
    feed: MarketplaceFeedSubmission.nullable().optional(),
    shareId: z.string().nullable().optional(),
    installCount: z.number(),
    canDelete: z.boolean(),
    createdAt: z.string().nullable(),
  })
  .openapi("MarketplaceBotView");

const MarketplaceSkillView = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    summary: z.string(),
    description: z.string(),
    body: z.string(),
    category: z.string(),
    tags: z.array(z.string()),
    authorName: z.string(),
    source: z.enum(["builtin", "listing", "feed"]),
    visibility: z.enum(["curated", "org", "public"]),
    version: z.number().int(),
    installed: z.boolean(),
    installedSkillId: z.uuid().nullable(),
    installedVersion: z.number().int().nullable(),
    updateAvailable: z.boolean(),
    canPublishVersion: z.boolean(),
    sourceSkillId: z.uuid().nullable().optional(),
    feed: MarketplaceFeedSubmission.nullable().optional(),
    shareId: z.string().nullable().optional(),
    assignedAgentIds: z.array(z.uuid()),
    installCount: z.number(),
    usedByBots: z.array(MarketplaceBotReference),
    canDelete: z.boolean(),
    createdAt: z.string().nullable(),
  })
  .openapi("MarketplaceSkillView");

const MarketplaceEditableAgent = z
  .object({
    id: z.uuid(),
    name: z.string(),
    handle: z.string(),
    role: z.string(),
    appearance: MarketplaceAppearance.nullable(),
    photo: z.string().nullable(),
    isRightHand: z.boolean(),
    enabledSkillIds: z.array(z.uuid()),
    enabledSkillSlugs: z.array(z.string()),
  })
  .openapi("MarketplaceEditableAgent");

const MarketplacePermissions = z
  .object({
    canSendToFeed: z
      .boolean()
      .optional()
      .openapi({ description: "Whether this server reads the Marketplace feed, so a listing can go to every server." }),
    canImportBots: z.boolean(),
    canInstallTeamSkills: z.boolean(),
    canPublish: z.boolean(),
  })
  .openapi("MarketplacePermissions");

const MarketplaceOperationView = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    summary: z.string(),
    description: z.string(),
    category: z.string(),
    tags: z.array(z.string()),
    authorName: z.string(),
    connectors: z.array(z.string()),
    members: z.array(
      z.object({
        key: z.string(),
        title: z.string(),
        lead: z.boolean(),
        role: z.string(),
        summary: z.string(),
        appearance: MarketplaceAppearance.nullable(),
        skills: z.array(z.object({ slug: z.string(), name: z.string() })),
        routines: z.array(
          z.object({ name: z.string(), cron: z.string(), rule: z.record(z.string(), z.unknown()).nullable() }),
        ),
      }),
    ),
  })
  .openapi("MarketplaceOperationView");

const InstallMarketplaceOperationResponse = z
  .object({
    project: z.string(),
    agents: z.array(
      z.object({ id: z.uuid(), name: z.string(), handle: z.string(), key: z.string(), lead: z.boolean() }),
    ),
    routineIds: z.array(z.uuid()),
    pausedRoutines: z.number().int(),
    folderId: z.string().nullable(),
    connectors: z.array(z.string()),
  })
  .openapi("InstallMarketplaceOperationResponse");

const MarketplaceCatalog = z
  .object({
    categories: z.array(MarketplaceCategory),
    operations: z.array(MarketplaceOperationView),
    bots: z.array(MarketplaceBotView),
    skills: z.array(MarketplaceSkillView),
    editableAgents: z.array(MarketplaceEditableAgent),
    permissions: MarketplacePermissions,
  })
  .openapi("MarketplaceCatalog");

const MarketplaceImportedAgent = z
  .object({
    id: z.uuid(),
    name: z.string(),
    handle: z.string(),
    role: z.string(),
    instructions: z.string(),
    model: z.string(),
    ownerUserId: z.string().nullable(),
    appearance: MarketplaceAppearance.nullable(),
    photo: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("MarketplaceImportedAgent");

const MarketplaceImportedSkill = z
  .object({
    id: z.uuid(),
    name: z.string(),
    description: z.string(),
    body: z.string(),
    version: z.number(),
    ownerUserId: z.string().nullable(),
    defaultForNewAgents: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("MarketplaceImportedSkill");

const ImportMarketplaceBotResponse = z
  .object({
    agent: MarketplaceImportedAgent,
    skills: z.array(MarketplaceImportedSkill),
    knowledgeCount: z.number(),
    renamedHandle: z.boolean(),
    installId: z.uuid(),
  })
  .openapi("ImportMarketplaceBotResponse");

const ImportMarketplaceSkillResponse = z
  .object({
    skill: MarketplaceImportedSkill,
    assignedAgentIds: z.array(z.uuid()),
    alreadyAssignedAgentIds: z.array(z.uuid()),
    created: z.boolean(),
    installId: z.uuid(),
  })
  .openapi("ImportMarketplaceSkillResponse");

const MarketplaceListingSummary = z
  .object({
    id: z.uuid(),
    itemId: z.string(),
    kind: z.enum(["bot", "skill"]),
    slug: z.string(),
    name: z.string(),
    summary: z.string(),
    description: z.string(),
    category: z.string(),
    tags: z.array(z.string()),
    visibility: z.enum(["org", "public"]),
    authorName: z.string(),
    version: z.number().int(),
    installCount: z.number(),
    createdAt: z.string(),
  })
  .openapi("MarketplaceListingSummary");

const MarketplaceBotPartEnum = z.enum(["name", "description", "instructions", "skills", "knowledge"]);
const MarketplaceSkillPartEnum = z.enum(["name", "description", "instructions"]);

const MarketplaceAgentSyncResult = z
  .object({
    agentId: z.uuid(),
    updated: z.boolean(),
    fromVersion: z.number().int(),
    toVersion: z.number().int(),
    updatedParts: z.array(MarketplaceBotPartEnum),
    keptCustomParts: z.array(MarketplaceBotPartEnum),
    addedSkills: z.array(z.string()),
    preservedDisabledSkills: z.array(z.string()),
    origin: MarketplaceOrigin,
  })
  .openapi("MarketplaceAgentSyncResult");

const MarketplaceSkillSyncResult = z
  .object({
    skillId: z.uuid(),
    updated: z.boolean(),
    fromVersion: z.number().int(),
    toVersion: z.number().int(),
    updatedParts: z.array(MarketplaceSkillPartEnum),
    keptCustomParts: z.array(MarketplaceSkillPartEnum),
    origin: MarketplaceOrigin,
  })
  .openapi("MarketplaceSkillSyncResult");

const MarketplaceOrgSyncResult = z
  .object({
    agents: z.array(MarketplaceAgentSyncResult),
    skills: z.array(MarketplaceSkillSyncResult),
  })
  .openapi("MarketplaceOrgSyncResult");

const MarketplaceBotPublishPreview = z
  .object({
    agentId: z.uuid(),
    name: z.string(),
    handle: z.string(),
    role: z.string(),
    instructions: z.string(),
    knowledge: z.array(MarketplaceKnowledgeItem),
    skills: z.array(MarketplaceBundledSkill),
    skippedPrivateMemories: z.number(),
    skippedSecretItems: z.number(),
    skippedSkills: z.number(),
  })
  .openapi("MarketplaceBotPublishPreview");

const MarketplaceShare = z
  .object({
    listingId: z.uuid(),
    kind: z.enum(["bot", "skill"]),
    shareId: z.string(),
    url: z.string(),
  })
  .openapi("MarketplaceShare");

const SharedMarketplaceItem = z
  .object({
    shareId: z.string(),
    kind: z.enum(["bot", "skill"]),
    name: z.string(),
    summary: z.string(),
    description: z.string(),
    category: z.string(),
    tags: z.array(z.string()),
    authorName: z.string(),
    version: z.number().int(),
    installCount: z.number(),
    updatedAt: z.string(),
    bot: z
      .object({
        handle: z.string(),
        role: z.string(),
        instructions: z.string(),
        appearance: MarketplaceAppearance.nullable(),
        skills: z.array(z.object({ slug: z.string(), name: z.string(), description: z.string() })),
        knowledgeCount: z.number().int(),
      })
      .nullable(),
    skill: z.object({ slug: z.string(), description: z.string(), body: z.string() }).nullable(),
    preview: z.boolean(),
  })
  .openapi("SharedMarketplaceItem");

const ShareParams = z.object({ shareId: z.string().regex(SHARE_ID_PATTERN) });

const PublicMarketplaceItem = SharedMarketplaceItem.omit({ shareId: true })
  .extend({
    id: z.string(),
    shareId: z
      .string()
      .nullable()
      .describe("A listing's public link, by which another server opens it; null for an item every server has."),
  })
  .openapi("PublicMarketplaceItem");

const PublicMarketplaceCard = z
  .object({
    id: z.string(),
    kind: z.enum(["bot", "skill"]),
    name: z.string(),
    summary: z.string(),
    category: z.string(),
    tags: z.array(z.string()),
    authorName: z.string(),
    installCount: z.number(),
    bot: z.object({ handle: z.string(), role: z.string(), appearance: MarketplaceAppearance.nullable() }).nullable(),
  })
  .openapi("PublicMarketplaceCard");

const PublicLocale = z.object({ locale: z.string().max(20).optional() });

/** Reports from one address: a few, so nobody takes a link down by flooding its operator. */
const SHARE_REPORTS_PER_IP = { limit: 10, windowMs: 60 * 60_000 };

/** Opening a shared bot's or skill's page, per address: generous for a person, a wall for a scraper. */
export const SHARED_ITEM_PER_IP = { limit: 120, windowMs: 60_000 };

const ItemParams = OrgParams.extend({
  itemId: z.string().min(1).max(120),
});

const ListingParams = OrgParams.extend({
  listingId: z.uuid(),
});

const AgentParams = OrgParams.extend({
  agentId: z.uuid(),
});

const SkillParams = OrgParams.extend({
  skillId: z.uuid(),
});

const AutoUpdateBody = z.object({
  autoUpdate: z.boolean(),
});

const toImportedSkill = (s: {
  id: string;
  name: string;
  description: string;
  body: string;
  version: number;
  ownerUserId: string | null;
  defaultForNewAgents: boolean;
  createdAt: string;
  updatedAt: string;
}) => ({
  id: s.id,
  name: s.name,
  description: s.description,
  body: s.body,
  version: s.version,
  ownerUserId: s.ownerUserId,
  defaultForNewAgents: s.defaultForNewAgents,
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
});

export function marketplaceRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  const feedSource = marketplaceFeedSourceOf(deps.config, deps.extras?.marketplaceFeedFetch);

  const marketplaceDeps = (): MarketplaceDeps => {
    const blobs = deps.extras?.artifacts?.blobs;
    if (!blobs) throw new Error("storage is not configured on this server");
    return {
      db,
      blobs,
      pubsub: deps.adapters.pubsub,
    };
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/marketplace",
      tags,
      security,
      summary: "List marketplace bots, skills, editable agents, and permissions",
      request: {
        params: OrgParams,
        query: z.object({
          kind: z.enum(["all", "bot", "skill"]).optional(),
          category: z.string().max(40).optional(),
          q: z.string().max(200).optional(),
          locale: z.string().max(20).optional(),
        }),
      },
      responses: { 200: json(MarketplaceCatalog), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const query = c.req.valid("query");
      const catalog = await listMarketplaceCatalog(db, c.get("user").id, orgId, {
        ...query,
        feed: feedSource !== null,
      });
      return c.json(catalog, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/bots/{itemId}/import",
      tags,
      security,
      summary: "Import a marketplace bot into the workspace with its knowledge and bundled skills",
      request: {
        params: ItemParams,
        body: body(
          z.object({
            name: z.string().trim().min(1).max(120).optional(),
            handle: z.string().trim().min(1).max(40).optional(),
            includeSkills: z.boolean().optional(),
            includeKnowledge: z.boolean().optional(),
            autoUpdate: z.boolean().optional(),
            locale: z.string().max(20).optional(),
          }),
        ),
      },
      responses: { 201: json(ImportMarketplaceBotResponse, "Imported"), ...errors },
    }),
    async (c) => {
      const { orgId, itemId } = c.req.valid("param");
      const input = c.req.valid("json");
      const result = await importMarketplaceBot(marketplaceDeps(), c.get("user").id, orgId, itemId, input);
      return c.json(
        {
          agent: {
            id: result.agent.id,
            name: result.agent.name,
            handle: result.agent.handle,
            role: result.agent.role,
            instructions: result.agent.instructions,
            model: result.agent.model,
            ownerUserId: result.agent.ownerUserId,
            appearance:
              (result.agent.appearance as {
                color: string;
                eyes: string;
                accessory: string;
                shape?: string;
              } | null) ?? null,
            photo: result.agent.photo ?? null,
            createdAt: result.agent.createdAt.toISOString(),
          },
          skills: result.skills.map(toImportedSkill),
          knowledgeCount: result.knowledgeCount,
          renamedHandle: result.renamedHandle,
          installId: result.installId,
        },
        201,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/operations/{itemId}/install",
      tags,
      security,
      summary: "Install a marketplace operation: its whole team for one project, with routines and a sidebar category",
      request: {
        params: ItemParams,
        body: body(
          z.object({
            project: z.string().trim().min(1).max(OPERATION_PROJECT_MAX),
            startNow: z.boolean().optional(),
            locale: z.string().max(20).optional(),
          }),
        ),
      },
      responses: { 201: json(InstallMarketplaceOperationResponse, "Installed"), ...errors },
    }),
    async (c) => {
      const { orgId, itemId } = c.req.valid("param");
      const input = c.req.valid("json");
      const result = await installMarketplaceOperation(
        { ...marketplaceDeps(), pubsub: deps.adapters.pubsub },
        c.get("user").id,
        orgId,
        itemId,
        input,
      );
      return c.json(result, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/skills/{itemId}/import",
      tags,
      security,
      summary: "Install a marketplace skill and optionally enable it on selected editable agents",
      request: {
        params: ItemParams,
        body: body(
          z.object({
            agentIds: z.array(z.uuid()).max(200).optional(),
            personal: z.boolean().optional(),
            defaultForNewAgents: z.boolean().optional(),
            overwrite: z.boolean().optional(),
            autoUpdate: z.boolean().optional(),
            locale: z.string().max(20).optional(),
          }),
        ),
      },
      responses: { 201: json(ImportMarketplaceSkillResponse, "Imported"), ...errors },
    }),
    async (c) => {
      const { orgId, itemId } = c.req.valid("param");
      const input = c.req.valid("json");
      const result = await importMarketplaceSkill(marketplaceDeps(), c.get("user").id, orgId, itemId, input);
      return c.json(
        {
          skill: toImportedSkill(result.skill),
          assignedAgentIds: result.assignedAgentIds,
          alreadyAssignedAgentIds: result.alreadyAssignedAgentIds,
          created: result.created,
          installId: result.installId,
        },
        201,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/marketplace/publish-preview/bot/{agentId}",
      tags,
      security,
      summary: "Preview the filtered instructions, knowledge, and team skills of a bot before publishing",
      request: { params: AgentParams },
      responses: { 200: json(MarketplaceBotPublishPreview), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const preview = await previewBotPublish(db, c.get("user").id, orgId, agentId);
      return c.json(preview, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/publish/bot",
      tags,
      security,
      summary: "Publish a workspace agent to the marketplace",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            agentId: z.uuid(),
            name: z.string().trim().min(1).max(120).optional(),
            summary: z.string().trim().max(300).optional(),
            description: z.string().trim().max(4000).optional(),
            category: MarketplaceCategory.optional(),
            tags: z.array(z.string().trim().min(1).max(32)).max(10).optional(),
            visibility: z.enum(["org", "public"]).optional(),
            authorName: z.string().trim().max(80).optional(),
          }),
        ),
      },
      responses: { 201: json(MarketplaceListingSummary, "Published"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const listing = await publishBotToMarketplace(db, c.get("user").id, orgId, c.req.valid("json"));
      return c.json(listing, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/publish/skill",
      tags,
      security,
      summary: "Publish a workspace team skill to the marketplace",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            skillId: z.uuid(),
            name: z.string().trim().min(1).max(120).optional(),
            summary: z.string().trim().max(300).optional(),
            description: z.string().trim().max(4000).optional(),
            category: MarketplaceCategory.optional(),
            tags: z.array(z.string().trim().min(1).max(32)).max(10).optional(),
            visibility: z.enum(["org", "public"]).optional(),
            authorName: z.string().trim().max(80).optional(),
          }),
        ),
      },
      responses: { 201: json(MarketplaceListingSummary, "Published"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const listing = await publishSkillToMarketplace(db, c.get("user").id, orgId, c.req.valid("json"));
      return c.json(listing, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/marketplace/listings/{listingId}",
      tags,
      security,
      summary: "Delete a workspace marketplace listing",
      request: { params: ListingParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, listingId } = c.req.valid("param");
      await deleteMarketplaceListing(db, c.get("user").id, orgId, listingId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/listings/{listingId}/feed",
      tags,
      security,
      summary: "Send a workspace listing to every TALOS server, through the Marketplace feed's review",
      description:
        "Its publisher or an agent manager (docs/adr/doug-0151-marketplace-feed.md). The listing goes to the feed's review queue; once a person there approves it, every server that reads the feed offers it, and its later versions follow it there by themselves. 400 `marketplace_feed.off` on a server that reads no feed.",
      request: { params: ListingParams },
      responses: { 200: json(MarketplaceFeedSubmission, "Where the submission stands"), ...errors },
    }),
    async (c) => {
      const { orgId, listingId } = c.req.valid("param");
      const sent = await submitListingToFeed({ db }, feedSource, c.get("user").id, orgId, listingId, new Date(), {
        unlisted: false,
      });
      return c.json({ state: sent.state, version: sent.version, note: sent.note, sentAt: sent.sentAt }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/listings/{listingId}/versions",
      tags,
      security,
      summary: "Publish a new version of an existing marketplace listing and enqueue safe auto-sync",
      request: {
        params: ListingParams,
        body: body(
          z.object({
            agentId: z.uuid().optional(),
            skillId: z.uuid().optional(),
            name: z.string().trim().min(1).max(120).optional(),
            summary: z.string().trim().max(300).optional(),
            description: z.string().trim().max(4000).optional(),
            category: MarketplaceCategory.optional(),
            tags: z.array(z.string().trim().min(1).max(32)).max(10).optional(),
            visibility: z.enum(["org", "public"]).optional(),
            authorName: z.string().trim().max(80).optional(),
          }),
        ),
      },
      responses: { 200: json(MarketplaceListingSummary, "Published new version"), ...errors },
    }),
    async (c) => {
      const { orgId, listingId } = c.req.valid("param");
      const listing = await publishMarketplaceListingVersion(
        db,
        c.get("user").id,
        orgId,
        listingId,
        c.req.valid("json"),
      );
      return c.json(listing, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/agents/{agentId}/sync",
      tags,
      security,
      summary: "Safely sync an installed agent with the latest Marketplace release using 3-way part hashes",
      request: { params: AgentParams },
      responses: { 200: json(MarketplaceAgentSyncResult), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const result = await syncMarketplaceAgent(marketplaceDeps(), c.get("user").id, orgId, agentId);
      return c.json(result, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/skills/{skillId}/sync",
      tags,
      security,
      summary: "Safely sync an installed skill with the latest Marketplace release using 3-way part hashes",
      request: { params: SkillParams },
      responses: { 200: json(MarketplaceSkillSyncResult), ...errors },
    }),
    async (c) => {
      const { orgId, skillId } = c.req.valid("param");
      const result = await syncMarketplaceSkill(marketplaceDeps(), c.get("user").id, orgId, skillId);
      return c.json(result, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/sync",
      tags,
      security,
      summary: "Safely sync all editable Marketplace agents and skills in the organization that have updates",
      request: { params: OrgParams },
      responses: { 200: json(MarketplaceOrgSyncResult), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const result = await syncOrgMarketplaceInstalls(marketplaceDeps(), c.get("user").id, orgId);
      return c.json(result, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/marketplace/agents/{agentId}/auto-update",
      tags,
      security,
      summary: "Enable or disable automatic 3-way Marketplace updates on an installed agent",
      request: { params: AgentParams, body: body(AutoUpdateBody) },
      responses: { 200: json(z.object({ marketplace: MarketplaceOrigin.nullable() })), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const { autoUpdate } = c.req.valid("json");
      const marketplace = await setMarketplaceAgentAutoUpdate(db, c.get("user").id, orgId, agentId, autoUpdate);
      return c.json({ marketplace }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/marketplace/skills/{skillId}/auto-update",
      tags,
      security,
      summary: "Enable or disable automatic 3-way Marketplace updates on an installed skill",
      request: { params: SkillParams, body: body(AutoUpdateBody) },
      responses: { 200: json(z.object({ marketplace: MarketplaceOrigin.nullable() })), ...errors },
    }),
    async (c) => {
      const { orgId, skillId } = c.req.valid("param");
      const { autoUpdate } = c.req.valid("json");
      const marketplace = await setMarketplaceSkillAutoUpdate(db, c.get("user").id, orgId, skillId, autoUpdate);
      return c.json({ marketplace }, 200);
    },
  );

  // A listing's public link (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10).
  // Where the server reads the Marketplace feed, links live on the feed's site, for every server (doug-0151 addendum).
  const shareDeps = { db, feed: feedSource };
  const shareOf = (share: MarketplaceShareResult) => ({
    listingId: share.listingId,
    kind: share.kind,
    shareId: share.shareId,
    url: shareAddress(share, deps.config.PUBLIC_URL, feedSource),
  });

  app.openapi(
    createRoute({
      method: "get",
      path: "/marketplace-share/{shareId}",
      tags,
      summary: "A shared bot or skill, as its public page shows it",
      description:
        "No session: the link is the whole access, though only a signed-in person reads its texts whole (`preview`). 404 for a link that is wrong, revoked, or whose workspace is closed.",
      request: { params: ShareParams },
      responses: { 200: json(SharedMarketplaceItem), ...errors },
    }),
    async (c) => {
      const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
      if (!(await deps.adapters.rateLimiter.consume(`marketplace-share:${ip}`, SHARED_ITEM_PER_IP)).allowed) {
        throw new TooManyError("Too many requests");
      }
      const item = await sharedMarketplaceItem(shareDeps, c.req.valid("param").shareId);
      if (!item) throw new NotFoundError("This link no longer works", "marketplace.share_gone");
      return c.json(await forReader(c.req.raw.headers, item), 200);
    },
  );

  // The public Marketplace (doug-0114 addendum 2026-12-10): what every workspace's Marketplace offers to all.
  // Someone not signed in reads only the start of an item's texts (doug-0114 addendum 2026-12-11).
  const forReader = async <T extends Parameters<typeof previewOf>[0]>(headers: Headers, item: T): Promise<T> =>
    (await sessionUser(deps.auth, headers)) ? item : previewOf(item);

  // The grid is for people signed in (addendum 2026-12-11); an item's page stays open.
  app.use("/marketplace-public", requireSession(deps.auth));

  const publicAllowed = async (headers: Headers) => {
    const ip = requestLimitIp(headers, deps.config.TRUSTED_PROXIES);
    if (!(await deps.adapters.rateLimiter.consume(`marketplace-public:${ip}`, SHARED_ITEM_PER_IP)).allowed) {
      throw new TooManyError("Too many requests");
    }
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/marketplace-public",
      tags,
      summary: "The Marketplace's grid: every bot and skill offered to all",
      description: "Signed in. Built-in items, this server's public listings and the feed's listed items.",
      security,
      request: { query: PublicLocale },
      responses: { 200: json(z.object({ items: z.array(PublicMarketplaceCard) })), ...errors },
    }),
    async (c) => {
      await publicAllowed(c.req.raw.headers);
      return c.json(await publicMarketplaceCatalog(db, c.req.valid("query").locale), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/marketplace-public/{itemId}",
      tags,
      summary: "One public Marketplace item, as its page shows it",
      description:
        "No session, though only a signed-in person reads its texts whole (`preview`). 404 for an id no public item has.",
      request: { params: z.object({ itemId: z.string().regex(PUBLIC_ITEM_ID) }), query: PublicLocale },
      responses: { 200: json(PublicMarketplaceItem), ...errors },
    }),
    async (c) => {
      await publicAllowed(c.req.raw.headers);
      const item = await publicMarketplaceItem(db, c.req.valid("param").itemId, c.req.valid("query").locale);
      if (!item) throw new NotFoundError("This item isn't in the Marketplace", "marketplace.item_gone");
      return c.json(await forReader(c.req.raw.headers, item), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/marketplace-share/{shareId}/report",
      tags,
      summary: "Report what a shared link shows",
      description:
        "No session. A link on the Marketplace feed's site goes to its operator, who can take it down; one of this server's own goes to its workspace's audit log.",
      request: { params: ShareParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
      if (!(await deps.adapters.rateLimiter.consume(`marketplace-share-report:${ip}`, SHARE_REPORTS_PER_IP)).allowed) {
        throw new TooManyError("Too many requests");
      }
      if (!(await reportSharedItem(shareDeps, c.req.valid("param").shareId))) {
        throw new NotFoundError("This link no longer works", "marketplace.share_gone");
      }
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/listings/{listingId}/share",
      tags,
      security,
      summary: "Give a workspace listing its public link, or return the one it has",
      description:
        "Its publisher or an agent manager. Anyone with the link sees the listing and can add it to a workspace of theirs.",
      request: { params: ListingParams },
      responses: { 200: json(MarketplaceShare), ...errors },
    }),
    async (c) => {
      const { orgId, listingId } = c.req.valid("param");
      return c.json(shareOf(await shareMarketplaceListing(shareDeps, c.get("user").id, orgId, listingId)), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/marketplace/listings/{listingId}/share",
      tags,
      security,
      summary: "End a listing's public link",
      request: { params: ListingParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, listingId } = c.req.valid("param");
      await unshareMarketplaceListing(shareDeps, c.get("user").id, orgId, listingId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/share",
      tags,
      security,
      summary: "Share a bot or a skill by link, publishing it inside the workspace first when needed",
      description:
        "The newest listing of it the person may change gets the link, published again first when the bot or skill changed since; with none, it is published with `org` visibility. Publishing's checks hold.",
      request: {
        params: OrgParams,
        body: body(z.union([z.object({ agentId: z.uuid() }), z.object({ skillId: z.uuid() })])),
      },
      responses: { 200: json(MarketplaceShare), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(
        shareOf(await shareMarketplaceSource(shareDeps, c.get("user").id, orgId, c.req.valid("json"))),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/shared/{shareId}/import",
      tags,
      security,
      summary: "Add a shared bot or skill to this workspace",
      description:
        "The Marketplace's own import, reaching the listing through its link. A skill goes to the agents named.",
      request: {
        params: OrgParams.extend({ shareId: z.string().regex(SHARE_ID_PATTERN) }),
        body: body(
          z.object({
            handle: z.string().trim().min(1).max(40).optional(),
            agentIds: z.array(z.uuid()).max(200).optional(),
            locale: z.string().max(20).optional(),
          }),
        ),
      },
      responses: {
        201: json(
          z
            .object({
              kind: z.enum(["bot", "skill"]),
              agentId: z.uuid().nullable(),
              skillId: z.uuid().nullable(),
              renamedHandle: z.boolean(),
            })
            .openapi("ImportSharedMarketplaceItemResponse"),
          "Added",
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, shareId } = c.req.valid("param");
      const added = await importSharedMarketplaceItem(
        marketplaceDeps(),
        c.get("user").id,
        orgId,
        shareId,
        c.req.valid("json"),
        feedSource,
      );
      return c.json(
        added.kind === "bot"
          ? {
              kind: "bot" as const,
              agentId: added.result.agent.id,
              skillId: null,
              renamedHandle: added.result.renamedHandle,
            }
          : { kind: "skill" as const, agentId: null, skillId: added.result.skill.id, renamedHandle: false },
        201,
      );
    },
  );

  return app;
}
