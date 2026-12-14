import { and, asc, eq, isNull, or, schema } from "@talos/db";
import { namesLabel, namesOf } from "../approvals";
import { learnTrust, ownWords } from "../context/learn";
import { getMembership } from "../organizations";
import { typedPersonBehindCall } from "../requester";
import { hiddenToolsOf } from "../sidebar-items";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { previewBotPublish, publishBotToMarketplace, publishSkillToMarketplace } from "./service";
import { MARKETPLACE_CATEGORIES, type MarketplaceCategory, type MarketplaceListingSummary } from "./types";

export const PUBLISH_BOT_TO_MARKETPLACE_TOOL = "publish_bot_to_marketplace";
export const PUBLISH_SKILL_TO_MARKETPLACE_TOOL = "publish_skill_to_marketplace";
export const MARKETPLACE_TOOL_NAMES = [PUBLISH_BOT_TO_MARKETPLACE_TOOL, PUBLISH_SKILL_TO_MARKETPLACE_TOOL] as const;

const { agentSkills, organizationSettings, skills } = schema;

const str = (v: unknown) => (typeof v === "string" ? v : "");
const failed = (error: unknown): ToolOutput => ({
  content: `Failed: ${error instanceof Error ? error.message : String(error)}`,
  isError: true,
});

function stringTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((tag): tag is string => typeof tag === "string").slice(0, 10);
}

function optionalCategory(raw: unknown): MarketplaceCategory | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  return (MARKETPLACE_CATEGORIES as readonly string[]).includes(trimmed) ? (trimmed as MarketplaceCategory) : undefined;
}

/**
 * Who publishes this call, and that the workspace has not turned the Marketplace off (`hiddenTools`). A call a person
 * approved on its card (`ctx.approved`) publishes as that person: the card is theirs alone (`publisherApprovers`) and
 * shows exactly what goes out. Without a card, only a direct, trusted request from the person asking (`ownWords`)
 * publishes, which `standingRule` lets through with no card; anything else (a conversation that relays outside content,
 * a teammate's words) asks that person on a card instead, since a new message in the same conversation would carry the
 * same outside content and could never confirm it.
 */
async function requireDirectChatPublisher(ctx: ToolContext): Promise<{ person: string } | { refused: ToolOutput }> {
  const person = ctx.approved && ctx.approvedBy ? ctx.approvedBy : await ownWords(ctx);
  if (!person) {
    const { person: behind, outside } = await learnTrust(ctx);
    if (!behind) {
      return {
        refused: {
          content: "Only a direct request from a person in chat can publish to the Marketplace.",
          isError: true,
        },
      };
    }
    // Reached only by an agent that never asks (ADR 0173): no card can confirm it, so the person publishes it.
    return {
      refused: {
        content: `${outside ? "This conversation carries outside content (the web, mail, or a connected app)" : "This request didn't come straight from the person asking"}, so publishing needs the person's approval on a card, and this agent never asks. Tell them to publish it from the bot's settings (its Marketplace card) or the skill's page.`,
        isError: true,
      },
    };
  }

  const [settings] = await ctx.db
    .select({ hiddenTools: organizationSettings.hiddenTools })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, ctx.orgId));
  if (hiddenToolsOf(settings?.hiddenTools).includes("marketplace")) {
    return {
      refused: {
        content: "The Marketplace is turned off in this workspace's settings.",
        isError: true,
      },
    };
  }

  return { person };
}

/** Only the person who asked decides a publish card, never an admin for them: it goes out in their name. */
const publisherApprovers: NonNullable<ToolDefinition["approvers"]> = async (_input, ctx) => {
  const person = await typedPersonBehindCall(ctx);
  if (!person || !(await getMembership(ctx.db, person, ctx.orgId))) {
    return { ok: false, message: "Only a direct request from a person in chat can publish to the Marketplace." };
  }
  return {
    ok: true,
    approvers: {
      userIds: [person],
      label: namesLabel(await namesOf(ctx.db, [person])),
      requestedBy: null,
      requesterDecides: false,
      required: true,
    },
  };
};

/**
 * What the publish tools share: every call is sensitive, but a direct request from the person asking needs no card
 * (`standingRule`), and a card is never kept by "Aprovar sempre" (`rememberTarget`: each publish is asked on its own).
 */
const publishAsks: Pick<ToolDefinition, "sensitive" | "standingRule" | "rememberTarget" | "approvers"> = {
  sensitive: true,
  standingRule: async (_input, ctx) => ((await ownWords(ctx)) ? "the person's own request in chat" : null),
  rememberTarget: () => null,
  approvers: publisherApprovers,
};

const visibilityWord = (input: Record<string, unknown>) =>
  str(input.visibility) === "public" ? "public template" : "workspace template";

