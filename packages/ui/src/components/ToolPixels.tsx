import { useRef } from "react";
import { bodyTones, drawAgent, idlePose, mixHex } from "../agent/engine.js";
import { PIXEL_ART } from "../brand/doug";
import { cx } from "../cx";
import type { AgentColor, AgentEyes } from "./AgentLook";
import { AgentSticker } from "./AgentSticker";
import { reduced, token, useCanvas } from "./canvas-kit";

/**
 * The pieces of a connector's tool review: a level swatch, a subject's strip (one square per tool, in its level's
 * shade), the proportion bar, the "needs your decision" illustration, the suggestion spark and the happy agent of the
 * done card. The levels are shades of the identity's silver (`.ac-toolpx-*` in components.css): só consulta the
 * lightest, muda coisas deeper, pede aprovação the ink, desligada an empty ring. No traffic-light colors, no pixels.
 * Decorative: the caller gives the words (`label` on the strip and bar).
 */
export type ToolLevelKind = "read" | "write" | "approval" | "off";
export const TOOL_LEVEL_ORDER: ToolLevelKind[] = ["read", "write", "approval", "off"];

const isDark = (el: Element) => el.closest("[data-theme]")?.getAttribute("data-theme") === "dark";

/** The two tones (light, deep) of each level in an agent's colors, for this element's theme (kept for callers: the marks no longer read it). */
export function toolLevelTones(el: Element, color: AgentColor = "sky"): Record<ToolLevelKind, [string, string]> {
  const T = bodyTones(color);
  const t = (i: number) => T[i] ?? "#888888";
  const ink = token(el, "--ink", "#151514");
  const raised = token(el, "--raised", "#ffffff");
  // One step lighter on dark, so the deep tone still reads.
  const dark = isDark(el);
  return {
    read: dark ? [t(3), t(4)] : [t(2), t(3)],
    write: dark ? [t(1), t(2)] : [t(0), t(1)],
    approval: [ink, mixHex(ink, raised, 0.42)],
    off: [token(el, "--faint", "#76766f"), raised],
  };
}

/** A level's swatch (legend, segmented options): a small rounded square, its level's shade (`.ac-toolpx-swatch`). */
export function ToolLevelSwatch({
  level,
  className,
}: {
  level: ToolLevelKind;
  /** Kept for callers: no longer tints the swatch. */
  color?: AgentColor;
  className?: string;
}) {
  return <span aria-hidden="true" className={cx("ac-toolpx-swatch", className)} data-level={level} />;
}

/**
 * A subject's tools as squares (6 px, 2 px apart), sorted by level and wrapping to rows; the strip fills its box's
 * width. Each level a shade of the identity's silver (only consults the lightest, changes things deeper, asks for
 * approval the ink), off an empty ring: no pixels, no agent color (the owner, 27 November 2026).
 */
export function ToolLevelStrip({
  levels,
  label,
  className,
}: {
  levels: ToolLevelKind[];
  /** Kept for callers: no longer tints the squares. */
  color?: AgentColor;
  /** What it says ("12 consultam · 3 mudam"). */
  label: string;
  className?: string;
}) {
  const sorted = [...levels].sort((a, b) => TOOL_LEVEL_ORDER.indexOf(a) - TOOL_LEVEL_ORDER.indexOf(b));
  return (
    <span className={cx("ac-toolpx-strip", className)} role="img" aria-label={label}>
      {sorted.map((level, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: squares are positional
        <i key={i} data-level={level} />
      ))}
    </span>
  );
}

/** The proportion of each level (off left out): one rounded bar, a segment per level, 2 px between them. */
export function ToolLevelBar({
  counts,
  label,
  className,
}: {
  counts: Partial<Record<ToolLevelKind, number>>;
  /** Kept for callers: no longer tints the bar. */
  color?: AgentColor;
  label: string;
  className?: string;
}) {
  const on = (["read", "write", "approval"] as const).map((l) => [l, counts[l] ?? 0] as const).filter(([, n]) => n > 0);
  return (
    <span className={cx("ac-toolpx-bar", className)} role="img" aria-label={label}>
      {on.map(([l, n]) => (
        <i key={l} data-level={l} style={{ flexGrow: n }} />
      ))}
    </span>
  );
}

