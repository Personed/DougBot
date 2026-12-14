import type { Actor, Message, ThreadInfo, ThreadStartMeta } from "@talos/client";
import { repliesUnder, runsInChannel, useChannelThreads } from "@talos/client";
import {
  returnClock,
  type ThreadWorkState,
  threadWorkState,
  threadWorkTone,
  threadWorkWord,
  WORK_TICK_MS,
  workTime,
} from "@talos/client/lib/agent-work";
import { formatTime, joinNames, relativeTime } from "@talos/client/lib/format";
import { threadMessageCount, threadTitle } from "@talos/client/lib/threads";
import { AvatarStack, Button, CountBadge, Icon, Popover } from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar, AgentSpinner } from "@/components/AgentAvatar";
import { actorKey, useActors } from "@/components/actors";
import { useChannelActions } from "@/components/channel-actions";
import { useNow } from "@/components/missions/mission-panel";
import { useOrg } from "@/components/org-context";
import { WaitMark } from "@/components/RequestCard";
import { useDirectory } from "@/hooks/useDirectory";
import { useStreams } from "@/realtime/context";
import { ThreadStatusChip } from "./ThreadBits";
import "./threads.css";

/**
 * What a channel shows of its threads:
 * the quiet marker where a range became a thread's context, the stub once it
 * left the channel, one line per closed thread, and "Threads (N)" in the header.
 */

export interface ChannelThreadsView {
  /** This channel's threads by root id (open and closed; archived ones aren't shown). */
  byId: Map<string, ThreadInfo>;
  /** The thread open in the panel beside the channel (its line shows pressed). */
  open: string | null;
  /** "Responder" threads by the message their line sits under, with how many replies went to the panel. */
  lines: Map<string, { thread: ThreadInfo; count: number }>;
}

export const ChannelThreadsContext = createContext<ChannelThreadsView | null>(null);
export const useChannelThreadsView = () => useContext(ChannelThreadsContext);

/**
 * "Abrir" for a thread: in a channel, the panel beside it; elsewhere, the
 * thread's own page. `reply` goes straight to its composer.
 */
