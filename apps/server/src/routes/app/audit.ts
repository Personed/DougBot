import { createRoute, z } from "@hono/zod-openapi";
import type { schema } from "@talos/db";
import { AUDIT_PAGE_MAX, AUDIT_QUERY_MAX, exportAudit, listAudit } from "@talos/engine/agent-audit";
import { AUDIT_INTEGRITY_RECENT, auditSigningKey, verifyAuditChain } from "@talos/engine/audit-chain";
import { requirePermission } from "@talos/engine/organizations";
import { type AppDeps, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Audit"];

const ActorType = z.enum(["person", "agent", "system", "routine"]);
const Outcome = z.enum(["done", "failed", "refused", "pending"]);
type AuditOutcome = schema.AuditOutcome;

const AuditRow = z
  .object({
    id: z.string(),
    at: z.string(),
    actor: z.object({
      type: ActorType,
      id: z.string().nullable(),
      name: z.string().nullable().openapi({ description: "Null when the agent or person was removed." }),
    }),
    action: z.string().openapi({ description: "`tool.call` for an agent's tool call; e.g. `approval.approved`." }),
    target: z.object({ type: z.string(), id: z.string().nullable() }),
    details: z.record(z.string(), z.unknown()).openapi({
      description:
        "A tool call's: `kind`, `connector`, `title`, `behind` (`person`, `routine`, `unattended`), `routine`, `input` (secrets masked, cut), `reason`, `approvalId`, `secretRequestId`.",
    }),
    runId: z.string().nullable(),
    channelId: z.string().nullable(),
    channel: z
      .object({ id: z.string(), name: z.string(), kind: z.enum(["channel", "dm", "task", "file"]) })
      .nullable()
      .openapi({ description: "Where it happened; null without a conversation or when it was deleted." }),
    onBehalfOf: z
      .object({ id: z.string(), name: z.string().nullable() })
      .nullable()
      .openapi({ description: "The person behind the agent's run." }),
    outcome: Outcome.nullable().openapi({ description: "A tool call's ending; null for the rest." }),
    approval: z
      .object({
        id: z.string(),
        status: z.string(),
        decidedBy: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
      })
      .nullable()
      .openapi({ description: "The approval the call waited for or ran after, as it stands now." }),
    secret: z
      .object({ id: z.string(), status: z.enum(["pending", "delivered", "declined", "expired", "canceled"]) })
      .nullable()
      .openapi({ description: "The secret the call waited for (`request_secret`), as it stands now." }),
    seq: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "Its place in the workspace's hash chain (docs/adr/doug-0152); null before the chain." }),
    hash: z.string().nullable().openapi({ description: "Hex SHA-256 of the row and the hash before it." }),
    operationId: z.string().nullable().openapi({ description: "The bulk operation it belongs to." }),
    operation: z.object({ kind: z.string(), summary: z.string(), count: z.number().int() }).nullable().openapi({
      description: "An `audit.operation` line: what it was and how many rows it holds (`?operation=<id>`).",
    }),
    cause: z
      .object({
        type: z.enum(["message", "approval", "routine", "run", "job", "sync", "request"]),
        id: z.string().nullable(),
      })
      .nullable()
      .openapi({ description: "What set it off." }),
    annotations: z
      .array(z.object({ id: z.string(), at: z.string(), note: z.string(), key: z.string().nullable() }))
      .openapi({ description: "Corrections appended later that cover this row." }),
  })
  .openapi("AuditRow");

const AuditIntegrity = z
  .object({
    ok: z.boolean(),
    checked: z.number().int(),
    fromSeq: z
      .number()
      .int()
      .openapi({ description: "Where the walk began: 1 for the whole chain, later for the latest rows alone." }),
    headSeq: z.number().int(),
    headHash: z.string().nullable(),
    firstBreak: z
      .object({ seq: z.number().int(), why: z.enum(["missing", "prev_hash", "hash"]) })
      .optional()
      .openapi({ description: "The first place where the chain doesn't hold: a row missing, or one changed." }),
    checkpoints: z.array(z.object({ seq: z.number().int(), ok: z.boolean(), signedAt: z.string() })),
    unchained: z.number().int().openapi({ description: "Rows not chained yet; the next hourly pass chains them." }),
    publicKey: z
      .string()
      .nullable()
      .openapi({ description: "The server's Ed25519 key (PEM) the checkpoints are signed with." }),
  })
  .openapi("AuditIntegrity");

