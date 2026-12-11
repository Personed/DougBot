import {
  type AiIncident,
  type AiIncidentSeverity,
  type AiIncidentStatus,
  INCIDENT_SEVERITIES,
  INCIDENT_STATUSES,
  useAiIncidents,
  useFileAiIncident,
  useUpdateAiIncident,
} from "@talos/client/lib/ai-governance";
import { errorText } from "@talos/client/lib/errors";
import { formatShortDate } from "@talos/client/lib/format";
import { can } from "@talos/client/lib/permissions";
import {
  Button,
  Card,
  CardHeader,
  Chip,
  type ChipTone,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  Input,
  Select,
  Textarea,
} from "@talos/ui";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** The server's limits (`INCIDENT_LIMITS`). */
const TITLE_MAX = 200;
const TEXT_MAX = 4000;

const SEVERITY_TONE: Record<AiIncidentSeverity, ChipTone> = {
  low: "neutral",
  medium: "info",
  high: "waiting",
  critical: "waiting",
};
const STATUS_TONE: Record<AiIncidentStatus, ChipTone> = { open: "waiting", mitigated: "info", closed: "done" };

/**
 * Governança › Incidentes (docs/adr/doug-0152-auditable-ai-governance.md, part 2): the workspace's register of what
 * went wrong with its AI, why, what fixed it and what keeps it from coming back. Every change is in the audit log;
 * filing and changing are owners' and administrators', which the server checks.
 */
export function IncidentsTab() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const admin = can(org, "administrator");
  const incidents = useAiIncidents(org.id);
  const [editing, setEditing] = useState<AiIncident | "new" | null>(null);
  const list = incidents.data?.incidents ?? [];
  return (
    <Card aria-labelledby="aigov-incidents">
      <CardHeader
        id="aigov-incidents"
        icon="alert"
        title={t("aiGov.incidents.title")}
        subtitle={t("aiGov.incidents.lead")}
      />
      {incidents.isPending ? (
        <LoadingList count={2} avatar={false} />
      ) : incidents.isError ? (
        <ErrorState error={incidents.error} onRetry={() => void incidents.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState icon="alert" size="inline">
          {t("aiGov.incidents.empty")}
        </EmptyState>
      ) : (
        <ul className="gov-list" aria-label={t("aiGov.incidents.title")}>
          {list.map((i) => (
            <li key={i.id} className="gov-list__row" data-incident={i.id}>
              <span className="gov-list__text">
                <span className="gov-list__name">{i.title}</span>
                {i.cause && <span className="gov-list__meta">{i.cause}</span>}
                <span className="gov-list__meta">
                  {formatShortDate(i18n.language, i.openedAt)}
                  {i.system && <> · {t("aiGov.incidents.system")}</>}
                  {i.links.length > 0 && <> · {t("aiGov.incidents.links", { links: i.links.length })}</>}
                </span>
              </span>
              <span className="gov-list__chips">
                <Chip tone={SEVERITY_TONE[i.severity]}>{t(`aiGov.incidents.severity.${i.severity}`)}</Chip>
                <Chip tone={STATUS_TONE[i.status]}>{t(`aiGov.incidents.status.${i.status}`)}</Chip>
              </span>
              {admin && (
                <Button size="sm" onClick={() => setEditing(i)}>
                  {t("aiGov.incidents.edit")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {admin && (
        <div className="ac-acts">
          <Button onClick={() => setEditing("new")}>{t("aiGov.incidents.file")}</Button>
        </div>
      )}
      {editing && <IncidentDialog incident={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function IncidentDialog({ incident, onClose }: { incident: AiIncident | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const file = useFileAiIncident(org.id);
  const update = useUpdateAiIncident(org.id);
  const [title, setTitle] = useState(incident?.title ?? "");
  const [severity, setSeverity] = useState<AiIncidentSeverity>(incident?.severity ?? "medium");
  const [status, setStatus] = useState<AiIncidentStatus>(incident?.status ?? "open");
  const [cause, setCause] = useState(incident?.cause ?? "");
  const [fix, setFix] = useState(incident?.fix ?? "");
  const [prevention, setPrevention] = useState(incident?.prevention ?? "");
  const id = useId();
  const saving = file.isPending || update.isPending;
  const done = () => {
    toast.show(t(incident ? "aiGov.incidents.saved" : "aiGov.incidents.filed"));
    onClose();
  };
  const failed = (err: unknown) => toast.show(errorText(t, err), "error");
  const save = () => {
    const input = { title: title.trim(), severity, cause, fix, prevention };
    if (incident) update.mutate({ id: incident.id, ...input, status }, { onSuccess: done, onError: failed });
    else file.mutate(input, { onSuccess: done, onError: failed });
  };
  const text = (key: string, label: string, value: string, set: (v: string) => void) => (
    <Field label={label} id={`${id}-${key}`}>
      <Textarea id={`${id}-${key}`} value={value} maxLength={TEXT_MAX} rows={3} onChange={(e) => set(e.target.value)} />
    </Field>
  );
  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t(incident ? "aiGov.incidents.editTitle" : "aiGov.incidents.fileTitle")}
      closeLabel={t("common.close")}
      width={560}
      unsaved={!incident && !!title.trim()}
    >
      <DialogBody>
        <form
          className="gov-form"
          id={`${id}-form`}
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) save();
          }}
        >
          <Field label={t("aiGov.incidents.fields.title")} id={`${id}-title`}>
            <Input id={`${id}-title`} value={title} maxLength={TITLE_MAX} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label={t("aiGov.incidents.fields.severity")} id={`${id}-severity`}>
            <Select
              id={`${id}-severity`}
              value={severity}
              onValueChange={setSeverity}
              options={INCIDENT_SEVERITIES.map((s) => ({ value: s, label: t(`aiGov.incidents.severity.${s}`) }))}
            />
          </Field>
          {incident && (
            <Field label={t("aiGov.incidents.fields.status")} id={`${id}-status`}>
              <Select
                id={`${id}-status`}
                value={status}
                onValueChange={setStatus}
                options={INCIDENT_STATUSES.map((s) => ({ value: s, label: t(`aiGov.incidents.status.${s}`) }))}
              />
            </Field>
          )}
          {text("cause", t("aiGov.incidents.fields.cause"), cause, setCause)}
          {text("fix", t("aiGov.incidents.fields.fix"), fix, setFix)}
          {text("prevention", t("aiGov.incidents.fields.prevention"), prevention, setPrevention)}
        </form>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose} disabled={saving}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" type="submit" form={`${id}-form`} loading={saving} disabled={!title.trim()}>
          {t(incident ? "aiGov.incidents.save" : "aiGov.incidents.file")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
