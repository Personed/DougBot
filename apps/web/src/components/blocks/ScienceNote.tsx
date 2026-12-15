import { Button } from "@talos/ui";
import {
  SCIENCE_PLOT,
  type ScienceSpec,
  sampleScience,
  scienceAxis,
  sciencePlot,
  sciencePlotRange,
} from "@talos/ui/blocks/spec";
import { type CSSProperties, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";

export function LocalRange({
  parameter: p,
  value,
  shown,
  change,
}: {
  parameter: { label: string; min: number; max: number; step: number };
  value: number;
  shown: string;
  change: (value: number) => void;
}) {
  const id = useId();
  const pct = ((value - p.min) / (p.max - p.min)) * 100;
  return (
    <label className="spec-block__slider" htmlFor={id}>
      <span className="spec-block__label">
        <span>{p.label}</span>
        <b>{shown}</b>
      </span>
      <input
        id={id}
        type="range"
        min={p.min}
        max={p.max}
        step={p.step}
        value={value}
        style={{ "--p": `${pct}%` } as CSSProperties}
        onChange={(e) => change(e.currentTarget.valueAsNumber)}
      />
    </label>
  );
}

export function ScienceNote({ science }: { science: ScienceSpec }) {
  const { i18n } = useTranslation();
  const pt = i18n.language?.startsWith("pt");
  const [values, setValues] = useState<Record<string, number>>({});
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const reduced = usePrefersReducedMotion();
  const last = science.steps.length - 1;
  const points = useMemo(() => sampleScience(science, values), [science, values]);
  const plots = sciencePlot(science, points);
  const axis = sciencePlotRange(points);
  const { width, height } = SCIENCE_PLOT;
  const xLabel = scienceAxis(science.domain.label, science.domain.unit);
  const yLabel = scienceAxis(science.output.label, science.output.unit);
  const num = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: science.output.precision });
  const xNum = new Intl.NumberFormat(i18n.language, { maximumSignificantDigits: 17 });
  useEffect(() => {
    if (!playing || reduced || step >= last) return;
    const timer = setTimeout(() => setStep(step + 1), 2500);
    return () => clearTimeout(timer);
  }, [playing, reduced, step, last]);
  const move = (index: number) => {
    setPlaying(false);
    setStep(index);
  };
  return (
    <div className="spec-science">
      <p className="spec-block__text">{science.summary}</p>
      <p className="spec-block__note">
        {yLabel} = {science.formula}
      </p>
      {science.parameters.map((p) => (
        <LocalRange
          key={p.name}
          parameter={p}
          value={values[p.name] ?? p.value}
          shown={scienceAxis(xNum.format(values[p.name] ?? p.value), p.unit)}
          change={(value) => setValues((old) => ({ ...old, [p.name]: value }))}
        />
      ))}
      {axis && (
        <p className="spec-block__note">
          {pt
            ? `Escala de ${yLabel}: ${xNum.format(axis.low)} a ${xNum.format(axis.high)}`
            : `${yLabel} scale: ${xNum.format(axis.low)} to ${xNum.format(axis.high)}`}
        </p>
      )}
      <svg aria-hidden="true" className="spec-science__plot" viewBox={`0 0 ${width} ${height}`}>
        <path d={`M8 8V${height - 8}H${width - 8}`} fill="none" stroke="var(--line)" />
        {plots.map(({ x, cx, cy }) => (
          <circle key={x} cx={cx} cy={cy} r={3} fill="currentColor" />
        ))}
      </svg>
      <div className="md__table spec-block__table">
        <table aria-label={`${xLabel} → ${yLabel}`}>
          <thead>
            <tr>
              <th scope="col">{xLabel}</th>
              <th scope="col">{yLabel}</th>
            </tr>
          </thead>
          <tbody>
            {points.map(({ x, y }) => (
              <tr key={x}>
                <td>{xNum.format(x)}</td>
                <td>{y === null ? (pt ? "Indefinido" : "Undefined") : num.format(y)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {points.some(({ y }) => y === null) && (
        <p className="spec-block__note">
          {pt ? "Pontos sem valor finito não aparecem no gráfico." : "Points without a finite value are not plotted."}
        </p>
      )}
      <p className="spec-block__text" aria-live="polite">
        {step + 1}/{last + 1} · {science.steps[step]}
      </p>
      {last > 0 && (
        <div className="spec-block__actions" data-align="start">
          <Button variant="ghost" size="sm" disabled={step === 0} onClick={() => move(step - 1)}>
            {pt ? "Voltar" : "Previous"}
          </Button>
          <Button variant="ghost" size="sm" disabled={step >= last} onClick={() => move(step + 1)}>
            {pt ? "Avançar" : "Next"}
          </Button>
          {!reduced && step < last && (
            <Button variant="ghost" size="sm" onClick={() => setPlaying(!playing)}>
              {playing ? (pt ? "Pausar" : "Pause") : pt ? "Reproduzir" : "Play"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
