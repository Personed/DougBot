import type { Agent, Artifact, LiveSelection, Message } from "@talos/client";
import { fileCommentOf, keys, messageLiveRef, useApi, useThreadMessages } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Textarea } from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useToast } from "@/lib/toast";
import { useChannelEvents } from "@/realtime/context";
import type { DocComment } from "./plugins";

/*
 * Comments the agent carries out, on a document (docs/adr/doug-0152-comments-the-agent-carries-out.md): the words an
 * open comment points at are marked in the text, and a selection's "Comentar" writes one beside it. A comment is a
 * message of the file's conversation (`meta.liveRef` + `meta.comment`), addressed to the file's agent, which changes
 * the file and closes it.
 */

/** Events that may open, close or move a comment: the thread is read again. */
const COMMENT_EVENTS: ReadonlySet<string> = new Set(["message.created", "message.comment", "run.finished"]);

/** The open comments on this document that quote its words, oldest first. */
export function docCommentsOf(messages: readonly Message[], artifactId: string): DocComment[] {
  const out: DocComment[] = [];
  for (const m of messages) {
    if (fileCommentOf(m.meta)?.state !== "open") continue;
    const ref = messageLiveRef(m);
    const text = ref?.artifactId === artifactId ? ref.selection?.text : undefined;
    if (!text) continue;
    const words = m.body
      .replace(/^@\S+\s*/, "")
      .replace(/\s+/g, " ")
      .trim();
    out.push({
      id: m.id,
      text,
      ...(ref?.selection?.block ? { block: ref.selection.block } : {}),
      title: words.length > 160 ? `${words.slice(0, 159)}…` : words,
    });
  }
  return out;
}

/** The document's open comments, kept up to date while the page is open (its conversation may be closed). */
export function useDocComments(orgId: string, artifact: Pick<Artifact, "id" | "conversation">): DocComment[] {
  const qc = useQueryClient();
  const talk = artifact.conversation ?? null;
  const thread = useThreadMessages(orgId, talk?.channelId, talk?.rootId ?? "");
  useChannelEvents(talk?.channelId ?? "", Boolean(talk), (event) => {
    if (!talk || !COMMENT_EVENTS.has(event.type)) return;
    void qc.invalidateQueries({ queryKey: keys.thread(orgId, talk.channelId, talk.rootId), exact: true });
  });
  return useMemo(() => docCommentsOf(thread.data ?? [], artifact.id), [thread.data, artifact.id]);
}

/**
 * "Comentar" on a selection: a small glass card over it, the file's agent's face and "Atlas faz a mudança", the words,
 * Enviar. Enter sends, Shift+Enter breaks the line, Esc closes. The comment goes to the file's conversation (made on
 * first use) as the agent's request about the selection, and is marked in the text until it is done.
 */
export function CommentBox({
  orgId,
  artifact,
  agent,
  selection,
  at,
  onClose,
}: {
  orgId: string;
  artifact: Pick<Artifact, "id" | "conversation">;
  agent: Agent;
  selection: LiveSelection;
  at: { x: number; y: number };
  onClose(sent: boolean): void;
}) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);

  const send = async () => {
    const words = text.trim();
    if (!words || sending) return;
    setSending(true);
    try {
      const talk = artifact.conversation ?? (await api.artifacts.conversation(orgId, artifact.id));
      await api.chat.post(orgId, talk.channelId, {
        body: `@${agent.handle} ${words}`,
        threadId: talk.rootId,
        liveRef: { artifactId: artifact.id, selection },
        comment: true,
      });
      void qc.invalidateQueries({ queryKey: keys.thread(orgId, talk.channelId, talk.rootId), exact: true });
      void qc.invalidateQueries({ queryKey: keys.artifact(orgId, artifact.id), exact: true });
      onClose(true);
    } catch (error) {
      toast.show(errorText(t, error, i18n.language) || t("live.conversation.comment.failed"), "error");
      setSending(false);
    }
  };

  return (
    <form
      className="lf-doc__commentbox ac-glass"
      style={{ left: at.x, top: at.y } as CSSProperties}
      aria-label={t("live.conversation.comment.button")}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="lf-doc__commentbox-who ac-iconline">
        <AgentAvatar agentId={agent.id} name={agent.name} size="xs" />
        <span>{t("live.conversation.comment.who", { name: agent.name })}</span>
      </div>
      <Textarea
        ref={field}
        rows={2}
        value={text}
        maxLength={4000}
        placeholder={t("live.conversation.comment.placeholder")}
        aria-label={t("live.conversation.comment.placeholder")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose(false);
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div className="ac-acts lf-doc__commentbox-acts">
        <Button size="sm" variant="ghost" type="button" onClick={() => onClose(false)}>
          {t("live.conversation.comment.cancel")}
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!text.trim() || sending}>
          {t("live.conversation.comment.send")}
        </Button>
      </div>
    </form>
  );
}
