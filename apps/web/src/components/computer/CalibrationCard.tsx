import {
  CALIBRATION_AREA_IDS,
  CALIBRATION_MODE_IDS,
  type CalibrationAreaId,
  type CalibrationLevel,
  type CalibrationLevelId,
  type CalibrationModeId,
  type Machine,
  type MachineCalibration,
  useMachineCalibration,
} from "@talos/client";
import { Alert, Button, Card, CardHeader, Chip, codeAndBold, Field, Meter, Segmented, Select } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "../org-context";
import "./calibration.css";

/**
 * A Mac's performance (docs/adr/doug-0076-computer-calibration.md), on its page: measured from here for a kind of
 * work, a level recommended among four with each task's estimated time, its range and where the number comes from,
 * the level applied there (heavy jobs and agents at once) and Undo. Only who connected it measures and applies;
 * anyone reads. The measuring scripts' own sentences (reasons, findings) come in their words.
 */
export function CalibrationCard({ machine: m }: { machine: Machine }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const mac = m.os === "darwin" && m.kind !== "managed";
  const run = useMachineCalibration(org.id, m.id, mac);
  const c = run.calibration;
  const owner = m.pairedBy?.id === me.user.id;
  const [area, setArea] = useState<CalibrationAreaId>("video");
  const [mode, setMode] = useState<CalibrationModeId>("padrao");
  const [picked, setPicked] = useState<CalibrationLevelId | null>(null);
  const [details, setDetails] = useState(false);
  if (!mac || run.query.isLoading) return null;

  const busy = run.start.isPending || run.apply.isPending || run.undo.isPending || run.setArea.isPending;
  const failure = run.start.error ?? run.apply.error ?? run.undo.error ?? run.setArea.error ?? run.cancel.error;
  const measure = (a: CalibrationAreaId) => run.start.mutate({ area: a, mode });
  const areaOptions = CALIBRATION_AREA_IDS.map((id) => ({ value: id, label: t(`calibration.areas.${id}`) }));

  const chooser = (
    <div className="calib-choose">
      <Field label={t("calibration.areaLabel")}>
        <Select value={c?.area ?? area} onValueChange={setArea} options={areaOptions} />
      </Field>
      <Field label={t("calibration.lengthLabel")}>
        <Select
          value={mode}
          onValueChange={setMode}
          options={CALIBRATION_MODE_IDS.map((id) => ({ value: id, label: t(`calibration.modes.${id}`) }))}
        />
      </Field>
    </div>
  );

  return (
    <Card aria-labelledby="sec-machine-calibration" className="calib">
      <CardHeader
        id="sec-machine-calibration"
        icon="chart"
        title={t("calibration.title")}
        hint={{ name: t("common.about", { label: t("calibration.title") }), text: t("calibration.about") }}
      />
      {c?.status !== "done" ? (
        <Start
          c={c}
          owner={owner}
          ownerName={m.pairedBy?.name ?? ""}
          busy={busy}
          chooser={chooser}
          onMeasure={() => measure(area)}
          onStop={() => run.cancel.mutate()}
        />
      ) : (
        <Result
          c={c}
          owner={owner}
          busy={busy}
          picked={picked ?? c.appliedLevel ?? c.recommendedLevel ?? "equilibrado"}
          onPick={setPicked}
          onArea={(a) => {
            setPicked(null);
            run.setArea.mutate(a);
          }}
          areaOptions={areaOptions}
          onApply={(level) => run.apply.mutate(level)}
          onUndo={() => run.undo.mutate()}
          onMeasure={() => measure(c.area)}
          details={details}
          onDetails={() => setDetails(!details)}
        />
      )}
      {failure && <Alert>{failure instanceof Error ? failure.message : String(failure)}</Alert>}
    </Card>
  );
}

function Start({
  c,
  owner,
  ownerName,
  busy,
  chooser,
  onMeasure,
  onStop,
}: {
  c: MachineCalibration | null;
  owner: boolean;
  ownerName: string;
  busy: boolean;
  chooser: React.ReactNode;
  onMeasure: () => void;
  onStop: () => void;
}) {
  const { t } = useTranslation();
  if (c?.status === "running") {
    return (
      <div className="brw-note brw-note--act" role="status">
        <span className="brw-note__text">{t("calibration.measuring")}</span>
        {owner && (
          <span className="ac-acts">
            <Button size="sm" onClick={onStop}>
              {t("calibration.stop")}
            </Button>
          </span>
        )}
      </div>
    );
  }
  const ended =
    c?.status === "failed"
      ? c.cause === "tools_missing"
        ? t("calibration.toolsMissing")
        : c.cause === "too_long"
          ? t("calibration.tooLong")
          : [t("calibration.failed"), c.error].filter(Boolean).join(" ")
      : c?.status === "canceled"
        ? t("calibration.canceled")
        : c?.status === "unsupported"
          ? t("calibration.unsupported")
          : null;
  return (
    <>
      <p className="small muted">{ended ? codeAndBold(ended) : t("calibration.offer")}</p>
      {owner ? (
        <>
          {chooser}
          <div className="ac-acts">
            <Button variant="primary" onClick={onMeasure} disabled={busy}>
              {ended ? t("common.retry") : t("calibration.measure")}
            </Button>
          </div>
        </>
      ) : (
        <p className="small muted">{t("calibration.ownerOnly", { name: ownerName })}</p>
      )}
    </>
  );
}

