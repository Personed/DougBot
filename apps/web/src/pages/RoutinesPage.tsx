import type {
  Agent,
  AgentBrain,
  Routine,
  RoutineBrainInput,
  RoutineEvent,
  RoutineHookCall,
  RoutineHookMethod,
  RoutineInput,
  RoutinePatch,
  RoutineReport,
  RoutineRun,
  RoutineTarget,
  RoutineTargetInput,
} from "@talos/client";
import {
  ROUTINE_HOOK_METHODS,
  useAgentBrain,
  useCalendar,
  useChannels,
  useCredentials,
  useDms,
  useMachineOutages,
  useMailAccounts,
  useModels,
  useRoutineAction,
  useRoutineBrain,
  useRoutineHook,
  useRoutineHookAction,
  useRoutineRuns,
  useRoutines,
  useRuleDescribe,
  useRuleParse,
  useScheduleParse,
  useSetRoutineBrain,
} from "@talos/client";
import { approvalTitle, ownActionName, routineVaultKey, splitOwnActions } from "@talos/client/lib/approval-words";
import { createsRoutinesFor, managesAgent } from "@talos/client/lib/audience";
import { agentThinks } from "@talos/client/lib/brain";
import type { RunStatus } from "@talos/client/lib/calendar";
import { errorText } from "@talos/client/lib/errors";
import { FIELD_LIMITS } from "@talos/client/lib/field-limits";
import { formatBytes } from "@talos/client/lib/files";
import {
  capitalize,
  clockAt,
  clockHour,
  daysBetween,
  formatShortDate,
  formatTime,
  formatTokensShort,
  formatUsd,
  nextLabel,
  relativeDay,
  relativeTime,
  toYmd,
  whenAt,
} from "@talos/client/lib/format";
import { agentGrammar } from "@talos/client/lib/grammar";
import { can } from "@talos/client/lib/permissions";
import { blankLeft, ownWords, type RoutineTemplateOption, templateRule } from "@talos/client/lib/routine-templates";
import {
  busyOnComputer,
  eventWebhook,
  foldRoutineSearch,
  futureRunsByRoutine,
  healthWords,
  isRunAtWork,
  isStoppable,
  routineMailTrouble as mailTrouble,
  pausedFix,
  type RoutineFix,
  routineNeedsAttention,
  routineRunPreview,
  routineStateTime,
  routineStateWords,
  runMessageLink,
  runOutcome,
  runPixelStatus,
  runPixels,
  runsPerDay,
  stopWordsKey,
  usageContinueBlock,
  usageContinueOffered,
  usageParts,
  type Words,
  whereItRuns,
} from "@talos/client/lib/routine-view";
import {
  browserTimezone,
  hookCurl,
  isRefusedHookCall,
  matchesRoutineKind,
  routineBrainSummary,
  routineHookUrl,
  routineKindOf,
  timezoneName,
} from "@talos/client/lib/routines";
import { shownNamesIn } from "@talos/client/lib/shown-name";
import {
  Button,
  CheckboxPill,
  Chip,
  CountChip,
  cx,
  DetailsDialog,
  DetailsSection,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  FilterBar,
  FilterChip,
  GroupHeading,
  HintLine,
  Icon,
  type IconName,
  InfoHint,
  Input,
  LimitLine,
  Locked,
  limitShown,
  Menu,
  MenuRadioGroup,
  overLimit,
  PageHeader,
  RecurrencePicker,
  type RecurrenceRule,
  RunKey,
  RunLane,
  RunMark,
  RunStrip,
  SavedNote,
  SearchField,
  Segmented,
  Select,
  Switch,
  TabPanel,
  Tabs,
  Textarea,
  Tip,
  Toolbar,
  useAutoGrow,
  zonedInstant,
} from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  type CSSProperties,
  memo,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { FoldedBody } from "@/chat/FoldedBody";
import { AgentAvatar, AgentSpinner } from "@/components/AgentAvatar";
import { CancelAhead } from "@/components/ApprovalItem";
import { AskAgentButton } from "@/components/AskAgentButton";
import { useActors } from "@/components/actors";
import { type BrainTarget, ModelPickerButton } from "@/components/ai/ModelPicker";
import {
  type ConnectorTriggerDraft,
  ConnectorTriggerFields,
  cleanConnectorFilter,
  MILLIONSEND_EMAIL,
  useEmailEventConnections,
} from "@/components/ConnectorTrigger";
import { MenuEntries } from "@/components/DesktopMenus";
import { DetailsLink } from "@/components/details-link";
import { EditInPlace, useFocusAtEnd, useSavedFlash, useSent } from "@/components/EditInPlace";
import { cleanFilter, type EmailTriggerDraft, EmailTriggerFields, INBOX } from "@/components/EmailTrigger";
import { EventWebhookSetup } from "@/components/EventWebhookSetup";
import { useActorFilterOptions, useFilterCopy } from "@/components/filters";
import { ErrorState, LoadingCards, LoadingList } from "@/components/Loading";
import { SwitchComputerDialog } from "@/components/MachineOutages";
import { McpEventPanel } from "@/components/McpEventPanel";
import { CommandBlock } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { RoutineReachWarnings } from "@/components/RoutineReachWarnings";
import { RoutineTemplateSelect } from "@/components/RoutineTemplates";
import { SleepsNotice } from "@/components/SleepsNotice";
import { useComputerEdition, useNamesComputers } from "@/components/WorkspaceComputer";
import { ZoneSelect } from "@/components/ZoneSelect";
import { useDirectory } from "@/hooks/useDirectory";
import { useEdited } from "@/hooks/useEdited";
import { useMatchMedia } from "@/hooks/useMatchMedia";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { useTextLimit } from "@/hooks/useTextLimit";
import { copyText, type MenuEntry } from "@/lib/context-menu";
import { entityMenu } from "@/lib/entity-menu";
import { botWhoOf, lookOf } from "@/lib/look";
import { useOpenParam } from "@/lib/open-param";
import { defaultRule, fromApiRule, recurrenceLabels, ruleSentence, toApiRule, upcomingLabels } from "@/lib/recurrence";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import "./issues.css";
import "./routines.css";

export const ROUTINE_EVENTS: RoutineEvent[] = [
  "sentry.issue_created",
  "github.pr_opened",
  "issue.created",
  "issue.status_changed",
  "issue.assigned",
  "issue.overdue",
  "deploy.succeeded",
  "frameio.comment_created",
  "frameio.file_uploaded",
  "telegram.message",
  "kanban.card_created",
  "kanban.card_moved",
  "kanban.card_updated",
  "kanban.card_stale",
  "kanban.card_due_soon",
  "whatsapp.message_received",
  "whatsapp.needs_person",
  "whatsapp.chat_unanswered",
  "calendar.event_starting_soon",
  "calendar.event_ended",
  "portal.adjust_requested",
  "portal.post_approved",
  "mcp.event",
];

/** Started by something happening (an event, an email, a webhook call), not by the clock. */
const isEventDriven = (r: Routine) => r.trigger.type !== "schedule" && r.trigger.type !== "once";

import { hasFired, isDoneOnce, isRunning, routineTitle, useRoutineControls, useWhen } from "./routines-helpers";

export { hasFired, isDoneOnce, routineTitle, useRoutineControls, useWhen };

/** Paused: inactive and not a one-off (a fired one-off is done, or live while its run works). */
const isPaused = (r: Routine) => !r.active && r.trigger.type !== "once";

/** Says the routine's words (`lib/routine-view`): its key and values, else its fallback key. */
function useSay() {
  const { t } = useTranslation();
  const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  return (w: Words) => tt(w.key, { ...w.values, ...(w.fallback ? { defaultValue: tt(w.fallback) } : {}) });
}

/** The horizon: the last 4 hours and the next 20. */
const HORIZON_BACK = 4 * 3_600_000;
const HORIZON_AHEAD = 20 * 3_600_000;
const RUN_SLOTS = 14;
const OPEN_ALIASES: readonly string[] = [];
type RoutineLayout = "grid" | "list";

/** "now", ticking every minute ("próxima em 10 min" stays true). */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function useTargetLabel() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const channels = useChannels(org.id).data;
  const dms = useDms(org.id).data;
  const byChannel = useMemo(() => new Map(channels?.map((channel) => [channel.id, channel])), [channels]);
  const byDm = useMemo(() => new Map(dms?.map((dm) => [dm.channelId, dm])), [dms]);
  // A widget's routine (ADR 0135) is named by its widget's title when the caller has it.
  return (target: RoutineTarget, widgetTitle?: string) => {
    if (target.type === "channel") {
      const c = byChannel.get(target.channelId);
      return c ? `#${c.name}` : "#";
    }
    // From the chat: "na DM com o Jorge", "no #general (thread)".
    if (target.type === "conversation") {
      const dm = byDm.get(target.channelId);
      if (dm) return t("routines.inDm", agentGrammar(dm.with.name));
      const c = byChannel.get(target.channelId);
      if (!c) return t("routines.inConversation");
      return t(target.threadId ? "routines.inThread" : "routines.inChannel", { channel: c.name });
    }
    if (target.type === "widget")
      return widgetTitle ? t("routines.target.widgetNamed", { title: widgetTitle }) : t("routines.target.widget");
    return t(target.type === "dm" ? "routines.target.dmShort" : "routines.target.artifactShort");
  };
}

/** Opens a widget's panel on its board (a home board's opens on Home). */
function useOpenWidget() {
  const { org } = useOrg();
  const navigate = useNavigate();
  return (widget: { id: string; dashboardId: string }) =>
    void navigate({
      to: "/org/$orgId/dashboards/$dashboardId",
      params: { orgId: org.id, dashboardId: widget.dashboardId },
      search: { widget: widget.id },
    });
}

const targetIcon = (target: RoutineTarget): IconName =>
  target.type === "dm"
    ? "message"
    : target.type === "conversation"
      ? target.threadId
        ? "reply"
        : "channel"
      : target.type === "artifact"
        ? "file"
        : target.type === "widget"
          ? "grid"
          : "channel";

/** The agent's look for its runs' marks (color and eyes), and who it is (its bot). */
function useLook() {
  const actors = useActors();
  return (agentId: string) => {
    const agent = actors.dir.agentById.get(agentId);
    const look = lookOf(agent);
    return { color: look?.color ?? "sky", eyes: look?.eyes ?? "round", who: botWhoOf(agent) };
  };
}

import {
  ROUTINE_KINDS,
  ROUTINE_STATUSES,
  ROUTINE_TRIGGERS,
  type RoutineKindTab,
  type RoutineStatusFilter,
  type RoutinesSearchState,
  type RoutineTriggerFilter,
} from "./routines-search";

export { ROUTINE_KINDS, ROUTINE_STATUSES, type RoutineKindTab, type RoutineStatusFilter, type RoutinesSearchState };

const parseAgents = (agent?: string) => (agent ? agent.split(",").filter(Boolean) : []);

const FIRST_CARDS = 6;
const MORE_CARDS = 12;

