import {
  type AiDataClass,
  type AiRiskTierShown,
  type AiSystemSummary,
  historyRow,
  needsAssessment,
  sharePercent,
  sortedSystems,
  useAiDataFlows,
  useAiInventory,
  useAiOversight,
  useAiQuestionnaire,
  useAiSystem,
  useAssessAgent,
} from "@talos/client/lib/ai-governance";
import { auditSentence } from "@talos/client/lib/audit";
import { errorText } from "@talos/client/lib/errors";
import { formatShortDate } from "@talos/client/lib/format";
import { providerLabel } from "@talos/client/lib/providers";
import {
  Button,
  Card,
  CardHeader,
  Checkbox,
  Chip,
  type ChipTone,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
} from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

const TIER_TONE: Record<AiRiskTierShown, ChipTone> = {
  high: "waiting",
  medium: "neutral",
  low: "done",
  unassessed: "info",
};

/**
 * Governança › Inventário (docs/adr/doug-0152-auditable-ai-governance.md, part 2): every agent as an AI system with
 * its model, key, reach, owner and risk, its impact assessment, how much a person decided and which providers served
 * which data. Read from the tables as they are; who may assess an agent is who manages it, which the server checks.
 */
export function InventoryTab() {
  return (
    <>
      <SystemsCard />
      <OversightCard />
      <DataFlowsCard />
    </>
  );
}

function SystemsCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const inventory = useAiInventory(org.id);
  const [open, setOpen] = useState<string | null>(null);
  const [assessing, setAssessing] = useState<AiSystemSummary | null>(null);
  const classes = (list: AiDataClass[]) => list.map((c) => t(`aiGov.classes.${c}`)).join(", ");
  return (
    <Card aria-labelledby="aigov-systems">
      <CardHeader
        id="aigov-systems"
        icon="agent"
        title={t("aiGov.inventory.title")}
        subtitle={t("aiGov.inventory.lead")}
      />
      {inventory.isPending ? (
        <LoadingList count={3} avatar={false} />
      ) : inventory.isError ? (
        <ErrorState error={inventory.error} onRetry={() => void inventory.refetch()} />
      ) : inventory.data.systems.length === 0 ? (
        <EmptyState icon="agent" size="inline">
          {t("aiGov.inventory.empty")}
        </EmptyState>
      ) : (
        <ul className="gov-list" aria-label={t("aiGov.inventory.title")}>
          {sortedSystems(inventory.data.systems).map((s) => (
            <li key={s.agentId} className="gov-list__row" data-agent={s.agentId}>
              <span className="gov-list__text">
                <Button variant="link" className="gov-list__name aigov-name" onClick={() => setOpen(s.agentId)}>
                  {s.name}
                </Button>
                <span className="gov-list__meta">
                  {[s.provider ? providerLabel(s.provider) : null, s.model, t(`aiGov.credential.${s.credentialSource}`)]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <span className="gov-list__meta">
                  {s.dataClasses.length > 0 ? classes(s.dataClasses) : t("aiGov.inventory.noData")}
                </span>
              </span>
              <span className="gov-list__chips">
                <Chip tone={TIER_TONE[s.riskTier]}>{t(`aiGov.tier.${s.riskTier}`)}</Chip>
                {s.assessment?.overdue && <Chip tone="waiting">{t("aiGov.inventory.overdue")}</Chip>}
                {s.assessment?.reachGrew && <Chip tone="info">{t("aiGov.inventory.reachGrew")}</Chip>}
              </span>
              <Button size="sm" onClick={() => setAssessing(s)}>
                {t(needsAssessment(s) ? "aiGov.assess.start" : "aiGov.assess.again")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <SystemDialog agentId={open} onClose={() => setOpen(null)} />
      {assessing && <AssessDialog system={assessing} onClose={() => setAssessing(null)} />}
    </Card>
  );
}

/** One agent's card: every fact the inventory holds and its change history, newest first. */
function SystemDialog({ agentId, onClose }: { agentId: string | null; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const card = useAiSystem(org.id, agentId);
  const s = card.data;
  const facts = s
    ? [
        { key: "provider", label: t("aiGov.card.provider"), value: s.provider ? providerLabel(s.provider) : "—" },
        { key: "model", label: t("aiGov.card.model"), value: s.model ?? "—" },
        { key: "brain", label: t("aiGov.card.brain"), value: t(`aiGov.brain.${s.brain}`) },
        { key: "key", label: t("aiGov.card.credential"), value: t(`aiGov.credential.${s.credentialSource}`) },
        { key: "owner", label: t("aiGov.card.owner"), value: s.owner?.name ?? t("aiGov.card.noOwner") },
        { key: "asks", label: t("aiGov.card.approvals"), value: t(`approvalsLevel.${s.approvals.level}.title`) },
        { key: "tier", label: t("aiGov.card.tier"), value: t(`aiGov.tier.${s.riskTier}`) },
        {
          key: "review",
          label: t("aiGov.card.lastReview"),
          value: s.lastReviewAt ? formatShortDate(i18n.language, s.lastReviewAt) : t("aiGov.card.never"),
        },
      ]
    : [];
  return (
    <Dialog
      open={agentId !== null}
      onOpenChange={(next) => !next && onClose()}
      title={s?.name ?? t("aiGov.inventory.title")}
      closeLabel={t("common.close")}
      width={600}
    >
      <DialogBody>
        {card.isPending ? (
          <LoadingList count={3} avatar={false} />
        ) : card.isError || !s ? (
          <ErrorState error={card.error} onRetry={() => void card.refetch()} />
        ) : (
          <div className="aigov-card">
            <dl className="gov-facts aigov-facts">
              {facts.map((f) => (
                <div key={f.key} className="gov-facts__item">
                  <dt>{f.label}</dt>
                  <dd>{f.value}</dd>
                </div>
              ))}
            </dl>
            {s.approvals.level === "never" && (
              <p className="aigov-note">
                {s.approvals.neverAskReason
                  ? t("aiGov.card.neverAskReason", { reason: s.approvals.neverAskReason })
                  : t("aiGov.card.neverAskNoReason")}
              </p>
            )}
            <section aria-labelledby="aigov-reach">
              <h3 id="aigov-reach" className="aigov-sub">
                {t("aiGov.card.reach")}
              </h3>
              {s.connections.length === 0 && s.builtinScopes.length === 0 ? (
                <p className="aigov-note">{t("aiGov.card.noReach")}</p>
              ) : (
                <ul className="gov-list">
                  {s.connections.map((c) => (
                    <li key={c.connectionId} className="gov-list__row">
                      <span className="gov-list__text">
                        <span className="gov-list__name">{c.label}</span>
                        <span className="gov-list__meta">
                          {c.classes.map((x) => t(`aiGov.classes.${x}`)).join(", ") || t("aiGov.classes.other")}
                        </span>
                      </span>
                      {c.revoked && <Chip tone="waiting">{t("aiGov.card.revoked")}</Chip>}
                    </li>
                  ))}
                  {s.builtinScopes.length > 0 && (
                    <li className="gov-list__row">
                      <span className="gov-list__text">
                        <span className="gov-list__name">{t("aiGov.card.builtin")}</span>
                        <span className="gov-list__meta">{s.builtinScopes.join(", ")}</span>
                      </span>
                    </li>
                  )}
                </ul>
              )}
            </section>
            <section aria-labelledby="aigov-history">
              <h3 id="aigov-history" className="aigov-sub">
                {t("aiGov.card.history")}
              </h3>
              {s.history.length === 0 ? (
                <p className="aigov-note">{t("aiGov.card.noHistory")}</p>
              ) : (
                <ul className="gov-list">
                  {s.history.map((h) => {
                    const said = auditSentence(t, historyRow(h, s.agentId), i18n.language);
                    return (
                      <li key={h.id} className="gov-list__row">
                        <span className="gov-list__text">
                          <span className="gov-list__meta">
                            {said.name && <b>{said.name} </b>}
                            {said.text}
                          </span>
                        </span>
                        <span className="gov-list__time">{formatShortDate(i18n.language, h.at)}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            {agentId && (
              <Link
                className="ac-link"
                to="/org/$orgId/agents/$agentId"
                params={{ orgId: org.id, agentId }}
                search={{ tab: "settings" }}
              >
                {t("aiGov.card.openAgent")}
              </Link>
            )}
          </div>
        )}
      </DialogBody>
    </Dialog>
  );
}

/** The impact assessment: each question a yes or a no; the server scores the tier. */
function AssessDialog({ system, onClose }: { system: AiSystemSummary; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const questionnaire = useAiQuestionnaire(org.id);
  const assess = useAssessAgent(org.id);
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const base = useId();
  const questions = questionnaire.data?.questions ?? [];
  const save = () => {
    const all = Object.fromEntries(questions.map((q) => [q.id, answers[q.id] === true]));
    assess.mutate(
      { agentId: system.agentId, answers: all },
      {
        onSuccess: (a) => {
          toast.show(t("aiGov.assess.saved", { name: system.name, tier: t(`aiGov.tier.${a.riskTier}`) }));
          onClose();
        },
        onError: (err) => toast.show(errorText(t, err), "error"),
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t("aiGov.assess.title", { name: system.name })}
      description={t("aiGov.assess.lead")}
      closeLabel={t("common.close")}
      width={560}
    >
      <DialogBody>
        {questionnaire.isPending ? (
          <LoadingList count={4} avatar={false} />
        ) : questionnaire.isError ? (
          <ErrorState error={questionnaire.error} onRetry={() => void questionnaire.refetch()} />
        ) : (
          <div className="gov-checks">
            {questions.map((q) => (
              <label key={q.id} htmlFor={`${base}-${q.id}`} className="scope-row gov-check">
                <Checkbox
                  id={`${base}-${q.id}`}
                  checked={answers[q.id] === true}
                  onCheckedChange={(on) => setAnswers((prev) => ({ ...prev, [q.id]: on }))}
                />
                <span className="scope-row__text">{String(t(`aiGov.questions.${q.id}`, { defaultValue: q.id }))}</span>
              </label>
            ))}
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose} disabled={assess.isPending}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" loading={assess.isPending} disabled={!questionnaire.data} onClick={save}>
          {t("aiGov.assess.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** How much of the sensitive work a person decided, by agent, over the last months; and who never asks. */
function OversightCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const oversight = useAiOversight(org.id);
  const data = oversight.data;
  return (
    <Card aria-labelledby="aigov-oversight">
      <CardHeader
        id="aigov-oversight"
        icon="approve"
        title={t("aiGov.oversight.title")}
        subtitle={t("aiGov.oversight.lead")}
      />
      {oversight.isPending ? (
        <LoadingList count={2} avatar={false} />
      ) : oversight.isError || !data ? (
        <ErrorState error={oversight.error} onRetry={() => void oversight.refetch()} />
      ) : (
        <>
          {data.agents.length === 0 ? (
            <EmptyState icon="approve" size="inline">
              {t("aiGov.oversight.empty")}
            </EmptyState>
          ) : (
            <ul className="gov-list" aria-label={t("aiGov.oversight.title")}>
              {data.agents.map((a) => {
                const rows = data.rows.filter((r) => r.agentId === a.agentId);
                const sensitive = rows.reduce((n, r) => n + r.sensitive, 0);
                const decided = rows.reduce((n, r) => n + r.decidedByPerson, 0);
                const share = sharePercent(sensitive ? decided / sensitive : null);
                return (
                  <li key={a.agentId} className="gov-list__row">
                    <span className="gov-list__text">
                      <span className="gov-list__name">{a.name}</span>
                      <span className="gov-list__meta">
                        {t("aiGov.oversight.counts", { decided, sensitive, months: data.months.length })}
                      </span>
                    </span>
                    <span className="gov-list__time">{share === null ? "—" : `${share}%`}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {data.neverAsk.length > 0 && (
            <section aria-labelledby="aigov-never">
              <h3 id="aigov-never" className="aigov-sub">
                {t("aiGov.oversight.neverAsk")}
              </h3>
              <ul className="gov-list">
                {data.neverAsk.map((a) => (
                  <li key={a.agentId} className="gov-list__row">
                    <span className="gov-list__text">
                      <span className="gov-list__name">{a.name}</span>
                      <span className="gov-list__meta">{a.reason ?? t("aiGov.oversight.noReason")}</span>
                    </span>
                    {a.exception && <Chip tone="waiting">{t("aiGov.oversight.exception")}</Chip>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </Card>
  );
}

/** Which provider served the agents each month, and the data those agents can reach: never what was sent. */
function DataFlowsCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const flows = useAiDataFlows(org.id);
  const list = flows.data?.flows ?? [];
  return (
    <Card aria-labelledby="aigov-flows">
      <CardHeader id="aigov-flows" icon="globe" title={t("aiGov.flows.title")} subtitle={t("aiGov.flows.lead")} />
      {flows.isPending ? (
        <LoadingList count={2} avatar={false} />
      ) : flows.isError ? (
        <ErrorState error={flows.error} onRetry={() => void flows.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState icon="globe" size="inline">
          {t("aiGov.flows.empty")}
        </EmptyState>
      ) : (
        <ul className="gov-list" aria-label={t("aiGov.flows.title")}>
          {list.map((f) => (
            <li key={`${f.month}:${f.provider}`} className="gov-list__row">
              <span className="gov-list__text">
                <span className="gov-list__name">{providerLabel(f.provider)}</span>
                <span className="gov-list__meta">
                  {t("aiGov.flows.calls", { calls: f.calls, agents: f.agentIds.length })}
                </span>
                <span className="gov-list__meta">
                  {f.reachableClasses.length > 0
                    ? t("aiGov.flows.reachable", {
                        classes: f.reachableClasses.map((c) => t(`aiGov.classes.${c}`)).join(", "),
                      })
                    : t("aiGov.inventory.noData")}
                </span>
              </span>
              <span className="gov-list__time">{f.month}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
