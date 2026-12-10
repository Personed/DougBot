import {
  blockPerson,
  listBlocked,
  REPORT_NOTE_MAX,
  REPORT_REASONS,
  REPORTS_PER_HOUR,
  reportMessage,
  unblockPerson,
} from "@dougbot/engine/safety";
import { createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { apiError } from "../../http/errors";
import { version } from "../../version";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

const tags = ["Safety"];
const ReportParams = OrgParams.extend({ channelId: z.uuid(), messageId: z.uuid() });
const BlockParams = OrgParams.extend({ userId: z.string().min(1).max(200) });
/** A report is a word and a short note: nothing near the general cap. */
const REPORT_BODY_MAX = 4 * 1024;

const BlockedPerson = z
  .object({ userId: z.string(), name: z.string(), blockedAt: z.string() })
  .openapi("BlockedPerson");

/**
 * Reporting a message and blocking a person (docs/adr/doug-0120-report-and-block.md): what the app stores ask of a place
 * where people and AI agents write.
 */
export function safetyRoutes(deps: AppDeps) {
  const { db, config, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const support = config.SUPPORT_EMAIL
    ? {
        to: config.SUPPORT_EMAIL,
        publicUrl: config.PUBLIC_URL,
        clientCode: config.DOUG_CLIENT_CODE ?? null,
        version,
      }
    : undefined;
  app.use(
    "/organizations/:orgId/channels/:channelId/messages/:messageId/report",
    bodyLimit({
      maxSize: REPORT_BODY_MAX,
      onError: (c) => apiError(c, 413, "payload_too_large", "The report is too large"),
    }),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/messages/{messageId}/report",
      tags,
      security,
      summary: "Report a message (a person's or an agent's)",
      description:
        "Anyone who reads the conversation. One report per person and message: `reported` is false when it was already sent. " +
        "The workspace's administrators see it in the audit log, and whoever runs the server by email (`SUPPORT_EMAIL`).",
      request: {
        params: ReportParams,
        body: body(
          z.object({
            reason: z.enum(REPORT_REASONS),
            note: z.string().max(REPORT_NOTE_MAX).optional(),
          }),
        ),
      },
      responses: { 200: json(z.object({ reported: z.boolean() })), 429: errors[400], ...errors },
    }),
    async (c) => {
      const { orgId, channelId, messageId } = c.req.valid("param");
      const userId = c.get("user").id;
      if (!(await adapters.rateLimiter.consume(`report:${userId}`, REPORTS_PER_HOUR)).allowed)
        return apiError(c, 429, "rate_limited", "Too many reports for now") as never;
      const input = c.req.valid("json");
      return c.json(await reportMessage({ db, support }, userId, orgId, channelId, messageId, input), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/blocks",
      tags,
      security,
      summary: "The people I blocked in this workspace",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ blocks: z.array(BlockedPerson) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ blocks: await listBlocked(db, c.get("user").id, orgId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/blocks/{userId}",
      tags,
      security,
      summary: "Block a member",
      description:
        "No DM either way between the two, and nothing they do reaches me as a notification. Blocking again changes nothing.",
      request: { params: BlockParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, userId } = c.req.valid("param");
      await blockPerson(db, c.get("user").id, orgId, userId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/blocks/{userId}",
      tags,
      security,
      summary: "Unblock a person",
      request: { params: BlockParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, userId } = c.req.valid("param");
      await unblockPerson(db, c.get("user").id, orgId, userId);
      return c.body(null, 204);
    },
  );

  return app;
}