function Result({
  c,
  owner,
  busy,
  picked,
  onPick,
  onArea,
  areaOptions,
  onApply,
  onUndo,
  onMeasure,
  details,
  onDetails,
}: {
  c: MachineCalibration;
  owner: boolean;
  busy: boolean;
  picked: CalibrationLevelId;
  onPick: (level: CalibrationLevelId) => void;
  onArea: (area: CalibrationAreaId) => void;
  areaOptions: { value: CalibrationAreaId; label: string }[];
  onApply: (level: CalibrationLevelId) => void;
  onUndo: () => void;
  onMeasure: () => void;
  details: boolean;
  onDetails: () => void;
}) {
  const { t, i18n } = useTranslation();
  const level = c.levels.find((l) => l.id === picked) ?? c.levels[0];
  const when = c.measuredAt ? new Date(c.measuredAt).toLocaleDateString(i18n.language) : "";
  const machine = [c.machine?.model, c.machine?.chip, c.machine?.memoryGb ? `${c.machine.memoryGb} GB` : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <div className="calib-head">
        <span className="small muted">
          {[machine, t("calibration.measuredOn", { date: when })].filter(Boolean).join(" · ")}
        </span>
        {c.appliedLevel && (
          <Chip icon="check" tone="done">
            {t("calibration.inUse", { level: c.levels.find((l) => l.id === c.appliedLevel)?.name ?? c.appliedLevel })}
          </Chip>
        )}
      </div>
      {c.stale && (
        <Alert tone="neutral" icon="info">
          {t(c.stale === "old" ? "calibration.staleOld" : "calibration.staleBattery")}
        </Alert>
      )}
      {owner && (
        <Field label={t("calibration.areaLabel")}>
          <Select value={c.area} onValueChange={onArea} options={areaOptions} disabled={busy} />
        </Field>
      )}
      <Segmented
        block
        value={picked}
        onValueChange={onPick}
        label={t("calibration.levelLabel")}
        options={c.levels.map((l) => ({ value: l.id, label: l.name }))}
      />
      {level && <Level level={level} recommended={level.id === c.recommendedLevel} reasons={c.reasons} />}
      {owner && (
        <div className="ac-acts">
          {level && level.id !== c.appliedLevel && (
            <Button variant="primary" onClick={() => onApply(level.id)} disabled={busy}>
              {t("calibration.apply", { level: level.name })}
            </Button>
          )}
          {c.canUndo && (
            <Button onClick={onUndo} disabled={busy}>
              {t("calibration.undo")}
            </Button>
          )}
          <Button variant="ghost" onClick={onMeasure} disabled={busy}>
            {t("calibration.measureAgain")}
          </Button>
        </div>
      )}
      <div>
        <Button variant="link" size="sm" aria-expanded={details} onClick={onDetails}>
          {t(details ? "calibration.hideDetails" : "calibration.details")}
        </Button>
      </div>
      {details && <Details c={c} />}
    </>
  );
}

function Level({ level, recommended, reasons }: { level: CalibrationLevel; recommended: boolean; reasons: string[] }) {
  const { t } = useTranslation();
  const facts: [string, string][] = [
    ...(level.heavyJobs ? [[t("calibration.heavyJobs"), String(level.heavyJobs)] as [string, string]] : []),
    ...(level.agents ? [[t("calibration.agents"), String(level.agents)] as [string, string]] : []),
    ...(level.model ? [[t("calibration.model"), level.model.name] as [string, string]] : []),
  ];
  return (
    <div className="calib-level">
      {recommended && (
        <div className="calib-head">
          <Chip icon="check">{t("calibration.recommended")}</Chip>
          {reasons.length > 0 && <span className="small muted">{reasons.join(" ")}</span>}
        </div>
      )}
      {facts.length > 0 && (
        <ul className="calib-tasks">
          {facts.map(([label, value]) => (
            <li key={label} className="calib-task">
              <span className="calib-task__label">{label}</span>
              <b className="calib-task__time">{value}</b>
            </li>
          ))}
        </ul>
      )}
      <span className="ac-field__label">{t("calibration.tasksLabel")}</span>
      <ul className="calib-tasks">
        {level.tasks.map((task) => (
          <li key={task.label} className="calib-task">
            <span className="calib-task__label">{task.label}</span>
            <span className="calib-task__time">
              <b>{task.time ?? "—"}</b>
              {task.range && <span className="muted"> {task.range}</span>}
              {task.origin && <span className="muted"> · {t(`calibration.origin.${task.origin}`)}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Details({ c }: { c: MachineCalibration }) {
  const { t } = useTranslation();
  return (
    <div className="calib-details">
      {c.energy?.text && <p className="small muted">{c.energy.text}</p>}
      {c.warnings.map((w) => (
        <Alert key={w} tone="neutral" icon="info">
          {w}
        </Alert>
      ))}
      {c.components.length > 0 && (
        <>
          <span className="ac-field__label">{t("calibration.components")}</span>
          <ul className="calib-tasks">
            {c.components.map((part) => (
              <li key={part.id} className="calib-task">
                <span className="calib-task__label">
                  {part.group} · {part.name}
                  {part.relative !== null && (
                    <Meter
                      value={Math.min(part.relative, 2)}
                      max={2}
                      label={t("calibration.relative", { n: part.relative.toFixed(2) })}
                    />
                  )}
                </span>
                <span className="calib-task__time">
                  <b>{part.value}</b> <span className="muted">{part.unit}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {c.findings.length > 0 && (
        <>
          <span className="ac-field__label">{t("calibration.findings")}</span>
          {c.findings.map((f) => (
            <div key={f.title} className="small">
              <b>{f.title}</b>
              {f.text && <p className="muted">{f.text}</p>}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
