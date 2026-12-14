import type { CSSProperties } from "react";
import { type AgenteParaBot, botDoAgente } from "../brand/talos-time";
import { cx } from "../cx";
import type { AgentColor, AgentEyes } from "./AgentLook";
import { BotFace } from "./BotFace";

/*
 * An agent's work at a glance: a routine's runs, its month, its browser steps, a task's criteria, a mission's plan, a
 * request's time left. Plain elements in the identity's language (docs/adr/doug-0055-redesign-vidro.md; the owner, 27
 * November 2026: "troca tudo que é pixel pela nossa ID visual"): round-ended bars and dots of silver glass, the lime
 * (`--db-verde-acento`) only for what is happening now, `--danger` for a failure and `--warn` for a skip. No canvas,
 * no dither, no agent color (an agent's color stays on its face, ui-polish rule 44). The look is in components.css
 * (`.ac-run-*`, `.ac-plan-strip`, `.ac-crit-pixels`, `.ac-expiry-fuse`, `.ac-page-silhouette`).
 *
 * The props are the ones the pixel marks had, so callers keep working: `color`, `eyes` and `who` no longer tint
 * anything (only `RunLane` still reads `who`, for the bot that stands where the next run is). Decorative: the caller
 * gives the words (an `aria-label` on a `role="img"` holder), except `PlanStrip`, which takes its own `label`.
 */
export type RunPixelStatus = "ok" | "silent" | "failed" | "skipped";
export interface RunPixel {
  status: RunPixelStatus;
  /** 0–1. */
  weight?: number;
  at?: string | Date;
}

/** One cell of the old 2px grid: the marks keep the sizes they had. */
export const CELL = 2;

export type RunWho = AgenteParaBot;

type Vars = CSSProperties & Record<`--${string}`, string | number>;

/** How tall a run stands, as a share of its box: cost for a run that went fine, a stub, the whole box, a short one. */
function runShare(run: RunPixel, min = 0.4) {
  if (run.status === "ok") return min + Math.max(0, Math.min(1, run.weight ?? 1)) * (1 - min);
  if (run.status === "failed") return 1;
  if (run.status === "skipped") return min;
  return 0;
}

/** One run's bar: `--h` is its share of the box; a quiet run (said nothing new) is a short stub (CSS). */
function RunBar({ run, className, style }: { run: RunPixel; className?: string; style?: Vars }) {
  return (
    <i
      className={cx("ac-run-bar", className)}
      data-status={run.status}
      style={{ "--h": runShare(run).toFixed(3), ...style } as Vars}
    />
  );
}

/** The last runs as a row of bars, oldest left; empty slots are a dot on the line, a run at work a lime bar. */
export function RunStrip({
  runs,
  slots = 14,
  running = false,
  className,
}: {
  /** Newest first (as the API sends them). */
  runs: RunPixel[];
  /** Kept for callers: no longer tints the runs. */
  color?: AgentColor;
  /** Kept for callers: no longer tints the runs. */
  who?: RunWho;
  slots?: number;
  /** The newest slot shows a run in progress. */
  running?: boolean;
  className?: string;
}) {
  const shown = runs.slice(0, Math.max(0, slots - (running ? 1 : 0))).reverse();
  const pad = Math.max(0, slots - shown.length - (running ? 1 : 0));
  // 3 cells a bar, 1 between: the width the pixel strip had.
  const width = (slots * 4 - 1) * CELL;
  return (
    <span aria-hidden="true" className={cx("ac-run-strip", className)} style={{ width }}>
      {Array.from({ length: pad }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: slots are positional
        <i key={`e${i}`} className="ac-run-bar" data-status="empty" />
      ))}
      {shown.map((run, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: runs are positional
        <RunBar key={i} run={run} />
      ))}
      {running && <i className="ac-run-bar" data-status="running" />}
    </span>
  );
}

/**
 * One routine's lane on the time horizon: a hairline, past runs as small bars standing on it, future runs as dots
 * and the next one as the agent's bot on the line. While it runs the bot stands at "now", working.
 */
export function RunLane({
  from,
  to,
  now,
  past,
  future,
  running = false,
  who,
  className,
}: {
  from: Date;
  to: Date;
  now: Date;
  past: (RunPixel & { at: string | Date })[];
  future: (string | Date)[];
  /** Kept for callers: no longer tints the runs. */
  color?: AgentColor;
  /** Kept for callers. */
  eyes?: AgentEyes;
  /** Who the agent is: its bot stands where the next run is. */
  who?: RunWho;
  running?: boolean;
  className?: string;
}) {
  const span = to.getTime() - from.getTime() || 1;
  const at = (d: string | Date) => ((new Date(d).getTime() - from.getTime()) / span) * 100;
  const next = running ? undefined : future[0];
  const dots = [...new Set(future.map(at))];
  if (!running) dots.shift();
  // Where the bot stands: on its run, never nearer to "now" than its own half and a breath (12 px).
  const left =
    running || next === undefined ? `calc(${at(now)}% + 12px)` : `max(${at(next)}%, calc(${at(now)}% + 12px))`;
  return (
    <span aria-hidden="true" className={cx("ac-run-lane", className)}>
      <span className="ac-run-lane__line">
        {past.map((run, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: runs are positional
          <RunBar key={i} run={run} style={{ left: `${at(run.at)}%` }} />
        ))}
        {dots.length > 2 ? (
          <svg aria-hidden="true" className="ac-run-lane__dots" viewBox="0 0 100 3" preserveAspectRatio="none">
            <path
              d={dots.map((position) => `M${position} 1.5h0`).join("")}
              vectorEffect="non-scaling-stroke"
              strokeLinecap="round"
              strokeWidth="3"
              fill="none"
            />
          </svg>
        ) : (
          dots.map((position) => <i key={position} className="ac-run-lane__dot" style={{ left: `${position}%` }} />)
        )}
      </span>
      {(running || next !== undefined) && (
        <span className="ac-run-lane__bot" style={{ left }} data-running={running || undefined}>
          <BotFace bot={botDoAgente(who ?? { name: "" })} estado={running ? "trabalhando" : "ok"} guess={20} />
        </span>
      )}
    </span>
  );
}

