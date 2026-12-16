import type { Agent, Issue, Routine } from "@talos/client";
import {
  agentStateIn,
  asksPicture,
  browserSiteUrl,
  useAgentDetail,
  useBrowserHandoffMutations,
  useDesktopPicture,
  useIssues,
  useRoutines,
  useTaskManager,
  useUsage,
} from "@talos/client";
import {
  entryButton,
  entryKind,
  entryLine,
  entryPortrait,
  entryState,
  pictureWhen,
  surfaceOf,
} from "@talos/client/lib/agent-computer";
import type { AgentTab } from "@talos/client/lib/agent-edit";
import { managesAgent, seesDetails } from "@talos/client/lib/audience";
import { computerName } from "@talos/client/lib/computer";
import { ErrorBoundary } from "@talos/client/lib/error-boundary";
import { formatPercent, formatUsd, relativeTime } from "@talos/client/lib/format";
import { agentGrammar } from "@talos/client/lib/grammar";
import { isAssignee, STATUS_ICON } from "@talos/client/lib/issues";
import { usageShown } from "@talos/client/lib/plan-usage";
import { agentFaceWord } from "@talos/client/lib/presence";
import { isRightHand } from "@talos/client/lib/right-hand";
import { siteHost } from "@talos/client/lib/secret-requests";
import { shownName } from "@talos/client/lib/shown-name";
import { taskWaitWords, waitsFor } from "@talos/client/lib/task-manager";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import { Button, ComputerPortrait, GroupHeading, Icon, InfoHint, PresenceBadge, Switch } from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { usd } from "@/components/AgentFields";
import { ModelPickerButton } from "@/components/ai/ModelPicker";
import { stepText } from "@/components/browser/held-takeover";
import { useAgentComputer } from "@/components/computer/facts";
import { useOpenComputer } from "@/components/computer/open";
import { OpensAgent } from "@/components/OpensAgent";
import { useOrg } from "@/components/org-context";
import { StatusLine } from "@/components/Presence";
import { RightHandMineRow, useRightHandMineHint } from "@/components/RightHandSettings";
import { RightPaneResizer } from "@/components/RightPaneResizer";
import { SidePanel } from "@/components/SidePanel";
import { AgentCover, colorOf } from "@/components/Sky";
import { useAgentThinks } from "@/hooks/useAgentThinks";
import { useDirectory } from "@/hooks/useDirectory";
import { useEscClose } from "@/hooks/useEscClose";
import { useNow } from "@/hooks/useNow";
import { agentLine, useAgentPresence } from "@/hooks/usePresence";
import { useWindowActive } from "@/hooks/useWindowActive";
import { useToast } from "@/lib/toast";
import { hasFired, routineTitle, useRoutineControls, useWhen } from "@/pages/routines-helpers";
import { useStreams } from "@/realtime/context";
import "./agent-sidebar.css";
import { RunPane, type RunPaneTab } from "./RunPane";

const LazyAgentPanelPage = lazy(() => import("@/components/AgentPanel").then((m) => ({ default: m.AgentPanelPage })));

/**
 * The agent's own page under the DM pane's Ajustes (`ChannelPage`): open while the conversation's address holds the
 * agent (`?agent=`). Picking Ajustes opens it there, another tab closes it (asking over unsaved edits), and the page
 * closing itself (its opener again, the pane's ×) closes the pane.
 */
export interface PaneSettings {
  open: boolean;
  tab?: AgentTab;
  item?: string;
  /** Close, asking first when something is unsaved (a new number each time). */
  closeRequest?: number;
  onOpen: () => void;
  onLeave: () => void;
  onTab: (tab: AgentTab | undefined) => void;
  onClose: () => void;
}

/** While the sidebar shows, whether its screen started or stopped is asked again this often. */
const STATUS_POLL_MS = 30_000;
const ROWS = 3;

/**
 * The right side of a DM with an agent, under the header where a channel's members sit: who it is, its computer, its
 * routines, how it thinks and its recent tasks, in one scroll. What the viewer may not see isn't drawn: without the
 * details (`seesDetails`), only its head. `onClose`: it floats over the chat, as the app's panels do.
 */
