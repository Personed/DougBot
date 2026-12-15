import type { Agent, Approval } from "@talos/client";
import { sendHelpers, useApprovals, useApprovalsDeciding, useChannels, usePostMessage, useRun } from "@talos/client";
import {
  approvalCards,
  approvalLines,
  approvalRuns,
  approveAlwaysAlso,
  approveAlwaysOn,
  byAsked,
  type LinePlace,
  RUNNING_FOR_MS,
  runKeys,
} from "@talos/client/lib/approval-card";
import { aheadPhase, approveAlwaysOffered } from "@talos/client/lib/approval-kind";
import { approvalLead, approvalLeadRest } from "@talos/client/lib/approval-lead";
import { approvalOriginShort } from "@talos/client/lib/approval-origin";
import {
  type ApprovalEffect,
  type ApprovalUndo,
  approvalEffects,
  approvalTarget,
  approvalText,
  stepsAround,
} from "@talos/client/lib/approval-review";
import {
  aheadEndLine,
  approvalDoing,
  approvalGroupWaitsFor,
  approvalReason,
  approvalWaitsFor,
  requesterDecidesLine,
} from "@talos/client/lib/approval-words";
import { failureCause } from "@talos/client/lib/failure-cause";
import {
  daysBetween,
  formatTime,
  joinNames,
  lowerFirst,
  nextLabel,
  relativeTime,
  whenAt,
} from "@talos/client/lib/format";
import { agentGrammar } from "@talos/client/lib/grammar";
import { simpleScreens } from "@talos/client/lib/simple-mode";
import { formatDuration, type ToolItem, toolItemsSaved, toolPhrase, workFromSteps } from "@talos/client/lib/work";
import {
  Button,
  Card,
  CardHeader,
  Chip,
  cx,
  DetailsDialog,
  EmptyState,
  type Fact,
  FactStrip,
  GroupHeading,
  Icon,
  type IconName,
  Kbd,
  Locked,
  PageHeader,
  SearchInput,
  Segmented,
  StepTrack,
  type StepTrackStep,
  Toolbar,
  WorkSweep,
} from "@talos/ui";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { AgentAvatar, AgentWho } from "@/components/AgentAvatar";
import { ApprovalDraftBlock } from "@/components/ApprovalDraft";
import {
  AheadLine,
  ApproveAlways,
  approvalCode,
  approvalRisk,
  approvalTitle,
  CancelAhead,
  decisionLabel,
} from "@/components/ApprovalItem";
import { WhenAsksLink } from "@/components/ApprovalsLevelDialog";
import { ApprovalsTabs } from "@/components/ApprovalsTabs";
import { EmailLetter } from "@/components/EmailLetter";
import { HelpLink } from "@/components/HelpLink";
import { ErrorState, LoadingCards } from "@/components/Loading";
import {
  MissionCommandsPending,
  MissionsWaitingList,
  missionsWaiting,
  pendingCommandCount,
  useMissionsWaitingYou,
} from "@/components/missions/MissionWaiting";
import { useOrg } from "@/components/org-context";
import { colorOf } from "@/components/Sky";
import { TaskStepsBlock, useCallLogo } from "@/components/ToolCalls";
import { useDirectory } from "@/hooks/useDirectory";
import { useReveal } from "@/hooks/useReveal";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { TYPED_VALUES } from "@/i18n";
import { inlineWords, Markdown } from "@/lib/markdown";
import { useOpenParam } from "@/lib/open-param";
import { useToast } from "@/lib/toast";
import "./approvals.css";

import {
  type ApprovalVia,
  ApproveAll,
  ApproveButton,
  approveAllPartial,
  ConnectorLine,
  ConnectorMark,
  ExactAction,
  HoldToApprove,
  RefuseBox,
  useApprovalVia,
  useApprovalVias,
  ViaGlyph,
} from "./approvals-helpers";

export {
  type ApprovalVia,
  ApproveAll,
  ApproveButton,
  approveAllPartial,
  ConnectorLine,
  ConnectorMark,
  ExactAction,
  HoldToApprove,
  RefuseBox,
  useApprovalVia,
  useApprovalVias,
};

import { APPROVAL_FILTERS, type ApprovalFilter, type ApprovalsSearchState } from "./approvals-search";

export { APPROVAL_FILTERS, type ApprovalFilter, type ApprovalsSearchState };

type Filter = ApprovalFilter;
const FILTERS = APPROVAL_FILTERS;

/**
 * Where an approval goes on this screen. `queued`: approved, its turn not come yet (a request the agent asked before
 * it on its card still waits or runs); `notRun`: approved, but one asked before it was refused or expired after that.
 */
export type ApprovalPhase =
  | "waiting"
  | "queued"
  | "running"
  | "scheduled"
  | "done"
  | "failed"
  | "notRun"
  | "refused"
  | "expired"
  | "canceled";

/** `place`: where it stands on its card (`approvalLine`); without it, an approved one runs from its decision. */
export function approvalPhase(a: Approval, now = Date.now(), place?: LinePlace): ApprovalPhase {
  if (a.status === "pending") return "waiting";
  if (a.status === "approved") {
    if (a.result?.notRunAfter) return "notRun";
    if (a.result) return a.result.ok ? "done" : "failed";
    if (a.executedAt) return "done";
    // Approved ahead: it waits for its time, when its routine's run does it.
    if (aheadPhase(a) === "scheduled") return "scheduled";
    if (place?.waitsOn) return "queued";
    const since = place?.freeSince ?? a.decidedAt;
    return now - (since ? new Date(since).getTime() : 0) < RUNNING_FOR_MS ? "running" : "done";
  }
  return a.status;
}

/** Each request's place on its card (`approvalLine`), for the rows and the review under them. */
const LinesContext = createContext<ReadonlyMap<string, LinePlace>>(new Map());
const useLinePlace = (a: Approval) => useContext(LinesContext).get(a.id);
/** A request with its place on its card ("Criar issue (1 de 2)"): two requests of one kind tell apart by it. */
const titleOnCard = (t: TFunction, b: Approval, place: Pick<LinePlace, "position" | "count"> | undefined) =>
  place && place.count > 1
    ? `${approvalTitle(t, b)} (${t("approvals.position", { n: place.position, total: place.count })})`
    : approvalTitle(t, b);
const usePhase = (a: Approval) => approvalPhase(a, Date.now(), useLinePlace(a));

const bucketOf = (p: ApprovalPhase): Exclude<Filter, "all"> =>
  p === "waiting"
    ? "pending"
    : p === "queued" || p === "running" || p === "done" || p === "failed" || p === "scheduled" || p === "notRun"
      ? "approved"
      : p === "refused"
        ? "refused"
        : "expired";

/** In the order the agents asked (each card's requests together at its first, `approvalCards`). */
export function sortOpen(list: Approval[]) {
  return [...list].sort(byAsked);
}