/**
 * One routine run as a single mark (8px): a bead of silver glass when it went fine, `--danger` when it failed,
 * `--warn` when it was skipped, faint when it said nothing new, an empty ring when it is still to come.
 */
export function RunMark({
  status = "next",
  className,
}: {
  /** Kept for callers: no longer tints the mark. */
  color?: AgentColor;
  status?: RunPixelStatus | "next";
  /** Kept for callers: no longer tints the mark. */
  who?: RunWho;
  className?: string;
}) {
  return <span aria-hidden="true" className={cx("ac-run-mark", className)} data-status={status} />;
}

/** A legend key (6×10), for the horizon's legend: a run's bar, or the dot of a run to come. */
export function RunKey({ status }: { status: RunPixelStatus | "next" }) {
  return (
    <span aria-hidden="true" className="ac-run-key">
      {status === "next" ? <i className="ac-run-lane__dot" /> : <RunBar run={{ status, weight: 1 }} />}
    </span>
  );
}

/** A day of an agent's month: its runs and how many failed. */
export interface MonthDay {
  day: number;
  runs: number;
  failed: number;
}

/**
 * An agent's month (its Atividade tab): a bar per day, as tall as that day's runs over the busiest day's, today's in
 * lime; a day with a failure wears a small `--danger` cap above its bar; a day without runs, and every day to come,
 * is a dot on the line.
 */
export function MonthRuns({
  days,
  today,
  perDay,
  className,
}: {
  /** Kept for callers: no longer tints the days. */
  who?: RunWho;
  /** Days in the month. */
  days: number;
  /** Today's day of the month: later days are still to come. */
  today: number;
  /** Only the days with runs. */
  perDay: readonly MonthDay[];
  /** Kept for callers: no longer tints the days. */
  color?: AgentColor;
  className?: string;
}) {
  const byDay = new Map(perDay.map((d) => [d.day, d]));
  const max = Math.max(1, ...perDay.map((d) => d.runs));
  return (
    <span aria-hidden="true" className={cx("ac-month-runs", className)}>
      {Array.from({ length: Math.max(0, days) }, (_, k) => {
        const d = k + 1;
        const day = byDay.get(d);
        const empty = d > today || !day || day.runs === 0;
        return (
          <span
            key={d}
            className="ac-month-runs__day"
            data-empty={empty || undefined}
            data-today={(d === today && !empty) || undefined}
            data-failed={(!empty && (day?.failed ?? 0) > 0) || undefined}
            style={empty ? undefined : ({ "--h": ((day?.runs ?? 0) / max).toFixed(3) } as Vars)}
          >
            <i />
          </span>
        );
      })}
    </span>
  );
}

/**
 * An agent's browser steps: one bar per step, as a routine's runs. The height says what it was: an open the whole
 * bar, reading most of it, an action a stub, a print a dot; a failure the whole bar in `--danger`.
 */
export type BrowserPixelKind = "open" | "read" | "act" | "shot" | "failed";

const BROWSER_HEIGHT: Record<BrowserPixelKind, number> = { open: 1, read: 0.7, act: 0.4, shot: 0, failed: 1 };

/** The steps in order, oldest left (the card's header). */
export function BrowserStrip({
  kinds,
  rows = 10,
  className,
}: {
  kinds: BrowserPixelKind[];
  /** Kept for callers: no longer tints the steps. */
  color?: AgentColor;
  /** Its height in the old cells (2 px each): 7 sits on one line of text. */
  rows?: number;
  className?: string;
}) {
  const width = Math.max(1, kinds.length * 4 - 1) * CELL;
  return (
    <span
      aria-hidden="true"
      className={cx("ac-run-strip", "ac-run-strip--browser", className)}
      style={{ width, height: rows * CELL }}
    >
      {kinds.map((k, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: steps are positional
        <i key={i} className="ac-run-bar" data-kind={k} style={{ "--h": BROWSER_HEIGHT[k] } as Vars} />
      ))}
    </span>
  );
}

