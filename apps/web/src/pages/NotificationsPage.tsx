import {
  type Agent,
  type AppNotification,
  dropNotification,
  keys,
  type Member,
  type NotificationActor,
  type NotificationFilter,
  useAiStatus,
  useApi,
  useApproval,
  useApprovals,
  useChannels,
  useNotificationAction,
  useNotificationBulkPending,
  useNotificationCount,
  useNotificationReply,
  useNotifications,
  useTaskConversation,
  useThreadMessages,
  useWhatsAppChatAgent,
} from "@talos/client";
import { labShape } from "@talos/client/boot";
import { approvalCardItems } from "@talos/client/lib/approval-card";
import { cleanNotificationApprovalTitle, isCodeApprovalTitle } from "@talos/client/lib/approval-lead";
import { approvalOriginWords } from "@talos/client/lib/approval-origin";
import { approvalTitle, publicationFacts } from "@talos/client/lib/approval-words";
import { appCreatedLine } from "@talos/client/lib/apps";
import { channelTitle } from "@talos/client/lib/channel-name";
import {
  approvalAsks,
  type DecisionFilter,
  decisionKindOf,
  inDecisionFilter,
  matchesQuery,
  notificationTexts,
} from "@talos/client/lib/decisions";
import { deviceNoticeOf } from "@talos/client/lib/devices";
import { errorText, restrictionLine } from "@talos/client/lib/errors";
import { daysBetween, formatShortDate, formatTime, namesText } from "@talos/client/lib/format";
import { agentGrammar, isFeminineName } from "@talos/client/lib/grammar";
import { plainLine } from "@talos/client/lib/markdown";
import { mediaKindOf, mediaWord, messageMediaOf, textOrMedia } from "@talos/client/lib/media";
import { latestText } from "@talos/client/lib/message-body";
import {
  allItems,
  askersOf,
  canClearAll,
  channelOf,
  groupByDay,
  headlineNames,
  isExpandable,
  MENTION_RE,
  NOTIFICATION_FILTERS,
  opensConnectAi,
  replyTarget,
  restrictionOf,
  runFailedGroupOf,
  snoozeTimes,
  sortWaiting,
  stepCells,
  teamWatchOf,
  WIDGET_NOTICES,
  widgetNoticeOf,
  workspaceHeadline,
} from "@talos/client/lib/notifications";
import { usageLimitLine } from "@talos/client/lib/person-usage";
import { routineNotificationWords } from "@talos/client/lib/routine-view";
import { secretNoticeLine } from "@talos/client/lib/secret-requests";
import { shownName } from "@talos/client/lib/shown-name";
import { usageCapNoticeLine } from "@talos/client/lib/usage-caps";
import {
  Button,
  Chip,
  cx,
  DougFace,
  EmptyState,
  GroupHeading,
  Icon,
  type IconName,
  Kbd,
  Locked,
  Mention,
  Menu,
  MenuHeading,
  MenuItem,
  modKey,
  PageHeader,
  PlanStrip,
  prefersReducedMotion,
  Segmented,
  Spinner,
} from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import {
  Fragment,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AdminAskActions } from "@/components/AdminAsk";
import { ApprovalAsk, ApprovalGroupAsk } from "@/components/ApprovalAsk";
import { useConnectAi } from "@/components/ConnectAi";
import { DeviceNoticeActions, deviceNoticeLine } from "@/components/devices/DeviceNotice";
import { ErrorState, LoadingCards } from "@/components/Loading";

import { useNotificationHref, useNotificationOpener } from "@/components/NotificationOpen";
import { type Dir, Face, Headline, joinerOf, nameOf, SystemFace, sayWords } from "@/components/NotificationParts";
import { useOrg } from "@/components/org-context";
import { UsageLimitActions } from "@/components/PeopleUsage";
import { ClientChanges } from "@/components/portal/ClientChanges";
import { AllowTalkButton } from "@/components/ReachLines";
import { RequestCard, RequestChoices, RequestKeys } from "@/components/RequestCard";
import { ChangeRequestCard } from "@/components/RightHandCards";
import { colorOf, prepareBurst } from "@/components/Sky";
import { WidgetNoticeActions, widgetNoticeLine } from "@/components/widgets/WidgetNotice";
import { useDecisionsCount } from "@/hooks/useDecisionsCount";
import { useDirectory } from "@/hooks/useDirectory";
import { matchesNow } from "@/hooks/useMatchMedia";
import { lookOf } from "@/lib/look";
import { useToast } from "@/lib/toast";
import { useLiveStore } from "@/realtime/context";
import { ApproveButton } from "./approvals-helpers";
import {
  approvalPictureId,
  DECISION_FILTER_LABELS,
  DecisionLead,
  DecisionsHead,
  TeamIdeas,
  usePictureUrl,
} from "./Decisions";
import "./notifications.css";

/** Where an item's actions are a row under it, shown by a tap (notifications.css). */
const NARROW = "(max-width: 720px)";

/** An agent stopped this long on my answer is late (the chip turns to attention). */
const LATE_MS = 20 * 60_000;
/** The exit: slide out, then fold the space (approvals use the same timing). */
const LEAVE_MS = 450;

type SnoozeChoice = "hour" | "tomorrow" | "nextWeek";

/** "agora", "há 25 min", "há 2 h", "ontem 18:02", "sex 14:20", "12 out". */
function whenText(t: TFunction, locale: string, iso: string, now = new Date()) {
  const diff = now.getTime() - new Date(iso).getTime();
  if (diff < 60_000) return t("common.now");
  if (diff < 3_600_000) return t("format.minutesAgo", { count: Math.floor(diff / 60_000) });
  const days = daysBetween(iso, now);
  if (days <= 0) return t("format.hoursAgo", { count: Math.floor(diff / 3_600_000) });
  if (days === 1) return t("format.yesterdayAt", { time: formatTime(locale, iso) });
  if (days < 7)
    return `${new Intl.DateTimeFormat(locale, { weekday: "short" }).format(new Date(iso))} ${formatTime(locale, iso)}`;
  return formatShortDate(locale, iso);
}

/** "25 min", "2 h" (how long something has waited). */
function durationText(t: TFunction, ms: number) {
  if (ms < 3_600_000) return t("format.inMinutes", { count: Math.max(1, Math.floor(ms / 60_000)) });
  if (ms < 2 * 86_400_000) return t("format.inHours", { count: Math.floor(ms / 3_600_000) });
  return t("format.inDays", { count: Math.floor(ms / 86_400_000) });
}

/** A snippet with @mentions: mine highlighted, the workspace's others in bold, anyone else's as typed. */
function Snippet({ text, mine }: { text: string; mine: string | null }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const parts = text.split(MENTION_RE);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          mine && p.slice(1).toLowerCase() === mine.toLowerCase() ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: positional pieces of one text
            <Mention key={i}>{p}</Mention>
          ) : dir.mentionName(p.slice(1)) ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: positional pieces of one text
            <b key={i}>{p}</b>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: positional pieces of one text
            <Fragment key={i}>{p}</Fragment>
          )
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: positional pieces of one text
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}

/** Where it happened, its icon and words, unless the headline says it. */
function sourceOf(t: TFunction, n: AppNotification, channelName: (id: string) => string): [IconName, string] | null {
  const s = n.source;
  const channel = channelOf(n);
  // Agents failing in many conversations: each says its own when the row opens. Several skipped catch-ups open
  // the agent's queue, which lists where each was.
  if (runFailedGroupOf(n) || (n.kind === "catch_up_closed" && n.count > 1)) return null;
  let icon: IconName = "channel";
  let label = "";
  const device = deviceNoticeOf(n);
  if (device) [icon, label] = [device.phoneId ? "phone" : "computer", t("devices.notice.source")];
  else if (WIDGET_NOTICES.has(n.kind)) [icon, label] = ["grid", t("notifications.source.dashboard")];
  else if (n.kind === "approval") [icon, label] = ["shield", t("notifications.source.approval")];
  else if (n.kind === "approval_cover" || n.kind === "right_hand_paused")
    [icon, label] = ["approve", t("settings.section.approvals")];
  // A request opens People › Convites, where it is answered (ADR 0184); someone who joined, Members.
  else if (n.kind === "join_request") [icon, label] = ["mail", t("settings.section.invites")];
  else if (n.kind === "invitation_accepted") [icon, label] = ["members", t("notifications.source.members")];
  else if (n.kind === "composio_limit") [icon, label] = ["wallet", t("notifications.source.usage")];
  else if (n.kind === "wallet_credits") [icon, label] = ["wallet", t("wallet.title")];
  else if (n.kind === "ai_governance") [icon, label] = ["shield", t("settings.section.governance")];
  else if (n.kind === "skill_update") [icon, label] = ["book", t("skills.title")];
  else if (
    n.kind === "machine_connected" ||
    n.kind === "computer_ready" ||
    n.kind === "computer_disk_full" ||
    n.kind === "computer_no_chrome" ||
    n.kind === "desktop_taken" ||
    (n.kind === "browser_handoff" && s.screen === "desktop")
  )
    [icon, label] = ["computer", t("notifications.source.machine")];
  else if (n.kind === "team_watch") {
    // Where it is fixed: the plans, the agent's budget, the computers, the connections.
    const cause = teamWatchOf(n)?.cause;
    if (cause === "sign_in" || cause === "budget_out" || cause === "budget_low")
      [icon, label] = ["bulb", t("settings.section.usage")];
    else if (cause === "computer") [icon, label] = ["computer", t("notifications.source.machine")];
    else if (cause) [icon, label] = ["plug", t("settings.section.connectors")];
  } else if (n.kind === "whatsapp_needs_person") [icon, label] = ["phone", "WhatsApp"];
  else if (n.kind === "plan_lent" || n.kind === "plan_serves" || n.kind === "ai_limit")
    [icon, label] = ["bulb", t("settings.section.usage")];
  else if (n.kind === "plan_model_dropped") [icon, label] = ["bulb", t("brain.title")];
  else if (n.kind === "browser_handoff") [icon, label] = ["globe", t("notifications.source.browser")];
  else if (s.issueNumber != null)
    [icon, label] = ["issues", t("notifications.source.issue", { number: s.issueNumber })];
  else if (n.kind === "mission_finished" || n.kind === "mission_stopped")
    [icon, label] = ["flag", t("notifications.source.mission")];
  else if (n.kind.startsWith("routine_")) [icon, label] = ["routines", t("notifications.source.routine")];
  else if (n.kind === "dm" || s.dmId) [icon, label] = ["person", t("notifications.source.dm")];
  else if (s.threadId) {
    const name = channel ? channelName(channel) : "";
    [icon, label] = [
      "thread",
      name && !headlineNames(n, name)
        ? t("notifications.source.thread", { channel: name })
        : t("notifications.source.threadOnly"),
    ];
  } else if (channel && channelName(channel) && !headlineNames(n, channelName(channel)))
    // A conversation whose name this person can't read (a DM, one they aren't in) says nothing, never a bare "#".
    [icon, label] = ["channel", t("notifications.source.channel", { name: channelName(channel) })];
  return label ? [icon, label] : null;
}