function RoutineRows({
  rows,
  render,
  id,
  filterKey,
}: {
  rows: Routine[];
  render: (routine: Routine) => ReactNode;
  id?: string;
  filterKey: string;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<{ filterKey: string; limit: number } | null>(null);
  if (expanded && expanded.filterKey !== filterKey) setExpanded(null);
  const limit = expanded?.filterKey === filterKey ? expanded.limit : FIRST_CARDS;
  const more = useCallback(() => setExpanded({ filterKey, limit: limit + MORE_CARDS }), [filterKey, limit]);
  const sentinel = useRef<HTMLDivElement>(null);
  const remaining = rows.length - limit;
  const hasMore = remaining > 0;
  useEffect(() => {
    const element = sentinel.current;
    if (!hasMore || !element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          more();
        }
      },
      { rootMargin: "240px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [more, hasMore]);
  return (
    <div id={id} className="routines-list">
      {rows.slice(0, limit).map(render)}
      {hasMore && (
        <div ref={sentinel} className="routines-list__more">
          <Button size="sm" onClick={more}>
            {t("routines.moreRows", { count: Math.min(remaining, MORE_CARDS) })}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Rotinas: scheduled and event-driven agent tasks. */
export function RoutinesPage({
  urlSearch,
  onSearchChange,
}: {
  urlSearch?: RoutinesSearchState;
  onSearchChange?: (next: Partial<RoutinesSearchState>) => void;
} = {}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const routines = useRoutines(org.id);
  const now = useNow();
  const [creating, setCreating] = useState(false);
  // The routine whose details are open, in the URL (`?open=…`).
  const [openId, setOpenId] = useOpenParam("open", OPEN_ALIASES);
  const [layout, setLayout] = useState<RoutineLayout>(() =>
    storage.get(STORAGE_KEYS.routinesView) === "list" ? "list" : "grid",
  );
  const [history, setHistory] = useState<{ id: string; runId?: string } | null>(null);
  const [showDone, setShowDoneState] = useState(() => Boolean(urlSearch?.done));
  const compact = useMatchMedia("(max-width: 760px)");
  const [trigger, setTriggerState] = useState<RoutineTriggerFilter>(() => urlSearch?.trigger ?? "all");
  const [status, setStatusState] = useState<RoutineStatusFilter>(() => urlSearch?.status ?? "all");
  const [kind, setKindState] = useState<RoutineKindTab>(() => urlSearch?.kind ?? "all");
  const [q, setQState] = useState(() => urlSearch?.q ?? "");
  const list = routines.data ?? [];
  // After the directory: who may create hangs on the agents they own.
  const noRoutines = routines.isSuccess && list.length === 0 && !dir.loading;
  const look = useRightHandLook();
  // The server's `createRoutine`, per agent (ADR 0085 addendum of 2026-11-17): who sets up its routines (who edits it,
  // or "Create routines" where it reaches) and talks to it, since a routine asks it on its creator's behalf (ADR 0053).
  const mayCreate = dir.agents.some((a) => createsRoutinesFor(a));
  const [agents, setAgentsState] = useState<string[]>(() => parseAgents(urlSearch?.agent));
  const hasUrlSearch = Boolean(urlSearch);
  const urlTrigger = urlSearch?.trigger ?? "all";
  const urlStatus = urlSearch?.status ?? "all";
  const urlKind = urlSearch?.kind ?? "all";
  const urlQ = urlSearch?.q ?? "";
  const urlAgent = urlSearch?.agent;
  const urlDone = Boolean(urlSearch?.done);
  useEffect(() => {
    if (!hasUrlSearch) return;
    setTriggerState(urlTrigger);
    setStatusState(urlStatus);
    setKindState(urlKind);
    setQState(urlQ);
    setAgentsState(parseAgents(urlAgent));
    setShowDoneState(urlDone);
  }, [hasUrlSearch, urlTrigger, urlStatus, urlKind, urlQ, urlAgent, urlDone]);
  const setTrigger = (next: RoutineTriggerFilter) => {
    setTriggerState(next);
    onSearchChange?.({ trigger: next });
  };
  const setStatus = (next: RoutineStatusFilter) => {
    setStatusState(next);
    onSearchChange?.({ status: next });
  };
  const setKind = (next: RoutineKindTab) => {
    setKindState(next);
    if (next === "done") setStatusState("all");
    onSearchChange?.(next === "done" ? { kind: next, status: undefined } : { kind: next });
  };
  const setQ = (next: string) => {
    setQState(next);
    onSearchChange?.({ q: next });
  };
  const setAgents = useCallback(
    (next: string[]) => {
      setAgentsState(next);
      onSearchChange?.({ agent: next.length > 0 ? next.join(",") : undefined });
    },
    [onSearchChange],
  );
  const pickAgent = useCallback(
    (id: string) => {
      setAgents(agents.length === 1 && agents[0] === `agent:${id}` ? [] : [`agent:${id}`]);
    },
    [agents, setAgents],
  );
  const setShowDone = (next: boolean) => {
    setShowDoneState(next);
    onSearchChange?.({ done: next });
  };
  const clearFilters = () => {
    setAgentsState([]);
    setQState("");
    setTriggerState("all");
    setStatusState("all");
    setKindState("all");
    onSearchChange?.({ agent: undefined, q: undefined, status: undefined, trigger: undefined, kind: undefined });
  };
  const copy = useFilterCopy();
  const agentOptions = useActorFilterOptions().filter((o) => o.value.startsWith("agent:"));
  const when = useWhen(list.some((routine) => routine.trigger.type === "email"));
  const target = useTargetLabel();
  const models = useModels(list.some((routine) => routine.brain?.own && routine.brain.kind === "model"));
  const agentNames = useAgentNames();
  const query = foldRoutineSearch(q.trim());
  const matches = (routine: Routine) => {
    if (agents.length && !agents.includes(`agent:${routine.agentId}`)) return false;
    if (!query) return true;
    const agent = dir.agentById.get(routine.agentId);
    return (
      foldRoutineSearch(`${routine.name} ${routine.prompt ?? ""} ${agent?.name ?? ""}`).includes(query) ||
      (routine.trigger.type === "schedule" && routine.trigger.cron.includes(query)) ||
      foldRoutineSearch(target(routine.target, routine.widget?.title)).includes(query) ||
      foldRoutineSearch(when(routine)).includes(query)
    );
  };
  const shown = list.filter(matches);
  const upcoming = shown
    .filter((r) => r.active && r.nextRunAt)
    .sort((a, b) => (a.nextRunAt ?? "").localeCompare(b.nextRunAt ?? ""))[0];
  const byTrigger = (r: Routine) => trigger === "all" || (trigger === "event") === isEventDriven(r);
  const byStatus = (r: Routine) =>
    status === "all" ||
    (status === "done" && isDoneOnce(r)) ||
    (status === "active" && r.active) ||
    (status === "paused" && isPaused(r)) ||
    (status === "event" && isEventDriven(r)) ||
    (status === "attention" && routineNeedsAttention(r));
  const matching = shown.filter((r) => byTrigger(r) && byStatus(r));
  const kindCounts = {
    all: matching.length,
    recurring: matching.filter((r) => matchesRoutineKind(r, "recurring")).length,
    once: matching.filter((r) => matchesRoutineKind(r, "once")).length,
    done: matching.filter(isDoneOnce).length,
  };
  const counts = {
    all: matching.length,
    active: matching.filter((r) => r.active).length,
    paused: matching.filter(isPaused).length,
    event: matching.filter(isEventDriven).length,
    attention: matching.filter(routineNeedsAttention).length,
    done: matching.filter(isDoneOnce).length,
  };
  const showRoutine = useCallback(
    (id: string | null, runs?: { runId?: string }) => {
      setHistory(id && runs ? { id, ...runs } : null);
      setOpenId(id);
    },
    [setOpenId],
  );
  const kinds = ROUTINE_KINDS.map((value) => ({
    value,
    label: t(`routines.kind.${value}`),
    count: kindCounts[value],
  }));
  const statuses = ROUTINE_STATUSES.map((value) => ({
    value,
    label: value === "done" ? t("routines.kind.done") : t(`routines.status.${value}`),
  }));
  const triggers = ROUTINE_TRIGGERS.map((value) => ({
    value,
    label: value === "schedule" ? t("ux.bySchedule") : t(`routines.status.${value}`),
  }));
  const selected = kind === "done" ? matching.filter(isDoneOnce) : matching.filter((r) => matchesRoutineKind(r, kind));
  const done = selected.filter(isDoneOnce);
  const live = selected.filter((r) => !isDoneOnce(r) && !isPaused(r));
  const paused = selected.filter(isPaused);
  const open = list.find((r) => r.id === openId) ?? null;
  const toggleOpen = (id: string) => setOpenId(openId === id ? null : id);
  const filtered = agents.length > 0 || query.length > 0 || status !== "all" || trigger !== "all" || kind !== "all";
  // "N" opens "New routine" (not while typing), for who may make one.
  useEffect(() => {
    if (!mayCreate) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== "n") return;
      if (el?.closest("input, textarea, [contenteditable], [role=dialog], [role=menu]")) return;
      e.preventDefault();
      setCreating(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mayCreate]);
  const filterKey = JSON.stringify([query, agents, kind, status]);
  const renderRow = (routine: Routine) => (
    <RoutineRow
      key={routine.id}
      routine={routine}
      layout={layout}
      now={now}
      schedule={when(routine)}
      destination={target(routine.target)}
      agentNames={agentNames}
      ownAiSummary={routineBrainSummary(t, routine.brain, models.data?.models ?? [], { onlyOwn: true })}
      selected={routine.id === openId}
      onOpen={() => showRoutine(openId === routine.id ? null : routine.id)}
      onEdit={() => showRoutine(routine.id)}
      onRuns={(runId) => showRoutine(routine.id, { runId })}
    />
  );
  const group = (title: string, rows: Routine[]) =>
    rows.length > 0 && (
      <section className="routines-group" aria-label={title}>
        <GroupHeading title={title} count={rows.length} />
        <RoutineRows filterKey={filterKey} rows={rows} render={renderRow} />
      </section>
    );
  return (
    <div className="page routines">
      <div className="routines__main" data-layout={layout}>
        <PageHeader
          title={t("routines.title")}
          meta={noRoutines ? t("routines.subtitle") : undefined}
          count={
            kind !== "done" &&
            (counts.attention > 0 || status === "attention") && (
              <button
                type="button"
                className="routines-attention"
                aria-pressed={status === "attention"}
                onClick={() => setStatus(status === "attention" ? "all" : "attention")}
              >
                <Icon name="alert" size={16} />
                {t("routines.attentionShort")} <b>{counts.attention}</b>
              </button>
            )
          }
          actions={
            // The empty state takes over this button: one way in, in the middle of the page.
            mayCreate &&
            !noRoutines && (
              <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                {t("ux.newRoutine")}
              </Button>
            )
          }
        />
        {/* Once there are routines on a server that runs on this computer: they stop when it sleeps (doug-0154). */}
        {Boolean(routines.data?.length) && <SleepsNotice />}
        {routines.isLoading && <LoadingCards count={3} />}
        {routines.isError && !routines.data && (
          <ErrorState error={routines.error} onRetry={() => void routines.refetch()} />
        )}
        {noRoutines && (
          <EmptyState
            size="page"
            agent={look}
            title={t(mayCreate ? "routines.emptyTitle" : "routines.emptyViewerTitle")}
            actions={
              mayCreate && (
                <>
                  <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                    {t("ux.newRoutine")}
                  </Button>
                  <AskAgentButton draft={t("routines.askText")} />
                </>
              )
            }
          >
            {t(mayCreate ? "routines.empty" : "routines.emptyViewer")}
          </EmptyState>
        )}
        {list.length > 0 && (
          <>
            {upcoming?.nextRunAt && (
              <div className="routines__next ac-actline">
                <span>
                  <b>{t("ux.nextRoutine")}</b>
                  <br />
                  {upcoming.name} · {dir.agentById.get(upcoming.agentId)?.name} ·{" "}
                  {nextLabel(i18n.language, upcoming.nextRunAt)}
                  <br />
                  <small>
                    {when(upcoming)} · {t("routines.status.active")}
                  </small>
                </span>
                <Button size="sm" onClick={() => toggleOpen(upcoming.id)}>
                  {t("ux.openNextRoutine")}
                </Button>
              </div>
            )}
            <details className="routines__timeline">
              <summary>{t("ux.routineTimeline")}</summary>
              <RoutineHorizon routines={list} now={now} picked={agents} onPick={pickAgent} onOpen={showRoutine} />
            </details>
            {!compact && (
              <div>
                <Segmented label={t("routines.kindLabel")} value={kind} onValueChange={setKind} options={kinds} />
              </div>
            )}
            <Toolbar
              actions={
                <Segmented<RoutineLayout>
                  size="sm"
                  label={t("drive.view")}
                  value={layout}
                  onValueChange={(next) => {
                    setLayout(next);
                    storage.set(STORAGE_KEYS.routinesView, next);
                  }}
                  options={(["grid", "list"] as const).map((value) => ({
                    value,
                    label: (
                      <>
                        <Icon name={value} size={16} />
                        <span className="ac-visually-hidden">
                          {t(value === "grid" ? "drive.viewGrid" : "drive.viewList")}
                        </span>
                      </>
                    ),
                  }))}
                />
              }
              search={
                <SearchField
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onClear={() => setQ("")}
                  clearLabel={copy.clearSearch}
                  placeholder={t("routines.search")}
                  aria-label={t("routines.search")}
                />
              }
            >
              {compact && (
                <Menu
                  align="end"
                  label={t("routines.filters")}
                  trigger={
                    <Button
                      size="sm"
                      icon="filter"
                      aria-pressed={kind !== "all" || status !== "all" || trigger !== "all"}
                    >
                      {t("routines.filters")}
                    </Button>
                  }
                >
                  <MenuRadioGroup
                    label={t("routines.kindLabel")}
                    value={kind}
                    onValueChange={(v) => setKind(v as RoutineKindTab)}
                    options={kinds.map((o) => ({ ...o, hint: String(o.count) }))}
                  />
                  <MenuRadioGroup
                    label={t("ux.routineState")}
                    value={status}
                    onValueChange={(v) => setStatus(v as RoutineStatusFilter)}
                    options={statuses}
                  />
                  <MenuRadioGroup
                    label={t("ux.routineTrigger")}
                    value={trigger}
                    onValueChange={(v) => setTrigger(v as RoutineTriggerFilter)}
                    options={triggers}
                  />
                </Menu>
              )}
              <FilterBar
                label={t("routines.filters")}
                clearText={copy.clearAll}
                onClear={clearFilters}
                filters={[
                  ...(compact && kind !== "all"
                    ? [
                        {
                          key: "kind",
                          active: true,
                          node: (
                            <Button
                              size="sm"
                              icon="close"
                              aria-label={copy.clearOf(t("routines.kindLabel"))}
                              onClick={() => setKind("all")}
                            >
                              {t(`routines.kind.${kind}`)}
                            </Button>
                          ),
                        },
                      ]
                    : []),
                  ...(!compact || status !== "all"
                    ? [
                        {
                          key: "state",
                          active: status !== "all",
                          node: (
                            <FilterChip
                              label={t("ux.routineState")}
                              icon="filter"
                              options={statuses.slice(1)}
                              value={status === "all" ? [] : [status]}
                              onChange={(values) =>
                                setStatus(statuses.find((o) => o.value === values[0])?.value ?? "all")
                              }
                              valueText={(o) => o.label}
                              clearLabel={copy.clearOf(t("ux.routineState"))}
                            />
                          ),
                        },
                      ]
                    : []),
                  ...(!compact || trigger !== "all"
                    ? [
                        {
                          key: "trigger",
                          active: trigger !== "all",
                          node: (
                            <FilterChip
                              label={t("ux.routineTrigger")}
                              icon="clock"
                              options={triggers.slice(1)}
                              value={trigger === "all" ? [] : [trigger]}
                              onChange={(values) =>
                                setTrigger(triggers.find((o) => o.value === values[0])?.value ?? "all")
                              }
                              valueText={(o) => o.label}
                              clearLabel={copy.clearOf(t("ux.routineTrigger"))}
                            />
                          ),
                        },
                      ]
                    : []),
                  {
                    key: "kind",
                    active: kind !== "all",
                    node: (
                      <FilterChip
                        label={t("routines.kindLabel")}
                        icon="repeat"
                        options={ROUTINE_KINDS.slice(1).map((value) => ({
                          value,
                          label: t(`routines.kind.${value}`),
                          count: kindCounts[value],
                        }))}
                        value={kind === "all" ? [] : [kind]}
                        onChange={([choice]) => setKind(ROUTINE_KINDS.find((value) => value === choice) ?? "all")}
                        valueText={(option) => option.label}
                        clearLabel={copy.clearOf(t("routines.kindLabel"))}
                      />
                    ),
                  },
                  {
                    key: "status",
                    active: status !== "all" && kind !== "done",
                    node: kind !== "done" && (
                      <FilterChip
                        label={t("routines.statusLabel")}
                        icon="waiting"
                        options={ROUTINE_STATUSES.slice(1).map((value) => ({
                          value,
                          label: t(`routines.status.${value}`),
                          count: counts[value],
                        }))}
                        value={status === "all" ? [] : [status]}
                        onChange={([choice]) => setStatus(ROUTINE_STATUSES.find((value) => value === choice) ?? "all")}
                        valueText={(option) => option.label}
                        clearLabel={copy.clearOf(t("routines.statusLabel"))}
                      />
                    ),
                  },
                  {
                    key: "agents",
                    active: agents.length > 0,
                    node: (
                      <FilterChip
                        label={t("routines.agentFilter")}
                        icon="agent"
                        multiple
                        options={agentOptions}
                        value={agents}
                        onChange={setAgents}
                        valueText={(o) => o.label}
                        countText={copy.people}
                        searchLabel={copy.searchLabel}
                        searchPlaceholder={copy.searchPlaceholder}
                        noResults={copy.noResults}
                        clearLabel={copy.clearOf(t("routines.agentFilter"))}
                      />
                    ),
                  },
                ]}
              />
            </Toolbar>
            <div className="ac-groups">
              {group(status === "paused" ? t("routines.groupPaused") : t("routines.groupLive"), live)}
              {group(t("routines.groupPaused"), paused)}
              {selected.length === 0 && filtered && (
                <EmptyState size="panel" actions={<Button onClick={clearFilters}>{copy.clearAll}</Button>}>
                  {t("routines.noResults")}
                </EmptyState>
              )}
              {done.length > 0 && status === "all" && (
                <section className="routines-group" aria-label={t("routines.done")}>
                  <GroupHeading
                    title={
                      <button
                        type="button"
                        aria-expanded={showDone}
                        aria-controls="routines-done-list"
                        onClick={() => setShowDone(!showDone)}
                      >
                        <Icon name={showDone ? "chevronDown" : "chevronRight"} size={14} />
                        {t("routines.doneToggle", { count: done.length })}
                      </button>
                    }
                  />
                  {showDone && (
                    <RoutineRows filterKey={filterKey} id="routines-done-list" rows={done} render={renderRow} />
                  )}
                </section>
              )}
              {status === "done" && done.length > 0 && (
                <section className="routines-group" aria-label={t("routines.done")}>
                  <GroupHeading title={t("routines.done")} count={done.length} />
                  <div className="routines-list">{done.map((r) => renderRow(r))}</div>
                </section>
              )}
            </div>
          </>
        )}
      </div>
      {open && (
        <RoutineDetails
          key={open.id}
          routine={open}
          now={now}
          history={open.id === history?.id ? history : undefined}
          onClose={() => showRoutine(null)}
        />
      )}
      {creating && <RoutineDialog open onClose={() => setCreating(false)} onWebhook={(r) => setOpenId(r.id)} />}
    </div>
  );
}

/**
 * A widget's own routine (ADR 0135 §4): it redoes its widget in place, so its agent, schedule, instructions and
 * target change from the widget; here it can be paused, resumed, run, stopped or deleted.
 */
const isWidgetRoutine = (r: Pick<Routine, "target">) => r.target.type === "widget";

/**
 * The one-tap fix a paused routine offers me (`pausedFix`), for who changes it (`canManage`). "Take over the routine"
 * makes it mine, the server's create check (`takeOverRoutine`, ADR 0053 §6.2), so only where I may make one for its
 * agent (`createsRoutinesFor`, the agent's entry in the directory; ADR 0085 addendum of 2026-11-17).
 */
function fixFor(r: Routine, agent: Agent | undefined): RoutineFix | null {
  const fix = r.canManage ? pausedFix(r) : null;
  return fix === "take_over" && !createsRoutinesFor(agent) ? null : fix;
}

/** A title for the card: a routine made from a chat message may be named with its whole prompt. */
/** The workspace's agents' stored names, for a title that names them (`shownNamesIn`). */
function useAgentNames(): string[] {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return dir.agents.map((a) => a.name);
}

/** The runs as words, for the strip's label and the horizon's tooltips. */
function useRunWords() {
  const { t, i18n } = useTranslation();
  return {
    status: (s: RunStatus) => t(`routines.statusWord.${s}`),
    caption: (r: Routine, now: Date, runs: ReturnType<typeof runPixels>) => {
      if (isRunning(r)) return t("routines.runningNow");
      const last = runs[0];
      if (!last) return t("routines.neverRan");
      const silent = runs.filter((x) => x.status === "silent").length;
      if (last.status === "silent" && silent > 1) return t("routines.silentOf", { count: silent, total: runs.length });
      const when = relativeTime(t, i18n.language, last.at, now);
      // A person stopped it: that's no skipped slot (the strip draws both gray).
      if (r.recentRuns[0]?.status === "canceled" && r.recentRuns[0].at === last.at)
        return t("routines.lastRun.stopped", { when });
      return t(`routines.lastRun.${last.status}`, { when });
    },
    label: (pixels: ReturnType<typeof runPixels>) => {
      const runs = pixels.slice(0, RUN_SLOTS);
      if (runs.length === 0) return t("routines.stripNone");
      // A sentence per run. The first follows the label's colon, so only the others start with a capital.
      const list = runs.map((x, i) => {
        const when = whenAt(t, i18n.language, x.at);
        return `${i > 0 ? capitalize(when, i18n.language) : when}: ${t(`routines.statusWord.${x.status}`)}`;
      });
      return t("routines.stripLabel", { list: list.join(". ") });
    },
  };
}

/** "Próxima em 10 min" (within a day), else "Próxima sex 16 out, 10:00". */
function useNextText() {
  const { t, i18n } = useTranslation();
  return (r: Routine, now: Date, appointment?: string) => {
    if (!appointment) {
      if (isRunning(r)) return t("routines.runningNow");
      if (hasFired(r))
        return r.lastRun
          ? t("routines.firedAt", { when: whenAt(t, i18n.language, r.lastRun.at) })
          : t("routines.canceled");
      if (!r.active) return t("routines.paused");
      if (isEventDriven(r)) {
        const week = r.recentRuns.filter((x) => now.getTime() - new Date(x.at).getTime() < 7 * 86_400_000).length;
        if (r.trigger.type === "email" || r.trigger.type === "connector")
          return week > 0 ? t("mail.routine.thisWeek", { count: week }) : t("mail.routine.waiting");
        if (week > 0) return t("routines.eventThisWeek", { count: week });
        return t(r.trigger.type === "webhook" ? "routines.webhook.waiting" : "routines.waitingEvent");
      }
    }
    const at = appointment ?? r.nextRunAt;
    if (!at) return "";
    const ms = new Date(at).getTime() - now.getTime();
    if (ms <= 60_000) return t("routines.nextSoon");
    if (ms < 3_600_000)
      return t("routines.nextIn", { when: t("format.inMinutes", { count: Math.floor(ms / 60_000) }) });
    if (ms < 20 * 3_600_000) {
      const h = Math.floor(ms / 3_600_000);
      const m = Math.floor((ms % 3_600_000) / 60_000);
      return t("routines.nextIn", {
        when: m ? t("routines.hoursMinutes", { h, m }) : t("format.inHours", { count: h }),
      });
    }
    return t("routines.next", { when: nextLabel(i18n.language, at) });
  };
}

/** The state as a chip ("Pausada: o agente não está mais no canal", "Falhando (3 seguidas)"…). */
function RoutineStateChip({ routine: r, className }: { routine: Routine; className?: string }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const say = useSay();
  const names = useNamesComputers(org.id);
  const state = routineStateWords(r, routineStateTime(t, i18n.language, r), names);
  return (
    <Chip
      icon={state.icon}
      tone={state.tone}
      className={cx(className, r.state === "failing" && "routine-state--failing")}
      lead={r.state === "running" ? <AgentSpinner agentId={r.agentId} /> : undefined}
    >
      {say(state)}
    </Chip>
  );
}

/**
 * A run waiting on its plan's or budget's limit: it picks up by itself. Paused near the limit, Continuar agora lets it
 * go on now for its creator, the agent's owner and admins (everyone else sees the button greyed with the reason); at
 * the limit itself there is nothing to continue. Not running it is Parar's "Don't run it".
 */
function UsagePausedNote({ routine: r }: { routine: Routine }) {
  const { t } = useTranslation();
  const controls = useRoutineControls(r);
  const blocked = usageContinueBlock(r);
  const reason = blocked ? t(`routines.usagePause.${blocked}`) : null;
  if (!usageContinueOffered(r))
    return (
      <div className="routine-details__usage-pause">
        <p className="small muted">{t("routines.usagePause.lineLimit")}</p>
      </div>
    );
  return (
    <div className="routine-details__usage-pause">
      <p className="small muted">{t("routines.usagePause.line")}</p>
      <span className="routine-details__usage-pause-acts">
        <Button
          size="sm"
          variant="primary"
          icon="play"
          disabled={blocked !== null}
          loading={controls.action.isPending}
          title={reason ?? t(r.usagePause?.source === "budget" ? "usageCard.hintBudget" : "usageCard.hint")}
          onClick={controls.continueUsage}
        >
          {t("usageCard.continue")}
        </Button>
        {reason && <span className="small muted">{reason}</span>}
      </span>
    </div>
  );
}

/** The one-tap fix of a paused routine ("Adicionar agente ao canal", "Assumir rotina", "Retomar"). */
function FixButton({ routine: r, fix, explain = false }: { routine: Routine; fix: RoutineFix; explain?: boolean }) {
  const { t } = useTranslation();
  const say = useSay();
  const reasonId = useId();
  const controls = useRoutineControls(r);
  const button = (
    <Button
      size="sm"
      variant={fix === "resume" ? "default" : "primary"}
      icon={fix === "add_agent" ? "plus" : fix === "take_over" ? "person" : "play"}
      aria-describedby={explain ? reasonId : undefined}
      loading={controls.action.isPending}
      onClick={() => controls.fix(fix)}
    >
      {t(`routines.fix.${fix}`)}
    </Button>
  );
  if (!explain) return button;
  const state = routineStateWords(r);
  return (
    <div className="routine-row__repair">
      <span className="ac-iconline" id={reasonId}>
        <Icon name={state.icon} size={14} />
        <span>{say(state)}</span>
      </span>
      {button}
    </div>
  );
}

function RoutineActivity({
  routine,
  layout,
  title,
  now,
  onRuns,
}: {
  routine: Routine;
  layout: RoutineLayout;
  title: string;
  now: Date;
  onRuns: (runId?: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const say = useSay();
  const words = useRunWords();
  const [picked, setPicked] = useState<string | null>(null);
  const running = isRunning(routine);
  const recent = routine.recentRuns.length > 0 ? routine.recentRuns : routine.lastRun ? [routine.lastRun] : [];
  const pixels = runPixels(recent);
  const canBrowse =
    layout === "grid" && !running && pixels.length > 1 && Boolean(recent[0] && !isRunAtWork(recent[0].status));
  const records = canBrowse ? recent.filter((run) => runPixelStatus(run.status)).slice(0, RUN_SLOTS) : [];
  const index = picked
    ? Math.max(
        0,
        records.findIndex((run) => run.id === picked),
      )
    : 0;
  const run = records[index] ?? routine.lastRun;
  const status = pixels[index]?.status;
  const caption =
    index && run && status
      ? `${capitalize(words.status(status), i18n.language)} · ${clockAt(i18n.language, run.at, now)}`
      : words.caption(routine, now, pixels);
  const preview = layout === "grid" ? routineRunPreview(routine, say, run) : "";
  const previousReport =
    routine.canSeeDetails && index === 0 && run?.status === "failed"
      ? records.find((record) => record.status === "reported" && (record.summary.trim() || record.link))
      : undefined;
  const chat = routine.canSeeDetails && run?.link && <RunChatLink run={run} arrow={layout === "grid"} />;
  const strip = (
    <span role="img" aria-label={words.label(pixels)}>
      <RunStrip runs={pixels} slots={RUN_SLOTS} running={running} />
    </span>
  );
  return (
    <div className="routine-row__runs" data-outcome={status} data-replay={index > 0 || undefined}>
      <button
        className="routine-row__history"
        type="button"
        aria-label={`${t("routines.openHistory", { name: title })}. ${caption}`}
        title={t("routines.runs")}
        onClick={() => onRuns(index > 0 ? run?.id : undefined)}
      >
        {!canBrowse && strip}
        <small>
          {caption} <Icon name="chevronRight" size={14} />
        </small>
      </button>
      {canBrowse && (
        <span
          className="routine-replay"
          style={{ "--slots": RUN_SLOTS, "--filled": records.length, "--index": index } as CSSProperties}
        >
          {strip}
          <input
            type="range"
            min={1}
            max={records.length}
            value={records.length - index}
            aria-label={`${t("routines.panel.runs")} · ${title}`}
            aria-valuetext={preview ? `${caption}. ${preview}` : caption}
            aria-description={t("routines.replayHint")}
            title={t("routines.replayHint")}
            onChange={(event) => {
              const position = records.length - event.currentTarget.valueAsNumber;
              setPicked(position > 0 ? (records[position]?.id ?? null) : null);
            }}
          />
        </span>
      )}
      {preview && <p className="routine-row__excerpt">{preview}</p>}
      {layout === "grid" && (chat || previousReport || index > 0) ? (
        <div className="routine-row__links">
          {chat}
          {(previousReport || index > 0) && (
            <button type="button" className="routine-row__jump" onClick={() => setPicked(previousReport?.id ?? null)}>
              <Icon name={previousReport ? "chevronLeft" : "arrowRight"} size={14} />
              {t(previousReport ? "routines.lastReport" : "routines.backToLatest")}
            </button>
          )}
        </div>
      ) : (
        chat
      )}
    </div>
  );
}

function RoutineRow({
  routine: r,
  layout,
  now,
  schedule,
  destination,
  agentNames,
  ownAiSummary,
  selected,
  onOpen,
  onEdit,
  onRuns,
}: {
  routine: Routine;
  layout: RoutineLayout;
  now: Date;
  schedule: string;
  destination: string;
  agentNames: string[];
  ownAiSummary: ReturnType<typeof routineBrainSummary>;
  selected: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onRuns: (runId?: string) => void;
}) {
  const { t } = useTranslation();
  const actors = useActors();
  const toast = useToast();
  const controls = useRoutineControls(r);
  const action = controls.action;
  const [deleting, setDeleting] = useState(false);
  const openWidget = useOpenWidget();
  const nextText = useNextText();
  const agent = { type: "agent" as const, id: r.agentId };
  const widgetRoutine = isWidgetRoutine(r);
  const widget = widgetRoutine ? r.widget : null;
  // A widget's routine reads as its widget (ADR 0135 §4). Its agent's name in capitals ("MARK · radar") in display case
  // (docs/adr/doug-0055-redesign-vidro.md).
  const title = widget?.title || shownNamesIn(routineTitle(r), agentNames);
  const reminder = r.target.type === "conversation" && r.target.reminder === true;
  const done = isDoneOnce(r);
  const fired = hasFired(r);
  const paused = isPaused(r);
  const running = isRunning(r);
  const stoppable = isStoppable(r);
  const more = t("routines.more", { name: title });
  // Something needs a look (a reason it paused, failures, waiting for a computer or a person): a chip says it.
  const needsLook = !done && routineStateWords(r).tone === "waiting";
  // Its agent as the directory has it: whether I may make (or copy, or take over) a routine for it.
  const itsAgent = actors.dir.agentById.get(r.agentId);
  const fix = needsLook ? fixFor(r, itsAgent) : null;
  const repair = fix === "resume" ? null : fix;
  // Paused near its plan's limit: said quietly (it picks up by itself), with no fix.
  const singleFailure = r.state === "failing" && r.failuresInRow === 1 && r.lastRun?.status === "failed";
  const showState = (needsLook && !singleFailure) || r.state === "usage_paused";
  const toggle =
    fired || !r.canManage ? null : (
      <Switch
        checked={r.active}
        onCheckedChange={controls.setActive}
        aria-label={t("routines.activeLabel", { name: title })}
      />
    );
  // Its "…" and its right click: run or stop, pause or resume, then what the "…" always had.
  const entries = (): MenuEntry[] => [
    ...(r.canManage && !reminder && (stoppable || !fired)
      ? ([
          stoppable
            ? { kind: "item", id: "stop", label: t(stopWordsKey(r)), icon: "stop", run: controls.stop }
            : { kind: "item", id: "run", label: t("routines.runNow"), icon: "play", run: controls.run },
        ] satisfies MenuEntry[])
      : []),
    ...(r.canManage && !fired
      ? ([
          r.active
            ? {
                kind: "item",
                id: "pause",
                label: t("routines.pause"),
                icon: "pause",
                run: () => controls.setActive(false),
              }
            : {
                kind: "item",
                id: "resume",
                label: t("routines.resume"),
                icon: "play",
                run: () => controls.setActive(true),
              },
          { kind: "separator" },
        ] satisfies MenuEntry[])
      : []),
    // A widget's routine changes from its widget: "Open widget" in place of Edit, and no copy of it.
    ...(widget
      ? ([
          {
            kind: "item",
            id: "widget",
            label: t("widgets.notice.openWidget"),
            icon: "grid",
            run: () => openWidget(widget),
          },
        ] satisfies MenuEntry[])
      : r.canManage && !widgetRoutine
        ? ([{ kind: "item", id: "edit", label: t("routines.edit"), icon: "edit", run: onEdit }] satisfies MenuEntry[])
        : []),
    { kind: "item", id: "runs", label: t("routines.runs"), icon: "waiting", run: () => onRuns() },
    // A copy is a new routine of mine for its agent: the server's create check (`duplicateRoutine`), not its editor's.
    ...(!widgetRoutine && createsRoutinesFor(itsAgent)
      ? ([
          {
            kind: "item",
            id: "duplicate",
            label: t("routines.duplicate"),
            icon: "copy",
            run: () =>
              action.mutate(
                { type: "duplicate", id: r.id, name: t("routines.copyName", { name: r.name }) },
                {
                  onSuccess: (copy) =>
                    toast.show(t("routines.duplicated", { name: (copy as Routine | undefined)?.name ?? r.name })),
                },
              ),
          },
        ] satisfies MenuEntry[])
      : []),
    ...(r.canManage && routineHookUrl(r)
      ? ([
          {
            kind: "item",
            id: "webhook",
            label: t("routines.copyWebhook"),
            icon: "link",
            run: () => void copyText(routineHookUrl(r) ?? "", () => toast.show(t("routines.webhookCopied"))),
          },
        ] satisfies MenuEntry[])
      : []),
    ...(r.canManage
      ? ([
          { kind: "item", id: "delete", label: t("routines.delete"), icon: "trash", run: () => setDeleting(true) },
        ] satisfies MenuEntry[])
      : []),
  ];
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a mouse shortcut; the title is the keyboard way to the details
    <article
      className={cx("routine-row", selected && "routine-row--on")}
      aria-label={title}
      data-active={r.active || undefined}
      data-paused={paused || undefined}
      data-done={done || undefined}
      data-attention={(!done && routineNeedsAttention(r)) || undefined}
      data-running={running || undefined}
      data-state={r.state}
      {...entityMenu(() => [{ kind: "header", label: title }, ...entries()])}
      onClick={(e) => {
        // The row opens the details; its own controls don't.
        if ((e.target as HTMLElement).closest("button, a, input, [role=switch], [role=menu]")) return;
        onOpen();
      }}
    >
      <span className="routine-row__who">
        <AgentAvatar
          agentId={r.agentId}
          name={actors.name(agent)}
          size={layout === "grid" ? "lg" : "sm"}
          running={running}
        />
      </span>
      <div className="routine-row__main">
        <button type="button" className="routine-row__title" title={title} aria-expanded={selected} onClick={onOpen}>
          {title}
        </button>
        <span className="routine-row__sub">
          <span className="routine-row__to ac-iconline">
            <Icon name={targetIcon(r.target)} size={14} />
            <span>
              {widget
                ? t("routines.widgetLine", { agent: actors.name(agent) })
                : r.target.type === "conversation"
                  ? t("routines.deliversIn", { agent: actors.name(agent), place: destination })
                  : t("routines.deliversTo", { agent: actors.name(agent), target: destination })}
            </span>
          </span>
          {widget && (
            <Chip icon="grid" className="routine-row__chip">
              {t("routines.widgetChip")}
            </Chip>
          )}
          {reminder && (
            <Chip icon="bell" className="routine-row__chip">
              {t("routines.reminder")}
            </Chip>
          )}
          {!widget && !reminder && routineKindOf(r) === "once" && (
            <Chip icon="clock" className="routine-row__chip">
              {t("routines.onceChip")}
            </Chip>
          )}
          {ownAiSummary && (
            <Chip icon="sparkle" className="routine-row__chip">
              {t("routines.ai.ownChip", { model: ownAiSummary.label })}
            </Chip>
          )}
          {mailTrouble(r) && (
            <Chip icon="alert" tone="waiting" className="routine-row__chip">
              {t(mailTrouble(r) === "error" ? "mail.routine.error" : "mail.routine.needsReconnect")}
            </Chip>
          )}
          {showState && !repair && <RoutineStateChip routine={r} className="routine-row__chip" />}
        </span>
      </div>
      {layout === "grid" && toggle && <span className="routine-row__toggle">{toggle}</span>}
      <div className="routine-row__when ac-mediarow ac-mediarow--row">
        <span className="ac-mediarow__face routine-row__when-icon" aria-hidden="true">
          <Icon
            name={
              r.trigger.type === "event"
                ? "bolt"
                : r.trigger.type === "email" || r.trigger.type === "connector"
                  ? "mail"
                  : r.trigger.type === "webhook"
                    ? "link"
                    : r.trigger.type === "once"
                      ? reminder
                        ? "bell"
                        : "calendar"
                      : "repeat"
            }
            size={16}
          />
        </span>
        <span className="ac-mediarow__head routine-row__when-text">
          <b>{schedule}</b>
        </span>
        <span className="ac-mediarow__body routine-row__when-text">
          <small className={cx(running && "is-live")}>{nextText(r, now)}</small>
        </span>
      </div>
      <RoutineActivity
        key={`${layout}:${r.lastRun?.id}`}
        routine={r}
        title={title}
        now={now}
        layout={layout}
        onRuns={onRuns}
      />
      <div className="routine-row__actions">
        {layout === "list" &&
          (toggle ?? <span className="routine-row__ph routine-row__ph--switch" aria-hidden="true" />)}
        {/* Parar for a run at work, also a paused routine's or a fired one-off's; "Rodar agora" while it may run. */}
        {(stoppable || !fired) && !reminder && r.canManage ? (
          stoppable ? (
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="stop"
              title={t(stopWordsKey(r))}
              aria-label={t(r.state === "usage_paused" ? "routines.usagePause.dontRunName" : "routines.stopName", {
                name: title,
              })}
              disabled={action.isPending}
              onClick={controls.stop}
            />
          ) : (
            <Button
              size="sm"
              variant={layout === "grid" ? "default" : "ghost"}
              iconOnly={layout !== "grid"}
              icon="play"
              title={t("routines.runNow")}
              aria-label={t("routines.runNow")}
              disabled={action.isPending}
              onClick={controls.run}
            >
              {layout === "grid" && t("routines.runNow")}
            </Button>
          )
        ) : (
          <span className="routine-row__ph" aria-hidden="true" />
        )}
        <Menu
          align="end"
          label={more}
          trigger={<Button variant="ghost" size="sm" iconOnly icon="more" aria-label={more} />}
        >
          <MenuEntries entries={entries()} />
        </Menu>
      </div>
      {repair && <FixButton routine={r} fix={repair} explain />}
      {deleting && (
        <Dialog
          open
          onOpenChange={(o) => !o && setDeleting(false)}
          title={t("routines.deleteTitle", { name: title })}
          description={t("common.joinSentences", {
            a: running ? t("routines.deleteBodyRunning") : t("routines.deleteBody"),
            b: t("common.cantUndo"),
          })}
          closeLabel={t("common.close")}
          width={440}
        >
          <DialogFooter>
            <Button onClick={() => setDeleting(false)}>{t("common.cancel")}</Button>
            <Button
              variant="danger"
              loading={action.isPending && action.variables?.type === "delete"}
              onClick={() =>
                action.mutate(
                  { type: "delete", id: r.id },
                  {
                    onSuccess: () => {
                      setDeleting(false);
                      toast.show(t("routines.deleted"));
                    },
                  },
                )
              }
            >
              {t("routines.deleteConfirm")}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </article>
  );
}

const HORIZON_AGENTS = 5;
const HORIZON_TIMES = 4;

function RoutineClock({ at, now, agentId }: { at: string; now: Date; agentId: string }) {
  const date = new Date(at);
  const hours = (moment: Date) => (moment.getHours() % 12) * 30 + moment.getMinutes() / 2;
  const arc = (hours(date) - hours(now) + 360) % 360;
  const agent = useActors().name({ type: "agent", id: agentId });
  return (
    <span className="routine-clock" aria-hidden="true">
      <svg viewBox="0 0 120 120" fill="none" aria-hidden="true">
        <circle cx="60" cy="60" r="55" stroke="var(--line2)" strokeWidth="5" />
        {date.getTime() - now.getTime() < 12 * 3_600_000 && arc > 0 && (
          <circle
            cx="60"
            cy="60"
            r="55"
            stroke="var(--agent)"
            strokeWidth="5"
            strokeLinecap="round"
            pathLength="360"
            strokeDasharray={`${arc} 360`}
            transform={`rotate(${hours(now) - 90} 60 60)`}
          />
        )}
        <circle
          cx="60"
          cy="60"
          r="48"
          pathLength="60"
          stroke="var(--faint)"
          strokeWidth="3"
          strokeDasharray="0.17 0.83"
        />
        <circle
          cx="60"
          cy="60"
          r="46.5"
          pathLength="12"
          stroke="currentColor"
          strokeWidth="6"
          strokeDasharray="0.09 0.91"
        />
        <circle
          cx="60"
          cy="60"
          r="45"
          pathLength="4"
          stroke="currentColor"
          strokeWidth="9"
          strokeDasharray="0.041 0.959"
        />
        <g stroke="currentColor" strokeLinecap="round" className="routine-clock__hands">
          <path d="M60 63V35" strokeWidth="5.5" transform={`rotate(${hours(date)} 60 60)`} />
          <path d="M60 63V20" strokeWidth="3.5" transform={`rotate(${date.getMinutes() * 6} 60 60)`} />
          <circle cx="60" cy="60" r="4" strokeWidth="2.5" fill="var(--agent)" />
        </g>
      </svg>
      <span className="routine-clock__face">
        <AgentAvatar agentId={agentId} name={agent} size="md" />
      </span>
    </span>
  );
}

type Appointment = { routine: Routine; at: string };

function RoutineSpotlight({
  slot,
  next,
  now,
  onOpen,
}: {
  slot: Appointment;
  next: boolean;
  now: Date;
  onOpen: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { at, routine } = slot;
  const agent = useActors().name({ type: "agent", id: routine.agentId });
  const title = routineTitle(routine);
  const days = -daysBetween(at, now);
  const day =
    days === 0 || days === 1
      ? capitalize(relativeDay(i18n.language, days), i18n.language)
      : formatShortDate(i18n.language, at, new Date(at).getFullYear() !== now.getFullYear());
  const nextText = useNextText();
  const countdown =
    next && days <= 1 && Date.parse(at) - now.getTime() < HORIZON_AHEAD ? nextText(routine, now, at) : null;
  return (
    <button
      type="button"
      className="routine-spotlight"
      onClick={() => onOpen(routine.id)}
      aria-label={`${t("routines.panel.label", { name: title })}, ${agent}, ${day} ${formatTime(i18n.language, at)}`}
    >
      <RoutineClock at={at} now={now} agentId={routine.agentId} />
      <span className="routine-spotlight__words">
        <span className="routine-spotlight__day ac-captop">
          {day}
          {countdown && <> · {countdown}</>}
        </span>
        <time dateTime={at}>{formatTime(i18n.language, at)}</time>
        <span className="routine-spotlight__name">
          <b>{title}</b>
          <Icon name="chevronRight" size={16} />
        </span>
        <span className="routine-spotlight__by">{agent}</span>
      </span>
    </button>
  );
}

const RoutineHorizon = memo(function RoutineHorizon({
  routines,
  now,
  picked,
  onPick,
  onOpen,
}: {
  routines: Routine[];
  now: Date;
  picked: string[];
  onPick: (agentId: string) => void;
  onOpen: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const look = useLook();
  const actors = useActors();
  const [all, setAll] = useState(false);
  const [selection, select] = useState<{ id: string; at: string } | null>(null);
  // The window moves with the minute; the slots are asked once per hour (the calendar caches by start).
  const hour = Math.floor(now.getTime() / 3_600_000);
  const range = useMemo(() => {
    const start = new Date(hour * 3_600_000);
    return { from: start.toISOString(), to: new Date(start.getTime() + HORIZON_AHEAD + 3_600_000).toISOString() };
  }, [hour]);
  const scheduled = useMemo(() => routines.filter((routine) => routine.active && !isEventDriven(routine)), [routines]);
  const slots = useCalendar(org.id, range.from, range.to, scheduled.length > 0);
  const lanes = useMemo(() => {
    const start = now.getTime() - HORIZON_BACK;
    const byAgent = new Map<string, { mine: Routine[]; recent: RoutineRun[] }>();
    for (const routine of scheduled) {
      let lane = byAgent.get(routine.agentId);
      if (!lane) {
        lane = { mine: [], recent: [] };
        byAgent.set(routine.agentId, lane);
      }
      lane.mine.push(routine);
      for (const run of routine.recentRuns) {
        const timestamp = Date.parse(run.at);
        if (timestamp >= start && timestamp <= now.getTime()) lane.recent.push(run);
      }
    }
    return [...byAgent].map(([agentId, { mine, recent }]) => ({
      agentId,
      mine,
      running: mine.some(isRunning),
      past: runPixels(recent).sort(
        (left, right) => Number(left.status === "failed") - Number(right.status === "failed"),
      ),
    }));
  }, [scheduled, now]);
  const from = new Date(now.getTime() - HORIZON_BACK);
  const to = new Date(now.getTime() + HORIZON_AHEAD);
  if (scheduled.length === 0) return null;
  const time = Date.parse;
  const futureOf = futureRunsByRoutine(slots.data?.routines ?? [], now, to);
  const agents = lanes.map((lane) => {
    const nexts: { routine: Routine; at: string; timestamp: number; times: string[] }[] = [];
    for (const routine of lane.mine) {
      const times = futureOf(routine);
      if (times[0]) nexts.push({ routine, at: times[0], timestamp: time(times[0]), times });
    }
    nexts.sort((left, right) => left.timestamp - right.timestamp);
    return { ...lane, nexts };
  });
  // What is at work, then what runs soonest; an agent with nothing in the window has no lane.
  const order = (a: (typeof agents)[number]) => (a.running ? 0 : (a.nexts[0]?.timestamp ?? Infinity));
  const live = agents
    .filter((a) => a.running || a.nexts.length > 0 || a.past.length > 0)
    .sort((x, y) => order(x) - order(y));
  const later = scheduled.length - agents.reduce((total, agent) => total + agent.nexts.length, 0);
  const hours = HORIZON_AHEAD / 3_600_000;
  const pos = (d: Date) => ((d.getTime() - from.getTime()) / (to.getTime() - from.getTime())) * 100;
  const scale: { at: Date; label: string; day: boolean }[] = [];
  const first = new Date(from);
  first.setMinutes(0, 0, 0);
  first.setHours(Math.ceil(first.getHours() / 3) * 3);
  for (let d = new Date(first); d <= to; d = new Date(d.getTime() + 3 * 3_600_000)) {
    const p = pos(d);
    if (p < 3 || p > 97 || Math.abs(d.getTime() - now.getTime()) < 1.2 * 3_600_000) continue;
    const midnight = d.getHours() === 0;
    scale.push({
      at: d,
      day: midnight,
      label: midnight
        ? new Intl.DateTimeFormat(i18n.language, { weekday: "short" }).format(d).replace(/\./g, "")
        : formatTime(i18n.language, d.toISOString()),
    });
  }
  const nowAt = pos(now);
  const agenda = live
    .filter((lane) => lane.nexts.length > 0)
    .sort((left, right) => (left.nexts[0]?.timestamp ?? Infinity) - (right.nexts[0]?.timestamp ?? Infinity))
    .slice(0, HORIZON_AGENTS)
    .map(({ agentId, nexts }) => {
      const entries = nexts
        .slice(0, HORIZON_TIMES)
        .flatMap(({ routine, times }) => times.slice(0, HORIZON_TIMES).map((at) => ({ routine, at })))
        .sort((left, right) => time(left.at) - time(right.at))
        .slice(0, HORIZON_TIMES);
      return { agentId, entries };
    });
  const firstSlot =
    agenda[0]?.entries[0] ??
    scheduled.reduce<Appointment | undefined>((first, routine) => {
      const at = routine.nextRunAt;
      if (!at || !(time(at) > now.getTime()) || (first && time(at) >= time(first.at))) return first;
      return { routine, at };
    }, undefined);
  const selected =
    selection &&
    agenda.flatMap((lane) => lane.entries).find((slot) => slot.routine.id === selection.id && slot.at === selection.at);
  const focused = selected ?? firstSlot;
  const heading = t("routines.horizon.title", { count: hours });
  const sub = [
    t("routines.horizon.lanes", { count: scheduled.length }),
    ...(later > 0 ? [t("routines.horizon.later", { count: later })] : []),
  ].join(" · ");
  const body = (list: typeof live, pick: (agentId: string) => void) => (
    <div className="routines-horizon__body" style={{ "--now-k": nowAt / 100 } as CSSProperties}>
      <span />
      <div className="routines-horizon__scale" aria-hidden="true">
        {scale.map((s) => (
          <span key={s.at.getTime()} style={{ left: `${pos(s.at)}%` }} className={cx(s.day && "is-day")}>
            {s.label}
          </span>
        ))}
      </div>
      {list.map((a) => {
        const next = a.nexts[0];
        const name = actors.name({ type: "agent", id: a.agentId });
        const { color, eyes, who } = look(a.agentId);
        const soon = next && next.timestamp - now.getTime() < 3_600_000;
        // The routines that run with the first one (within half an hour of it) are counted beside its name.
        const together = next ? a.nexts.filter((entry) => entry.timestamp - next.timestamp < 1_800_000).length - 1 : 0;
        const on = picked.includes(`agent:${a.agentId}`);
        const at = next ? pos(new Date(next.at)) : 0;
        return (
          <div className={cx("routines-horizon__lane", on && "is-on")} key={a.agentId}>
            <button
              type="button"
              className="routines-horizon__label ac-iconline"
              aria-pressed={on}
              aria-label={`${t("routines.horizon.pick", { name })}, ${t("routines.horizon.agentRoutines", { count: a.mine.length })}`}
              title={t("routines.horizon.pick", { name })}
              onClick={() => pick(a.agentId)}
            >
              <AgentFace agentId={a.agentId} />
              <b>{name}</b>
              <CountChip size="sm" className="routines-horizon__count">
                {a.mine.length}
              </CountChip>
            </button>
            <div
              className="routines-horizon__track"
              role="img"
              aria-label={
                next
                  ? t("routines.horizon.lane", { name, when: clockAt(i18n.language, next.at, now) })
                  : t("routines.horizon.laneNone", { name })
              }
            >
              <RunLane
                from={from}
                to={to}
                now={now}
                color={color}
                eyes={eyes}
                who={who}
                running={a.running}
                past={a.past}
                future={a.nexts.flatMap((entry) => entry.times)}
              />
              {next && !a.running && (
                <span
                  className={cx("routines-horizon__next", soon && "is-soon", at > 60 && "is-before")}
                  style={
                    {
                      left: `max(${at}%, calc(${nowAt}% + 12px))`,
                      "--next-x": `max(${at}%, calc(${nowAt}% + 12px))`,
                    } as CSSProperties
                  }
                >
                  {soon
                    ? t("format.inMinutes", {
                        count: Math.max(1, Math.floor((next.timestamp - now.getTime()) / 60_000)),
                      })
                    : formatTime(i18n.language, next.at)}
                  <i>
                    {" · "}
                    {together > 0
                      ? t("routines.horizon.andMore", { name: routineTitle(next.routine), count: together })
                      : routineTitle(next.routine)}
                  </i>
                </span>
              )}
            </div>
          </div>
        );
      })}
      <span className="routines-horizon__past" aria-hidden="true" />
      <span className="routines-horizon__now" aria-hidden="true">
        <span>{t("routines.horizon.now")}</span>
      </span>
    </div>
  );
  const legend = (
    <span className="routines-horizon__legend" aria-hidden="true">
      {(["ok", "silent", "failed", "next"] as const).map((k) => (
        <span key={k}>
          <RunKey status={k} />
          {t(`routines.horizon.legend.${k}`)}
        </span>
      ))}
    </span>
  );
  return (
    <section className="routines-horizon routines-horizon--agenda" aria-label={t("routines.horizon.label")}>
      <div className="routines-agenda">
        {focused && <RoutineSpotlight slot={focused} next={focused === firstSlot} now={now} onOpen={onOpen} />}
        {(live.length > 0 || !focused) && (
          <div className="routines-agenda__list">
            <div className="routines-agenda__head">
              <h2>{heading}</h2>
              {live.length > 0 && (
                <Button size="sm" variant="ghost" icon="chart" onClick={() => setAll(true)}>
                  {t("routines.horizon.showAll")}
                </Button>
              )}
            </div>
            {agenda.length === 0 && <span className="routines-horizon__sub">{sub}</span>}
            {agenda.map(({ agentId, entries }) => {
              const name = actors.name({ type: "agent", id: agentId });
              const filter = t("routines.horizon.pick", { name });
              return (
                <div key={agentId} className="routines-agenda__lane">
                  <button
                    type="button"
                    className="routines-horizon__label ac-iconline"
                    title={filter}
                    aria-label={filter}
                    aria-pressed={picked.includes(`agent:${agentId}`)}
                    onClick={() => onPick(agentId)}
                  >
                    <AgentFace agentId={agentId} />
                    <b>{name}</b>
                  </button>
                  <div className="routines-agenda__times">
                    {entries.map((slot) => {
                      const { routine, at } = slot;
                      const label = `${name} · ${routineTitle(routine)} · ${clockAt(i18n.language, at, now)}`;
                      return (
                        <button
                          key={`${routine.id}:${at}`}
                          type="button"
                          aria-pressed={slot === focused}
                          title={label}
                          aria-label={label}
                          onClick={() =>
                            select(slot === firstSlot || slot === selected ? null : { id: routine.id, at })
                          }
                        >
                          <time dateTime={at}>{formatTime(i18n.language, at)}</time>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {all && (
        <Dialog
          open
          onOpenChange={setAll}
          title={t("routines.horizon.title", { count: hours })}
          description={sub}
          closeLabel={t("common.close")}
          width={920}
        >
          <DialogBody>
            <div className="routines-horizon routines-horizon--plain">
              <div className="routines-horizon__head">{legend}</div>
              {body(live, (agentId) => {
                setAll(false);
                onPick(agentId);
              })}
            </div>
          </DialogBody>
        </Dialog>
      )}
    </section>
  );
});

function AgentFace({ agentId }: { agentId: string }) {
  const actors = useActors();
  return actors.avatar({ type: "agent", id: agentId }, "xs");
}

/**
 * A routine's details over whatever page is open (`DetailsHost`): the chat's routine tag, an agent's receipts,
 * the calendar. It is edited where it is, as on Rotinas.
 */
export function RoutineDetailsDialog({ routineId, onClose }: { routineId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const routines = useRoutines(org.id);
  const now = useNow();
  const routine = routines.data?.find((r) => r.id === routineId);
  // Gone, or not one the viewer may see: says so and closes.
  const gone = routines.isError || (routines.isSuccess && !routine);
  useEffect(() => {
    if (!gone) return;
    toast.show(t("routines.notFound"), "error");
    onClose();
  }, [gone, toast, t, onClose]);
  if (!routine) return null;
  return <RoutineDetails routine={routine} now={now} onClose={onClose} />;
}

/** Who sees what it delivers: a conversation in a DM is the person's alone, not everyone in a channel. */
function useWhereHint() {
  const { org } = useOrg();
  const dms = useDms(org.id);
  return (target: RoutineTarget): "thread" | "channel" | "dm" | "artifact" | "widget" => {
    if (target.type !== "conversation") return target.type;
    if (dms.data?.some((d) => d.channelId === target.channelId)) return "dm";
    return target.threadId ? "thread" : "channel";
  };
}

/**
 * The routine's own page in the details dialog, always full height (as a task's): who made it, its name (edited in
 * place), its agent, state and when, this week in pixels, then "Detalhes" (what it does, edited in place; the next
 * runs; the webhook; what was prepared for later) and "Execuções"; the aside holds "No ar" and the fields that change
 * at once. "Rodar agora" (or Parar) and the one-tap fix are on the bar. Who can't change it sees the values.
 */
function RoutineDetails({
  routine: r,
  now,
  history,
  onClose,
}: {
  routine: Routine;
  now: Date;
  history?: { runId?: string };
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const controls = useRoutineControls(r);
  const action = controls.action;
  const runs = useRoutineRuns(org.id, r.id);
  const itsAgent = actors.dir.agentById.get(r.agentId);
  const moves = managesAgent(itsAgent);
  const when = useWhen(r.trigger.type === "email");
  const say = useSay();
  const outages = useMachineOutages(org.id, r.state === "waiting_computer");
  const [switching, setSwitching] = useState(false);
  const [tab, setTab] = useState<"details" | "runs">(history ? "runs" : "details");
  const [promptDraft, setPromptDraft] = useState<string | null>(null);
  useEffect(() => {
    void r.id;
    setPromptDraft(null);
  }, [r.id]);
  const [saved, flashSaved] = useSavedFlash();
  const agent = { type: "agent" as const, id: r.agentId };
  const name = actors.name(agent);
  const title = shownNamesIn(routineTitle(r), useAgentNames());
  const done = isDoneOnce(r);
  const fired = hasFired(r);
  const stoppable = isStoppable(r);
  const reminder = r.target.type === "conversation" && r.target.reminder === true;
  const described = useRuleDescribe(
    org.id,
    r.active && r.trigger.type === "schedule" && r.trigger.rule ? r.trigger.rule : null,
  );
  const nexts = described.data?.ok ? described.data.nextRuns.slice(0, 4) : r.nextRunAt ? [r.nextRunAt] : [];
  const fix = fixFor(r, itsAgent);
  // "Trocar computador": the outage its run waits on, for whoever manages its agent, where people connect their own
  // computers (a Cloud workspace has one).
  const selfHost = useComputerEdition(org.id) === "selfhost";
  const outage =
    selfHost && r.state === "waiting_computer" && r.waitingFor && moves
      ? outages.data?.outages.find((o) => o.machineId === r.waitingFor?.machineId)
      : undefined;
  const usage = usageParts(r.usage, can(org, "view_usage"));
  const usageText = usage
    ? [
        t("routines.usage.runs", { count: usage.runs }),
        usage.tokens !== null
          ? t("routines.usage.tokens", { tokens: formatTokensShort(t, i18n.language, usage.tokens) })
          : null,
        usage.costUsd !== null ? t("routines.usage.cost", { cost: formatUsd(i18n.language, usage.costUsd) }) : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const namesComputer = useNamesComputers(org.id);
  const runsOn = whereItRuns(r.brain, namesComputer);
  const perDay = r.trigger.type === "schedule" ? runsPerDay(r.trigger.rule ?? null, r.trigger.cron) : 0;
  const busy = r.active ? busyOnComputer(r.brain, perDay, { selfHost, namesComputer }) : null;
  const list = runs.data ?? r.recentRuns;
  const creator = r.createdByUserId ? actors.name({ type: "person", id: r.createdByUserId }) : null;
  return (
    <DetailsDialog
      open
      onOpenChange={(o) => !o && onClose()}
      closeLabel={t("routines.panel.close")}
      className="routine-details"
      size="lg"
      fill
      titleHidden
      eyebrow={
        <>
          {t("routines.panel.eyebrow")}
          <SavedNote shown={saved} label={t("common.saved")} className="issue-details__saved" />
        </>
      }
      title={title}
      // Esc in a text being edited in place cancels it without closing the dialog on the first Esc.
      onEscapeKeyDown={(e) => {
        const el = document.activeElement;
        if (el instanceof HTMLElement && el.closest("[data-inplace]")) {
          e.preventDefault();
        }
      }}
      actions={
        r.canManage && (
          <>
            {fix && fix !== "resume" && <FixButton routine={r} fix={fix} />}
            {outage && outages.data && (
              <Button size="sm" variant="primary" icon="computer" onClick={() => setSwitching(true)}>
                {t("outage.switch")}
              </Button>
            )}
            {(stoppable || !fired) &&
              !reminder &&
              (stoppable ? (
                <Button size="sm" icon="stop" disabled={action.isPending} onClick={controls.stop}>
                  {t(stopWordsKey(r))}
                </Button>
              ) : (
                <Button size="sm" icon="play" disabled={action.isPending} onClick={controls.run}>
                  {t("routines.runNow")}
                </Button>
              ))}
          </>
        )
      }
    >
      <div className="issue-details">
        <header className="issue-details__head">
          {creator && (
            <span className="small muted">
              {t("routines.panel.createdBy", { name: creator, date: formatShortDate(i18n.language, r.createdAt) })}
            </span>
          )}
          <RoutineName routine={r} onSaved={flashSaved} />
          <span className="routine-page__line">
            <AgentAvatar agentId={r.agentId} name={name} size="xs" running={isRunning(r)} />
            <b>{name}</b>
            <span className="routine-page__dot" aria-hidden="true">
              ·
            </span>
            {done ? <Chip icon="check">{t("routines.panel.state.done")}</Chip> : <RoutineStateChip routine={r} />}
            <span className="routine-page__dot" aria-hidden="true">
              ·
            </span>
            <span className="muted">{when(r)}</span>
          </span>
          <RoutineWeek routine={r} runs={list} now={now} />
        </header>
        {tab === "details" && (
          <RoutineStrip routine={r} now={now} runsOn={runsOn} usageText={usageText} onSaved={flashSaved} />
        )}
        {r.state === "usage_paused" && <UsagePausedNote routine={r} />}
        {outage && outages.data && (
          <SwitchComputerDialog open={switching} onOpenChange={setSwitching} outage={outage} data={outages.data} />
        )}
        <Tabs
          value={tab}
          onValueChange={setTab}
          label={t("routines.panel.tabs.label")}
          items={[
            { value: "details", label: t("routines.panel.tabs.details") },
            { value: "runs", label: t("routines.panel.tabs.runs"), count: list.length || undefined },
          ]}
        >
          <TabPanel value="details">
            <DetailsSection title={t("routines.panel.what", agentGrammar(name))}>
              <RoutinePrompt routine={r} onSaved={flashSaved} draft={promptDraft} onDraft={setPromptDraft} />
            </DetailsSection>
            {r.canSeeDetails && (
              <DetailsSection title={t("routines.panel.ownActions")}>
                <OwnActions routine={r} />
              </DetailsSection>
            )}
            {r.canSeeDetails && <VaultKeys routine={r} />}
            <DetailsSection title={t("routines.panel.nexts")}>
              {mailTrouble(r) && (
                <Chip icon="alert" tone="waiting">
                  {t(mailTrouble(r) === "error" ? "mail.routine.error" : "mail.routine.needsReconnect")}
                </Chip>
              )}
              {r.trigger.type === "email" || r.trigger.type === "connector" ? (
                <p className="small muted">{t("mail.routine.every")}</p>
              ) : r.trigger.type === "webhook" ? (
                <p className="small muted">
                  {t("common.joinSentences", {
                    a: t("routines.webhook.every"),
                    b: t("routines.webhook.methodsLine", { methods: (r.trigger.methods ?? ["POST"]).join(", ") }),
                  })}
                </p>
              ) : r.trigger.type === "event" ? (
                <p className="small muted">{t("routines.panel.eventEvery")}</p>
              ) : (
                nexts.length > 0 &&
                !done && (
                  <div className="routine-details__nexts">
                    {nexts.map((iso) => (
                      <span key={iso}>{nextLabel(i18n.language, iso)}</span>
                    ))}
                  </div>
                )
              )}
              {busy && (
                <p className="routine-note small ac-iconline">
                  <Icon name="computer" size={14} />
                  <span>{say(busy)}</span>
                </p>
              )}
            </DetailsSection>
            {r.trigger.type === "event" && eventWebhook(r.trigger.event) && !done && (
              <DetailsSection title={t("routines.form.event")}>
                <EventWebhookSetup provider={eventWebhook(r.trigger.event) ?? "github"} />
              </DetailsSection>
            )}
            {r.trigger.type === "event" && r.trigger.event === "mcp.event" && (
              <DetailsSection title={t("routines.mcpEvents.title")}>
                {r.canManage ? (
                  <McpEventPanel routine={r} />
                ) : (
                  <p className="small muted">{t("routines.mcpEvents.hidden")}</p>
                )}
              </DetailsSection>
            )}
            {r.trigger.type === "webhook" && (
              <DetailsSection title={t("routines.form.kind.webhook")}>
                {r.canManage ? (
                  <WebhookPanel routine={r} runs={list} />
                ) : (
                  <p className="small muted">{t("routines.webhook.hidden")}</p>
                )}
              </DetailsSection>
            )}
            {r.ahead && r.ahead.length > 0 && (
              <DetailsSection title={t("routines.panel.ahead")}>
                <ul className="routine-ahead">
                  {r.ahead.map((a) => (
                    <li key={a.id} className="routine-details__where routine-ahead__item">
                      <span className="routine-details__where-icon">
                        <Icon name={a.status === "approved" ? "calendar" : "waiting"} size={16} />
                      </span>
                      <span className="routine-ahead__text">
                        <Link
                          to="/org/$orgId/approvals"
                          params={{ orgId: org.id }}
                          search={{ open: a.id }}
                          className="routine-ahead__title ac-captop"
                        >
                          {approvalTitle(t, { ...a, email: null })}
                        </Link>
                        <small>
                          {t(a.status === "approved" ? "routines.ahead.approved" : "routines.ahead.pending", {
                            when: nextLabel(i18n.language, a.runAt),
                          })}
                        </small>
                      </span>
                      {a.canCancel && (
                        <span className="ac-acts ac-captop">
                          <CancelAhead id={a.id} />
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                <p className="small muted">{t("routines.ahead.hint")}</p>
              </DetailsSection>
            )}
          </TabPanel>
          <TabPanel value="runs">
            <DetailsSection label={t("routines.panel.runs")}>
              {runs.isLoading && list.length === 0 && <LoadingList count={3} avatar={false} />}
              {list.length > 0 && (
                <ol className="routine-runs">
                  {list.slice(0, 30).map((x) => (
                    <RunItem key={x.id} run={x} routine={r} selected={history?.runId === x.id} />
                  ))}
                </ol>
              )}
              {/* Doug: a history that didn't load says so, with a retry, instead of an empty tab. */}
              {runs.isError && <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />}
              {runs.isSuccess && list.length === 0 && (
                <p className="small muted">
                  {t("routines.noRuns")}
                  {nexts[0] &&
                    !done &&
                    ` ${t("routines.panel.firstRun", { when: nextLabel(i18n.language, nexts[0]) })}`}
                </p>
              )}
            </DetailsSection>
          </TabPanel>
        </Tabs>
      </div>
    </DetailsDialog>
  );
}

/** The name, edited in place: Enter or leaving the field saves it; Esc cancels and reverts. */
function RoutineName({ routine: r, onSaved }: { routine: Routine; onSaved: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const action = useRoutineAction(org.id);
  const [draft, setDraft] = useState<string | null>(null);
  const canceled = useRef(false);
  const sent = useSent<string>(r.name);
  const name = sent.pending ?? r.name;
  const ref = useFocusAtEnd<HTMLInputElement>(draft !== null);
  const shown = (isWidgetRoutine(r) && r.widget?.title) || routineTitle({ name, prompt: r.prompt });
  if (!r.canManage || isWidgetRoutine(r)) return <h1 className="issue-details__title">{shown}</h1>;
  const save = () => {
    if (canceled.current) {
      canceled.current = false;
      return;
    }
    if (draft === null) return;
    const next = draft.trim();
    setDraft(null);
    if (!next || next === name) return;
    sent.send(next);
    action.mutate(
      { type: "update", id: r.id, patch: { name: next } },
      {
        onSuccess: onSaved,
        onError: (error) => {
          sent.clear();
          toast.show(errorText(t, error), "error");
        },
      },
    );
  };
  if (draft !== null)
    return (
      <input
        ref={ref}
        className="issue-inplace__title"
        value={draft}
        maxLength={120}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            canceled.current = true;
            setDraft(null);
            return;
          }
          if (e.key !== "Enter") return;
          e.preventDefault();
          e.currentTarget.blur();
        }}
        aria-label={t("routines.panel.nameLabel")}
        data-inplace=""
      />
    );
  return (
    <EditInPlace
      label={t("routines.panel.editName")}
      onEdit={() => {
        canceled.current = false;
        setDraft(name);
      }}
    >
      <h1 className="issue-details__title">{shown}</h1>
    </EditInPlace>
  );
}

/**
 * What it does, edited in place in the task description's box: leaving it or ⌘↵ saves it; Esc cancels and reverts.
 */
function RoutinePrompt({
  routine: r,
  onSaved,
  draft: controlledDraft,
  onDraft,
}: {
  routine: Routine;
  onSaved: () => void;
  draft?: string | null;
  onDraft?: (v: string | null) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const action = useRoutineAction(org.id);
  const [localDraft, setLocalDraft] = useState<string | null>(null);
  const draft = onDraft ? (controlledDraft ?? null) : localDraft;
  const setDraft = onDraft ?? setLocalDraft;
  const canceled = useRef(false);
  const sent = useSent<string>(r.prompt ?? "");
  const prompt = sent.pending ?? r.prompt ?? "";
  const ref = useFocusAtEnd<HTMLTextAreaElement>(draft !== null);
  // As tall as its text where the engine can't size it from CSS (`field-sizing`, which the Mac app's WebKit lacks).
  useAutoGrow(ref, draft ?? "", draft !== null);
  const limit = useTextLimit(FIELD_LIMITS.routinePrompt);
  if (!r.canSeeDetails || r.prompt === null) return <p className="small muted">{t("routines.detailsHidden")}</p>;
  if (isWidgetRoutine(r))
    return (
      <>
        <p className="routine-details__prompt">{prompt}</p>
        <p className="small muted">{t("routines.widgetFixed")}</p>
      </>
    );
  if (!r.canManage) return <p className="routine-details__prompt">{prompt}</p>;
  const save = () => {
    if (canceled.current) {
      canceled.current = false;
      return;
    }
    // Past its limit it stays open, the line under it saying so: nothing is saved cut.
    if (draft === null || overLimit(draft, limit)) return;
    const next = draft.trim();
    setDraft(null);
    if (!next || next === prompt.trim()) return;
    sent.send(next);
    action.mutate(
      { type: "update", id: r.id, patch: { prompt: next } },
      {
        onSuccess: onSaved,
        onError: (error) => {
          sent.clear();
          toast.show(errorText(t, error), "error");
        },
      },
    );
  };
  if (draft !== null)
    return (
      <>
        <div className="issue-new__editor" data-inplace="">
          <textarea
            ref={ref}
            className="issue-new__text routine-prompt__text"
            rows={8}
            value={draft}
            aria-invalid={overLimit(draft, limit) || undefined}
            aria-describedby={limitShown(draft, limit) ? `routine-prompt-${r.id}-limit` : undefined}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                canceled.current = true;
                setDraft(null);
                return;
              }
              if (!(e.key === "Enter" && (e.metaKey || e.ctrlKey))) return;
              e.preventDefault();
              e.currentTarget.blur();
            }}
            placeholder={t("routines.form.whatPlaceholder")}
            aria-label={t("routines.form.what")}
          />
        </div>
        <LimitLine id={`routine-prompt-${r.id}-limit`} value={draft} limit={limit} />
        <p className="issue-new__hint small muted">{t("issues.edit.hint")}</p>
        <RoutineReachWarnings prompt={draft} agentId={r.agentId} creatorUserId={r.createdByUserId} />
      </>
    );
  return (
    <EditInPlace
      label={t("routines.panel.editWhat")}
      onEdit={() => {
        canceled.current = false;
        setDraft(prompt);
      }}
    >
      <p className="routine-details__prompt">{prompt}</p>
    </EditInPlace>
  );
}

/** At most this many of a day's runs in the week's pixels (an hourly routine would make a tower). */
const WEEK_CELLS = 4;

/**
 * This week in a well: how many runs went right ("12 de 14 OK esta semana") and what else happened, beside the last
 * seven days in pixels, one cell per run in its color (a few at most a day), today last.
 */
function RoutineWeek({ routine: r, runs, now }: { routine: Routine; runs: RoutineRun[]; now: Date }) {
  const { t, i18n } = useTranslation();
  const say = useSay();
  const words = useRunWords();
  const { color, who } = useLook()(r.agentId);
  const [first, ...rest] = healthWords(r.health) ?? [];
  const days = Array.from({ length: 7 }, (_, k) => {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + k);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
    const cells = runs.flatMap((x) => {
      const at = new Date(x.at);
      const status = at >= start && at < end ? runPixelStatus(x.status) : null;
      return status ? [status] : [];
    });
    return {
      key: toYmd(start),
      label: new Intl.DateTimeFormat(i18n.language, { weekday: "short" }).format(start).replace(/\./g, ""),
      cells: cells.slice(0, WEEK_CELLS),
    };
  });
  return (
    <div className="routine-week">
      <span className="routine-week__text">
        <b>{first ? say(first) : t("routines.health.none")}</b>
        {rest.length > 0 && <span className="small muted">{rest.map(say).join(" · ")}</span>}
      </span>
      <span className="routine-week__days" role="img" aria-label={words.label(runPixels(r.recentRuns))}>
        {days.map((d) => (
          <span key={d.key} className="routine-week__day">
            <span className="routine-week__cells">
              {d.cells.length > 0 ? (
                d.cells.map((status, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a day's runs in order, never reordered
                  <RunMark key={i} color={color} who={who} status={status} />
                ))
              ) : (
                <i className="routine-week__none" />
              )}
            </span>
            <small aria-hidden="true">{d.label}</small>
          </span>
        ))}
      </span>
    </div>
  );
}

/**
 * The routine's fields as one strip under its head, as a task's (`.ac-props`): "No ar", who does it, when (the creation
 * form's schedule and triggers, in a dialog of their own), where it delivers, when it posts and where it runs, each
 * changing at once and saying what it means in its tip. Under it, its next run and this week's use. Who can't change
 * it sees the same values, read only.
 */
function RoutineStrip({
  routine: r,
  now,
  runsOn,
  usageText,
  onSaved,
}: {
  routine: Routine;
  now: Date;
  runsOn: string | null;
  usageText: string | null;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const toast = useToast();
  const channels = useChannels(org.id);
  const controls = useRoutineControls(r);
  const targetLabel = useTargetLabel();
  const whereHint = useWhereHint();
  const when = useWhen(r.trigger.type === "email");
  const nextText = useNextText();
  const [part, setPart] = useState<RoutinePart | null>(null);
  const manage = r.canManage;
  // A widget's routine is paused or resumed here; its agent, schedule and target change from its widget.
  const edits = manage && !isWidgetRoutine(r);
  const fired = hasFired(r);
  const agent = { type: "agent" as const, id: r.agentId };
  const update = (patch: RoutinePatch) =>
    controls.action.mutate(
      { type: "update", id: r.id, patch },
      { onSuccess: onSaved, onError: (error) => toast.show(errorText(t, error), "error") },
    );
  const hint = (kind: ReturnType<typeof whereHint>) => t(`routines.panel.whereHint.${kind}`);
  // The routine's own agent, kept: its creator still edits it after losing that agent's routines. Another one only where
  // I may make a routine for it (`createsRoutinesFor`): moving it there is the server's create check in `updateRoutine`,
  // setting up that agent's routines and talking to it (ADR 0085 addendum of 2026-11-17).
  const agentOptions = [
    ...actors.dir.agents
      .filter((a) => createsRoutinesFor(a) || a.id === r.agentId)
      .map((a) => ({
        value: a.id,
        label: a.name,
        description: a.role || undefined,
        leading: actors.avatar({ type: "agent", id: a.id }, "sm"),
      })),
    ...(actors.dir.agentById.has(r.agentId)
      ? []
      : [{ value: r.agentId, label: actors.name(agent), description: undefined, leading: actors.avatar(agent, "sm") }]),
  ];
  const choice = targetChoice(r.target);
  const channelList = channels.data ?? [];
  const where = capitalize(targetLabel(r.target, r.widget?.title), i18n.language);
  const targetOptions = [
    ...(choice === TARGET_KEEP || (r.target.type === "channel" && !channelList.some((c) => c.id === choice))
      ? [{ value: choice, label: where }]
      : []),
    ...channelList.map((c) => ({ value: c.id, label: `#${c.name}` })),
    { value: TARGET_DM, label: t("routines.target.dm"), description: hint("dm") },
    { value: TARGET_ARTIFACT, label: t("routines.target.artifact"), description: hint("artifact") },
  ];
  const pickTarget = (v: string) => {
    if (v === choice || v === TARGET_KEEP) return;
    update({ target: targetInputOf(v) });
  };
  const reportLine = (v: RoutineReport) => t(`routines.panel.reportHint.${v}`);
  const role = actors.dir.agentById.get(r.agentId)?.role || undefined;
  const onAir = t(r.active ? "routines.panel.state.live" : "routines.panel.state.paused");
  const onAirLine = t(r.active ? "routines.panel.onAirLine" : "routines.panel.offAirLine");
  // A control's name and what it means ("Todo mundo do canal vê") in its tip, for the eye; a screen reader hears the
  // name as the control's and the meaning as its description.
  const tip = (label: string, meaning: string | undefined, control: ReactNode) => (
    <Tip
      tip={
        <>
          <b>{label}</b>
          {meaning && (
            <>
              <br />
              {meaning}
            </>
          )}
        </>
      }
      look="ac-hint__bubble ac-glass"
    >
      {control}
    </Tip>
  );
  // What nobody here may change: the value in the strip's field look, its name and meaning for a screen reader.
  const value = (label: string, lead: ReactNode, text: string, meaning?: string) =>
    tip(
      label,
      meaning,
      <span className="ac-props__value">
        {lead}
        <span className="ac-visually-hidden">{label}: </span>
        {text}
        {meaning && <span className="ac-visually-hidden">. {meaning}</span>}
      </span>,
    );
  // A control's meaning, as its description to a screen reader (the tip shows it to the eye).
  const meaningId = (part: string) => `rt-${part}-${r.id}`;
  const meaningOf = (part: string, meaning: string | undefined) =>
    meaning && (
      <span id={meaningId(part)} hidden>
        {meaning}
      </span>
    );
  const onAirId = `rt-onair-${r.id}`;
  return (
    <div className="routine-strip">
      {/* biome-ignore lint/a11y/useSemanticElements: a labelled row of controls that change at once, not a form's fieldset */}
      <div
        className="ac-props routine-props"
        role="group"
        aria-label={t("routines.panel.label", { name: routineTitle(r) })}
      >
        {!fired &&
          (manage
            ? tip(
                t("routines.panel.state.live"),
                onAirLine,
                // The word is the switch's label: a press on it toggles it.
                <label className="ac-props__switch" htmlFor={onAirId}>
                  <Switch
                    id={onAirId}
                    checked={r.active}
                    onCheckedChange={(on) => controls.setActive(on, onSaved)}
                    aria-label={t("routines.panel.state.live")}
                    aria-describedby={meaningId("onair-line")}
                  />
                  {onAir}
                  {meaningOf("onair-line", onAirLine)}
                </label>,
              )
            : tip(
                onAir,
                onAirLine,
                <span className="ac-props__value">
                  {onAir}
                  <span className="ac-visually-hidden">. {onAirLine}</span>
                </span>,
              ))}
        {edits
          ? tip(
              t("routines.panel.who"),
              role,
              <>
                <Select
                  size="sm"
                  aria-label={t("routines.panel.who")}
                  aria-describedby={role ? meaningId("who") : undefined}
                  value={r.agentId}
                  onValueChange={(v) => {
                    if (v !== r.agentId) update({ agentId: v });
                  }}
                  options={agentOptions}
                />
                {meaningOf("who", role)}
              </>,
            )
          : value(t("routines.panel.who"), actors.avatar(agent), actors.name(agent), role)}
        {edits
          ? tip(
              t("routines.panel.when"),
              undefined,
              <div className="ac-select ac-select--sm">
                <button
                  type="button"
                  className="ac-select__trigger"
                  aria-haspopup="dialog"
                  aria-label={`${t("routines.panel.when")}: ${when(r)}`}
                  onClick={() => setPart("when")}
                >
                  <span className="ac-select__value">
                    <span className="ac-select__text">{when(r)}</span>
                  </span>
                  <svg className="ac-select__chev" viewBox="0 0 20 20" aria-hidden="true">
                    <path d="m6 8 4 4 4-4" />
                  </svg>
                </button>
              </div>,
            )
          : value(t("routines.panel.when"), null, when(r))}
        {edits
          ? tip(
              t("routines.panel.where"),
              hint(whereHint(r.target)),
              <>
                <Select
                  size="sm"
                  aria-label={t("routines.panel.where")}
                  aria-describedby={meaningId("where")}
                  value={choice}
                  onValueChange={pickTarget}
                  options={targetOptions}
                />
                {meaningOf("where", hint(whereHint(r.target)))}
              </>,
            )
          : value(
              t("routines.panel.where"),
              null,
              targetOptions.find((o) => o.value === choice)?.label ?? where,
              hint(whereHint(r.target)),
            )}
        {/* A widget's update never posts, so what it reports doesn't apply (ADR 0135 §5). */}
        {!isWidgetRoutine(r) && (
          <span className="routine-props__report">
            {edits ? (
              <Select
                size="sm"
                aria-label={t("routines.panel.report")}
                aria-describedby={meaningId("report")}
                value={r.report}
                onValueChange={(v) => {
                  if (v !== r.report) update({ report: v as RoutineReport });
                }}
                options={(["always", "when_new"] as const).map((v) => ({
                  value: v,
                  label: t(`routines.report.${v}`),
                  description: reportLine(v),
                }))}
              />
            ) : (
              value(t("routines.panel.report"), null, t(`routines.report.${r.report}`), reportLine(r.report))
            )}
            {edits && meaningOf("report", reportLine(r.report))}
            <InfoHint name={t("common.about", { label: t("routines.panel.report") })}>
              {t("routines.report.hint")}
            </InfoHint>
          </span>
        )}
        {runsOn && value(t("routines.panel.runsOn"), <Icon name="computer" size={16} />, runsOn)}
        {r.widget && isWidgetRoutine(r) && (
          <Link
            to="/org/$orgId/dashboards/$dashboardId"
            params={{ orgId: org.id, dashboardId: r.widget.dashboardId }}
            search={{ widget: r.widget.id }}
            className="routine-runs__open"
          >
            {t("widgets.notice.openWidget")}
          </Link>
        )}
      </div>
      {(!isDoneOnce(r) || usageText) && (
        <p className="routine-props__line">
          {!isDoneOnce(r) && <span>{nextText(r, now)}</span>}
          {usageText && (
            <span>
              {t("routines.panel.usage")}: {usageText}
            </span>
          )}
        </p>
      )}
      <RoutineStripAi routine={r} onSaved={onSaved} />
      {edits && part && <RoutineDialog open routine={r} part={part} onSaved={onSaved} onClose={() => setPart(null)} />}
    </div>
  );
}

/**
 * The routine's AI control and indicator on `RoutineStrip` (`docs/adr/doug-0085-routine-brain.md`): toggles between
 * "Usar a IA do agente" and "Escolher IA para esta rotina", reusing `ModelPickerButton` + `BrainTarget`, with a clear
 * badge/indication on the strip.
 */
function RoutineStripAi({ routine: r, onSaved }: { routine: Routine; onSaved: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const toast = useToast();
  const models = useModels();
  const fired = hasFired(r);
  const reminder = r.target.type === "conversation" && r.target.reminder === true;
  const itsAgent = actors.dir.agentById.get(r.agentId);
  const agentName = actors.name({ type: "agent", id: r.agentId });
  const editable = r.canManage && !fired && !reminder && Boolean(itsAgent);
  const brain = useRoutineBrain(org.id, r.id, editable);
  const setBrain = useSetRoutineBrain(org.id, r.id);
  const allModels = models.data?.models ?? [];
  const summary = routineBrainSummary(t, r.brain, allModels);
  const own = brain.data?.own ?? Boolean(r.brain.own);

  if (reminder) return null;
  if (!editable || !itsAgent) {
    if (!r.brain.own || !summary) return null;
    return (
      <div className="routine-props__line" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Chip icon="sparkle" className="routine-row__chip">
          {t("routines.ai.ownChip", { model: summary.label })}
        </Chip>
        <span>{t("routines.ai.ownHint", { model: summary.label, agent: agentName })}</span>
      </div>
    );
  }

  const owner = itsAgent.ownerUserId ? actors.dir.memberById.get(itsAgent.ownerUserId) : undefined;
  const target: BrainTarget | undefined = brain.data
    ? {
        view: brain.data,
        apiModel: brain.data.apiModel,
        thinks: agentThinks(
          t,
          { id: itsAgent.id, brain: brain.data.line ?? undefined, model: brain.data.apiModel },
          { owner: owner?.name.split(" ")[0], agents: actors.dir.agents, models: allModels },
        ),
        apply: async (pick, model) => {
          await setBrain.mutateAsync({ ...(pick ? { brain: pick } : {}), ...(model !== undefined ? { model } : {}) });
          await brain.refetch();
          onSaved();
        },
        saved: (model) => t("routines.ai.saved", { model }),
      }
    : undefined;

  const chooseMode = (next: "agent" | "own") => {
    if ((next === "own") === own) return;
    setBrain.mutate(next === "own" ? {} : null, {
      onSuccess: () => {
        void brain.refetch();
        onSaved();
        if (next === "agent") toast.show(t("routines.ai.restored", { agent: itsAgent.name }));
      },
      onError: (err) => toast.show(errorText(t, err), "error"),
    });
  };

  const meaning =
    own && summary
      ? t("routines.ai.ownHint", { model: summary.label, agent: agentName })
      : t("routines.ai.agentHint", { agent: agentName });

  return (
    <div className="routine-props__line" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <Segmented
        block
        size="sm"
        label={t("routines.ai.label")}
        value={own ? "own" : "agent"}
        onValueChange={chooseMode}
        options={[
          { value: "agent" as const, label: t("routines.ai.agent") },
          { value: "own" as const, label: t("routines.ai.own") },
        ]}
      />
      {own && target && <ModelPickerButton agent={itsAgent} size="sm" target={target} />}
      {own && summary && (
        <Chip icon="sparkle" className="routine-row__chip">
          {t("routines.ai.ownChip", { model: summary.label })}
        </Chip>
      )}
      <span>{meaning}</span>
    </div>
  );
}

const RUN_NODE_ICON: Record<RunStatus, IconName> = { ok: "check", silent: "dash", failed: "close", skipped: "pause" };

/**
 * One run: its outcome in plain words ("Contou o que achou", "Pulada: a anterior ainda estava rodando",
 * "Parada por Walter"), the agent's words when the viewer may read them, and where to go: the agent's
 * message ("Abrir na conversa") or the approval it waits for.
 */
function RunItem({ run: x, routine: r, selected }: { run: RoutineRun; routine: Routine; selected: boolean }) {
  const { i18n } = useTranslation();
  const actors = useActors();
  const say = useSay();
  const pixel = runPixelStatus(x.status);
  const outcome = say(runOutcome(x, (id) => actors.dir.memberById.get(id)?.name ?? null));
  const words = r.canSeeDetails && (x.status === "reported" || x.status === "silent") ? x.summary.trim() : "";
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) item.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  return (
    <li ref={item} className="routine-runs__item" data-status={x.status} aria-current={selected || undefined}>
      <span className={`routine-runs__node routine-runs__node--${pixel ?? "running"}`}>
        <Icon name={pixel ? RUN_NODE_ICON[pixel] : isRunAtWork(x.status) ? "play" : "dash"} size={14} />
      </span>
      <div>
        {r.canSeeDetails && x.status === "waiting" && x.approvalId ? (
          <DetailsLink item={{ kind: "approval", id: x.approvalId }} className="routine-runs__link">
            {outcome}
          </DetailsLink>
        ) : (
          <b>{outcome}</b>
        )}
        {words && (
          <div className="routine-runs__words">
            <FoldedBody body={words} />
          </div>
        )}
        {r.canSeeDetails && <RunChatLink run={x} />}
      </div>
      <time dateTime={x.at}>{clockAt(i18n.language, x.at)}</time>
    </li>
  );
}

/** "Abrir na conversa": the agent's message a run left (its report), when it left one. */
function RunChatLink({ run, arrow = false }: { run: RoutineRun; arrow?: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const link = runMessageLink(run);
  if (!link) return null;
  const label = (
    <>
      {t("routines.openInChat")}
      {arrow && <Icon name="arrowRight" size={14} />}
    </>
  );
  return link.threadId ? (
    <Link
      to="/org/$orgId/threads/$threadId"
      params={{ orgId: org.id, threadId: link.threadId }}
      search={{ m: link.messageId }}
      className="routine-runs__open"
    >
      {label}
    </Link>
  ) : (
    <Link
      to="/org/$orgId/c/$channelId"
      params={{ orgId: org.id, channelId: link.channelId }}
      search={{ m: link.messageId }}
      className="routine-runs__open"
    >
      {label}
    </Link>
  );
}

/**
 * A webhook routine's address (ADR 0106), for who manages it: the address to copy and a new one (the old stops at
 * once), the signing secret (shown once, replaced or turned off), an example call, Testar, and the latest calls with
 * the run each went into.
 */
function WebhookPanel({ routine: r, runs }: { routine: Routine; runs: RoutineRun[] }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const hook = useRoutineHook(org.id, r.id);
  const action = useRoutineHookAction(org.id, r.id);
  const [secret, setSecret] = useState<string | null>(null);
  const [asking, setAsking] = useState<"address" | "secret" | "unsign" | null>(null);
  const data = hook.data;
  if (!data) {
    return hook.isError ? (
      <ErrorState error={hook.error} onRetry={() => void hook.refetch()} />
    ) : (
      <LoadingList count={1} avatar={false} />
    );
  }
  const busy = (what: "address" | "secret" | "unsign" | "test" | "onAndTest") =>
    action.isPending && action.variables === what;
  const test = r.active ? "test" : "onAndTest";
  const change = (what: "address" | "secret" | "unsign") =>
    action.mutate(what, {
      onSuccess: (done) => {
        setAsking(null);
        if (what === "address") toast.show(t("routines.webhook.replaced"));
        else setSecret(done.secret ?? null);
      },
    });
  return (
    <div className="routine-hook">
      <div className="routine-hook__part">
        <span className="ac-hintline">
          <span className="ac-field__label">{t("routines.webhook.address")}</span>
          <InfoHint name={t("common.about", { label: t("routines.webhook.address") })}>
            {t("routines.webhook.addressHelp")}
          </InfoHint>
        </span>
        <CommandBlock command={data.url} copied={t("routines.webhook.copied")} />
        {asking === "address" ? (
          <HookQuestion
            text={t("routines.webhook.replaceBody")}
            action={t("routines.webhook.replace")}
            loading={busy("address")}
            onCancel={() => setAsking(null)}
            onConfirm={() => change("address")}
          />
        ) : (
          <div className="routine-hook__actions">
            <Button type="button" size="sm" icon="refresh" onClick={() => setAsking("address")}>
              {t("routines.webhook.replace")}
            </Button>
          </div>
        )}
      </div>
      <div className="routine-hook__part">
        <span className="ac-hintline">
          <span className="ac-field__label">{t("routines.webhook.signature")}</span>
          <InfoHint name={t("common.about", { label: t("routines.webhook.signature") })}>
            {t("routines.webhook.signedHelp")}
          </InfoHint>
        </span>
        <p className="small">{t(data.signed ? "routines.webhook.signedOn" : "routines.webhook.signedOff")}</p>
        {secret && data.signed && (
          <>
            <p className="routine-note small ac-iconline" role="status">
              <Icon name="key" size={14} />
              <span>{t("routines.webhook.secretOnce")}</span>
            </p>
            <CommandBlock command={secret} copied={t("routines.webhook.secretCopied")} />
          </>
        )}
        {asking === "secret" || asking === "unsign" ? (
          <HookQuestion
            text={t(asking === "secret" ? "routines.webhook.newSecretBody" : "routines.webhook.removeSecretBody")}
            action={t(asking === "secret" ? "routines.webhook.newSecret" : "routines.webhook.removeSecret")}
            loading={busy(asking)}
            onCancel={() => setAsking(null)}
            onConfirm={() => change(asking)}
          />
        ) : (
          <div className="routine-hook__actions">
            <Button
              type="button"
              size="sm"
              icon="key"
              loading={busy("secret")}
              onClick={() => (data.signed ? setAsking("secret") : change("secret"))}
            >
              {t(data.signed ? "routines.webhook.newSecret" : "routines.webhook.addSecret")}
            </Button>
            {data.signed && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setAsking("unsign")}>
                {t("routines.webhook.removeSecret")}
              </Button>
            )}
          </div>
        )}
      </div>
      <HookMethods routine={r} methods={data.methods} />
      <div className="routine-hook__part">
        <span className="ac-field__label">{t("routines.webhook.example")}</span>
        <CommandBlock
          command={hookCurl(
            data.url,
            data.signed ? (secret ?? t("routines.webhook.secretPlaceholder")) : null,
            data.methods,
          )}
          copied={t("routines.webhook.exampleCopied")}
        />
        <div className="routine-hook__actions">
          <Button
            type="button"
            size="sm"
            icon="send"
            disabled={action.isPending}
            loading={busy(test)}
            onClick={() => action.mutate(test, { onSuccess: () => toast.show(t("routines.webhook.tested")) })}
          >
            {t(r.active ? "routines.webhook.test" : "routines.webhook.turnOnAndTest")}
          </Button>
        </div>
      </div>
      <div className="routine-hook__part">
        <span className="ac-field__label">{t("routines.webhook.calls")}</span>
        {data.calls.length === 0 ? (
          <p className="small muted">{t("routines.webhook.noCalls")}</p>
        ) : (
          <ol className="routine-runs" aria-label={t("routines.webhook.calls")}>
            {data.calls.map((c) => (
              <HookCallItem key={c.id} call={c} run={runs.find((x) => x.id === c.runId)} />
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

/**
 * The HTTP methods the address answers (POST by default), one pill each; at least one stays on. GET passes its query
 * string as the run's data.
 */
function HookMethods({ routine: r, methods }: { routine: Routine; methods: RoutineHookMethod[] }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const save = useRoutineAction(org.id);
  const toggle = (m: RoutineHookMethod, on: boolean) => {
    const next = ROUTINE_HOOK_METHODS.filter((x) => (x === m ? on : methods.includes(x)));
    if (next.length === 0) return;
    // Its address's view (under the routines' key) is read again once it's saved.
    save.mutate({ type: "update", id: r.id, patch: { trigger: { type: "webhook", methods: next } } });
  };
  return (
    <div className="routine-hook__part">
      <span className="ac-hintline">
        <span className="ac-field__label">{t("routines.webhook.methods")}</span>
        <InfoHint name={t("common.about", { label: t("routines.webhook.methods") })}>
          {t("routines.webhook.methodsHelp")}
        </InfoHint>
      </span>
      <div className="routine-hook__methods">
        {ROUTINE_HOOK_METHODS.map((m) => (
          <CheckboxPill
            key={m}
            id={`hook-method-${r.id}-${m}`}
            checked={methods.includes(m)}
            disabled={save.isPending || (methods.length === 1 && methods.includes(m))}
            onCheckedChange={(on) => toggle(m, on)}
          >
            {m}
          </CheckboxPill>
        ))}
      </div>
    </div>
  );
}

/** A change that breaks the services calling the address, asked in place of its buttons: what stops working. */
function HookQuestion(props: {
  text: string;
  action: string;
  loading: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="routine-hook__confirm" role="alert">
      <p className="small">{props.text}</p>
      <div className="routine-hook__actions">
        <Button type="button" size="sm" onClick={props.onCancel}>
          {t("common.cancel")}
        </Button>
        <Button type="button" size="sm" variant="danger" loading={props.loading} onClick={props.onConfirm}>
          {props.action}
        </Button>
      </div>
    </div>
  );
}

/** One call: how it ended, its size, Teste when Testar sent it, and the agent's message of the run it went into. */
function HookCallItem({ call: c, run }: { call: RoutineHookCall; run: RoutineRun | undefined }) {
  const { t, i18n } = useTranslation();
  const refused = isRefusedHookCall(c.outcome);
  return (
    <li className="routine-runs__item">
      <span className={`routine-runs__node routine-runs__node--${refused ? "failed" : "ok"}`}>
        <Icon name={refused ? "close" : "check"} size={14} />
      </span>
      <div>
        <b>
          {[
            c.outcome === "guardrail_paused"
              ? t("audit.refusal.guardrail_paused")
              : t(`routines.webhook.outcome.${c.outcome}`),
            ...(c.bytes > 0 ? [formatBytes(i18n.language, c.bytes)] : []),
            ...(c.test ? [t("routines.webhook.callTest")] : []),
          ].join(" · ")}
        </b>
        {run && <RunChatLink run={run} />}
      </div>
      <time dateTime={c.at}>{whenAt(t, i18n.language, c.at)}</time>
    </li>
  );
}

const TARGET_DM = "dm";
const TARGET_ARTIFACT = "artifact";
/** Editing a routine made in the chat (a thread or DM): keep where it delivers. */
const TARGET_KEEP = "keep";
/** A part of a routine its page's aside opens in the form: when it runs, or where it delivers. */
type RoutinePart = "when" | "where";
const PART_FIELDS: Record<RoutinePart, (keyof RoutinePatch)[]> = { when: ["trigger"], where: ["target"] };

/** Where a routine delivers, as the form's select value. */
function targetChoice(target: RoutineTarget | undefined): string {
  if (!target) return "";
  if (target.type === "channel") return target.channelId;
  if (target.type === "dm") return TARGET_DM;
  if (target.type === "artifact") return TARGET_ARTIFACT;
  return TARGET_KEEP;
}

/** A target picked from the form's or the aside's select (a channel by its id). */
const targetInputOf = (v: string): RoutineTargetInput =>
  v === TARGET_DM ? { type: "dm" } : v === TARGET_ARTIFACT ? { type: "artifact" } : { type: "channel", channelId: v };

/** The phrase the routine was written with, as the person wrote it (made with the picker, or new: none). */
const phraseOf = (r: Routine | undefined) => (r?.trigger.type === "schedule" ? (r.trigger.phrase ?? "") : "");

/** The rule a routine runs on, in `zone` (new, or an old cron-only routine: Mondays at 09:00). */
function ruleOf(r: Routine | undefined, zone: string): RecurrenceRule {
  const base = defaultRule(zone);
  if (r?.trigger.type === "once") return onceRule(r.trigger.at, zone);
  if (r?.trigger.type === "schedule" && r.trigger.rule)
    return { ...fromApiRule(r.trigger.rule, base.start), timezone: zone };
  if (r?.trigger.type === "schedule") return base;
  const { timezone, start } = base;
  return {
    freq: "weekly",
    interval: 1,
    byWeekday: ["MO"],
    times: ["09:00"],
    timezone,
    start,
    until: null,
    count: null,
  };
}
const zoneOf = (r: Routine | undefined) =>
  r && (r.trigger.type === "schedule" || r.trigger.type === "once") ? r.trigger.timezone || "UTC" : "";

/** The email trigger a routine has (new, or another kind: none picked yet, the inbox). */
const emailDraftOf = (r: Routine | undefined): EmailTriggerDraft =>
  r?.trigger.type === "email"
    ? { accountId: r.trigger.accountId, folder: r.trigger.folder, filter: r.trigger.filter ?? {} }
    : { accountId: "", folder: "", filter: {} };
const isUtc = (z: string) => z === "UTC" || z === "Etc/UTC";

/**
 * "Nova rotina", and one part of a routine opened from its page's aside ("Quando": the trigger and the schedule;
 * "Onde entrega": the target). A part starts from the routine and saves only what
 * changed in it; a routine still read in UTC (made before time zones) starts in my zone, with a hint to keep UTC.
 */
function RoutineDialog({
  open,
  onClose,
  routine,
  part,
  onSaved,
  onWebhook,
}: {
  open: boolean;
  onClose: () => void;
  routine?: Routine;
  /** With `routine`: only this part of the form. */
  part?: RoutinePart;
  /** A part was saved. */
  onSaved?: () => void;
  /** It just became a webhook routine (made, or switched to one): its address is on its page, which opens. */
  onWebhook?: (routine: Routine) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const actors = useActors();
  const channels = useChannels(org.id);
  const targetLabel = useTargetLabel();
  const action = useRoutineAction(org.id);
  // The agents I may make a routine for (`createsRoutinesFor`: I set up its routines and it answers me, the server's
  // `createRoutine`, ADR 0085 addendum of 2026-11-17; the server checks again), the routine's own kept when editing.
  const agents = actors.dir.agents.filter((a) => createsRoutinesFor(a) || a.id === routine?.agentId);
  const editing = Boolean(routine);
  const shows = (p: RoutinePart) => !part || part === p;
  const myZone = actors.dir.memberById.get(me.user.id)?.timezone || browserTimezone() || "America/Sao_Paulo";
  const savedZone = zoneOf(routine);
  const wasUtc = editing && routine !== undefined && !isEventDriven(routine) && isUtc(savedZone);
  const [agentId, setAgentId] = useState(routine?.agentId ?? "");
  const [target, setTarget] = useState(targetChoice(routine?.target));
  const [prompt, setPrompt] = useState(routine?.prompt ?? "");
  const promptLimit = useTextLimit(FIELD_LIMITS.routinePrompt);
  const [name, setName] = useState(routine?.name ?? "");
  // The starting point picked, and one waiting for the person's ok to write over their words.
  const [template, setTemplate] = useState<RoutineTemplateOption>();
  const [replacing, setReplacing] = useState<RoutineTemplateOption>();
  const [kind, setKind] = useState<"schedule" | "event" | "email" | "webhook" | "connector">(
    routine?.trigger.type === "event" ||
      routine?.trigger.type === "email" ||
      routine?.trigger.type === "webhook" ||
      routine?.trigger.type === "connector"
      ? routine.trigger.type
      : "schedule",
  );
  // "Email no MillionSend" (ADR 0130): shown where the workspace connected MillionSend (or the routine uses it).
  const [connector, setConnector] = useState<ConnectorTriggerDraft>(() =>
    routine?.trigger.type === "connector"
      ? { connectionId: routine.trigger.connectionId, filter: routine.trigger.filter }
      : { connectionId: "", filter: {} },
  );
  const eventConnections = useEmailEventConnections(org.id);
  const hasMillionSend = kind === "connector" || eventConnections.length > 0;
  // "Quando chegar um email": the mailbox, folder and filters.
  const [email, setEmail] = useState<EmailTriggerDraft>(() => emailDraftOf(routine));
  const mailboxes = useMailAccounts(org.id);
  // "Quando chegar um email" shows where the organization has mailboxes (or the routine already uses one).
  const hasMail = kind === "email" || (mailboxes.data?.length ?? 0) > 0;
  // What the person typed, in any language: the server reads it (never the browser) and fills the picker.
  const [phrase, setPhrase] = useState(phraseOf(routine));
  const [event, setEvent] = useState<RoutineEvent>(
    routine?.trigger.type === "event" ? routine.trigger.event : "sentry.issue_created",
  );
  // When it posts.
  const [report, setReport] = useState<RoutineReport>(routine?.report ?? "when_new");
  const [aiMode, setAiMode] = useState<"agent" | "own">(() => (routine?.brain.own ? "own" : "agent"));
  const [draftBrain, setDraftBrain] = useState<RoutineBrainInput | null>(null);
  const chosenAgent = actors.dir.agentById.get(agentId);
  const say = useSay();
  const [touched, setTouched] = useState(false);
  // One source of truth for "when": the rule (the picker), with the phrase kept in step.
  const [rule, setRule] = useState<RecurrenceRule>(() => ruleOf(routine, wasUtc ? myZone : savedZone || myZone));
  // What the routine had, to tell whether "when" changed.
  const [savedRule] = useState(() => JSON.stringify(toApiRule(ruleOf(routine, savedZone || myZone))));
  const zone = rule.timezone;
  // My zone may arrive after the form opens (the people list loads): follow it until a zone is picked.
  const [zoneTouched, setZoneTouched] = useState(false);
  const setZone = (z: string) => {
    setZoneTouched(true);
    setRule((r) => ({ ...r, timezone: z }));
  };
  const followsMyZone = !routine || wasUtc;
  useEffect(() => {
    if (followsMyZone && !zoneTouched) setRule((r) => (r.timezone === myZone ? r : { ...r, timezone: myZone }));
  }, [myZone, followsMyZone, zoneTouched]);
  // The phrase was typed (its parse fills the picker); picking in the picker clears it.
  const [phraseTyped, setPhraseTyped] = useState(false);
  const pickRule = (next: RecurrenceRule) => {
    setRule(next);
    setPhrase("");
    setPhraseTyped(false);
  };
  const typePhrase = (text: string) => {
    setPhrase(text);
    setPhraseTyped(true);
  };
  useEffect(() => {
    if (!agentId && agents[0]) setAgentId(agents[0].id);
  }, [agentId, agents]);
  useEffect(() => {
    if (!target && channels.data?.[0]) setTarget(channels.data[0].id);
  }, [target, channels.data]);
  const typed = useDeferredValue(phrase.trim());
  const once = rule.freq === "once";
  const oneOff = kind === "schedule" && once;
  const parsed = useRuleParse(
    org.id,
    typed,
    open && kind === "schedule" && !once && phraseTyped && typed.length > 0,
    zone,
  );
  // A one-off task's phrase ("amanhã às 17h") is read as one moment (docs/adr/doug-0153-one-off-scheduled-tasks.md).
  const parsedOnce = useScheduleParse(org.id, typed, open && oneOff && phraseTyped && typed.length > 0, zone, true);
  const onceAt = parsedOnce.data?.ok && parsedOnce.data.once ? parsedOnce.data.at : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: apply each new moment once
  useEffect(() => {
    if (onceAt && phraseTyped) setRule((r) => onceRule(onceAt, r.timezone));
  }, [onceAt]);
  /** "Tarefa única" or "Rotina recorrente": the first choice of a new one. */
  const pickTaskType = (next: "once" | "recurring") => {
    if (next === (oneOff ? "once" : "recurring")) return;
    setPhrase("");
    setPhraseTyped(false);
    setKind("schedule");
    if (next === "once") {
      setTemplate(undefined);
      setReport("always");
      setRule((r) => onceRule(new Date(Date.now() + HOUR_MS).toISOString(), r.timezone));
    } else {
      setReport(routine?.report ?? "when_new");
      setRule((r) => ruleOf(routine?.trigger.type === "once" ? undefined : routine, r.timezone));
    }
  };
  // A phrase the server understood fills the picker (one source of truth: the rule).
  const parsedRule = parsed.data?.ok ? parsed.data.rule : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: apply each new parse once
  useEffect(() => {
    if (parsedRule && phraseTyped) setRule((r) => ({ ...fromApiRule(parsedRule, r.start), timezone: r.timezone }));
  }, [parsedRule]);
  const apiRule = kind === "schedule" && !once ? toApiRule(rule) : null;
  const described = useRuleDescribe(org.id, open ? apiRule : null);
  const info = described.data?.ok ? described.data : null;
  // The picker opens on demand ("Ajustar"); the sentence and next runs always show.
  const [pickerOpen, setPickerOpen] = useState(false);
  const defaultAgentId = editing ? (routine?.agentId ?? "") : (agents[0]?.id ?? "");
  const defaultTarget = editing ? targetChoice(routine?.target) : (channels.data?.[0]?.id ?? "");
  const unsaved = useEdited(open, [
    prompt,
    name,
    phrase,
    kind,
    event,
    report,
    email,
    connector,
    agentId === defaultAgentId ? "" : agentId,
    target === defaultTarget ? "" : target,
    zoneTouched ? rule : { ...rule, timezone: "" },
    aiMode,
    draftBrain,
  ]);
  const upcoming = info?.nextRuns.length
    ? info.nextRuns.slice(0, 3).map((iso) => runLabel(i18n.language, iso, rule.timezone))
    : upcomingLabels(i18n.language, rule);
  const onceRepeats = oneOff && parsedOnce.data?.ok === true && !parsedOnce.data.once;
  const phraseFailed =
    phraseTyped &&
    typed.length > 0 &&
    (oneOff ? parsedOnce.data?.ok === false || onceRepeats : parsed.data?.ok === false);
  const shownZone = zone;
  const scheduleOk =
    kind === "event" ||
    kind === "webhook" ||
    (kind === "connector"
      ? Boolean(connector.connectionId)
      : kind === "email"
        ? Boolean(email.accountId)
        : (once && !oneOff) || !phraseFailed);
  const targetValue = (): RoutineTargetInput =>
    target === TARGET_DM
      ? { type: "dm" }
      : target === TARGET_ARTIFACT
        ? { type: "artifact" }
        : { type: "channel", channelId: target };
  const emailTrigger = () => ({
    type: "email" as const,
    accountId: email.accountId,
    folder: email.folder || INBOX,
    filter: cleanFilter(email.filter),
  });
  const connectorTrigger = () => ({
    type: "connector" as const,
    connectionId: connector.connectionId,
    event: MILLIONSEND_EMAIL,
    inboxId: null,
    filter: cleanConnectorFilter(connector.filter),
  });
  const trigger = (): RoutineInput["trigger"] =>
    kind === "connector"
      ? connectorTrigger()
      : kind === "webhook"
        ? { type: "webhook" }
        : kind === "email"
          ? emailTrigger()
          : kind === "event"
            ? { type: "event", event }
            : once
              ? {
                  type: "once",
                  at: zonedInstant(rule.start, rule.times[0] ?? "09:00", rule.timezone).toISOString(),
                  timezone: rule.timezone,
                }
              : { type: "schedule", rule: toApiRule(rule) };
  /** What changed against the routine (`PATCH` sends only this). */
  const changes = (r: Routine): RoutinePatch => {
    const patch: RoutinePatch = {};
    if (name.trim() && name.trim() !== r.name) patch.name = name.trim();
    if (r.prompt !== null && prompt.trim() !== r.prompt) patch.prompt = prompt.trim();
    if (agentId !== r.agentId) patch.agentId = agentId;
    if (target !== TARGET_KEEP && target !== targetChoice(r.target)) patch.target = targetValue();
    const triggerChanged =
      kind === "connector"
        ? r.trigger.type !== "connector" ||
          JSON.stringify(connectorTrigger()) !==
            JSON.stringify({
              type: "connector",
              connectionId: r.trigger.connectionId,
              event: r.trigger.event,
              inboxId: null,
              filter: cleanConnectorFilter(r.trigger.filter),
            })
        : kind === "webhook"
          ? r.trigger.type !== "webhook"
          : kind === "email"
            ? r.trigger.type !== "email" ||
              JSON.stringify(emailTrigger()) !==
                JSON.stringify({
                  type: "email",
                  accountId: r.trigger.accountId,
                  folder: r.trigger.folder,
                  filter: cleanFilter(r.trigger.filter ?? {}),
                })
            : kind === "event"
              ? r.trigger.type !== "event" || r.trigger.event !== event
              : once
                ? r.trigger.type !== "once" ||
                  JSON.stringify(trigger()) !== JSON.stringify({ type: "once", at: r.trigger.at, timezone: savedZone })
                : r.trigger.type !== "schedule" || JSON.stringify(toApiRule(rule)) !== savedRule;
    if (triggerChanged) patch.trigger = trigger();
    if (report !== r.report) patch.report = report;
    if (aiMode === "agent" && r.brain.own) {
      patch.brain = null;
    } else if (aiMode === "own" && (!r.brain.own || draftBrain !== null)) {
      patch.brain = draftBrain ?? {};
    }
    return patch;
  };
  // A routine on someone's computer that runs hourly or more often: say how often it wakes that computer.
  const brain = actors.dir.agentById.get(agentId)?.brain;
  const selfHost = useComputerEdition(org.id) === "selfhost";
  const namesComputer = useNamesComputers(org.id);
  const busy =
    kind === "schedule" && !once && brain
      ? busyOnComputer({ kind: brain.kind, machineName: brain.computer ?? null }, runsPerDay(toApiRule(rule)), {
          selfHost,
          namesComputer,
        })
      : null;
  // Only a phrase that wasn't understood says something here; the sentence above already says what was.
  const phraseError = () => {
    if (onceRepeats && phraseTyped) return t("routines.form.onceRepeats");
    const answer = oneOff ? parsedOnce.data : parsed.data;
    if (phraseFailed && answer && !answer.ok) {
      const tt = t as unknown as (k: string, o: Record<string, unknown>) => string;
      const code = answer.code;
      return code
        ? tt(`routines.form.parseError.${code.replace(/\./g, "_")}`, { defaultValue: answer.error })
        : answer.error;
    }
    return undefined;
  };
  /** A starting point fills the form; everything in it stays the person's to change. */
  const applyTemplate = (o: RoutineTemplateOption) => {
    setTemplate(o);
    setPrompt(o.prompt);
    setName(o.label);
    setReport(o.report);
    setKind(o.template.kind);
    if (o.template.kind === "event") setEvent(o.template.event);
    if (o.template.kind === "schedule") pickRule(templateRule(o.template, rule));
  };
  const unfilled = blankLeft(prompt, template);
  const becameWebhook = (saved: Routine | undefined) => {
    if (saved?.trigger.type === "webhook") onWebhook?.(saved);
  };
  const submit = () => {
    setTouched(true);
    if ((!part && !prompt.trim()) || unfilled || overLimit(prompt, promptLimit) || !agentId || !scheduleOk) return;
    if (routine) {
      const all = changes(routine);
      // A part sends only its own fields (a prompt stored with spaces around it is not a change of "Quando").
      const patch: RoutinePatch = part
        ? Object.fromEntries(Object.entries(all).filter(([k]) => PART_FIELDS[part].includes(k as keyof RoutinePatch)))
        : all;
      if (Object.keys(patch).length === 0) {
        onClose();
        return;
      }
      action.mutate(
        { type: "update", id: routine.id, patch },
        {
          onSuccess: (saved) => {
            const next = (saved as Routine | undefined)?.nextRunAt;
            toast.show(
              next
                ? t("routines.form.saved", { next: t("routines.next", { when: nextLabel(i18n.language, next) }) })
                : t("routines.form.savedNoNext"),
            );
            onSaved?.();
            onClose();
            if (routine.trigger.type !== "webhook") becameWebhook(saved as Routine);
          },
        },
      );
      return;
    }
    action.mutate(
      {
        type: "create",
        input: {
          name: name.trim() || undefined,
          agentId,
          prompt: prompt.trim(),
          target: targetValue(),
          trigger: trigger(),
          report,
          ...(aiMode === "own" ? { brain: draftBrain ?? { model: chosenAgent?.model || "auto" } } : {}),
        },
      },
      {
        onSuccess: (created) => {
          toast.show(t("routines.form.created"));
          setTemplate(undefined);
          setPrompt("");
          setName("");
          setTouched(false);
          onClose();
          becameWebhook(created as Routine);
        },
      },
    );
  };
  const targetField = (
    <Field label={t("routines.form.target")} id="nr-target">
      <Select
        value={target || undefined}
        onValueChange={setTarget}
        options={[
          ...(routine && target === TARGET_KEEP ? [{ value: TARGET_KEEP, label: targetLabel(routine.target) }] : []),
          ...(channels.data ?? []).map((c) => ({ value: c.id, label: `#${c.name}` })),
          { value: TARGET_DM, label: t("routines.target.dm") },
          { value: TARGET_ARTIFACT, label: t("routines.target.artifact") },
        ]}
      />
    </Field>
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={
        part
          ? t(part === "when" ? "routines.panel.when" : "routines.panel.where")
          : editing
            ? t("routines.new")
            : t(oneOff ? "routines.form.newOnce" : "routines.new")
      }
      closeLabel={t("common.close")}
      unsaved={unsaved}
      width={560}
    >
      <form
        style={{ display: "contents" }}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Locked when={action.isPending}>
          <DialogBody>
            {!part && agents.length === 0 && <p className="small muted">{t("routines.form.noAgents")}</p>}
            {shows("when") &&
              (!editing || routine?.trigger.type === "schedule" || routine?.trigger.type === "once") && (
                <Field label={t("routines.form.type.label")} group>
                  <Segmented
                    label={t("routines.form.type.label")}
                    value={oneOff ? "once" : "recurring"}
                    onValueChange={pickTaskType}
                    options={[
                      { value: "once" as const, label: t("routines.form.type.once") },
                      { value: "recurring" as const, label: t("routines.form.type.recurring") },
                    ]}
                  />
                </Field>
              )}
            {!editing && !oneOff && (
              <RoutineTemplateSelect
                value={template?.value}
                onPick={(o) => (ownWords(prompt, template) ? setReplacing(o) : applyTemplate(o))}
              />
            )}
            {!part ? (
              <div className="grid-fields">
                <Field label={t("routines.form.agent")} id="nr-agent">
                  <Select
                    value={agentId || undefined}
                    onValueChange={(nextAgentId) => {
                      setAgentId(nextAgentId);
                      setDraftBrain((prev) => (prev?.brain?.brain && prev.brain.brain !== "model" ? null : prev));
                    }}
                    options={agents.map((a) => ({
                      value: a.id,
                      label: a.name,
                      description: a.role || undefined,
                      leading: actors.avatar({ type: "agent", id: a.id }, "sm"),
                    }))}
                  />
                </Field>
                {targetField}
              </div>
            ) : (
              part === "where" && targetField
            )}
            {!part && (
              <>
                <Field
                  label={t("routines.form.what")}
                  id="nr-what"
                  error={
                    !touched
                      ? undefined
                      : !prompt.trim()
                        ? t("routines.form.required")
                        : unfilled
                          ? t("routines.presets.fillBlank")
                          : undefined
                  }
                >
                  <Textarea
                    rows={3}
                    value={prompt}
                    limit={promptLimit}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder={t("routines.form.whatPlaceholder")}
                  />
                </Field>
                <Field label={t("routines.form.name")} id="nr-name">
                  <Input value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
              </>
            )}
            {shows("when") && (
              <>
                {!oneOff && (
                  <Field label={t("routines.form.when")} group>
                    <Segmented
                      label={t("routines.form.when")}
                      value={kind}
                      onValueChange={setKind}
                      options={[
                        { value: "schedule" as const, label: t("routines.form.kind.schedule") },
                        { value: "event" as const, label: t("routines.form.kind.event") },
                        ...(hasMail ? [{ value: "email" as const, label: t("routines.form.kind.email") }] : []),
                        ...(hasMillionSend
                          ? [{ value: "connector" as const, label: t("routines.form.kind.connector") }]
                          : []),
                        { value: "webhook" as const, label: t("routines.form.kind.webhook") },
                      ]}
                    />
                  </Field>
                )}
                {kind === "email" && <EmailTriggerFields value={email} onChange={setEmail} agentId={agentId} />}
                {kind === "connector" && (
                  <ConnectorTriggerFields value={connector} onChange={setConnector} agentId={agentId} />
                )}
                {kind === "webhook" &&
                  (routine?.trigger.type === "webhook" ? (
                    <WebhookPanel routine={routine} runs={routine.recentRuns} />
                  ) : (
                    <p className="routine-note small ac-iconline">
                      <Icon name="link" size={14} />
                      <HintLine
                        name={t("common.about", { label: t("routines.webhook.address") })}
                        hint={t("routines.webhook.newNote")}
                      >
                        {t("routines.webhook.newShort")}
                      </HintLine>
                    </p>
                  ))}
                {kind === "schedule" && (
                  <div className="routine-when">
                    <div className="routine-when__head">
                      <span className="routine-when__sentence" aria-live="polite">
                        {ruleSentence(t, i18n.language, rule, new Date(), false)}
                      </span>
                      <Button
                        type="button"
                        variant="link"
                        aria-expanded={pickerOpen}
                        onClick={() => setPickerOpen((o) => !o)}
                      >
                        {t("routines.form.adjust")}
                      </Button>
                    </div>
                    {!pickerOpen && upcoming.length > 0 && (
                      <div className="ac-recur__upcoming">
                        <span className="ac-recur__label">{t("routines.form.next")}</span>
                        <ol>
                          {upcoming.map((label) => (
                            <li key={label} className="tabular">
                              {label}
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                    {pickerOpen && (
                      <RecurrencePicker
                        value={rule}
                        onChange={pickRule}
                        labels={recurrenceLabels(t, i18n.language, rule)}
                        locale={i18n.language}
                        upcoming={upcoming}
                        hideTimezone
                      />
                    )}
                  </div>
                )}
                {kind === "schedule" && (
                  <>
                    {(!once || oneOff) && (
                      <Field
                        label={t(oneOff ? "routines.form.onceWhen" : "routines.form.frequency")}
                        id="nr-when"
                        error={phraseError()}
                      >
                        <Input
                          value={phrase}
                          onChange={(e) => typePhrase(e.target.value)}
                          placeholder={t(oneOff ? "routines.form.oncePlaceholder" : "recurrence.phrasePlaceholder")}
                        />
                      </Field>
                    )}
                    <Field label={t("routines.form.timezone")} id="nr-zone">
                      <ZoneSelect value={zone} onChange={setZone} />
                    </Field>
                  </>
                )}
                {kind === "schedule" && wasUtc && !isUtc(shownZone) && (
                  <p className="routine-utc-hint small ac-iconline">
                    <Icon name="waiting" size={14} />
                    <span>{t("routines.form.utcHint", { zone: timezoneName(shownZone, i18n.language) })}</span>
                    <button type="button" className="ac-link" onClick={() => setZone("UTC")}>
                      {t("routines.form.keepUtc")}
                    </button>
                  </p>
                )}
                {kind !== "event" ? null : (
                  <Field
                    label={t("routines.form.event")}
                    id="nr-event"
                    hint={{
                      name: t("common.about", { label: t("routines.form.event") }),
                      text: t("routines.form.eventHelp", { org: org.name }),
                    }}
                  >
                    <Select
                      value={event}
                      onValueChange={(v) => setEvent(v as RoutineEvent)}
                      options={ROUTINE_EVENTS.map((e) => ({ value: e, label: t(`routines.event.${e}`) }))}
                    />
                  </Field>
                )}
                {kind === "event" && eventWebhook(event) && (
                  <EventWebhookSetup provider={eventWebhook(event) ?? "github"} />
                )}
                {kind === "event" &&
                  event === "mcp.event" &&
                  (routine?.trigger.type === "event" && routine.trigger.event === "mcp.event" ? (
                    <McpEventPanel routine={routine} />
                  ) : (
                    <p className="small muted">{t("routines.mcpEvents.afterSave")}</p>
                  ))}
                {busy && (
                  <p className="routine-note small ac-iconline" role="status">
                    <Icon name="computer" size={14} />
                    <span>{say(busy)}</span>
                  </p>
                )}
              </>
            )}
            {!part && (
              <>
                {!oneOff && (
                  <Field
                    label={t("routines.form.report")}
                    group
                    hint={{
                      name: t("common.about", { label: t("routines.form.report") }),
                      text: t("routines.report.hint"),
                    }}
                  >
                    <Segmented
                      label={t("routines.form.report")}
                      value={report}
                      onValueChange={setReport}
                      options={(["always", "when_new"] as const).map((v) => ({
                        value: v,
                        label: t(`routines.report.${v}`),
                      }))}
                    />
                  </Field>
                )}
                {chosenAgent && (
                  <Field label={t("routines.ai.label")} group>
                    <Segmented
                      label={t("routines.ai.label")}
                      value={aiMode}
                      onValueChange={(v) => {
                        setAiMode(v);
                        if (v === "agent") setDraftBrain(null);
                      }}
                      options={[
                        { value: "agent" as const, label: t("routines.ai.agent") },
                        { value: "own" as const, label: t("routines.ai.own") },
                      ]}
                    />
                    {aiMode === "own" && (
                      <DialogRoutineAiPicker
                        agent={chosenAgent}
                        routine={routine?.agentId === chosenAgent.id ? routine : undefined}
                        draft={draftBrain}
                        onChange={setDraftBrain}
                      />
                    )}
                  </Field>
                )}
                <div className="ac-field">
                  <HintLine
                    name={t("common.about", { label: t("routines.panel.ownActions") })}
                    hint={t(routine?.ownActions?.length ? "routines.ownActions.hint" : "routines.ownActions.none")}
                  >
                    <span className="ac-field__label">{t("routines.panel.ownActions")}</span>
                  </HintLine>
                  <OwnActions routine={routine} labelled />
                </div>
                <RoutineReachWarnings
                  prompt={prompt}
                  agentId={agentId || null}
                  creatorUserId={routine?.createdByUserId}
                />
              </>
            )}
            {(!agentId || !scheduleOk) && !overLimit(prompt, promptLimit) && (
              <p className="ac-field__error" role="alert">
                {!agentId
                  ? agents.length > 0
                    ? t("routines.form.required")
                    : t("routines.form.noAgents")
                  : (phraseError() ?? t("routines.form.required"))}
              </p>
            )}
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {t("routines.form.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!agentId || !scheduleOk || overLimit(prompt, promptLimit)}
            loading={action.isPending}
          >
            {editing ? t("routines.form.save") : t("routines.form.create")}
          </Button>
        </DialogFooter>
      </form>
      <Dialog
        open={replacing !== undefined}
        onOpenChange={(o) => !o && setReplacing(undefined)}
        title={t("routines.presets.replaceTitle")}
        closeLabel={t("common.close")}
        width={440}
      >
        <DialogFooter>
          <Button onClick={() => setReplacing(undefined)}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            onClick={() => {
              if (replacing) applyTemplate(replacing);
              setReplacing(undefined);
            }}
          >
            {t("routines.presets.replaceConfirm")}
          </Button>
        </DialogFooter>
      </Dialog>
    </Dialog>
  );
}

/**
 * Model / AI selector inside `RoutineDialog` when "Escolher IA para esta rotina" is active: reuses `BrainTarget` and
 * `ModelPickerButton` while keeping changes in the dialog's draft until `Criar` / `Salvar` is pressed.
 */
function DialogRoutineAiPicker({
  agent,
  routine,
  draft,
  onChange,
}: {
  agent: Agent;
  routine: Routine | undefined;
  draft: RoutineBrainInput | null;
  onChange: (next: RoutineBrainInput) => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const actors = useActors();
  const models = useModels();
  const credentials = useCredentials(org.id, can(org, "manage_credentials"));
  const canReadAgentBrain = agent.ownerUserId === me.user.id || managesAgent(agent);
  const routineBrain = useRoutineBrain(org.id, routine?.id ?? null, Boolean(routine));
  const agentBrain = useAgentBrain(org.id, agent.id, !routine && canReadAgentBrain);

  const agentKind = agent.brain?.kind ?? "model";
  const fallbackView: AgentBrain = {
    agentId: agent.id,
    brain: agentKind,
    model: agentKind === "model" ? null : (agent.brain?.model ?? null),
    effectiveModel: agentKind === "model" ? null : (agent.brain?.model ?? null),
    computer: null,
    options: [
      { kind: "model", available: true, models: [], defaultModel: null },
      ...(agentKind !== "model" ? [{ kind: agentKind, available: true, models: [], defaultModel: null }] : []),
    ],
    machines: [],
    canEdit: true,
    account: null,
    accountPinned: false,
    effort: null,
    speed: "standard",
    contextTokens: null,
    accounts: [],
    canManageAccounts: false,
    accountsSupported: false,
    onlyOwner: true,
    canUsePlans: false,
    canUseOthersPlans: false,
    ownSignIn: false,
    ownUsage: {},
    autonomy: "always",
    keys: (credentials.data ?? []).map((k) => ({ id: k.id, provider: k.provider })),
  };

  const base = routineBrain.data ?? agentBrain.data ?? fallbackView;
  const baseApiModel = routineBrain.data?.apiModel ?? agent.model;
  const pickedBrain = draft?.brain;
  const effectiveKind = pickedBrain?.brain ?? (draft?.model !== undefined ? "model" : base.brain);
  const effectiveApiModel = draft?.model ?? baseApiModel;
  const effectivePlanModel =
    effectiveKind === "model"
      ? null
      : pickedBrain?.model !== undefined
        ? pickedBrain.model
        : effectiveKind === base.brain
          ? base.model
          : null;
  const effectiveAccount =
    effectiveKind === "model"
      ? null
      : pickedBrain?.account !== undefined
        ? pickedBrain.account
        : effectiveKind === base.brain
          ? base.account
          : null;
  const effectiveEffort =
    pickedBrain?.effort !== undefined ? pickedBrain.effort : effectiveKind === base.brain ? base.effort : null;

  const view: AgentBrain = {
    ...base,
    brain: effectiveKind,
    model: effectivePlanModel,
    effectiveModel: effectiveKind === "model" ? null : (effectivePlanModel ?? base.effectiveModel),
    account: effectiveAccount,
    effort: effectiveEffort,
  };

  const owner = agent.ownerUserId ? actors.dir.memberById.get(agent.ownerUserId) : undefined;
  const allModels = models.data?.models ?? [];
  const line =
    effectiveKind === "model"
      ? { kind: "model" as const, model: null }
      : { kind: effectiveKind, model: effectivePlanModel };
  const target: BrainTarget = {
    view,
    apiModel: effectiveApiModel,
    thinks: agentThinks(
      t,
      { id: agent.id, brain: line, model: effectiveApiModel },
      { owner: owner?.name.split(" ")[0], agents: actors.dir.agents, models: allModels },
    ),
    apply: async (pick, model) => {
      onChange({
        brain: {
          brain: pick?.brain ?? (model !== undefined ? "model" : effectiveKind),
          model: pick?.model !== undefined ? pick.model : effectivePlanModel,
          account: pick?.account !== undefined ? pick.account : effectiveAccount,
          effort: pick?.effort !== undefined ? pick.effort : effectiveEffort,
        },
        ...(model !== undefined ? { model } : draft?.model !== undefined && !pick?.brain ? { model: draft.model } : {}),
      });
    },
    saved: (model) => t("routines.ai.saved", { model }),
  };

  return (
    <div style={{ marginTop: 8 }}>
      <ModelPickerButton agent={agent} size="row" target={target} />
    </div>
  );
}

/** What a routine does in connected apps without asking (the job its creator set it up for), or that it asks for each. */
function OwnActions({
  routine,
  labelled = false,
}: {
  routine: Routine | undefined;
  /** Under a field's label, which carries the ⓘ: the short line is words alone, never a control in the field's place. */
  labelled?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const action = useRoutineAction(org.id);
  const all = routine?.ownActions ?? [];
  const own = splitOwnActions(all).apps;
  const about = t("common.about", { label: t("routines.panel.ownActions") });
  const line = (short: string, hint: string) => (
    <p className="small muted">
      {labelled ? (
        short
      ) : (
        <HintLine name={about} hint={hint}>
          {short}
        </HintLine>
      )}
    </p>
  );
  if (own.length === 0) return line(t("routines.ownActions.noneShort"), t("routines.ownActions.none"));
  return (
    <>
      <ul className="routine-own" aria-label={t("routines.panel.ownActions")}>
        {own.map((name) => (
          <li key={name} title={name}>
            {ownActionName(t, name)}
            {routine?.canManage && (
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon="close"
                aria-label={t("routines.ownActions.remove", { action: ownActionName(t, name) })}
                disabled={action.isPending}
                onClick={() =>
                  action.mutate({
                    type: "update",
                    id: routine.id,
                    patch: { ownActions: all.filter((a) => a !== name) },
                  })
                }
              />
            )}
          </li>
        ))}
      </ul>
      {line(t("routines.ownActions.hintShort"), t("routines.ownActions.hint"))}
    </>
  );
}

/** "Chaves do Vault que usa": the keys its commands use without asking, each taken out with its ×. */
function VaultKeys({ routine }: { routine: Routine }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const action = useRoutineAction(org.id);
  const all = routine.ownActions ?? [];
  const keys = splitOwnActions(all).keys;
  if (keys.length === 0) return null;
  return (
    <DetailsSection title={t("routines.vaultKeys.title")}>
      <ul className="routine-own" aria-label={t("routines.vaultKeys.title")}>
        {keys.map((key) => (
          <li key={key}>
            <code>{key}</code>
            {routine.canManage && (
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                icon="close"
                aria-label={t("routines.vaultKeys.remove", { key })}
                disabled={action.isPending}
                onClick={() =>
                  action.mutate({
                    type: "update",
                    id: routine.id,
                    patch: { ownActions: all.filter((a) => routineVaultKey(a) !== key) },
                  })
                }
              />
            )}
          </li>
        ))}
      </ul>
      <p className="small muted">{t("routines.vaultKeys.hint")}</p>
    </DetailsSection>
  );
}

const HOUR_MS = 60 * 60 * 1000;

/** A one-off routine's moment as a rule ("Uma vez", that day and time in its zone). */
function onceRule(at: string, timezone: string): RecurrenceRule {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return {
    freq: "once",
    interval: 1,
    times: [`${get("hour")}:${get("minute")}`],
    timezone,
    start: `${get("year")}-${get("month")}-${get("day")}`,
  };
}

/** A next run ("seg, 20 out · 09:00") in the rule's zone. */
function runLabel(locale: string, iso: string, timeZone: string) {
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone })
    .format(d)
    .replace(/\./g, "")
    .replace(/ de /g, " ");
  const time = new Intl.DateTimeFormat(locale, {
    hour: clockHour(locale),
    minute: "2-digit",
    timeZone,
  }).format(d);
  return `${date} · ${time}`;
}
