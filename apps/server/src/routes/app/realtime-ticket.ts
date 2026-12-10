import { getMembership } from "@dougbot/engine/organizations";
import { readRefusal } from "@dougbot/engine/standing";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError } from "../../http/errors";
import { issueSocketTicket, SOCKET_TICKET_MS } from "../../realtime/socket-ticket";
import { type AppDeps, body, createAppRouter, errors, json, requireSession, security } from "./context";

/**
 * A one-use ticket for the realtime socket, for the app in the browser extension's side panel, where Chrome sends no
 * cookie with a WebSocket handshake (docs/adr/doug-0078-browser-extension.md, `realtime/socket-ticket.ts`).
 */
export function realtimeTicketRoutes(deps: AppDeps) {
  const { db, auth } = deps;
  const app = createAppRouter(deps);
  app.use("/realtime/*", requireSession(auth));
  app.openapi(
    createRoute({
      method: "post",
      path: "/realtime/ticket",
      tags: ["Realtime"],
      security,
      summary: "A one-use ticket to open the realtime socket without a cookie (the browser extension's panel)",
      description: `Open \`/api/ws?orgId=&ticket=\` with it within ${SOCKET_TICKET_MS / 1000} seconds; it works once, for this session and workspace, and the socket then follows this session (closed when it is revoked). 403 \`org.not_member\` for a workspace you don't belong to.`,
      request: { body: body(z.object({ orgId: z.uuid() })) },
      responses: {
        200: json(z.object({ ticket: z.string(), expiresInMs: z.number().int() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("json");
      const user = c.get("user");
      const session = await auth.api.getSession({ headers: c.req.raw.headers, query: { disableCookieCache: true } });
      if (!session || session.user.id !== user.id) return apiError(c, 401, "unauthorized", "Sign in to continue");
      const membership = await getMembership(db, user.id, orgId);
      if (!membership || readRefusal(membership.standing)) {
        return apiError(c, 403, "org.not_member", "Not a member of this organization");
      }
      const ticket = await issueSocketTicket(db, { sessionToken: session.session.token, orgId });
      return c.json({ ticket, expiresInMs: SOCKET_TICKET_MS }, 200);
    },
  );
  return app;
}
