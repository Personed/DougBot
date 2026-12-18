/*
 * Lab Home ("Meu Mural", docs/adr/doug-0045-simple-mode.md, ADR 0108, ADR 0135):
 * Hero team-agenda tile with side-by-side clean person lanes (Hoje / Amanhã / Semana + drag-to-reorder priority),
 * personal portal tasks ("Suas tarefas"), and a calm bottom Bento row (Esperando você + Aprovados p/ agendar,
 * compact Em revisão with real thumbnails + client filters, and Agentes trabalhando + Rotinas de hoje), plus any
 * custom widgets pinned to the user's home board.
 */
import type {
  AgentStatus,
  Dashboard,
  PlanCard,
  PortalItem,
  Routine,
  TeamAgendaTask,
  VideoReviewSummary,
  WaitingItem,
} from "@talos/client";
import {
  frozenBoard,
  useAgentStatuses,
  useChannels,
  useDms,
  useHomeBoard,
  useMoveInQueue,
  usePortalMine,
  usePortalToSchedule,
  useRoutines,
  useSetChatPrefs,
  useSettleAlert,
  useTeamAgenda,
  useVideoReviews,
  useWaitingOnMe,
} from "@talos/client";
import { channelTitle } from "@talos/client/lib/channel-name";
import { HOME_SECTIONS, type HomeSection } from "@talos/client/lib/chat-look";
import { capitalize, formatTime } from "@talos/client/lib/format";
import { askStandsFor } from "@talos/client/lib/home";
import { homeWidgetsOf, toggleWidget } from "@talos/client/lib/home-widgets";
import { previewBody } from "@talos/client/lib/message-body";
import { can } from "@talos/client/lib/permissions";
import { portalClientName, portalWhen } from "@talos/client/lib/portal";
import {
  type AgendaItem,
  type AgendaPerson,
  addDays,
  agendaByAssignee,
  agendaView,
  daysBetween,
  localDay,
  queueMoveFor,
  TEAM_AGENDA_DAYS,
  tasksByDay,
} from "@talos/client/lib/team-agenda";
import { looksUnread } from "@talos/client/lib/unread";
import {
  Avatar,
  Button,
  cx,
  Icon,
  Menu,
  MenuCheckboxItem,
  Segmented,
  Select,
  Skeleton,
  SkeletonGroup,
  useAfterSkeleton,
  useNow,
} from "@talos/ui";
import { useMotionCue } from "@talos/ui/boot";
import { Link, useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type KeyboardEvent, lazy, type ReactNode, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { ActorAvatar, AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { CommandCenterNav } from "@/components/CommandCenterNav";
import { useOrg } from "@/components/org-context";
import { useQueueDrag } from "@/components/queue-drag";
import { usePortalOn } from "@/components/sidebar-setup-hooks";
import { useReviewWords } from "@/components/video-review/words";
import { HomeRoster } from "@/components/widgets/HomeRoster";
import { HomeWidgets } from "@/components/widgets/HomeWidgets";

const LazyNewWidgetDialog = lazy(() =>
  import("@/components/dashboards/NewWidgetDialog").then((m) => ({ default: m.NewWidgetDialog })),
);
const LazyScheduleDialog = lazy(() =>
  import("@/components/portal/ScheduleDialog").then((m) => ({ default: m.ScheduleDialog })),
);
const LazyWidgetBoard = lazy(() =>
  import("@/components/widgets/WidgetBoard").then((m) => ({ default: m.WidgetBoard })),
);
const LazyWidgetPanel = lazy(() =>
  import("@/components/widgets/WidgetPanel").then((m) => ({ default: m.WidgetPanel })),
);

import { useDecisionsCount } from "@/hooks/useDecisionsCount";
import { useDirectory } from "@/hooks/useDirectory";
import { useOpenParam } from "@/lib/open-param";
import { useToast } from "@/lib/toast";
import "@/pages/portal.css";
import "./lab-home.css";

const ALL = "all";
const WEEK = "week";
const WEEKS_AHEAD = 8;
const MAX_UNREAD = 4;
const REVIEW_PREVIEW = 4;
const MAX_ROUTINES = 4;
const NEXT_PORTAL_SHOWN = 5;
const GHOST_LANES = ["64%", "52%", "70%"];

type Dir = ReturnType<typeof useDirectory>;
type Go = { to: string; params?: Record<string, string>; search?: Record<string, string> };
type WaitEntry = { item: WaitingItem; place: Go; count: number };

/** Where an item waiting on me is answered: its thread, the agent's DM, or its channel. */
function placeOf(item: WaitingItem): Go | null {
  const s = item.source;
  // What a routine found (doug-0165): the routine, where its last run says what it checked.
  if (item.kind === "routine_alert")
    return s.routineId ? { to: "/org/$orgId/routines", search: { open: s.routineId } } : { to: "/org/$orgId/routines" };
  const agent = item.asker?.type === "agent" ? item.asker.id : null;
  if (s.threadId) return { to: "/org/$orgId/threads/$threadId", params: { threadId: s.threadId } };
  if (s.dmId && agent)
    return {
      to: "/org/$orgId/dm/agent/$agentId",
      params: { agentId: agent },
      ...(s.messageId ? { search: { m: s.messageId } } : {}),
    };
  if (s.channelId)
    return {
      to: "/org/$orgId/c/$channelId",
      params: { channelId: s.channelId },
      ...(s.messageId ? { search: { m: s.messageId } } : {}),
    };
  if (agent) return { to: "/org/$orgId/dm/agent/$agentId", params: { agentId: agent } };
  return null;
}

const dateOf = (day: string) => {
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
};

function shortDay(locale: string, day: string) {
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(dateOf(day));
}

function dayLabel(t: TFunction, locale: string, day: string, today: string) {
  const away = daysBetween(today, day);
  if (away === 0) return t("home.agenda.todayShort");
  if (away === 1) return t("home.agenda.tomorrowShort");
  return new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric" }).format(dateOf(day));
}

function chipDay(t: TFunction, locale: string, day: string, today: string) {
  const away = daysBetween(today, day);
  if (away === 0) return t("home.agenda.todayChip");
  if (away === 1) return t("home.agenda.tomorrowChip");
  return capitalize(new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric" }).format(dateOf(day)), locale);
}

export function LabHome() {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const orgId = org.id;
  const api = useApi();
  const navigate = useNavigate();
  const dir = useDirectory(orgId);
  const now = useNow(60_000);
  const today = localDay(new Date(now));
  const tomorrow = addDays(today, 1);

  const admin = can(org, "administrator");
  const portalOn = usePortalOn();
  const hidden = new Set(org.chatPrefs?.homeHidden ?? []);
  const shows = (section: HomeSection) => !hidden.has(section);

  const waiting = useWaitingOnMe(orgId);
  const dmsQuery = useDms(orgId);
  const channelsQuery = useChannels(orgId);
  const dms = dmsQuery.data ?? [];
  const channels = channelsQuery.data ?? [];
  const channelById = new Map(channels.map((c) => [c.id, c]));
  const statuses = useAgentStatuses(orgId).data ?? [];
  const reviews = useVideoReviews(orgId).data ?? [];
  const routines = useRoutines(orgId).data ?? [];

  // Team agenda state lives at top level so header subtitle counts stay synchronized with today's workload.
  const [weeks, setWeeks] = useState(0);
  const [day, setDay] = useState<string>(today);
  const [picked, setPicked] = useState(ALL);
  const from = addDays(today, weeks * TEAM_AGENDA_DAYS);
  const agendaQuery = useTeamAgenda(orgId, from, TEAM_AGENDA_DAYS, admin);
  const agenda = agendaQuery.data;

  const mineQuery = usePortalMine(orgId, portalOn);
  const mine = mineQuery.data;
  const toSchedule = usePortalToSchedule(orgId, portalOn && can(org, "assign_work")).data?.items ?? [];
  const [scheduling, setScheduling] = useState<PortalItem | null>(null);

  const hasDashboards = Boolean((api as { dashboards?: unknown }).dashboards);
  const home = useHomeBoard(orgId, hasDashboards);
  const [arranging, setArranging] = useState(false);
  const [adding, setAdding] = useState(false);
  const [widgetId, setWidgetId] = useOpenParam("widget");

  const activeBoard: Dashboard | null = home.chosen
    ? frozenBoard(home.chosen, org)
    : home.own
      ? frozenBoard(home.own, org)
      : null;
  const ownEditable = home.own ? frozenBoard(home.own, org).canEdit : false;
  const editable = activeBoard ? activeBoard.canEdit || ownEditable : false;
  const widgets = activeBoard?.widgets ?? [];
  const canAddWidget = editable && (!home.chosen || Boolean(activeBoard?.canEdit));
  const canArrangeWidgets = Boolean(activeBoard?.canEdit && widgets.length > 0);

  const go = (g: Go) => void navigate({ to: g.to, params: { orgId, ...g.params }, search: g.search ?? {} } as never);
  const agentName = (id: string) => dir.agentById.get(id)?.name ?? "";

  // Deduplicate waiting asks by destination conversation/thread.
  const asks = new Map<string, WaitEntry>();
  for (const item of waiting.data?.items ?? []) {
    const place = placeOf(item);
    if (!place) continue;
    // Each thing a routine found is its own row; asks of one conversation are one.
    const key = item.kind === "routine_alert" ? item.id : `${place.to}:${Object.values(place.params ?? {}).join()}`;
    const had = asks.get(key);
    if (had) had.count += 1;
    else asks.set(key, { item, place, count: 1 });
  }
  const dmChannels = new Set(dms.map((d) => d.channelId));
  // A conversation an ask already stands for is that one row, carrying what is unread there: never listed twice.
  const standsFor = (
    conversation: { channelId: string; lastMessageId?: string | null | undefined },
    unread: number,
  ) => {
    const row = [...asks.values()].find((a) => askStandsFor(a.item, conversation));
    if (row) row.count = Math.max(row.count, unread);
    return Boolean(row);
  };
  const unreadDms = dms.filter(
    (d) => d.unread > 0 && !standsFor({ channelId: d.channelId, lastMessageId: d.lastMessage?.id }, d.unread),
  );
  const unreadChannels = channels.filter(
    (c) =>
      !dmChannels.has(c.id) &&
      looksUnread(c) &&
      !standsFor({ channelId: c.id, lastMessageId: c.lastMessage?.id }, c.unreadCount ?? 0),
  );
  const waitRows = [...asks.values()];
  const working = statuses.filter((s) => s.work?.state === "working");
  const inReview = reviews.filter((r) => r.status === "in_review");
  const todayStr = new Date(now).toDateString();
  const todayRoutines = routines
    .filter((r) => r.nextRunAt && new Date(r.nextRunAt).toDateString() === todayStr)
    .sort((a, b) => (a.nextRunAt ?? "").localeCompare(b.nextRunAt ?? ""));

  const loading = waiting.isPending || dmsQuery.data === undefined || channelsQuery.data === undefined;
  const arrived = useAfterSkeleton(loading);

  // Header summary counts
  const personName = (a: TeamAgendaTask["assignee"]) =>
    a.type === "agent"
      ? (dir.anyAgent(a.id)?.name ?? t("channel.unknownAgent"))
      : (dir.memberById.get(a.id)?.name ?? t("channel.unknownPerson"));
  const isMe = (p: AgendaPerson) => p.assignee.type === "person" && p.assignee.id === me.user.id;
  const everyone: AgendaPerson[] = agenda
    ? [...agendaByAssignee(agenda, personName)].sort((a, b) => Number(isMe(b)) - Number(isMe(a)))
    : [];

  const todaySummaryPeople =
    weeks === 0 && agenda ? agendaView(everyone, { today, from, day: today }) : ([] as AgendaPerson[]);
  const agendaLate = everyone.reduce((sum, p) => sum + p.late, 0);
  const agendaToday = todaySummaryPeople.reduce((sum, p) => sum + p.count, 0);
  const portalLate = mine?.late.length ?? 0;
  const portalToday = mine?.today.length ?? 0;
  const lateTotal = admin && agenda ? agendaLate : portalLate;
  const todayTotal = admin && agenda ? agendaToday : portalToday;
  const showQueues = !org.hiddenTools?.includes("whatsapp") && org.chatPrefs?.homeWidgets?.includes("whatsapp");
  const decisions = useDecisionsCount();
  // A decision may already have a row in the list. Never add those two counts together.
  const waitingTotal =
    Math.max(waitRows.length, showQueues ? (decisions ?? 0) : 0) +
    toSchedule.length +
    unreadDms.length +
    unreadChannels.length;

  const dateLabel = capitalize(
    new Intl.DateTimeFormat(i18n.language, { weekday: "long", day: "numeric", month: "short" }).format(new Date(now)),
    i18n.language,
  );
  const summaryParts = [
    dateLabel,
    lateTotal > 0 ? t("home.agenda.lateCount", { count: lateTotal }) : "",
    todayTotal > 0 ? t("home.agenda.todayCount", { count: todayTotal }) : "",
    waitingTotal > 0 ? t("home.summary.waiting", { count: waitingTotal }) : "",
    working.length > 0 ? t("sky.working", { count: working.length }) : "",
  ].filter(Boolean);
  const subtitle = loading
    ? t("lab.home.subtitle")
    : showQueues || summaryParts.length > 1
      ? summaryParts.join(" · ")
      : [dateLabel, t("home.summary.calm")].join(" · ");

  const summaryRef = useRef<HTMLParagraphElement>(null);
  useMotionCue(summaryRef, loading ? null : subtitle, "tab");
  const showTeamAgenda = admin && shows("team") && Boolean(agenda) && (weeks > 0 || everyone.length > 0);
  const showPortalTasks =
    portalOn &&
    shows("tasks") &&
    Boolean(mine && mine.late.length + mine.today.length + mine.next.length + mine.undated.length > 0);

  return (
    <div className="lab-home">
      <div className="lab-home__wrap">
        <header className="lab-home__header">
          <div className="lab-home__greet">
            <h1 className="lab-home__title">{t("ux.dashboardTitle")}</h1>
            <p ref={summaryRef} className="lab-home__status">
              {subtitle}
            </p>
          </div>
          <div className="lab-home__actions">
            <HomeCustomize hidden={hidden} admin={admin} portalOn={portalOn} />
            {canArrangeWidgets && (
              <Button
                size="sm"
                icon={arranging ? "check" : "grid"}
                aria-pressed={arranging}
                onClick={() => setArranging((v) => !v)}
              >
                {arranging ? t("widgets.organize.done") : t("widgets.organize.start")}
              </Button>
            )}
            {canAddWidget && (
              <Button
                size="sm"
                variant="primary"
                icon="plus"
                aria-label={t("widgets.add.label")}
                onClick={() => setAdding(true)}
              >
                {t("widgets.add.short")}
              </Button>
            )}
          </div>
        </header>

        <CommandCenterNav orgId={orgId} />
        {showQueues && <HomeWidgets queuesOnly />}

        {/* On a phone browser (where the sidebar is absent), Conversas starts with the conversations list. */}
        <HomeRoster />

        {loading && (
          <SkeletonGroup label={t("common.loadingList")} className="lab-mural__tile lab-mural__ghost">
            <Skeleton width={160} />
            <div className="lab-mural__lanes">
              {GHOST_LANES.map((w) => (
                <div key={w} className="lab-mural__lane">
                  <div className="lab-mural__lane-who">
                    <Skeleton shape="circle" width={24} height={24} />
                    <Skeleton width="45%" />
                  </div>
                  <div className="lab-mural__ghost-rows">
                    <Skeleton width={w} />
                    <Skeleton width="82%" />
                  </div>
                </div>
              ))}
            </div>
          </SkeletonGroup>
        )}

        <div className={cx("lab-mural__stack", arrived && "ac-after-skeleton")}>
          {showTeamAgenda && agenda && (
            <TeamAgendaMural
              orgId={orgId}
              today={today}
              tomorrow={tomorrow}
              from={from}
              weeks={weeks}
              day={day}
              picked={picked}
              everyone={everyone}
              nameOf={personName}
              onWeeks={(n) => {
                setWeeks(n);
                setDay(n === 0 ? today : WEEK);
              }}
              onDay={setDay}
              onPick={setPicked}
            />
          )}

          {showPortalTasks && mine && <PortalTasksMural orgId={orgId} mine={mine} />}

          {shows("board") && (
            <div className="lab-mural__bento">
              <WaitingTile
                orgId={orgId}
                loading={loading}
                waitRows={waitRows}
                toSchedule={toSchedule}
                unreadDms={unreadDms}
                unreadChannels={unreadChannels}
                channelById={channelById}
                dmChannels={dmChannels}
                dir={dir}
                agentName={agentName}
                onSchedule={(item) => setScheduling(item)}
                onOpen={go}
              />

              {inReview.length > 0 && <ReviewTile orgId={orgId} reviews={inReview} />}

              <AgentsRoutinesTile
                orgId={orgId}
                loading={loading}
                working={working}
                routines={shows("routines") ? todayRoutines : []}
                channelById={channelById}
                dmChannels={dmChannels}
                agentName={agentName}
                onOpen={go}
              />
            </div>
          )}

          {!shows("board") && shows("routines") && todayRoutines.length > 0 && (
            <section className="lab-mural__tile" aria-label={t("lab.home.routines")}>
              <div className="lab-mural__head">
                <h2 className="lab-mural__title">
                  {t("lab.home.routines")}
                  <span className="lab-mural__count tabular">{todayRoutines.length}</span>
                </h2>
                <Link className="lab-mural__more" to="/org/$orgId/routines" params={{ orgId }}>
                  {t("home.seeAll")}
                </Link>
              </div>
              <RoutineList routines={todayRoutines} agentName={agentName} onOpen={go} />
            </section>
          )}

          {activeBoard && widgets.length > 0 && (
            <section
              className="lab-mural__widgets"
              aria-label={home.chosenId ? activeBoard.title || t("widgets.home") : t("widgets.home")}
            >
              <div className="lab-mural__head">
                <h2 className="lab-mural__title">
                  {home.chosenId ? activeBoard.title || t("widgets.home") : t("widgets.home")}
                  <span className="lab-mural__count tabular">{widgets.length}</span>
                </h2>
                <Link className="lab-mural__more" to="/org/$orgId/dashboards" params={{ orgId }}>
                  {t("dashboards.seeAll")}
                </Link>
              </div>
              <Suspense fallback={null}>
                <LazyWidgetBoard
                  orgId={orgId}
                  board={activeBoard}
                  arranging={arranging && activeBoard.canEdit}
                  onOpen={(id) => setWidgetId(id)}
                />
              </Suspense>
            </section>
          )}
        </div>
      </div>

      {scheduling && (
        <Suspense fallback={null}>
          <LazyScheduleDialog item={scheduling} onClose={() => setScheduling(null)} />
        </Suspense>
      )}
      {widgetId && (
        <Suspense fallback={null}>
          <LazyWidgetPanel orgId={orgId} widgetId={widgetId} onClose={() => setWidgetId(null)} />
        </Suspense>
      )}
      {hasDashboards && adding && (
        <Suspense fallback={null}>
          <LazyNewWidgetDialog
            orgId={orgId}
            open={adding}
            onClose={() => setAdding(false)}
            dashboardId={home.chosen ? home.chosen.id : null}
          />
        </Suspense>
      )}
    </div>
  );
}

/** "Personalizar": toggles visible Mural sections per member across devices. */
function HomeCustomize({ hidden, admin, portalOn }: { hidden: Set<HomeSection>; admin: boolean; portalOn: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const save = useSetChatPrefs(org.id);
  const offered = HOME_SECTIONS.filter((s) =>
    s === "since" ? false : s === "team" ? admin : s === "tasks" ? portalOn : true,
  );
  const toggle = (section: HomeSection, show: boolean) => {
    const next = new Set(hidden);
    if (show) next.delete(section);
    else next.add(section);
    save.mutate({ homeHidden: HOME_SECTIONS.filter((s) => next.has(s)) });
  };
  return (
    <Menu
      align="end"
      label={t("home.customize.title")}
      trigger={
        <Button size="sm" icon="settings">
          {t("home.customize.button")}
        </Button>
      }
    >
      {!org.hiddenTools?.includes("whatsapp") && (
        <MenuCheckboxItem
          checked={org.chatPrefs?.homeWidgets?.includes("whatsapp") ?? false}
          onCheckedChange={() =>
            save.mutate({ homeWidgets: toggleWidget(homeWidgetsOf(org.chatPrefs, portalOn), "whatsapp") })
          }
        >
          {t("common.whatsAppQueue")}
        </MenuCheckboxItem>
      )}
      {offered.map((section) => (
        <MenuCheckboxItem
          key={section}
          checked={!hidden.has(section)}
          onCheckedChange={(show) => toggle(section, show)}
        >
          {t(`home.customize.sections.${section}`)}
        </MenuCheckboxItem>
      ))}
    </Menu>
  );
}

/**
 * Hero Bento Tile: side-by-side clean person lanes ("Dia da equipe") defaulting to Hoje, with Hoje/Amanhã/Semana
 * switching, week pagination, optional person filter, and drag/keyboard queue reordering (ADR doug-0022).
 */
function TeamAgendaMural({
  orgId,
  today,
  tomorrow,
  from,
  weeks,
  day,
  picked,
  everyone,
  nameOf,
  onWeeks,
  onDay,
  onPick,
}: {
  orgId: string;
  today: string;
  tomorrow: string;
  from: string;
  weeks: number;
  day: string;
  picked: string;
  everyone: AgendaPerson[];
  nameOf: (a: TeamAgendaTask["assignee"]) => string;
  onWeeks: (n: number) => void;
  onDay: (d: string) => void;
  onPick: (who: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const move = useMoveInQueue(orgId);
  const [said, setSaid] = useState("");
  const dropTo = useRef<(lane: string, id: string, index: number) => void>(() => {});
  const drag = useQueueDrag({ enabled: true, onDrop: (lane, id, index) => dropTo.current(lane, id, index) });

  const keyOf = (p: AgendaPerson) => `${p.assignee.type}:${p.assignee.id}`;
  const chosen = picked === ALL ? [] : everyone.filter((p) => keyOf(p) === picked);
  const whose = chosen.length > 0 ? chosen : everyone;
  const days = Array.from({ length: TEAM_AGENDA_DAYS }, (_, i) => addDays(from, i));
  const shownDay = day === WEEK || !days.includes(day) ? null : day;

  const weekList = agendaView(whose, { today, from, day: null });
  const weekTotal = weekList.reduce((sum, p) => sum + p.count, 0);
  const dayCounts = tasksByDay(weekList);
  const list = agendaView(whose, { today, from, day: shownDay });
  const total = list.reduce((sum, p) => sum + p.count, 0);

  const countForDay = (d: string) => agendaView(whose, { today, from, day: d }).reduce((sum, p) => sum + p.count, 0);

  const dayOptions =
    weeks === 0
      ? [
          { value: today, label: t("home.agenda.todayChip"), hint: countForDay(today) || undefined },
          { value: tomorrow, label: t("home.agenda.tomorrowChip"), hint: countForDay(tomorrow) || undefined },
          { value: WEEK, label: t("home.agenda.thisWeek"), hint: weekTotal || undefined },
        ]
      : [
          { value: WEEK, label: t("home.agenda.wholeWeek"), hint: weekTotal || undefined },
          ...days.map((d) => ({
            value: d,
            label: chipDay(t, i18n.language, d, today),
            hint: dayCounts.get(d) || undefined,
          })),
        ];

  const moveTo = (lane: string, id: string, index: number) => {
    const shown = list.find((p) => keyOf(p) === lane);
    const whole = everyone.find((p) => keyOf(p) === lane);
    if (!shown || !whole) return;
    const queue = whole.tasks.map((i) => i.task.id);
    const at = queueMoveFor(
      queue,
      shown.tasks.map((i) => i.task.id),
      id,
      index,
    );
    if (!at) return;
    move.mutate({ assignee: shown.assignee, taskId: id, afterId: at.afterId });
    const others = shown.tasks.filter((i) => i.task.id !== id);
    const number = shown.tasks.find((i) => i.task.id === id)?.task.number ?? 0;
    setSaid(t("home.agenda.queue.moved", { number, place: Math.min(index, others.length) + 1, count: shown.count }));
  };
  dropTo.current = moveTo;

  return (
    <section className="lab-mural__tile lab-mural__hero" aria-label={t("home.agenda.title")}>
      <div className="lab-mural__head">
        <div className="lab-mural__head-left">
          <h2 className="lab-mural__title">
            {t("home.agenda.title")}
            <span className="lab-mural__count tabular">{total}</span>
          </h2>
          {everyone.length > 1 && (
            <Select
              size="sm"
              align="start"
              aria-label={t("home.agenda.who")}
              value={chosen.length > 0 ? picked : ALL}
              onValueChange={onPick}
              options={[
                { value: ALL, label: t("home.agenda.everyone") },
                ...everyone.map((p) => ({
                  value: keyOf(p),
                  label: nameOf(p.assignee),
                  leading: <ActorAvatar actor={p.assignee} name={nameOf(p.assignee)} size="xs" />,
                })),
              ]}
            />
          )}
        </div>

        <div className="lab-mural__controls">
          <Button
            size="sm"
            variant="ghost"
            icon="chevronLeft"
            iconOnly
            aria-label={t("home.agenda.prevWeek")}
            disabled={weeks === 0}
            onClick={() => onWeeks(weeks - 1)}
          />
          <Segmented
            size="sm"
            className="lab-mural__seg"
            label={t("home.agenda.pickDay")}
            value={shownDay ?? WEEK}
            onValueChange={onDay}
            options={dayOptions}
          />
          <Button
            size="sm"
            variant="ghost"
            icon="chevronRight"
            iconOnly
            aria-label={t("home.agenda.nextWeek")}
            disabled={weeks >= WEEKS_AHEAD}
            onClick={() => onWeeks(weeks + 1)}
          />
        </div>
      </div>

      {list.length > 0 ? (
        <div className="lab-mural__lanes">
          {list.map((p) => {
            const laneKey = keyOf(p);
            const personName = nameOf(p.assignee);
            return (
              <section key={laneKey} className="lab-mural__lane" aria-label={personName}>
                <header className="lab-mural__lane-who">
                  <ActorAvatar actor={p.assignee} name={personName} size="sm" />
                  <span className="lab-mural__lane-name">{personName}</span>
                  <span className="lab-mural__lane-count tabular">{p.count}</span>
                </header>
                <ol
                  className="lab-mural__queue"
                  data-queue={laneKey}
                  aria-label={t("home.agenda.queue.list", { name: personName })}
                >
                  {p.tasks.map((item, i) => (
                    <AgendaTaskRow
                      key={item.task.id}
                      orgId={orgId}
                      item={item}
                      place={i + 1}
                      today={today}
                      showDue={shownDay === null}
                      drag={drag}
                      onStep={(step) => {
                        const index = i + step;
                        if (index < 0 || index >= p.tasks.length) return;
                        moveTo(laneKey, item.task.id, index);
                      }}
                    />
                  ))}
                </ol>
              </section>
            );
          })}
        </div>
      ) : (
        <p className="lab-mural__empty">{shownDay ? t("home.agenda.noneDay") : t("home.agenda.noneWeek")}</p>
      )}
      <p className="ac-visually-hidden" aria-live="polite">
        {said}
      </p>
    </section>
  );
}

type QueueDrag = ReturnType<typeof useQueueDrag>;

function AgendaTaskRow({
  orgId,
  item,
  place,
  today,
  showDue,
  drag,
  onStep,
}: {
  orgId: string;
  item: AgendaItem;
  place: number;
  today: string;
  showDue: boolean;
  drag: QueueDrag;
  onStep: (step: -1 | 1) => void;
}) {
  const { t, i18n } = useTranslation();
  const { task, kind } = item;
  const drop = drag.drop?.id === task.id ? drag.drop.where : undefined;
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (!step || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    onStep(step);
  };

  const stateWord =
    kind === "late" && task.dueDate
      ? { text: t("home.agenda.wasDue", { when: shortDay(i18n.language, task.dueDate) }), tone: "late" as const }
      : kind === "now"
        ? { text: t(`home.agenda.status.${task.status as "in_progress" | "in_review"}`), tone: "now" as const }
        : showDue && task.dueDate
          ? { text: t("home.agenda.due", { when: dayLabel(t, i18n.language, task.dueDate, today) }), tone: null }
          : null;

  const extraFlags = [
    task.blocked ? t("home.agenda.blocked") : "",
    task.priority === "high" ? t("home.agenda.high") : "",
  ].filter(Boolean);

  return (
    <li
      className="lab-mural__task"
      data-queue-row={task.id}
      data-drop={drop}
      data-lifted={drag.lifted === task.id || undefined}
      data-kind={kind}
    >
      <Button
        size="sm"
        variant="ghost"
        icon="grip"
        iconOnly
        className="lab-mural__grip"
        aria-label={t("home.agenda.queue.move", { number: task.number })}
        onKeyDown={onKey}
        {...drag.handle(task.id)}
      />
      <span className="lab-mural__num tabular" aria-hidden="true">
        {place}
      </span>
      <Link
        className="lab-mural__task-link"
        to="/org/$orgId/issues/$number"
        params={{ orgId, number: String(task.number) }}
        draggable={false}
      >
        <span className="lab-mural__task-title">{task.title}</span>
        <span className="lab-mural__task-meta">
          {stateWord && (
            <span
              className={
                stateWord.tone === "late"
                  ? "lab-mural__tone-late"
                  : stateWord.tone === "now"
                    ? "lab-mural__tone-now"
                    : undefined
              }
            >
              {stateWord.text}
            </span>
          )}
          {task.project && <span>{task.project.name}</span>}
          <span className="tabular">{`#${task.number}`}</span>
          {extraFlags.map((flag) => (
            <span key={flag} className="lab-mural__tone-late">
              {flag}
            </span>
          ))}
        </span>
      </Link>
    </li>
  );
}

/** Clean Bento tile for the person's own portal production cards ("Suas tarefas"). */
function PortalTasksMural({
  orgId,
  mine,
}: {
  orgId: string;
  mine: { late: PlanCard[]; today: PlanCard[]; next: PlanCard[]; undated: PlanCard[] };
}) {
  const { t, i18n } = useTranslation();
  const groups = [
    { key: "late" as const, cards: mine.late },
    { key: "today" as const, cards: mine.today },
    { key: "next" as const, cards: mine.next.slice(0, NEXT_PORTAL_SHOWN) },
    { key: "undated" as const, cards: mine.undated },
  ].filter((g) => g.cards.length > 0);
  if (groups.length === 0) return null;
  const total = mine.late.length + mine.today.length + mine.next.length + mine.undated.length;
  return (
    <section className="lab-mural__tile" aria-label={t("portal.mine.title")}>
      <div className="lab-mural__head">
        <h2 className="lab-mural__title">
          {t("portal.mine.title")}
          <span className="lab-mural__count tabular">{total}</span>
        </h2>
        <Link className="lab-mural__more" to="/org/$orgId/portal" params={{ orgId }}>
          {t("home.seeAll")}
        </Link>
      </div>
      <div className="lab-mural__lanes">
        {groups.map((g) => (
          <section key={g.key} className="lab-mural__lane" aria-label={t(`portal.mine.${g.key}`)}>
            <header className="lab-mural__lane-who">
              <span className={cx("lab-mural__lane-name", g.key === "late" && "lab-mural__tone-late")}>
                {t(`portal.mine.${g.key}`)}
              </span>
              <span className="lab-mural__lane-count tabular">{g.cards.length}</span>
            </header>
            <ul className="lab-mural__list lab-mural__list--compact">
              {g.cards.map((card) => {
                const produce = portalWhen(i18n.language, card.produceOn);
                const post = portalWhen(i18n.language, card.postOn);
                const detail = [
                  portalClientName(card.client),
                  t(`portal.types.${card.type}`),
                  produce ? t("portal.mine.produce", { when: produce }) : "",
                  post ? t("portal.mine.post", { when: post }) : "",
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <li key={card.id}>
                    <Link
                      className="lab-mural__row lab-mural__row--tight"
                      to="/org/$orgId/portal"
                      params={{ orgId }}
                      search={{ client: card.client, tab: "plan", card: card.id }}
                    >
                      <span className="lab-mural__row-body">
                        <span className="lab-mural__row-title">{card.title}</span>
                        <span className="lab-mural__row-detail">{detail}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}

function WaitingTile({
  orgId,
  loading,
  waitRows,
  toSchedule,
  unreadDms,
  unreadChannels,
  channelById,
  dmChannels,
  dir,
  agentName,
  onSchedule,
  onOpen,
}: {
  orgId: string;
  loading: boolean;
  waitRows: WaitEntry[];
  toSchedule: PortalItem[];
  unreadDms: NonNullable<ReturnType<typeof useDms>["data"]>;
  unreadChannels: NonNullable<ReturnType<typeof useChannels>["data"]>;
  channelById: Map<string, NonNullable<ReturnType<typeof useChannels>["data"]>[number]>;
  dmChannels: Set<string>;
  dir: Dir;
  agentName: (id: string) => string;
  onSchedule: (item: PortalItem) => void;
  onOpen: (g: Go) => void;
}) {
  const { t } = useTranslation();
  const unreadTotal = unreadDms.length + unreadChannels.length;
  const total = waitRows.length + toSchedule.length + unreadTotal;

  const unreadItems: ReactNode[] = [
    ...unreadDms.map((d) => {
      const isAgent = d.with.type === "agent";
      const member = isAgent ? undefined : dir.memberById.get(d.with.id);
      const preview = d.lastMessage
        ? previewBody(t, d.lastMessage.body, d.lastMessage.meta ?? null, d.lastMessage.mediaKind) ||
          t("lab.home.unread")
        : t("lab.home.unread");
      return (
        <li key={`dm:${d.channelId}`}>
          <button
            type="button"
            className="lab-mural__row"
            onClick={() =>
              onOpen(
                isAgent
                  ? { to: "/org/$orgId/dm/agent/$agentId", params: { agentId: d.with.id } }
                  : { to: "/org/$orgId/dm/person/$userId", params: { userId: d.with.id } },
              )
            }
          >
            <span className="lab-mural__lead">
              {isAgent ? (
                <AgentAvatar agentId={d.with.id} name={d.with.name} size="sm" />
              ) : (
                <Avatar name={d.with.name} imageUrl={member?.image} size="sm" />
              )}
            </span>
            <span className="lab-mural__row-body">
              <span className="lab-mural__row-title">
                {isAgent ? agentName(d.with.id) || d.with.name : (member?.name ?? d.with.name)}
              </span>
              <span className="lab-mural__row-detail">{preview}</span>
            </span>
            <span className="lab-mural__pill-count tabular">{d.unread}</span>
          </button>
        </li>
      );
    }),
    ...unreadChannels.map((c) => {
      const preview = c.lastMessage
        ? previewBody(t, c.lastMessage.preview, c.lastMessage.meta ?? null, c.lastMessage.mediaKind) ||
          t("lab.home.unread")
        : t("lab.home.unread");
      return (
        <li key={`ch:${c.id}`}>
          <button
            type="button"
            className="lab-mural__row"
            onClick={() => onOpen({ to: "/org/$orgId/c/$channelId", params: { channelId: c.id } })}
          >
            <span className="lab-mural__lead lab-mural__lead--icon" aria-hidden="true">
              <Icon name="channel" size={16} />
            </span>
            <span className="lab-mural__row-body">
              <span className="lab-mural__row-title">{channelTitle(c)}</span>
              <span className="lab-mural__row-detail">{preview}</span>
            </span>
            {(c.unreadCount ?? 0) > 0 ? (
              <span className="lab-mural__pill-count tabular">{c.unreadCount}</span>
            ) : (
              <span className="lab-mural__dot--unread" aria-hidden="true" />
            )}
          </button>
        </li>
      );
    }),
  ].slice(0, MAX_UNREAD);

  return (
    <section className="lab-mural__tile" aria-label={t("home.waiting.title")}>
      <div className="lab-mural__head">
        <h2 className="lab-mural__title">
          {t("home.waiting.title")}
          {total > 0 && <span className="lab-mural__count tabular">{total}</span>}
        </h2>
        {(unreadTotal > MAX_UNREAD || waitRows.length > 0) && (
          <Link className="lab-mural__more" to="/org/$orgId/notifications" params={{ orgId }}>
            {t("home.seeAll")}
          </Link>
        )}
      </div>

      {total > 0 ? (
        <ul className="lab-mural__list">
          {waitRows.map(({ item, place, count }) => {
            if (item.kind === "routine_alert")
              return <AlertRow key={item.id} orgId={orgId} item={item} dir={dir} onOpen={() => onOpen(place)} />;
            const agent = item.asker?.type === "agent" ? dir.agentById.get(item.asker.id) : undefined;
            const person = item.asker?.type === "user" ? dir.memberById.get(item.asker.id) : undefined;
            const ch = item.source.channelId ? channelById.get(item.source.channelId) : undefined;
            const where = ch && !dmChannels.has(ch.id) ? `# ${channelTitle(ch)}` : null;
            const question = item.question.trim();
            return (
              <li key={item.id}>
                <button type="button" className="lab-mural__row" onClick={() => onOpen(place)}>
                  {(agent || person) && (
                    <span className="lab-mural__lead">
                      {agent ? (
                        <AgentAvatar agentId={agent.id} name={agent.name} size="sm" />
                      ) : person ? (
                        <PersonAvatar id={person.userId} name={person.name} size="sm" />
                      ) : null}
                    </span>
                  )}
                  <span className="lab-mural__row-body">
                    <span className="lab-mural__row-title">{agent?.name ?? person?.name ?? item.question}</span>
                    <span className="lab-mural__row-detail">
                      {item.kind === "approval"
                        ? [where, t("lab.home.reason.approval"), question].filter(Boolean).join(" · ")
                        : question || t("lab.home.reason.question")}
                    </span>
                  </span>
                  {count > 1 && <span className="lab-mural__pill-count tabular">{count}</span>}
                </button>
              </li>
            );
          })}

          {toSchedule.map((item) => {
            const meta = [t(`portal.types.${item.type}`), portalClientName(item.client), t("home.toSchedule.meta")]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={`${item.client}/${item.id}`} className="lab-mural__row lab-mural__row--static">
                <span className="lab-mural__lead lab-mural__lead--icon" aria-hidden="true">
                  <Icon name="calendar" size={16} />
                </span>
                <span className="lab-mural__row-body">
                  <span className="lab-mural__row-title">{item.title}</span>
                  <span className="lab-mural__row-detail">{meta}</span>
                </span>
                <Button
                  size="sm"
                  aria-label={t("home.toSchedule.label", { title: item.title })}
                  onClick={() => onSchedule(item)}
                >
                  {t("home.toSchedule.action")}
                </Button>
              </li>
            );
          })}

          {unreadItems}
        </ul>
      ) : !loading ? (
        <p className="lab-mural__empty">{t("lab.home.empty")}</p>
      ) : null}
    </section>
  );
}

/**
 * What a routine found that needs me (docs/adr/doug-0165-routine-alerts.md): its words, why, by when and which routine,
 * and what I do right here: Feito (for everyone it reached, with Desfazer) or Amanhã às 9h. The row opens the routine.
 */
function AlertRow({ orgId, item, dir, onOpen }: { orgId: string; item: WaitingItem; dir: Dir; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const settle = useSettleAlert(orgId);
  const toast = useToast();
  const agent = item.asker?.type === "agent" ? dir.agentById.get(item.asker.id) : undefined;
  const today = localDay(new Date());
  const dueDay = item.dueAt ? localDay(new Date(item.dueAt)) : null;
  const due = dueDay
    ? t(dueDay < today ? "home.agenda.wasDue" : "home.agenda.due", {
        when: dayLabel(t, i18n.language, dueDay, today),
      })
    : null;
  const detail = [due, item.detail, item.source.label].filter(Boolean).join(" · ");
  const done = () =>
    settle.mutate(
      { id: item.id, how: "done" },
      {
        onSuccess: () =>
          toast.show(t("notifications.toast.done"), "info", {
            label: t("notifications.toast.undo"),
            run: () => settle.mutate({ id: item.id, how: "undo" }),
          }),
      },
    );
  const later = () =>
    settle.mutate(
      { id: item.id, how: "tomorrow" },
      { onSuccess: () => toast.show(t("notifications.snoozeMenu.toastTomorrow")) },
    );
  return (
    <li className="lab-mural__alert">
      <button type="button" className="lab-mural__row" onClick={onOpen}>
        {agent ? (
          <span className="lab-mural__lead">
            <AgentAvatar agentId={agent.id} name={agent.name} size="sm" />
          </span>
        ) : (
          <span className="lab-mural__lead lab-mural__lead--icon" aria-hidden="true">
            <Icon name="routines" size={16} />
          </span>
        )}
        <span className="lab-mural__row-body">
          <span className="lab-mural__row-title">{item.question}</span>
          {detail && <span className="lab-mural__row-detail">{detail}</span>}
        </span>
      </button>
      <span className="lab-mural__alert-acts">
        <Button
          size="sm"
          variant="primary"
          loading={settle.isPending && settle.variables?.how === "done"}
          onClick={done}
        >
          {t("notifications.done")}
        </Button>
        <Button size="sm" loading={settle.isPending && settle.variables?.how === "tomorrow"} onClick={later}>
          {t("notifications.snoozeMenu.tomorrow")}
        </Button>
      </span>
    </li>
  );
}

/** Compact "Em revisão" Bento tile: max 4 real-thumbnail rows, optional client filter pills, and "Ver tudo" link. */
function ReviewTile({ orgId, reviews }: { orgId: string; reviews: VideoReviewSummary[] }) {
  const { t } = useTranslation();
  const api = useApi();
  const w = useReviewWords();
  const [clientFilter, setClientFilter] = useState<string>(ALL);

  const clientCounts = new Map<string, number>();
  for (const r of reviews) {
    if (!r.client) continue;
    clientCounts.set(r.client, (clientCounts.get(r.client) ?? 0) + 1);
  }
  const clients = [...clientCounts.entries()].sort(
    (a, b) => b[1] - a[1] || portalClientName(a[0]).localeCompare(portalClientName(b[0])),
  );
  const activeClient = clientFilter !== ALL && clientCounts.has(clientFilter) ? clientFilter : ALL;
  const shown = (activeClient === ALL ? reviews : reviews.filter((r) => r.client === activeClient)).slice(
    0,
    REVIEW_PREVIEW,
  );

  return (
    <section className="lab-mural__tile" aria-label={t("lab.home.review")}>
      <div className="lab-mural__head">
        <h2 className="lab-mural__title">
          {t("lab.home.review")}
          <span className="lab-mural__count tabular">{reviews.length}</span>
        </h2>
        <Link className="lab-mural__more" to="/org/$orgId/review" params={{ orgId }}>
          {t("home.seeAll")}
        </Link>
      </div>

      {clients.length >= 2 && (
        <fieldset className="lab-mural__pills" aria-label={t("portal.home.clients")}>
          <button
            type="button"
            className="lab-mural__pill"
            aria-pressed={activeClient === ALL}
            onClick={() => setClientFilter(ALL)}
          >
            <span>{t("home.agenda.everyone")}</span>
            <span className="tabular">{reviews.length}</span>
          </button>
          {clients.map(([client, count]) => (
            <button
              key={client}
              type="button"
              className="lab-mural__pill"
              aria-pressed={activeClient === client}
              onClick={() => setClientFilter(client)}
            >
              <span>{portalClientName(client)}</span>
              <span className="tabular">{count}</span>
            </button>
          ))}
        </fieldset>
      )}

      <ul className="lab-mural__list">
        {shown.map((r) => {
          const by = r.agent?.name ?? r.sender?.name ?? "";
          const meta = [
            r.client ? portalClientName(r.client) : "",
            w.version(r.version),
            r.openNotes > 0 ? w.notesOpen(r.openNotes) : by,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={r.id}>
              <Link
                className="lab-mural__row lab-mural__row--media"
                to="/org/$orgId/review/$reviewId"
                params={{ orgId, reviewId: r.id }}
              >
                <span className="lab-mural__thumb" aria-hidden="true">
                  {r.medium === "design" && r.cover ? (
                    <img src={api.artifacts.fileUrl(orgId, r.cover)} alt="" loading="lazy" />
                  ) : r.medium === "video" && r.artifactId ? (
                    <video
                      src={`${api.artifacts.fileUrl(orgId, r.artifactId)}#t=1`}
                      preload="metadata"
                      muted
                      playsInline
                    />
                  ) : (
                    <Icon name={r.medium === "design" ? "image" : "video"} size={16} />
                  )}
                </span>
                <span className="lab-mural__row-body">
                  <span className="lab-mural__row-title ac-captop">{r.title}</span>
                  <span className="lab-mural__row-detail">{meta}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AgentsRoutinesTile({
  orgId,
  loading,
  working,
  routines,
  channelById,
  dmChannels,
  agentName,
  onOpen,
}: {
  orgId: string;
  loading: boolean;
  working: AgentStatus[];
  routines: Routine[];
  channelById: Map<string, NonNullable<ReturnType<typeof useChannels>["data"]>[number]>;
  dmChannels: Set<string>;
  agentName: (id: string) => string;
  onOpen: (g: Go) => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="lab-mural__tile" aria-label={t("lab.home.working")}>
      <div className="lab-mural__head">
        <h2 className="lab-mural__title">
          {t("lab.home.working")}
          {working.length > 0 && <span className="lab-mural__count tabular">{working.length}</span>}
        </h2>
        <Link className="lab-mural__more" to="/org/$orgId/task-manager" params={{ orgId }}>
          {t("home.seeAll")}
        </Link>
      </div>

      {working.length > 0 ? (
        <ul className="lab-mural__list">
          {working.map((s) => {
            const ch = s.work?.channelId ? channelById.get(s.work.channelId) : undefined;
            const where =
              ch && !dmChannels.has(ch.id) && s.work?.channelKind !== "dm"
                ? `# ${channelTitle(ch)}`
                : s.work?.channelName
                  ? `# ${s.work.channelName}`
                  : t("lab.home.workingNow");
            return (
              <li key={s.agentId}>
                <button
                  type="button"
                  className="lab-mural__row"
                  onClick={() =>
                    onOpen(
                      s.work?.channelId && s.work.channelKind === "channel"
                        ? { to: "/org/$orgId/c/$channelId", params: { channelId: s.work.channelId } }
                        : { to: "/org/$orgId/dm/agent/$agentId", params: { agentId: s.agentId } },
                    )
                  }
                >
                  <span className="lab-mural__lead">
                    <AgentAvatar agentId={s.agentId} name={agentName(s.agentId)} size="sm" />
                  </span>
                  <span className="lab-mural__row-body">
                    <span className="lab-mural__row-title">{agentName(s.agentId)}</span>
                    <span className="lab-mural__row-detail">{where}</span>
                  </span>
                  <span className="lab-mural__live">
                    <span className="lab-mural__dot--live" aria-hidden="true" />
                    <span className="ac-visually-hidden">{t("lab.home.workingNow")}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : !loading ? (
        <p className="lab-mural__empty">{t("home.working.none")}</p>
      ) : null}

      {routines.length > 0 && (
        <div className="lab-mural__subsec">
          <div className="lab-mural__head">
            <h3 className="lab-mural__subtitle">{t("lab.home.routines")}</h3>
            <Link className="lab-mural__more" to="/org/$orgId/routines" params={{ orgId }}>
              {t("home.seeAll")}
            </Link>
          </div>
          <RoutineList routines={routines.slice(0, MAX_ROUTINES)} agentName={agentName} onOpen={onOpen} />
        </div>
      )}
    </section>
  );
}

function RoutineList({
  routines,
  agentName,
  onOpen,
}: {
  routines: Routine[];
  agentName: (id: string) => string;
  onOpen: (g: Go) => void;
}) {
  const { i18n } = useTranslation();
  return (
    <ul className="lab-mural__list">
      {routines.map((r) => (
        <li key={r.id}>
          <button
            type="button"
            className="lab-mural__row"
            onClick={() => onOpen({ to: "/org/$orgId/routines", search: { open: r.id } })}
          >
            <span className="lab-mural__lead">
              <AgentAvatar agentId={r.agentId} name={agentName(r.agentId)} size="xs" />
            </span>
            <span className="lab-mural__row-body">
              <span className="lab-mural__row-title">{r.name}</span>
              <span className="lab-mural__row-detail">{agentName(r.agentId)}</span>
            </span>
            {r.nextRunAt && <span className="lab-mural__time tabular">{formatTime(i18n.language, r.nextRunAt)}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}
