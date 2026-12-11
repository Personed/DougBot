import type { Message } from "../api/types";
import type { ConversationSession } from "../conversation/types";

/**
 * Whether the conversation's current session is still empty, so "Nova sessão" would start another empty one
 * (docs/adr/doug-0056-conversation-sessions.md). The sessions list says so when it was read, but it is read once and
 * kept for a while; the conversation's messages, which every new one (the person's, sent or still going, and an
 * agent's) reaches at once, say it now: a message since the session started, other than a held run's, ends it.
 */
export function sessionFresh(
  current: Pick<ConversationSession, "messages" | "spans" | "startedAt" | "heldRunIds"> | null,
  loaded: readonly Pick<Message, "createdAt" | "agentRunId">[] | undefined,
): boolean {
  if (!current || current.messages > 0 || current.spans.length > 0) return false;
  const since = Date.parse(current.startedAt);
  const held = new Set(current.heldRunIds);
  return !(loaded ?? []).some((m) => Date.parse(m.createdAt) >= since && !(m.agentRunId && held.has(m.agentRunId)));
}
