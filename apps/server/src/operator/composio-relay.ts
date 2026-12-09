import { listRelayInstallations, setRelayInstallationBlocked } from "@dougbot/engine/composio-relay";
import { ANALYTICS_MAX_DAYS, analyticsRange } from "@dougbot/engine/connector-usage";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { errorResponse } from "../http/errors";
import { body, json } from "../routes/app/context";
import type { OperatorDeps } from "./app";

const tags = ["Operator"];
const errors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Missing or wrong token"),
  404: errorResponse("No installation with this id"),
};

const ToolkitUse = z.object({
  toolkit: z.string().openapi({ description: "Composio's toolkit (`instagram`, `gmail`)." }),
  executions: z.number().int(),
  failures: z.number().int(),
  connections: z.number().int(),
  events: z.number().int(),
});

const Installation = z
  .object({
    id: z.uuid(),
    host: z.string().nullable().openapi({ description: "The host of the address it gave (its `PUBLIC_URL`)." }),
    version: z.string().nullable(),
    createdAt: z.string(),
    lastSeenAt: z.string(),
    blocked: z.boolean(),
    month: z.string().nullable().openapi({ description: "The UTC month `monthCalls` counts (`2026-11`)." }),
    monthCalls: z.number().int(),
    calls: z.number().int().openapi({ description: "Billed calls since it registered." }),
    connections: z.number().int().openapi({ description: "Composio accounts it made since it registered." }),
    accounts: z.number().int().openapi({ description: "Composio accounts it holds now." }),
    toolkits: z.array(ToolkitUse).openapi({ description: "Its use over the range, per toolkit." }),
  })
  .openapi("OperatorComposioRelayInstallation");

/**
 * DougBot's connector relay (docs/adr/doug-0072-connectors-via-dougbot.md): the self-hosted installations that reach
 * Composio through this server, what each costs, and the switch that cuts one off. Counts, ids and hosts only.
 */
export function registerOperatorComposioRelay(api: OpenAPIHono, deps: OperatorDeps) {
  const { db } = deps;

  api.openapi(
    createRoute({
      method: "get",
      path: "/composio-relay/installations",
      tags,
      summary: "Installations using DougBot's connector relay, with their Composio use",
      description:
        "Most recently seen first. Their use per toolkit over `[from, to]` (UTC days): tool runs, failed ones, accounts made and events forwarded, which DougBot's Composio project pays. Empty on a server that doesn't run the relay.",
      request: {
        query: z.object({
          from: z.string().openapi({ description: "The first UTC day, YYYY-MM-DD.", example: "2026-11-01" }),
          to: z.string().openapi({
            description: `The last UTC day, YYYY-MM-DD: at most ${ANALYTICS_MAX_DAYS} days, both counted.`,
            example: "2026-11-30",
          }),
          limit: z.coerce.number().int().min(1).max(500).optional(),
        }),
      },
      responses: {
        200: json(z.object({ installations: z.array(Installation) }).openapi("OperatorComposioRelayInstallations")),
        400: errors[400],
        401: errors[401],
      },
    }),
    async (c) => {
      const query = c.req.valid("query");
      analyticsRange(query.from, query.to);
      return c.json({ installations: await listRelayInstallations(db, query) }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/composio-relay/installations/{installationId}/standing",
      tags,
      summary: "Cut an installation off DougBot's connector relay, or let it back",
      description:
        "Cut off, its requests are refused (`blocked`) and Composio's events for it are dropped; its agents read that the relay no longer serves it. `forget` also deletes its Composio accounts at DougBot's project (never revoked at the provider), so no token of it stays there: letting it back then needs its people to connect again.",
      request: {
        params: z.object({ installationId: z.uuid() }),
        body: body(z.object({ blocked: z.boolean(), forget: z.boolean().optional() })),
      },
      responses: {
        200: json(
          z
            .object({ id: z.uuid(), blocked: z.boolean(), forgotten: z.number().int() })
            .openapi("OperatorComposioRelayStanding"),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const input = c.req.valid("json");
      const result = await setRelayInstallationBlocked(
        { db, client: deps.composio ?? null },
        c.req.valid("param").installationId,
        input.blocked,
        { forget: input.forget },
      );
      return c.json(result, 200);
    },
  );
}
