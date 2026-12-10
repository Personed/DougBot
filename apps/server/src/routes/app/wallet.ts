import { ZimMediaError } from "@dougbot/adapters";
import { WALLET_SERVICES } from "@dougbot/engine/wallet/services";
import { setWalletService, walletHistory, walletView } from "@dougbot/engine/wallet/view";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { apiError, errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Doug Wallet"];

const off = errorResponse("This server has no wallet (`wallet.off`)");
const unavailable = errorResponse("The wallet didn't answer (`wallet.unavailable`)");

const Price = z.object({ unit: z.string(), credits: z.number() });
const ServiceId = z.enum(WALLET_SERVICES);
const Service = z.object({
  id: ServiceId,
  served: z.boolean().openapi({ description: "This server (its house key) or its relay offers it." }),
  on: z.boolean().openapi({ description: "The workspace hasn't switched it off." }),
  paidBy: z.enum(["wallet", "own", "platform", "none"]).openapi({
    description:
      "Who pays it here: the wallet, a key of the workspace's own, the server's operator (under the platform cap), or nobody.",
  }),
  monthCredits: z.number().openapi({ description: "Credits the wallet paid for it this month (UTC)." }),
  monthCalls: z.number().openapi({
    description: "How many calls those credits summed (generations, minutes or months: the service's own unit).",
  }),
  price: Price.nullable().openapi({ description: "What it costs, where it has a list price." }),
});
const Pack = z.object({ id: z.string(), brl: z.number(), credits: z.number(), highlight: z.boolean().optional() });
const View = z
  .object({
    mode: z.enum(["direct", "relay"]),
    available: z.boolean().openapi({ description: "The wallet answered now." }),
    balance: z.number().nullable(),
    packs: z.array(Pack),
    canTopUp: z.boolean(),
    editable: z.boolean().openapi({ description: "The person may switch services (`configure`)." }),
    pricing: z.object({ creditsPerUsd: z.number(), marginBps: z.number() }),
    month: z.object({
      since: z.string(),
      credits: z.number(),
      other: z.array(z.object({ service: z.string(), credits: z.number(), calls: z.number() })).openapi({
        description:
          "What the wallet paid this month under ids the services don't list (phone calls on the house voice: `phone`), so the rows sum to the total.",
      }),
    }),
    services: z.array(Service),
  })
  .openapi("Wallet");
const Topup = z.object({
  id: z.string(),
  pack: z.string(),
  amountBrl: z.number(),
  credits: z.number(),
  status: z.enum(["pending", "approved", "rejected"]),
  createdAt: z.string(),
  approvedAt: z.string().nullable(),
});
const History = z
  .object({
    balance: z.number(),
    ledger: z.array(
      z.object({
        id: z.number(),
        kind: z.enum(["topup", "welcome", "reserve", "release", "adjust", "call", "ai", "usage"]),
        service: z.string().nullable(),
        credits: z.number(),
        balanceAfter: z.number(),
        generationId: z.string().nullable(),
        note: z.string().nullable(),
        createdAt: z.string(),
      }),
    ),
    topups: z.array(Topup),
  })
  .openapi("WalletHistory");
const ServiceParams = OrgParams.extend({
  serviceId: z.string().openapi({ param: { name: "serviceId", in: "path" } }),
});

/**
 * Doug Wallet (docs/adr/doug-0135-doug-wallet.md §9): one prepaid wallet for every paid service that isn't an agent's
 * brain, its services switched per workspace, and its history. Top-ups stay at `POST …/media/topups`.
 */
export function walletRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const wallet = () => deps.extras?.wallet ?? null;
  const walletOff = <C extends Context>(c: C) => apiError(c, 404, "wallet.off", "This server has no wallet");
  const refused = <C extends Context>(c: C, error: unknown) => {
    if (!(error instanceof ZimMediaError)) throw error;
    deps.log?.warn("wallet call failed", { status: error.status, error: error.message });
    return apiError(c, 502, "wallet.unavailable", "The wallet isn't answering. Try again shortly.");
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/wallet",
      tags,
      security,
      summary: "The wallet's balance, packs, pricing and what it pays here, service by service (members)",
      request: { params: OrgParams },
      responses: { 200: json(View), ...errors, 404: off },
    }),
    async (c) => {
      const w = wallet();
      if (!w) return walletOff(c);
      return c.json(await walletView(w, c.get("user").id, c.req.valid("param").orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/wallet/services/{serviceId}",
      tags,
      security,
      summary: "Switch one of the wallet's services on or off here",
      description:
        "Needs `configure`. An id that isn't a service is 400 `wallet.unknown_service`. Recorded in the audit log as `wallet.service_changed`.",
      request: { params: ServiceParams, body: body(z.object({ on: z.boolean() })) },
      responses: { 200: json(View), ...errors, 404: off },
    }),
    async (c) => {
      const w = wallet();
      if (!w) return walletOff(c);
      const { orgId, serviceId } = c.req.valid("param");
      return c.json(await setWalletService(w, c.get("user").id, orgId, serviceId, c.req.valid("json").on), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/wallet/history",
      tags,
      security,
      summary: "The wallet's ledger and its top-ups (who manages billing)",
      request: { params: OrgParams },
      responses: { 200: json(History), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const w = wallet();
      if (!w) return walletOff(c);
      try {
        return c.json(await walletHistory(w, c.get("user").id, c.req.valid("param").orgId), 200);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  return app;
}