/** Where it happened, as a chip, unless the headline says it. */
function SourceChip({
  n,
  channelName,
  className,
}: {
  n: AppNotification;
  channelName: (id: string) => string;
  className?: string;
}) {
  const { t } = useTranslation();
  const source = sourceOf(t, n, channelName);
  if (!source) return null;
  const channel = channelOf(n);
  return (
    <Chip icon={source[0]} className={className}>
      {/* The channel's icon is its #: the words show its bare name, a screen reader still hears the #. */}
      {source[0] === "channel" && channel ? (
        <>
          <span className="ac-visually-hidden">#</span>
          {channelName(channel)}
        </>
      ) : (
        source[1]
      )}
    </Chip>
  );
}

/** Issue statuses in the app's words (the raw value when unknown). */
const ISSUE_STATUSES = ["todo", "in_progress", "in_review", "done", "canceled"] as const;
function statusName(t: TFunction, value: string | undefined) {
  if (!value) return "";
  const known = ISSUE_STATUSES.find((s) => s === value);
  return known ? t(`issues.status.${known}`) : value;
}

/** The composer's placeholder: who or where the answer goes. */
function placeholderFor(t: TFunction, n: AppNotification, dir: Dir, channelName: (id: string) => string) {
  const target = replyTarget(n);
  if (!target) return t("notifications.composer.reply");
  if (target.kind === "issue")
    return n.source.issueNumber != null
      ? t("notifications.composer.issue", { number: n.source.issueNumber })
      : t("notifications.composer.issueNoNumber");
  if (target.kind === "question" || n.kind === "dm") {
    const name = nameOf(t, dir, n.actors[0]);
    return t("notifications.composer.replyTo", { context: agentGrammar(name).context, name });
  }
  if (target.threadId) return t("notifications.composer.thread");
  const channel = channelName(target.channelId);
  return channel ? t("notifications.composer.channel", { channel }) : t("notifications.composer.reply");
}

/**
 * The mini composer, opened in place (⌘↵ sends, esc closes). While the workspace is being deleted it says why it takes
 * nothing, with Cancel (ADR 0088 §7).
 */
