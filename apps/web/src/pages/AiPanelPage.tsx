import type { Agent } from "@talos/client";
import { useAiLimits, useAiStatus } from "@talos/client";
import { aiLimitWords } from "@talos/client/lib/ai-limits";
import { listsAgent, managesAgent } from "@talos/client/lib/audience";
import { mayChangeAi } from "@talos/client/lib/brain-picker";
import { agentGrammar } from "@talos/client/lib/grammar";
import { isRightHand } from "@talos/client/lib/right-hand";
import { Button, Card, EmptyState, GroupHeading, PageHeader } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ChangeAiDialog } from "@/components/ai/ChangeAiDialog";
import { ModelPickerButton } from "@/components/ai/ModelPicker";
import { NoQuota } from "@/components/ai/NoQuota";
import { StandInOrderCard } from "@/components/ai/StandInOrder";
import { LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { PlanUsageCards } from "@/components/PlanUsage";
import { useDirectory } from "@/hooks/useDirectory";
import "./ai-panel.css";

/**
 * Painel de IA (docs/adr/doug-0017-agents-lean.md): the place to change an agent's AI on purpose and to look after the
 * AI accounts. "Quem usa o quê": each agent with what it thinks with (the full picker on its chip) and "Trocar a IA"
 * by intent; then the accounts, as Configurações › IA e uso lists them, and the backup order. `agent` opens that
 * agent's change at once (its page's IA row, Ctrl+K).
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
        title={t("aiPanel.title")}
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
                      aria-label={t("aiPanel.dialog.title", agentGrammar(a.name))}
                      onClick={() => setChanging(a)}
                    >
                      {t("aiPanel.change")}
                    </Button>
                  )}
                </div>
              );
            })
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
          key={open.id}
          agent={open}
          onClose={() => {
            setChanging(null);
            if (asked) onDone();
          }}
        />
      )}
    </div>
  );
}
