import {
  type GovernanceAgentLevel,
  type GovernanceBrakesSummary,
  type GovernanceOverview,
  type OrgApprovalRuleView,
  useOrgApprovalRules,
  useRemoveOrgApprovalRule,
  useSetAgentPause,
} from "@talos/client";
import { approvalRuleServer, approvalRuleWords } from "@talos/client/lib/approval-words";
import { errorText } from "@talos/client/lib/errors";
import { formatShortDate } from "@talos/client/lib/format";
import { can } from "@talos/client/lib/permissions";
import { Button, Card, CardHeader, Chip, Dialog, DialogBody, DialogFooter, EmptyState, Input } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { WorkspaceApprovalsRow } from "@/components/ApprovalsLevelDialog";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { PauseDialog } from "./OverviewTab";

/** A search over the agents' list once it is long enough to need one. */
const SEARCH_FROM = 8;

/**
 * Governança › Aprovações (docs/adr/doug-0136-guardrails-and-governance.md): the workspace's level, every agent's own
 * with its pause, every "Aprovar sempre" rule in one list, and the agents with brakes of their own (ADR 0131).
 */
export function ApprovalsTab({ overview }: { overview: GovernanceOverview }) {
  return (
    <>
      <WorkspaceDefaultCard overview={overview} />
      <AgentsCard overview={overview} />
      <RulesCard overview={overview} />
      <BrakesCard brakes={overview.brakesSummary} />
    </>
  );
}