function OpenThread({
  threadId,
  reply,
  pressed,
  className,
  children,
}: {
  threadId: string;
  reply?: boolean;
  /** Open in the panel right now. */
  pressed?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { org } = useOrg();
  const actions = useChannelActions();
  if (actions?.openThread) {
    return (
      <button type="button" className={className} aria-pressed={pressed} onClick={() => actions.openThread?.(threadId)}>
        {children}
      </button>
    );
  }
  return (
    <Link
      className={className}
      to="/org/$orgId/threads/$threadId"
      params={{ orgId: org.id, threadId }}
      search={reply ? { reply: true } : undefined}
    >
      {children}
    </Link>
  );
}

/**
 * Under a message someone answered with "Responder":
 * who is in it, "N respostas", how its work stands (ADR 0084 addendum: Esperando você, Trabalhando, what it waits on,
 * work handed off from it included) and for how long, else the last reply's time. Opens the thread in the panel beside
 * the channel; pressed while open there.
 */
export function ThreadReplyLine({
  thread,
  count,
  workShown,
}: {
  thread: ThreadInfo;
  count: number;
  /**
   * Its root is background work still going, whose own line says it works (docs/adr/doug-0066-background-line.md):
   * this line doesn't say it again.
   */
  workShown?: boolean;
}) {
  const { t } = useTranslation();
  const view = useChannelThreadsView();
  // A run in the thread right now (the list's `working` lags until it refetches): its agent's orbit.
  const liveAgent = useStreams(
    (s) => runsInChannel(s, thread.channelId).find((r) => r.threadId === thread.id && r.status !== "failed")?.agentId,
  );
  const found = thread.state === "open" ? threadWorkState(thread, Boolean(liveAgent)) : null;
  const state = workShown && found === "working" ? null : found;
  const people = thread.participants.flatMap((p) => (p.id && p.type !== "app" ? [{ type: p.type, id: p.id }] : []));
  const at = thread.lastMessage?.createdAt ?? thread.lastActivityAt;
  // A thread a task holds says so where people see it, in the channel (ADR doug-0018).
  const replies = thread.task
    ? t("threads.line.taskReplies", { number: thread.task.number, count })
    : t("threads.line.replies", { count });
  const open = view?.open === thread.id;
  return (
    <OpenThread threadId={thread.id} className="thread-line" pressed={open}>
      <ThreadLineBody
        people={people}
        label={replies}
        work={
          state
            ? {
                state,
                // A return says when it comes ("Retorno às 00:32"), never for how long.
                since:
                  state === "later" || (state === "working" && liveAgent && !thread.working)
                    ? null
                    : (thread.since ?? null),
                agentId: thread.worker ?? liveAgent ?? null,
                laterAt: thread.laterAt ?? null,
              }
            : null
        }
        at={at}
      />
    </OpenThread>
  );
}

/** What a thread's work shows in its line: its state, since when, whose orbit while it works, a return's time. */
export interface ThreadLineWork {
  state: ThreadWorkState;
  since?: string | null;
  agentId?: string | null;
  laterAt?: string | null;
}

/**
 * The words of a thread line (inside `.thread-line`), for a "Responder" thread and a task's conversation alike: who
 * is in it (three framed faces, agents and people one size), the count, what it needs, when it last moved.
 */
export function ThreadLineBody({
  people,
  label,
  work,
  at,
}: {
  people: Actor[];
  label: string;
  work?: ThreadLineWork | null;
  at?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const actors = useActors();
  // While a state shows, how long it has held takes the place of the last reply's time: never two clocks.
  const now = useNow(Boolean(work?.since || work?.laterAt), WORK_TICK_MS);
  const held = work ? workTime(i18n.language, work.since, now) : null;
  return (
    <>
      <span className="thread-line__who" aria-hidden="true">
        <AvatarStack>
          {people.slice(0, 3).map((p) => (
            <ActorAvatar key={actorKey(p)} actor={p} name={actors.name(p)} size="xs" framed />
          ))}
        </AvatarStack>
      </span>
      <b>{label}</b>
      {work && (
        <span className={`thread-line__state thread-line__state--${threadWorkTone(work.state)}`}>
          {work.state === "needsYou" ? (
            <WaitMark still />
          ) : work.state === "working" ? (
            <AgentSpinner agentId={work.agentId} size={14} />
          ) : (
            <Icon name="clock" size={14} className="thread-line__clock" />
          )}
          <span className="thread-line__state-words">
            {threadWorkWord(t, work.state, { at: work.laterAt, locale: i18n.language, now })}
          </span>
        </span>
      )}
      {/* Where the words go to screen readers (a phone-wide window), a return keeps its time in sight. */}
      {work?.state === "later" && work.laterAt && (
        <span className="thread-line__when thread-line__later-at" aria-hidden="true">
          <span className="thread-line__dot">·</span>
          <span className="thread-line__held">{returnClock(t, i18n.language, work.laterAt, now)}</span>
        </span>
      )}
      {(work ? held : at) && (
        <span className="thread-line__when">
          <span className="thread-line__dot" aria-hidden="true">
            ·
          </span>
          {work ? (
            <span className="thread-line__held">{held}</span>
          ) : (
            at && <time dateTime={at}>{relativeTime(t, i18n.language, at)}</time>
          )}
        </span>
      )}
    </>
  );
}

type ThreadReplyingStore = {
  get: (messageId: string) => string;
  subscribe: (listener: () => void) => () => void;
};

const ThreadReplyingContext = createContext<ThreadReplyingStore | null>(null);

/**
 * Single channel-wide `useStreams` subscription indexing replying agents per root `messageId` so timeline rows do
 * not each hold an independent stream listener.
 */
export function ThreadReplyingProvider({ channelId, children }: { channelId: string; children: ReactNode }) {
  const replyingSignature = useStreams((s) => {
    const runs = runsInChannel(s, channelId);
    if (runs.length === 0) return "";
    const byMsg = new Map<string, Set<string>>();
    for (const r of runs) {
      if (!r.threadId || !repliesUnder(r, r.threadId)) continue;
      let set = byMsg.get(r.threadId);
      if (!set) {
        set = new Set();
        byMsg.set(r.threadId, set);
      }
      set.add(r.agentId);
    }
    if (byMsg.size === 0) return "";
    const entries: string[] = [];
    for (const [msgId, set] of byMsg) entries.push(`${msgId}=${[...set].join(",")}`);
    entries.sort();
    return entries.join("\n");
  });
  const nextMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!replyingSignature) return map;
    for (const line of replyingSignature.split("\n")) {
      const eq = line.indexOf("=");
      if (eq > 0) map.set(line.slice(0, eq), line.slice(eq + 1));
    }
    return map;
  }, [replyingSignature]);
  const storeRef = useRef<{
    current: Map<string, string>;
    store: ThreadReplyingStore;
    listeners: Set<() => void>;
  } | null>(null);
  if (!storeRef.current) {
    const listeners = new Set<() => void>();
    const container: { current: Map<string, string>; store: ThreadReplyingStore; listeners: Set<() => void> } = {
      current: nextMap,
      listeners,
      store: {
        get: (messageId) => container.current.get(messageId) ?? "",
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    };
    storeRef.current = container;
  } else {
    storeRef.current.current = nextMap;
  }
  useLayoutEffect(() => {
    const entry = storeRef.current;
    if (!entry) return;
    entry.current = nextMap;
    for (const listener of entry.listeners) listener();
  }, [nextMap]);
  return <ThreadReplyingContext.Provider value={storeRef.current.store}>{children}</ThreadReplyingContext.Provider>;
}

