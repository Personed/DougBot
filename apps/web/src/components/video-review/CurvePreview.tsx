import type { VideoTimelineSpeedPoint } from "@talos/client";

/*
 * A clip's speed ramp or camera move as a small curve (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md):
 * time runs left to right, the speed (on a log scale, 1.0× dashed) or the camera's scale up the side, each stretch
 * bent by its easing. The words (start, peak and end) are HTML under the drawing, crisp at any size.
 */

const W = 120;
const H = 48;
const PAD = 4;

const speedText = (v: number) => `${v >= 10 ? Math.round(v) : v.toFixed(1)}×`;
const scaleText = (v: number) => `${Math.round(v * 100)}%`;

/** A stretch from `(x0, y0)` to `(x1, y1)` as SVG's cubic, bent by its easing. */
function bend(x0: number, y0: number, x1: number, y1: number, easing: string | undefined): string {
  const dx = x1 - x0;
  switch (easing) {
    case "linear":
      return `L ${x1} ${y1}`;
    case "whip":
      // Holds, then snaps: the speed of a whip pan.
      return `C ${x0 + dx * 0.8} ${y0}, ${x0 + dx * 0.92} ${y1}, ${x1} ${y1}`;
    case "ease":
      return `C ${x0 + dx * 0.42} ${y0}, ${x0 + dx * 0.58} ${y1}, ${x1} ${y1}`;
    default:
      return `C ${x0 + dx * 0.5} ${y0}, ${x0 + dx * 0.5} ${y1}, ${x1} ${y1}`;
  }
}

function SpeedCurve({
  points,
  durationMs,
  compact,
}: {
  points: VideoTimelineSpeedPoint[];
  durationMs: number;
  compact?: boolean;
}) {
  const sorted = [...points].sort((a, b) => a.offsetMs - b.offsetMs);
  if (sorted.length === 0) return null;
  const span = Math.max(1, durationMs, sorted.at(-1)?.offsetMs ?? 0);
  const speeds = sorted.map((p) => Math.max(0.05, p.speed));
  const lo = Math.log(Math.min(0.5, ...speeds));
  const hi = Math.log(Math.max(2, ...speeds));
  const x = (ms: number) => PAD + (Math.min(span, Math.max(0, ms)) / span) * (W - 2 * PAD);
  const y = (speed: number) => H - PAD - ((Math.log(Math.max(0.05, speed)) - lo) / (hi - lo)) * (H - 2 * PAD);
  const first = sorted[0] as VideoTimelineSpeedPoint;
  let d = `M ${PAD} ${y(first.speed)} L ${x(first.offsetMs)} ${y(first.speed)}`;
  for (let i = 1; i < sorted.length; i += 1) {
    const a = sorted[i - 1] as VideoTimelineSpeedPoint;
    const b = sorted[i] as VideoTimelineSpeedPoint;
    d += ` ${bend(x(a.offsetMs), y(a.speed), x(b.offsetMs), y(b.speed), b.easing)}`;
  }
  const last = sorted.at(-1) as VideoTimelineSpeedPoint;
  d += ` L ${W - PAD} ${y(last.speed)}`;
  const peak = sorted.reduce((m, p) => (Math.abs(Math.log(p.speed)) > Math.abs(Math.log(m.speed)) ? p : m), first);
  const pills = [first, peak, last].filter((p, i, all) => all.indexOf(p) === i);
  return (
    <>
      <svg className="vr-curve__plot" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <line className="vr-curve__base" x1={PAD} x2={W - PAD} y1={y(1)} y2={y(1)} />
        <path className="vr-curve__line" d={d} />
        {sorted.map((p) => (
          <circle
            key={`${p.offsetMs}:${p.speed}`}
            className="vr-curve__dot"
            cx={x(p.offsetMs)}
            cy={y(p.speed)}
            r={1.8}
          />
        ))}
      </svg>
      {!compact && (
        <span className="vr-curve__pills">
          {pills.map((p) => (
            <span key={`${p.offsetMs}:${p.speed}`} className="vr-curve__pill" data-peak={p === peak || undefined}>
              {speedText(p.speed)}
            </span>
          ))}
        </span>
      )}
    </>
  );
}

/** An easing as a function of 0..1, for the camera's scale over the clip. */
function eased(t: number, easing: string | undefined): number {
  switch (easing) {
    case "linear":
      return t;
    case "whip":
      return t < 0.7 ? 0.15 * (t / 0.7) ** 2 : 0.15 + 0.85 * (1 - (1 - (t - 0.7) / 0.3) ** 3);
    case "ease":
      return t * t * (3 - 2 * t);
    default:
      // Smooth: an editor's Easy Ease, slower at both ends.
      return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
  }
}

function CameraCurve({
  fromScale = 1,
  toScale = 1,
  easing,
  motionBlur,
  shutterAngle,
  compact,
  blurLabel,
}: {
  fromScale?: number;
  toScale?: number;
  easing?: string;
  motionBlur?: boolean;
  shutterAngle?: number;
  compact?: boolean;
  blurLabel: (deg: number) => string;
}) {
  const lo = Math.min(fromScale, toScale, 1) * 0.96;
  const hi = Math.max(fromScale, toScale, 1) * 1.04;
  const y = (s: number) => H - PAD - ((s - lo) / Math.max(0.0001, hi - lo)) * (H - 2 * PAD);
  const steps = 24;
  const d = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const s = fromScale + (toScale - fromScale) * eased(t, easing);
    return `${i === 0 ? "M" : "L"} ${PAD + t * (W - 2 * PAD)} ${y(s)}`;
  }).join(" ");
  return (
    <>
      <svg className="vr-curve__plot" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <line className="vr-curve__base" x1={PAD} x2={W - PAD} y1={y(1)} y2={y(1)} />
        <path className="vr-curve__line" d={d} />
      </svg>
      {!compact && (
        <span className="vr-curve__pills">
          <span className="vr-curve__pill">{scaleText(fromScale)}</span>
          <span className="vr-curve__pill" data-peak>
            {scaleText(toScale)}
          </span>
          {motionBlur && <span className="vr-curve__pill vr-curve__pill--blur">{blurLabel(shutterAngle ?? 180)}</span>}
        </span>
      )}
    </>
  );
}

export type CurvePreviewProps =
  | {
      kind: "speedRamp";
      points: VideoTimelineSpeedPoint[];
      /** The clip's length, the curve's width in time. */
      durationMs: number;
      compact?: boolean;
      label?: string;
    }
  | {
      kind: "camera";
      fromScale?: number;
      toScale?: number;
      easing?: string;
      motionBlur?: boolean;
      shutterAngle?: number;
      compact?: boolean;
      label?: string;
      /** "Motion blur 180°" in the reader's words. */
      blurLabel: (deg: number) => string;
    };

export function CurvePreview(props: CurvePreviewProps) {
  return (
    <span className="vr-curve" data-compact={props.compact || undefined} role="img" aria-label={props.label}>
      {props.kind === "speedRamp" ? (
        <SpeedCurve points={props.points} durationMs={props.durationMs} compact={props.compact} />
      ) : (
        <CameraCurve {...props} />
      )}
    </span>
  );
}
