import {
  COMMON_INSTRUCTIONS_MAX,
  getCommonInstructions,
  setCommonInstructions,
} from "@dougbot/engine/common-instructions";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Agents"];

const View = z
  .object({
    instructions: z.string().openapi({
      description:
        "Standing instructions shared across every agent in the workspace (unless `skipCommonInstructions` is set).",
    }),
    canEdit: z.boolean().openapi({
      description: "Whether the current person can edit common instructions (`configure` or `manage_agents`).",
    }),
  })
  .openapi("CommonInstructions");

/**
 * Workspace-wide standing instructions for all agents (docs/adr/doug-0086-common-agent-instructions.md).
 */
export function commonInstructionsRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/common-instructions",
      tags,
      security,
      summary: "Workspace-wide common instructions inherited by all agents",
      request: { params: OrgParams },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => c.json(await getCommonInstructions(deps.db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/common-instructions",
      tags,
      security,
      summary: "Update workspace-wide common instructions",
      description:
        "Requires `configure` or `manage_agents`. Applies to the next run of every agent that does not opt out (`skipCommonInstructions`). Recorded in the audit log.",
      request: {
        params: OrgParams,
        body: body(z.object({ instructions: z.string().max(COMMON_INSTRUCTIONS_MAX) })),
      },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { instructions } = c.req.valid("json");
      return c.json(await setCommonInstructions(deps.db, c.get("user").id, orgId, instructions), 200);
    },
  );

  return app;
}
