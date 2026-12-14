import { createRoute, z } from "@hono/zod-openapi";
import { asc, eq, schema } from "@talos/db";
import { ValidationError } from "@talos/engine/errors";
import { getTenantWhatsAppStatus, pairTenantWhatsApp } from "@talos/engine/whatsapp/self-service";
import { apiError } from "../http/errors";
import { type AppDeps, createAppRouter, errors, json, requireSession, security, whatsappDeps } from "./app/context";

const tags = ["WhatsApp self-service"];
const TenantQuery = z.object({
  tenant_id: z
    .uuid()
    .optional()
    .openapi({ description: "Tenant/workspace id. Omit only when the account has exactly one workspace." }),
});
const View = z
  .object({
    tenant_id: z.uuid(),
    status: z.enum(["DISCONNECTED", "PAIRING", "CONNECTED"]),
    qr: z
      .string()
      .nullable()
      .openapi({ description: "Fresh QR code as a data URL with base64 PNG; null when absent/expired." }),
    account: z
      .object({
        id: z.uuid(),
        label: z.string(),
        phone: z.string().nullable(),
        push_name: z.string().nullable(),
        agent_id: z.uuid().nullable(),
        agent_on: z.boolean(),
      })
      .nullable(),
  })
  .openapi("TenantWhatsAppStatus");

const wire = (view: Awaited<ReturnType<typeof getTenantWhatsAppStatus>>) => ({
  tenant_id: view.tenantId,
  status: view.status,
  qr: view.qr,
  account: view.account
    ? {
        id: view.account.id,
        label: view.account.label,
        phone: view.account.phone,
        push_name: view.account.pushName,
        agent_id: view.account.agentId,
        agent_on: view.account.agentOn,
      }
    : null,
});

/** Explicit `tenant_id`, or the one workspace of someone who belongs to exactly one. */
async function tenantOf(deps: AppDeps, userId: string, given: string | undefined) {
  if (given) return given;
  const rows = await deps.db
    .select({ orgId: schema.organizationMembers.orgId })
    .from(schema.organizationMembers)
    .where(eq(schema.organizationMembers.userId, userId))
    .orderBy(asc(schema.organizationMembers.orgId));
  if (rows.length === 1 && rows[0]) return rows[0].orgId;
  if (rows.length === 0) throw new ValidationError("This account belongs to no workspace");
  throw new ValidationError("Pass tenant_id: this account belongs to more than one workspace");
}

/**
 * Tenant-self-service WhatsApp onboarding (`/api/whatsapp/pair` and `/api/whatsapp/status`). These are cookie-session
 * routes outside `/api/app` because a tenant onboarding client can be much thinner than the full web app; access is
 * still the organization's `manage_connectors` permission, and a QR is never exposed across tenants.
 */
export function tenantWhatsAppRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/pair",
      tags,
      security,
      summary: "Start or resume the current tenant's isolated WhatsApp session and return its fresh QR code when ready",
      request: { query: TenantQuery },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => {
      const orgId = await tenantOf(deps, c.get("user").id, c.req.valid("query").tenant_id);
      return c.json(wire(await pairTenantWhatsApp(whatsappDeps(deps), c.get("user").id, orgId)), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/status",
      tags,
      security,
      summary: "Current tenant WhatsApp session state: DISCONNECTED, PAIRING or CONNECTED",
      request: { query: TenantQuery },
      responses: { 200: json(View), ...errors },
    }),
    async (c) => {
      const orgId = await tenantOf(deps, c.get("user").id, c.req.valid("query").tenant_id);
      return c.json(wire(await getTenantWhatsAppStatus(whatsappDeps(deps), c.get("user").id, orgId)), 200);
    },
  );

  // This route is mounted under `/api`; make a missing path answer JSON rather than the SPA fallback.
  app.notFound((c) => apiError(c, 404, "not_found", "Not found"));
  return app;
}
