import { useApi } from "@talos/client";
import {
  defaultEvidencePeriod,
  type EvidencePeriod,
  evidenceGroups,
  evidencePackName,
  evidencePeriodProblem,
  useAuditEvidence,
} from "@talos/client/lib/audit-evidence";
import { Button, Card, CardHeader, DatePicker, Field, GroupHeading, SettingNote } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { fileSaver } from "@/components/artifacts/fileSaver";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";

/**
 * Governança › Auditoria (docs/adr/doug-0152-auditable-ai-governance.md, part 3): the evidence pack for a period, the
 * trail's integrity and the control map, grouped by how much the product evidences. Shown to who may export the
 * audit; the server checks again.
 */
export function AuditPackTab() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const evidence = useAuditEvidence(org.id, i18n.language);
  const [period, setPeriod] = useState<EvidencePeriod>(() => defaultEvidencePeriod());

  if (evidence.isPending) return <LoadingList count={3} avatar={false} />;
  if (!evidence.data) {
    return (
      <Card>
        <ErrorState error={evidence.error} onRetry={() => void evidence.refetch()} />
      </Card>
    );
  }
  const { controls, integrity, maxDays } = evidence.data;
  const problem = evidencePeriodProblem(period, maxDays);
  const problemText =
    problem === "too_long"
      ? t("evidence.tooLong", { days: maxDays })
      : problem === "invalid"
        ? t("evidence.invalid")
        : undefined;
  const dateLabels = {
    previousMonth: t("common.previousMonth"),
    nextMonth: t("common.nextMonth"),
    choose: t("common.chooseDate"),
  };
  const download = () =>
    fileSaver.save(
      api.orgs.auditEvidencePackUrl(org.id, { ...period, locale: i18n.language }),
      evidencePackName(period),
    );

  return (
    <>
      <Card aria-labelledby="gov-evidence">
        <CardHeader id="gov-evidence" icon="download" title={t("evidence.title")} subtitle={t("evidence.lead")} />
        <div className="gov-period">
          <Field label={t("evidence.from")}>
            <DatePicker
              value={period.from}
              onChange={(from) => setPeriod((p) => ({ ...p, from }))}
              locale={i18n.language}
              labels={dateLabels}
              max={period.to || undefined}
            />
          </Field>
          <Field label={t("evidence.to")} error={problemText}>
            <DatePicker
              value={period.to}
              onChange={(to) => setPeriod((p) => ({ ...p, to }))}
              locale={i18n.language}
              labels={dateLabels}
              min={period.from || undefined}
            />
          </Field>
        </div>
        <div className="gov-acts">
          <Button variant="primary" icon="download" disabled={problem !== null} onClick={download}>
            {t("evidence.generate")}
          </Button>
        </div>
      </Card>

      <Card aria-labelledby="gov-integrity">
        <CardHeader id="gov-integrity" icon="shield" title={t("evidence.integrity.title")} />
        {integrity.ok ? (
          <SettingNote icon="check" quiet>
            {t("evidence.integrity.ok", { checked: integrity.checked })}
          </SettingNote>
        ) : (
          <SettingNote icon="alert">
            {t("evidence.integrity.broken", { seq: integrity.firstBreak?.seq ?? "?" })}
          </SettingNote>
        )}
      </Card>

      <Card aria-labelledby="gov-controls">
        <CardHeader
          id="gov-controls"
          icon="list"
          title={t("evidence.controls.title")}
          subtitle={t("evidence.controls.lead")}
        />
        <div className="ac-groups">
          {evidenceGroups(controls).map((group) => (
            <section key={group.support} aria-label={t(`evidence.support.${group.support}`)}>
              <GroupHeading title={t(`evidence.support.${group.support}`)} count={group.controls.length} />
              <ul className="gov-list">
                {group.controls.map((c) => (
                  <li key={`${c.standard} ${c.id}`} className="gov-list__row">
                    <span className="gov-list__text">
                      <span className="gov-list__name">
                        {c.id} {c.title}
                      </span>
                      <span className="gov-list__meta">{c.standard}</span>
                      {c.support !== "organization" && <span>{c.how}</span>}
                      {c.orgDuty && (
                        <span className="gov-list__meta">{t("evidence.orgDuty", { duty: c.orgDuty })}</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </Card>
    </>
  );
}