export function AgentSidebar({
  agent,
  onClose,
  onHide,
  channelId,
  settings,
}: {
  agent: Agent;
  onClose?: () => void;
  /** Docked beside the chat: hides it, from the pane's own close beside its tabs. */
  onHide?: () => void;
  /** The conversation beside it: the pane shows its run (Agora), the agent's screen (Tela) and files (Arquivos). */
  channelId?: string;
  /** The agent's own page under the pane's Ajustes, for who may see it (docked beside its DM only). */
  settings?: PaneSettings;
}) {
  const { t } = useTranslation();
  const mineHint = useRightHandMineHint(agent);
  // The tab picked here; Ajustes is the address's (`?agent=`), so Back, Forward and a card's link open it too.
  const [picked, setPicked] = useState<RunPaneTab>("now");
  const paneTab: RunPaneTab = settings?.open ? "settings" : picked === "settings" ? "now" : picked;
  const pickTab = (next: RunPaneTab) => {
    if (!settings) return setPicked(next);
    if (next === "settings") return settings.open || settings.onOpen();
    setPicked(next);
    // Another tab while Ajustes shows: the page closes first, asking over unsaved edits, and the pane stays.
    if (settings.open) settings.onLeave();
  };
  const body = (
    <ErrorBoundary resetKey={agent} fallback={() => null}>
      <AgentHead agent={agent} />
      {channelId && <AgentNow agent={agent} />}
      {isRightHand(agent) ? (
        // No computer of its own, and each person's DM thinks with their own plan (ADR 0137 §11).
        <Section title={t("agentSide.thinks")} hint={mineHint}>
          <RightHandMineRow agent={agent} />
        </Section>
      ) : (
        seesDetails(agent) && (
          <>
            <ComputerSection agent={agent} />
            <RoutinesSection agent={agent} />
            <ThinksSection agent={agent} />
            <TasksSection agent={agent} />
          </>
        )
      )}
    </ErrorBoundary>
  );
  // The redesign's right pane (docs/adr/doug-0055-redesign-vidro.md): Agora / Tela / Arquivos over the agent's page.
  const pane = channelId ? (
    <RunPane
      agent={agent}
      channelId={channelId}
      idle={body}
      elsewhere={(runId) => <AgentNow agent={agent} except={runId} />}
      onClose={onClose ?? onHide}
      {...(settings
        ? {
            activeTab: paneTab,
            onTabChange: pickTab,
            settings: settings.open ? (
              <Suspense fallback={null}>
                <LazyAgentPanelPage
                  key={`${agent.id}:${settings.item ?? ""}`}
                  agentId={agent.id}
                  tab={settings.tab}
                  item={settings.item}
                  closeRequest={settings.closeRequest}
                  onTab={settings.onTab}
                  onClose={settings.onClose}
                  embedded
                />
              </Suspense>
            ) : (
              <span hidden />
            ),
          }
        : {})}
    />
  ) : (
    body
  );
  if (!onClose) {
    return (
      <aside className="members-side dm-side" aria-label={t("agentSide.label")}>
        <RightPaneResizer />
        <div className="dm-side__scroll">{pane}</div>
      </aside>
    );
  }
  return (
    <FloatingSide onClose={onClose} closes={!channelId}>
      {pane}
    </FloatingSide>
  );
}

function FloatingSide({
  onClose,
  closes = true,
  children,
}: {
  onClose: () => void;
  /** Its own close in the corner; off where the pane inside has one beside its tabs. */
  closes?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  useEscClose(onClose);
  return (
    <SidePanel className="dm-side dm-side--float" label={t("agentSide.label")} onClose={onClose}>
      {closes && (
        <Button
          size="sm"
          iconOnly
          icon="close"
          className="agp-glass dm-side__close"
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onClose}
        />
      )}
      <div className="dm-side__scroll">{children}</div>
    </SidePanel>
  );
}

function Section({
  title,
  count,
  action,
  hint,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  /** What the section is for, behind an ⓘ after its title, on the title's capitals. */
  hint?: { name: string; text: ReactNode };
  children: ReactNode;
}) {
  return (
    <section className="dm-side__sec" aria-label={title}>
      <GroupHeading
        level={3}
        title={
          hint ? (
            <span className="ac-hintline">
              <span>{title}</span>
              <InfoHint name={hint.name}>{hint.text}</InfoHint>
            </span>
          ) : (
            title
          )
        }
        count={count}
        aside={action}
      />
      {children}
    </section>
  );
}

