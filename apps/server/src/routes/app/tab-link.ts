import { getMembership } from "@dougbot/engine/organizations";
import {
  answerTabCall,
  dropTabLink,
  setTabLink,
  TAB_LINK_BEAT_MS,
  TAB_LINK_MS,
  tabCallFor,
} from "@dougbot/engine/person-browser/link";
import { readRefusal } from "@dougbot/engine/standing";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError } from "../../http/errors";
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

const tags = ["Realtime"];
const LinkId = z.string().regex(/^[\w-]{8,64}$/);
const CallParams = OrgParams.extend({ callId: z.uuid().openapi({ param: { name: "callId", in: "path" } }) });

/**
 * The person's own browser for their agents (docs/adr/doug-0079-person-browser.md): the app inside the DougBot
 * extension's side panel says the panel is open (and whether agents may act there), reads the calls agents send it
 * and posts the panel's answers. Every route is the signed-in person's own: a link and a call belong to one person.
 */
export function tabLinkRoutes(deps: AppDeps) {
  const { db } = deps;
  const pubsub = deps.adapters.pubsub;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  const member = async (userId: string, orgId: string) => {
    const m = await getMembership(db, userId, orgId);
    return Boolean(m && !readRefusal(m.standing));
  };

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/tab-link",
      tags,
      security,
      summary: "The DougBot panel is open in this person's browser",
      description: `Sent by the app in the browser extension's panel every ${TAB_LINK_BEAT_MS / 1000} seconds while it is open; a link lives ${TAB_LINK_MS / 1000} seconds after its last beat. \`allowed\`: the person lets agents act in that window now.`,
      request: {
        params: OrgParams,
        body: body(
          z.object({
            linkId: LinkId,
            allowed: z.boolean(),
            mode: z.enum(["approve", "auto"]).default("approve"),
            driver: z.enum(["doug", "agent"]).optional(),
          }),
        ),
      },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await member(user.id, orgId)))
        return apiError(c, 403, "org.not_member", "Not a member of this organization");
      await setTabLink(db, { orgId, userId: user.id, link: c.req.valid("json") });
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/tab-link",
      tags,
      security,
      summary: "The DougBot panel closed",
      request: { params: OrgParams, body: body(z.object({ linkId: LinkId })) },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      await dropTabLink(db, { orgId, userId: c.get("user").id, linkId: c.req.valid("json").linkId });
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/tab-calls/{callId}",
      tags,
      security,
      summary: "An agent's call to this person's browser, too big to come with its event",
      request: { params: CallParams },
      responses: { 200: json(z.object({ linkId: z.string(), call: z.record(z.string(), z.unknown()) })), ...errors },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      const found = await tabCallFor(db, { orgId, userId: c.get("user").id, id: callId });
      if (!found) return apiError(c, 404, "tab_call.not_found", "No such call");
      return c.json({ linkId: found.linkId, call: found.call as unknown as Record<string, unknown> }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/tab-calls/{callId}",
      tags,
      security,
      summary: "The panel's answer to an agent's call",
      request: { params: CallParams, body: body(z.object({ reply: z.unknown() })) },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, callId } = c.req.valid("param");
      if (!pubsub) return apiError(c, 404, "tab_call.not_found", "No such call");
      const ok = await answerTabCall(
        { db, pubsub },
        { orgId, userId: c.get("user").id, id: callId, reply: c.req.valid("json").reply },
      );
      if (!ok) return apiError(c, 404, "tab_call.not_found", "No such call");
      return c.body(null, 204);
    },
  );

  return app;
}
