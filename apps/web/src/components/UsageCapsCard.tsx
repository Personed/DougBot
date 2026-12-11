import {
  type UsageCapBucketTotals,
  type UsageCapLimits,
  type UsageCapState,
  type UsageCapStops,
  useAgents,
  useAgentUsageCaps,
  useSetAgentUsageCaps,
  useSetUsageCaps,
  useUsageCaps,
  useWorkspaceUsesApi,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { upcomingAt } from "@talos/client/lib/format";
import { can } from "@talos/client/lib/permissions";
import { usageShown } from "@talos/client/lib/plan-usage";
import {
  CAP_FIELDS,
  capFormFromLimits,
  capLevelOf,
  capPeriodLabel,
  capProgressLine,
  capResetLine,
  capsShowMoney,
  capTotalsSummary,
  parseCapForm,
  sameCapForm,
  type UsageCapFormValues,
} from "@talos/client/lib/usage-caps";
import { Alert, Button, Card, CardFooter, CardHeader, Field, Input, Locked, Meter, Segmented } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "./usage-caps.css";

interface SharedCapsCardProps {
  title: string;
  subtitle?: string;
  money: boolean;
  canEdit: boolean;
  stops: UsageCapStops;
  savedLimits: UsageCapLimits;
  states: UsageCapState[];
  totals: UsageCapBucketTotals;
  showStops: boolean;
  workspaceBlocking?: UsageCapState | null;
  configuredAgents?: { id: string; name: string }[];
  orgId: string;
  saving: boolean;
  onSave: (next: { stops: UsageCapStops; limits: UsageCapLimits }) => Promise<unknown>;
}

function UsageCapsCardBody({
  title,
  subtitle,
  money,
  canEdit,
  stops: savedStops,
  savedLimits,
  states,
  totals,
  showStops,
  workspaceBlocking,
  configuredAgents,
  orgId,
  saving,
  onSave,
}: SharedCapsCardProps) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const headingId = useId();
  const [stops, setStops] = useState<UsageCapStops>(savedStops);
  const [form, setForm] = useState<UsageCapFormValues>(() => capFormFromLimits(savedLimits));

  useEffect(() => {
    setStops(savedStops);
  }, [savedStops]);

  useEffect(() => {
    setForm(capFormFromLimits(savedLimits));
  }, [savedLimits]);

  const savedForm = capFormFromLimits(savedLimits);
  const parsed = parseCapForm(form, money, savedLimits);
  const dirty = !sameCapForm(form, savedForm) || (showStops && stops !== savedStops);
  const fields = CAP_FIELDS.filter((f) => money || !f.money);
  const summary = capTotalsSummary(t, i18n.language, totals, money);

  return (
    <Card aria-labelledby={headingId}>
      <CardHeader id={headingId} icon="wallet" title={title} subtitle={subtitle} />
      <div className="usage-caps">
        <div className="usage-caps__totals">
          <span>{summary.today}</span>
          <span>{summary.month}</span>
        </div>

        {workspaceBlocking && (
          <Alert tone="neutral" icon="info">
            {t("usageCaps.workspaceBlockedNote", {
              when: upcomingAt(t, i18n.language, workspaceBlocking.resetsAt),
            })}
          </Alert>
        )}

        {states.length > 0 && (
          <div className="usage-caps__meters">
            {states.map((s) => {
              const label = capPeriodLabel(t, s.period, s.unit);
              const level = capLevelOf(s);
              return (
                <div key={s.id} className="usage-caps__row" data-level={level}>
                  <div className="usage-caps__row-head">
                    <span className="usage-caps__row-title">
                      <span>{label}</span>
                      {level !== "ok" && (
                        <span className="usage-caps__status">
                          {level === "limited" ? t("usageCaps.atLimit") : t("usageCaps.nearLimit")}
                        </span>
                      )}
                    </span>
                    <span className="usage-caps__numbers">{capProgressLine(t, i18n.language, s, money)}</span>
                  </div>
                  <Meter value={Math.min(100, s.percent)} max={100} label={label} marks={[80]} />
                  <p className="usage-caps__reset">{capResetLine(t, i18n.language, s.resetsAt)}</p>
                </div>
              );
            })}
          </div>
        )}

        {canEdit && (
          <form
            className="usage-caps__form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!dirty || !parsed.valid || saving) return;
              void onSave({ stops, limits: parsed.limits })
                .then(() => toast.show(t("usageCaps.saved")))
                .catch((err: unknown) => toast.show(errorText(t, err)));
            }}
          >
            <Locked when={saving}>
              {showStops && (
                <Field
                  group
                  label={t("usageCaps.stopsLabel")}
                  example={
                    stops === "everything" ? t("usageCaps.stopsEverythingHelp") : t("usageCaps.stopsUnattendedHelp")
                  }
                >
                  <Segmented<UsageCapStops>
                    value={stops}
                    onValueChange={setStops}
                    disabled={saving}
                    label={t("usageCaps.stopsLabel")}
                    options={[
                      { value: "unattended", label: t("usageCaps.stopsUnattended") },
                      { value: "everything", label: t("usageCaps.stopsEverything") },
                    ]}
                  />
                </Field>
              )}

              <div className="usage-caps__grid">
                {fields.map((f) => (
                  <Field
                    key={f.key}
                    label={t(f.labelKey)}
                    error={parsed.invalidFields[f.key] ? t("usageCaps.invalid") : undefined}
                  >
                    <Input
                      inputMode={f.integer ? "numeric" : "decimal"}
                      value={form[f.key]}
                      onChange={(e) => setForm((prev) => ({ ...prev, [f.key]: e.target.value }))}
                      placeholder={t("usageCaps.placeholderNone")}
                      disabled={saving}
                    />
                  </Field>
                ))}
              </div>
            </Locked>

            <div className="usage-caps__actions">
              <Button type="submit" variant="primary" disabled={!dirty || !parsed.valid || saving} loading={saving}>
                {t("common.save")}
              </Button>
            </div>
          </form>
        )}

        {canEdit && configuredAgents && configuredAgents.length > 0 && (
          <div className="usage-caps__agents">
            <p className="usage-caps__agents-label">{t("usageCaps.agentsConfigured")}</p>
            <div className="usage-caps__agents-list">
              {configuredAgents.map((a) => (
                <Link
                  key={a.id}
                  className="usage-caps__agent-link"
                  to="/org/$orgId/agents/$agentId"
                  params={{ orgId, agentId: a.id }}
                  search={{ tab: "usage" }}
                >
                  {a.name}
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
      <CardFooter>{t("usageCaps.utcHint")}</CardFooter>
    </Card>
  );
}

/** Configurações › Uso: daily and monthly caps in USD or tokens for the whole workspace. */
export function WorkspaceUsageCapsCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const caps = useUsageCaps(org.id);
  const usesApi = useWorkspaceUsesApi(org.id);
  const save = useSetUsageCaps(org.id);
  const agents = useAgents(org.id);
  const editable = can(org, "configure") && can(org, "view_usage");

  if (caps.isLoading) {
    return editable ? (
      <Card>
        <LoadingLine />
      </Card>
    ) : null;
  }
  if (!caps.data) {
    return editable ? (
      <Card>
        <ErrorState error={caps.error} onRetry={() => void caps.refetch()} />
      </Card>
    ) : null;
  }

  const wsStates = caps.data.states.filter((s) => s.scope === "workspace");
  if (!caps.data.canEdit && wsStates.length === 0) return null;

  const byId = new Map((agents.data ?? []).map((a) => [a.id, a.name]));
  const configuredAgents = Object.keys(caps.data.agents).map((id) => ({
    id,
    name: byId.get(id) ?? id,
  }));

  const money = capsShowMoney(caps.data.money, usesApi, caps.data.workspace, wsStates);

  return (
    <UsageCapsCardBody
      title={t("usageCaps.title")}
      subtitle={money ? t("usageCaps.subtitle") : undefined}
      money={money}
      canEdit={caps.data.canEdit}
      stops={caps.data.stops}
      savedLimits={caps.data.workspace}
      states={wsStates}
      totals={caps.data.totals}
      showStops
      configuredAgents={configuredAgents}
      orgId={org.id}
      saving={save.isPending}
      onSave={({ stops, limits }) => save.mutateAsync({ stops, workspace: limits })}
    />
  );
}

/** Agent › Uso: optional daily and monthly USD/token caps for one agent. */
export function AgentUsageCapsCard({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const caps = useAgentUsageCaps(org.id, agentId);
  const brain = useAgents(org.id).data?.find((a) => a.id === agentId)?.brain;
  const save = useSetAgentUsageCaps(org.id, agentId);
  const editable = can(org, "configure") && can(org, "view_usage");

  if (caps.isLoading) {
    return editable ? (
      <Card>
        <LoadingLine />
      </Card>
    ) : null;
  }
  if (!caps.data) {
    return editable ? (
      <Card>
        <ErrorState error={caps.error} onRetry={() => void caps.refetch()} />
      </Card>
    ) : null;
  }
  if (!caps.data.canEdit && caps.data.states.length === 0 && !caps.data.workspaceBlocking) return null;

  // An agent on a plan costs no dollars (ADR 0063 §5).
  const money = capsShowMoney(caps.data.money, usageShown(brain, 0).budget, caps.data.limits, caps.data.states);

  return (
    <UsageCapsCardBody
      title={t("usageCaps.agentTitle")}
      subtitle={t("usageCaps.agentSubtitle")}
      money={money}
      canEdit={caps.data.canEdit}
      stops={caps.data.stops}
      savedLimits={caps.data.limits}
      states={caps.data.states}
      totals={caps.data.totals}
      showStops={false}
      workspaceBlocking={caps.data.workspaceBlocking}
      orgId={org.id}
      saving={save.isPending}
      onSave={({ limits }) => save.mutateAsync(limits)}
    />
  );
}