function AgentHead({ agent }: { agent: Agent }) {
  const { t, i18n } = useTranslation();
  const shown = useAgentPresence(agent.id);
  const busy = useStreams((s) => agentStateIn(s, agent.id) !== "idle");
  const line = agentLine(t, shown?.line ?? null, i18n.language);
  const word = busy ? t("team.workingNow") : shown ? agentFaceWord(t, shown.presence) : null;
  // The right hand's one role name, as the sidebar and its DM's header say it.
  const role = isRightHand(agent) ? t("rightHand.labelCapitalized") : agent.role || `@${agent.handle}`;
  return (
    <header className="dm-side__head">
      <div className="agp-cover dm-side__cover">
        <AgentCover color={colorOf(agent)} busy={busy} />
      </div>
      <span className="dm-side__face">
        <OpensAgent agentId={agent.id}>
          <AgentAvatar agentId={agent.id} name={agent.name} size="lg" />
        </OpensAgent>
      </span>
      <h2 className="dm-side__name">{shownName(agent.name)}</h2>
      <p className="dm-side__role">{role}</p>
      {line ? (
        <StatusLine {...line} className="dm-side__status" />
      ) : (
        word && (
          <p className="dm-side__status">
            {/* The face's own badge, as beside its face everywhere: at work its dots, offline its outline. */}
            <PresenceBadge presence={busy ? "working" : (shown?.presence ?? "offline")} ring={false} />
            {word}
          </p>
        )
      )}
    </header>
  );
}

/**
 * The agent's computer: a recent picture of its screen (`useDesktopPicture`, asked only while the window is in use),
 * what it is using and since when, and the way in. Who may not watch it gets none of this.
 */