function WorkspaceDefaultCard({ overview }: { overview: GovernanceOverview }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  return (
    <Card aria-labelledby="gov-default">
      <CardHeader
        id="gov-default"
        icon="approve"
        title={t("governance.approvals.workspaceDefault")}
        subtitle={t("governance.approvals.workspaceDefaultText")}
      />
      <div className="settings-rows">
        {/* Who may set it changes it there; anyone else reads the level that applies. */}
        {can(org, "administrator") ? (
          <WorkspaceApprovalsRow />
        ) : (
          <div className="settings-row ac-actrow">
            <div className="settings-row__text ac-actrow__text">
              <span className="settings-row__label">{t("approvalsLevel.title")}</span>
            </div>
            <div className="settings-row__control">
              <span className="settings-row__value">{t(`approvalsLevel.${overview.approvalsDefault}.title`)}</span>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

function AgentsCard({ overview }: { overview: GovernanceOverview }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const setPause = useSetAgentPause(org.id);
  const [query, setQuery] = useState("");
  const [asking, setAsking] = useState<GovernanceAgentLevel | null>(null);
  const q = query.trim().toLowerCase();
  const agents = q
    ? overview.agentLevels.filter((a) => a.name.toLowerCase().includes(q) || a.handle.toLowerCase().includes(q))
    : overview.agentLevels;
  const failed = (err: unknown) => toast.show(errorText(t, err), "error");
  const done = (count: number) => {
    if (count > 0) toast.show(t("governance.killSwitch.canceledRuns", { count }), "info");
  };
  return (
    <Card aria-labelledby="gov-agents">
      <CardHeader id="gov-agents" icon="agent" title={t("governance.approvals.agents")} />
      {overview.agentLevels.length >= SEARCH_FROM && (
        <Input
          type="search"
          value={query}
          aria-label={t("governance.agents.search")}
          placeholder={t("governance.agents.search")}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {agents.length === 0 ? (
        <EmptyState icon="agent" size="inline">
          {t("governance.agents.empty")}
        </EmptyState>
      ) : (
        <ul className="gov-list" aria-label={t("governance.approvals.agents")}>
          {agents.map((a) => (
            <li key={a.id} className="gov-list__row" data-agent={a.id}>
              <span className="gov-list__text">
                <Link
                  className="gov-list__name ac-link"
                  to="/org/$orgId/agents/$agentId"
                  params={{ orgId: org.id, agentId: a.id }}
                >
                  {a.name}
                </Link>
                <span className="gov-list__meta">
                  {t(`approvalsLevel.${a.effectiveLevel}.title`)} ·{" "}
                  {t(a.approvalsLevelOwn ? "governance.approvals.own" : "governance.approvals.inherited")}
                </span>
              </span>
              <span className="gov-list__chips">
                {a.effectiveLevel === "never" && <Chip tone="waiting">{t("governance.approvals.neverAskBadge")}</Chip>}
                {a.paused && <Chip tone="waiting">{t("governance.agents.paused")}</Chip>}
              </span>
              {overview.canManageAgents && (
                <Button
                  size="sm"
                  disabled={setPause.isPending}
                  onClick={() =>
                    a.paused
                      ? setPause.mutate(
                          { agentId: a.id, paused: false },
                          { onSuccess: (r) => done(r.canceledRuns), onError: failed },
                        )
                      : setAsking(a)
                  }
                >
                  {t(a.paused ? "governance.agents.resume" : "governance.agents.pause")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <PauseDialog
        open={asking !== null}
        title={t("governance.killSwitch.confirm.agentTitle", { name: asking?.name ?? "" })}
        description={t("governance.killSwitch.confirm.agentText", { name: asking?.name ?? "" })}
        saving={setPause.isPending}
        onClose={() => setAsking(null)}
        onConfirm={(reason, cancelRunning) => {
          if (!asking) return;
          setPause.mutate(
            { agentId: asking.id, paused: true, reason: reason.trim() || null, cancelRunning },
            {
              onSuccess: (r) => {
                setAsking(null);
                done(r.canceledRuns);
              },
              onError: failed,
            },
          );
        }}
      />
    </Card>
  );
}

function RulesCard({ overview }: { overview: GovernanceOverview }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const rules = useOrgApprovalRules(org.id, overview.canApproveActions || overview.canManageAgents);
  const remove = useRemoveOrgApprovalRule(org.id);
  const [revoking, setRevoking] = useState<OrgApprovalRuleView | null>(null);
  if (!overview.canApproveActions && !overview.canManageAgents) return null;
  const list = rules.data ?? [];
  const what = (rule: OrgApprovalRuleView) => approvalRuleWords(t, rule);
  return (
    <Card aria-labelledby="gov-rules">
      <CardHeader
        id="gov-rules"
        icon="check"
        title={t("governance.approvals.rules.title")}
        subtitle={t("governance.approvals.rules.lead")}
      />
      {rules.isPending ? (
        <LoadingList count={2} avatar={false} />
      ) : rules.isError ? (
        <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState icon="check" size="inline">
          {t("governance.approvals.rules.empty")}
        </EmptyState>
      ) : (
        <ul className="gov-list" aria-label={t("governance.approvals.rules.title")}>
          {list.map((rule) => (
            <li key={rule.id} className="gov-list__row" data-rule={rule.id}>
              <span className="gov-list__text">
                <span className="gov-list__name">{rule.agentName}</span>
                <span className="gov-list__meta">
                  {approvalRuleServer(t, rule)} · <span title={rule.action || rule.tool}>{what(rule)}</span>
                </span>
                <span className="gov-list__meta">
                  {formatShortDate(i18n.language, rule.createdAt)}
                  {rule.createdByName && <> · {t("governance.approvals.rules.by", { name: rule.createdByName })}</>}
                </span>
              </span>
              {overview.canManageAgents && (
                <Button size="sm" onClick={() => setRevoking(rule)}>
                  {t("governance.approvals.rules.revoke")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={t("governance.approvals.rules.revokeTitle")}
        closeLabel={t("common.close")}
        width={440}
      >
        <DialogBody>
          <p>
            {revoking &&
              t("governance.approvals.rules.revokeText", { agent: revoking.agentName, tool: what(revoking) })}
          </p>
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => setRevoking(null)} disabled={remove.isPending}>
            {t("governance.killSwitch.confirm.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              revoking &&
              remove.mutate(revoking.id, {
                onSuccess: () => {
                  setRevoking(null);
                  toast.show(t("governance.approvals.rules.revoked"));
                },
                onError: (err) => toast.show(errorText(t, err), "error"),
              })
            }
          >
            {t("governance.approvals.rules.revoke")}
          </Button>
        </DialogFooter>
      </Dialog>
    </Card>
  );
}

const callWords = { all: "brakes.callAll", some: "brakes.callSome", none: "brakes.callNone" } as const;

function BrakesCard({ brakes }: { brakes: GovernanceBrakesSummary[] }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const costly = (v: string) => (v === "ask" ? t("brakes.costlyAsk") : v === "go" ? t("brakes.costlyGo") : null);
  const calls = (v: string) => (v in callWords ? t(callWords[v as keyof typeof callWords]) : null);
  return (
    <Card aria-labelledby="gov-brakes">
      <CardHeader
        id="gov-brakes"
        icon="stop"
        title={t("governance.approvals.brakes.title")}
        subtitle={t("governance.approvals.brakes.lead")}
      />
      {brakes.length === 0 ? (
        <EmptyState icon="stop" size="inline">
          {t("governance.approvals.brakes.empty")}
        </EmptyState>
      ) : (
        <ul className="gov-list" aria-label={t("governance.approvals.brakes.title")}>
          {brakes.map((b) => {
            const facts = [
              costly(b.costly) && `${t("governance.approvals.brakes.costly")}: ${costly(b.costly)}`,
              `${t("governance.approvals.brakes.maxUnrequested")}: ${b.maxUnrequested}`,
              `${t("governance.approvals.brakes.maxPrsPerHour")}: ${b.maxPrsPerHour}`,
              calls(b.callAgents) && `${t("governance.approvals.brakes.callAgents")}: ${calls(b.callAgents)}`,
              b.project && `${t("governance.approvals.brakes.project")}: ${b.project}`,
            ].filter(Boolean);
            return (
              <li key={b.agentId} className="gov-list__row">
                <span className="gov-list__text">
                  <Link
                    className="gov-list__name ac-link"
                    to="/org/$orgId/agents/$agentId"
                    params={{ orgId: org.id, agentId: b.agentId }}
                    search={{ tab: "settings" }}
                  >
                    {b.name}
                  </Link>
                  <span className="gov-list__meta">{facts.join(" · ")}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
