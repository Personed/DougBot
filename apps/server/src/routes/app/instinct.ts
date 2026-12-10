import { getInstinctMode, setInstinctMode } from "@dougbot/engine/instinct";
import { PURCHASE_LIMIT_MAX_CENTS } from "@dougbot/engine/purchases";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Agents"];

const View = z
  .object({
    on: z.boolean().openapi({ description: "Whether the workspace is in instinct mode (on by default)." }),
    purchaseLimitCents: z.number().int().nullable().openapi({
      description:
        "The owner's purchase rule: the most one purchase an agent makes without a card may cost, in cents, for an item a person already approved at a price no higher. Null: every purchase asks.",
    }),
    canEdit: z.boolean().openapi({ description: "Whether you may change it: owners and administrators." }),
  })
  .openapi("InstinctMode");

/**
 * Instinct mode (docs/adr/doug-0080-instinct-mode.md): the workspace's agents settle what can be undone themselves, a
 * reply that only asks leave goes back to work, and an unanswered question gets one check-in in the day.
 */
export function instinctRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/instinct",
      tags,
      security,
      summary: "Whether this workspace is in instinct mode",
      description: "Needs `configure`.",
      request: { params: OrgParams },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => c.json(await getInstinctMode(deps.db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/instinct",
      tags,
      security,
      summary: "Turn instinct mode on or off",
      description:
        "Owners and administrators (`administrator`). Takes effect on each agent's next run, with no restart. Approval cards are never lifted by it, but for the owner's purchase rule (`purchaseLimitCents`). Recorded in the audit log.",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            on: z.boolean().optional(),
            purchaseLimitCents: z.number().int().min(0).max(PURCHASE_LIMIT_MAX_CENTS).nullable().optional(),
          }),
        ),
      },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await setInstinctMode(deps.db, c.get("user").id, orgId, c.req.valid("json")), 200);
    },
  );

  return app;
}
