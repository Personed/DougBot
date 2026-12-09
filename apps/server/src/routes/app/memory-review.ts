import {
  applyMemoryCleanup,
  latestMemoryCleanupProposal,
  proposeMemoryCleanup,
  revertMemoryCleanup,
} from "@dougbot/engine/context/memory-cleanup";
import {
  dismissSkillSuggestion,
  getMemoryReviewSettings,
  saveSkillSuggestion,
  setMemoryReviewSettings,
} from "@dougbot/engine/context/memory-review";
import { MisconfiguredError } from "@dougbot/engine/errors";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Knowledge"];

const MemoryReviewInterval = z.union([z.literal(0), z.literal(10), z.literal(20), z.literal(40)]);
const SkillLearningMode = z.enum(["automatic", "ask", "off"]);

const MemoryReviewView = z
  .object({
    interval: MemoryReviewInterval.openapi({
      description: "Turns between background memory reviews per conversation (`0` means off).",
    }),
    skillLearning: SkillLearningMode.openapi({
      description: "How reusable how-tos become skills (`automatic`, `ask`, or `off`).",
    }),
    canEdit: z.boolean().openapi({ description: "Whether the caller may change these settings." }),
  })
  .openapi("MemoryReviewSettings");

const SkillSuggestionSaved = z
  .object({
    alreadySaved: z.boolean(),
    action: z.enum(["created", "updated"]),
    skillId: z.uuid(),
    slug: z.string(),
    name: z.string(),
    revision: z.number().int(),
  })
  .openapi("SkillSuggestionSaveResult");

const CleanupProposal = z
  .object({
    id: z.uuid(),
    orgId: z.uuid(),
    agentId: z.uuid(),
    status: z.enum(["proposed", "applied", "reverted", "dismissed"]),
    plan: z.record(z.string(), z.unknown()),
    snapshot: z.record(z.string(), z.unknown()).nullable(),
    decidedBy: z.string().nullable(),
    createdAt: z.string(),
    appliedAt: z.string().nullable(),
    revertedAt: z.string().nullable(),
  })
  .openapi("MemoryCleanupProposal");

function serializeProposal(row: Awaited<ReturnType<typeof proposeMemoryCleanup>>) {
  return {
    id: row.id,
    orgId: row.orgId,
    agentId: row.agentId,
    status: row.status,
    plan: row.plan as unknown as Record<string, unknown>,
    snapshot: (row.snapshot as unknown as Record<string, unknown> | null) ?? null,
    decidedBy: row.decidedBy,
    createdAt: row.createdAt.toISOString(),
    appliedAt: row.appliedAt ? row.appliedAt.toISOString() : null,
    revertedAt: row.revertedAt ? row.revertedAt.toISOString() : null,
  };
}

/**
 * Memory reviewer settings and Ask-first skill suggestion actions (docs/adr/doug-0096-memory-reviewer.md).
 */
export function memoryReviewRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/memory-review",
      tags,
      security,
      summary: "Workspace memory reviewer and skill learning settings",
      description: "Needs `configure`.",
      request: { params: OrgParams },
      responses: { 200: json(MemoryReviewView), ...errors },
    }),
    async (c) => c.json(await getMemoryReviewSettings(deps.db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/memory-review",
      tags,
      security,
      summary: "Update memory review interval and skill learning mode",
      description: "Owners and administrators (`administrator`). Recorded in the audit log.",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            interval: MemoryReviewInterval.optional(),
            skillLearning: SkillLearningMode.optional(),
          }),
        ),
      },
      responses: { 200: json(MemoryReviewView), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await setMemoryReviewSettings(deps.db, c.get("user").id, orgId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/skill-suggestions/{messageId}/save",
      tags,
      security,
      summary: "Save an Ask-first skill suggestion from the background memory reviewer",
      description:
        "Requires edit rights on the agent. Idempotent: runs the tool-less skill writer without starting a full agent turn.",
      request: {
        params: OrgParams.extend({ agentId: z.uuid(), messageId: z.uuid() }),
        body: body(z.object({})),
      },
      responses: { 200: json(SkillSuggestionSaved), ...errors },
    }),
    async (c) => {
      if (!deps.extras?.context) {
        throw new MisconfiguredError("Model gateway is not configured on this server", "gateway.unconfigured");
      }
      const { orgId, agentId, messageId } = c.req.valid("param");
      return c.json(await saveSkillSuggestion(deps.extras.context, c.get("user").id, orgId, agentId, messageId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/skill-suggestions/{messageId}/dismiss",
      tags,
      security,
      summary: "Dismiss a pending Ask-first skill suggestion",
      description: "Requires edit rights on the agent.",
      request: {
        params: OrgParams.extend({ agentId: z.uuid(), messageId: z.uuid() }),
        body: body(z.object({})),
      },
      responses: { 200: json(z.object({ dismissed: z.literal(true) })), ...errors },
    }),
    async (c) => {
      const { orgId, agentId, messageId } = c.req.valid("param");
      return c.json(await dismissSkillSuggestion(deps.db, c.get("user").id, orgId, agentId, messageId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/agents/{agentId}/memory-cleanup/propose",
      tags,
      security,
      summary: "Propose a one-time reversible memory cleanup for an agent (read-only until applied)",
      description: "Owners and administrators (`administrator`). Mutates nothing in `context_items` or `agents`.",
      request: {
        params: OrgParams.extend({ agentId: z.uuid() }),
        body: body(z.object({})),
      },
      responses: { 200: json(CleanupProposal), ...errors },
    }),
    async (c) => {
      if (!deps.extras?.context) {
        throw new MisconfiguredError("Model gateway is not configured on this server", "gateway.unconfigured");
      }
      const { orgId, agentId } = c.req.valid("param");
      const row = await proposeMemoryCleanup(deps.extras.context, c.get("user").id, orgId, agentId);
      return c.json(serializeProposal(row), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/memory-cleanup/latest",
      tags,
      security,
      summary: "Read the latest one-time memory cleanup proposal for an agent",
      description: "Owners and administrators (`administrator`).",
      request: { params: OrgParams.extend({ agentId: z.uuid() }) },
      responses: { 200: json(z.object({ proposal: CleanupProposal.nullable() })), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const row = await latestMemoryCleanupProposal(deps.db, c.get("user").id, orgId, agentId);
      return c.json({ proposal: row ? serializeProposal(row) : null }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/memory-cleanup/{proposalId}/apply",
      tags,
      security,
      summary: "Apply a proposed memory cleanup (stores snapshot for byte-for-byte revert)",
      description: "Owners and administrators (`administrator`).",
      request: {
        params: OrgParams.extend({ proposalId: z.uuid() }),
        body: body(z.object({})),
      },
      responses: { 200: json(CleanupProposal), ...errors },
    }),
    async (c) => {
      const { orgId, proposalId } = c.req.valid("param");
      const row = await applyMemoryCleanup(deps.db, c.get("user").id, orgId, proposalId);
      return c.json(serializeProposal(row), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/memory-cleanup/{proposalId}/revert",
      tags,
      security,
      summary: "Revert an applied memory cleanup byte-for-byte from its snapshot",
      description: "Owners and administrators (`administrator`).",
      request: {
        params: OrgParams.extend({ proposalId: z.uuid() }),
        body: body(z.object({})),
      },
      responses: { 200: json(CleanupProposal), ...errors },
    }),
    async (c) => {
      const { orgId, proposalId } = c.req.valid("param");
      const row = await revertMemoryCleanup(deps.db, c.get("user").id, orgId, proposalId);
      return c.json(serializeProposal(row), 200);
    },
  );

  return app;
}