function Composer({
  id,
  placeholder,
  draft,
  sending,
  onDraft,
  onSend,
  onCancel,
}: {
  id: string;
  placeholder: string;
  draft: string;
  sending: boolean;
  onDraft: (text: string) => void;
  onSend: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const deleting = Boolean(useOrg().org.deletion);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, []);
  // Grows with the text up to 180px.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measure when the text changes
  useLayoutEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(180, ta.scrollHeight)}px`;
  }, [draft]);
  if (deleting)
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: clicks inside the composer stay out of the row
      <div className="nt-cmp" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <p className="nt-cmp__readonly ac-iconline" role="status">
          <Icon name="lock" size={16} />
          <span>{t("deleting.composer")}</span>
        </p>
        <div className="nt-cmp__row">
          <span className="nt-grow" />
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {t("notifications.composer.cancel")}
          </Button>
        </div>
      </div>
    );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicks inside the composer stay out of the row
    <div className="nt-cmp" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <Locked when={sending}>
        <textarea
          id={`nt-ta-${id}`}
          ref={ref}
          rows={2}
          value={draft}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              onSend();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            }
          }}
        />
        <div className="nt-cmp__row">
          <span className="nt-cmp__hint">
            <Kbd>{modKey()}</Kbd>
            <Kbd>↵</Kbd> {t("notifications.composer.sends")} · <Kbd>{t("notifications.composer.escKey")}</Kbd>{" "}
            {t("notifications.composer.closes")}
          </span>
          <span className="nt-grow" />
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {t("notifications.composer.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon="arrowUp"
            loading={sending}
            disabled={!draft.trim()}
            onClick={onSend}
          >
            {t("notifications.composer.send")}
          </Button>
        </div>
      </Locked>
    </div>
  );
}

/** "Lembrar depois": in 1 hour, tomorrow at 9, next week (local time). */
function SnoozeMenu({ trigger, onPick }: { trigger: ReactNode; onPick: (choice: SnoozeChoice) => void }) {
  const { t, i18n } = useTranslation();
  const times = snoozeTimes();
  const day = (d: Date) => new Intl.DateTimeFormat(i18n.language, { weekday: "short" }).format(d);
  return (
    <Menu trigger={trigger} align="end" label={t("notifications.snooze")}>
      <MenuHeading>{t("notifications.snoozeMenu.heading")}</MenuHeading>
      <MenuItem icon="clock" hint={formatTime(i18n.language, times.hour.toISOString())} onSelect={() => onPick("hour")}>
        {t("notifications.snoozeMenu.hour")}
      </MenuItem>
      <MenuItem icon="calendar" hint={day(times.tomorrow)} onSelect={() => onPick("tomorrow")}>
        {t("notifications.snoozeMenu.tomorrow")}
      </MenuItem>
      <MenuItem
        icon="calendar"
        hint={`${day(times.nextWeek)} ${formatTime(i18n.language, times.nextWeek.toISOString())}`}
        onSelect={() => onPick("nextWeek")}
      >
        {t("notifications.snoozeMenu.nextWeek")}
      </MenuItem>
    </Menu>
  );
}

/** The replies of a grouped thread item (from the thread itself, or `at`: another thread). */
function ThreadReplies({
  n,
  dir,
  mine,
  at,
}: {
  n: AppNotification;
  dir: Dir;
  mine: string | null;
  at?: { channelId: string; rootId: string };
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const rootId = at ? at.rootId : (n.source.threadId ?? "");
  const thread = useThreadMessages(org.id, at ? at.channelId : (channelOf(n) ?? undefined), rootId);
  // The root the channel holds stands in until the replies are read: they are what this shows.
  if (thread.isPending || thread.isPlaceholderData) return <LoadingCards count={1} className="nt-reps" />;
  // Replies with words or a GIF or a sticker (cards like an approval or a question have none of their own).
  const replies = (thread.data ?? [])
    .filter((m) => m.id !== rootId && !m.local && (m.body.trim() || messageMediaOf(m.meta)))
    .slice(-n.count);
  return (
    <div className="nt-reps">
      {replies.map((m) => {
        const actor: NotificationActor = { type: m.author.type === "agent" ? "agent" : "user", id: m.author.id ?? "" };
        return (
          <div key={m.id} className="nt-rep">
            <Face actor={actor} dir={dir} size="sm" className="nt-av22" />
            <div>
              <div className="nt-rep__head">
                <b>{dir.authorName(m.author, m.meta)}</b>
                <small>{whenText(t, i18n.language, m.createdAt)}</small>
              </div>
              <p>
                <Snippet text={plainLine(textOrMedia(t, m.body, m.meta))} mine={mine} />
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The agents of a shared failure row, each opening the conversation where it couldn't go on. */
function RunFailures({ n, dir, channelName }: { n: AppNotification; dir: Dir; channelName: (id: string) => string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const openNotification = useNotificationOpener();
  return (
    <ul className="nt-reps nt-fails">
      {(runFailedGroupOf(n)?.failures ?? []).map(({ key, ...source }) => {
        const place = channelName(source.channelId) || source.label;
        return (
          <li key={key}>
            <button
              type="button"
              className="nt-rep"
              onClick={(e) => {
                e.stopPropagation();
                openNotification({ ...n, source, latest: {} }, org.id);
              }}
            >
              <Face actor={{ type: "agent", id: source.agentId }} dir={dir} size="sm" className="nt-av22" />
              <span className="nt-rep__head">
                <b>{nameOf(t, dir, { type: "agent", id: source.agentId })}</b>
                {place && <small>{t("notifications.source.channel", { name: place })}</small>}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The comments of a grouped issue item: the replies in the task's conversation (ADR 0145). */
function IssueComments({ n, dir, mine }: { n: AppNotification; dir: Dir; mine: string | null }) {
  const { org } = useOrg();
  const issueId = n.source.issueId ?? "";
  const at = useTaskConversation(org.id, { id: issueId, conversation: null }, Boolean(issueId));
  if (!at) return <LoadingCards count={1} className="nt-reps" />;
  return <ThreadReplies n={n} dir={dir} mine={mine} at={at} />;
}

interface RowHandlers {
  onSelect: (n: AppNotification) => void;
  onReply: (n: AppNotification) => void;
  onDone: (n: AppNotification) => void;
  onSnooze: (n: AppNotification, choice: SnoozeChoice) => void;
  onOpen: (n: AppNotification) => void;
  /** In a new tab (Cmd/Ctrl-click, a middle click, Cmd/Ctrl+Enter). */
  onOpenNew: (n: AppNotification) => void;
  onToggle: (n: AppNotification) => void;
  onToggleRead: (n: AppNotification) => void;
  onSend: (n: AppNotification, text: string, choice?: boolean) => void;
  onCancel: () => void;
  onDraft: (n: AppNotification, text: string) => void;
}

interface RowState {
  cur: boolean;
  open: boolean;
  replying: boolean;
  sending: boolean;
  draft: string;
  replied?: string;
  fresh: boolean;
  pulse: boolean;
  leaving: boolean;
  /** "Concluir todas" or its undo is under way: the row's own actions wait for it. */
  busy: boolean;
}

/**
 * A click on an item, outside its own buttons, links and composer, opens where it happened: Cmd/Ctrl-click and a
 * middle click in a new tab. Selecting its text is not a click. React bubbles clicks from portals (the Remind menu).
 */
function clickRow(e: MouseEvent<HTMLElement>, n: AppNotification, h: RowHandlers, open = h.onSelect) {
  const target = e.target as Element;
  if (!e.currentTarget.contains(target) || target.closest("button, a, textarea, input, .nt-cmp")) return;
  if (window.getSelection()?.type === "Range") return;
  if (e.button === 1 || (e.button === 0 && (e.metaKey || e.ctrlKey))) {
    e.preventDefault();
    h.onOpenNew(n);
  } else if (e.button === 0) open(n);
}

/** The inline actions: a small floating bar on desktop (hover / focus), a row on phones (tap). */
function RowActions({ n, h, busy }: { n: AppNotification; h: RowHandlers; busy: boolean }) {
  const { t } = useTranslation();
  const act = (key: string, icon: IconName, label: string, tip: string, short: string, run?: () => void) => (
    <button
      type="button"
      className="nt-nb"
      data-act={key}
      title={tip}
      aria-label={label}
      disabled={busy && key !== "open"}
      onClick={(e) => {
        e.stopPropagation();
        run?.();
      }}
    >
      <Icon name={icon} size={16} />
      <span className="nt-nb__label">{short}</span>
    </button>
  );
  return (
    // biome-ignore lint/a11y/useSemanticElements: a small toolbar of actions
    <div className="nt-acts" role="group" aria-label={t("notifications.actions")}>
      {replyTarget(n) &&
        act("reply", "reply", t("notifications.reply"), t("notifications.replyTip"), t("notifications.reply"), () =>
          h.onReply(n),
        )}
      {n.doneAt
        ? act(
            "done",
            "undo",
            t("notifications.restore"),
            t("notifications.restoreTip"),
            t("notifications.restore"),
            () => h.onDone(n),
          )
        : act("done", "check", t("notifications.done"), t("notifications.doneTip"), t("notifications.done"), () =>
            h.onDone(n),
          )}
      {!n.doneAt &&
        act(
          "read",
          n.readAt === null ? "eye" : "eyeOff",
          t(n.readAt === null ? "notifications.markRead" : "notifications.markUnread"),
          t(n.readAt === null ? "notifications.markReadTip" : "notifications.markUnreadTip"),
          t(n.readAt === null ? "notifications.markRead" : "notifications.markUnread"),
          () => h.onToggleRead(n),
        )}
      {!n.doneAt && (
        <SnoozeMenu
          onPick={(c) => h.onSnooze(n, c)}
          trigger={act(
            "snooze",
            "clock",
            t("notifications.snooze"),
            t("notifications.snooze"),
            t("notifications.snoozeShort"),
          )}
        />
      )}
      {act("open", "external", t("notifications.open"), t("notifications.openTip"), t("notifications.open"), () =>
        h.onOpen(n),
      )}
    </div>
  );
}

/** `agent_unreached`: let the routine's creator talk to the agent, from the inbox (its report may be out of reach). */
function UnreachedAllow({ agentId, userId }: { agentId: string; userId: string }) {
  const { org } = useOrg();
  const agent = useDirectory(org.id).agentById.get(agentId);
  if (!agent) return null;
  return (
    <div className="nt-steprow">
      <AllowTalkButton agent={agent} userId={userId} className="ag-rc__btn" />
    </div>
  );
}

/**
 * "Devolver ao agente" on a WhatsApp conversation the agent handed over (docs/adr/doug-0002-whatsapp-agent.md,
 * addendum 2026-12-08): it answers there again. One its AI couldn't answer is still its own: nothing to give back.
 */
function WhatsAppGiveBack({ n }: { n: AppNotification }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const giveBack = useWhatsAppChatAgent(org.id, n.source.accountId ?? "");
  const chatId = n.source.chatId;
  if (!n.source.accountId || !chatId || n.doneAt || n.latest.reason === "failed") return null;
  return (
    <div className="nt-steprow">
      <Button
        size="sm"
        loading={giveBack.isPending}
        onClick={() =>
          giveBack.mutate(
            { chatId, on: true },
            {
              onSuccess: () => toast.show(t("notifications.whatsappNeeds.givenBack"), "success"),
              onError: (error) => toast.show(errorText(t, error), "error"),
            },
          )
        }
      >
        {t("notifications.whatsappNeeds.giveBack")}
      </Button>
    </div>
  );
}

/** "Mudar para Só eu" on `plan_serves`: the person's plan serves only them again (ADR 0059 §3). */
function PlanOnlyMe({ n }: { n: AppNotification }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const accountId = n.source.accountId;
  if (!accountId || n.doneAt) return null;
  const onlyMe = async () => {
    setBusy(true);
    try {
      await api.machines.setAccountServes(org.id, accountId, "owner");
      toast.show(t("notifications.planServes.done"), "success");
      for (const key of [keys.aiAccounts(org.id), keys.planUsage(org.id), keys.agents(org.id), keys.aiStatus(org.id)])
        void qc.invalidateQueries({ queryKey: key });
    } catch (error) {
      toast.show(errorText(t, error), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="nt-steprow">
      <Button size="sm" loading={busy} onClick={() => void onlyMe()}>
        {t("notifications.planServes.onlyMe")}
      </Button>
    </div>
  );
}

/** "Tirar de volta" on `plan_lent`: the person's plan leaves that agent, or every agent someone else gave it to. */
function PlanTakeBack({ n }: { n: AppNotification }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const accountId = n.source.accountId;
  if (!accountId || n.doneAt) return null;
  const take = async (agentId?: string) => {
    setBusy(true);
    try {
      await api.machines.takeBackPlan(org.id, accountId, agentId);
      toast.show(t("notifications.planLent.done"), "success");
      for (const key of [keys.aiAccounts(org.id), keys.agents(org.id), keys.aiStatus(org.id)])
        void qc.invalidateQueries({ queryKey: key });
    } catch (error) {
      toast.show(errorText(t, error), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="nt-steprow">
      <Button size="sm" loading={busy} onClick={() => void take(n.source.agentId)}>
        {t("notifications.planLent.takeBack")}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void take()}>
        {t("notifications.planLent.takeBackAll")}
      </Button>
    </div>
  );
}

/** One item in a day group. */
function Row({
  n,
  s,
  h,
  dir,
  mine,
  channelName,
}: {
  n: AppNotification;
  s: RowState;
  h: RowHandlers;
  dir: Dir;
  mine: string | null;
  channelName: (id: string) => string;
}) {
  const { t, i18n } = useTranslation();
  const unread = n.readAt === null;
  const first = n.actors[0];
  // Someone who just joined may not be in the members list yet: the notice names them (ADR 0090).
  const joiner = n.kind === "invitation_accepted" ? joinerOf(t, dir, n) : undefined;
  const name = joiner ?? nameOf(t, dir, first);
  const own = workspaceHeadline(n);
  const label = own
    ? t(own, { name: n.source.label, credits: n.latest.credits ?? 0 })
    : n.kind === "app_created"
      ? appCreatedLine(t, n)
      : n.kind === "ai_governance"
        ? t("settings.section.governance")
        : name;
  const reaction = n.kind === "reaction";
  const group = n.actors.length > 1;
  const other = n.actors.find((a, i) => i > 0 && (a.id !== first?.id || a.type !== first?.type));
  const face = reaction ? (
    <span className="nt-emo" aria-hidden="true">
      {(n.latest.emojis ?? []).slice(-2).map((e) => (
        <span key={e}>{e}</span>
      ))}
    </span>
  ) : group ? (
    <span className="nt-stk">
      <Face actor={first} dir={dir} size="sm" className="nt-av20" />
      <Face actor={other} dir={dir} size="sm" className="nt-av17" />
    </span>
  ) : first ? (
    <Face actor={first} dir={dir} className="nt-av24" name={joiner} />
  ) : (
    <SystemFace n={n} />
  );
  const l = n.latest;
  // Asked while nobody watched (ADR 0053 §8): who asked leads an approval's line, its why follows.
  const origin = n.kind === "approval" ? approvalOriginWords({ origin: l.origin }) : null;
  const lead =
    n.source.issueNumber != null && l.title && (n.kind === "issue_assigned" || n.kind === "issue_status")
      ? `#${n.source.issueNumber} ${l.title}`
      : n.source.boardId && l.title && n.kind === "kanban_assigned"
        ? l.title
        : (n.kind === "mission_finished" ||
              n.kind === "mission_stopped" ||
              n.kind.startsWith("routine_") ||
              n.kind === "agent_unreached") &&
            n.source.label
          ? n.source.label
          : origin
            ? sayWords(t, origin)
            : null;
  const speaker = n.count > 1 && (n.kind === "thread_reply" || n.kind === "issue_comment") ? name : null;
  const expandable = isExpandable(n);
  const steps = l.steps && l.steps.total > 0 ? l.steps : null;
  const failed =
    n.kind === "mission_stopped" || n.kind === "routine_failed" || n.kind === "run_failed" || l.steps?.failedAt != null;
  // A routine's trouble says why in the person's language (`latest.reason`): a pause its reason, a failed
  // run what went wrong (never the server's English).
  const why = routineNotificationWords(n);
  const restriction = restrictionOf(n);
  // A board's notice says what the agent saw, why the widget stopped, or whom it would show the board to (ADR 0135).
  const widgetLine = widgetNoticeLine(t, n, dir);
  // A GIF or a sticker has no words: its word stands for it (ADR 0091).
  const media = mediaKindOf(l.media);
  const text = restriction
    ? restrictionLine(t, restriction.code, restriction.facts)
    : n.kind === "usage_limit"
      ? usageLimitLine(t, n)
      : n.kind === "usage_cap"
        ? usageCapNoticeLine(t, i18n.language, n)
        : n.kind === "device.internet_shared"
          ? deviceNoticeLine(t, n)
          : widgetLine
            ? widgetLine
            : // What the right hand found is the headline itself: nothing under it says it again.
              n.kind === "team_watch" || n.kind === "ai_governance"
              ? null
              : why
                ? sayWords(t, why, l.text ?? "")
                : media === "voice"
                  ? mediaWord(t, media)
                  : latestText(t, l) || (media ? mediaWord(t, media) : l.text);
  const stopStep = steps ? (steps.failedAt ?? steps.done + 1) : 0;
  const stepWords = steps
    ? failed
      ? t("notifications.stoppedAt", { step: Math.min(stopStep, steps.total), total: steps.total })
      : t("notifications.steps", { done: steps.done, total: steps.total })
    : "";
  const agentColor = first?.type === "agent" ? colorOf(dir.anyAgent(first.id)) : undefined;
  const channel = channelOf(n);
  const statusMove = n.kind === "issue_status" && (l.statusFrom || l.statusTo);
  const tags = !reaction && (sourceOf(t, n, channelName) || statusMove);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of the inbox, not a fieldset
    <div
      className={cx(
        "nt-item ac-mediarow ac-mediarow--row",
        reaction && "nt-item--rx",
        unread && "is-unread",
        s.cur && "is-cur",
        s.replying && "is-replying",
        s.fresh && "is-new",
        s.pulse && "is-pulse",
        s.leaving && "is-leaving",
      )}
      role="group"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a focusable item (J/K, E, R, Enter) with its own actions inside
      tabIndex={0}
      data-n={n.id}
      aria-label={unread ? t("notifications.unreadItem", { name: label }) : label}
      onClick={(e) => clickRow(e, n, h)}
      onAuxClick={(e) => clickRow(e, n, h)}
      onKeyDown={() => {}}
    >
      <span className="ac-mediarow__face">{face}</span>
      <span className="ac-mediarow__head">
        <span className="nt-what">
          <Headline n={n} dir={dir} channelName={channelName} />
        </span>
      </span>
      <span className="ac-mediarow__end nt-tm">{whenText(t, i18n.language, n.updatedAt)}</span>
      <div className="ac-mediarow__body">
        {tags && (
          <span className="nt-tags">
            <SourceChip n={n} channelName={channelName} />
            {/* The arrow is in its words: no icon to say it again. */}
            {statusMove && (
              <Chip className="nt-chip-ink">
                {t("notifications.status", { from: statusName(t, l.statusFrom), to: statusName(t, l.statusTo) })}
              </Chip>
            )}
          </span>
        )}
        {reaction ? (
          <>
            {l.quote && (
              <div className="nt-quote">
                <span>{t("notifications.quote", { text: l.quote })}</span>
              </div>
            )}
            <div className="nt-replied nt-replied--quiet">
              <span>
                {[
                  t("notifications.reactions", { count: Math.max(n.count, n.actors.length) }),
                  channel && channelName(channel)
                    ? t("notifications.source.channel", { name: channelName(channel) })
                    : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
          </>
        ) : (
          <>
            {(text || lead) && (
              <p className={cx("nt-snip", restriction && "nt-snip--whole")}>
                {lead && <b>{t("notifications.lead", { text: lead })} </b>}
                {speaker && <b>{t("notifications.speaker", { name: speaker })} </b>}
                {text && <Snippet text={text} mine={mine} />}
              </p>
            )}
            {steps && (
              <div className="nt-steprow">
                <PlanStrip
                  cells={stepCells({ ...steps, failedAt: failed ? stopStep : undefined })}
                  color={agentColor}
                  label={stepWords}
                />
                <Chip
                  icon={failed ? "alert" : "check"}
                  className={cx("nt-chip-ink", failed ? "nt-chip-warn" : "nt-chip-ok")}
                >
                  {stepWords}
                </Chip>
              </div>
            )}
            {n.kind === "change_request" && (
              <div className="nt-wr__card">
                <ChangeRequestCard n={n} />
              </div>
            )}
            {n.kind === "usage_limit" && <UsageLimitActions n={n} />}
            <DeviceNoticeActions n={n} />
            <AdminAskActions n={n} />
            {n.kind === "agent_unreached" && n.source.agentId && n.source.userId && (
              <UnreachedAllow agentId={n.source.agentId} userId={n.source.userId} />
            )}
            {n.kind === "plan_lent" && <PlanTakeBack n={n} />}
            {n.kind === "plan_serves" && <PlanOnlyMe n={n} />}
            {n.kind === "whatsapp_needs_person" && <WhatsAppGiveBack n={n} />}
            {n.kind === "plan_model_dropped" && n.source.agentId && !n.doneAt && (
              <div className="nt-steprow">
                <Button size="sm" onClick={() => h.onOpen(n)}>
                  {t("notifications.planModelDropped.choose")}
                </Button>
              </div>
            )}
            {widgetNoticeOf(n) && !n.doneAt && (
              <div className="nt-steprow">
                <WidgetNoticeActions n={n} onOpen={() => h.onOpen(n)} open={false} />
              </div>
            )}
            {expandable && (
              <>
                <button
                  type="button"
                  className="nt-more"
                  aria-expanded={s.open}
                  onClick={(e) => {
                    e.stopPropagation();
                    h.onToggle(n);
                  }}
                >
                  <Icon name="chevronDown" size={14} />
                  {s.open
                    ? t("notifications.hide")
                    : n.kind === "issue_comment"
                      ? t("notifications.showComments", { count: n.count })
                      : n.kind === "run_failed"
                        ? t("notifications.showAgents", { count: runFailedGroupOf(n)?.agents ?? n.count })
                        : t("notifications.showReplies", { count: n.count })}
                </button>
                {s.open &&
                  (n.kind === "issue_comment" ? (
                    <IssueComments n={n} dir={dir} mine={mine} />
                  ) : n.kind === "run_failed" ? (
                    <RunFailures n={n} dir={dir} channelName={channelName} />
                  ) : (
                    <ThreadReplies n={n} dir={dir} mine={mine} />
                  ))}
              </>
            )}
            {s.replied && (
              <div className="nt-replied ac-iconline">
                <Icon name="check" size={14} />
                <span>{t("notifications.youReplied", { text: s.replied })}</span>
              </div>
            )}
            {s.replying && (
              <Composer
                id={n.id}
                placeholder={placeholderFor(t, n, dir, channelName)}
                draft={s.draft}
                sending={s.sending}
                onDraft={(text) => h.onDraft(n, text)}
                onSend={() => h.onSend(n, s.draft)}
                onCancel={h.onCancel}
              />
            )}
          </>
        )}
      </div>
      <RowActions n={n} h={h} busy={s.busy} />
    </div>
  );
}

