/**
 * Orthogonal bus routing and focus-highlight computation for Equipe › Mapa (ADR 0148).
 *
 * Keeps SVG paths in the horizontal corridors between bands (people -> supervisors -> channel rows)
 * and the vertical gutters between columns so edges route around boxes instead of crossing cards and text.
 */

export type MapEdgeKind = "owner" | "line" | "ask";

export interface MapLayers {
  owner: boolean;
  line: boolean;
  ask: boolean;
}

export interface MapPoint {
  x: number;
  y: number;
}

/** Bounding box in canvas-local coordinates (relative to `.team-map__canvas`). */
export interface MapRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface MapColBox {
  id: string;
  rect: MapRect;
}

export interface MapAgentAnchor {
  id: string;
  colId: string;
  /** Vertical midpoint of the agent's card, or of its collapsed column when the column is collapsed. */
  centerY: number;
  collapsed: boolean;
}

export interface MapLayoutSnapshot {
  canvasWidth: number;
  canvasHeight: number;
  people: Map<string, MapRect>;
  supervisors: Map<string, MapRect>;
  columns: MapColBox[];
  agents: Map<string, MapAgentAnchor>;
}

export interface MapEdgeSpec {
  owner: { personId: string; colId: string; agentIds: string[] }[];
  line: { supId: string; agentId: string }[];
  ask: { askerId: string; targetId: string }[];
}

export interface MapEdge {
  key: string;
  kind: MapEdgeKind;
  d: string;
  /** Points of the routed polyline (kept for geometry testing and endpoint anchors). */
  points: MapPoint[];
  /** Endpoint dots placed cleanly on column borders. */
  dots: MapPoint[];
  personIds: string[];
  supIds: string[];
  agentIds: string[];
  colIds: string[];
}

export type MapFocusTarget =
  | { kind: "person"; id: string }
  | { kind: "sup"; id: string }
  | { kind: "agent"; id: string }
  | { kind: "col"; id: string };

export interface MapHighlight {
  activeEdges: Set<string>;
  activePeople: Set<string>;
  activeSups: Set<string>;
  activeAgents: Set<string>;
  activeCols: Set<string>;
}

const CORNER_RADIUS = 8;
const LANE_STEP = 5;
const EDGE_MARGIN = 6;
const ROW_TOLERANCE = 12;

const round = (n: number) => Math.round(n * 10) / 10;

const clamp = (value: number, min: number, max: number) =>
  min <= max ? Math.max(min, Math.min(max, value)) : (min + max) / 2;

/** Removes duplicate and collinear waypoints so corner rounding sees only real 90-degree turns. */
export function simplifyPolyline(raw: readonly MapPoint[]): MapPoint[] {
  const deduped: MapPoint[] = [];
  for (const pt of raw) {
    const prev = deduped.at(-1);
    if (!prev || Math.abs(prev.x - pt.x) > 0.5 || Math.abs(prev.y - pt.y) > 0.5) {
      deduped.push({ x: round(pt.x), y: round(pt.y) });
    }
  }
  if (deduped.length <= 2) return deduped;
  const out: MapPoint[] = [deduped[0] as MapPoint];
  for (let i = 1; i < deduped.length - 1; i++) {
    const a = out.at(-1) as MapPoint;
    const b = deduped[i] as MapPoint;
    const c = deduped[i + 1] as MapPoint;
    const sameX = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5;
    const sameY = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5;
    if (!sameX && !sameY) out.push(b);
  }
  out.push(deduped.at(-1) as MapPoint);
  return out;
}

