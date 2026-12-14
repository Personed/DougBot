import type { Channel } from "@talos/client";
import { keys } from "@talos/client/boot";
import { QueryClientContext } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import {
  Activity,
  Component,
  createContext,
  createRef,
  lazy,
  memo,
  type ReactNode,
  Suspense,
  useContext,
  useMemo,
  useState,
} from "react";
import { ChannelSkeleton } from "@/chat/ChannelSkeleton";

/**
 * The last conversations opened stay mounted, out of sight, so going back to one is a switch and not a new page: its
 * messages, its scroll, its draft and what was open in it are where they were. Each one waits in React's `Activity`
 * hidden: its effects are cleaned up (no shortcut, read mark, live subscription or window title of a conversation not
 * on screen) and its state and DOM stay. Only channels' own page (`/org/$orgId/c/$channelId`); the pool belongs to one
 * workspace and starts empty in another.
 *
 * The page reads some things once, as it opens: where to open (the last read message, with its line, ADR 0108's
 * `openAt`), a search hit carried over, a thread or an agent the address names. So a conversation comes back warm
 * only on a plain return (an address with nothing after it) to one with nothing unread; any other arrival makes it
 * again, as opening it always did. One left with something open over it in the page's `<body>` (a side panel, a menu,
 * a dialog) isn't kept: a hidden conversation holds nothing outside its place, where a look-up of the open panel
 * would find it.
 */

/** The channel's page, as its route names it. */
export const CHANNEL_ROUTE_ID = "/org/$orgId/c/$channelId";
/** How many conversations stay mounted, the one on screen included. */
export const KEPT_CHANNELS = 4;

export const loadChannelPage = () => import("@/pages/ChannelPage");
export const LazyChannelPage = lazy(() => loadChannelPage().then((m) => ({ default: m.ChannelPage })));

/** A conversation in the pool, with what its address asked of it when it was last on screen. */
export interface KeptChannel {
  channelId: string;
  /** `?m=`: open at this message. */
  focusMessageId?: string;
  /** `?adjust=`: "Ajustar trecho" for this thread. */
  adjustThreadId?: string;
  /** How many times it was made again on arriving: its key, so a new one replaces it. */
  gen?: number;
}

const sameChannel = (a: KeptChannel, b: KeptChannel) =>
  a.channelId === b.channelId && a.focusMessageId === b.focusMessageId && a.adjustThreadId === b.adjustThreadId;

/**
 * The pool with `open` on screen: the most recent first, at most `limit`, the oldest let go. `fresh`: it arrives in a
 * way the page must open anew for, so a kept one is made again (a new `gen`). The same pool (by identity) when nothing
 * changed.
 */
export function keepChannel(
  pool: readonly KeptChannel[],
  open: KeptChannel,
  limit: number = KEPT_CHANNELS,
  fresh = false,
): readonly KeptChannel[] {
  const first = pool[0];
  if (!fresh && first && sameChannel(first, open) && pool.length <= limit) return pool;
  const kept = pool.find((c) => c.channelId === open.channelId);
  const gen = (kept?.gen ?? 0) + (fresh && kept ? 1 : 0);
  const rest = pool.filter((c) => c.channelId !== open.channelId);
  return [{ ...open, gen }, ...rest].slice(0, Math.max(1, limit));
}

/** The channel on screen, as one string (the router's state changes on every navigation; this only when it does). */
function openKey(matches: ReadonlyArray<{ routeId: string; params: unknown; search: unknown }>): string {
  const match = matches.find((m) => m.routeId === CHANNEL_ROUTE_ID);
  if (!match) return "";
  const channelId = (match.params as { channelId?: string }).channelId;
  if (!channelId) return "";
  const search = (match.search ?? {}) as Record<string, unknown>;
  // Nothing after the address: a plain return. A message, a range, a thread, an agent, a session…: an arrival.
  const plain = Object.values(search).every((v) => v === undefined);
  return JSON.stringify([
    channelId,
    typeof search.m === "string" ? search.m : null,
    typeof search.adjust === "string" ? search.adjust : null,
    plain,
  ]);
}