/** The suggestion mark: a small four-pointed spark in the identity's lime (sits on the reason's first line). */
export function SuggestSpark({ className }: { color?: AgentColor; className?: string }) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 10 10" className={cx("ac-toolpx-spark", className)}>
      <path d="M5 0C5.4 3 7 4.6 10 5 7 5.4 5.4 7 5 10 4.6 7 3 5.4 0 5 3 4.6 4.6 3 5 0Z" />
    </svg>
  );
}

const ASK = [
  ".xxxxxxx.",
  "xxxwwwxxx",
  "xxwxxxwxx",
  "xxxxxwwxx",
  "xxxxwxxxx",
  "xxxxxxxxx",
  "xxxxwxxxx",
  ".xxxxxxx.",
  "..xx.....",
  "..x......",
];

/**
 * "Needs your decision" (22×22 cells, 2 css px each; the mission settings'
 * family): the agent bottom-left and a "?" bubble top-right, alive (it
 * blinks, the bubble bobs); still with reduced motion.
 */
export function AskPixels(props: { color?: AgentColor; eyes?: AgentEyes; className?: string }) {
  // In TALOS the Doug asking (its "pedindo" face and bubble), not the pixel agent.
  return PIXEL_ART ? (
    <PixelAsk {...props} />
  ) : (
    <AgentSticker mood="wow" size={44} className={cx("ac-toolpx-ask", props.className)} />
  );
}

function PixelAsk({
  color = "sky",
  eyes = "round",
  className,
}: {
  color?: AgentColor;
  eyes?: AgentEyes;
  className?: string;
}) {
  const N = 22;
  const ref = useCanvas((ctx, canvas, tt) => {
    const dpr = Math.min(2, (typeof devicePixelRatio === "number" && devicePixelRatio) || 1);
    const P = Math.round(2 * dpr);
    const W = N * P;
    if (canvas.width !== W) {
      canvas.width = W;
      canvas.height = W;
    }
    ctx.clearRect(0, 0, W, W);
    ctx.imageSmoothingEnabled = false;
    const still = reduced();
    const t = still ? 2 : tt;
    const tn = bodyTones(color);
    const as = 14;
    const pose = idlePose(t, 3, { every: 7, expressions: ["happy"] });
    if (still) {
      pose.blink = false;
      pose.expression = undefined;
    }
    drawAgent(ctx, 0, (N - as) * P, as * P, { color, eyes, cells: 12, pose });
    const gy = still ? 0 : Math.round((Math.sin(t * 3) + 1) / 2);
    ASK.forEach((r, y) => {
      [...r].forEach((ch, x) => {
        if (ch === ".") return;
        ctx.fillStyle = ch === "w" ? "#ffffff" : ((y < 4 ? tn[3] : tn[2]) ?? "#888888");
        ctx.fillRect((12 + x) * P, (gy + y) * P, P, P);
      });
    });
  }, true);
  return <canvas ref={ref} className={cx("ac-toolpx-ask", className)} width={44} height={44} />;
}

/** The done card's agent: happy, idle, alive (still with reduced motion). Its size comes from CSS (64px). */
export function HappyAgent(props: { color?: AgentColor; eyes?: AgentEyes; size?: number; className?: string }) {
  // In TALOS the Doug, done and happy, not the pixel agent.
  return PIXEL_ART ? (
    <PixelHappy {...props} />
  ) : (
    <AgentSticker mood="celebrate" size={props.size ?? 64} className={cx("ac-toolpx-agent", props.className)} />
  );
}

function PixelHappy({
  color = "sky",
  eyes = "round",
  size = 64,
  className,
}: {
  color?: AgentColor;
  eyes?: AgentEyes;
  size?: number;
  className?: string;
}) {
  const t0 = useRef(typeof performance !== "undefined" ? performance.now() / 1000 : 0);
  const ref = useCanvas((ctx, canvas, t) => {
    const dpr = Math.min(2, (typeof devicePixelRatio === "number" && devicePixelRatio) || 1);
    const s = Math.round((canvas.clientWidth || size) * dpr);
    if (canvas.width !== s) {
      canvas.width = s;
      canvas.height = s;
    }
    ctx.clearRect(0, 0, s, s);
    const pose = idlePose(t - t0.current, 3, { expressions: [] });
    pose.expression = "happy";
    pose.blink = false;
    const inner = s * 0.82;
    drawAgent(ctx, (s - inner) / 2, s - inner - s * 0.04, inner, { color, eyes, pose, cells: 16 });
  }, true);
  return <canvas ref={ref} className={cx("ac-toolpx-agent", className)} width={size} height={size} />;
}