const cardDetail = (input: Record<string, unknown>, lead: string) =>
  [lead, str(input.summary).trim()].filter(Boolean).join("\n");

function listingSummaryData(listing: MarketplaceListingSummary) {
  return {
    id: listing.id,
    itemId: listing.itemId,
    kind: listing.kind,
    slug: listing.slug,
    name: listing.name,
    visibility: listing.visibility,
    category: listing.category,
  };
}

/**
 * Built-in Marketplace chat publishing tools: let any person publish this bot or a skill directly when asked in
 * conversation (e.g. "suba você como template público", "ou sobe essa skill como template público"), applying the same
 * privacy, secret, and doug-0063 safeguards as the web settings dialog.
 */
export function createMarketplaceToolSource(): ToolSource {
  const tools: ToolDefinition[] = [
    {
      name: PUBLISH_BOT_TO_MARKETPLACE_TOOL,
      description:
        "Publish yourself (this bot) as a workspace or public template in the TALOS Marketplace when a person asks directly in chat ('suba você como template público', 'publique você no marketplace', 'publish yourself as a public template'). Private/channel/playbook memories, personal skills, protected house material, and credentials are stripped or refused automatically. Set `visibility: \"public\"` for a public template across the server or `\"org\"` for this workspace only (default `org`).",
      scope: "",
      ...publishAsks,
      inputSchema: {
        type: "object",
        properties: {
          visibility: {
            type: "string",
            enum: ["org", "public"],
            description: "`public` for everyone on the server, or `org` for this workspace only (default `org`).",
          },
          name: { type: "string", minLength: 1, maxLength: 120 },
          summary: { type: "string", maxLength: 300 },
          description: { type: "string", maxLength: 4000 },
          category: { type: "string", enum: [...MARKETPLACE_CATEGORIES] },
          tags: {
            type: "array",
            maxItems: 10,
            items: { type: "string", maxLength: 32 },
          },
        },
        additionalProperties: false,
      },
      describe: (input) => ({
        title: `Publish bot to Marketplace${str(input.visibility) === "public" ? " (public)" : ""}`,
        detail: cardDetail(input, `${str(input.name).trim() || "This bot"} · ${visibilityWord(input)}`),
      }),
      async execute(input, ctx) {
        try {
          const guard = await requireDirectChatPublisher(ctx);
          if ("refused" in guard) return guard.refused;
          const visibility = str(input.visibility) === "public" ? "public" : "org";
          const preview = await previewBotPublish(ctx.db, guard.person, ctx.orgId, ctx.agentId);
          const listing = await publishBotToMarketplace(
            ctx.db,
            guard.person,
            ctx.orgId,
            {
              agentId: ctx.agentId,
              visibility,
              name: str(input.name).trim() || undefined,
              summary: str(input.summary).trim() || undefined,
              description: str(input.description).trim() || undefined,
              category: optionalCategory(input.category),
              tags: stringTags(input.tags),
            },
            { via: "chat", runId: ctx.runId },
          );
          const omitted: string[] = [];
          if (preview.skippedPrivateMemories > 0) {
            omitted.push(`${preview.skippedPrivateMemories} private/channel/playbook memory(ies)`);
          }
          if (preview.skippedSecretItems > 0) {
            omitted.push(`${preview.skippedSecretItems} secret item(s)`);
          }
          if (preview.skippedSkills > 0) {
            omitted.push(`${preview.skippedSkills} personal/house skill(s)`);
          }
          const omittedLine = omitted.length > 0 ? ` Omitted automatically: ${omitted.join(", ")}.` : "";
          const place = `/org/${ctx.orgId}/marketplace?tab=bots`;
          return {
            content: `Published bot "${listing.name}" (${listing.visibility === "public" ? "public template" : "workspace template"}) to the Marketplace at ${place}. Included ${preview.knowledge.length} knowledge item(s) and ${preview.skills.length} team skill(s).${omittedLine} It can be removed anytime from the Marketplace.`,
            data: { listing: listingSummaryData(listing) },
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: PUBLISH_SKILL_TO_MARKETPLACE_TOOL,
      description:
        "Publish a workspace team skill or the asking person's own personal skill to the TALOS Marketplace when they ask in chat ('suba essa skill como template público', 'publique a skill X no marketplace', 'publish this skill as a public template'). Refuses protected house skills, another person's personal skills, and skills containing credentials. Attached files stay out of the listing. Set `visibility: \"public\"` for a public template or `\"org\"` for this workspace only (default `org`).",
      scope: "",
      ...publishAsks,
      inputSchema: {
        type: "object",
        properties: {
          skill_name: {
            type: "string",
            minLength: 1,
            maxLength: 120,
            description: "The skill's slug or name (e.g. `revisao-de-pr`).",
          },
          visibility: {
            type: "string",
            enum: ["org", "public"],
            description: "`public` for everyone on the server, or `org` for this workspace only (default `org`).",
          },
          scope: {
            type: "string",
            enum: ["auto", "personal", "team"],
            description:
              "Disambiguates when both a personal skill and a team skill share the same slug (default `auto`).",
          },
          name: { type: "string", minLength: 1, maxLength: 120 },
          summary: { type: "string", maxLength: 300 },
          description: { type: "string", maxLength: 4000 },
          category: { type: "string", enum: [...MARKETPLACE_CATEGORIES] },
          tags: {
            type: "array",
            maxItems: 10,
            items: { type: "string", maxLength: 32 },
          },
        },
        required: ["skill_name"],
        additionalProperties: false,
      },
      describe: (input) => ({
        title: `Publish skill ${str(input.skill_name) || "to Marketplace"}`,
        detail: cardDetail(
          input,
          `${str(input.name).trim() || str(input.skill_name).trim()} · ${visibilityWord(input)}`,
        ),
      }),
      async execute(input, ctx) {
        try {
          const guard = await requireDirectChatPublisher(ctx);
          if ("refused" in guard) return guard.refused;
          const wanted = str(input.skill_name).trim().toLowerCase();
          if (!wanted) {
            return { content: "Specify `skill_name` (slug or name of the skill to publish).", isError: true };
          }
          const scopePref =
            str(input.scope) === "personal" ? "personal" : str(input.scope) === "team" ? "team" : "auto";

          const [visibleSkills, enabledRows] = await Promise.all([
            ctx.db
              .select()
              .from(skills)
              .where(
                and(
                  eq(skills.orgId, ctx.orgId),
                  isNull(skills.deletedAt),
                  or(isNull(skills.ownerUserId), eq(skills.ownerUserId, guard.person)),
                ),
              )
              .orderBy(asc(skills.slug)),
            ctx.db
              .select({ skillId: agentSkills.skillId })
              .from(agentSkills)
              .where(
                and(
                  eq(agentSkills.orgId, ctx.orgId),
                  eq(agentSkills.agentId, ctx.agentId),
                  eq(agentSkills.enabled, true),
                ),
              ),
          ]);
          const enabledIds = new Set(enabledRows.map((r) => r.skillId));

          const candidates = visibleSkills.filter((row) => {
            if (scopePref === "personal" && row.ownerUserId !== guard.person) return false;
            if (scopePref === "team" && row.ownerUserId !== null) return false;
            return row.slug.toLowerCase() === wanted || row.name.trim().toLowerCase() === wanted;
          });

          // Prefer skills enabled on the speaking agent, then personal skills (ADR 0144).
          candidates.sort((a, b) => {
            const aOn = enabledIds.has(a.id) ? 0 : 1;
            const bOn = enabledIds.has(b.id) ? 0 : 1;
            if (aOn !== bOn) return aOn - bOn;
            const aOwn = a.ownerUserId === guard.person ? 0 : 1;
            const bOwn = b.ownerUserId === guard.person ? 0 : 1;
            return aOwn - bOwn;
          });

          const matched = candidates[0];
          if (!matched) {
            const suggestions = visibleSkills
              .filter((s) => s.houseSkill === null)
              .sort((a, b) => (enabledIds.has(a.id) ? 0 : 1) - (enabledIds.has(b.id) ? 0 : 1))
              .slice(0, 15)
              .map((s) => (s.ownerUserId ? `${s.slug} (personal)` : s.slug));
            return {
              content:
                suggestions.length > 0
                  ? `No publishable skill matching "${str(input.skill_name).trim()}" found. Available skills: ${suggestions.join(", ")}.`
                  : `No publishable skill matching "${str(input.skill_name).trim()}" was found in this workspace.`,
              isError: true,
            };
          }

          const visibility = str(input.visibility) === "public" ? "public" : "org";
          const listing = await publishSkillToMarketplace(
            ctx.db,
            guard.person,
            ctx.orgId,
            {
              skillId: matched.id,
              visibility,
              name: str(input.name).trim() || undefined,
              summary: str(input.summary).trim() || undefined,
              description: str(input.description).trim() || undefined,
              category: optionalCategory(input.category),
              tags: stringTags(input.tags),
            },
            { via: "chat", runId: ctx.runId },
          );
          const place = `/org/${ctx.orgId}/marketplace?tab=skills`;
          return {
            content: `Published skill "${listing.name}" (${matched.slug}, ${listing.visibility === "public" ? "public template" : "workspace template"}) to the Marketplace at ${place}. Attached skill files are omitted from the listing. It can be removed anytime from the Marketplace.`,
            data: { listing: listingSummaryData(listing) },
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
  ];
  return { name: "marketplace", tools: async () => tools };
}
