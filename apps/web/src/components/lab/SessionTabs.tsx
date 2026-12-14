/*
 * The lab's session tabs in a conversation's header (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26), on
 * production's conversation sessions (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-12-10): the
 * conversation's sessions as a browser's tabs. Each tab is a chain of sessions (`sessionRootKey`), so going to one
 * reopens its latest session and the tabs keep their order; "+" opens a new one at the end; "×" closes a tab (the one in
 * front gives way to its right neighbour, else its left), nothing is deleted and a closed tab with anything in it is
 * listed under "⌄", which opens it again as a tab. Which tabs are open is kept on this device. A tab's menu (a right
 * click, the menu key) renames it for everyone in the conversation (addendum 2026-12-11), as F2 and a double click do,
 * and closes it. A server without sessions shows none of it.
 */
import {
  type ConversationSession,
  SESSION_TITLE_MAX,
  sessionOfRun,
  sessionTitle,
  useBotsUsage,
  useMessages,
  useRenameSession,
  useReopenSession,
  useSessions,
  useStartSession,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { formatShortDate } from "@talos/client/lib/format";
import { sessionFresh } from "@talos/client/lib/session-fresh";
import {
  closeSessionTab,
  FIRST_SESSION_KEY,
  openSessionTab,
  resolveSessionTabs,
  type SessionTab,
  sessionRootKey,
} from "@talos/client/lib/session-tabs";
import { usageLine } from "@talos/client/lib/usage";
import { Icon, Menu, MenuItem } from "@talos/ui";
import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { RenameField } from "@/components/RenameField";
import { type MenuEntry, openContextMenu } from "@/lib/context-menu";
import { storedSessionTabs, storeSessionTabs } from "@/lib/session-tabs-store";
import { useToast } from "@/lib/toast";
import { useStreams } from "@/realtime/context";
import { useOrg } from "../org-context";

/** A run at work: an inactive tab it belongs to shows a dot. */
const AT_WORK = new Set(["running", "queued", "thinking", "waiting_approval"]);

const sameKeys = (a: readonly string[] | null, b: readonly string[]) =>
  a !== null && a.length === b.length && a.every((k, i) => k === b[i]);

export function SessionTabs({ channelId, name }: { channelId: string; name: string }) {
  // A conversation's tabs are its own: another conversation starts from what it kept.
  return <SessionTabStrip key={channelId} channelId={channelId} name={name} />;
}

function SessionTabStrip({ channelId, name }: { channelId: string; name: string }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const toast = useToast();
  const userId = me.user.id;
  const sessions = useSessions(org.id, channelId);
  const loaded = useMessages(org.id, channelId, true).data;
  const start = useStartSession(org.id, channelId);
  const reopen = useReopenSession(org.id, channelId);
  const rename = useRenameSession(org.id, channelId);
  // The tab whose name is being typed, by its key.
  const [renaming, setRenaming] = useState<string | null>(null);
  const [kept, setKept] = useState<string[] | null>(() => storedSessionTabs(userId, org.id, channelId));
  // The tab in front being closed: left out while the switch away from it is on its way.
  const [closing, setClosing] = useState<string | null>(null);
  const list = useMemo(() => sessions.data ?? [], [sessions.data]);
  const { tabs, closed, openKeys, currentRoot } = useMemo(
    () => resolveSessionTabs({ sessions: list, storedKeys: kept, closing }),
    [list, kept, closing],
  );
  const [closedMenuOpen, setClosedMenuOpen] = useState(false);
  const bots = useBotsUsage(org.id, channelId, { enabled: closedMenuOpen && closed.length > 0 });

  const keep = (keys: string[]) => {
    setKept(keys);
    storeSessionTabs(userId, org.id, channelId, keys);
  };
  // What the server says now (a "+", another device, a tab gone) is kept once the list was read.
  useEffect(() => {
    if (!sessions.data || sameKeys(kept, openKeys)) return;
    setKept(openKeys);
    storeSessionTabs(userId, org.id, channelId, openKeys);
  }, [sessions.data, kept, openKeys, userId, org.id, channelId]);

  // The runs at work here, as one string so the selector is stable.
  const runIds = useStreams((s) =>
    Object.values(s.runs)
      .filter((r) => r.channelId === channelId && !r.threadId && AT_WORK.has(r.status))
      .map((r) => r.runId)
      .sort()
      .join(","),
  );
  const busyRoots = useMemo(() => {
    const roots = new Set<string>();
    for (const runId of runIds ? runIds.split(",") : []) {
      const home = sessionOfRun(list, runId);
      const full = home && list.find((s) => s.id === home.id && s.startedAt === home.startedAt);
      if (full) roots.add(sessionRootKey(full, list));
    }
    return roots;
  }, [runIds, list]);

  // Past the width the tabs scroll sideways: a soft fade on the side that has more.
  const stripRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ start: false, end: false });
  const tabKeys = openKeys.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the tabs change.
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const read = () => {
      const startMore = el.scrollLeft > 1;
      const endMore = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setMore((now) => (now.start === startMore && now.end === endMore ? now : { start: startMore, end: endMore }));
    };
    read();
    el.addEventListener("scroll", read, { passive: true });
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    watch?.observe(el);
    return () => {
      el.removeEventListener("scroll", read);
      watch?.disconnect();
    };
  }, [tabKeys]);
  // The tab in front stays in sight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at again when the tab in front or the tabs change.
  useLayoutEffect(() => {
    const active = stripRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    active?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [currentRoot, tabKeys]);

  if (!api.sessions) return null;

  const current = list.find((s) => s.current) ?? null;
  const fresh = sessionFresh(current, loaded);
  // A switch of tab shows at once and goes to the server in order (`useReopenSession`): only a "+" on its way holds.
  const busy = start.isPending;
  const failed = (e: unknown) => toast.show(errorText(t, e), "error");
  const titleOf = (tab: SessionTab) => {
    const s = tab.session;
    if (!s) return t("lab.sessionFirst");
    if ((tab.current ? fresh : tab.isEmpty) && !s.name) return t("lab.sessionNew");
    return (
      sessionTitle(s)?.trim() || (tab.rootKey === FIRST_SESSION_KEY ? t("lab.sessionFirst") : t("lab.sessionUntitled"))
    );
  };
  const listTitle = (s: ConversationSession) =>
    sessionTitle(s)?.trim() || (s.id === null ? t("lab.sessionFirst") : t("lab.sessionUntitled"));
  // A lone tab closes only when it is an empty new one and there is somewhere to go back to.
  const closable = tabs.length > 1 || (tabs.length === 1 && fresh && closed.length > 0);

  const goTo = (tab: SessionTab) => {
    if (tab.current || !tab.session || busy) return;
    reopen.mutate(tab.session.id, { onError: failed });
  };
  const close = (tab: SessionTab) => {
    if (!closable || busy) return;
    const { openKeys: rest, next } = closeSessionTab(openKeys, tab.rootKey, currentRoot);
    if (!tab.current) {
      keep(rest);
      return;
    }
    const nextTab = next ? tabs.find((x) => x.rootKey === next) : undefined;
    const target = nextTab?.session ?? (next ? null : (closed[0] ?? null));
    if (!target) return;
    const before = openKeys;
    keep(nextTab ? rest : openSessionTab(rest, sessionRootKey(target, list)));
    setClosing(tab.rootKey);
    reopen.mutate(target.id, {
      onError: (e) => {
        keep(before);
        failed(e);
      },
      onSettled: () => setClosing(null),
    });
  };
  // A tab is named once it has a session (a conversation that never had a boundary has none to name).
  const nameable = (tab: SessionTab) => Boolean(tab.session && api.sessions?.rename);
  const named = (tab: SessionTab, typed: string | null) => {
    setRenaming(null);
    const s = tab.session;
    if (typed === null || !s) return;
    const next = typed.replace(/\s+/g, " ").trim();
    // Unchanged: nothing to ask. Blank gives a named tab back its first line.
    if (next === (sessionTitle(s)?.trim() ?? "") && (next !== "" || !s.name)) return;
    rename.mutate({ sessionId: s.id, title: next }, { onError: failed });
  };
  const menuOf = (tab: SessionTab): MenuEntry[] => [
    ...(nameable(tab)
      ? [
          {
            kind: "item" as const,
            id: "rename",
            label: t("lab.sessionRename"),
            icon: "edit" as const,
            run: () => setRenaming(tab.rootKey),
          },
        ]
      : []),
    ...(closable
      ? [
          {
            kind: "item" as const,
            id: "close",
            label: t("lab.sessionCloseTab"),
            icon: "close" as const,
            disabled: busy,
            run: () => close(tab),
          },
        ]
      : []),
  ];
  /** `opener`: the tab the keys were on, which gets them back when the menu closes. */
  const openMenu = (tab: SessionTab, x: number, y: number, opener?: HTMLElement) => {
    const entries = menuOf(tab);
    if (entries.length) openContextMenu(x, y, entries, undefined, opener);
  };
  const newTab = () =>
    start.mutate(undefined, {
      onSuccess: ({ session }) => {
        if (session) keep(openSessionTab(openKeys, sessionRootKey(session, [session])));
        document.querySelector<HTMLTextAreaElement>(".ac-composer textarea")?.focus();
      },
      onError: failed,
    });
  const onStripKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const all = [...(stripRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    if (all.length === 0) return;
    const at = all.indexOf(document.activeElement as HTMLElement);
    const from = at < 0 ? all.findIndex((el) => el.getAttribute("aria-selected") === "true") : at;
    const to =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? all.length - 1
          : (from + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length;
    e.preventDefault();
    all[to]?.focus();
  };
  const newLabel = t("lab.sessionNewWith", { name });

  return (
    <div className="lab-sessions">
      <div
        ref={stripRef}
        className="lab-sessions__strip"
        role="tablist"
        aria-label={t("lab.sessionsTabs")}
        data-more-start={more.start || undefined}
        data-more-end={more.end || undefined}
        onKeyDown={onStripKey}
      >
        {tabs.map((tab) => {
          const title = titleOf(tab);
          const working = !tab.current && busyRoots.has(tab.rootKey);
          return (
            <div
              key={tab.rootKey}
              className="lab-sessions__tab"
              role="presentation"
              data-active={tab.current || undefined}
            >
              {renaming === tab.rootKey && tab.session ? (
                <span className="lab-sessions__select" data-renaming="">
                  <Icon name="thread" size={16} />
                  <RenameField
                    name={sessionTitle(tab.session)?.trim() ?? ""}
                    label={t("lab.sessionRenameLabel")}
                    className="lab-sessions__rename"
                    maxLength={SESSION_TITLE_MAX}
                    minSize={8}
                    onDone={(typed) => named(tab, typed)}
                  />
                </span>
              ) : (
                <button
                  type="button"
                  role="tab"
                  className="lab-sessions__select"
                  aria-selected={tab.current}
                  tabIndex={tab.current ? 0 : -1}
                  title={title}
                  onClick={() => goTo(tab)}
                  onMouseDown={(e) => {
                    if (e.button === 1) e.preventDefault();
                  }}
                  onAuxClick={(e) => {
                    if (e.button !== 1 || !closable) return;
                    e.preventDefault();
                    close(tab);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openMenu(tab, e.clientX, e.clientY);
                  }}
                  onDoubleClick={() => nameable(tab) && setRenaming(tab.rootKey)}
                  onKeyDown={(e) => {
                    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
                      e.preventDefault();
                      const r = e.currentTarget.getBoundingClientRect();
                      openMenu(tab, r.left, r.bottom, e.currentTarget);
                    } else if (e.key === "F2" && nameable(tab)) {
                      e.preventDefault();
                      setRenaming(tab.rootKey);
                    }
                  }}
                >
                  <Icon name="thread" size={16} />
                  {working && <span className="lab-sessions__dot" aria-hidden="true" />}
                  <span className="lab-sessions__title">{title}</span>
                </button>
              )}
              {closable && (
                <button
                  type="button"
                  className="lab-sessions__close"
                  aria-label={`${t("lab.sessionCloseTab")}: ${title}`}
                  title={t("lab.sessionCloseTab")}
                  tabIndex={tab.current ? 0 : -1}
                  disabled={busy}
                  onClick={() => close(tab)}
                >
                  <Icon name="close" size={14} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="lab-sessions__btn"
        aria-label={newLabel}
        title={fresh ? t("lab.sessionAlreadyNew") : newLabel}
        disabled={fresh || busy}
        onClick={newTab}
      >
        <Icon name="plus" size={18} />
      </button>
      {closed.length > 0 && (
        <Menu
          align="start"
          label={t("lab.sessions")}
          onOpenChange={setClosedMenuOpen}
          trigger={
            <button
              type="button"
              className="lab-sessions__btn"
              aria-label={t("lab.sessions")}
              title={t("lab.sessions")}
            >
              <Icon name="chevronDown" size={18} />
            </button>
          }
        >
          {bots.data?.bots.map((bot) => {
            const amount = usageLine(t, i18n.language, bot.usage);
            return amount ? (
              <div key={bot.agentId} className="lab-sessions__bot">
                <b>{bot.name}</b> · {amount} · {t("usageSummary.last7Days")}
              </div>
            ) : null;
          })}
          {closed.map((s) => (
            <MenuItem
              key={s.id ?? "first"}
              icon="thread"
              description={formatShortDate(i18n.language, s.startedAt)}
              onSelect={() => {
                keep(openSessionTab(openKeys, sessionRootKey(s, list)));
                reopen.mutate(s.id, { onError: failed });
              }}
            >
              {listTitle(s)}
            </MenuItem>
          ))}
        </Menu>
      )}
    </div>
  );
}
