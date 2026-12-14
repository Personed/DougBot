import type {
  AgentBrainChain,
  AgentBrainInput,
  AiCockpitAgent,
  AiCockpitBatchInput,
  AiCockpitSimulateResult,
  AiSourcesPolicyConfig,
  ContextBrainSetting,
  MachineAccount,
  SimulationContext,
} from "@talos/client";
import {
  keys,
  useAiCockpit,
  useApi,
  useBatchAiCockpit,
  useGovernanceOverview,
  useSimulateAiCockpit,
  useUpdateGuardrailPolicies,
} from "@talos/client";
import { partitionAccountSlots } from "@talos/client/lib/ai-cockpit";
import { CONTEXT_LIMITS, contextSize } from "@talos/client/lib/context-limits";
import { errorText } from "@talos/client/lib/errors";
import { aiSourcesOf, canOpenGovernance } from "@talos/client/lib/governance";
import { shownName } from "@talos/client/lib/shown-name";
import { Button, Card, CardHeader, Checkbox, Field, PageHeader, Select, SettingRow, Switch } from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AccountSlotsCard, type BrainModelChoiceList } from "@/components/ai/AccountSlotsCard";
import { ChangeAiDialog } from "@/components/ai/ChangeAiDialog";
import { NoQuota } from "@/components/ai/NoQuota";
import { useConnectAi, useMayConnectAi } from "@/components/ConnectAi";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { PlanUsageCards } from "@/components/PlanUsage";
import { useDirectory } from "@/hooks/useDirectory";
import { accountName } from "@/lib/plan-usage";
import { useToast } from "@/lib/toast";
import "./ai-panel.css";

const KEEP = "__keep__";
const SAME = "__same__";
const API_ONLY = "__api__";
const FOLLOW_PRIMARY = "__follow_primary__";
const CONTEXT_MAX = "__max__";

type SlottedAccount = MachineAccount & { machineId: string; computer: string };

const slotAccountName = (t: TFunction, a: SlottedAccount) => accountName(t, { ...a, machineName: a.computer });

function contextBrainValue(setting: ContextBrainSetting | null | undefined): string {
  if (!setting) return SAME;
  if (setting.brain === "model") return API_ONLY;
  if (setting.account) return `acct:${setting.account}`;
  return SAME;
}

function buildContextOptions(
  t: TFunction,
  accounts: readonly SlottedAccount[],
  apiModel: string,
  current?: ContextBrainSetting | null,
): { value: string; label: string }[] {
  const opts: { value: string; label: string }[] = [{ value: SAME, label: t("aiCockpit.sameAsChat") }];
  for (const a of accounts) {
    if (a.accountRole === "paused") continue;
    opts.push({ value: `acct:${a.id}`, label: slotAccountName(t, a) });
  }
  opts.push({ value: API_ONLY, label: t("aiCockpit.ruleApiOnly", { model: apiModel }) });
  if (
    current &&
    current.brain !== "model" &&
    current.account &&
    !opts.some((o) => o.value === `acct:${current.account}`)
  ) {
    opts.push({
      value: `acct:${current.account}`,
      label: t("aiCockpit.ruleAccountPinned", { label: current.account }),
    });
  }
  return opts;
}

function resolveContextSetting(
  value: string,
  accounts: readonly SlottedAccount[],
  apiModel: string,
): ContextBrainSetting | null {
  if (value === SAME) return null;
  if (value === API_ONLY) {
    return { brain: "model", model: apiModel, account: null, effort: null };
  }
  if (value.startsWith("acct:")) {
    const id = value.slice(5);
    const acc = accounts.find((a) => a.id === id);
    if (!acc) return null;
    return { brain: acc.kind, model: null, account: acc.id, effort: null };
  }
  return null;
}

function agentRuleValue(agent: AiCockpitAgent): string {
  if (agent.brain === "model") return API_ONLY;
  if (agent.brainChain?.mode === "pinned" && agent.account) return `pinned:${agent.account}`;
  if (agent.brainChain?.mode === "queue" && agent.brainChain.followPrimary) return FOLLOW_PRIMARY;
  if (agent.account && agent.accountPinned) return `pinned:${agent.account}`;
  if (agent.account) return `queue:${agent.account}`;
  return FOLLOW_PRIMARY;
}

