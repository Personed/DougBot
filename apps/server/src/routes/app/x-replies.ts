import { getXReplies, setUpXReplies, turnOffXReplies } from "@dougbot/engine/x-replies";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Agents"];

const View = z
  .object({
    agent: z
      .object({ id: z.string(), name: z.string(), handle: z.string() })
      .nullable()
      .openapi({ description: "The workspace's X agent; null when replies on X aren't set up." }),
    handles: z.array(z.string()).openapi({ description: "DougBot's accounts on X that a reply mentions, without @." }),
    canSetUp: z.boolean().openapi({ description: "Whether you may set it up or turn it off (`create_agents`)." }),
  })
  .openapi("XReplies");

/**
 * Replies on X that call DougBot (docs/adr/doug-0148-x-replies.md): the workspace's X agent, which answers in the side
 * panel when a person replies to a post on X mentioning DougBot's account. The Chrome extension reads this to know
 * where to send such a reply, then posts it through the usual DM and message routes.
 */
export function xRepliesRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/x-replies",
      tags,
      security,
      summary: "Whether this workspace answers replies on X, and with which agent",
      description: "Any member.",
      request: { params: OrgParams },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => c.json(await getXReplies(deps.db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/x-replies",
      tags,
      security,
      summary: "Set up replies on X",
      description:
        "Makes the X agent (or keeps the one the workspace has) and answers replies on X with it. Needs `create_agents`. Recorded in the audit log.",
      request: { params: OrgParams },
      responses: { 200: json(View), ...errors },
    }),
    async (c) =>
      c.json(
        await setUpXReplies(deps.db, c.get("user").id, c.req.valid("param").orgId, { pubsub: deps.adapters.pubsub }),
        200,
      ),
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/x-replies",
      tags,
      security,
      summary: "Turn replies on X off",
      description:
        "The extension stops sending replies here; the agent and its conversations stay. Needs `create_agents`.",
      request: { params: OrgParams },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => c.json(await turnOffXReplies(deps.db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  return app;
}
