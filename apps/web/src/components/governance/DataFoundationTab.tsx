import {
  type DataClassification,
  type DataFoundationItem,
  type DataSource,
  type GovernanceOverview,
  useDataCatalog,
  useDataFoundation,
  useMembers,
  useSetDataCatalogEntry,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { DATA_CLASSIFICATIONS, dictionaryOf, formatDictionary, retentionOf } from "@talos/client/lib/governance";
import { Button, Card, CardHeader, Chip, type ChipTone, Field, Input, Select, SettingNote, Textarea } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

const STATUS_TONE: Record<DataFoundationItem["status"], ChipTone> = {
  active: "done",
  partial: "info",
  gap: "waiting",
};

/** A classification's chip: the ones that change what agents get stand out. */
const CLASS_TONE: Record<DataClassification, ChipTone> = {
  publica: "neutral",
  interna: "neutral",
  confidencial: "info",
  sensivel: "waiting",
};

/**
 * Governança › Data Foundation (docs/adr/doug-0152-data-foundation.md): the 15 data governance protocols against this
 * workspace now, and the data catalog that fills the first ones. The server decides each status and who may change
 * the catalog (`configure`); this tab only says them.
 */
export function DataFoundationTab({ overview }: { overview: GovernanceOverview }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const report = useDataFoundation(org.id);
  const catalog = useDataCatalog(org.id);

  if (report.isPending || catalog.isPending) return <LoadingList count={4} avatar={false} />;
  if (!report.data || !catalog.data) {
    return (
      <Card>
        <ErrorState
          error={report.error ?? catalog.error}
          onRetry={() => void Promise.all([report.refetch(), catalog.refetch()])}
        />
      </Card>
    );
  }
  const r = report.data;
  const count = (s: DataFoundationItem["status"]) => r.items.filter((i) => i.status === s).length;

  return (
    <>
      <Card aria-labelledby="gov-data">
        <CardHeader
          id="gov-data"
          icon="shield"
          title={t("governance.data.title")}
          subtitle={t("governance.data.lead", { days: r.windowDays })}
        />
        <dl className="gov-facts">
          {(["active", "partial", "gap"] as const).map((s) => (
            <div key={s} className="gov-facts__item">
              <dt>{t(`governance.data.status.${s}`)}</dt>
              <dd>{count(s)}</dd>
            </div>
          ))}
          <div className="gov-facts__item">
            <dt>{t("governance.data.summary.cataloged")}</dt>
            <dd>{t("governance.data.summary.catalogedValue", { cataloged: r.cataloged, sources: r.sources })}</dd>
          </div>
        </dl>
        <ol className="gov-list gov-protocols">
          {r.items.map((item) => (
            <li key={item.protocol} className="gov-list__row">
              <span className="gov-protocols__number" aria-hidden>
                {item.number}
              </span>
              <div className="gov-list__text">
                <span className="gov-list__name">{t(`governance.data.protocols.${item.protocol}.name`)}</span>
                <span className="gov-list__meta">{t(`governance.data.protocols.${item.protocol}.how`)}</span>
                <span className="gov-list__meta">
                  {t(`governance.data.protocols.${item.protocol}.facts`, item.facts)}
                  {item.protocol === "quality" && Number(item.facts.formalIncidents ?? 0) > 0 && (
                    <> · {t("aiGov.incidents.formalSummary", { formal: Number(item.facts.formalIncidents) })}</>
                  )}
                  {item.protocol === "observability" &&
                    (Number(item.facts.formalIncidents ?? 0) > 0 || Number(item.facts.openFormal ?? 0) > 0) && (
                      <>
                        {" "}
                        ·{" "}
                        {t("aiGov.incidents.formalSummaryOpen", {
                          formal: Number(item.facts.formalIncidents ?? 0),
                          openFormal: Number(item.facts.openFormal ?? 0),
                        })}
                      </>
                    )}
                </span>
              </div>
              <Chip tone={STATUS_TONE[item.status]}>{t(`governance.data.status.${item.status}`)}</Chip>
            </li>
          ))}
        </ol>
      </Card>
      <CatalogCard sources={catalog.data.sources} canEdit={overview.canEdit} />
    </>
  );
}

function CatalogCard({ sources, canEdit }: { sources: DataSource[]; canEdit: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card aria-labelledby="gov-catalog">
      <CardHeader
        id="gov-catalog"
        icon="database"
        title={t("governance.data.catalog.title")}
        subtitle={t("governance.data.catalog.lead")}
      />
      {!canEdit && (
        <SettingNote icon="lock" quiet>
          {t("governance.readOnly")}
        </SettingNote>
      )}
      {sources.length === 0 ? (
        <p className="gov-result__none">{t("governance.data.catalog.empty")}</p>
      ) : (
        <ul className="gov-list">
          {sources.map((s) => {
            const key = `${s.kind}:${s.sourceId}`;
            const e = s.entry;
            return (
              <li key={key} className="gov-list__row">
                <div className="gov-list__text">
                  <span className="gov-list__name">{s.label}</span>
                  <span className="gov-list__meta">
                    {[
                      e?.domain,
                      e?.dictionary.length
                        ? t("governance.data.catalog.termsCount", { count: e.dictionary.length })
                        : null,
                      e?.retentionDays ? t("governance.data.catalog.retentionShort", { days: e.retentionDays }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") ||
                      t(
                        s.kind === "database"
                          ? "governance.data.catalog.kindDatabase"
                          : "governance.data.catalog.kindConnection",
                      )}
                  </span>
                </div>
                <div className="gov-list__chips">
                  {e?.classification ? (
                    <Chip tone={CLASS_TONE[e.classification]}>
                      {t(`governance.data.catalog.classes.${e.classification}`)}
                    </Chip>
                  ) : (
                    <Chip tone="waiting">{t("governance.data.catalog.uncataloged")}</Chip>
                  )}
                </div>
                {canEdit && open !== key && (
                  <Button size="sm" onClick={() => setOpen(key)}>
                    {t("governance.data.catalog.edit")}
                  </Button>
                )}
                {open === key && <EntryForm source={s} onDone={() => setOpen(null)} />}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function EntryForm({ source, onDone }: { source: DataSource; onDone: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const members = useMembers(org.id).data ?? [];
  const save = useSetDataCatalogEntry(org.id);
  const e = source.entry;
  const [domain, setDomain] = useState(e?.domain ?? "");
  const [owner, setOwner] = useState(e?.ownerUserId ?? "");
  const [classification, setClassification] = useState<DataClassification | "">(e?.classification ?? "");
  const [description, setDescription] = useState(e?.description ?? "");
  const [dictionary, setDictionary] = useState(formatDictionary(e?.dictionary ?? []));
  const [retention, setRetention] = useState(e?.retentionDays ? String(e.retentionDays) : "");

  const submit = () =>
    save.mutate(
      {
        kind: source.kind,
        sourceId: source.sourceId,
        patch: {
          domain,
          ownerUserId: owner || null,
          classification: classification || null,
          description,
          dictionary: dictionaryOf(dictionary),
          retentionDays: retentionOf(retention),
        },
      },
      {
        onSuccess: () => {
          toast.show(t("governance.data.catalog.saved"));
          onDone();
        },
        onError: (err) => toast.show(errorText(t, err), "error"),
      },
    );

  return (
    <div className="gov-form gov-catalog__form">
      <Field label={t("governance.data.catalog.domain")}>
        <Input
          value={domain}
          maxLength={80}
          placeholder={t("governance.data.catalog.domainPlaceholder")}
          onChange={(ev) => setDomain(ev.target.value)}
        />
      </Field>
      <Field label={t("governance.data.catalog.owner")}>
        <Select
          value={owner}
          onValueChange={setOwner}
          options={[
            { value: "", label: t("governance.data.catalog.nobody") },
            ...members.map((m) => ({ value: m.userId, label: m.name })),
          ]}
        />
      </Field>
      <Field
        label={t("governance.data.catalog.classification")}
        example={classification ? t(`governance.data.catalog.classText.${classification}`) : undefined}
      >
        <Select<DataClassification | "">
          value={classification}
          onValueChange={setClassification}
          options={[
            { value: "", label: t("governance.data.catalog.classes.none") },
            ...DATA_CLASSIFICATIONS.map((c) => ({ value: c, label: t(`governance.data.catalog.classes.${c}`) })),
          ]}
        />
      </Field>
      <Field label={t("governance.data.catalog.retention")} example={t("governance.data.catalog.retentionText")}>
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={3650}
          value={retention}
          onChange={(ev) => setRetention(ev.target.value)}
        />
      </Field>
      <Field label={t("governance.data.catalog.description")}>
        <Textarea rows={2} maxLength={1000} value={description} onChange={(ev) => setDescription(ev.target.value)} />
      </Field>
      <Field label={t("governance.data.catalog.dictionary")} example={t("governance.data.catalog.dictionaryText")}>
        <Textarea
          rows={4}
          value={dictionary}
          placeholder={t("governance.data.catalog.dictionaryPlaceholder")}
          onChange={(ev) => setDictionary(ev.target.value)}
        />
      </Field>
      <div className="gov-acts">
        <Button disabled={save.isPending} onClick={onDone}>
          {t("governance.discard")}
        </Button>
        <Button variant="primary" loading={save.isPending} onClick={submit}>
          {t("governance.save")}
        </Button>
      </div>
    </div>
  );
}