/**
 * The request's title: what the action will do in the agent's own words (`approvalLead`), where it said so; else
 * the tool's title.
 */
const shownTitle = (t: TFunction, a: Approval) => approvalLead(a)?.title ?? approvalTitle(t, a);

const decidedAt = (a: Approval) => a.decidedAt ?? (a.status === "expired" ? a.expiresAt : a.createdAt);

/** The top-level scalar values of the action (what the card shows; the details show them all). */
function scalars(params: Record<string, unknown>) {
  return Object.entries(params ?? {}).filter(
    (e): e is [string, string | number | boolean] =>
      typeof e[1] === "string" || typeof e[1] === "number" || typeof e[1] === "boolean",
  );
}

/** A GitHub PR the action points at, when its values say so. */
export function prLink(a: Approval) {
  if (a.connector !== "github") return null;
  const p = a.params ?? {};
  const pr = p.pullNumber ?? p.pull_number ?? p.pr ?? p.number;
  const owner = typeof p.owner === "string" ? p.owner : null;
  const repo = typeof p.repo === "string" ? p.repo : null;
  if (!repo || (typeof pr !== "number" && typeof pr !== "string")) return null;
  const full = owner && !repo.includes("/") ? `${owner}/${repo}` : repo;
  return /^[\w.-]+\/[\w.-]+$/.test(full) && /^\d+$/.test(String(pr)) ? `https://github.com/${full}/pull/${pr}` : null;
}

/**
 * Aprovações: who waits on you, each request with its
 * exact action, then the history. Under the requests, the missions' command
 * cards and the decisions and reviews waiting on you in missions (ADR 0029).
 * The requests are a list; the open one (`?open=<id>`, else the first) reads beside it (`ReviewHead`, `ReviewBody`,
 * `DecisionBar`), the same review the details dialog shows on other pages.
 */