function buildRuleOptions(
  t: TFunction,
  accounts: readonly SlottedAccount[],
  primaryAccount: SlottedAccount | undefined,
  agent?: AiCockpitAgent,
): { value: string; label: string }[] {
  const opts: { value: string; label: string }[] = [];
  const allowPlans = agent ? agent.canUsePlans : true;
  if (allowPlans && primaryAccount) {
    opts.push({
      value: FOLLOW_PRIMARY,
      label:
        agent?.brainChain?.end === "api" && agent.brainChain.apiFallback?.model
          ? t("aiCockpit.ruleFollowWithApi", { model: agent.brainChain.apiFallback.model })
          : t("aiCockpit.ruleFollowPrimary"),
    });
  }
  if (allowPlans) {
    for (const a of accounts) {
      if ((a.accountRole ?? "queue") === "paused") continue;
      const label = slotAccountName(t, a);
      if ((a.accountRole ?? "queue") === "queue") {
        opts.push({ value: `queue:${a.id}`, label: t("aiCockpit.ruleAccountQueue", { label }) });
      }
      opts.push({ value: `pinned:${a.id}`, label: t("aiCockpit.ruleAccountPinned", { label }) });
    }
  }
  opts.push({
    value: API_ONLY,
    label: t("aiCockpit.ruleApiOnly", { model: agent?.apiModel ?? "API" }),
  });
  if (agent) {
    const current = agentRuleValue(agent);
    if (!opts.some((o) => o.value === current)) {
      if (current === FOLLOW_PRIMARY) {
        opts.unshift({ value: FOLLOW_PRIMARY, label: t("aiCockpit.ruleFollowPrimary") });
      } else {
        opts.unshift({
          value: current,
          label: accountName(t, {
            kind: agent.brain === "model" ? "claude_code" : agent.brain,
            label: agent.model ?? agent.brain,
            mine: true,
            machineName: agent.computer?.name ?? "",
          }),
        });
      }
    }
  }
  return opts;
}

function buildRulePatch(
  value: string,
  endMode: "stop" | "api",
  accounts: readonly SlottedAccount[],
  primaryAccount: SlottedAccount | undefined,
  apiModel: string,
): {
  chat: NonNullable<AiCockpitBatchInput["patch"]["chat"]>;
  brainChain: AgentBrainChain | null;
} {
  if (value === API_ONLY) {
    return { chat: { brain: "model" }, brainChain: null };
  }
  if (value === FOLLOW_PRIMARY) {
    const chain: AgentBrainChain = {
      mode: "queue",
      followPrimary: true,
      end: endMode,
      ...(endMode === "api" ? { apiFallback: { model: apiModel } } : {}),
    };
    return {
      chat: primaryAccount ? { brain: primaryAccount.kind, account: primaryAccount.id } : {},
      brainChain: chain,
    };
  }
  if (value.startsWith("pinned:")) {
    const accountId = value.slice(7);
    const acc = accounts.find((a) => a.id === accountId);
    if (!acc) return { chat: {}, brainChain: null };
    return {
      chat: { brain: acc.kind, account: acc.id },
      brainChain: { mode: "pinned" },
    };
  }
  if (value.startsWith("queue:")) {
    const accountId = value.slice(6);
    const acc = accounts.find((a) => a.id === accountId);
    if (!acc) return { chat: {}, brainChain: null };
    return {
      chat: { brain: acc.kind, account: acc.id },
      brainChain: {
        mode: "queue",
        followPrimary: false,
        end: endMode,
        ...(endMode === "api" ? { apiFallback: { model: apiModel } } : {}),
      },
    };
  }
  return { chat: {}, brainChain: null };
}

