import { houseAiView, setHouseAi } from "@dougbot/engine/house-ai";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["House AI"];

const View = z
  .object({
    available: z.boolean().openapi({ description: "Whether this server has the house AI (its key and the wallet)." }),
    on: z.boolean().openapi({ description: "Whether the workspace turned it on." }),
    monthlyCredits: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "The most credits it may spend in a month here; null: no limit but the wallet." }),
    spentThisMonth: z.number().int().openapi({ description: "Credits it took here this month." }),
    balance: z
      .number()
      .nullable()
      .openapi({ description: "The wallet's credits now; null when the wallet didn't answer or there is none." }),
    state: z.enum(["unconfigured", "off", "limit", "empty", "ready"]).openapi({
      description:
        "Whether it may answer now: `unconfigured` (no house AI on this server), `off`, `limit` (the month's limit reached), `empty` (no credits), `ready`.",
    }),
    editable: z.boolean().openapi({ description: "Whether the person may change it (`configure`)." }),
  })
  .openapi("HouseAi");

/**
 * The house AI (docs/adr/doug-0047-house-ai.md): DeepSeek on this server's key, the last stand-in of the Doug and the
 * WhatsApp agent when every AI of the workspace fails, paid in the Mídia credits by the token.
 */
export function houseAiRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const house = () => deps.extras?.house ?? null;

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/house-ai",
      tags,
      security,
      summary: "Whether the house AI stands in here, its limit and what it spent this month",
      request: { params: OrgParams },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => c.json(await houseAiView(deps.db, house(), c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/house-ai",
      tags,
      security,
      summary: "Turn the house AI on or off here, or set its monthly limit",
      description:
        "Needs `configure`. Turning it on where the server has none is 400 `house_ai.unavailable`. Recorded in the audit log.",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            on: z.boolean().optional(),
            monthlyCredits: z.number().int().min(0).max(100_000_000).nullable().optional(),
          }),
        ),
      },
      responses: { 200: json(View), ...errors },
    }),
    async (c) =>
      c.json(
        await setHouseAi(deps.db, house(), c.get("user").id, c.req.valid("param").orgId, c.req.valid("json")),
        200,
      ),
  );

  return app;
}
