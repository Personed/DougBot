import { getChannelLeadMode, ORG_CHANNEL_LEAD_MODES, setChannelLeadMode } from "@dougbot/engine/channel-lead";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Channels"];

const View = z
  .object({
    mode: z.enum(ORG_CHANNEL_LEAD_MODES).openapi({
      description:
        "Workspace channel lead rollout mode (docs/adr/doug-0097-channel-lead-and-context.md): off, explicit, or doug_default.",
    }),
    canEdit: z.boolean().openapi({ description: "Whether you may change it." }),
  })
  .openapi("ChannelLeadMode");

/**
 * Workspace channel lead rollout setting (docs/adr/doug-0097-channel-lead-and-context.md §2).
 * Defaults to `off` everywhere so no workspace changes behavior until explicitly enabled.
 */
export function channelLeadRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channel-lead",
      tags,
      security,
      summary: "Workspace channel lead mode",
      description: "Needs `configure` or `manage_channels`.",
      request: { params: OrgParams },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => c.json(await getChannelLeadMode(deps.db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/channel-lead",
      tags,
      security,
      summary: "Change workspace channel lead mode",
      description:
        "Requires `configure` or `manage_channels`. Takes effect on the next message. Recorded in the audit log.",
      request: {
        params: OrgParams,
        body: body(z.object({ mode: z.enum(ORG_CHANNEL_LEAD_MODES) })),
      },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await setChannelLeadMode(deps.db, c.get("user").id, orgId, c.req.valid("json").mode), 200);
    },
  );

  return app;
}