export function ApprovalsPage({
  urlSearch,
  onSearchChange,
}: {
  urlSearch?: ApprovalsSearchState;
  onSearchChange?: (patch: Partial<ApprovalsSearchState>) => void;
} = {}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const approvals = useApprovals(org.id);
  const dir = useDirectory(org.id);
  const channels = useChannels(org.id);
  const [filter, setFilterState] = useState<Filter>(urlSearch?.filter ?? "pending");
  const [q, setQState] = useState(urlSearch?.q ?? "");
  const setFilter = (next: Filter) => {
    setFilterState(next);
    onSearchChange?.({ filter: next });
  };
  const setQ = (next: string) => {
    setQState(next);
    onSearchChange?.({ q: next });
  };
  const [openId, setOpenId] = useOpenParam();
  const [refusing, setRefusing] = useState<string | null>(null);
  const [refuseDrafts, setRefuseDrafts] = useState<Record<string, string>>({});
  // Unfolded runs, by card and `runKeys`: here, not in the run's card, which remounts when its card regroups.
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(new Set());
  const all = useMemo(() => approvals.data ?? [], [approvals.data]);
  const lines = useMemo(() => approvalLines(all), [all]);
  const phaseOf = (a: Approval) => approvalPhase(a, Date.now(), lines.get(a.id));
  const channelName = (id: string) => channels.data?.find((c) => c.id === id)?.name ?? "";
  const query = q.trim().toLowerCase();
  const look = useRightHandLook();
  const matches = (a: Approval) =>
    !query ||
    [
      approvalTitle(t, a),
      dir.agentById.get(a.agentId)?.name ?? "",
      channelName(a.channelId),
      ...scalars(a.params).map(([, v]) => String(v)),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query);
  const open = sortOpen(all.filter((a) => bucketOf(phaseOf(a)) === "pending"));
  const decided = all
    .filter((a) => bucketOf(phaseOf(a)) !== "pending")
    .sort((a, b) => decidedAt(b).localeCompare(decidedAt(a)));
  const waiting = open.filter((a) => a.status === "pending");
  const mine = waiting.filter((a) => a.canDecide);
  const shownOpen = filter === "pending" || filter === "all" ? open.filter(matches) : [];
  const shownDecided = decided.filter((a) => matches(a) && (filter === "all" || bucketOf(phaseOf(a)) === filter));
  // The rows in the order shown (each card's requests together): what J/K walk, and the first opens beside the list.
  const shownCards = approvalCards(shownOpen);
  const order = [...shownCards.flat(), ...shownDecided].map((a) => a.id);
  // A link to a request already decided (a notice, a routine's run) opens it: its filter isn't the waiting one, so the
  // list moves to "all" once for that link. One decided while open here is not a link: it leaves the list.
  const linked = useRef<string | null>(null);
  useEffect(() => {
    if (!openId || linked.current === openId || !approvals.data) return;
    linked.current = openId;
    const target = approvals.data.find((a) => a.id === openId);
    // Its phase read here, not from the render's `phaseOf`: that one is made anew each render and would re-run this.
    if (target && filter !== "all" && bucketOf(approvalPhase(target, Date.now(), lines.get(target.id))) !== filter) {
      setFilterState("all");
      onSearchChange?.({ filter: "all" });
    }
  }, [openId, approvals.data, filter, lines, onSearchChange]);
  const selectedId = openId && order.includes(openId) ? openId : (order[0] ?? null);
  const selected = all.find((a) => a.id === selectedId) ?? null;
  const cardOf = new Map(shownCards.flatMap((items) => items.map((a) => [a.id, items] as const)));
  // A newly opened request starts at its top, not where the last one was scrolled to: in its own column on a wide
  // window, in the page under the list on a narrow one (whether scrolled above or sitting below the fold).
  useEffect(() => {
    if (!selectedId) return;
    const pane = document.querySelector<HTMLElement>(".ap-review");
    if (!pane) return;
    pane.scrollTop = 0;
    const rect = pane.getBoundingClientRect();
    if (rect.top < 0 || rect.top > window.innerHeight * 0.7) pane.scrollIntoView?.({ block: "start" });
  }, [selectedId]);
  const selectedCard = selected ? cardOf.get(selected.id) : undefined;
  const select = (id: string) => {
    if (id !== selectedId) setRefusing(null);
    setOpenId(id);
  };
  // Decided while open: the next request waiting on you, in the order shown, opens in its place.
  const decidedHere = useRef<{ id: string; status: Approval["status"] } | null>(null);
  const nextUp = (() => {
    const at = selectedId ? order.indexOf(selectedId) : -1;
    const ids = [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))];
    return ids.find((id) => mine.some((a) => a.id === id));
  })();
  useEffect(() => {
    const before = decidedHere.current;
    decidedHere.current = selected ? { id: selected.id, status: selected.status } : null;
    if (!selected || before?.id !== selected.id || before.status !== "pending" || selected.status === "pending") return;
    if (nextUp) {
      setRefusing(null);
      setOpenId(nextUp);
    }
  }, [selected, nextUp, setOpenId]);
  // Missions you own or decide in: the executor's commands and what waits on you (decisions, reviews).
  const { missions } = useMissionsWaitingYou();
  const commands = pendingCommandCount(missions);
  const missionWaiting = missionsWaiting(missions).length > 0;
  const missionsBelow = filter === "pending" && (commands > 0 || missionWaiting);
  const waitingYou = mine.length + commands;

  // J/K (and ↑/↓ inside the list) walk the requests, A approves the open one (high risk: focuses the hold), R
  // refuses it, / searches, Escape backs out of refusing. A dialog over the page keeps its own keys.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest("input, textarea, [contenteditable], [role=menu], [role=listbox], [role=dialog]")) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      const inList = Boolean(el?.closest(".ap-list"));
      const down = key === "j" || (inList && e.key === "ArrowDown");
      const up = key === "k" || (inList && e.key === "ArrowUp");
      const step = down ? 1 : up ? -1 : 0;
      if (e.key === "Escape") {
        if (refusing) setRefusing(null);
      } else if (e.key === "/") {
        e.preventDefault();
        document.querySelector<HTMLInputElement>(".ap-tools__search input")?.focus();
      } else if (step !== 0) {
        e.preventDefault();
        const i = selectedId ? order.indexOf(selectedId) : -1;
        const next = order[Math.max(0, Math.min(order.length - 1, i + step))];
        if (next && next !== selectedId) {
          setRefusing(null);
          setOpenId(next);
          document.querySelector<HTMLElement>(`.ap-li[data-id="${next}"]`)?.focus();
        }
      } else if ((key === "a" || key === "r") && selected) {
        if (selected.status !== "pending" || !selected.canDecide) return;
        e.preventDefault();
        if (key === "r") setRefusing(selected.id);
        else document.querySelector<HTMLElement>(`[data-approve="${selected.id}"]`)?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order, selected, selectedId, refusing, setOpenId]);

  const countOf = (f: Filter) =>
    f === "all" ? all.length : all.filter((a) => bucketOf(phaseOf(a)) === f).length + (f === "pending" ? commands : 0);
  const waiters = [...new Set(mine.map((a) => a.agentId))];

  return (
    <LinesContext.Provider value={lines}>
      <div className="page page--list ap">
        <div className="ap__main">
          <PageHeader
            title={t("approvals.title")}
            meta={waitingYou > 0 ? t("approvals.summary", { count: waitingYou }) : t("approvals.nothing")}
          />
          <ApprovalsTabs value="requests" />
          <Toolbar
            label={t("approvals.filters")}
            search={
              <SearchInput
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={t("approvals.search")}
                aria-label={t("approvals.search")}
                className="ap-tools__search"
              />
            }
          >
            <Segmented
              label={t("approvals.filters")}
              value={filter}
              onValueChange={setFilter}
              options={FILTERS.map((f) => ({ value: f, label: t(`approvals.filter.${f}`), count: countOf(f) }))}
            />
          </Toolbar>

          {filter === "pending" && waiters.length > 1 && (
            <div className="ap-waiters">
              <span className="ap-waiters__faces">
                {waiters.map((id) => (
                  <AgentAvatar
                    key={id}
                    agentId={id}
                    name={dir.agentById.get(id)?.name ?? ""}
                    size="sm"
                    state="waiting"
                  />
                ))}
              </span>
              <span className="ap-waiters__text">
                <Trans
                  i18nKey="approvals.waiters"
                  count={waiters.length}
                  values={{
                    names: joinNames(
                      waiters.map((id) => dir.agentById.get(id)?.name ?? ""),
                      t,
                    ),
                  }}
                  components={{ b: <b /> }}
                  {...TYPED_VALUES}
                />
              </span>
            </div>
          )}

          {approvals.isLoading && <LoadingCards count={2} />}
          {approvals.isError && !approvals.data && (
            <ErrorState error={approvals.error} onRetry={() => void approvals.refetch()} />
          )}
          {approvals.isSuccess &&
            filter === "pending" &&
            shownOpen.length === 0 &&
            !query &&
            commands === 0 &&
            !missionWaiting &&
            shownDecided.length === 0 && (
              <EmptyState size="page" agent={look} mood="deal" title={t("approvals.emptyTitle")}>
                <HelpLink slug="approvals">{t("approvals.how")}</HelpLink>
              </EmptyState>
            )}
          {approvals.isSuccess && query && shownOpen.length === 0 && shownDecided.length === 0 && (
            <EmptyState size="panel" actions={<Button onClick={() => setQ("")}>{t("filters.clearSearch")}</Button>}>
              {t("approvals.noResults")}
            </EmptyState>
          )}

          {(shownOpen.length > 0 || shownDecided.length > 0) && (
            // A split ends its page (over-pages.css): with the missions listed under it, the page scrolls as one.
            <div className={cx("ap-split", !missionsBelow && "page-split")}>
              <nav
                className="ap-list"
                data-scroll-restoration-id="approvals-list"
                aria-label={t("approvals.review.list")}
              >
                {shownOpen.length > 0 &&
                  shownCards.map((items) => {
                    const always = approveAlwaysOn(items);
                    const row = (a: Approval) => (
                      <ReqRow key={a.id} approval={a} selected={selectedId === a.id} onOpen={() => select(a.id)} />
                    );
                    // Waiting requests of one kind in a row: one row that unfolds into them.
                    // Keyed by `runKeys`: an unfolded run stays open while its requests are decided one by one.
                    const runs = approvalRuns(items);
                    const keys = runKeys(runs).map((key) => `${items[0]?.messageId ?? ""}:${key}`);
                    const rows = runs.map((run, i) =>
                      run.length > 1 && run[0] ? (
                        <RunRow
                          key={keys[i]}
                          open={openRuns.has(keys[i] ?? "")}
                          onToggle={() =>
                            setOpenRuns((o) => {
                              const next = new Set(o);
                              if (!next.delete(keys[i] ?? "")) next.add(keys[i] ?? "");
                              return next;
                            })
                          }
                          run={run}
                          items={items}
                          always={always}
                          agent={dir.agentById.get(run[0].agentId)}
                        >
                          {run.map(row)}
                        </RunRow>
                      ) : (
                        run[0] && row(run[0])
                      ),
                    );
                    const first = items[0];
                    if (!first || runs.length < 2) return rows;
                    // Requests sharing one card in the conversation: together, with "Aprovar tudo".
                    const agent = dir.agentById.get(first.agentId);
                    const partial = approveAllPartial(
                      t,
                      items,
                      approvalGroupWaitsFor(
                        items,
                        dir.memberById.get(first.ownerUserId ?? agent?.ownerUserId ?? "")?.name,
                      ),
                    );
                    return (
                      <section key={first.messageId ?? first.id} className="ap-group" aria-label={agent?.name}>
                        <div className="ap-group__head">
                          <span className="ap-group__who">
                            <Trans
                              i18nKey="approvals.groupHead"
                              count={items.length}
                              values={{ name: agent?.name ?? t("channel.unknownAgent") }}
                              components={{
                                b: <AgentWho agentId={first.agentId} name={agent?.name ?? t("channel.unknownAgent")} />,
                              }}
                              {...TYPED_VALUES}
                            />
                          </span>
                          <span className="ap-group__acts">
                            <ApproveAll items={items} />
                          </span>
                        </div>
                        {partial && <p className="ap-group__note">{partial}</p>}
                        {rows}
                      </section>
                    );
                  })}
                {filter === "pending"
                  ? shownDecided.length > 0 && (
                      <section className="ap-list__section">
                        <GroupHeading
                          title={t("approvals.recent")}
                          aside={
                            <button type="button" className="ac-link ac-link--muted" onClick={() => setFilter("all")}>
                              {t("approvals.seeHistory")}
                            </button>
                          }
                        />
                        <div className="ap-list__rows">
                          {shownDecided.slice(0, 3).map((a) => (
                            <ReqRow
                              key={a.id}
                              approval={a}
                              selected={selectedId === a.id}
                              onOpen={() => select(a.id)}
                            />
                          ))}
                        </div>
                      </section>
                    )
                  : groups(shownDecided).map(([key, list]) => (
                      <section key={key} className="ap-list__section">
                        <GroupHeading title={t(`approvals.groups.${key}`)} count={list.length} />
                        <div className="ap-list__rows">
                          {list.map((a) => (
                            <ReqRow
                              key={a.id}
                              approval={a}
                              selected={selectedId === a.id}
                              onOpen={() => select(a.id)}
                            />
                          ))}
                        </div>
                      </section>
                    ))}
              </nav>
              {selected && (
                <section
                  className="ap-review"
                  data-scroll-restoration-id="approvals-request"
                  data-burst=""
                  aria-label={approvalTitle(t, selected)}
                >
                  <ReviewHead approval={selected} channel={channelName(selected.channelId)} />
                  <ReviewBody key={selected.id} approval={selected} channel={channelName(selected.channelId)} />
                  <DecisionBar
                    approval={selected}
                    refusing={refusing === selected.id}
                    draft={refuseDrafts[selected.id] ?? ""}
                    onDraft={(v) => setRefuseDrafts((d) => ({ ...d, [selected.id]: v }))}
                    onClearDraft={() =>
                      setRefuseDrafts((d) => {
                        const { [selected.id]: _, ...rest } = d;
                        return rest;
                      })
                    }
                    onRefuse={() => setRefusing(selected.id)}
                    onCancelRefuse={() => setRefusing(null)}
                    also={selectedCard ? approveAlwaysAlso(selectedCard, selected) : undefined}
                    floating
                  />
                </section>
              )}
            </div>
          )}

          {filter === "pending" && (
            <div className="ac-groups">
              <MissionCommandsPending missions={missions} query={query} />
              <MissionsWaitingList missions={missions} query={query} />
            </div>
          )}
          {approvals.isSuccess && filter !== "pending" && !query && shownOpen.length + shownDecided.length === 0 && (
            <EmptyState
              size="panel"
              actions={<Button onClick={() => setFilter("pending")}>{t("filters.clearAll")}</Button>}
            >
              {t("approvals.noResults")}
            </EmptyState>
          )}
        </div>
      </div>
    </LinesContext.Provider>
  );
}