/** One step's bar, marking its line in the list. */
export function BrowserMark({
  kind,
  className,
}: {
  kind: BrowserPixelKind;
  /** Kept for callers: no longer tints the step. */
  color?: AgentColor;
  className?: string;
}) {
  return (
    <span aria-hidden="true" className={cx("ac-run-strip", "ac-run-strip--browser", "ac-browser-mark", className)}>
      <i className="ac-run-bar" data-kind={kind} style={{ "--h": BROWSER_HEIGHT[kind] } as Vars} />
    </span>
  );
}

/**
 * Acceptance criteria as a row of small pills: one per criterion, lime when done, a quiet well when still open.
 */
export function CriteriaPixels({
  done,
  className,
}: {
  done: boolean[];
  /** Kept for callers: no longer tints the pills. */
  color?: AgentColor | null;
  className?: string;
}) {
  return (
    <span aria-hidden="true" className={cx("ac-crit-pixels", className)}>
      {done.map((d, k) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: criteria are positional
        <i key={k} data-done={d || undefined} />
      ))}
    </span>
  );
}

/**
 * An agent at work: a thin line of the brand's lime along the bottom of whatever holds it (give the holder
 * `position: relative`), a soft light gliding across it, as the rest of the glass is lit (no pixels: the owner, 27
 * November 2026, "alinhado à nossa ID visual"). `waiting` holds still and dim (it waits on a person). `color` is kept
 * for callers and no longer tints it: the work reads the same on every agent.
 */
export function WorkSweep({
  waiting = false,
  className,
}: {
  color?: AgentColor;
  waiting?: boolean;
  className?: string;
}) {
  return <span aria-hidden="true" className={cx("ac-work-sweep", className)} data-waiting={waiting || undefined} />;
}

/** A plan cell's side in the old cells (7 × 2 px = 14 px, square), and the gap between cells. */
export const STRIP_CELL = 7;

/** A plan item's cell in the strip: done, doing, waiting for a person, stopped with the computer, dropped, to do. */
export type PlanStripCell = "done" | "doing" | "waiting" | "stopped" | "dropped" | "todo";

/**
 * A mission's plan as a row of rounded squares, one per checklist item, all the same size: to do a faint well, doing
 * a lime one with a light gliding through it, done solid lime, waiting for a person a lime ring that breathes,
 * stopped with the computer a still silver ring, dropped a faint well crossed by a hairline (callers usually leave
 * dropped items out). A long plan shrinks its squares to fit. The caller gives the words: `label` on `role="img"`,
 * and `titles` (one per cell) for each cell's tooltip.
 */
export function PlanStrip({
  cells,
  label,
  titles,
  className,
}: {
  cells: PlanStripCell[];
  /** Kept for callers: no longer tints the cells. */
  color?: AgentColor;
  /** "4 de 12 itens prontos". */
  label: string;
  /** Each cell's tooltip ("Push · esperando você"), in order. */
  titles?: (string | null | undefined)[];
  className?: string;
}) {
  const hints = titles?.some(Boolean) ? titles : null;
  return (
    <span className={cx("ac-plan-strip", className)} role="img" aria-label={label}>
      {cells.map((kind, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
        <span key={i} data-cell={kind} title={hints?.[i] ?? undefined} />
      ))}
    </span>
  );
}

/**
 * The top edge of an agent's card (its browser, its computer): a line of lime glass; light runs along it while the
 * agent works (`moving`), and `muted` greys it (a person is in control). The look is doug.css's `.ac-sky-strip`.
 */
export function SkyStrip({
  muted = false,
  moving = true,
  className,
}: {
  /** Kept for callers: no longer tints the strip. */
  color?: AgentColor;
  muted?: boolean;
  moving?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cx("ac-sky-strip", muted && "is-muted", className)}
      data-moving={moving || undefined}
    />
  );
}

/** The blocks of a generic page, as fractions of the picture: left, top, right, bottom (a bar, a field, cards, lines). */
const PAGE_BLOCKS: [number, number, number, number][] = [
  [0.05, 0.08, 0.22, 0.16],
  [0.7, 0.08, 0.95, 0.16],
  [0.25, 0.26, 0.75, 0.38],
  [0.05, 0.5, 0.3, 0.7],
  [0.36, 0.5, 0.64, 0.7],
  [0.7, 0.5, 0.95, 0.7],
  [0.05, 0.76, 0.3, 0.82],
  [0.36, 0.76, 0.6, 0.82],
  [0.7, 0.76, 0.9, 0.82],
];

/**
 * The agent's browser after it closed: the shape of a page, never the real one, as quiet blocks of glass on a pane
 * that fades toward the bottom. Still. Decorative (the text beside it says what the page was).
 */
export function PageSilhouette({ className }: { color?: AgentColor; className?: string }) {
  return (
    <span aria-hidden="true" className={cx("ac-page-silhouette", className)}>
      {PAGE_BLOCKS.map(([x0, y0, x1, y1]) => (
        <i
          key={`${x0}-${y0}`}
          style={{
            left: `${x0 * 100}%`,
            top: `${y0 * 100}%`,
            width: `${(x1 - x0) * 100}%`,
            height: `${(y1 - y0) * 100}%`,
          }}
        />
      ))}
    </span>
  );
}