/** The filters of the log and of its export (docs/adr/doug-0136-guardrails-and-governance.md adds the last four). */
const AuditFilterQuery = z.object({
  actorType: ActorType.optional(),
  actorId: z.string().min(1).max(200).optional(),
  via: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .openapi({ description: "An agent's id: what it did, and what people applied from its cards." }),
  outcome: z
    .string()
    .regex(/^(done|failed|refused|pending)(,(done|failed|refused|pending))*$/)
    .optional()
    .openapi({ description: "One ending or several, comma-separated (`refused,failed`)." }),
  waiting: z
    .enum(["true", "false"])
    .optional()
    .openapi({ description: "`true`: only calls whose approval or secret nobody has answered yet." }),
  kind: z.enum(["tool", "change"]).optional(),
  q: z
    .string()
    .max(AUDIT_QUERY_MAX)
    .optional()
    .openapi({ description: "Words in the action, the target, or the title, reason, refusal or connector shown." }),
  from: z.string().max(40).optional().openapi({ description: "Rows at or after this ISO date or moment." }),
  to: z
    .string()
    .max(40)
    .optional()
    .openapi({ description: "Rows at or before this moment; a bare date takes the whole day (UTC)." }),
  guardrailsOnly: z
    .enum(["true", "false"])
    .optional()
    .openapi({ description: "`true`: only what guardrails stopped or changed." }),
  configOnly: z
    .enum(["true", "false"])
    .optional()
    .openapi({ description: "`true`: only workspace, agent, access, connector and governance configuration changes." }),
});

/** The org's audit log: what people changed and what agents did. Admins only (`configure`). */
export function auditRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/audit",
      tags,
      security,
      summary: "The audit log, newest first: agents' tool calls and people's changes (admins)",
      request: {
        params: OrgParams,
        query: AuditFilterQuery.extend({
          before: z.uuid().optional().openapi({ description: "`next` from the previous page." }),
          operation: z
            .uuid()
            .optional()
            .openapi({ description: "A bulk operation's id: its rows, unfolded (otherwise one line stands for it)." }),
          limit: z.coerce.number().int().min(1).max(AUDIT_PAGE_MAX).optional(),
        }),
      },
      responses: {
        200: json(z.object({ rows: z.array(AuditRow), next: z.string().nullable() }).openapi("AuditPage")),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await listAudit(db, c.get("user").id, orgId, filterOf(c.req.valid("query"))), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/audit/export",
      tags,
      security,
      summary: "The audit log as a CSV or JSON file, newest first, with the same filters and what the reader is shown",
      request: {
        params: OrgParams,
        query: AuditFilterQuery.extend({ format: z.enum(["csv", "json"]).default("csv") }),
      },
      responses: {
        200: {
          description:
            "The file (`Content-Disposition: attachment`); a CSV cell that would read as a formula starts with `'`.",
          content: {
            "text/csv": { schema: z.string() },
            "application/json": {
              schema: z.object({ exportedAt: z.string(), count: z.number().int(), rows: z.array(AuditRow) }),
            },
          },
        },
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { format, ...query } = c.req.valid("query");
      const file = await exportAudit(db, c.get("user").id, orgId, filterOf(query), format);
      return c.body(file.body, 200, {
        "Content-Type": file.contentType,
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "no-store",
      });
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/audit/integrity",
      tags,
      security,
      summary: "Whether the workspace's audit trail is whole: its hash chain walked and its signed checkpoints checked",
      request: {
        params: OrgParams,
        query: z.object({
          fromSeq: z.coerce.number().int().min(1).optional(),
          toSeq: z.coerce.number().int().min(1).optional(),
          full: z
            .enum(["true", "false"])
            .optional()
            .openapi({ description: "The whole chain; without it, the latest rows alone (`AUDIT_INTEGRITY_RECENT`)." }),
        }),
      },
      responses: { 200: json(AuditIntegrity), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      // Who may read the trail may check it (docs/adr/doug-0152-auditable-ai-governance.md).
      await requirePermission(db, c.get("user").id, orgId, "view_audit");
      const keyWrapper = deps.adapters.keyWrapper;
      const key = await auditSigningKey(db, {
        keyWrapper,
        keyWrappers: [keyWrapper, ...deps.adapters.legacyKeyWrappers],
      });
      // Bounded unless the whole chain is asked for (doug-0152): a click never walks a long trail at once.
      const { full, ...range } = c.req.valid("query");
      const recent = full === "true" ? undefined : AUDIT_INTEGRITY_RECENT;
      return c.json(await verifyAuditChain(db, orgId, { ...range, recent }, { publicKey: key.publicKey }), 200);
    },
  );

  return app;
}

/** The query's words as `listAudit`'s filter. */
function filterOf<Q extends z.infer<typeof AuditFilterQuery>>(query: Q) {
  const { outcome, waiting, guardrailsOnly, configOnly, ...rest } = query;
  return {
    ...rest,
    outcome: outcome?.split(",") as AuditOutcome[] | undefined,
    waiting: waiting === "true",
    guardrailsOnly: guardrailsOnly === "true",
    configOnly: configOnly === "true",
  };
}
