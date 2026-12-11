import type { PubSub } from "@talos/adapters";
import type { Database } from "@talos/db";
import { runPerson } from "../authority";
import { ValidationError } from "../errors";
import { can, getMembership } from "../organizations";
import { rightHandId } from "../right-hand";
import type { ToolDefinition, ToolSource } from "../tools/types";
import { BRAND_TONES, brandMissing, saveBrand } from "./brand";

/**
 * The brand asked for in the conversation (docs/adr/doug-0042-onboarding-curto.md, which takes the brand out of the
 * onboarding): the workspace's Doug writes what the person told it with `save_brand`, the same `saveBrand` the old
 * step called, as that person (who manages the agents, as `PUT …/brand` asks). Listed only to the Doug, in a run a
 * person started, while the team has no brand yet (`brandMissing`). Once saved it goes: the brand is then the
 * workspace skill "Marca <empresa>", changed where skills are.
 */
export function createBrandToolSource(deps: { pubsub?: PubSub } = {}): ToolSource {
  return {
    name: "brand",
    async tools(ctx) {
      if (!ctx.runId || ctx.background) return [];
      if ((await rightHandId(ctx.db, ctx.orgId)) !== ctx.agentId) return [];
      const person = await runPerson(ctx.db, ctx.orgId, ctx.runId).catch(() => null);
      if (!person || !(await mayWriteBrand(ctx.db, ctx.orgId, person))) return [];
      if (!(await brandMissing(ctx.db, ctx.orgId))) return [];
      return [saveBrandTool(deps)];
    },
  };
}

async function mayWriteBrand(db: Database, orgId: string, userId: string) {
  return can(await getMembership(db, userId, orgId).catch(() => null), "manage_agents");
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** What the person said, as `saveBrand` takes it: the company's name and a tone are required, the rest optional. */
export function brandToolInput(input: Record<string, unknown>) {
  const tones = Array.isArray(input.tones) ? input.tones.map(str).filter(Boolean) : [];
  return {
    company: str(input.company),
    tones,
    tone: str(input.tone) || null,
    site: str(input.site) || null,
    instagram: str(input.instagram) || null,
    audience: str(input.audience) || null,
  };
}

function saveBrandTool(deps: { pubsub?: PubSub }): ToolDefinition {
  return {
    name: "save_brand",
    description:
      "Save the workspace's brand, which the team's agents read before any piece (a post, a caption, a script, a video). Only when a piece the person asked for needs it, ask them in the conversation first, one short question at a time and in plain words: the company's name and how it talks (its tone of voice) are all it needs; the site, the Instagram profile and who it sells to only if they have them. Then call this once with what they said, in their words. Never invent an answer they didn't give.",
    scope: "",
    inputSchema: {
      type: "object",
      required: ["company"],
      properties: {
        company: { type: "string", description: "The company's name, as the person says it." },
        tones: {
          type: "array",
          items: { type: "string", enum: [...BRAND_TONES] },
          description: "The tones that match what the person said, from this list. Give these, `tone`, or both.",
        },
        tone: { type: "string", description: "The tone of voice in the person's own words." },
        site: { type: "string", description: "The company's site, if they have one." },
        instagram: { type: "string", description: "The Instagram profile (@name), if they have one." },
        audience: { type: "string", description: "Who the company sells to, in their words." },
      },
      additionalProperties: false,
    },
    describe(input) {
      return { title: `Save the brand of ${str(input.company) || "the company"}`, detail: str(input.tone) };
    },
    async execute(input, ctx) {
      const person = await runPerson(ctx.db, ctx.orgId, ctx.runId).catch(() => null);
      if (!person || !(await mayWriteBrand(ctx.db, ctx.orgId, person)))
        return { content: "Only someone who manages the agents can save the brand.", isError: true };
      try {
        const saved = await saveBrand({ db: ctx.db, pubsub: deps.pubsub }, person, ctx.orgId, brandToolInput(input));
        return {
          content: `Saved the brand "${saved.brand.company}": the team's agents read it from now on. Tell the person in a line, in their language.`,
        };
      } catch (error) {
        // What is missing or malformed goes back to the model, to ask the person again.
        if (error instanceof ValidationError) return { content: error.message, isError: true };
        throw error;
      }
    },
  };
}