/**
 * Surgical AI Plans Cockpit (`/org/$orgId/ai`, `docs/adr/doug-0171-surgical-plan-control.md`): numbered account
 * slots (`Conta #1 · Titular`, `Reserva #1..#N`, `Isolada`, `Pausada`), per-account ceilings & workload guardrails,
 * live escalation ladder, and an Agent × Context matrix with multi-select batch editing.
 */
export function AiPanelPage({
  agentId,
  accountId,
  onDone,
}: {
  agentId?: string | undefined;
  accountId?: string | undefined;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const cockpit = useAiCockpit(org.id);
  const batchMutation = useBatchAiCockpit(org.id);
  const connectAi = useConnectAi();
  const mayConnect = useMayConnectAi();
  const showGovernance = canOpenGovernance(org);
  const governance = useGovernanceOverview(org.id, showGovernance);
  const updateGuardrails = useUpdateGuardrailPolicies(org.id);
  const simulator = useSimulateAiCockpit(org.id);

  const matrixHeadingId = useId();
  const selectAllId = useId();
  const aiSourcesHeadingId = useId();
  const simulatorHeadingId = useId();
  const blockPaidId = useId();
  const allowSubsId = useId();
  const allowFreeId = useId();

  const [pickedAgentId, setPickedAgentId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [savingAgentId, setSavingAgentId] = useState<string | null>(null);
  const [batchRule, setBatchRule] = useState<string>(KEEP);
  const [batchRoutine, setBatchRoutine] = useState<string>(KEEP);
  const [batchHandoff, setBatchHandoff] = useState<string>(KEEP);
  const [batchContext, setBatchContext] = useState<string>(KEEP);
  const [simAgentId, setSimAgentId] = useState<string>("");
  const [simContext, setSimContext] = useState<SimulationContext>("chat");
  const [simResult, setSimResult] = useState<AiCockpitSimulateResult | null>(null);

  const modalAgentId = pickedAgentId ?? agentId ?? null;
  const modalAgent = modalAgentId ? dir.agents.find((a) => a.id === modalAgentId) : undefined;

  const accounts = cockpit.data?.accounts ?? [];
  const myAccounts = accounts.filter((a) => a.mine);
  const queueSlots = partitionAccountSlots(myAccounts).queue;
  const primaryAccount = queueSlots[0]?.account;

  const modelOptionsByKind: BrainModelChoiceList = {};
  for (const ag of cockpit.data?.agents ?? []) {
    for (const opt of ag.options) {
      if (opt.kind !== "model" && opt.models.length > 0 && !modelOptionsByKind[opt.kind]) {
        modelOptionsByKind[opt.kind] = opt.models.map((m) => ({ value: m.value, label: m.label }));
      }
    }
  }

  const agents = cockpit.data?.agents ?? [];
  const editableIds = agents.filter((a) => a.canEdit).map((a) => a.agentId);
  const allSelected = editableIds.length > 0 && editableIds.every((id) => selectedIds.has(id));
  const someSelected = !allSelected && editableIds.some((id) => selectedIds.has(id));
  const hasBatchPatch = batchRule !== KEEP || batchRoutine !== KEEP || batchHandoff !== KEEP || batchContext !== KEEP;

  const invalidateCockpit = () => {
    void qc.invalidateQueries({ queryKey: keys.aiCockpit(org.id) });
    void qc.invalidateQueries({ queryKey: keys.agents(org.id) });
    void qc.invalidateQueries({ queryKey: keys.aiStatus(org.id) });
  };

  const toggleAll = (checked: boolean) => {
    setSelectedIds(checked ? new Set(editableIds) : new Set());
  };

  const toggleOne = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const saveAgentUpdate = async (agent: AiCockpitAgent, input: AgentBrainInput) => {
    setSavingAgentId(agent.agentId);
    try {
      await api.agents.setBrain(org.id, agent.agentId, agent.rightHand ? { ...input, scope: "workspace" } : input);
      invalidateCockpit();
    } catch (err) {
      toast.show(errorText(t, err));
    } finally {
      setSavingAgentId(null);
    }
  };

  const handleBatchApply = async () => {
    if (selectedIds.size === 0 || !hasBatchPatch) return;
    const ids = [...selectedIds];
    const firstAgent = agents.find((a) => selectedIds.has(a.agentId));
    const fallbackApiModel = firstAgent?.apiModel ?? "claude-sonnet-5-5";
    const patch: AiCockpitBatchInput["patch"] = {};
    if (batchRule !== KEEP) {
      const resolved = buildRulePatch(batchRule, "stop", myAccounts, primaryAccount, fallbackApiModel);
      if (Object.keys(resolved.chat).length > 0) patch.chat = resolved.chat;
      patch.brainChain = resolved.brainChain;
    }
    if (batchRoutine !== KEEP) {
      patch.routineBrain = resolveContextSetting(batchRoutine, myAccounts, fallbackApiModel);
    }
    if (batchHandoff !== KEEP) {
      patch.handoffBrain = resolveContextSetting(batchHandoff, myAccounts, fallbackApiModel);
    }
    if (batchContext !== KEEP) {
      patch.contextTokens = batchContext === CONTEXT_MAX ? null : Number(batchContext);
    }
    try {
      const result = await batchMutation.mutateAsync({ agentIds: ids, patch });
      invalidateCockpit();
      setBatchRule(KEEP);
      setBatchRoutine(KEEP);
      setBatchHandoff(KEEP);
      setBatchContext(KEEP);
      toast.show(t("aiCockpit.batchSaved", { count: result.updatedIds.length }));
    } catch (err) {
      toast.show(errorText(t, err));
    }
  };

  const batchRuleOptions = [{ value: KEEP, label: "—" }, ...buildRuleOptions(t, myAccounts, primaryAccount)];
  const batchContextBrainOptions = [
    { value: KEEP, label: "—" },
    ...buildContextOptions(t, myAccounts, agents[0]?.apiModel ?? "API"),
  ];
  const batchContextLimitOptions = [
    { value: KEEP, label: "—" },
    { value: CONTEXT_MAX, label: t("aiCockpit.contextMax") },
    ...CONTEXT_LIMITS.map((tokens) => ({
      value: String(tokens),
      label: t("aiCockpit.contextLimitValue", { k: contextSize(tokens).replace(/K$/i, "") }),
    })),
  ];

  const aiSources = aiSourcesOf(governance.data?.config);
  const canEditAiSources = Boolean(governance.data?.canEdit);
  const effectiveSimAgentId =
    simAgentId && agents.some((a) => a.agentId === simAgentId) ? simAgentId : (agents[0]?.agentId ?? "");

  const updateAiSources = (patch: Partial<AiSourcesPolicyConfig>) => {
    if (!canEditAiSources || updateGuardrails.isPending) return;
    updateGuardrails.mutate(
      { aiSources: { ...aiSources, ...patch } },
      {
        onSuccess: () => toast.show(t("aiCockpit.aiSources.saved")),
        onError: (err) => toast.show(errorText(t, err), "error"),
      },
    );
  };

  const runSimulation = () => {
    if (!effectiveSimAgentId || simulator.isPending) return;
    simulator.mutate(
      { agentId: effectiveSimAgentId, context: simContext },
      {
        onSuccess: (res) => setSimResult(res),
        onError: (err) => toast.show(errorText(t, err), "error"),
      },
    );
  };

  const simOutcomeLabel = (outcome: AiCockpitSimulateResult["outcome"]) =>
    outcome === "ready"
      ? t("aiCockpit.simulator.outcomeReady")
      : outcome === "stand_in"
        ? t("aiCockpit.simulator.outcomeStandIn")
        : outcome === "waiting"
          ? t("aiCockpit.simulator.outcomeWaiting")
          : t("aiCockpit.simulator.outcomeBlocked");

  const simSourceLabel = (source: AiCockpitSimulateResult["source"]) =>
    source === "subscription"
      ? t("aiCockpit.simulator.sourceSubscription")
      : source === "free_model"
        ? t("aiCockpit.simulator.sourceFreeModel")
        : source === "paid_api"
          ? t("aiCockpit.simulator.sourcePaidApi")
          : source === "house_ai"
            ? t("aiCockpit.simulator.sourceHouseAi")
            : t("aiCockpit.simulator.sourceNone");

  const simReasonLabel = (reason: string) => {
    const key = `aiCockpit.simulator.reasons.${reason}`;
    return t(key, { defaultValue: t("aiCockpit.simulator.reasons.no_ai_available") });
  };

  return (
    <div className="page aip">
      <PageHeader
        title={t("aiCockpit.title")}
        meta={t("aiCockpit.subtitle")}
        actions={
          <div className="aip-head-acts">
            <Button asChild size="sm">
              <Link to="/org/$orgId/settings/$section" params={{ orgId: org.id, section: "usage" }}>
                {t("aiPanel.usage")}
              </Link>
            </Button>
            {mayConnect && connectAi && (
              <Button size="sm" variant="primary" icon="plus" onClick={() => connectAi.open({})}>
                {t("aiCockpit.connectAccount")}
              </Button>
            )}
          </div>
        }
      />

      <NoQuota />

      {cockpit.isPending ? (
        <LoadingList count={4} avatar={false} />
      ) : cockpit.error || !cockpit.data ? (
        <ErrorState onRetry={() => void cockpit.refetch()} />
      ) : (
        <>
          <AccountSlotsCard data={cockpit.data} modelOptionsByKind={modelOptionsByKind} focusAccountId={accountId} />
          <PlanUsageCards focusAccountId={accountId} />

          {showGovernance && governance.data && (
            <Card padded aria-labelledby={aiSourcesHeadingId}>
              <CardHeader
                id={aiSourcesHeadingId}
                icon="shield"
                title={t("aiCockpit.aiSources.title")}
                subtitle={t("aiCockpit.aiSources.subtitle")}
              />
              <div className="aip-sources">
                <SettingRow
                  title={t("aiCockpit.aiSources.blockPaidApis")}
                  htmlFor={blockPaidId}
                  hint={{
                    name: t("common.about", { label: t("aiCockpit.aiSources.blockPaidApis") }),
                    text: t("aiCockpit.aiSources.blockPaidApisText"),
                  }}
                >
                  <Switch
                    id={blockPaidId}
                    checked={aiSources.blockPaidApis}
                    disabled={!canEditAiSources || updateGuardrails.isPending}
                    onCheckedChange={(on) => updateAiSources({ blockPaidApis: on })}
                  />
                </SettingRow>
                <SettingRow
                  title={t("aiCockpit.aiSources.allowSubscriptions")}
                  htmlFor={allowSubsId}
                  hint={{
                    name: t("common.about", { label: t("aiCockpit.aiSources.allowSubscriptions") }),
                    text: t("aiCockpit.aiSources.allowSubscriptionsText"),
                  }}
                >
                  <Switch
                    id={allowSubsId}
                    checked={aiSources.allowSubscriptions}
                    disabled={!canEditAiSources || updateGuardrails.isPending}
                    onCheckedChange={(on) => updateAiSources({ allowSubscriptions: on })}
                  />
                </SettingRow>
                <SettingRow
                  title={t("aiCockpit.aiSources.allowFreeModels")}
                  htmlFor={allowFreeId}
                  hint={{
                    name: t("common.about", { label: t("aiCockpit.aiSources.allowFreeModels") }),
                    text: t("aiCockpit.aiSources.allowFreeModelsText"),
                  }}
                >
                  <Switch
                    id={allowFreeId}
                    checked={aiSources.allowFreeModels}
                    disabled={!canEditAiSources || updateGuardrails.isPending}
                    onCheckedChange={(on) => updateAiSources({ allowFreeModels: on })}
                  />
                </SettingRow>
              </div>
            </Card>
          )}

          {agents.length > 0 && (
            <Card padded aria-labelledby={simulatorHeadingId}>
              <CardHeader
                id={simulatorHeadingId}
                icon="search"
                title={t("aiCockpit.simulator.title")}
                subtitle={t("aiCockpit.simulator.subtitle")}
              />
              <div className="aip-sim">
                <div className="aip-sim__controls">
                  <Field label={t("aiCockpit.simulator.agentLabel")}>
                    <Select
                      size="sm"
                      aria-label={t("aiCockpit.simulator.agentLabel")}
                      value={effectiveSimAgentId}
                      options={agents.map((a) => ({ value: a.agentId, label: shownName(a.name) }))}
                      onValueChange={(nextId) => {
                        setSimAgentId(nextId);
                        setSimResult(null);
                      }}
                    />
                  </Field>
                  <Field label={t("aiCockpit.simulator.contextLabel")}>
                    <Select<SimulationContext>
                      size="sm"
                      aria-label={t("aiCockpit.simulator.contextLabel")}
                      value={simContext}
                      options={[
                        { value: "chat", label: t("aiCockpit.simulator.contextChat") },
                        { value: "routine", label: t("aiCockpit.simulator.contextRoutine") },
                        { value: "handoff", label: t("aiCockpit.simulator.contextHandoff") },
                      ]}
                      onValueChange={(nextCtx) => {
                        setSimContext(nextCtx);
                        setSimResult(null);
                      }}
                    />
                  </Field>
                  <div className="aip-sim__action">
                    <Button
                      size="sm"
                      variant="primary"
                      loading={simulator.isPending}
                      disabled={!effectiveSimAgentId || simulator.isPending}
                      onClick={runSimulation}
                    >
                      {simulator.isPending ? t("aiCockpit.simulator.running") : t("aiCockpit.simulator.run")}
                    </Button>
                  </div>
                </div>

                {simResult && (
                  <div className="aip-sim__result" role="status">
                    <div className="aip-sim__summary">
                      <span className="aip-sim__pill" data-outcome={simResult.outcome}>
                        {simOutcomeLabel(simResult.outcome)}
                      </span>
                      <span className="slots-tag">{simSourceLabel(simResult.source)}</span>
                      <span className="aip-sim__reason">{simReasonLabel(simResult.reason)}</span>
                    </div>

                    {(simResult.accountLabel || simResult.model || simResult.provider) && (
                      <dl className="aip-sim__facts">
                        {simResult.accountLabel && (
                          <div>
                            <dt>{t("aiCockpit.simulator.resultAccount")}</dt>
                            <dd>{simResult.accountLabel}</dd>
                          </div>
                        )}
                        {simResult.provider && (
                          <div>
                            <dt>{t("aiCockpit.simulator.resultProvider")}</dt>
                            <dd>{simResult.provider}</dd>
                          </div>
                        )}
                        {simResult.model && (
                          <div>
                            <dt>{t("aiCockpit.simulator.resultModel")}</dt>
                            <dd>
                              <code className="ac-inlinecode">{simResult.model}</code>
                            </dd>
                          </div>
                        )}
                        {simResult.effort && (
                          <div>
                            <dt>{t("aiCockpit.simulator.resultEffort")}</dt>
                            <dd>{simResult.effort}</dd>
                          </div>
                        )}
                        {simResult.machineName && (
                          <div>
                            <dt>{t("aiCockpit.simulator.resultComputer")}</dt>
                            <dd>{simResult.machineName}</dd>
                          </div>
                        )}
                      </dl>
                    )}

                    <div className="aip-sim__steps-wrap">
                      <p className="aip-sim__steps-title">{t("aiCockpit.simulator.stepsTitle")}</p>
                      {simResult.chainSteps.length === 0 ? (
                        <p className="aip-sim__empty">{t("aiCockpit.simulator.stepsEmpty")}</p>
                      ) : (
                        <ol className="aip-sim__steps">
                          {simResult.chainSteps.map((step) => (
                            <li
                              key={`${step.slotIndex}-${step.accountId ?? step.accountLabel}`}
                              className="aip-sim__step"
                            >
                              <span className="aip-sim__step-idx">#{step.slotIndex}</span>
                              <div className="aip-sim__step-main">
                                <b>{step.accountLabel}</b>
                                <span className="aip-sim__step-meta">
                                  {[
                                    step.model,
                                    step.machineName,
                                    step.usedPercent !== null
                                      ? step.ceilingPercent !== null
                                        ? t("aiCockpit.simulator.usageCeiling", {
                                            used: Math.round(step.usedPercent),
                                            ceiling: step.ceilingPercent,
                                          })
                                        : t("aiCockpit.simulator.usageOnly", { used: Math.round(step.usedPercent) })
                                      : null,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </span>
                              </div>
                              <span className="aip-sim__step-status" data-status={step.status}>
                                {t(`aiCockpit.simulator.status.${step.status}`)}
                              </span>
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </Card>
          )}

          <Card padded aria-labelledby={matrixHeadingId}>
            <CardHeader
              id={matrixHeadingId}
              title={t("aiCockpit.matrixTitle")}
              action={
                editableIds.length > 0 ? (
                  <label htmlFor={selectAllId} className="aip-selall">
                    <Checkbox
                      id={selectAllId}
                      checked={allSelected ? true : someSelected ? "indeterminate" : false}
                      onCheckedChange={toggleAll}
                    />
                    <span>{t("aiCockpit.selectAll")}</span>
                  </label>
                ) : undefined
              }
            />

            {selectedIds.size > 0 && (
              <section className="aip-batch" aria-label={t("aiCockpit.selectedCount", { count: selectedIds.size })}>
                <div className="aip-batch__top">
                  <span className="aip-batch__count">{t("aiCockpit.selectedCount", { count: selectedIds.size })}</span>
                  <div className="aip-batch__acts">
                    <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>
                      {t("aiCockpit.batchClear")}
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!hasBatchPatch || batchMutation.isPending}
                      onClick={() => void handleBatchApply()}
                    >
                      {t("aiCockpit.batchApply", { count: selectedIds.size })}
                    </Button>
                  </div>
                </div>
                <div className="aip-batch__fields">
                  <Field label={t("aiCockpit.batchRuleLabel")}>
                    <Select size="sm" value={batchRule} options={batchRuleOptions} onValueChange={setBatchRule} />
                  </Field>
                  <Field label={t("aiCockpit.batchRoutineLabel")}>
                    <Select
                      size="sm"
                      value={batchRoutine}
                      options={batchContextBrainOptions}
                      onValueChange={setBatchRoutine}
                    />
                  </Field>
                  <Field label={t("aiCockpit.batchHandoffLabel")}>
                    <Select
                      size="sm"
                      value={batchHandoff}
                      options={batchContextBrainOptions}
                      onValueChange={setBatchHandoff}
                    />
                  </Field>
                  <Field label={t("aiCockpit.batchContextLabel")}>
                    <Select
                      size="sm"
                      value={batchContext}
                      options={batchContextLimitOptions}
                      onValueChange={setBatchContext}
                    />
                  </Field>
                </div>
              </section>
            )}

            <ul className="aip-matrix">
              {agents.map((agent) => {
                const saving = savingAgentId === agent.agentId;
                const ruleVal = agentRuleValue(agent);
                const ruleOpts = buildRuleOptions(t, myAccounts, primaryAccount, agent);
                const showEndMode = agent.brain !== "model" && !ruleVal.startsWith("pinned:");
                const endMode: "stop" | "api" = agent.brainChain?.end === "api" ? "api" : "stop";
                const routineVal = contextBrainValue(agent.routineBrain);
                const routineOpts = buildContextOptions(t, myAccounts, agent.apiModel, agent.routineBrain);
                const handoffVal = contextBrainValue(agent.handoffBrain);
                const handoffOpts = buildContextOptions(t, myAccounts, agent.apiModel, agent.handoffBrain);
                const displayName = shownName(agent.name);

                return (
                  <li key={agent.agentId} className="aip-agent" data-agent-id={agent.agentId}>
                    <div className="aip-agent__head">
                      <div className="aip-agent__id">
                        <Checkbox
                          aria-label={displayName}
                          checked={selectedIds.has(agent.agentId)}
                          disabled={!agent.canEdit}
                          onCheckedChange={(checked) => toggleOne(agent.agentId, checked)}
                        />
                        <AgentAvatar agentId={agent.agentId} name={displayName} size="sm" />
                        <div className="aip-agent__meta">
                          <Link
                            className="aip-who"
                            to="/org/$orgId/agents/$agentId"
                            params={{ orgId: org.id, agentId: agent.agentId }}
                          >
                            <b>{displayName}</b>
                          </Link>
                          {agent.role && <span className="aip-agent__role">{agent.role}</span>}
                        </div>
                      </div>
                      <div className="aip-agent__badges">
                        <span className="slots-tag">{t("aiCockpit.routinesBadge", { count: agent.routineCount })}</span>
                        {agent.routineOverrideCount > 0 && (
                          <span className="slots-tag">
                            {t("aiCockpit.routinesOverridesNote", { count: agent.routineOverrideCount })}
                          </span>
                        )}
                        {agent.canEdit && (
                          <Button size="sm" onClick={() => setPickedAgentId(agent.agentId)}>
                            {t("aiCockpit.advancedDialog")}
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="aip-agent__grid">
                      <Field label={t("aiCockpit.colChain")}>
                        <Select
                          size="sm"
                          aria-label={`${displayName} · ${t("aiCockpit.colChain")}`}
                          value={ruleVal}
                          disabled={!agent.canEdit || saving}
                          options={ruleOpts}
                          onValueChange={(nextRule) => {
                            const patch = buildRulePatch(nextRule, endMode, myAccounts, primaryAccount, agent.apiModel);
                            void saveAgentUpdate(agent, {
                              ...(patch.chat.brain !== undefined ? { brain: patch.chat.brain } : {}),
                              ...(patch.chat.account !== undefined ? { account: patch.chat.account } : {}),
                              brainChain: patch.brainChain,
                            });
                          }}
                        />
                      </Field>

                      {showEndMode && (
                        <Field label={t("aiCockpit.endModeLabel")}>
                          <Select
                            size="sm"
                            aria-label={`${displayName} · ${t("aiCockpit.endModeLabel")}`}
                            value={endMode}
                            disabled={!agent.canEdit || saving}
                            options={[
                              { value: "stop", label: t("aiCockpit.endModeStop") },
                              { value: "api", label: t("aiCockpit.endModeApi") },
                            ]}
                            onValueChange={(nextEnd) => {
                              const { apiFallback: _prevFallback, ...baseChain } = agent.brainChain ?? {
                                mode: "queue" as const,
                                followPrimary: ruleVal === FOLLOW_PRIMARY,
                              };
                              void saveAgentUpdate(agent, {
                                brainChain: {
                                  ...baseChain,
                                  end: nextEnd as "stop" | "api",
                                  ...(nextEnd === "api" ? { apiFallback: { model: agent.apiModel } } : {}),
                                },
                              });
                            }}
                          />
                        </Field>
                      )}

                      <Field label={t("aiCockpit.colRoutines")}>
                        <Select
                          size="sm"
                          aria-label={`${displayName} · ${t("aiCockpit.colRoutines")}`}
                          value={routineVal}
                          disabled={!agent.canEdit || saving}
                          options={routineOpts}
                          onValueChange={(value) =>
                            void saveAgentUpdate(agent, {
                              routineBrain: resolveContextSetting(value, myAccounts, agent.apiModel),
                            })
                          }
                        />
                      </Field>

                      <Field label={t("aiCockpit.colHandoffs")}>
                        <Select
                          size="sm"
                          aria-label={`${displayName} · ${t("aiCockpit.colHandoffs")}`}
                          value={handoffVal}
                          disabled={!agent.canEdit || saving}
                          options={handoffOpts}
                          onValueChange={(value) =>
                            void saveAgentUpdate(agent, {
                              handoffBrain: resolveContextSetting(value, myAccounts, agent.apiModel),
                            })
                          }
                        />
                      </Field>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        </>
      )}

      {modalAgent && (
        <ChangeAiDialog
          agent={modalAgent}
          onClose={() => {
            setPickedAgentId(null);
            if (agentId) onDone();
            invalidateCockpit();
          }}
        />
      )}
    </div>
  );
}