/**
 * A request waiting for me, as the conversation draws it (`RequestCard`): its kind and "esperando você" on top
 * with where it was asked, the agent's words, the object in its well, and the decision in the footer with how long
 * it has waited or has left, then Remind me later and Done. The agent's face beside it. An approval is the
 * conversation's own card (`ApprovalAsk`), several on one card the group's; what only points somewhere is a
 * `WaitRow`.
 */
function WaitCard({
  n,
  s,
  h,
  dir,
  mine,
  resolving,
  channelName,
  nested = false,
  onReview,
}: {
  n: AppNotification;
  s: RowState;
  h: RowHandlers;
  dir: Dir;
  mine: string | null;
  resolving: boolean;
  channelName: (id: string) => string;
  /** Opened under its row on Decisões: the row is the item the keys move to, this only its whole card. */
  nested?: boolean;
  onReview?: (n: AppNotification) => void;
}) {
  const { t } = useTranslation();
  const first = n.actors[0];
  const name = nameOf(t, dir, first);
  const g = agentGrammar(name);
  const feminine = isFeminineName(name);
  const l = n.latest;
  const unread = n.readAt === null;
  const asked = n.kind === "join_request" ? askersOf(n) : null;
  const waitedMs = Date.now() - new Date(n.createdAt).getTime();
  const agent = first?.type === "agent" ? dir.anyAgent(first.id) : undefined;
  const tail = (
    <span className="nt-tail ac-acts">
      <SnoozeMenu
        onPick={(c) => h.onSnooze(n, c)}
        trigger={
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="clock"
            aria-label={t("notifications.snooze")}
            title={t("notifications.snooze")}
            disabled={s.busy}
          />
        }
      />
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        icon="check"
        aria-label={t("notifications.done")}
        title={t("notifications.doneTip")}
        disabled={s.busy}
        onClick={(e) => {
          e.stopPropagation();
          h.onDone(n);
        }}
      />
    </span>
  );
  const label = !asked
    ? [name, l.title ?? l.text].filter(Boolean).join(": ")
    : asked.total > 1
      ? t("notifications.wait.joinRequestNames", { names: namesText(t, asked.names, 2, asked.total) })
      : t("notifications.wait.joinRequest", { count: 1, name: asked.names[0] });
  const face = first ? (
    <Face actor={first} dir={dir} state={resolving ? "writing" : "waiting"} className="nt-av24" />
  ) : (
    <SystemFace n={n} />
  );
  const approvalId = n.kind === "approval" ? n.source.approvalId : undefined;
  // What only points somewhere (a request to join, an agent's hand, an approval without its id) is one row.
  if (n.kind !== "agent_question" && !approvalId)
    return (
      <WaitRow
        n={n}
        s={s}
        h={h}
        dir={dir}
        channelName={channelName}
        label={label}
        who={first && !asked ? name : undefined}
        face={face}
        tail={tail}
        nested={nested}
      >
        {n.kind === "change_request" && (
          <div className="nt-wr__card">
            <ChangeRequestCard n={n} />
          </div>
        )}
        {n.kind === "usage_limit" && <UsageLimitActions n={n} />}
      </WaitRow>
    );
  let card: ReactNode;
  if (approvalId) {
    card = (
      <WaitApproval
        approvalId={approvalId}
        reviewAction={
          onReview && (
            <Button
              size="sm"
              variant="primary"
              onClick={(e) => {
                e.stopPropagation();
                onReview(n);
              }}
            >
              {t("ux.openInReview")}
            </Button>
          )
        }
        agent={agent}
        members={dir.memberById}
        fallback={l.title ?? l.text ?? label}
        who={first ? name : undefined}
        tail={tail}
      />
    );
  } else {
    const title = l.title ?? l.text ?? "";
    const source = sourceOf(t, n, channelName);
    const suggestions = l.suggestions ?? [];
    card = (
      <RequestCard
        id={n.id}
        kind="question"
        agent={agent}
        label={label}
        who={first ? name : undefined}
        mine
        source={source?.[1]}
        lead={title}
        body={
          <>
            {l.title && l.text && (
              <p className="nt-ctx">
                <Snippet text={l.text} mine={mine} />
              </p>
            )}
            {resolving ? (
              <div className="nt-resolved ac-iconline">
                <Spinner size={14} />
                {t("notifications.wait.resolved", { context: g.context, name })}
              </div>
            ) : (
              <>
                {/* The agent's suggested answers: one a line with its key; a pick answers. */}
                {suggestions.length > 0 && (
                  <RequestChoices
                    choices={suggestions.map((label) => ({ label, busy: s.sending && s.draft === label }))}
                    onPick={(i) => {
                      const sug = suggestions[i];
                      if (sug === undefined) return;
                      h.onDraft(n, sug);
                      h.onSend(n, sug, true);
                    }}
                    disabled={s.sending}
                    other={s.replying ? undefined : { label: t("ask.otherAnswer"), onClick: () => h.onReply(n) }}
                  />
                )}
                {s.replying && (
                  <Composer
                    id={n.id}
                    placeholder={placeholderFor(t, n, dir, channelName)}
                    draft={s.draft}
                    sending={s.sending}
                    onDraft={(text) => h.onDraft(n, text)}
                    onSend={() => h.onSend(n, s.draft, suggestions.includes(s.draft.trim()))}
                    onCancel={h.onCancel}
                  />
                )}
              </>
            )}
          </>
        }
        actions={
          resolving || s.replying ? undefined : (
            <>
              {suggestions.length > 0 ? (
                <RequestKeys count={suggestions.length} />
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  icon="reply"
                  onClick={(e) => {
                    e.stopPropagation();
                    h.onReply(n);
                  }}
                >
                  {t("notifications.reply")}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  h.onOpen(n);
                }}
              >
                {t("notifications.wait.openThread")}
              </Button>
            </>
          )
        }
        end={
          <>
            {/* Its agent stopped until I answer, in attention once it has waited a while. */}
            <span className={cx(waitedMs >= LATE_MS && "nt-late")}>
              {t(feminine ? "notifications.wait.stoppedForF" : "notifications.wait.stoppedForM", {
                time: durationText(t, waitedMs),
              })}
            </span>
            {tail}
          </>
        }
        what={title}
      />
    );
  }
  return (
    <article
      className={cx("nt-wi", unread && "is-unread", s.cur && "is-cur", s.fresh && "is-new", s.leaving && "is-leaving")}
      // A focusable item (J/K, E, R, Enter) with its own actions inside, unless its row on Decisões is.
      tabIndex={nested ? undefined : 0}
      data-n={nested ? undefined : n.id}
      data-wait=""
      data-burst=""
      aria-label={label}
      onClick={(e) => clickRow(e, n, h)}
      onAuxClick={(e) => clickRow(e, n, h)}
      onKeyDown={() => {}}
    >
      <span className="nt-face">{face}</span>
      {card}
    </article>
  );
}

