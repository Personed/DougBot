import { createRoute, z } from "@hono/zod-openapi";
import { panelSessions } from "@talos/engine";
import { getMembership } from "@talos/engine/organizations";
import {
  answerTabCall,
  dropTabLink,
  setTabLink,
  TAB_LINK_BEAT_MS,
  TAB_LINK_MS,
  tabCallFor,
} from "@talos/engine/person-browser/link";
import { readRefusal } from "@talos/engine/standing";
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
 * The person's own browser for their agents (docs/adr/doug-0079-person-browser.md): the app inside the TALOS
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
      summary: "The TALOS panel is open in this person's browser",
      description: `Sent by the app in the browser extension's panel every ${TAB_LINK_BEAT_MS / 1000} seconds while it is open; a link lives ${TAB_LINK_MS / 1000} seconds after its last beat. \`allowed\`: the person lets agents act in that window now.`,
      request: {
        params: OrgParams,
        body: body(
          z.object({
            linkId: LinkId,
            allowed: z.boolean(),
            mode: z.enum(["approve", "auto"]).default("approve"),
            driver: z.enum(["doug", "agent"]).optional(),
            front: z.boolean().optional(),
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
      summary: "The TALOS panel closed",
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
      path: "/organizations/{orgId}/panel-sessions",
      tags,
      security,
      summary: "The person's latest sessions of the DougBot panel",
      description:
        "Each session is the thread under the first message typed in a panel (docs/adr/doug-0079-person-browser.md, addendum 2026-12-11): who answers it, whether its agent works (`working`) or waits on the person (`waiting`), and the panel it was typed in (`tabLink`). Newest activity first; only the caller's own.",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            sessions: z.array(
              z.object({
                id: z.string(),
                channelId: z.string(),
                agentId: z.string().nullable(),
                title: z.string(),
                startedAt: z.string(),
                lastAt: z.string(),
                state: z.enum(["working", "waiting", "idle"]),
                tabLink: z.string().nullable(),
                openedByAgentId: z.string().nullable(),
              }),
            ),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await member(user.id, orgId)))
        return apiError(c, 403, "org.not_member", "Not a member of this organization");
      return c.json({ sessions: await panelSessions(db, { orgId, userId: user.id }) }, 200);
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
