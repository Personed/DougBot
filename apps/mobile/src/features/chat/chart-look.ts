import { type AgentColorName, gradientOf, isHexColor } from "@talos/ui/agent/engine";
import { smoothPath } from "@talos/ui/sky/chart";
import { mix } from "@talos/ui/sky/math";

/**
 * Pure Vidro geometry and tone helpers for mobile charts (no Bayer pixel dither): resolves the bot's own hex color
 * (or legacy sky palette name) to the stroke/fill/slices used by web TALOS (`tiles.ts` / `GlassRing`) and builds
 * smooth vector SVG paths for Skia rings and area washes.
 */

const round2 = (n: number) => Number(n.toFixed(2));

const resolveBaseColor = (accent: string | undefined): string =>
  accent && isHexColor(accent) ? accent : gradientOf((accent as AgentColorName | undefined) ?? "sky")[0];

/** TALOS stroke and glass fill tones matching Web `widgetTones` (`packages/ui/src/widgets/tiles.ts`). */
export function chartGlassTones(
  accent: string | undefined,
  dark: boolean,
): { stroke: string; fill: string; softFill: string } {
  const cor = resolveBaseColor(accent);
  return {
    stroke: dark ? cor : mix(cor, "#000000", 0.55),
    fill: cor,
    softFill: dark ? mix(cor, "#ffffff", 0.14) : mix(cor, "#000000", 0.12),
  };
}

/** Tonal slices for ring/pie charts in one bot's color, matching Web `glassSlices` (`packages/ui/src/widgets/tiles.ts`). */
export function chartGlassSlices(accent: string | undefined, dark: boolean): string[] {
  const cor = resolveBaseColor(accent);
  const base = dark ? cor : mix(cor, "#000000", 0.2);
  return [
    base,
    mix(base, "#000000", 0.4),
    mix(base, "#ffffff", 0.45),
    mix(base, "#000000", 0.62),
    mix(base, "#ffffff", 0.7),
    mix(base, dark ? "#ffffff" : "#000000", 0.82),
  ];
}

export interface DonutArc {
  index: number;
  d: string;
}

/** Clean vector arc paths around a ring starting at 12 o'clock clockwise, leaving a subtle gap between slices. */
export function donutArcPaths(size: number, shares: readonly number[], strokeWidth: number): DonutArc[] {
  if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(strokeWidth) || strokeWidth <= 0) return [];
  const c = size / 2;
  const r = c - strokeWidth / 2;
  if (r <= 0) return [];

  const positiveCount = shares.filter((s) => Number.isFinite(s) && s > 0).length;
  if (positiveCount === 0) return [];

  const gapAngle = positiveCount > 1 ? Math.min(2.5 / r, 0.08) : 0;
  const arcs: DonutArc[] = [];
  let cursor = -Math.PI / 2;

  for (let i = 0; i < shares.length; i++) {
    const share = shares[i] ?? 0;
    if (!Number.isFinite(share) || share <= 0) continue;
    const sweep = Math.min(1, share) * Math.PI * 2;
    const drawSweep = sweep - gapAngle;

    if (positiveCount === 1 && share >= 0.9999) {
      const midY = round2(c + r);
      const topY = round2(c - r);
      const cx = round2(c);
      const rr = round2(r);
      arcs.push({
        index: i,
        d: `M ${cx} ${topY} A ${rr} ${rr} 0 1 1 ${cx} ${midY} A ${rr} ${rr} 0 1 1 ${cx} ${topY}`,
      });
      break;
    }

    if (drawSweep > 0.01) {
      const start = cursor + gapAngle / 2;
      const end = start + drawSweep;
      const x0 = round2(c + r * Math.cos(start));
      const y0 = round2(c + r * Math.sin(start));
      const x1 = round2(c + r * Math.cos(end));
      const y1 = round2(c + r * Math.sin(end));
      const largeArc = drawSweep > Math.PI ? 1 : 0;
      const rr = round2(r);
      arcs.push({
        index: i,
        d: `M ${x0} ${y0} A ${rr} ${rr} 0 ${largeArc} 1 ${x1} ${y1}`,
      });
    }
    cursor += sweep;
  }

  return arcs;
}

/** Closed smooth SVG area path down to `height` under the spline curve returned by `smoothPath`. */
export function areaFillPath(points: readonly (readonly [number, number])[], height: number): string {
  if (points.length < 2 || !Number.isFinite(height)) return "";
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return "";
  const curve = smoothPath(points);
  if (!curve) return "";
  return `${curve} L${last[0]},${height} L${first[0]},${height} Z`;
}