/**
 * An approval waiting for me, decided right here as in its conversation: its own card, or its card's group while
 * others on it still wait (decided together, one by one in the conversation or Aprovações).
 */
function WaitApproval({
  approvalId,
  reviewAction,
  agent,
  members,
  fallback,
  who,
  tail,
}: {
  approvalId: string;
  reviewAction?: ReactNode;
  agent: Agent | undefined;
  members: Map<string, Member>;
  /** Who asks, before the kind. */
  who?: string;
  /** Its words before the request loads. */
  fallback: string;
  tail: ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const approvals = useApprovals(org.id);
  const listed = approvals.data?.find((a) => a.id === approvalId);
  const one = useApproval(org.id, approvalId, !listed && approvals.isSuccess);
  const a = listed ?? one.data;
  if (!a)
    return (
      <RequestCard
        id={approvalId}
        kind="approval"
        agent={agent}
        label={t("approval.group")}
        who={who}
        mine
        lead={fallback}
        actions={reviewAction}
        end={tail}
        what={fallback}
      />
    );
  const items = a.messageId ? approvalCardItems(approvals.data, a.messageId, a) : [a];
  if (!reviewAction && items.filter((x) => x.status === "pending").length > 1)
    return <ApprovalGroupAsk items={items} agent={agent} members={members} who={who} tail={tail} />;
  return <ApprovalAsk approval={a} reviewAction={reviewAction} agent={agent} members={members} who={who} tail={tail} />;
}

/**
 * What a waiting item that only points somewhere is about, under its headline. A request to join and what the right
 * hand found say it all in their headline; an agent's hand and an approval add what they are about, a secret its name
 * and what it is for.
 */
function waitSubLine(t: TFunction, locale: string, n: AppNotification, dir: Dir) {
  if (n.kind === "join_request" || teamWatchOf(n)) return null;
  if (n.kind === "secret_request") return secretNoticeLine(n);
  if (n.kind === "usage_limit") return usageLimitLine(t, n);
  if (n.kind === "usage_cap") return usageCapNoticeLine(t, locale, n);
  if (deviceNoticeOf(n)) return deviceNoticeLine(t, n);
  return widgetNoticeLine(t, n, dir) ?? n.latest.title ?? n.latest.text;
}

/**
 * A waiting item that only points somewhere, on a card of the requests' shape: where it is from and when on top, its
 * words and what it is about, then Open, Remind me later and Done in the footer. A click anywhere on it opens it, as
 * Open does.
 */
function WaitRow({
  n,
  s,
  h,
  dir,
  channelName,
  label,
  who,
  face,
  tail,
  children,
  nested = false,
}: {
  n: AppNotification;
  s: RowState;
  h: RowHandlers;
  dir: Dir;
  channelName: (id: string) => string;
  /** Opened under its row on Decisões (`WaitCard`'s `nested`). */
  nested?: boolean;
  label: string;
  /** Who it is from, before where (a request to join names its people in the headline). */
  who?: string;
  face: ReactNode;
  tail: ReactNode;
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const unread = n.readAt === null;
  const found = teamWatchOf(n);
  const sub = waitSubLine(t, i18n.language, n, dir);
  const source = sourceOf(t, n, channelName);
  const when = whenText(t, i18n.language, n.createdAt);
  return (
    <article
      className={cx(
        "nt-wi nt-wr",
        unread && "is-unread",
        s.cur && "is-cur",
        s.fresh && "is-new",
        s.leaving && "is-leaving",
      )}
      // A focusable item (J/K, E, R, Enter) with its own actions inside, unless its row on Decisões is.
      tabIndex={nested ? undefined : 0}
      data-n={nested ? undefined : n.id}
      data-wait=""
      data-burst=""
      aria-label={unread ? t("notifications.unreadItem", { name: label }) : label}
      onClick={(e) => clickRow(e, n, h, h.onOpen)}
      onAuxClick={(e) => clickRow(e, n, h, h.onOpen)}
      onKeyDown={() => {}}
    >
      <span className="nt-face">{face}</span>
      <div className="rq nt-wr__main">
        <div className="rq__head">
          <span className="rq__kind">
            {who && (
              <>
                <span className="rq__who">{who}</span>
                {" · "}
              </>
            )}
            {source ? (
              <>
                <span className="nt-wr__src">{source[1]}</span>
                <span className="rq__source nt-wr__tm"> · {when}</span>
              </>
            ) : (
              <span className="nt-wr__tm">{when}</span>
            )}
          </span>
        </div>
        <p className="rq__lead nt-what">
          <Headline n={n} dir={dir} channelName={channelName} />
        </p>
        {sub && <p className="nt-wr__sub">{sub}</p>}
        <div className="rq__foot ac-tailrow nt-wr__acts">
          {/* A board's notice is decided or resolved right here (ADR 0135). */}
          <WidgetNoticeActions n={n} onOpen={() => h.onOpen(n)} open={false} />
          <DeviceNoticeActions n={n} inline />
          <AdminAskActions n={n} inline />
          {/* What the right hand found names its way out on the button; anything else only opens. */}
          <Button size="sm" className="nt-wr__open" title={t("notifications.openTip")} onClick={() => h.onOpen(n)}>
            {found?.act ? (t as unknown as (key: string) => string)(found.act) : t("notifications.open")}
          </Button>
          <span className="rq__end ac-tail">{tail}</span>
        </div>
      </div>
      {children}
    </article>
  );
}

/** What only Decisões' whole card answers (its own buttons inside it): the row's button opens it there. */
function answeredInCard(n: AppNotification) {
  return (
    n.kind === "approval" ||
    n.kind === "usage_limit" ||
    n.kind === "change_request" ||
    (n.kind === "admin_ask" && n.latest.reason === "channel_agent") ||
    deviceNoticeOf(n) !== null ||
    WIDGET_NOTICES.has(n.kind)
  );
}

/**
 * One thing waiting on Decisões (docs/adr/doug-0055-redesign-vidro.md §9), as the mock's glass row: the piece's own
 * picture or an icon, what it is, who · where · when, and the one action that answers it (an approval's own Aprovar,
 * Responder, Conectar, Ver or Abrir, doing what the card's does). A click on the rest opens its whole card under it,
 * the inbox's own (`WaitCard`), with every way to answer it, remind later or mark it done; another folds it. It is
 * the item the keys move to (J/K, E, R, Enter), as the cards were.
 */
function DecisionRow({
  n,
  s,
  h,
  dir,
  mine,
  resolving,
  channelName,
  connectsAi,
}: {
  n: AppNotification;
  s: RowState;
  h: RowHandlers;
  dir: Dir;
  mine: string | null;
  resolving: boolean;
  channelName: (id: string) => string;
  /** Its next step is connecting an AI (`opensConnectAi`): Conectar, which Open leads to. */
  connectsAi: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const first = n.actors[0];
  const name = first ? shownName(nameOf(t, dir, first)) : "";
  const l = n.latest;
  const approvalId = n.kind === "approval" ? n.source.approvalId : undefined;
  const approvals = useApprovals(org.id);
  const listed = approvalId ? approvals.data?.find((a) => a.id === approvalId) : undefined;
  const one = useApproval(org.id, approvalId ?? "", Boolean(approvalId) && !listed && approvals.isSuccess);
  const a = approvalId ? (listed ?? one.data) : undefined;
  const grouped =
    a !== undefined &&
    (a.messageId ? approvalCardItems(approvals.data, a.messageId, a) : [a]).filter((x) => x.status === "pending")
      .length > 1;
  const picture = usePictureUrl(approvalPictureId(a?.params));
  const kind = decisionKindOf(n, a);
  const asks = a ? approvalAsks(a) : null;
  const found = teamWatchOf(n);
  const source = sourceOf(t, n, channelName);
  const when = whenText(t, i18n.language, n.createdAt);
  const open = s.open || s.replying;
  const tt = t as unknown as (key: string) => string;
  const words = a
    ? approvalTitle(t, a)
    : n.kind === "approval" && isCodeApprovalTitle(l.title)
      ? (cleanNotificationApprovalTitle(l.title, l.text) ?? t("approval.titles.run_code"))
      : (l.title ?? l.text ?? "");
  const label = [name, words].filter(Boolean).join(": ");
  // An agent asking to connect an app reads as the mock's row: "Conectar Gmail", then who asks and why.
  const connectAsk = n.kind === "admin_ask" && l.reason === "connector" && Boolean(l.title);
  const title: ReactNode = connectAsk ? (
    t("connectors.connectName", { name: l.title ?? "" })
  ) : a || n.kind === "agent_question" ? (
    words
  ) : (
    <Headline n={n} dir={dir} channelName={channelName} />
  );
  const where = a ? channelName(a.channelId) || source?.[1] : source?.[1];
  // Who asks, where and when; a row whose headline names who says what it is about instead (a secret's name).
  const asked = n.kind === "approval" || n.kind === "agent_question";
  // An approval says what it is about where its detail has a last part of its own ("Instagram do Café Aurora ·
  // amanhã 10h" → "amanhã 10h"), as the mock; else when it came.
  const about = a ? publicationFacts(a, i18n.language).line || a.detail.split(" · ").at(1)?.trim() : undefined;
  const meta = (
    connectAsk ? [name, l.text, when] : [asked ? name : waitSubLine(t, i18n.language, n, dir), where, about || when]
  )
    .filter(Boolean)
    .join(" · ");
  const icon: IconName =
    kind === "approve" ? "approve" : kind === "connect" ? "plug" : kind === "spend" ? "coin" : (source?.[0] ?? "bell");
  const act = (() => {
    // While expanded the original card owns the decision, including any required slide to confirm.
    if (open && n.kind === "approval")
      return (
        <Button size="sm" aria-expanded onClick={() => h.onToggle(n)}>
          {t("decisionsPage.act.fold")}
        </Button>
      );
    // The words by what it asks, as the mock: a spend opens to be seen first ("Ver", its Aprovar inside), a piece for
    // the client goes to the portal ("Enviar ao portal"), the rest "Aprovar".
    if (a && a.status === "pending" && a.canDecide && !grouped && asks === "spend")
      return (
        <Button size="sm" aria-expanded={open} onClick={() => h.onToggle(n)}>
          {open ? t("decisionsPage.act.fold") : t("ux.decisionSeeSpend")}
        </Button>
      );
    if (a && a.status === "pending" && a.canDecide && !grouped) {
      const label =
        asks === "portal"
          ? t("ux.decisionSendToClient")
          : approvalPictureId(a.params)
            ? t("ux.decisionReviewPost")
            : undefined;
      return label ? (
        <Button size="sm" aria-expanded={open} onClick={() => h.onToggle(n)}>
          {open ? t("decisionsPage.act.fold") : label}
        </Button>
      ) : (
        <ApproveButton approval={a} />
      );
    }
    if (n.kind === "agent_question")
      return (
        <Button size="sm" variant="primary" icon="reply" onClick={() => h.onReply(n)}>
          {t("notifications.reply")}
        </Button>
      );
    if (connectsAi || (kind === "connect" && n.kind !== "secret_request" && n.kind !== "browser_handoff"))
      return (
        <Button size="sm" onClick={() => h.onOpen(n)}>
          {found?.act ? tt(found.act) : t("decisionsPage.act.connect")}
        </Button>
      );
    if (answeredInCard(n))
      return (
        <Button size="sm" aria-expanded={open} onClick={() => h.onToggle(n)}>
          {open ? t("decisionsPage.act.fold") : t("decisionsPage.act.see")}
        </Button>
      );
    return (
      <Button size="sm" title={t("notifications.openTip")} onClick={() => h.onOpen(n)}>
        {found?.act ? tt(found.act) : t("notifications.open")}
      </Button>
    );
  })();
  return (
    <li
      className={cx(
        "dc-item",
        open && "is-open",
        n.readAt === null && "is-unread",
        s.cur && "is-cur",
        s.fresh && "is-new",
        s.leaving && "is-leaving",
      )}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a focusable item (J/K, E, R, Enter) with its own actions inside
      tabIndex={0}
      data-n={n.id}
      aria-label={n.readAt === null ? t("notifications.unreadItem", { name: label }) : label}
    >
      <div className="dc-row vd-card">
        <button
          type="button"
          className="dc-row__main"
          aria-expanded={open}
          title={open ? t("decisionsPage.act.fold") : t("decisionsPage.seeTip")}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey) h.onOpenNew(n);
            else h.onToggle(n);
          }}
          onAuxClick={(e) => {
            if (e.button === 1) h.onOpenNew(n);
          }}
        >
          <DecisionLead picture={picture} icon={icon}>
            {!picture && n.kind === "agent_question" && first ? (
              <Face actor={first} dir={dir} state={resolving ? "writing" : "waiting"} />
            ) : undefined}
          </DecisionLead>
          <span className="dc-row__text">
            <b className="dc-row__title">{title}</b>
            {meta && <small className="dc-row__meta">{meta}</small>}
          </span>
        </button>
        <span className="dc-row__act">{act}</span>
      </div>
      {open && (
        <div className="dc-item__card">
          <WaitCard n={n} s={s} h={h} dir={dir} mine={mine} resolving={resolving} channelName={channelName} nested />
        </div>
      )}
    </li>
  );
}

