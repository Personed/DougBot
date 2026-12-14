import {
  type BrainEffortSetting,
  keys,
  type Mission,
  type RondaSchedule,
  useAgentBrain,
  useAgentPlanUsage,
  useAgentSkills,
  useApi,
  useCheckMachineMcps,
  useCompactConversation,
  useConnections,
  useContextStatus,
  useConversationUsage,
  useMachineMcps,
  useMissionControl,
  useMissionList,
  useRonda,
  useRoutineAction,
  useRoutines,
  useSetRonda,
  useSkills,
} from "@talos/client";
import { effortLevelsOf, viewSpeedFits } from "@talos/client/lib/brain-advanced";
import { CONTEXT_LIMITS, type ContextLimit } from "@talos/client/lib/context-limits";
import { errorText } from "@talos/client/lib/errors";
import { formatInt, formatTokensShort } from "@talos/client/lib/format";
import { isOpenMission } from "@talos/client/lib/missions";
import { formatUsageUsd, usageDetail, usageHasData } from "@talos/client/lib/usage";
import { Button, Icon, type IconName, Skeleton } from "@talos/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import "@/components/missions/missions.css";
import "@/components/slash-command-card.css";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { PlanWindows } from "@/pages/agent/brain/pieces";

export type SlashEphemeralState =
  | { kind: "context"; agentId?: string }
  | { kind: "mcp"; agentId?: string; filter?: string }
  | { kind: "watch"; agentId?: string }
  | { kind: "usage"; agentId?: string }
  | { kind: "cost"; agentId?: string }
  | { kind: "effort"; agentId?: string }
  | { kind: "skills"; agentId?: string; filter?: string }
  | { kind: "goal"; agentId?: string };

const CARD_ICON: Record<SlashEphemeralState["kind"], IconName> = {
  context: "layers",
  mcp: "plug",
  watch: "clock",
  usage: "database",
  cost: "database",
  effort: "bolt",
  skills: "sparkle",
  goal: "flag",
};

const RONDA_SCHEDULES: readonly RondaSchedule[] = ["off", "daily", "three_daily", "hourly"];

const CARD_TITLE: Record<SlashEphemeralState["kind"], string> = {
  context: "slashCard.context.title",
  mcp: "slashCard.mcp.title",
  watch: "slashCard.watch.title",
  usage: "slashCard.usage.title",
  cost: "slashCard.cost.title",
  effort: "slashCard.effort.title",
  skills: "slashCard.skills.title",
  goal: "slashCard.goal.title",
};

export function SlashCommandCard({
  state,
  channelId,
  threadId,
  homeMission,
  onClose,
  onInsert,
  onReloadSkills,
}: {
  state: SlashEphemeralState;
  channelId: string;
  threadId?: string | null;
  homeMission?: Mission | null;
  onClose: () => void;
  onInsert: (text: string) => void;
  onReloadSkills: () => void;
}) {
  const { t } = useTranslation();
  const titleByKind: Record<SlashEphemeralState["kind"], string> = {
    context: t("slashCard.context.title"),
    mcp: t("slashCard.mcp.title"),
    watch: t("slashCard.watch.title"),
    usage: t("slashCard.usage.title"),
    cost: t("slashCard.cost.title"),
    effort: t("slashCard.effort.title"),
    skills: t("slashCard.skills.title"),
    goal: t("slashCard.goal.title"),
  };
  const title = titleByKind[state.kind];
  return (
    <section className="mi-card mi-ephemeral sc-card" aria-label={title} data-card-title-key={CARD_TITLE[state.kind]}>
      <div className="mi-ephemeral__head">
        <Icon name={CARD_ICON[state.kind]} size={16} />
        <b>{title}</b>
        <Button size="sm" variant="ghost" iconOnly icon="close" aria-label={t("common.close")} onClick={onClose} />
      </div>
      <div className="sc-card__body">
        {state.kind === "context" && <ContextPanel channelId={channelId} threadId={threadId} agentId={state.agentId} />}
        {state.kind === "mcp" && <McpPanel agentId={state.agentId} filter={state.filter} />}
        {state.kind === "watch" && <WatchPanel agentId={state.agentId} />}
        {state.kind === "usage" && <UsagePanel channelId={channelId} threadId={threadId} agentId={state.agentId} />}
        {state.kind === "cost" && <CostPanel channelId={channelId} threadId={threadId} />}
        {state.kind === "effort" && <EffortPanel agentId={state.agentId} />}
        {state.kind === "skills" && (
          <SkillsPanel
            agentId={state.agentId}
            filter={state.filter}
            onInsert={(slug) => {
              onInsert(`/skill:${slug} `);
              onClose();
            }}
            onReload={onReloadSkills}
          />
        )}
        {state.kind === "goal" && (
          <GoalPanel homeMission={homeMission ?? null} agentId={state.agentId} onClose={onClose} />
        )}
      </div>
      <p className="mi-ephemeral__foot">{t("missions.ephemeral.onlyYou")}</p>
    </section>
  );
}