function ThreadReplyingRow({ messageId, agentIds }: { messageId: string; agentIds: string }) {
  const { t } = useTranslation();
  const actors = useActors();
  const openId = useChannelThreadsView()?.open ?? null;
  if (!agentIds) return null;
  const people = agentIds.split(",").map((id) => ({ type: "agent" as const, id }));
  return (
    <OpenThread threadId={messageId} className="thread-line" pressed={openId === messageId}>
      <ThreadLineBody
        people={people}
        label={t("threads.line.replying", {
          count: people.length,
          names: joinNames(
            people.map((p) => actors.name(p)),
            t,
          ),
        })}
      />
    </OpenThread>
  );
}

function ThreadReplyingFromStore({ store, messageId }: { store: ThreadReplyingStore; messageId: string }) {
  const agentIds = useSyncExternalStore(
    store.subscribe,
    () => store.get(messageId),
    () => store.get(messageId),
  );
  return <ThreadReplyingRow messageId={messageId} agentIds={agentIds} />;
}

function ThreadReplyingFallback({ messageId, channelId }: { messageId: string; channelId: string }) {
  const agentIds = useStreams((s) =>
    [
      ...new Set(
        runsInChannel(s, channelId)
          .filter((r) => repliesUnder(r, messageId))
          .map((r) => r.agentId),
      ),
    ].join(","),
  );
  return <ThreadReplyingRow messageId={messageId} agentIds={agentIds} />;
}

/**
 * Under a message in a channel (ADR 0214 / 0261), while its agents answer in a thread and no reply exists yet:
 * "Ada está respondendo na thread", opening the thread. Once a reply lands, the thread's own line takes its place.
 */
export function ThreadReplyingLine({ messageId, channelId }: { messageId: string; channelId: string }) {
  const store = useContext(ThreadReplyingContext);
  if (store) return <ThreadReplyingFromStore store={store} messageId={messageId} />;
  return <ThreadReplyingFallback messageId={messageId} channelId={channelId} />;
}

/**
 * The root of a thread made from a range. In context: "Este trecho virou
 * contexto da thread …" under the range. Moved: the stub "N mensagens
 * movidas para a thread …". Never a normal message.
 */