/** An item's row or card on screen. */
const element = (id: string) => document.querySelector<HTMLElement>(`[data-n="${CSS.escape(id)}"]`);

/** `setTimeout` that is cleared when the component unmounts (a late state update after leaving the page). */
function useLater() {
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, []);
  return useCallback((fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      fn();
    }, ms);
    timers.current.add(timer);
  }, []);
}

/** Items that just arrived (or came back) glow in; merged ones pulse. Nothing on the first load. */
function useArrivals(items: AppNotification[], filter: NotificationFilter, ready: boolean) {
  const prev = useRef<Map<string, string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [pulse, setPulse] = useState<Set<string>>(new Set());
  const later = useLater();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new filter starts over
  useEffect(() => {
    prev.current = null;
  }, [filter]);
  useEffect(() => {
    if (!ready) return;
    const now = new Map(items.map((n) => [n.id, n.updatedAt]));
    const before = prev.current;
    prev.current = now;
    if (!before) return;
    const added = items.filter((n) => !before.has(n.id)).map((n) => n.id);
    const bumped = items.filter((n) => before.has(n.id) && before.get(n.id) !== n.updatedAt).map((n) => n.id);
    if (added.length) {
      setFresh((s) => new Set([...s, ...added]));
      later(() => setFresh((s) => new Set([...s].filter((id) => !added.includes(id)))), 2400);
    }
    if (bumped.length) {
      setPulse((s) => new Set([...s, ...bumped]));
      later(() => setPulse((s) => new Set([...s].filter((id) => !bumped.includes(id)))), 800);
    }
  }, [items, ready, later]);
  return { fresh, pulse };
}

/**
 * Notificações: what waits on me on top, the rest by day, grouped by conversation. `waitingOnly`: Decisões (ADR 0172,
 * docs/adr/doug-0055-redesign-vidro.md §9), the same inbox showing only what waits, as rows sorted by the chips and
 * found by the search, each opening its card to answer it in place as here, then the clients' change requests and the
 * team's ideas.
 */
/**
 * `embedded`: Decisões as a part of another page (Revisão in the lab's shape, docs/adr/doug-0045-simple-mode.md,
 * addendum 2026-11-27): the same rows and actions, without a title of its own, the page's padding or the tab's title.
 */
