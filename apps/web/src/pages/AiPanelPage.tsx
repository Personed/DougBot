import type { Agent } from "@talos/client";
import { useAiLimits, useAiStatus } from "@talos/client";
import { aiLimitWords } from "@talos/client/lib/ai-limits";
import { listsAgent, managesAgent } from "@talos/client/lib/audience";
import { mayChangeAi } from "@talos/client/lib/brain-picker";
import { agentGrammar } from "@talos/client/lib/grammar";
import { isRightHand } from "@talos/client/lib/right-hand";
import { Button, Card, EmptyState, GroupHeading, PageHeader } from "@talos/ui";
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
  agentId?: string;
  accountId?: string;
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  // Asked with the page, so every chip says at once whether its agent has an AI.
  const status = useAiStatus(org.id).data;
  const limits = useAiLimits(org.id).data;
  const paused = new Set(limits?.alerts.flatMap((a) => a.agents.map(({ id }) => id)));
  const alert = limits?.alerts.find((a) => a.accountId === accountId);
  const alertText = alert ? aiLimitWords(t, i18n.language, alert) : null;
  const agents = dir.agents.filter((a) => listsAgent(org, a));
  // The right hand stays on top: its "Trocar" changes the workspace's AI, each person's own is set in its conversation.
  const ordered = [...agents.filter(isRightHand), ...agents.filter((a) => !isRightHand(a))];
  ordered.sort((a, b) => Number(paused.has(b.id)) - Number(paused.has(a.id)));
  const [changing, setChanging] = useState<Agent | null>(null);
  const asked = agentId ? dir.agentById.get(agentId) : undefined;
  const open = changing ?? asked ?? null;
  return (
    <div className="page aip">
      <PageHeader
        title={t("aiCockpit.title")}
        meta={t("aiCockpit.subtitle")}
        actions={
          <Button asChild>
            <Link to="/org/$orgId/settings/$section" params={{ orgId: org.id, section: "usage" }}>
              {t("ux.accountsLimits")}
            </Link>
          </Button>
        }
      />

      <NoQuota />
      {alertText && (
        <Card role="status">
          <b>{alertText.title}</b>
          <p className="muted">{alertText.sub}</p>
          {alert?.until && (
            <time dateTime={alert.until}>
              {new Intl.DateTimeFormat(i18n.language, {
                year: "numeric",
                month: "short",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                timeZone: "UTC",
                timeZoneName: "short",
              }).format(new Date(alert.until))}
            </time>
          )}
        </Card>
      )}
      <section className="aip-group" aria-labelledby="aip-uses">
        <GroupHeading id="aip-uses" title={t("aiPanel.uses")} count={dir.loading ? undefined : ordered.length} />
        <Card className="aip-list">
          {dir.loading ? (
            <LoadingList count={4} />
          ) : ordered.length === 0 ? (
            <EmptyState icon="agent">{t("aiPanel.noAgents")}</EmptyState>
          ) : (
            ordered.map((a) => {
              const picks = mayChangeAi(a, me.user.id, managesAgent(a));
              return (
                <div key={a.id} className="aip-row">
                  <Link to="/org/$orgId/agents/$agentId" params={{ orgId: org.id, agentId: a.id }} className="aip-who">
                    <AgentAvatar agentId={a.id} size="sm" name={a.name} />
                    <b className="aip-who__text">{a.name}</b>
                  </Link>
                  <span className="aip-role muted">
                    {paused.has(a.id) || status?.agents.find((s) => s.agentId === a.id)?.state === "no_ai"
                      ? t("noAi.chip")
                      : a.role}
                  </span>
                  <span className="aip-model">
                    <ModelPickerButton agent={a} size="row" />
                  </span>
                  {picks && (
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
        </Card>
      </section>
      <section className="aip-group" aria-labelledby="aip-accounts">
        <GroupHeading id="aip-accounts" title={t("aiPanel.accounts")} />
        <PlanUsageCards focusAccountId={accountId} />
        <StandInOrderCard />
      </section>
      {open && (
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