function channelOfKey(key: string): { open: KeptChannel; plain: boolean } | null {
  if (!key) return null;
  const [channelId, m, adjust, plain] = JSON.parse(key) as [string, string | null, string | null, boolean];
  return {
    open: {
      channelId,
      ...(m ? { focusMessageId: m } : {}),
      ...(adjust ? { adjustThreadId: adjust } : {}),
    },
    plain,
  };
}

/** Something unread or a mention in the channel, as the cached list says. */
function unreadIn(list: Channel[] | undefined, channelId: string): boolean {
  const c = list?.find((x) => x.id === channelId);
  return Boolean(c && ((c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0));
}

const KeptContext = createContext(false);

/** Whether the conversations' pool draws the channel's page: its route then draws only what goes over it. */
export const useChannelsKept = () => useContext(KeptContext);

const defaultPage = (c: KeptChannel) => (
  <Suspense fallback={<ChannelSkeleton delayMs={0} />}>
    <LazyChannelPage channelId={c.channelId} focusMessageId={c.focusMessageId} adjustThreadId={c.adjustThreadId} />
  </Suspense>
);

/**
 * One conversation's page, drawn again only when its own entry changes: a hidden one keeps its entry (the same object)
 * while others open, so it isn't redrawn in the background on every navigation.
 */
const KeptPage = memo(function KeptPage({
  channel,
  page,
}: {
  channel: KeptChannel;
  page: (c: KeptChannel) => ReactNode;
}) {
  return page(channel);
});

/**
 * Around the workspace's pages (its `Outlet`): the pages first, then the kept conversations, the one on screen first
 * in the document so anything that looks one up finds it before the hidden ones.
 */
export function KeptChannels({
  orgId,
  children,
  page = defaultPage,
  limit = KEPT_CHANNELS,
  unread,
}: {
  orgId: string;
  children?: ReactNode;
  /** Draws one conversation (the channel's page; a test's stand-in). */
  page?: (c: KeptChannel) => ReactNode;
  limit?: number;
  /** Whether a channel has something unread (by default the cached channel list says). */
  unread?: (channelId: string) => boolean;
}) {
  const queryClient = useContext(QueryClientContext);
  const key = useRouterState({ select: (s) => openKey(s.matches) });
  const arrival = useMemo(() => channelOfKey(key), [key]);
  const open = arrival?.open ?? null;
  const [kept, setKept] = useState<{ orgId: string; pool: readonly KeptChannel[]; shown: string | null }>(() => ({
    orgId,
    pool: open ? keepChannel([], open, limit) : [],
    shown: open?.channelId ?? null,
  }));
  // Another workspace: none of this one's conversations.
  const same = kept.orgId === orgId;
  let pool = same ? kept.pool : [];
  const shown = open?.channelId ?? null;
  if (arrival && open) {
    // Arriving (it wasn't the one on screen): warm only on a plain return to nothing unread.
    const arriving = (same ? kept.shown : null) !== open.channelId;
    const hasUnread = unread
      ? unread(open.channelId)
      : unreadIn(queryClient?.getQueryData<Channel[]>(keys.channels(orgId)), open.channelId);
    pool = keepChannel(pool, open, limit, arriving && (!arrival.plain || hasUnread));
  }
  // Settled in this render, before anything is drawn: the conversation opened shows in the same commit.
  if (!same || kept.pool !== pool || kept.shown !== shown) setKept({ orgId, pool, shown });
  const letGo = (channelId: string) =>
    setKept((now) => ({
      ...now,
      pool: now.pool.filter((c) => c.channelId !== channelId || c.channelId === now.shown),
    }));
  return (
    <KeptContext.Provider value={true}>
      {children}
      {pool.map((c) => (
        <KeptConversation
          key={`${orgId}:${c.channelId}:${c.gen ?? 0}`}
          shown={open?.channelId === c.channelId}
          onLeftOpen={() => letGo(c.channelId)}
        >
          <KeptPage channel={c} page={page} />
        </KeptConversation>
      ))}
    </KeptContext.Provider>
  );
}

interface Scrolled {
  el: Element;
  top: number;
  /** It was at its end: it goes back to its end, under what arrived meanwhile. */
  end: boolean;
}

/** What scrolls in a conversation: its messages, and a page's own column. */
const SCROLLERS = ".channel__messages, [data-keep-scroll]";
/** Within this of its end, a list is at its end. */
const END_SLACK = 2;
const ownHidden = new WeakMap<Element, { ariaHidden: string | null; inert: boolean }>();

/** What `Activity` hid in the page's `<body>`: a hidden conversation's panels, menus and dialogs. */
function hiddenInBody(doc: Document | undefined): Element[] {
  if (!doc?.body) return [];
  return [...doc.body.children].filter(
    (el) =>
      el instanceof HTMLElement &&
      el.style.display === "none" &&
      el.style.getPropertyPriority("display") === "important",
  );
}

/**
 * One kept conversation: hidden, out of the accessibility tree and out of reach (`display: none` by `Activity`, then
 * `inert` and `aria-hidden`), its scroll put back when it shows again. Two empty `<template>`s (no box, never a flex
 * item) mark where its nodes are, since the page's own nodes sit straight in the work area, whose styles count on it.
 */
class KeptConversation extends Component<{ shown: boolean; onLeftOpen: () => void; children: ReactNode }> {
  private readonly start = createRef<HTMLTemplateElement>();
  private readonly end = createRef<HTMLTemplateElement>();
  private scrolled: Scrolled[] = [];
  private bodyBefore = new Set<Element>();

  /** Its own top-level nodes, between the two marks. */
  private nodes(): Element[] {
    const out: Element[] = [];
    const stop = this.end.current;
    for (let n = this.start.current?.nextElementSibling ?? null; n && n !== stop; n = n.nextElementSibling) out.push(n);
    return out;
  }

  /** Read before the commit hides it: a hidden element has no scroll to read. */
  override getSnapshotBeforeUpdate(prev: { shown: boolean }) {
    if (prev.shown && !this.props.shown) {
      this.bodyBefore = new Set(hiddenInBody(this.start.current?.ownerDocument));
      this.scrolled = [];
      for (const node of this.nodes()) {
        for (const el of [node, ...node.querySelectorAll(SCROLLERS)]) {
          if (el.scrollHeight <= el.clientHeight) continue;
          const end = el.scrollHeight - el.clientHeight - el.scrollTop <= END_SLACK;
          this.scrolled.push({ el, top: el.scrollTop, end });
        }
      }
    }
    return null;
  }

  override componentDidMount() {
    this.mark();
  }

  override componentDidUpdate(prev: { shown: boolean }) {
    this.mark();
    if (prev.shown && !this.props.shown) {
      // Something of its own was open in `<body>` and is hidden there now: let it go instead.
      const left = hiddenInBody(this.start.current?.ownerDocument).some((el) => !this.bodyBefore.has(el));
      this.bodyBefore.clear();
      if (left) this.props.onLeftOpen();
    }
    if (!prev.shown && this.props.shown) {
      // After the page's own layout effects: what it was reading is where it was, the end still its end.
      for (const { el, top, end } of this.scrolled) {
        if (!el.isConnected) continue;
        el.scrollTop = end ? el.scrollHeight : top;
      }
      this.scrolled = [];
    }
  }

  private mark() {
    const hidden = !this.props.shown;
    for (const node of this.nodes()) {
      const before = ownHidden.get(node);
      if (hidden && !before) {
        ownHidden.set(node, { ariaHidden: node.getAttribute("aria-hidden"), inert: node.hasAttribute("inert") });
        node.setAttribute("inert", "");
        node.setAttribute("aria-hidden", "true");
      } else if (!hidden && before) {
        ownHidden.delete(node);
        if (!before.inert) node.removeAttribute("inert");
        if (before.ariaHidden === null) node.removeAttribute("aria-hidden");
        else node.setAttribute("aria-hidden", before.ariaHidden);
      }
    }
  }

  override render() {
    return (
      <>
        <template ref={this.start} data-kept-conversation="" />
        <Activity mode={this.props.shown ? "visible" : "hidden"}>{this.props.children}</Activity>
        <template ref={this.end} />
      </>
    );
  }
}