export function NotificationsPage({
  waitingOnly = false,
  embedded = false,
  request,
  inboxFilter,
  onFilterChange,
}: {
  waitingOnly?: boolean;
  embedded?: boolean;
  request?: string;
  inboxFilter?: NotificationFilter;
  onFilterChange?: (filter: NotificationFilter) => void;
}) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const channels = useChannels(org.id);
  const toast = useToast();
  const qc = useQueryClient();
  const live = useLiveStore();
  const [localFilter, setLocalFilter] = useState<NotificationFilter>("all");
  const filter = waitingOnly ? "waiting" : onFilterChange ? (inboxFilter ?? "all") : localFilter;
  const setFilter = onFilterChange ?? setLocalFilter;
  const list = useNotifications(org.id, filter);
  // "Esperando você" is Decisões now, one of the five places (docs/adr/doug-0055-redesign-vidro.md).
  const title = waitingOnly ? t("places.decisions") : t("notifications.title");
  const badge = useNotificationCount(org.id);
  const decisionsCount = useDecisionsCount();
  // The requests themselves: a spend goes under Gastos (`decisionKindOf`).
  const approvalList = useApprovals(org.id).data;
  const action = useNotificationAction(org.id);
  const reply = useNotificationReply(org.id);
  const [cur, setCur] = useState<string | null>(null);
  const [replying, setReplying] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const [replied, setReplied] = useState<Record<string, string>>({});
  const [resolving, setResolving] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  // Decisões' chips and search (docs/adr/doug-0055-redesign-vidro.md §9): the rows shown, nothing asked of the server.
  const [kindFilter, setKindFilter] = useState<DecisionFilter>("all");
  const [query, setQuery] = useState("");
  const later = useLater();

  const items = allItems(list.data);
  const counts = list.data?.pages[0]?.counts;
  const { fresh, pulse } = useArrivals(items, filter, list.isSuccess && !list.isPlaceholderData);
  const mine = dir.memberById.get(me.user.id)?.handle ?? null;
  // What everyone sees (a client's room is "Café Aurora", never its slug "cafe-aurora").
  const channelName = (id: string) => {
    const c = channels.data?.find((x) => x.id === id);
    return c ? channelTitle(c) : "";
  };
  // "Concluídas": by when each was marked done, waiting or not.
  const doneView = filter === "done";
  const waiting = doneView ? [] : sortWaiting(items.filter((n) => n.waiting));
  // Open precisely the notification the person followed, even if it is on a later page.
  // Never reopen it on a live update after they collapse it or complete the decision.
  const reached = useRef<string | undefined>(undefined);
  const target = request && waiting.find((n) => n.id === request && n.kind === "approval")?.id;
  const { hasNextPage, fetchNextPage, isFetching, isSuccess, isPlaceholderData } = list;
  useEffect(() => {
    if (!request || reached.current === request || !isSuccess || isPlaceholderData) return;
    if (!target) {
      if (hasNextPage && !isFetching) void fetchNextPage();
      return;
    }
    reached.current = request;
    setCur(target);
    setOpen(new Set([target]));
  }, [request, target, hasNextPage, fetchNextPage, isFetching, isSuccess, isPlaceholderData]);
  useEffect(() => {
    if (!target || target !== cur || !open.has(target)) return;
    const frame = requestAnimationFrame(() => {
      const row = element(target);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [target, cur, open]);
  const rest = doneView ? items : items.filter((n) => !n.waiting);
  const days = groupByDay(rest, undefined, doneView ? (n) => n.doneAt ?? n.updatedAt : undefined);
  const unreadTotal = counts?.unread ?? badge.data?.unread ?? 0;
  const waitingTotal = counts?.waiting ?? badge.data?.waiting ?? 0;
  const nothing = list.isSuccess && (counts?.all ?? 0) === 0 && items.length === 0;

  // The tab says how many are unread.
  useEffect(() => {
    if (embedded) return;
    const previous = document.title;
    document.title = waitingOnly
      ? title
      : unreadTotal
        ? t("notifications.docTitleUnread", { count: unreadTotal })
        : title;
    return () => {
      document.title = previous;
    };
  }, [unreadTotal, t, title, waitingOnly, embedded]);

  const markRead = (n: AppNotification) => {
    if (n.readAt === null) action.mutate({ type: "read", item: n, read: true });
  };

  /** Slide out, fold the space, then change the lists (the next item takes the cursor). */
  const leave = (n: AppNotification, then: () => void) => {
    if (replying === n.id) setReplying(null);
    const rows = [...document.querySelectorAll<HTMLElement>("[data-n]")];
    const i = rows.findIndex((r) => r.dataset.n === n.id);
    const next = rows[i + 1]?.dataset.n ?? rows[i - 1]?.dataset.n ?? null;
    const finish = () => {
      then();
      setLeaving((s) => {
        const copy = new Set(s);
        copy.delete(n.id);
        return copy;
      });
      if (cur === n.id || cur === null) {
        setCur(next);
        if (next) requestAnimationFrame(() => element(next)?.focus({ preventScroll: true }));
      }
    };
    const el = element(n.id);
    if (!el || prefersReducedMotion()) return finish();
    el.style.height = `${el.offsetHeight}px`;
    setLeaving((s) => new Set(s).add(n.id));
    // Inline (React doesn't own these rows' style): fold the space so the list closes up.
    later(() => {
      el.style.transition = "height .26s var(--out), padding .26s var(--out), border-color .26s";
      el.style.overflow = "hidden";
      el.style.borderTopColor = "transparent";
      el.style.height = "0px";
      el.style.paddingTop = "0px";
      el.style.paddingBottom = "0px";
    }, 180);
    later(finish, LEAVE_MS);
  };

  // Its own observer: a row's read or Feito on the page's `action` must not take over the clear's toast and Desfazer.
  const bulkAction = useNotificationAction(org.id);
  const bulk = useNotificationBulkPending(org.id);

  const done = (n: AppNotification) => {
    if (bulk) return;
    if (n.doneAt) {
      leave(n, () => action.mutate({ type: "done", item: n, done: false }));
      toast.show(t("notifications.toast.restored"), "info", {
        label: t("notifications.toast.undo"),
        run: () => action.mutate({ type: "done", item: { ...n, doneAt: null }, done: true }),
      });
      return;
    }
    const name = nameOf(t, dir, n.actors[0]);
    leave(n, () => action.mutate({ type: "done", item: n, done: true }));
    toast.show(
      t("notifications.toast.done"),
      "info",
      { label: t("notifications.toast.undo"), run: () => action.mutate({ type: "done", item: n, done: false }) },
      n.kind === "agent_question"
        ? t("notifications.toast.doneQuestion", { name })
        : n.kind === "approval"
          ? t("notifications.toast.doneApproval")
          : undefined,
    );
  };

  const snooze = (n: AppNotification, choice: SnoozeChoice) => {
    if (bulk) return;
    const until = snoozeTimes()[choice].toISOString();
    leave(n, () => action.mutate({ type: "snooze", item: n, until }));
    const title =
      choice === "hour"
        ? t("notifications.snoozeMenu.toastHour")
        : choice === "tomorrow"
          ? t("notifications.snoozeMenu.toastTomorrow")
          : t("notifications.snoozeMenu.toastNextWeek");
    toast.show(
      title,
      "info",
      { label: t("notifications.toast.undo"), run: () => action.mutate({ type: "snooze", item: n, until: null }) },
      n.latest.title ?? latestText(t, n.latest) ?? n.latest.quote ?? "",
    );
  };

  const connect = useConnectAi();
  const aiStatus = useAiStatus(org.id);
  const openNotification = useNotificationOpener();
  const notificationHref = useNotificationHref();
  // Its computer is ready and its agents have no AI yet: what comes next is connecting one.
  const connectsAi = (n: AppNotification) => connect !== null && opensConnectAi(n, aiStatus.data);
  /** "Abrir": the same place a click on its browser notification goes (`useNotificationOpener`). */
  const openReview = (n: AppNotification) => {
    markRead(n);
    void navigate({
      to: "/org/$orgId/review",
      params: { orgId: org.id },
      search: { part: "decisions", request: n.id },
    });
  };
  const openItem = (n: AppNotification) => {
    if (!waitingOnly && labShape(org) && n.kind === "approval" && n.waiting && n.source.approvalId)
      return openReview(n);
    markRead(n);
    openNotification(n, org.id, { ai: aiStatus.data });
  };

  const startReply = (n: AppNotification) => {
    if (!replyTarget(n)) {
      if (n.kind === "approval") toast.show(t("notifications.toast.decideThere"), "info");
      return;
    }
    setReplying(n.id);
    setCur(n.id);
    markRead(n);
  };

  const cancelReply = () => {
    const id = replying;
    setReplying(null);
    if (id) requestAnimationFrame(() => element(id)?.focus({ preventScroll: true }));
  };

  /** An agent got unblocked: its pixels burst, a line says so, then the card leaves. */
  const resolve = (n: AppNotification) => {
    setResolving(n.id);
    const face = element(n.id)?.querySelector<HTMLElement>(".ac-avatar");
    if (face) prepareBurst(face)();
    later(() => {
      leave(n, () => dropNotification(qc, org.id, n.id));
      setResolving(null);
    }, 1700);
  };

  const send = (n: AppNotification, text: string, choice?: boolean) => {
    const target = replyTarget(n);
    const body = text.trim();
    if (!target || !body) return;
    setSending(n.id);
    reply.mutate(
      { target, text: body, choice },
      {
        onSuccess: (res) => {
          setReplying(null);
          setDrafts((d) => {
            const { [n.id]: _, ...others } = d;
            return others;
          });
          markRead(n);
          const name = nameOf(t, dir, n.actors[0]);
          if (res.kind === "question") {
            live.answered({ ...res.question, answer: res.question.answer ?? body });
            toast.show(t("notifications.toast.answered", { name }), "info", undefined, body);
            resolve(n);
          } else {
            setReplied((r) => ({ ...r, [n.id]: body }));
            toast.show(
              t("notifications.toast.sent"),
              "info",
              { label: t("notifications.toast.see"), run: () => openItem(n) },
              body,
            );
          }
        },
        onSettled: () => setSending(null),
      },
    );
  };

  const filterUnread =
    filter === "all" || filter === "unread" ? (counts?.unread ?? 0) : items.filter((n) => n.readAt === null).length;

  const readAll = () => {
    const count = filterUnread;
    if (!count) return;
    action.mutate(
      { type: "readAll", filter },
      {
        onSuccess: (res) => {
          if (res.ids.length > 0)
            toast.show(t("notifications.toast.readAll", { count: res.ids.length }), "info", {
              label: t("notifications.toast.undo"),
              run: () =>
                action.mutate(
                  { type: "unreadMany", ids: res.ids },
                  { onError: (e) => toast.show(errorText(t, e), "error") },
                ),
            });
        },
        onError: (e) => toast.show(errorText(t, e), "error"),
      },
    );
  };

  const toggleRead = (n: AppNotification) => {
    if (bulk) return;
    action.mutate({ type: "read", item: n, read: n.readAt === null });
  };

  const doneAll = () =>
    bulkAction.mutate(
      { type: "doneAll", filter },
      {
        onSuccess: (res) => {
          setCur(null);
          if (res.ids.length)
            toast.show(t("notifications.toast.doneAll", { count: res.ids.length }), "info", {
              label: t("notifications.toast.undo"),
              run: () =>
                bulkAction.mutate(
                  { type: "undoneMany", ids: res.ids },
                  { onError: (e) => toast.show(errorText(t, e), "error") },
                ),
            });
        },
        onError: (e) => toast.show(errorText(t, e), "error"),
      },
    );

  const toggle = (n: AppNotification) => {
    setOpen((s) => {
      const copy = new Set(s);
      if (copy.has(n.id)) copy.delete(n.id);
      else copy.add(n.id);
      return copy;
    });
    setCur(n.id);
    markRead(n);
  };

  /**
   * A click on an item opens where it happened, as Open does. On a narrow screen the first tap on another item shows
   * its actions (a row under it) and the next one opens it; connecting an AI, the one next step there is, opens at once.
   */
  const select = (n: AppNotification) => {
    const first = cur !== n.id;
    setCur(n.id);
    if (first && matchesNow(NARROW) && !connectsAi(n)) return markRead(n);
    openItem(n);
  };

  const handlers: RowHandlers = {
    onSelect: select,
    onReply: startReply,
    onDone: done,
    onSnooze: snooze,
    onOpen: openItem,
    onOpenNew: (n) => {
      markRead(n);
      window.open(notificationHref(n, org.id), "_blank", "noopener");
    },
    onToggle: toggle,
    onToggleRead: toggleRead,
    onSend: send,
    onCancel: cancelReply,
    onDraft: (n, text) => setDrafts((d) => ({ ...d, [n.id]: text })),
  };

  // J/K (and arrows) move, E done, R reply, Enter opens, Escape closes the composer; Atalhos' rows press the same keys.
  const keyState = useRef({ items, cur, replying, handlers });
  keyState.current = { items, cur, replying, handlers };
  /** A key on `here` (or the current item); false when it means nothing there. */
  const pressKey = useCallback((key: string, here: HTMLElement | null, newTab = false) => {
    const { items: all, cur: current, handlers: h } = keyState.current;
    const at = here ?? (current ? element(current) : null);
    if (key === "j" || key === "k" || key === "arrowdown" || key === "arrowup") {
      const rows = [...document.querySelectorAll<HTMLElement>(".nt [data-n]")];
      const i = at ? rows.indexOf(at) : -1;
      const down = key === "j" || key === "arrowdown";
      const next = rows[i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + (down ? 1 : -1)))];
      if (next?.dataset.n) {
        setCur(next.dataset.n);
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
      }
      return true;
    }
    const n = all.find((x) => x.id === at?.dataset.n);
    if (!n) return false;
    if (key === "e") h.onDone(n);
    else if (key === "u") h.onToggleRead(n);
    else if (key === "r") h.onReply(n);
    else if (key === "enter") {
      if (newTab) h.onOpenNew(n);
      else h.onOpen(n);
    } else return false;
    return true;
  }, []);
  // Atalhos' Mover moved the cursor: the row takes the focus the closing menu would give back to its button.
  const movedByMenu = useRef(false);
  const menuPress = (key: string) => {
    movedByMenu.current = key === "j";
    pressKey(key, null);
  };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const { cur: current, replying: open, handlers: h } = keyState.current;
      const target = e.target instanceof Element ? e.target : null;
      if (e.key === "Escape" && open) {
        h.onCancel();
        return;
      }
      if (target?.closest("input, textarea, [contenteditable], [role=dialog], [role=menu], [role=listbox]")) return;
      // Cmd/Ctrl+Enter opens in a new tab; any other key with a modifier is the browser's.
      const newTab = e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.altKey;
      if ((e.metaKey || e.ctrlKey || e.altKey) && !newTab) return;
      if (target?.closest("button") && (e.key === "Enter" || e.key === " ")) return;
      const here = target?.closest<HTMLElement>("[data-n]") ?? (current ? element(current) : null);
      const key = e.key.toLowerCase();
      // Arrows move only from an item; J and K from anywhere on the page.
      if ((key === "arrowdown" || key === "arrowup") && !here) return;
      if (pressKey(key, here, newTab)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pressKey]);

  const stateOf = (n: AppNotification): RowState => ({
    cur: cur === n.id,
    open: open.has(n.id),
    replying: replying === n.id,
    sending: sending === n.id,
    draft: drafts[n.id] ?? "",
    replied: replied[n.id],
    fresh: fresh.has(n.id),
    pulse: pulse.has(n.id),
    leaving: leaving.has(n.id),
    busy: bulk,
  });

  const summary = nothing
    ? t("notifications.summaryNothing")
    : [
        waitingTotal ? t("notifications.summaryWaiting", { count: waitingTotal }) : "",
        unreadTotal ? t("notifications.summaryUnread", { count: unreadTotal }) : t("notifications.summaryAllRead"),
      ]
        .filter(Boolean)
        .join(" · ");
  const calmLook = lookOf(dir.agents[0]) ?? true;
  // What the keys act on: Atalhos' rows other than moving wait for one.
  const onCur = cur !== null && items.some((x) => x.id === cur);

  /** Atalhos: the keys' menu, its rows pressing the same keys. */
  // The keys' list: its own menu on the inbox, the end of Decisões' "···" there.
  const onKeysClosed = () => {
    const moved = movedByMenu.current ? keyState.current.cur : null;
    if (moved) element(moved)?.focus({ preventScroll: true });
    movedByMenu.current = false;
  };
  const keysItems = (
    <>
      <MenuHeading>{t("notifications.keys.title")}</MenuHeading>
      <MenuItem hint="J · K" disabled={items.length === 0} onSelect={() => menuPress("j")}>
        {t("notifications.keys.move")}
      </MenuItem>
      <MenuItem hint="E" disabled={!onCur} onSelect={() => menuPress("e")}>
        {t("notifications.keys.done")}
      </MenuItem>
      <MenuItem hint="U" disabled={!onCur} onSelect={() => menuPress("u")}>
        {t("notifications.keys.unread")}
      </MenuItem>
      <MenuItem hint="R" disabled={!onCur} onSelect={() => menuPress("r")}>
        {t("notifications.keys.reply")}
      </MenuItem>
      <MenuItem hint="↵" disabled={!onCur} onSelect={() => menuPress("enter")}>
        {t("notifications.keys.open")}
      </MenuItem>
    </>
  );
  const keysMenu = (trigger: ReactNode) => (
    <Menu align="end" label={t("notifications.keys.title")} onClosed={onKeysClosed} trigger={trigger}>
      {keysItems}
    </Menu>
  );

  if (waitingOnly) {
    // Proposals have their own section (Ideias do time): their pointer row would say them twice.
    const decisions = waiting.filter((n) => n.kind !== "proposal_waiting");
    const shown = decisions.filter(
      (n) =>
        inDecisionFilter(
          kindFilter,
          n,
          n.kind === "approval" ? approvalList?.find((x) => x.id === n.source.approvalId) : undefined,
        ) && matchesQuery(query, notificationTexts(n, [nameOf(t, dir, n.actors[0]), sourceOf(t, n, channelName)?.[1]])),
    );
    const narrowed = kindFilter !== "all" || query.trim() !== "";
    const empty = list.isSuccess && kindFilter !== "proposals" && shown.length === 0 && (
      <EmptyState
        size="panel"
        agent={narrowed ? undefined : calmLook}
        mood="deal"
        actions={
          narrowed ? (
            <Button
              onClick={() => {
                setKindFilter("all");
                setQuery("");
              }}
            >
              {t("decisionsPage.showAll")}
            </Button>
          ) : undefined
        }
      >
        {narrowed
          ? t("ux.noDecisionMatch", { filter: t(DECISION_FILTER_LABELS[kindFilter]) })
          : t("notifications.noneWaiting")}
      </EmptyState>
    );
    return (
      <div className={embedded ? "nt dc dc--part" : "page page--list nt dc"}>
        <DecisionsHead
          title={embedded ? undefined : title}
          filter={kindFilter}
          onFilter={(f) => {
            setKindFilter(f);
            setCur(null);
          }}
          // One count everywhere (the sidebar's, the home's widget and the phone's tab bar read the same).
          total={decisionsCount ?? decisions.length}
          query={query}
          onQuery={setQuery}
        />
        {list.isPending && <LoadingCards count={3} />}
        {list.isError && !list.data && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
        {request && !target && !hasNextPage && list.isSuccess && reached.current !== request && (
          <p role="status" className="muted">
            {t("ux.requestNoLongerWaiting")}
          </p>
        )}
        {kindFilter !== "all" && empty}
        {shown.length > 0 && (
          <section className="dc-section dc-section--first" aria-label={t("notifications.wait.title")}>
            <h2 className="vd-label dc-section__label">
              {t(shown.every((n) => n.kind === "approval") ? "ux.decisionApprovals" : "notifications.wait.title")} ·{" "}
              {shown.length}
              {hasNextPage && "+"}
            </h2>
            <ul className="dc-grid">
              {shown.map((n) => (
                <DecisionRow
                  key={n.id}
                  n={n}
                  s={stateOf(n)}
                  h={handlers}
                  dir={dir}
                  mine={mine}
                  resolving={resolving === n.id}
                  channelName={channelName}
                  connectsAi={connectsAi(n)}
                />
              ))}
            </ul>
          </section>
        )}
        {list.hasNextPage && (
          <div className="nt-more-pages">
            <Button
              variant="ghost"
              size="sm"
              loading={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              {t("notifications.more")}
            </Button>
          </div>
        )}
        {kindFilter === "all" && <TeamIdeas query={query} empty={empty} />}
        {kindFilter === "all" && <ClientChanges query={query} />}
        {kindFilter === "proposals" && <TeamIdeas query={query} showEmpty />}
      </div>
    );
  }

  return (
    <div className="page page--list nt">
      <PageHeader
        title={title}
        // The counts the sidebar already has show at once, the list's own replace them, on the title's row.
        count={(list.isSuccess || badge.isSuccess) && summary}
        actions={
          <>
            {keysMenu(
              <Button variant="ghost" className="nt-keys-btn">
                {t("notifications.keys.title")}
              </Button>,
            )}
            <Button disabled={doneView || !filterUnread || action.isPending || bulk} onClick={readAll}>
              {t("notifications.readAll")}
            </Button>
            <Button disabled={!canClearAll(filter, counts, items) || action.isPending || bulk} onClick={doneAll}>
              {t("notifications.doneAll")}
            </Button>
          </>
        }
      />

      <div className="nt-tb">
        <div className="nt-segwrap">
          <Segmented
            label={t("notifications.filters")}
            value={filter}
            onValueChange={(f) => {
              setFilter(f);
              setCur(null);
            }}
            options={[
              ...NOTIFICATION_FILTERS.map((f) => ({
                value: f,
                label: t(`notifications.filter.${f}`),
                hint: counts?.[f] ? counts[f] : undefined,
              })),
              { value: "done" as const, label: t("notifications.filter.done"), hint: undefined },
            ]}
          />
        </div>
      </div>

      {list.isPending && <LoadingCards count={3} />}
      {list.isError && !list.data && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}

      {nothing && filter === "all" && (
        // Nobody waiting on you: the Doug asleep (docs/adr/doug-0060-animations.md).
        <EmptyState size="page" art={<DougFace size={88} face="sleeping" />} title={t("notifications.calmTitle")}>
          {t("notifications.calmText")}
        </EmptyState>
      )}

      {list.isSuccess && items.length === 0 && !(nothing && filter === "all") && (
        <EmptyState
          size="panel"
          // Nobody waiting and all read are wins: the others are only a filter with nothing in it.
          agent={filter === "waiting" || filter === "unread" ? calmLook : undefined}
          mood="deal"
          actions={
            filter !== "waiting" && filter !== "unread" && !doneView ? (
              <Button
                onClick={() => {
                  setFilter("all");
                  setCur(null);
                }}
              >
                {t("notifications.filter.all")}
              </Button>
            ) : undefined
          }
        >
          {filter === "waiting"
            ? t("notifications.noneWaiting")
            : filter === "unread"
              ? t("notifications.noneUnread")
              : doneView
                ? t("notifications.noneDone")
                : t("notifications.noneHere")}
        </EmptyState>
      )}

      <div className="ac-groups">
        {waiting.length > 0 && (
          <section className="nt-wait" aria-label={t("notifications.wait.title")}>
            <GroupHeading title={t("notifications.wait.title")} count={waiting.length} />
            <div className="nt-wait__cards">
              {waiting.map((n) => (
                <WaitCard
                  onReview={labShape(org) ? openReview : undefined}
                  key={n.id}
                  n={n}
                  s={stateOf(n)}
                  h={handlers}
                  dir={dir}
                  mine={mine}
                  resolving={resolving === n.id}
                  channelName={channelName}
                />
              ))}
            </div>
          </section>
        )}

        {days.map(([day, rows]) => {
          const unread = rows.filter((n) => n.readAt === null).length;
          return (
            <section key={day} className="nt-day" aria-label={t(`notifications.day.${day}`)}>
              <GroupHeading
                title={t(`notifications.day.${day}`)}
                count={unread ? t("notifications.dayUnread", { count: unread }) : rows.length}
              />
              <div className="list-card nt-list">
                {rows.map((n) => (
                  <Row key={n.id} n={n} s={stateOf(n)} h={handlers} dir={dir} mine={mine} channelName={channelName} />
                ))}
              </div>
            </section>
          );
        })}
      </div>

      {list.hasNextPage && (
        <div className="nt-more-pages">
          <Button variant="ghost" size="sm" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {t("notifications.more")}
          </Button>
        </div>
      )}
    </div>
  );
}
