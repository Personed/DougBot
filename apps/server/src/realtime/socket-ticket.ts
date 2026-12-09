import { randomBytes, randomUUID } from "node:crypto";
import { and, type Database, eq, gt, like, lt, schema } from "@dougbot/db";
import { sha256 } from "@dougbot/engine/crypto";

/**
 * A one-use ticket for the realtime socket (`/api/ws?orgId=&ticket=`), for the app inside the browser extension's
 * side panel (docs/adr/doug-0078-browser-extension.md): there Chrome sends the session cookie with the app's requests
 * but not with its WebSocket handshake. The app asks for a ticket with an ordinary request (cookie and CSRF checked,
 * `POST /api/app/realtime/ticket`) and opens the socket with it.
 *
 * The ticket is random; only its hash is kept, in Better Auth's short-lived `verifications` table (so any replica
 * redeems it), with the session's token and the workspace it was asked for. It lives 60 seconds and is deleted on its
 * first use. The socket then holds that session like a cookie's: rechecked while open, closed when it is revoked.
 */

export const SOCKET_TICKET_MS = 60_000;
const PREFIX = "ws-ticket:";

const identifierOf = (ticket: string) => `${PREFIX}${sha256(ticket)}`;

export async function issueSocketTicket(
  db: Database,
  input: { sessionToken: string; orgId: string },
  now = Date.now(),
): Promise<string> {
  const ticket = randomBytes(24).toString("base64url");
  // The old ones of every session go as new ones come: the table never keeps more than a minute's.
  await db
    .delete(schema.verifications)
    .where(and(like(schema.verifications.identifier, `${PREFIX}%`), lt(schema.verifications.expiresAt, new Date(now))));
  await db.insert(schema.verifications).values({
    id: randomUUID(),
    identifier: identifierOf(ticket),
    value: JSON.stringify({ token: input.sessionToken, orgId: input.orgId }),
    expiresAt: new Date(now + SOCKET_TICKET_MS),
  });
  return ticket;
}

/** The session token a ticket was issued for, once, while it is fresh and for that workspace; null otherwise. */
export async function redeemSocketTicket(
  db: Database,
  ticket: string,
  orgId: string,
  now = Date.now(),
): Promise<string | null> {
  if (!/^[\w-]{20,64}$/.test(ticket)) return null;
  const [row] = await db
    .delete(schema.verifications)
    .where(
      and(eq(schema.verifications.identifier, identifierOf(ticket)), gt(schema.verifications.expiresAt, new Date(now))),
    )
    .returning({ value: schema.verifications.value });
  if (!row) return null;
  try {
    const held = JSON.parse(row.value) as { token?: unknown; orgId?: unknown };
    return typeof held.token === "string" && held.orgId === orgId ? held.token : null;
  } catch {
    return null;
  }
}