function groups(list: Approval[]): ["today" | "yesterday" | "earlier", Approval[]][] {
  const out: ["today" | "yesterday" | "earlier", Approval[]][] = [
    ["today", []],
    ["yesterday", []],
    ["earlier", []],
  ];
  for (const a of list) {
    const d = daysBetween(decidedAt(a), new Date());
    out[d <= 0 ? 0 : d === 1 ? 1 : 2]?.[1].push(a);
  }
  return out.filter(([, l]) => l.length > 0);
}

/**
 * Where a list row of a request goes: its agent, what it wants in one line, where and when it was asked, and who it
 * waits for when that isn't the viewer. Nothing counts down on it (ADR 0273).
 */
function ReqRow({ approval: a, selected, onOpen }: { approval: Approval; selected: boolean; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.agentById.get(a.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const p = usePhase(a);
  const place = useLinePlace(a);
  const via = useApprovalVia(a);
  const waits = approvalWaitsFor(a, dir.memberById.get(a.ownerUserId ?? agent?.ownerUserId ?? "")?.name);
  const where = approvalTarget(a) ?? via.name;
  const lead = approvalLead(a)?.title;
  // On its way (waiting for you, in line, running): when it was asked; decided: who decided and when.
  const live = p === "waiting" || p === "queued" || p === "running";
  const end =
    p === "waiting" ? (
      a.canDecide ? null : (
        <span className="ap-li__left">
          {waits ? t("approval.waitingFor", { name: waits }) : t("approval.waitingAdmin")}
        </span>
      )
    ) : (
      <PhaseMark approval={a} />
    );
  return (
    <button
      type="button"
      className={cx("ap-li ac-mediarow ac-mediarow--row", selected && "is-selected")}
      data-id={a.id}
      aria-current={selected || undefined}
      onClick={onOpen}
    >
      <span className="ac-mediarow__face">
        <AgentAvatar
          agentId={a.agentId}
          name={name}
          size="sm"
          state={p === "waiting" || p === "queued" ? "waiting" : p === "running" ? "writing" : "idle"}
          expression={
            p === "done" ? "happy" : p === "refused" || p === "expired" || p === "notRun" ? "closed" : undefined
          }
        />
      </span>
      <span className="ac-mediarow__head">
        <span className="ap-li__line">
          {live ? (
            <Trans
              i18nKey="notifications.wait.wants"
              values={{ name, action: lead ? lowerFirst(lead, i18n.language) : approvalDoing(t, a, i18n.language) }}
              components={{ b: <b /> }}
              {...TYPED_VALUES}
            />
          ) : (
            <b>{lead ?? approvalTitle(t, a)}</b>
          )}
        </span>
      </span>
      <span className="ac-mediarow__end">{end}</span>
      <span className="ac-mediarow__body">
        <span className="ap-li__meta">
          <ViaGlyph via={via} />
          {where && <span className="ap-li__where">{where}</span>}
          <span className="ap-li__when">
            {/* Its place on its card, in the order the agent asked, when it shares one. */}
            {place && place.count > 1 && `${t("approvals.position", { n: place.position, total: place.count })} · `}
            {live
              ? relativeTime(t, i18n.language, a.createdAt)
              : decisionLabel(t, i18n.language, a, me.user.id, dir.memberById)}
          </span>
        </span>
      </span>
    </button>
  );
}

/**
 * Several waiting requests of one kind in a row from one agent, as one row: "3 pedidos de Ada para Executar sql",
 * "Aprovar todos", "Aprovar sempre" where its kind offers it, and "Ver cada um" unfolding each request's own row.
 */
function RunRow({
  run,
  items,
  always,
  agent,
  open,
  onToggle,
  children,
}: {
  run: Approval[];
  items: Approval[];
  always: Set<string>;
  agent: Agent | undefined;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const deciding = useApprovalsDeciding(
    org.id,
    run.map((a) => a.id),
  );
  const first = run[0];
  if (!first) return null;
  const name = agent?.name ?? t("channel.unknownAgent");
  const head = t("approval.run.head", { count: run.length, name, what: approvalTitle(t, first) });
  const lead = run.find((a) => always.has(a.id) && a.canDecide);
  const decider = run.find((a) => a.canDecide);
  return (
    <section className="ap-run" data-burst="" aria-label={head}>
      <div className="ac-mediarow ac-mediarow--row">
        <span className="ac-mediarow__face">
          <AgentAvatar agentId={first.agentId} name={name} size="sm" state="waiting" />
        </span>
        <span className="ac-mediarow__head">
          <b className="ap-li__line">{head}</b>
        </span>
        <span className="ac-mediarow__end ap-li__left">{relativeTime(t, i18n.language, first.createdAt)}</span>
      </div>
      <div className="ap-run__acts">
        <Locked when={deciding}>
          <ApproveAll items={run} label={t("approval.run.approve")}>
            {lead && <ApproveAlways approval={lead} agent={agent} also={approveAlwaysAlso(items, lead)} />}
          </ApproveAll>
        </Locked>
      </div>
      <div className="ap-run__links">
        <Button variant="link" aria-expanded={open} onClick={onToggle}>
          {t("approval.run.show")}
        </Button>
        {decider && <WhenAsksLink approval={decider} agent={agent} />}
      </div>
      {open && <div className="ap-run__items">{children}</div>}
    </section>
  );
}

const EFFECT_ICON: Record<ApprovalEffect, IconName> = {
  external: "send",
  production: "cloud",
  unsent: "archiveBox",
  readsOnly: "eye",
};
const UNDO_ICON: Record<ApprovalUndo, IconName> = { irreversible: "alert", reversible: "undo", deletable: "undo" };
/** Its text folds past this many characters ("Ver mais"). */
const TEXT_FOLD = 360;

/** The request's head on the page: the agent, who asked and from where, and the action in one line. */
function ReviewHead({ approval: a, channel }: { approval: Approval; channel: string }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.agentById.get(a.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const p = usePhase(a);
  const place = useLinePlace(a);
  const origin = approvalOriginShort(a);
  const tt = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const title = shownTitle(t, a);
  const by = [
    agent?.role,
    origin ? tt(origin.key, origin.values) : "",
    channel ? `#${channel}` : "",
    place && place.count > 1 ? t("approvals.position", { n: place.position, total: place.count }) : "",
    relativeTime(t, i18n.language, a.createdAt),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <header className="ap-review__head ac-mediarow">
      <span className="ac-mediarow__face">
        <AgentAvatar
          agentId={a.agentId}
          name={name}
          size="md"
          state={p === "running" ? "writing" : p === "waiting" || p === "queued" ? "waiting" : "idle"}
          running={p === "running"}
          expression={p === "done" ? "happy" : undefined}
        />
      </span>
      <p className="ap-review__by ac-mediarow__head">
        <b>{name}</b>
        <span className="ac-mediarow__meta">{by}</span>
      </p>
      <div className="ac-mediarow__body">
        <div className="ap-review__titleline">
          <h2 className="ap-review__title" title={title}>
            {title}
          </h2>{" "}
          <UndoChip approval={a} />
        </div>
      </div>
    </header>
  );
}

/** Whether what it does can be undone, as a chip after the request's title (on the page and in the dialog). */
function UndoChip({ approval: a }: { approval: Approval }) {
  const { t } = useTranslation();
  const { undo } = approvalEffects(a);
  if (!undo) return null;
  return (
    <Chip icon={UNDO_ICON[undo]} tone={undo === "irreversible" ? "waiting" : undefined} className="ap-review__undo">
      {t(`approvals.trait.${undo}`)}
    </Chip>
  );
}

/**
 * The request itself, under its head (the page's pane) or inside the details dialog: its facts, the outcome once
 * decided, why the agent asks, what it will write (an email as the email, a long text as it will read, else its
 * values), and how it got there (the run's steps as a track, unfolding into the reply's tool block).
 */
function ReviewBody({ approval: a, channel }: { approval: Approval; channel: string }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.agentById.get(a.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const p = usePhase(a);
  // Won't happen (refused, kept from running, expired, canceled): what it would have done, not what it did.
  const never = p === "refused" || p === "notRun" || p === "expired" || p === "canceled";
  const via = useApprovalVia(a);
  const [unfold, setUnfold] = useState(false);
  const textBox = useRef<HTMLDivElement>(null);
  const reveal = useReveal(textBox, unfold);
  const [steps, setSteps] = useState(false);
  const [tech, setTech] = useState(false);
  const simple = simpleScreens(org);
  const { effect } = approvalEffects(a);
  const target = approvalTarget(a);
  const text = approvalText(a);
  // The why's opening sentence is the request's title (`shownTitle`): the rest is the reason.
  const lead = approvalLead(a);
  const why = approvalReason(t, a) ?? (lead ? lead.rest : approvalLeadRest(a, shownTitle(t, a)));
  const pr = prLink(a);
  const waits = approvalWaitsFor(a, dir.memberById.get(a.ownerUserId ?? agent?.ownerUserId ?? "")?.name);
  const facts: Fact[] = [
    {
      key: "where",
      icon: <ViaGlyph via={via} />,
      label: t("approvals.review.where"),
      value: [via.name, target ?? via.account].filter(Boolean).join(" · "),
      title: [via.name, target ?? via.account].filter(Boolean).join(" · "),
    },
    ...(effect
      ? [
          {
            key: "effect",
            icon: EFFECT_ICON[effect],
            label: t("approvals.review.effect"),
            value: t(`approvals.review.effects.${effect}`),
            tone: effect === "production" ? ("waiting" as const) : undefined,
          },
        ]
      : []),
    p === "waiting"
      ? {
          key: "when",
          icon: a.canDecide ? "clock" : "person",
          label: a.canDecide ? t("approvals.review.deadline") : t("approvals.review.decides"),
          // Until when it is valid, never the time left (ADR 0273).
          value: a.canDecide
            ? whenAt(t, i18n.language, a.expiresAt)
            : waits
              ? t("approval.waitingFor", { name: waits })
              : t("approval.waitingAdmin"),
        }
      : {
          key: "when",
          icon:
            p === "done"
              ? "check"
              : p === "failed"
                ? "alert"
                : p === "queued"
                  ? "waiting"
                  : p === "notRun"
                    ? "block"
                    : "clock",
          label: t("approvals.review.state"),
          value: t(`approvals.status.${PHASE_STATUS[p]}`),
          tone: p === "done" ? "done" : p === "failed" ? "waiting" : undefined,
        },
  ];

  const logo = useCallLogo();
  const run = useRun(org.id, a.runId);
  const around = run.data ? stepsAround(run.data.steps, a) : null;
  const before = around ? toolItemsSaved(workFromSteps(around.before, run.data?.run)) : [];
  const after = around ? toolItemsSaved(workFromSteps(around.after, run.data?.run)) : [];
  const calls = (items: ToolItem[]) =>
    items
      .flatMap((i) => (i.kind === "call" ? [i.line] : []))
      .filter((l, i, all) => !(i === all.length - 1 && l.state === "stop"));
  const lines = calls(before);
  const afterLines = after.flatMap((i) => (i.kind === "call" ? [i.line] : []));
  const at = (iso: string) => formatTime(i18n.language, iso);
  const track: StepTrackStep[] = [
    ...lines.map((l) => ({
      key: l.key,
      icon: logo(l),
      label: toolPhrase(t, l, i18n.language),
      title: [toolPhrase(t, l, i18n.language), l.hint].filter(Boolean).join(" · "),
      state: l.state === "fail" ? ("failed" as const) : ("done" as const),
    })),
    {
      key: "asked",
      icon: "waiting",
      label: t("approvals.review.asked"),
      time: at(a.createdAt),
      state: p === "waiting" ? ("now" as const) : ("done" as const),
    },
    ...(a.decidedAt && p !== "waiting"
      ? [
          {
            key: "decided",
            icon: (a.status === "approved" ? "check" : a.status === "refused" ? "close" : "clock") as IconName,
            label: t(`approvals.status.${PHASE_STATUS[p]}`),
            time: at(a.decidedAt),
            state: a.status === "approved" ? ("after" as const) : ("done" as const),
          },
        ]
      : []),
    ...afterLines.map((l) => ({
      key: `after-${l.key}`,
      icon: logo(l),
      label: toolPhrase(t, l, i18n.language),
      title: [toolPhrase(t, l, i18n.language), l.hint].filter(Boolean).join(" · "),
      state: l.state === "fail" ? ("failed" as const) : ("after" as const),
    })),
  ];
  const durationMs = around ? workFromSteps(around.before, run.data?.run).durationMs : null;
  // An action that runs code reads by the agent's own words: they lead "O que vai fazer", where the code would be
  // (it stays behind "Detalhes técnicos"), instead of a card of their own above it.
  const runsCode = !a.email && !text && approvalCode(a).length > 0;
  const said = why ? (
    <>
      <p className="ap-review__why">{inlineWords(why)}</p>
      {a.issue && (
        <Link
          className="ap-link"
          to="/org/$orgId/issues/$number"
          params={{ orgId: org.id, number: String(a.issue.number) }}
        >
          #{a.issue.number} {a.issue.title}
        </Link>
      )}
    </>
  ) : null;
  const folded = !unfold && ((text?.text.length ?? 0) > TEXT_FOLD || (text?.text.split("\n").length ?? 0) > 6);

  return (
    <div className="ap-review__body">
      <FactStrip facts={facts} className="ap-review__facts" />
      <AheadLine approval={a} className="ap-card__ahead" />
      <Outcome approval={a} agent={agent} />

      {said && !runsCode && (
        <Card className="ap-review__card">
          <CardHeader icon="message" title={t("approvals.review.why", { name })} />
          {said}
        </Card>
      )}

      <Card className="ap-review__card">
        <CardHeader
          icon={a.email ? "mail" : text ? "edit" : "approve"}
          title={
            a.email
              ? t("approvals.review.email")
              : text
                ? t(
                    p === "done"
                      ? "approvals.review.textDone"
                      : never
                        ? "approvals.review.textNot"
                        : "approvals.review.text",
                  )
                : t(
                    p === "done" || p === "failed"
                      ? "approvals.review.valuesDone"
                      : never
                        ? "approvals.review.valuesNot"
                        : "approvals.review.values",
                  )
          }
          subtitle={[via.name, target].filter(Boolean).join(" · ") || undefined}
        />
        <ApprovalDraftBlock
          approval={a}
          read={
            a.email ? (
              <EmailLetter email={a.email} full />
            ) : text ? (
              <div>
                <div ref={textBox} className={cx("ap-review__text", folded && "is-folded")}>
                  <Markdown source={text.text} variant="message" />
                </div>
                {folded && (
                  <button
                    type="button"
                    className="ac-link folded-body__more"
                    onClick={() => {
                      reveal();
                      setUnfold(true);
                    }}
                  >
                    {t("channel.long.more")}
                  </button>
                )}
              </div>
            ) : (
              <>
                {runsCode && said}
                <ExactAction approval={a} bare />
              </>
            )
          }
        />
        {pr && (
          <a className="ap-link" href={pr} target="_blank" rel="noreferrer">
            {t("approvals.panel.openPr")}
          </a>
        )}
      </Card>

      <Card className="ap-review__card">
        <CardHeader
          icon="layers"
          title={t("approvals.review.trail")}
          subtitle={
            around
              ? [t("chat.work.steps", { count: track.length }), durationMs ? formatDuration(t, durationMs) : ""]
                  .filter(Boolean)
                  .join(" · ")
              : undefined
          }
          action={
            lines.length + afterLines.length > 0 ? (
              <Button variant="ghost" size="sm" aria-expanded={steps} onClick={() => setSteps((o) => !o)}>
                {steps ? t("approvals.review.hideSteps") : t("approvals.review.showSteps")}
              </Button>
            ) : undefined
          }
        />
        <StepTrack
          steps={track}
          className="ap-review__track"
          more={(count) => t("chat.work.steps", { count })}
          onMore={() => setSteps(true)}
          aria-label={t("approvals.review.trail")}
        />
        {steps && run.data && around && (
          <TaskStepsBlock
            steps={[...around.before, ...around.after]}
            run={run.data.run}
            working={false}
            agentName={name}
            color={colorOf(agent)}
          />
        )}
        {tech && text && (
          <pre className="ap-code ap-review__tech">
            <code>{`${a.tool}\n${JSON.stringify(a.params ?? {}, null, 2)}`}</code>
          </pre>
        )}
        {(channel || (text && !simple)) && (
          <p className="ac-card__foot ap-review__foot">
            {channel && (
              <Link
                className="ap-link"
                to="/org/$orgId/c/$channelId"
                params={{ orgId: org.id, channelId: a.channelId }}
                search={{ m: a.messageId ?? a.threadId ?? undefined }}
              >
                {t("approvals.panel.viewChannel", { channel })}
              </Link>
            )}
            {text && !simple && (
              <button type="button" className="ap-link" aria-expanded={tech} onClick={() => setTech((o) => !o)}>
                {t("approvals.technical")}
              </button>
            )}
          </p>
        )}
      </Card>
    </div>
  );
}

/** The `approvals.status.*` word of each phase. */
const PHASE_STATUS: Record<
  Exclude<ApprovalPhase, "waiting">,
  "approved" | "failed" | "refused" | "expired" | "running" | "canceled" | "scheduled" | "queued" | "notRun"
> = {
  queued: "queued",
  notRun: "notRun",
  running: "running",
  scheduled: "scheduled",
  done: "approved",
  failed: "failed",
  refused: "refused",
  expired: "expired",
  canceled: "canceled",
};

/**
 * The decision, in one bar of buttons: Refuse and Approve ("Aprovar sempre" before them where its kind offers it), what
 * each lets the agent do in its tip (Approve: once, with these values); refusing opens the reason in its place. Pinned
 * to the bottom of the page's pane; the details dialog's footer elsewhere. Nothing while it isn't yours to decide.
 */
function DecisionBar({
  approval: a,
  refusing,
  draft,
  onDraft,
  onClearDraft,
  onRefuse,
  onCancelRefuse,
  also,
  floating,
  inDialog,
}: {
  approval: Approval;
  refusing: boolean;
  draft?: string;
  onDraft?: (value: string) => void;
  onClearDraft?: () => void;
  onRefuse: () => void;
  onCancelRefuse: () => void;
  also?: string[];
  floating?: boolean;
  inDialog?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.agentById.get(a.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const g = agentGrammar(name);
  const p = usePhase(a);
  const place = useLinePlace(a);
  const waitsOn = place?.waitsOn;
  const deciding = useApprovalsDeciding(org.id, [a.id]);
  // Approved, its turn not come yet: it runs once what the agent asked before it is decided and done.
  if (p === "queued" && waitsOn)
    return (
      <div className={cx("ap-bar", floating && "ap-bar--float")}>
        <p className="ap-bar__text">
          {t("approvals.queuedLine", {
            title: titleOnCard(
              t,
              waitsOn,
              place?.waitsOnAt ? { position: place.waitsOnAt, count: place.count } : undefined,
            ),
          })}
        </p>
      </div>
    );
  if (p === "running")
    return (
      <div className={cx("ap-bar", floating && "ap-bar--float")}>
        <p className="ap-bar__text ap-card__running">{t("approvals.running", { context: g.context, name })}</p>
        <WorkSweep color={colorOf(agent)} />
      </div>
    );
  if (p !== "waiting" || !a.canDecide) {
    const line = p === "waiting" ? requesterDecidesLine(t, a) : null;
    return line ? (
      <div className={cx("ap-bar", floating && "ap-bar--float")}>
        <p className="ap-bar__text">{line}</p>
      </div>
    ) : null;
  }
  if (refusing)
    return (
      <div className={cx("ap-bar ap-bar--refuse", floating && "ap-bar--float")}>
        <RefuseBox
          approval={a}
          agent={agent}
          draft={draft}
          onDraft={onDraft}
          onClearDraft={onClearDraft}
          onCancel={onCancelRefuse}
        />
      </div>
    );
  // A routine asks the same thing every time it runs: the answer that ends the asking leads ("Sempre nesta
  // rotina"), and approving this one time is the quiet button beside it. Never for a high-risk action.
  const forGood = approveAlwaysOffered(a) && Boolean(a.approveAlways?.routineId) && approvalRisk(a) !== "high";
  const note =
    approvalRisk(a) === "high"
      ? t("approvals.slideNote")
      : a.runAt
        ? t("approvals.clickNoteAhead", { when: nextLabel(i18n.language, a.runAt) })
        : t("approvals.review.grants", { name, doing: approvalDoing(t, a, i18n.language) });
  return (
    <div className={cx("ap-bar ap-bar--acts ac-tailrow", floating && "ap-bar--float")}>
      <WhenAsksLink approval={a} agent={agent} className="ap-bar__when" />
      <div className="ap-bar__acts ac-tail">
        <Locked when={deciding}>
          {approveAlwaysOffered(a) && !forGood && <ApproveAlways approval={a} agent={agent} also={also} />}
          <Button size="sm" onClick={onRefuse}>
            {t("approval.refuse")}
            {!inDialog && <Kbd>R</Kbd>}
          </Button>
          <ApproveButton approval={a} tip={note} once={forGood} />
          {forGood && <ApproveAlways approval={a} agent={agent} also={also} primary />}
        </Locked>
      </div>
    </div>
  );
}

/** A decided request's state at the end of its list row: only its icon (the row's line already says who decided). */
function PhaseMark({ approval }: { approval: Approval }) {
  const { t } = useTranslation();
  const p = usePhase(approval);
  const [icon, key]: [IconName, (typeof PHASE_STATUS)[keyof typeof PHASE_STATUS]] =
    p === "queued"
      ? ["waiting", "queued"]
      : p === "notRun"
        ? ["block", "notRun"]
        : p === "done"
          ? ["check", "approved"]
          : p === "scheduled"
            ? ["calendar", "scheduled"]
            : p === "failed"
              ? ["alert", "failed"]
              : p === "refused"
                ? ["close", "refused"]
                : p === "expired"
                  ? ["clock", "expired"]
                  : p === "running"
                    ? ["play", "running"]
                    : ["block", "canceled"];
  const label = t(`approvals.status.${key}`);
  return (
    <span className={cx("ap-li__state", `is-${p}`)} role="img" aria-label={label} title={label}>
      <Icon name={icon} size={16} />
    </span>
  );
}

/** Expired: ask the agent, in the same conversation, to ask again if it still makes sense. */
function AskAgain({
  approval,
  agent,
  failed,
}: {
  approval: Approval;
  agent: Agent | undefined;
  /** The approved action failed: the agent is asked to see what went wrong and try again. */
  failed?: boolean;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const post = usePostMessage(org.id, approval.channelId, {
    me: { id: me.user.id },
    mentioned: () => [approval.agentId],
    onSent: () => toast.show(t("approvals.againSent"), "info"),
  });
  if (!agent) return null;
  return (
    <Button
      size="sm"
      icon="repeat"
      loading={post.isPending}
      disabled={post.isPending || post.isSuccess}
      onClick={(e) => {
        e.stopPropagation();
        sendHelpers(post).send(
          t(failed ? "approvals.retryBody" : "approvals.againBody", {
            handle: agent.handle,
            title: approvalTitle(t, approval),
          }),
          approval.threadId,
        );
      }}
    >
      {t(failed ? "approvals.retry" : "approvals.again")}
    </Button>
  );
}

/** A request's details over whatever page is open (`DetailsHost`): a routine's run, an audit row. */
export function ApprovalDetailsDialog({ approvalId, onClose }: { approvalId: string; onClose: () => void }) {
  const { org } = useOrg();
  const approvals = useApprovals(org.id);
  const channels = useChannels(org.id);
  const [refusing, setRefusing] = useState(false);
  const all = useMemo(() => approvals.data ?? [], [approvals.data]);
  const lines = useMemo(() => approvalLines(all), [all]);
  const approval = all.find((a) => a.id === approvalId);
  useEffect(() => {
    if (approvals.isSuccess && !approval) onClose();
  }, [approvals.isSuccess, approval, onClose]);
  if (!approval) return null;
  return (
    <LinesContext.Provider value={lines}>
      <ApprovalDetails
        approval={approval}
        channel={channels.data?.find((c) => c.id === approval.channelId)?.name ?? ""}
        refusing={refusing}
        onRefuse={() => setRefusing(true)}
        onCancelRefuse={() => setRefusing(false)}
        onClose={onClose}
      />
    </LinesContext.Provider>
  );
}

/** A request in the centered details dialog over another page: the same review as the Approvals page's pane. */
function ApprovalDetails({
  approval: a,
  channel,
  refusing,
  onRefuse,
  onCancelRefuse,
  onClose,
}: {
  approval: Approval;
  channel: string;
  refusing: boolean;
  onRefuse: () => void;
  onCancelRefuse: () => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.agentById.get(a.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const p = usePhase(a);
  return (
    <DetailsDialog
      open
      focusDialogOnOpen
      onOpenChange={(o) => !o && onClose()}
      // Esc while a reason is being typed backs out of refusing first.
      onEscapeKeyDown={(e) => {
        if (refusing) {
          e.preventDefault();
          onCancelRefuse();
        }
      }}
      closeLabel={t("approvals.panel.close")}
      className="ap-dialog"
      eyebrow={t("approvals.panel.eyebrow")}
      icon={
        <AgentAvatar
          agentId={a.agentId}
          name={name}
          size="md"
          state={p === "running" ? "writing" : p === "waiting" || p === "queued" ? "waiting" : "idle"}
          running={p === "running"}
          expression={p === "done" ? "happy" : undefined}
        />
      }
      title={
        <>
          {approvalTitle(t, a)} <UndoChip approval={a} />
        </>
      }
      subtitle={
        <span>
          <b className="ap-dialog__who">{name}</b>
          {" · "}
          {[agent?.role, channel ? `#${channel}` : "", relativeTime(t, i18n.language, a.createdAt)]
            .filter(Boolean)
            .join(" · ")}
        </span>
      }
      footer={
        <DecisionBar approval={a} refusing={refusing} onRefuse={onRefuse} onCancelRefuse={onCancelRefuse} inDialog />
      }
    >
      <ReviewBody approval={a} channel={channel} />
    </DetailsDialog>
  );
}

/** What became of a decided request, as one card among the review's: its state, who decided and when, the action it
 * still offers (cancel a scheduled one, ask again), and what the action returned behind a link. */
function Outcome({ approval: a, agent }: { approval: Approval; agent: Agent | undefined }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const [returned, setReturned] = useState(false);
  const name = agent?.name ?? t("channel.unknownAgent");
  const g = agentGrammar(name);
  const p = usePhase(a);
  // Kept from running: the request asked before it whose refusal or expiry did that.
  const earlier = useApprovals(org.id).data?.find((x) => x.id === a.result?.notRunAfter);
  const earlierPlace = useContext(LinesContext).get(earlier?.id ?? "");
  const simple = simpleScreens(org);
  const cause = p === "failed" ? failureCause(a.result?.text) : null;
  if (p === "waiting") return null;
  const who =
    a.decidedByUserId === me.user.id
      ? t("approvals.panel.youLower")
      : (dir.memberById.get(a.decidedByUserId ?? "")?.name ?? "");
  const when = a.decidedAt ? relativeTime(t, i18n.language, a.decidedAt) : "";
  const approvedBy = t("approvals.panel.approvedBy", { name: who, when });
  const notRunLine = !earlier
    ? t("approvals.notRunEarlier")
    : earlier.status === "refused"
      ? t("approvals.notRunRefused", { title: titleOnCard(t, earlier, earlierPlace) })
      : t("approvals.notRunExpired", { title: titleOnCard(t, earlier, earlierPlace) });
  const [icon, title, subtitle]: [IconName, string, string | undefined] =
    // In line: the bar under the request says what it runs after.
    p === "queued"
      ? ["waiting", t("approvals.status.queued"), approvedBy]
      : p === "notRun"
        ? ["block", t("approvals.status.notRun"), notRunLine]
        : p === "running"
          ? ["play", t("approvals.panel.runningLine", { context: g.context, name }), approvedBy]
          : p === "done"
            ? ["check", t("approvals.panel.done"), approvedBy]
            : p === "failed"
              ? [
                  "alert",
                  t("approvals.panel.failed"),
                  cause ? t(`approvals.cause.${cause}`) : t("approvals.panel.failedLine", { name }),
                ]
              : p === "refused"
                ? [
                    "close",
                    t("approvals.panel.refusedBy", { name: who, when }),
                    a.reason ? `“${a.reason}”` : t("approvals.panel.noReason"),
                  ]
                : p === "scheduled"
                  ? [
                      "calendar",
                      a.runAt ? t("approval.ahead.scheduled", { when: nextLabel(i18n.language, a.runAt) }) : "",
                      approvedBy,
                    ]
                  : p === "expired"
                    ? ["clock", t("approvals.status.expired"), aheadEndLine(t, a) ?? t("approvals.expiredLine")]
                    : [
                        "block",
                        t("approvals.status.canceled"),
                        a.supersededById
                          ? t("approvals.supersededLine")
                          : (aheadEndLine(t, a) ?? t("approvals.canceledLine")),
                      ];
  // What the action returned; one kept from running returned nothing (its line above says why).
  const shownResult = p !== "notRun" && a.result?.text ? a.result.text : null;
  const action =
    p === "scheduled" && a.canCancel ? (
      <CancelAhead id={a.id} />
    ) : p === "expired" && aheadPhase(a) !== "lapsed" ? (
      <AskAgain approval={a} agent={agent} />
    ) : p === "failed" ? (
      <span className="ap-outcome__acts">
        {cause === "reconnect" && a.connector && (
          <Link
            className="ac-link"
            to="/org/$orgId/settings/$section"
            params={{ orgId: org.id, section: "connectors" }}
          >
            {t("approvals.reconnect")}
          </Link>
        )}
        <AskAgain approval={a} agent={agent} failed />
      </span>
    ) : undefined;
  return (
    <Card className={cx("ap-review__card ap-outcome", `ap-outcome--${p}`)}>
      <CardHeader icon={icon} title={title} subtitle={subtitle} action={action} />
      {p === "refused" && a.reason && (
        <p className="ap-outcome__lesson">{t("approvals.lesson", { name, reason: a.reason })}</p>
      )}
      {returned && shownResult && (
        <pre className="ap-code ap-review__tech">
          <code>{shownResult}</code>
        </pre>
      )}
      {shownResult && !simple && (
        <p className="ac-card__foot ap-review__foot">
          <button type="button" className="ap-link" aria-expanded={returned} onClick={() => setReturned((o) => !o)}>
            {t("approvals.panel.returned")}
          </button>
        </p>
      )}
      {p === "running" && <WorkSweep color={colorOf(agent)} />}
    </Card>
  );
}