export function ThreadStartLine({
  message,
  start,
  thread,
}: {
  message: Message;
  start: ThreadStartMeta;
  thread?: ThreadInfo;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const title = thread ? threadTitle(thread) : start.title;
  const moved = thread?.context?.moved ?? start.moved;
  const open = (
    <Button size="sm" variant={moved ? "default" : "ghost"} asChild>
      <OpenThread threadId={message.id}>
        <Icon name="thread" size={16} />
        {t("threads.line.open")}
      </OpenThread>
    </Button>
  );
  if (moved) {
    const count = start.movedCount || thread?.replyCount || start.count;
    return (
      <div className="thread-stub" data-message-id={message.id}>
        <span className="thread-stub__icon" aria-hidden="true">
          <Icon name="thread" size={16} />
        </span>
        <span className="thread-stub__text">
          {t("threads.line.moved", { count, title })}
          <small>
            {t("threads.line.by", {
              name: dir.authorName(message.author, message.meta),
              time: formatTime(i18n.language, message.createdAt),
            })}
          </small>
        </span>
        {open}
      </div>
    );
  }
  // In context: one quiet line, its link as text (the range above stays the conversation).
  return (
    <div className="thread-marker ac-iconline" data-message-id={message.id}>
      <Icon name="link" size={14} />
      <span>{t("threads.line.context", { title })}</span>
      <span aria-hidden="true">·</span>
      <OpenThread className="thread-marker__open" threadId={message.id}>
        {t("threads.line.open")}
      </OpenThread>
    </div>
  );
}

/**
 * A closed thread is one compact line in its channel: "Thread fechada · título · N mensagens". `under`: under its
 * root, which stays (a thread that closed by itself), in place of its replies' line.
 */
export function ClosedThreadLine({ thread, under }: { thread: ThreadInfo; under?: boolean }) {
  const { t } = useTranslation();
  return (
    <div
      className={under ? "thread-closed thread-closed--under" : "thread-closed"}
      {...(under ? {} : { "data-message-id": thread.id })}
    >
      <span className="thread-closed__text ac-iconline">
        <Icon name="check" size={16} />
        <span>{t("threads.line.closed", { title: threadTitle(thread), count: threadMessageCount(thread) })}</span>
      </span>
      <span className="thread-closed__actions">
        <Button variant="link" asChild>
          <OpenThread threadId={thread.id}>{t("threads.line.openShort")}</OpenThread>
        </Button>
        <Button variant="link" asChild>
          <OpenThread threadId={thread.id} reply>
            {t("threads.line.reply")}
          </OpenThread>
        </Button>
      </span>
    </div>
  );
}

/** Under the timeline: archived threads aren't shown here, and where to find them. */
export function ArchivedThreadsNote({ channelId, count }: { channelId: string; count: number }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  if (count === 0) return null;
  return (
    <div className="thread-closed thread-closed--quiet">
      <span className="thread-closed__text ac-iconline">
        <Icon name="archiveBox" size={16} />
        <span>{t("threads.line.archived", { count })}</span>
      </span>
      <span className="thread-closed__actions">
        <Button variant="link" asChild>
          <Link to="/org/$orgId/threads" params={{ orgId: org.id }} search={{ tab: "archived", channel: channelId }}>
            {t("threads.line.see")}
          </Link>
        </Button>
      </span>
    </div>
  );
}

/** The channel header's "Threads (N)": a popover with this channel's threads and their state. */
export function ChannelThreadsButton({
  channelId,
  channelName,
  control,
}: {
  channelId: string;
  channelName: string;
  /**
   * Opened from the conversation's "···" (docs/adr/doug-0055-redesign-vidro.md): no icon of its own, the list opens
   * under an invisible anchor at the header's end.
   */
  control?: { open: boolean; onOpenChange: (open: boolean) => void };
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const actions = useChannelActions();
  const [own, setOwn] = useState(false);
  const open = control?.open ?? own;
  const setOpen = control?.onOpenChange ?? setOwn;
  const list = useChannelThreads(org.id, channelId, "all");
  const archived = useChannelThreads(org.id, channelId, "archived", open);
  const threads = list.data?.threads ?? [];
  const more = Boolean(list.data?.nextCursor);
  const count = more ? t("threads.popover.many", { count: threads.length }) : String(threads.length);
  const archivedCount = archived.data?.threads.length ?? 0;
  const go = (threadId: string) => {
    setOpen(false);
    if (actions?.openThread) actions.openThread(threadId);
    else void navigate({ to: "/org/$orgId/threads/$threadId", params: { orgId: org.id, threadId } });
  };
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="end"
      className="thread-pop"
      label={t("threads.popover.label", { channel: channelName })}
      trigger={
        control ? (
          <span className="vd-pop-anchor" aria-hidden="true" />
        ) : (
          <button
            type="button"
            className="ac-btn ac-btn--ghost ac-btn--icon channel__icon channel__threads"
            aria-label={t("threads.popover.button", { count: threads.length })}
            title={t("threads.popover.title")}
          >
            <Icon name="thread" />
            {threads.length > 0 && <CountBadge className="channel__icon-count">{count}</CountBadge>}
          </button>
        )
      }
    >
      <div className="thread-pop__head">
        <b>{t("threads.popover.in", { channel: channelName })}</b>
        <small>
          {archivedCount > 0
            ? t("threads.popover.countArchived", { count: threads.length, archived: archivedCount })
            : threads.length}
        </small>
      </div>
      {threads.length === 0 && <p className="thread-pop__empty">{t("threads.popover.empty")}</p>}
      <div className="thread-pop__list">
        {threads.map((thread) => (
          <button key={thread.id} type="button" className="thread-pop__row ac-mediarow" onClick={() => go(thread.id)}>
            <span className="ac-mediarow__face">
              <span className="thread-kind" aria-hidden="true">
                <Icon name="thread" size={14} />
              </span>
            </span>
            <span className="ac-mediarow__head thread-pop__name">
              <b>{threadTitle(thread)}</b>
            </span>
            <span className="ac-mediarow__end">
              <ThreadStatusChip thread={thread} />
            </span>
            <small className="ac-mediarow__body thread-pop__sub">
              {t("threads.messages", { count: threadMessageCount(thread) })} ·{" "}
              {relativeTime(t, i18n.language, thread.lastActivityAt)}
            </small>
          </button>
        ))}
      </div>
      {/* TODO(missions): "Nova missão aqui" goes in this footer when missions land (ADR 0029 §3). */}
      <div className="thread-pop__foot">
        <Button size="sm" asChild>
          <Link
            to="/org/$orgId/threads"
            params={{ orgId: org.id }}
            search={{ channel: channelId }}
            onClick={() => setOpen(false)}
          >
            {t("threads.popover.seeAll")}
            <Icon name="chevronRight" size={16} />
          </Link>
        </Button>
      </div>
    </Popover>
  );
}
