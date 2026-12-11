import { type ApiClient, ApiError } from "@talos/client";
import { readValue, STORED, writeValue } from "@/lib/storage";
import { fromServer, localOf, localSessions, type SessionsView, withLocal, withLocalStart } from "./sessions-logic";

export * from "./sessions-logic";

/**
 * Nova sessão's calls (docs/adr/doug-0056-conversation-sessions.md, the routes the web ships): the server's sessions
 * through `@talos/client` (`api.sessions`, the same as the web's), and only on a server from before them (404 or 405
 * on the conversation's sessions, `sessionsMissing`) the phone's own boundaries per conversation (`sessions-logic.ts`).
 * Any other failure is a failure, said as one: never the older server's way.
 */

/** A server from before sessions: no route for a conversation's sessions. */
export const sessionsMissing = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 405);

/** The server refused it to this person (403: "Nova sessão" where they may only read). */
export const sessionRefused = (e: unknown) => e instanceof ApiError && e.status === 403;

async function readLocal(orgId: string, channelId: string) {
  const raw = await readValue(STORED.chatSessions);
  return { raw, local: localOf(raw, orgId, channelId) };
}

async function localView(orgId: string, channelId: string): Promise<SessionsView> {
  return { sessions: localSessions((await readLocal(orgId, channelId)).local), local: true, current: null };
}

export async function fetchSessions(api: ApiClient, orgId: string, channelId: string): Promise<SessionsView> {
  if (!api.sessions) return localView(orgId, channelId);
  try {
    const res = await api.sessions.list(orgId, channelId);
    const sessions = res.sessions ?? [];
    return { sessions: fromServer(sessions), local: false, current: sessions.find((s) => s.current) ?? null };
  } catch (e) {
    if (!sessionsMissing(e)) throw e;
    return localView(orgId, channelId);
  }
}

/** The pencil: a fresh session from now (the server's; the phone's own boundary on a server from before them). */
export async function startSession(api: ApiClient, orgId: string, channelId: string, now = new Date()): Promise<void> {
  try {
    if (!api.sessions) throw new ApiError(404, "not_found", "no sessions");
    await api.sessions.start(orgId, channelId);
  } catch (e) {
    if (!sessionsMissing(e)) throw e;
    const { raw, local } = await readLocal(orgId, channelId);
    await writeValue(STORED.chatSessions, withLocal(raw, orgId, channelId, withLocalStart(local, now)));
  }
}

/**
 * "Sessões anteriores": back to an earlier session, to continue it. The server's sessions go back on the server
 * (`POST …/sessions/{id}/reopen`, `first` for the conversation's first); the phone's own boundaries (a server with no
 * sessions at all) stay on the phone.
 */
export async function reopenSession(
  api: ApiClient,
  orgId: string,
  channelId: string,
  id: string,
  local: boolean,
): Promise<void> {
  if (!local && api.sessions) {
    await api.sessions.reopen(orgId, channelId, id);
    return;
  }
  const { raw, local: kept } = await readLocal(orgId, channelId);
  await writeValue(STORED.chatSessions, withLocal(raw, orgId, channelId, { ...kept, current: id }));
}