function ComputerSection({ agent }: { agent: Agent }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const navigate = useNavigate();
  const openComputer = useOpenComputer();
  const actions = useBrowserHandoffMutations(org.id);
  const active = useWindowActive();
  const view = useAgentComputer(agent, { poll: active ? STATUS_POLL_MS : false, runs: true });
  const f = view.facts;
  const running = asksPicture(true, view.desktop);
  const shot = useDesktopPicture(org.id, agent.id, { enabled: active && running, working: Boolean(f?.working) });
  const nowMs = useNow(15_000);
  if (view.forbidden) return null;
  // Its place is kept: the sections under it are faster, and would jump down when it comes.
  if (!view.ready || !f) {
    return (
      <Section title={t("agentComputer.button")}>
        <div className="dm-side__noscreen" />
      </Section>
    );
  }
  const now = new Date(nowMs);
  const g = agentGrammar(agent.name);
  const state = entryState(f, nowMs);
  const surface = surfaceOf(f);
  const last = view.steps.at(-1);
  const line = entryLine(t, state, {
    edition: f.edition,
    locale: i18n.language,
    computer: computerName(t, org.name, view.machine, isPersonal(org)),
    lastSeenAt: view.machine?.lastSeenAt ?? null,
    person: (id) => dir.memberById.get(id)?.name ?? t("channel.unknownPerson"),
    step: last ? stepText(t, last, last.screen) : null,
    emailPromised: false,
    now,
  });
  // Out of focus none is asked, and the last stays with its time on it.
  const picture = running ? shot.data?.picture : null;
  const stopped = state.kind === "available" && view.desktop?.available === true && !view.desktop.running;
  const using = state.kind === "working" ? last : undefined;
  const site = using?.screen === "browser" ? browserSiteUrl(null, view.steps) : null;
  const startedAt = view.run?.startedAt;
  const since = startedAt ? relativeTime(t, i18n.language, new Date(startedAt).toISOString(), now) : null;
  const usingLine = [site && siteHost(site), since].filter(Boolean).join(" · ");
  const button = entryButton(state);
  const shows = surface === "screen" || surface === "page";
  // Only over a screen nobody holds, asks about or paused; the dialog says why in every other state.
  const takes =
    surface === "screen" && view.desktop?.canControl && (state.kind === "working" || state.kind === "available");
  const takeControl = () =>
    actions.takeover.mutate(
      { agentId: agent.id, screen: "desktop" },
      {
        onSuccess: () => openComputer(agent.id),
        onError: (err) =>
          toast.show(
            (err as { status?: number }).status === 409 ? t("browser.card.busy") : t("browser.live.actionFailed"),
            "error",
          ),
      },
    );
  const watch = t("browser.card.watch");
  return (
    <Section title={t("agentComputer.button")}>
      {picture ? (
        <button
          type="button"
          className="dm-side__screen"
          aria-label={t("agentComputer.openOf", g)}
          title={t("agentComputer.openOf", g)}
          onClick={() => openComputer(agent.id)}
        >
          <img src={`data:image/jpeg;base64,${picture.data}`} alt="" />
          <span className="dm-side__when">{pictureWhen(t, i18n.language, picture.capturedAt, now)}</span>
          <span className="dm-side__open">
            <Icon name="fullscreen" size={14} />
          </span>
        </button>
      ) : (
        shows && (
          <div className="dm-side__noscreen">
            <ComputerPortrait kind={entryKind(f.edition, view.machine)} state={entryPortrait(state, f.setup)} />
          </div>
        )
      )}
      <p className="dm-side__using">
        <b>
          {using
            ? t(using.screen === "browser" ? "agentSide.usingBrowser" : "agentSide.usingScreen")
            : stopped
              ? t("agentSide.screenOff")
              : line}
        </b>
        {using ? usingLine && <span>{usingLine}</span> : stopped && <span>{t("agentSide.screenOffHelp")}</span>}
      </p>
      <div className="dm-side__acts">
        {button === "help" ? (
          <Button size="sm" variant="primary" onClick={() => openComputer(agent.id)}>
            {t("agentComputer.help")}
          </Button>
        ) : button === "choose" ? (
          (managesAgent(agent) || agent.ownerUserId === me.user.id) && (
            <Button
              size="sm"
              onClick={() =>
                void navigate({
                  to: "/org/$orgId/agents/$agentId",
                  params: { orgId: org.id, agentId: agent.id },
                  search: { tab: "settings", sec: "computer" },
                })
              }
            >
              {t("agentComputer.choose")}
            </Button>
          )
        ) : takes ? (
          <>
            <Button size="sm" icon="pointer" loading={actions.takeover.isPending} onClick={takeControl}>
              {t("desktop.takeover")}
            </Button>
            <Button
              size="sm"
              iconOnly
              icon="eye"
              aria-label={watch}
              title={watch}
              onClick={() => openComputer(agent.id)}
            />
          </>
        ) : shows ? (
          <Button size="sm" icon="eye" onClick={() => openComputer(agent.id)}>
            {watch}
          </Button>
        ) : (
          // Nothing to show: the line says why, and the computer's cover the way out (try again, what to run there).
          state.kind === "unavailable" && (
            <Button size="sm" icon="computer" onClick={() => openComputer(agent.id)}>
              {t("agentComputer.open")}
            </Button>
          )
        )}
      </div>
    </Section>
  );
}