/** Converts an orthogonal polyline into an SVG path string with rounded corners (`Q`). */
export function buildOrthogonalPath(rawPoints: readonly MapPoint[], radius = CORNER_RADIUS): string {
  const pts = simplifyPolyline(rawPoints);
  if (pts.length < 2) return "";
  const first = pts[0] as MapPoint;
  const parts: string[] = [`M${first.x},${first.y}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1] as MapPoint;
    const curr = pts[i] as MapPoint;
    const next = pts[i + 1] as MapPoint;
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(radius, d1 / 2, d2 / 2);
    if (r < 0.5) {
      parts.push(`L${curr.x},${curr.y}`);
      continue;
    }
    const inX = round(curr.x - ((curr.x - prev.x) / d1) * r);
    const inY = round(curr.y - ((curr.y - prev.y) / d1) * r);
    const outX = round(curr.x + ((next.x - curr.x) / d2) * r);
    const outY = round(curr.y + ((next.y - curr.y) / d2) * r);
    parts.push(`L${inX},${inY} Q${curr.x},${curr.y} ${outX},${outY}`);
  }
  const last = pts.at(-1) as MapPoint;
  parts.push(`L${last.x},${last.y}`);
  return parts.join(" ");
}

interface ColRow {
  rowIndex: number;
  cols: MapColBox[];
  minTop: number;
  maxBottom: number;
}

/** Groups channel columns into visual rows by their `top` offset, sorted left-to-right within each row. */
export function groupColumnsIntoRows(columns: readonly MapColBox[]): ColRow[] {
  const sorted = [...columns].sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left);
  const rows: ColRow[] = [];
  for (const col of sorted) {
    const last = rows.at(-1);
    if (last && Math.abs(col.rect.top - last.minTop) <= ROW_TOLERANCE) {
      last.cols.push(col);
      last.minTop = Math.min(last.minTop, col.rect.top);
      last.maxBottom = Math.max(last.maxBottom, col.rect.bottom);
    } else {
      rows.push({
        rowIndex: rows.length,
        cols: [col],
        minTop: col.rect.top,
        maxBottom: col.rect.bottom,
      });
    }
  }
  for (const row of rows) row.cols.sort((a, b) => a.rect.left - b.rect.left);
  return rows;
}

interface BandInterval {
  min: number;
  max: number;
  center: number;
}

/** Allocates parallel lanes inside a corridor or gutter, spreading lines symmetrically around its center. */
class LaneAllocator {
  private counts = new Map<string, number>();

  /** Registers an edge on a corridor key and returns its 0-based slot index. */
  reserve(key: string): number {
    const idx = this.counts.get(key) ?? 0;
    this.counts.set(key, idx + 1);
    return idx;
  }

  /** Resolves the coordinate for `slot` within `[min, max]`, centered on `center` with `step` spacing. */
  resolve(key: string, slot: number, interval: BandInterval, step = LANE_STEP): number {
    const total = this.counts.get(key) ?? 1;
    const safeMin = interval.min + EDGE_MARGIN;
    const safeMax = interval.max - EDGE_MARGIN;
    if (total <= 1 || safeMax <= safeMin) return round(clamp(interval.center, interval.min, interval.max));
    const span = Math.min(safeMax - safeMin, (total - 1) * step);
    const effectiveStep = span / (total - 1);
    const start = interval.center - span / 2;
    return round(clamp(start + slot * effectiveStep, safeMin, safeMax));
  }
}

/** Spreads exit/entry ports evenly along the middle 60% of a box's horizontal edge. */
function spreadPortX(rect: MapRect, index: number, total: number): number {
  const center = rect.left + rect.width / 2;
  if (total <= 1 || rect.width <= 0) return round(center);
  const usable = Math.min(rect.width * 0.6, (total - 1) * 14);
  const start = center - usable / 2;
  return round(start + (usable * index) / (total - 1));
}

/** Checks whether a vertical line at `x` clears every rect in `obstacles` by at least `margin` px. */
function isVerticalClear(x: number, obstacles: readonly MapRect[], margin = EDGE_MARGIN): boolean {
  return obstacles.every((r) => x <= r.left - margin || x >= r.right + margin);
}

/** Candidate vertical gaps across a horizontal band of boxes (outer margins + gaps between adjacent boxes). */
function verticalGapsAcross(rects: readonly MapRect[], canvasWidth: number): number[] {
  if (rects.length === 0) return [];
  const sorted = [...rects].sort((a, b) => a.left - b.left);
  const candidates: number[] = [];
  const first = sorted[0] as MapRect;
  const last = sorted.at(-1) as MapRect;
  const leftMargin = Math.max(8, first.left - 14);
  if (isVerticalClear(leftMargin, sorted, 4)) candidates.push(leftMargin);
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i] as MapRect;
    const b = sorted[i + 1] as MapRect;
    if (b.left - a.right >= 8) candidates.push((a.right + b.left) / 2);
  }
  const rightMargin = Math.min(canvasWidth - 8, last.right + 14);
  if (isVerticalClear(rightMargin, sorted, 4)) candidates.push(rightMargin);
  return candidates;
}

/** Picks the closest candidate coordinate to `target`, or `fallback` if none exist. */
function closestTo(candidates: readonly number[], target: number, fallback: number): number {
  if (candidates.length === 0) return round(fallback);
  let best = candidates[0] as number;
  let bestDist = Math.abs(best - target);
  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i] as number;
    const d = Math.abs(c - target);
    if (d < bestDist) {
      best = c;
      bestDist = d;
    }
  }
  return round(best);
}

/**
 * Computes clean orthogonal bus-routed SVG paths for all visible edge layers.
 */
export function routeMapEdges(
  layout: MapLayoutSnapshot,
  specs: MapEdgeSpec,
  layers: MapLayers = { owner: true, line: true, ask: true },
): MapEdge[] {
  const colById = new Map(layout.columns.map((c) => [c.id, c]));
  const rows = groupColumnsIntoRows(layout.columns);
  const rowOfCol = new Map<string, { row: ColRow; indexInRow: number }>();
  for (const row of rows) {
    row.cols.forEach((col, indexInRow) => {
      rowOfCol.set(col.id, { row, indexInRow });
    });
  }

  const peopleRects = [...layout.people.values()];
  const supRects = [...layout.supervisors.values()];
  const firstRowTop = rows[0]?.minTop ?? layout.canvasHeight;
  const lastRowBottom = rows.at(-1)?.maxBottom ?? layout.canvasHeight;

  const peopleBottom = peopleRects.length > 0 ? Math.max(...peopleRects.map((r) => r.bottom)) : 0;
  const bandTop = supRects.length > 0 ? Math.min(...supRects.map((r) => r.top)) : null;
  const bandBottom = supRects.length > 0 ? Math.max(...supRects.map((r) => r.bottom)) : null;

  // Horizontal corridors between bands and between column rows.
  const corridorPeople: BandInterval = {
    min: peopleBottom,
    max: bandTop ?? firstRowTop,
    center: (peopleBottom + (bandTop ?? firstRowTop)) / 2,
  };
  const corridorBand: BandInterval =
    bandBottom !== null
      ? { min: bandBottom, max: firstRowTop, center: (bandBottom + firstRowTop) / 2 }
      : corridorPeople;

  const rowCorridors: BandInterval[] = rows.map((row, idx) => {
    if (idx === 0) return corridorBand;
    const prev = rows[idx - 1] as ColRow;
    return {
      min: prev.maxBottom,
      max: row.minTop,
      center: (prev.maxBottom + row.minTop) / 2,
    };
  });
  const bottomCorridor: BandInterval = {
    min: lastRowBottom,
    max: Math.min(layout.canvasHeight - 6, lastRowBottom + 28),
    center: Math.min(layout.canvasHeight - 10, lastRowBottom + 14),
  };

  // Vertical gutters for each row (left outer, inter-column midpoints, right outer).
  const rowGutters = rows.map((row) => {
    const xs: { min: number; max: number; center: number }[] = [];
    const first = row.cols[0];
    const last = row.cols.at(-1);
    if (!first || !last) return xs;
    xs.push({
      min: 4,
      max: first.rect.left,
      center: Math.max(8, first.rect.left - 12),
    });
    for (let i = 0; i < row.cols.length - 1; i++) {
      const l = row.cols[i] as MapColBox;
      const r = row.cols[i + 1] as MapColBox;
      xs.push({
        min: l.rect.right,
        max: r.rect.left,
        center: (l.rect.right + r.rect.left) / 2,
      });
    }
    xs.push({
      min: last.rect.right,
      max: layout.canvasWidth - 4,
      center: Math.min(layout.canvasWidth - 8, last.rect.right + 12),
    });
    return xs;
  });

  // Helper: vertical gutters that are completely clear of every column in rows [0 .. maxRowExclusive - 1].
  const clearGuttersAbove = (maxRowExclusive: number): BandInterval[] => {
    const obstacles = rows.slice(0, maxRowExclusive).flatMap((r) => r.cols.map((c) => c.rect));
    const base = rowGutters[0] ?? [];
    const clear = base.filter((g) => isVerticalClear(g.center, obstacles, 2));
    if (clear.length > 0) return clear;
    const minLeft = obstacles.length > 0 ? Math.min(...obstacles.map((r) => r.left)) : 16;
    const maxRight = obstacles.length > 0 ? Math.max(...obstacles.map((r) => r.right)) : layout.canvasWidth - 16;
    return [
      { min: 4, max: minLeft, center: Math.max(8, minLeft - 10) },
      { min: maxRight, max: layout.canvasWidth - 4, center: Math.min(layout.canvasWidth - 8, maxRight + 10) },
    ];
  };

  const supGaps = verticalGapsAcross(supRects, layout.canvasWidth);
  const lanes = new LaneAllocator();

  // Pass 1: plan each edge's corridor/gutter reservations so lane spreading knows exact counts.
  interface PlannedOwner {
    kind: "owner";
    key: string;
    personId: string;
    colId: string;
    agentIds: string[];
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    colRow: number;
    peopleSlot: number;
    needsBandBypass: boolean;
    bandPassX: number | null;
    bandSlot: number | null;
    gutterInterval: BandInterval | null;
    gutterKey: string | null;
    gutterSlot: number | null;
    rowCorridorKey: string | null;
    rowCorridorSlot: number | null;
  }

  interface PlannedLine {
    kind: "line";
    key: string;
    supId: string;
    agentId: string;
    colId: string;
    x0: number;
    y0: number;
    targetX: number;
    targetY: number;
    bandSlot: number;
    gutterInterval: BandInterval;
    gutterKey: string;
    gutterSlot: number;
    // If upper rows block the target column's direct gutter, detour via clear upper gutter + row corridor.
    upperGutterInterval: BandInterval | null;
    upperGutterKey: string | null;
    upperGutterSlot: number | null;
    rowCorridorKey: string | null;
    rowCorridorSlot: number | null;
    colRow: number;
  }

  interface PlannedAsk {
    kind: "ask";
    key: string;
    askerId: string;
    targetId: string;
    colIds: string[];
    mode: "same-col" | "adjacent" | "corridor";
    xA: number;
    yA: number;
    xB: number;
    yB: number;
    gutterA: BandInterval;
    gutterAKey: string;
    gutterASlot: number;
    gutterB?: BandInterval;
    gutterBKey?: string;
    gutterBSlot?: number;
    corridor?: BandInterval;
    corridorKey?: string;
    corridorSlot?: number;
  }

  const plannedOwners: PlannedOwner[] = [];
  if (layers.owner) {
    // Group by person & target column to spread ports evenly and avoid crossings.
    const valid = specs.owner.filter((o) => layout.people.has(o.personId) && colById.has(o.colId));
    const byPerson = new Map<string, typeof valid>();
    const byCol = new Map<string, typeof valid>();
    for (const o of valid) {
      byPerson.set(o.personId, [...(byPerson.get(o.personId) ?? []), o]);
      byCol.set(o.colId, [...(byCol.get(o.colId) ?? []), o]);
    }
    for (const list of byPerson.values()) {
      list.sort((a, b) => (colById.get(a.colId)?.rect.left ?? 0) - (colById.get(b.colId)?.rect.left ?? 0));
    }
    for (const list of byCol.values()) {
      list.sort((a, b) => (layout.people.get(a.personId)?.left ?? 0) - (layout.people.get(b.personId)?.left ?? 0));
    }
    // Sort globally so lane slots follow left-to-right order (minimizes crossings inside the corridor).
    valid.sort(
      (a, b) =>
        (layout.people.get(a.personId)?.left ?? 0) - (layout.people.get(b.personId)?.left ?? 0) ||
        (colById.get(a.colId)?.rect.left ?? 0) - (colById.get(b.colId)?.rect.left ?? 0),
    );

    for (const o of valid) {
      const pRect = layout.people.get(o.personId) as MapRect;
      const cBox = colById.get(o.colId) as MapColBox;
      const colInfo = rowOfCol.get(o.colId);
      const colRow = colInfo?.row.rowIndex ?? 0;

      const pList = byPerson.get(o.personId) ?? [o];
      const cList = byCol.get(o.colId) ?? [o];
      const x0 = spreadPortX(pRect, pList.indexOf(o), pList.length);
      const x1 = spreadPortX(cBox.rect, cList.indexOf(o), cList.length);
      const y0 = round(pRect.bottom);
      const y1 = round(cBox.rect.top);

      const peopleSlot = lanes.reserve("corridor:people");

      // Determine whether a vertical drop to x1 or gutter crosses any supervisor node.
      let gutterInterval: BandInterval | null = null;
      let gutterKey: string | null = null;
      let gutterSlot: number | null = null;
      let rowCorridorKey: string | null = null;
      let rowCorridorSlot: number | null = null;

      let verticalTargetX = x1;
      if (colRow > 0) {
        const gutters = clearGuttersAbove(colRow);
        const picked = gutters.reduce((best, g) => (Math.abs(g.center - x1) < Math.abs(best.center - x1) ? g : best));
        gutterInterval = picked;
        gutterKey = `gutter:v:${round(picked.center)}`;
        gutterSlot = lanes.reserve(gutterKey);
        rowCorridorKey = `corridor:row:${colRow}`;
        rowCorridorSlot = lanes.reserve(rowCorridorKey);
        verticalTargetX = picked.center;
      }

      const needsBandBypass = supRects.length > 0 && !isVerticalClear(verticalTargetX, supRects);
      const bandPassX = needsBandBypass ? closestTo(supGaps, (x0 + verticalTargetX) / 2, verticalTargetX) : null;
      const bandSlot = needsBandBypass ? lanes.reserve("corridor:band") : null;

      plannedOwners.push({
        kind: "owner",
        key: `o-${o.personId}-${o.colId}`,
        personId: o.personId,
        colId: o.colId,
        agentIds: o.agentIds,
        x0,
        y0,
        x1,
        y1,
        colRow,
        peopleSlot,
        needsBandBypass,
        bandPassX,
        bandSlot,
        gutterInterval,
        gutterKey,
        gutterSlot,
        rowCorridorKey,
        rowCorridorSlot,
      });
    }
  }

  const plannedLines: PlannedLine[] = [];
  if (layers.line) {
    const valid = specs.line.filter((l) => layout.supervisors.has(l.supId) && layout.agents.has(l.agentId));
    const bySup = new Map<string, typeof valid>();
    for (const l of valid) {
      bySup.set(l.supId, [...(bySup.get(l.supId) ?? []), l]);
    }
    for (const list of bySup.values()) {
      list.sort((a, b) => {
        const colA = colById.get(layout.agents.get(a.agentId)?.colId ?? "");
        const colB = colById.get(layout.agents.get(b.agentId)?.colId ?? "");
        return (colA?.rect.left ?? 0) - (colB?.rect.left ?? 0);
      });
    }

    for (const l of valid) {
      const sRect = layout.supervisors.get(l.supId) as MapRect;
      const anchor = layout.agents.get(l.agentId) as MapAgentAnchor;
      const colInfo = rowOfCol.get(anchor.colId);
      const colBox = colById.get(anchor.colId);
      if (!colInfo || !colBox) continue;

      const sList = bySup.get(l.supId) ?? [l];
      const x0 = spreadPortX(sRect, sList.indexOf(l), sList.length);
      const y0 = round(sRect.bottom);
      const colRow = colInfo.row.rowIndex;
      const guttersForRow = rowGutters[colRow] ?? [];
      const leftGutter = guttersForRow[colInfo.indexInRow] ?? {
        min: 4,
        max: colBox.rect.left,
        center: Math.max(8, colBox.rect.left - 12),
      };
      const rightGutter = guttersForRow[colInfo.indexInRow + 1] ?? {
        min: colBox.rect.right,
        max: layout.canvasWidth - 4,
        center: Math.min(layout.canvasWidth - 8, colBox.rect.right + 12),
      };

      // Choose the column side closer to the supervisor's exit X (prefers left on ties).
      const useLeft = Math.abs(x0 - leftGutter.center) <= Math.abs(x0 - rightGutter.center);
      const chosenGutter = useLeft ? leftGutter : rightGutter;
      const targetX = round(useLeft ? colBox.rect.left : colBox.rect.right);
      const targetY = round(anchor.centerY);

      const bandSlot = lanes.reserve("corridor:band");
      const gutterKey = `gutter:v:${round(chosenGutter.center)}`;
      const gutterSlot = lanes.reserve(gutterKey);

      // Verify if chosenGutter passes cleanly through upper rows (always true on uniform CSS grid,
      // but handled explicitly for irregular widths too).
      let upperGutterInterval: BandInterval | null = null;
      let upperGutterKey: string | null = null;
      let upperGutterSlot: number | null = null;
      let rowCorridorKey: string | null = null;
      let rowCorridorSlot: number | null = null;
      if (colRow > 0) {
        const upperObstacles = rows.slice(0, colRow).flatMap((r) => r.cols.map((c) => c.rect));
        if (!isVerticalClear(chosenGutter.center, upperObstacles, 2)) {
          const clearUpper = clearGuttersAbove(colRow);
          upperGutterInterval = clearUpper.reduce((best, g) =>
            Math.abs(g.center - chosenGutter.center) < Math.abs(best.center - chosenGutter.center) ? g : best,
          );
          upperGutterKey = `gutter:v:${round(upperGutterInterval.center)}`;
          upperGutterSlot = lanes.reserve(upperGutterKey);
          rowCorridorKey = `corridor:row:${colRow}`;
          rowCorridorSlot = lanes.reserve(rowCorridorKey);
        }
      }

      plannedLines.push({
        kind: "line",
        key: `l-${l.supId}-${l.agentId}`,
        supId: l.supId,
        agentId: l.agentId,
        colId: anchor.colId,
        x0,
        y0,
        targetX,
        targetY,
        bandSlot,
        gutterInterval: chosenGutter,
        gutterKey,
        gutterSlot,
        upperGutterInterval,
        upperGutterKey,
        upperGutterSlot,
        rowCorridorKey,
        rowCorridorSlot,
        colRow,
      });
    }
  }

  const plannedAsks: PlannedAsk[] = [];
  if (layers.ask) {
    const seenPairs = new Set<string>();
    for (const c of specs.ask) {
      if (c.askerId === c.targetId) continue;
      const pairKey = [c.askerId, c.targetId].sort().join("|");
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const a = layout.agents.get(c.askerId);
      const b = layout.agents.get(c.targetId);
      if (!a || !b) continue;
      const infoA = rowOfCol.get(a.colId);
      const infoB = rowOfCol.get(b.colId);
      const colA = colById.get(a.colId);
      const colB = colById.get(b.colId);
      if (!infoA || !infoB || !colA || !colB) continue;

      if (a.colId === b.colId) {
        // Both agents in the same column: skip if collapsed into the same header.
        if ((a.collapsed && b.collapsed) || Math.abs(a.centerY - b.centerY) < 4) continue;
        const guttersForRow = rowGutters[infoA.row.rowIndex] ?? [];
        const rightGutter = guttersForRow[infoA.indexInRow + 1] ?? {
          min: colA.rect.right,
          max: layout.canvasWidth - 4,
          center: Math.min(layout.canvasWidth - 8, colA.rect.right + 12),
        };
        const gutterAKey = `gutter:v:${round(rightGutter.center)}`;
        const gutterASlot = lanes.reserve(gutterAKey);
        plannedAsks.push({
          kind: "ask",
          key: `a-${pairKey}`,
          askerId: c.askerId,
          targetId: c.targetId,
          colIds: [a.colId],
          mode: "same-col",
          xA: round(colA.rect.right),
          yA: round(a.centerY),
          xB: round(colA.rect.right),
          yB: round(b.centerY),
          gutterA: rightGutter,
          gutterAKey,
          gutterASlot,
        });
        continue;
      }

      const sameRow = infoA.row.rowIndex === infoB.row.rowIndex;
      const adjacent = sameRow && Math.abs(infoA.indexInRow - infoB.indexInRow) === 1;
      if (adjacent) {
        const [leftInfo, leftAnchor, leftCol, rightAnchor, rightCol] =
          infoA.indexInRow < infoB.indexInRow ? [infoA, a, colA, b, colB] : [infoB, b, colB, a, colA];
        const guttersForRow = rowGutters[leftInfo.row.rowIndex] ?? [];
        const midGutter = guttersForRow[leftInfo.indexInRow + 1] ?? {
          min: leftCol.rect.right,
          max: rightCol.rect.left,
          center: (leftCol.rect.right + rightCol.rect.left) / 2,
        };
        const gutterAKey = `gutter:v:${round(midGutter.center)}`;
        const gutterASlot = lanes.reserve(gutterAKey);
        plannedAsks.push({
          kind: "ask",
          key: `a-${pairKey}`,
          askerId: c.askerId,
          targetId: c.targetId,
          colIds: [a.colId, b.colId],
          mode: "adjacent",
          xA: round(leftCol.rect.right),
          yA: round(leftAnchor.centerY),
          xB: round(rightCol.rect.left),
          yB: round(rightAnchor.centerY),
          gutterA: midGutter,
          gutterAKey,
          gutterASlot,
        });
        continue;
      }

      // Non-adjacent in same row, or across different rows: route through adjacent gutters + horizontal corridor.
      const guttersA = rowGutters[infoA.row.rowIndex] ?? [];
      const guttersB = rowGutters[infoB.row.rowIndex] ?? [];
      const aToRight = colA.rect.left <= colB.rect.left;
      const gutterA = aToRight
        ? (guttersA[infoA.indexInRow + 1] ?? {
            min: colA.rect.right,
            max: layout.canvasWidth - 4,
            center: colA.rect.right + 10,
          })
        : (guttersA[infoA.indexInRow] ?? { min: 4, max: colA.rect.left, center: Math.max(8, colA.rect.left - 10) });
      const gutterB = aToRight
        ? (guttersB[infoB.indexInRow] ?? { min: 4, max: colB.rect.left, center: Math.max(8, colB.rect.left - 10) })
        : (guttersB[infoB.indexInRow + 1] ?? {
            min: colB.rect.right,
            max: layout.canvasWidth - 4,
            center: colB.rect.right + 10,
          });
      const xA = round(aToRight ? colA.rect.right : colA.rect.left);
      const xB = round(aToRight ? colB.rect.left : colB.rect.right);

      let corridor: BandInterval;
      let corridorKey: string;
      if (!sameRow) {
        const lowerRow = Math.max(infoA.row.rowIndex, infoB.row.rowIndex);
        corridor = rowCorridors[lowerRow] ?? corridorBand;
        corridorKey = `corridor:row:${lowerRow}`;
      } else {
        const rowIdx = infoA.row.rowIndex;
        const above = rowCorridors[rowIdx] ?? corridorBand;
        const below = rowIdx + 1 < rows.length ? (rowCorridors[rowIdx + 1] as BandInterval) : bottomCorridor;
        const avgY = (a.centerY + b.centerY) / 2;
        if (Math.abs(avgY - below.center) < Math.abs(avgY - above.center)) {
          corridor = below;
          corridorKey = rowIdx + 1 < rows.length ? `corridor:row:${rowIdx + 1}` : "corridor:bottom";
        } else {
          corridor = above;
          corridorKey = rowIdx === 0 ? "corridor:band" : `corridor:row:${rowIdx}`;
        }
      }

      const gutterAKey = `gutter:v:${round(gutterA.center)}`;
      const gutterASlot = lanes.reserve(gutterAKey);
      const gutterBKey = `gutter:v:${round(gutterB.center)}`;
      const gutterBSlot = lanes.reserve(gutterBKey);
      const corridorSlot = lanes.reserve(corridorKey);

      plannedAsks.push({
        kind: "ask",
        key: `a-${pairKey}`,
        askerId: c.askerId,
        targetId: c.targetId,
        colIds: [a.colId, b.colId],
        mode: "corridor",
        xA,
        yA: round(a.centerY),
        xB,
        yB: round(b.centerY),
        gutterA,
        gutterAKey,
        gutterASlot,
        gutterB,
        gutterBKey,
        gutterBSlot,
        corridor,
        corridorKey,
        corridorSlot,
      });
    }
  }

  // Pass 2: materialize polylines and rounded SVG paths using resolved lane coordinates.
  const out: MapEdge[] = [];

  for (const o of plannedOwners) {
    const yPeople = lanes.resolve("corridor:people", o.peopleSlot, corridorPeople);
    const pts: MapPoint[] = [
      { x: o.x0, y: o.y0 },
      { x: o.x0, y: yPeople },
    ];
    if (o.needsBandBypass && o.bandPassX !== null && o.bandSlot !== null) {
      const yBand = lanes.resolve("corridor:band", o.bandSlot, corridorBand);
      pts.push({ x: o.bandPassX, y: yPeople }, { x: o.bandPassX, y: yBand });
      if (
        o.colRow > 0 &&
        o.gutterInterval &&
        o.gutterKey &&
        o.gutterSlot !== null &&
        o.rowCorridorKey &&
        o.rowCorridorSlot !== null
      ) {
        const xGutter = lanes.resolve(o.gutterKey, o.gutterSlot, o.gutterInterval);
        const yRow = lanes.resolve(o.rowCorridorKey, o.rowCorridorSlot, rowCorridors[o.colRow] as BandInterval);
        pts.push({ x: xGutter, y: yBand }, { x: xGutter, y: yRow }, { x: o.x1, y: yRow });
      } else {
        pts.push({ x: o.x1, y: yBand });
      }
    } else if (
      o.colRow > 0 &&
      o.gutterInterval &&
      o.gutterKey &&
      o.gutterSlot !== null &&
      o.rowCorridorKey &&
      o.rowCorridorSlot !== null
    ) {
      const xGutter = lanes.resolve(o.gutterKey, o.gutterSlot, o.gutterInterval);
      const yRow = lanes.resolve(o.rowCorridorKey, o.rowCorridorSlot, rowCorridors[o.colRow] as BandInterval);
      pts.push({ x: xGutter, y: yPeople }, { x: xGutter, y: yRow }, { x: o.x1, y: yRow });
    } else {
      pts.push({ x: o.x1, y: yPeople });
    }
    pts.push({ x: o.x1, y: o.y1 });

    const points = simplifyPolyline(pts);
    out.push({
      key: o.key,
      kind: "owner",
      d: buildOrthogonalPath(points),
      points,
      dots: [{ x: o.x1, y: o.y1 }],
      personIds: [o.personId],
      supIds: [],
      agentIds: o.agentIds,
      colIds: [o.colId],
    });
  }

  for (const l of plannedLines) {
    const yBand = lanes.resolve("corridor:band", l.bandSlot, corridorBand);
    const xGutter = lanes.resolve(l.gutterKey, l.gutterSlot, l.gutterInterval);
    const pts: MapPoint[] = [
      { x: l.x0, y: l.y0 },
      { x: l.x0, y: yBand },
    ];
    if (
      l.upperGutterInterval &&
      l.upperGutterKey &&
      l.upperGutterSlot !== null &&
      l.rowCorridorKey &&
      l.rowCorridorSlot !== null
    ) {
      const xUpper = lanes.resolve(l.upperGutterKey, l.upperGutterSlot, l.upperGutterInterval);
      const yRow = lanes.resolve(l.rowCorridorKey, l.rowCorridorSlot, rowCorridors[l.colRow] as BandInterval);
      pts.push({ x: xUpper, y: yBand }, { x: xUpper, y: yRow }, { x: xGutter, y: yRow });
    } else {
      pts.push({ x: xGutter, y: yBand });
    }
    pts.push({ x: xGutter, y: l.targetY }, { x: l.targetX, y: l.targetY });

    const points = simplifyPolyline(pts);
    out.push({
      key: l.key,
      kind: "line",
      d: buildOrthogonalPath(points),
      points,
      dots: [{ x: l.targetX, y: l.targetY }],
      personIds: [],
      supIds: [l.supId],
      agentIds: [l.supId, l.agentId],
      colIds: [l.colId],
    });
  }

  for (const a of plannedAsks) {
    const xGutterA = lanes.resolve(a.gutterAKey, a.gutterASlot, a.gutterA);
    let pts: MapPoint[];
    if (a.mode === "same-col" || a.mode === "adjacent") {
      pts = [
        { x: a.xA, y: a.yA },
        { x: xGutterA, y: a.yA },
        { x: xGutterA, y: a.yB },
        { x: a.xB, y: a.yB },
      ];
    } else {
      const xGutterB =
        a.gutterB && a.gutterBKey && a.gutterBSlot !== undefined
          ? lanes.resolve(a.gutterBKey, a.gutterBSlot, a.gutterB)
          : xGutterA;
      const yCorridor =
        a.corridor && a.corridorKey && a.corridorSlot !== undefined
          ? lanes.resolve(a.corridorKey, a.corridorSlot, a.corridor)
          : a.yA;
      pts = [
        { x: a.xA, y: a.yA },
        { x: xGutterA, y: a.yA },
        { x: xGutterA, y: yCorridor },
        { x: xGutterB, y: yCorridor },
        { x: xGutterB, y: a.yB },
        { x: a.xB, y: a.yB },
      ];
    }
    const points = simplifyPolyline(pts);
    out.push({
      key: a.key,
      kind: "ask",
      d: buildOrthogonalPath(points),
      points,
      dots: [
        { x: a.xA, y: a.yA },
        { x: a.xB, y: a.yB },
      ],
      personIds: [],
      supIds: [],
      agentIds: [a.askerId, a.targetId],
      colIds: a.colIds,
    });
  }

  return out;
}

/** Whether an edge connects to the currently focused node. */
function edgeMatchesFocus(edge: MapEdge, focus: MapFocusTarget): boolean {
  if (focus.kind === "person") return edge.personIds.includes(focus.id);
  if (focus.kind === "sup") return edge.supIds.includes(focus.id) || edge.agentIds.includes(focus.id);
  if (focus.kind === "agent") return edge.agentIds.includes(focus.id) || edge.supIds.includes(focus.id);
  return edge.colIds.includes(focus.id);
}

/**
 * Computes which edges and nodes should be highlighted when hovering or selecting a person,
 * supervisor, agent, or collapsed column. Returns `null` when nothing is focused.
 */
export function computeMapHighlight(focus: MapFocusTarget | null, edges: readonly MapEdge[]): MapHighlight | null {
  if (!focus) return null;
  const activeEdges = new Set<string>();
  const activePeople = new Set<string>();
  const activeSups = new Set<string>();
  const activeAgents = new Set<string>();
  const activeCols = new Set<string>();

  if (focus.kind === "person") activePeople.add(focus.id);
  else if (focus.kind === "sup") {
    activeSups.add(focus.id);
    activeAgents.add(focus.id);
  } else if (focus.kind === "agent") {
    activeAgents.add(focus.id);
    activeSups.add(focus.id);
  } else if (focus.kind === "col") activeCols.add(focus.id);

  for (const edge of edges) {
    if (!edgeMatchesFocus(edge, focus)) continue;
    activeEdges.add(edge.key);
    for (const id of edge.personIds) activePeople.add(id);
    for (const id of edge.supIds) activeSups.add(id);
    for (const id of edge.agentIds) activeAgents.add(id);
    for (const id of edge.colIds) activeCols.add(id);
  }

  return { activeEdges, activePeople, activeSups, activeAgents, activeCols };
}
