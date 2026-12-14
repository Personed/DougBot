import { ApiError, useThreadInfo, useThreadMission } from "@talos/client";
import { agentGrammar } from "@talos/client/lib/grammar";
import { isOpenMission } from "@talos/client/lib/missions";
import { shownName } from "@talos/client/lib/shown-name";
import { EmptyState, OPEN_LAYER } from "@talos/ui";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ChannelSkeleton } from "@/chat/ChannelSkeleton";
import { ErrorState } from "@/components/Loading";
import { FileOrigin, isFileThread, useFileThread } from "@/components/live/TalkBits";
import { Main } from "@/components/Main";
import { MissionJoinNote, MissionThreadHeader } from "@/components/missions/MissionHeader";
import { useOrg } from "@/components/org-context";
import { TaskConversationHeader } from "@/components/TaskConversationHeader";
import { ArchivedNote, ContextBlock, ThreadHeader, ThreadOrigin, useThreadDm } from "@/components/threads/ThreadView";
import { useEscClose } from "@/hooks/useEscClose";
import { ChannelPage } from "./ChannelPage";

/**
 * A thread: its header, where it came from and its
 * context block on top, then its conversation with the channel's own rows,
 * live runs and composer (ChannelPage in thread mode). Archived: read only.
 * A mission's thread has the mission as its header (plan strip, what runs, sessions).
 * `onClose`: shown in the panel beside its channel, not as a page.
 */
export function ThreadPage({
  threadId,
  reply,
  focusMessageId,
  onClose,
  onGone,
  onBack,
  onSeeInChannel,
  asTask,
  escInside,
}: {
  threadId: string;
  /** Shown as a task's conversation, in its dialog: the task's header, also for a thread it holds (ADR doug-0018). */
  asTask?: boolean;
  reply?: boolean;
  /** Open at this message (a card someone was sent to). */
  focusMessageId?: string;
  onClose?: () => void;
  /** In the panel: the thread doesn't exist or isn't mine to read (an old link), so the panel gives way. */
  onGone?: () => void;
  /** In the panel, opened from the search's results: back to them (Esc too). */
  onBack?: () => void;
  /** In the panel: "Ver em #canal" jumps to this message in the channel beside it instead of navigating (false: not
   * that channel's thread). */
  onSeeInChannel?: (messageId: string, channelId: string) => boolean;
  /** Docked beside what it is about (a live file's conversation, ADR 0199): Esc closes it only from inside it. */
  escInside?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  useEscClose(escInside ? undefined : (onBack ?? onClose));
  const info = useThreadInfo(org.id, threadId);
  const thread = info.data;
  // A live file's conversation (ADR 0199): named after the file's kind, with where the file was made on top.
  const file = useFileThread(thread);
  const dm = useThreadDm(thread);
  // A thread with a mission (ADR 0029): the mission header; who only reads gets a note.
  const mission = useThreadMission(org.id, threadId).data ?? null;
  const loaded = Boolean(thread);
  // "Responder" (a closed thread's line, a message in the channel): straight to the composer. Never out of a card,
  // menu or list the person opened meanwhile: losing the focus would close it under them.
  useEffect(() => {
    if (!reply || !loaded) return;
    const timer = setTimeout(() => {
      if (!document.activeElement?.closest(OPEN_LAYER)) document.getElementById(`composer-${threadId}`)?.focus();
    }, 80);
    return () => clearTimeout(timer);
  }, [reply, loaded, threadId]);
  const gone = info.error instanceof ApiError && (info.error.status === 404 || info.error.status === 403);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when found gone; the handler changes every render
  useEffect(() => {
    if (gone) onGone?.();
  }, [gone]);
  // Not in any list this device holds yet (a link, a notification): the thread's own skeleton, once.
  if (info.isPending) return <ChannelSkeleton thread panel={Boolean(onClose)} />;
  if (!thread) {
    const body = gone ? (
      <div className="page page--mid">
        <EmptyState icon="thread" title={t("threads.view.notFoundTitle")}>
          {t("threads.view.notFound")}
        </EmptyState>
      </div>
    ) : (
      <ErrorState error={info.error} onRetry={() => void info.refetch()} />
    );
    return onClose ? <section className="thread-panel__missing">{body}</section> : <Main>{body}</Main>;
  }
  const archived = thread.state === "archived";
  // A task's conversation (ADR 0145): its own header and box; the task's screen around it is its title and state.
  // A live file's is the same (ADR 0199), the file beside it.
  const task = thread.channelKind === "task";
  const isFile = isFileThread(thread);
  const kind = file?.kind ?? "file";
  const label = isFile
    ? t(`live.conversation.placeholder.${kind}` as "live.conversation.placeholder.file")
    : task || asTask
      ? t("issues.commentPlaceholder")
      : t("threads.view.composer");
  // A DM's, a task's and a file's channel names are internal ("dm-…"): the field never says one. A DM's thread says
  // who it writes to, as its DM does; a task's or a file's what its box is for.
  const placeholder = dm?.name
    ? dm.agent
      ? t("places.composer.agent", { ...agentGrammar(dm.name, shownName(dm.name)) })
      : t("places.composer.person", { name: dm.name })
    : dm || task || isFile
      ? label
      : undefined;
  return (
    <ChannelPage
      channelId={thread.channelId}
      thread={thread}
      focusMessageId={focusMessageId}
      // A DM isn't in the channel list: the thread's own view of where it lives is enough here.
      fallback={{
        id: thread.channelId,
        name: dm ? dm.name || t("threads.dm") : thread.channelName,
        topic: "",
        visibility: "private",
        isMember: true,
        createdAt: thread.createdAt,
      }}
      chrome={{
        // A mission's thread: its header is the mission's (no card floating over the messages).
        header: isFile ? (
          <TaskConversationHeader
            thread={thread}
            onClose={onClose}
            title={t(`live.conversation.title.${kind}` as "live.conversation.title.file")}
            closeLabel={t("live.conversation.close")}
          />
        ) : task || asTask ? (
          <TaskConversationHeader thread={thread} onClose={onClose} />
        ) : mission && !onClose ? (
          <MissionThreadHeader thread={thread} mission={mission} />
        ) : (
          <ThreadHeader thread={thread} onClose={onClose} onBack={onBack} onSeeInChannel={onSeeInChannel} />
        ),
        top: isFile ? (
          file && <FileOrigin artifactId={file.artifactId} kind={file.kind} />
        ) : (
          <>
            <ThreadOrigin thread={thread} />
            <ContextBlock thread={thread} />
          </>
        ),
        composerNote:
          mission && isOpenMission(mission) && mission.role === "none" ? (
            <MissionJoinNote mission={mission} />
          ) : undefined,
        composerLabel: label,
        composerPlaceholder: placeholder,
        composerReplacement: archived ? <ArchivedNote thread={thread} /> : undefined,
        panel: Boolean(onClose),
        // A person's reply here makes it a "Responder" thread (its replies leave the channel's timeline),
        // except a mission's or a range's, which the channel already shows as their own card or marker.
        openThread: !task && !isFile && !thread.mission && !thread.context,
        task: task || isFile,
      }}
    />
  );
}