function RoutinesSection({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const routines = useRoutines(org.id);
  const mine = (routines.data ?? []).filter((r) => r.agentId === agent.id);
  if (mine.length === 0) return null;
  return (
    <Section
      title={t("agentPage.overview.routines")}
      count={mine.length}
      action={
        <Link to="/org/$orgId/routines" params={{ orgId: org.id }} className="ac-link dm-side__all">
          {t("agentSide.seeAll")}
        </Link>
      }
    >
      <ul className="dm-side__rows">
        {mine.slice(0, ROWS).map((r) => (
          <RoutineLine key={r.id} routine={r} />
        ))}
      </ul>
    </Section>
  );
}

/** Its name and when it runs; its switch is the routine's own, and read-only for who may not change it. */
function RoutineLine({ routine: r }: { routine: Routine }) {
  const { t } = useTranslation();
  const when = useWhen();
  const controls = useRoutineControls(r);
  const title = routineTitle(r);
  return (
    <li className="dm-side__row">
      <span className="dm-side__text">
        <b>{title}</b>
        <span>{when(r)}</span>
      </span>
      {!hasFired(r) && (
        <Switch
          checked={r.active}
          disabled={!r.canManage}
          onCheckedChange={controls.setActive}
          aria-label={t("routines.activeLabel", { name: title })}
        />
      )}
    </li>
  );
}

function ThinksSection({ agent }: { agent: Agent }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const thinks = useAgentThinks(agent);
  const detail = useAgentDetail(org.id, agent.id);
  const admin = managesAgent(agent);
  const owner = agent.ownerUserId ? dir.memberById.get(agent.ownerUserId) : undefined;
  const usage = useUsage(org.id);
  const used = detail.data?.budgetUsedPercent ?? 0;
  const spent = usage.data?.find((u) => u.agentId === agent.id)?.costUsd;
  const limit = detail.data?.monthlyBudgetUsd ?? detail.data?.defaultBudgetUsd;
  return (
    <Section title={t("agentSide.thinks")}>
      <dl className="dm-side__facts">
        {thinks?.text && (
          <div>
            <dt>{t("agentSide.thinksWith")}</dt>
            <dd>
              <ModelPickerButton agent={agent} size="row" />
              {agent.brain?.speed && ` · ${t("agentPage.work.brain.speeds.fast")}`}
            </dd>
          </div>
        )}
        <div>
          <dt>{t("agentSide.owner")}</dt>
          <dd>{owner?.name ?? t("newAgent.noOwnerOption")}</dd>
        </div>
        {detail.data && usageShown(agent.brain, used).budget && (
          <div>
            <dt>{t("agentSide.usage")}</dt>
            <dd className="ac-num">
              {admin && spent !== undefined && limit !== undefined
                ? t("agentSide.spentOf", {
                    spent: formatUsd(i18n.language, spent),
                    limit: usd(t, i18n.language, limit),
                  })
                : formatPercent(i18n.language, used)}
            </dd>
          </div>
        )}
      </dl>
    </Section>
  );
}

/** Today's start, where the reader is: what the agent finished "today". */
const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
};

/**
 * What the agent is doing now, in depth (the owner, 24 November 2026: "o que ele está fazendo agora de forma mais
 * deeply"): every task of his across the workspace (where, how it stands, how far its plan is, since when), the
 * returns he promised, his pace over the last hour and what he finished today. The task manager's own read (ADR 0128),
 * so it shows only what the reader may see. `except`: the run the pane already shows step by step.
 */