function ContextPanel({
  channelId,
  threadId,
  agentId,
}: {
  channelId: string;
  threadId?: string | null;
  agentId?: string;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const status = useContextStatus(org.id, channelId, { threadId: threadId ?? null, agentId: agentId ?? null });
  const compact = useCompactConversation(org.id, channelId);
  const resolvedAgentId = status.data?.agent?.id ?? agentId;
  const brain = useAgentBrain(org.id, resolvedAgentId ?? "", Boolean(resolvedAgentId));
  const saveBrain = useMutation({
    mutationFn: (patch: { autoCompact?: boolean; contextTokens?: ContextLimit | null }) =>
      api.agents.setBrain(org.id, resolvedAgentId as string, patch),
    onSuccess: () => {
      if (resolvedAgentId) {
        void qc.invalidateQueries({ queryKey: keys.agentBrain(org.id, resolvedAgentId) });
      }
      void qc.invalidateQueries({ queryKey: ["org", org.id, "channel", channelId, "context-status"] });
    },
    onError: (err) => toast.show(errorText(t, err), "error"),
  });

  if (status.isLoading && !status.data) return <Skeleton width="75%" />;
  const data = status.data;
  if (!data) return <p className="sc-card__meta">{t("slashCard.context.empty")}</p>;
  const session = data.session;
  const agent = data.agent;
  const pct = session?.percent ?? null;
  const canEdit = Boolean(resolvedAgentId && brain.data?.canEdit);
  const autoOn = agent?.autoCompact !== false;
  const currentLimit = (brain.data?.contextTokens ?? agent?.contextTokens ?? null) as ContextLimit | null;

  return (
    <>
      {agent && (
        <div className="sc-card__meta">
          <b>{agent.name}</b>
          <span>@{agent.handle}</span>
          <span>·</span>
          <span>{agent.model ?? agent.brain}</span>
        </div>
      )}
      {session ? (
        <>
          <div className="sc-card__meta sc-card__num">
            {session.usedTokens !== null && session.effectiveWindowTokens !== null
              ? t("slashCard.context.occupancy", {
                  used: formatTokensShort(t, i18n.language, session.usedTokens),
                  window: formatTokensShort(t, i18n.language, session.effectiveWindowTokens),
                  percent: pct ?? 0,
                })
              : t("slashCard.context.activeSession", { provider: session.provider })}
          </div>
          {pct !== null && (
            <div className="sc-card__bar" aria-hidden="true">
              <div
                className="sc-card__fill"
                data-warn={pct >= 70 && pct < 85 ? "" : undefined}
                data-high={pct >= 85 ? "" : undefined}
                style={{ width: `${Math.min(100, Math.max(2, pct))}%` } as CSSProperties}
              />
            </div>
          )}
          {session.compactionStoppedReason && (
            <div className="sc-card__meta">
              <Icon name="alert" size={14} />
              <span>{t("slashCard.context.pausedBrake")}</span>
            </div>
          )}
        </>
      ) : (
        <div className="sc-card__meta">
          {t("slashCard.context.messageCount", { count: data.conversation.messageCount })}
        </div>
      )}
      <div className="sc-card__meta">
        <span>
          {t("slashCard.context.autoCompactState", {
            state: autoOn ? t("slashCard.common.on") : t("slashCard.common.off"),
          })}
        </span>
        {session?.compactionPending && (
          <>
            <span>·</span>
            <span>{t("slashCard.context.pending")}</span>
          </>
        )}
      </div>
      {data.conversation.summary && <p className="sc-card__quote">{data.conversation.summary.content}</p>}
      <div className="sc-card__actions">
        <Button
          size="sm"
          variant="primary"
          loading={compact.isPending}
          onClick={() =>
            compact.mutate(
              { threadId: threadId ?? null, agentId: resolvedAgentId ?? null },
              {
                onSuccess: (res) => toast.show(t(`composer.slash.toast.compact.${res.mode}`)),
                onError: (err) => toast.show(errorText(t, err), "error"),
              },
            )
          }
        >
          {t("slashCard.context.compactNow")}
        </Button>
        {canEdit && (
          <Button
            size="sm"
            variant="ghost"
            loading={saveBrain.isPending}
            onClick={() => saveBrain.mutate({ autoCompact: !autoOn })}
          >
            {autoOn ? t("slashCard.context.turnOffAuto") : t("slashCard.context.turnOnAuto")}
          </Button>
        )}
        {canEdit &&
          ([null, ...CONTEXT_LIMITS] as (ContextLimit | null)[]).map((limit) => (
            <Button
              key={limit ?? "auto"}
              size="sm"
              variant={currentLimit === limit ? "default" : "ghost"}
              disabled={saveBrain.isPending}
              onClick={() => saveBrain.mutate({ contextTokens: limit })}
            >
              {limit ? formatTokensShort(t, i18n.language, limit) : t("slashCard.context.windowAuto")}
            </Button>
          ))}
      </div>
    </>
  );
}

function McpPanel({ agentId, filter }: { agentId?: string; filter?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const connections = useConnections(org.id);
  const brain = useAgentBrain(org.id, agentId ?? "", Boolean(agentId));
  const machineId = brain.data?.computer?.machineId ?? null;
  const cliMcps = useMachineMcps(org.id, machineId);
  const check = useCheckMachineMcps(org.id, machineId);
  const needle = (filter ?? "").trim().toLowerCase();

  if (connections.isLoading && !connections.data) return <Skeleton width="70%" />;
  const conns = (connections.data ?? []).filter(
    (c) => !needle || c.label.toLowerCase().includes(needle) || c.connector.toLowerCase().includes(needle),
  );
  const cliServers = (cliMcps.data?.snapshot?.engines ?? [])
    .flatMap((engine) => engine.servers.map((s) => ({ ...s, engine: engine.engine })))
    .filter((s) => !needle || s.name.toLowerCase().includes(needle) || s.engine.toLowerCase().includes(needle));

  return (
    <>
      {conns.length === 0 && cliServers.length === 0 ? (
        <p className="sc-card__meta">{t("slashCard.mcp.empty")}</p>
      ) : (
        <ul>
          {conns.map((c) => (
            <li key={c.id}>
              <div className="sc-card__row">
                <div className="sc-card__row-main">
                  <b>{c.label || c.connector}</b>
                  <span>{c.connector}</span>
                </div>
                <small>
                  {c.status === "needs_reconnect" ? t("slashCard.mcp.reconnect") : t("slashCard.mcp.active")}
                </small>
              </div>
            </li>
          ))}
          {cliServers.map((s) => (
            <li key={`${s.engine}:${s.id}`}>
              <div className="sc-card__row">
                <div className="sc-card__row-main">
                  <b>{s.name}</b>
                  <span>{`${s.engine} · ${s.target}`}</span>
                </div>
                <small>{s.status}</small>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="sc-card__actions">
        {machineId && (
          <Button
            size="sm"
            variant="ghost"
            icon="refresh"
            loading={check.isPending}
            onClick={() => check.mutate(undefined)}
          >
            {t("slashCard.mcp.refresh")}
          </Button>
        )}
        <Button size="sm" variant="ghost" asChild>
          <Link
            to="/org/$orgId/settings/$section"
            params={{ orgId: org.id, section: machineId ? "mcps" : "connections" }}
          >
            {t("slashCard.mcp.manage")}
          </Link>
        </Button>
      </div>
    </>
  );
}

function WatchPanel({ agentId }: { agentId?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const ronda = useRonda(org.id, agentId ?? "");
  const setRonda = useSetRonda(org.id, agentId ?? "");
  const routines = useRoutines(org.id);
  const act = useRoutineAction(org.id);

  if (routines.isLoading && !routines.data) return <Skeleton width="70%" />;
  const list = (routines.data ?? []).filter((r) => !agentId || r.agentId === agentId);
  const currentSchedule = ronda.data?.schedule ?? "off";

  return (
    <>
      {agentId && (
        <div className="sc-card__actions">
          <span className="sc-card__meta">{t("slashCard.watch.ronda")}</span>
          {RONDA_SCHEDULES.map((schedule) => (
            <Button
              key={schedule}
              size="sm"
              variant={currentSchedule === schedule ? "default" : "ghost"}
              disabled={setRonda.isPending}
              onClick={() =>
                setRonda.mutate(
                  { schedule },
                  {
                    onSuccess: () =>
                      toast.show(
                        t("composer.slash.toast.watchRonda", { schedule: t(`slashCard.watch.schedule.${schedule}`) }),
                      ),
                    onError: (err) => toast.show(errorText(t, err), "error"),
                  },
                )
              }
            >
              {t(`slashCard.watch.schedule.${schedule}`)}
            </Button>
          ))}
        </div>
      )}
      {list.length === 0 ? (
        <p className="sc-card__meta">{t("slashCard.watch.emptyRoutines")}</p>
      ) : (
        <ul>
          {list.slice(0, 6).map((r) => (
            <li key={r.id}>
              <div className="sc-card__row">
                <div className="sc-card__row-main">
                  <b>{r.name}</b>
                  <span>{r.active ? t("slashCard.watch.active") : t("slashCard.watch.paused")}</span>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={act.isPending}
                  onClick={() => act.mutate({ type: "active", id: r.id, active: !r.active })}
                >
                  {r.active ? t("slashCard.watch.pause") : t("slashCard.watch.resume")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="sc-card__actions">
        <Button size="sm" variant="ghost" asChild>
          <Link to="/org/$orgId/routines" params={{ orgId: org.id }}>
            {t("slashCard.watch.openRoutines")}
          </Link>
        </Button>
      </div>
    </>
  );
}

function UsagePanel({
  channelId,
  threadId,
  agentId,
}: {
  channelId: string;
  threadId?: string | null;
  agentId?: string;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const plan = useAgentPlanUsage(org.id, agentId ?? "");
  const conv = useConversationUsage(org.id, channelId, threadId);

  if ((agentId && plan.isLoading) || conv.isLoading) return <Skeleton width="70%" />;
  const hasConv = usageHasData(conv.data);
  const current = plan.data?.current;

  return (
    <>
      {current?.usage && <PlanWindows usage={current.usage} provider={current.provider} />}
      {plan.data && (
        <div className="sc-card__meta sc-card__num">
          {t("slashCard.usage.monthTotal", {
            tokens: formatTokensShort(t, i18n.language, plan.data.tokens),
          })}
        </div>
      )}
      {hasConv && conv.data && (
        <div className="sc-card__meta sc-card__num">
          {t("slashCard.usage.conversationTotal", {
            tokens: formatTokensShort(t, i18n.language, conv.data.tokens),
          })}
        </div>
      )}
      {!current && !hasConv && !plan.data && <p className="sc-card__meta">{t("slashCard.usage.empty")}</p>}
    </>
  );
}

function CostPanel({ channelId, threadId }: { channelId: string; threadId?: string | null }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const conv = useConversationUsage(org.id, channelId, threadId);

  if (conv.isLoading && !conv.data) return <Skeleton width="65%" />;
  const data = conv.data;
  if (!data || !usageHasData(data)) return <p className="sc-card__meta">{t("slashCard.cost.empty")}</p>;
  const parts = usageDetail(t, i18n.language, data);
  const money =
    data.costUsd === null
      ? null
      : data.estimated
        ? t("peopleUsage.meter.approx", { amount: formatUsageUsd(i18n.language, data.costUsd) })
        : formatUsageUsd(i18n.language, data.costUsd);

  return (
    <>
      <div className="sc-card__meta sc-card__num">
        <b>{formatTokensShort(t, i18n.language, data.tokens)}</b>
        <span>{t("usageViews.tokens", { tokens: formatInt(i18n.language, data.tokens) })}</span>
        {money && (
          <>
            <span>·</span>
            <b>{money}</b>
          </>
        )}
      </div>
      <ul>
        {parts.map((part) => (
          <li key={`${part.label}:${part.value}`}>
            <div className="sc-card__row">
              <span>{part.label}</span>
              <small className="sc-card__num">{part.value}</small>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function EffortPanel({ agentId }: { agentId?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const brain = useAgentBrain(org.id, agentId ?? "", Boolean(agentId));
  const save = useMutation({
    mutationFn: (patch: { effort?: BrainEffortSetting | null; speed?: "standard" | "fast" }) =>
      api.agents.setBrain(org.id, agentId as string, patch),
    onSuccess: () => {
      if (agentId) void qc.invalidateQueries({ queryKey: keys.agentBrain(org.id, agentId) });
    },
    onError: (err) => toast.show(errorText(t, err), "error"),
  });

  if (!agentId) return <p className="sc-card__meta">{t("slashCard.common.noAgent")}</p>;
  if (brain.isLoading && !brain.data) return <Skeleton width="65%" />;
  const data = brain.data;
  if (!data) return <p className="sc-card__meta">{t("slashCard.common.noAgent")}</p>;
  const levels = effortLevelsOf(data.brain);
  const current = data.effort ?? "auto";
  const fitsFast = viewSpeedFits(data);

  return (
    <>
      <div className="sc-card__actions">
        {(["auto", ...levels] as const).map((level) => (
          <Button
            key={level}
            size="sm"
            variant={current === level ? "primary" : "ghost"}
            disabled={!data.canEdit || save.isPending}
            onClick={() => save.mutate({ effort: level === "auto" ? "auto" : level })}
          >
            {t(`slashCard.effort.levels.${level}`)}
          </Button>
        ))}
      </div>
      {fitsFast && (
        <div className="sc-card__actions">
          <Button
            size="sm"
            variant={data.speed === "fast" ? "default" : "ghost"}
            disabled={!data.canEdit || save.isPending}
            onClick={() => save.mutate({ speed: data.speed === "fast" ? "standard" : "fast" })}
          >
            {data.speed === "fast" ? t("slashCard.effort.fastOn") : t("slashCard.effort.fastOff")}
          </Button>
        </div>
      )}
    </>
  );
}

function SkillsPanel({
  agentId,
  filter,
  onInsert,
  onReload,
}: {
  agentId?: string;
  filter?: string;
  onInsert: (slug: string) => void;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const agentSkills = useAgentSkills(org.id, agentId ?? "", Boolean(agentId));
  const orgSkills = useSkills(org.id, !agentId);
  const raw = agentId ? (agentSkills.data ?? []).filter((s) => s.enabled) : (orgSkills.data ?? []);
  const needle = (filter ?? "").trim().toLowerCase();
  const filtered = raw.filter(
    (s) => !needle || s.name.toLowerCase().includes(needle) || s.description.toLowerCase().includes(needle),
  );

  if ((agentId && agentSkills.isLoading && !agentSkills.data) || (!agentId && orgSkills.isLoading && !orgSkills.data)) {
    return <Skeleton width="70%" />;
  }

  return (
    <>
      {filtered.length === 0 ? (
        <p className="sc-card__meta">{t("slashCard.skills.empty")}</p>
      ) : (
        <ul>
          {filtered.slice(0, 8).map((s) => (
            <li key={s.id}>
              <div className="sc-card__row">
                <div className="sc-card__row-main">
                  <b>${s.name}</b>
                  <span>{s.description}</span>
                </div>
                <Button size="sm" variant="ghost" onClick={() => onInsert(s.name)}>
                  {t("slashCard.skills.use")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="sc-card__actions">
        <Button size="sm" variant="ghost" icon="refresh" onClick={onReload}>
          {t("slashCard.skills.reload")}
        </Button>
      </div>
    </>
  );
}

function GoalPanel({
  homeMission,
  agentId,
  onClose,
}: {
  homeMission: Mission | null;
  agentId?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const control = useMissionControl(org.id);
  const openList = useMissionList(org.id, { status: "open" }, !homeMission);
  const relevant = (openList.data?.missions ?? []).filter(
    (m) => isOpenMission(m) && (!agentId || m.agentId === agentId),
  );

  if (homeMission) {
    return (
      <>
        <p className="sc-card__quote">{homeMission.goal}</p>
        <div className="sc-card__actions">
          {homeMission.canAct && homeMission.status === "active" && (
            <Button
              size="sm"
              variant="ghost"
              loading={control.isPending}
              onClick={() =>
                control.mutate(
                  { missionId: homeMission.id, action: "pause" },
                  {
                    onSuccess: () => toast.show(t("missions.toast.pause")),
                    onError: (e) => toast.show(errorText(t, e), "error"),
                  },
                )
              }
            >
              {t("slashCard.goal.pause")}
            </Button>
          )}
          {homeMission.canAct && homeMission.status === "paused" && (
            <Button
              size="sm"
              variant="primary"
              loading={control.isPending}
              onClick={() =>
                control.mutate(
                  { missionId: homeMission.id, action: "resume" },
                  {
                    onSuccess: () => toast.show(t("missions.toast.resume")),
                    onError: (e) => toast.show(errorText(t, e), "error"),
                  },
                )
              }
            >
              {t("slashCard.goal.resume")}
            </Button>
          )}
          {homeMission.canAct && homeMission.status !== "proposed" && (
            <Button
              size="sm"
              variant="ghost"
              loading={control.isPending}
              onClick={() =>
                control.mutate(
                  { missionId: homeMission.id, action: "stop" },
                  {
                    onSuccess: (out) => toast.show(t("missions.toast.stopped", { count: out.canceledTasks ?? 0 })),
                    onError: (e) => toast.show(errorText(t, e), "error"),
                  },
                )
              }
            >
              {t("slashCard.goal.stop")}
            </Button>
          )}
        </div>
      </>
    );
  }

  if (openList.isLoading && !openList.data) return <Skeleton width="70%" />;
  return relevant.length === 0 ? (
    <p className="sc-card__meta">{t("slashCard.goal.empty")}</p>
  ) : (
    <ul>
      {relevant.slice(0, 5).map((m) => (
        <li key={m.id}>
          <div className="sc-card__row">
            <div className="sc-card__row-main">
              <b>{m.title}</b>
              <span>{m.goal}</span>
            </div>
            <Button size="sm" variant="ghost" asChild>
              <Link
                to="/org/$orgId/threads/$threadId"
                params={{ orgId: org.id, threadId: m.threadId }}
                onClick={onClose}
              >
                {t("slashCard.goal.open")}
              </Link>
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}
