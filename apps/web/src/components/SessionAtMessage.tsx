import { sessionTitle, useSessionMessages, useSessions } from "@talos/client";
import { serverBody } from "@talos/client/lib/message-body";
import { Dialog, DialogBody } from "@talos/ui";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";

/**
 * An earlier session of a conversation, read only, at one message: what a push about a message of that session opens
 * (`?session=`, docs/adr/doug-0068-agent-as-cli-session.md, addendum 2026-11-27), as the phone does
 * (`SessionAtMessageSheet`). The conversation itself shows its current session; this one opens over it.
 */
export function SessionAtMessage({
  channelId,
  sessionId,
  messageId,
  onClose,
}: {
  channelId: string;
  /** The session's id, or `first` for the conversation's first one. */
  sessionId: string;
  messageId: string | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const sessions = useSessions(org.id, channelId);
  const messages = useSessionMessages(org.id, channelId, sessionId);
  const session = sessions.data?.find((s) => (s.id ?? "first") === sessionId);
  const lit = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (messages.data) lit.current?.scrollIntoView({ block: "center" });
  }, [messages.data]);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      closeLabel={t("common.close")}
      title={(session && sessionTitle(session)) || t("places.session.earlier")}
    >
      <DialogBody>
        {(messages.data ?? []).map((m) => (
          <div
            key={m.id}
            ref={m.id === messageId ? lit : undefined}
            className={m.id === messageId ? "session-at-message lit" : "session-at-message"}
          >
            <strong>{dir.authorName(m.author)}</strong>
            <div>{serverBody(t, m.body, m.meta, i18n.language)}</div>
          </div>
        ))}
      </DialogBody>
    </Dialog>
  );
}