function AgentNow({ agent, except }: { agent: Agent; except?: string }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const view = useTaskManager(org.id, { since: startOfToday() }).data;
  if (!view) return null;
  const tasks = view.tasks.filter((x) => x.agentId === agent.id && x.runId !== except);
  const returns = (view.followUps ?? []).filter((x) => x.agentId === agent.id).slice(0, 3);
  const done = view.ended.filter((x) => x.agentId === agent.id);
  const pace = view.activity[agent.id] ?? [];
  const busy = pace.some((n) => n > 0);
  const where = (x: { channelKind: string; channelName: string | null }) =>
    x.channelKind === "dm" || !x.channelName ? t("agentSide.now.dm") : `#${x.channelName}`;
  const what = (x: {
    label: string | null;
    subject?: string | null;
    routine: { name: string } | null;
    channelKind: string;
    channelName: string | null;
  }) => {
    const own = x.subject?.trim() || x.label?.trim() || x.routine?.name;
    if (own) return own;
    // A DM with nothing to name it: "Conversa direta", never "Conversa em conversa direta".
    if (x.channelKind === "dm" || !x.channelName) {
      const dm = t("agentSide.now.dm");
      return dm.charAt(0).toLocaleUpperCase(i18n.language) + dm.slice(1);
    }
    return t("agentSide.now.conversation", { where: where(x) });
  };
  // Its place under its words, unless its words already say it.
  const placeOf = (x: Parameters<typeof what>[0]) =>
    what(x).toLowerCase().includes(where(x).toLowerCase()) ? [] : [where(x)];
  const time = (iso: string) => new Date(iso).toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" });
  const top = Math.max(1, ...pace);
  const paceBars = busy && (
    <div className="vd-now__pace" role="img" aria-label={t("agentSide.now.pace")}>
      <span className="vd-now__bars" aria-hidden="true">
        {pace.map((n, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: one bar per minute, always 60 in order
          <i key={i} style={{ height: `${Math.max(6, Math.round((n / top) * 100))}%` }} data-on={n > 0} />
        ))}
      </span>
      <small>{t("agentSide.now.pace")}</small>
    </div>
  );
  // Beside a run the pane already shows: only his other work, and his pace under it.
  if (except && tasks.length === 0 && returns.length === 0) {
    return paceBars ? <div className="vd-now__alone">{paceBars}</div> : null;
  }
  return (
    <>
      <Section title={except ? t("agentSide.now.alsoTitle") : t("agentSide.now.title")}>
        {tasks.length === 0 ? (
          !except && <p className="vd-muted">{t("agentSide.now.free")}</p>
        ) : (
          <ul className="dm-side__rows vd-now">
            {tasks.map((x) => {
              const since = x.startedAt ?? x.createdAt;
              return (
                <li key={x.runId} className="vd-now__task ac-iconline" data-state={x.status}>
                  <span className="vd-now__dot" aria-hidden="true" />
                  <span className="vd-now__text">
                    <b>{what(x)}</b>
                    <small>
                      {[
                        ...placeOf(x),
                        // A wait on its AI says what holds it (a spent quota, a provider down), never "waiting for a reply".
                        waitsFor(x) === "provider"
                          ? (taskWaitWords(t, i18n.language, x)?.state ?? "")
                          : t(`agentSide.now.status.${x.status}`),
                        relativeTime(t, i18n.language, since),
                      ].join(" · ")}
                    </small>
                    {x.plan && x.plan.total > 0 && (
                      <span className="vd-now__plan">
                        <span
                          className="vd-now__bar"
                          style={{ width: `${Math.round((x.plan.done / x.plan.total) * 100)}%` }}
                        />
                        <small>{t("agentSide.now.plan", { done: x.plan.done, total: x.plan.total })}</small>
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {returns.length > 0 && (
          <ul className="dm-side__rows vd-now">
            {returns.map((r) => (
              <li key={r.messageId} className="vd-now__task ac-iconline" data-state="return">
                <Icon name="clock" size={14} />
                <span className="vd-now__text">
                  <b>{r.about}</b>
                  <small>{t("agentSide.now.back", { where: where(r), time: time(r.at) })}</small>
                </span>
              </li>
            ))}
          </ul>
        )}
        {paceBars}
      </Section>
      {!except && done.length > 0 && (
        <Section title={t("agentSide.now.today")} count={done.length}>
          <ul className="dm-side__rows vd-now">
            {done.slice(0, 4).map((x) => (
              <li key={x.runId} className="vd-now__task ac-iconline" data-state={x.status}>
                <Icon name={x.status === "done" ? "check" : "close"} size={14} />
                <span className="vd-now__text">
                  <b>{what(x)}</b>
                  <small>{[...placeOf(x), time(x.finishedAt)].join(" · ")}</small>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

function TasksSection({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const issues = useIssues(org.id);
  const recent = (issues.data ?? [])
    .filter((i) => isAssignee(i, "agent", agent.id))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, ROWS);
  if (recent.length === 0) return null;
  return (
    <Section
      title={t("agentSide.tasks")}
      action={
        <Link to="/org/$orgId/issues" params={{ orgId: org.id }} className="ac-link dm-side__all">
          {t("agentSide.seeAll")}
        </Link>
      }
    >
      <ul className="dm-side__rows">
        {recent.map((i) => (
          <TaskLine key={i.id} issue={i} />
        ))}
      </ul>
    </Section>
  );
}

function TaskLine({ issue }: { issue: Issue }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  return (
    <li>
      <Link
        to="/org/$orgId/issues/$number"
        params={{ orgId: org.id, number: String(issue.number) }}
        className="dm-side__row dm-side__row--link"
      >
        <span className="dm-side__stage" data-status={issue.status}>
          <Icon name={STATUS_ICON[issue.status]} size={16} />
        </span>
        <span className="dm-side__text">
          <b>{issue.title}</b>
          <span>{t(`issues.status.${issue.status}`)}</span>
        </span>
      </Link>
    </li>
  );
}
