import { type CSSProperties, useId, useLayoutEffect, useRef } from "react";
import { PIXEL_ART } from "../brand/doug";
import { addLiveComputer, drawLiveComputer, type LiveComputer } from "../computer/live";
import {
  COMPUTER_ART,
  COMPUTER_GRID,
  COMPUTER_ROWS,
  type ComputerKind,
  type ComputerState,
  type PhoneKind,
  type PortraitKind,
} from "../computer/portrait.js";
import { cx } from "../cx";
import { Icon, type IconName } from "../icons/Icon";

export type { ComputerKind, ComputerState, PhoneKind, PortraitKind };

export interface ComputerPortraitProps {
  /** A computer, or a phone reached through one. */
  kind: PortraitKind;
  state: ComputerState;
  /** 48 (list rows, default), 96 (the computer page) or 144 (empty states): whole-number scales of the grid. */
  size?: 48 | 96 | 144;
  /** Accessible name. Without it the portrait is decorative (the text next to it names the computer). */
  label?: string;
  className?: string;
}

/**
 * A computer's portrait: smooth vector SVG illustrations when `PIXEL_ART` is off, or pixels on a 48×48 canvas
 * from `computer/portrait.js` when `PIXEL_ART` is on. Sits directly on the surface, no tile, its box as wide as
 * the drawing (`COMPUTER_ART`). Below 48 px use `ComputerIcon`.
 */
export function ComputerPortrait(props: ComputerPortraitProps) {
  return PIXEL_ART ? <PixelComputerPortrait {...props} /> : <VectorComputerPortrait {...props} />;
}

function portraitBoxStyle(kind: PortraitKind, size: 48 | 96 | 144, pixelated: boolean): CSSProperties {
  const cols = COMPUTER_ART[kind][1];
  return {
    width: (cols * size) / COMPUTER_GRID,
    height: size,
    ...(pixelated ? { imageRendering: "pixelated" as const } : {}),
    // Where the drawing starts under the box's top (a face line puts the text there), and ends over its bottom.
    "--art-top": `${(COMPUTER_ROWS[kind][0] * size) / COMPUTER_GRID}px`,
    "--art-bottom": `${((COMPUTER_GRID - COMPUTER_ROWS[kind][0] - COMPUTER_ROWS[kind][1]) * size) / COMPUTER_GRID}px`,
  } as CSSProperties;
}

function MiniBot({ x, y, state }: { x: number; y: number; state: ComputerState }) {
  const closed = state !== "online";
  return (
    <g>
      <rect x={x} y={y} width={5.2} height={4.4} rx={1.3} fill="#082447" />
      {closed ? (
        <>
          <line
            x1={x + 1.1}
            y1={y + 2.3}
            x2={x + 2.1}
            y2={y + 2.3}
            stroke="#ffffff"
            strokeWidth={0.65}
            strokeLinecap="round"
          />
          <line
            x1={x + 3.1}
            y1={y + 2.3}
            x2={x + 4.1}
            y2={y + 2.3}
            stroke="#ffffff"
            strokeWidth={0.65}
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <rect x={x + 1.25} y={y + 1.45} width={0.9} height={1.6} rx={0.45} fill="#ffffff" />
          <rect x={x + 3.05} y={y + 1.45} width={0.9} height={1.6} rx={0.45} fill="#ffffff" />
        </>
      )}
    </g>
  );
}

function VectorComputerPortrait({ kind, state, size = 48, label, className }: ComputerPortraitProps) {
  const uid = `ac-pc-${useId().replace(/[^\w-]/g, "")}`;
  const [first, cols] = COMPUTER_ART[kind];
  const led = state === "offline" ? "#8e8e88" : state === "paused" ? "#e0a84a" : "#5fc48a";
  const screenFill = state === "offline" ? `url(#${uid}-off)` : `url(#${uid}-sky)`;
  const active = state !== "offline";
  const paused = state === "paused";
  const isIphone = kind === "iphone";

  return (
    <svg
      className={cx("ac-computer", className)}
      viewBox={`${first} 0 ${cols} ${COMPUTER_GRID}`}
      width={(cols * size) / COMPUTER_GRID}
      height={size}
      style={portraitBoxStyle(kind, size, false)}
      data-kind={kind}
      data-state={state}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      {label && <title>{label}</title>}
      <defs>
        <linearGradient id={`${uid}-alu`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f5f5f2" />
          <stop offset="55%" stopColor="#dcdcd7" />
          <stop offset="100%" stopColor="#a8a8a2" />
        </linearGradient>
        <linearGradient id={`${uid}-tower`} x1="0" y1="0" x2="1" y2="0.15">
          <stop offset="0%" stopColor="#f5f5f2" />
          <stop offset="65%" stopColor="#dcdcd7" />
          <stop offset="100%" stopColor="#b0b0aa" />
        </linearGradient>
        <linearGradient id={`${uid}-sky`} x1="0.15" y1="0" x2="0.6" y2="1">
          <stop offset="0%" stopColor="#0a3670" />
          <stop offset="52%" stopColor="#1b6fd6" />
          <stop offset="100%" stopColor="#8cc3ff" />
        </linearGradient>
        <linearGradient id={`${uid}-off`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1b1b1e" />
          <stop offset="100%" stopColor="#2c2c31" />
        </linearGradient>
        <linearGradient id={`${uid}-rail-silver`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ebebe7" />
          <stop offset="50%" stopColor="#c4c4be" />
          <stop offset="100%" stopColor="#8e8e88" />
        </linearGradient>
        <linearGradient id={`${uid}-rail-dark`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#868680" />
          <stop offset="55%" stopColor="#4c4c48" />
          <stop offset="100%" stopColor="#2c2c2a" />
        </linearGradient>
      </defs>

      {kind === "mac" && (
        <>
          <ellipse cx={24} cy={37.5} rx={20.5} ry={1.3} fill="rgba(0, 0, 0, 0.22)" />
          <rect
            x={7}
            y={6}
            width={34}
            height={26.5}
            rx={2.2}
            fill="#18181a"
            stroke="rgba(255,255,255,0.14)"
            strokeWidth={0.45}
          />
          <rect x={8.8} y={7.8} width={30.4} height={22.4} rx={1.1} fill={screenFill} />
          {active && (
            <>
              <rect x={8.8} y={7.8} width={30.4} height={1.4} rx={0.4} fill="rgba(255,255,255,0.42)" />
              <MiniBot x={21.4} y={17.2} state={state} />
              {paused && <rect x={8.8} y={7.8} width={30.4} height={22.4} rx={1.1} fill="rgba(16, 18, 22, 0.48)" />}
            </>
          )}
          <rect x={21.5} y={7.8} width={5} height={1.7} rx={0.65} fill="#18181a" />
          <rect x={7} y={32.1} width={34} height={1.1} fill="#6f6f6a" />
          <rect x={3} y={33} width={42} height={3.5} rx={1.5} fill={`url(#${uid}-alu)`} />
          <rect x={19.5} y={33} width={9} height={1.15} rx={0.55} fill="#b2b2ac" />
          <rect x={5} y={36.2} width={38} height={0.5} rx={0.25} fill="#7d7d77" />
        </>
      )}

      {kind === "windows" && (
        <>
          <ellipse cx={24} cy={42.4} rx={14} ry={1.3} fill="rgba(0, 0, 0, 0.22)" />
          <rect x={21} y={32.6} width={6} height={6.6} fill={`url(#${uid}-tower)`} />
          <rect x={13} y={38.8} width={22} height={3.1} rx={1.4} fill={`url(#${uid}-alu)`} />
          <rect
            x={4}
            y={5}
            width={40}
            height={28}
            rx={2.4}
            fill={`url(#${uid}-alu)`}
            stroke="#9c9c96"
            strokeWidth={0.45}
          />
          <rect x={6} y={7} width={36} height={22} rx={1.1} fill={screenFill} />
          {active && (
            <>
              <rect x={10.5} y={10} width={17} height={11.5} rx={1.2} fill="#ffffff" />
              <path d="M10.5 11.2a1.2 1.2 0 0 1 1.2-1.2h14.6a1.2 1.2 0 0 1 1.2 1.2v1.3h-17z" fill="#dfe3e8" />
              <rect x={12.5} y={14} width={12} height={1.1} rx={0.55} fill="#c9ced6" />
              <rect x={12.5} y={16.2} width={12} height={1.1} rx={0.55} fill="#c9ced6" />
              <rect x={12.5} y={18.4} width={8} height={1.1} rx={0.55} fill="#c9ced6" />
              <rect x={6} y={25.8} width={36} height={3.2} rx={0.4} fill="rgba(240, 244, 249, 0.92)" />
              <rect x={8.2} y={26.9} width={2.2} height={1.1} rx={0.4} fill="#3a3a37" />
              <rect x={11.4} y={26.9} width={2.2} height={1.1} rx={0.4} fill="#3a3a37" />
              <rect x={15.2} y={26.9} width={3.2} height={1.1} rx={0.5} fill="#a3a39d" />
              <rect x={19.4} y={26.9} width={3.2} height={1.1} rx={0.5} fill="#a3a39d" />
              <MiniBot x={31.2} y={15.6} state={state} />
              {paused && <rect x={6} y={7} width={36} height={22} rx={1.1} fill="rgba(16, 18, 22, 0.48)" />}
            </>
          )}
          <circle cx={39.4} cy={30.9} r={0.85} fill={led} />
        </>
      )}

      {kind === "linux" && (
        <>
          <ellipse cx={24.5} cy={43.5} rx={12} ry={1.3} fill="rgba(0, 0, 0, 0.22)" />
          <rect
            x={13}
            y={3}
            width={22}
            height={40}
            rx={2.4}
            fill={`url(#${uid}-tower)`}
            stroke="#9c9c96"
            strokeWidth={0.45}
          />
          {[7, 11.5].map((y) => (
            <g key={y}>
              <rect x={16} y={y} width={16} height={3.1} rx={0.9} fill="#e2e2dd" stroke="#c4c4be" strokeWidth={0.35} />
              <rect x={18} y={y + 1.05} width={9} height={1} rx={0.5} fill="#a3a39d" />
              <circle
                cx={30}
                cy={y + 1.55}
                r={0.65}
                fill={state === "offline" ? "#8e8e88" : state === "paused" ? "#e0a84a" : "#5fc48a"}
              />
            </g>
          ))}
          <rect x={16} y={17} width={16} height={7.4} rx={1.2} fill={state === "offline" ? "#222225" : "#141416"} />
          {active && (
            <>
              <path
                d="M18.2 19.2l1.6 1.3-1.6 1.3"
                fill="none"
                stroke={paused ? "#e0a84a" : "#5fc48a"}
                strokeWidth={0.85}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <rect x={21.2} y={21.1} width={3.2} height={0.95} rx={0.45} fill={paused ? "#e0a84a" : "#5fc48a"} />
              <rect
                x={21.2}
                y={19.1}
                width={7.2}
                height={0.95}
                rx={0.45}
                fill={paused ? "rgba(224,168,74,0.45)" : "rgba(95,196,138,0.45)"}
              />
            </>
          )}
          {[27.6, 30.1, 32.6, 35.1].map((y) => (
            <rect key={y} x={16.5} y={y} width={15} height={0.95} rx={0.45} fill="#a3a39d" />
          ))}
          <rect x={21.5} y={38} width={3.8} height={2.1} rx={1.05} fill="#c4c4be" stroke="#92928c" strokeWidth={0.35} />
          <circle cx={28.5} cy={39.05} r={0.95} fill={led} />
        </>
      )}

      {(kind === "android" || isIphone) && (
        <>
          <ellipse cx={24} cy={44.5} rx={10.5} ry={1.3} fill="rgba(0, 0, 0, 0.22)" />
          {isIphone ? (
            <>
              <rect x={13} y={11} width={1.1} height={2.2} rx={0.5} fill="#50504c" />
              <rect x={13} y={14.4} width={1.1} height={3.8} rx={0.5} fill="#50504c" />
              <rect x={13} y={19.2} width={1.1} height={3.8} rx={0.5} fill="#50504c" />
              <rect x={33.9} y={15} width={1.1} height={5.6} rx={0.5} fill="#50504c" />
            </>
          ) : (
            <>
              <rect x={33.9} y={13} width={1.2} height={3.2} rx={0.55} fill="#9c9c96" />
              <rect x={33.9} y={18} width={1.2} height={5.8} rx={0.55} fill="#9c9c96" />
            </>
          )}
          <rect
            x={14}
            y={4}
            width={20}
            height={40}
            rx={isIphone ? 5.2 : 4.2}
            fill={isIphone ? `url(#${uid}-rail-dark)` : `url(#${uid}-rail-silver)`}
          />
          <rect x={14.9} y={4.9} width={18.2} height={38.2} rx={isIphone ? 4.4 : 3.4} fill="#151517" />
          <rect x={16} y={6} width={16} height={36} rx={isIphone ? 3.4 : 2.5} fill={screenFill} />
          {active && (
            <>
              <rect x={17.4} y={7.2} width={2.2} height={0.9} rx={0.45} fill="rgba(255,255,255,0.85)" />
              <rect x={28.4} y={7.2} width={2.2} height={0.9} rx={0.45} fill="rgba(255,255,255,0.85)" />
              <MiniBot x={21.4} y={16.8} state={state} />
              {isIphone ? (
                <>
                  <rect x={16.8} y={32} width={14.4} height={4.1} rx={1.5} fill="rgba(255,255,255,0.28)" />
                  {[18.1, 21.5, 24.9, 28.3].map((x) => (
                    <rect key={x} x={x} y={33} width={2} height={2} rx={0.65} fill="#ffffff" />
                  ))}
                </>
              ) : (
                <>
                  {[18.1, 21.5, 24.9, 28.3].map((x) => (
                    <rect key={x} x={x} y={31.2} width={2} height={2} rx={0.7} fill="#ffffff" />
                  ))}
                  <rect x={17.4} y={35} width={13.2} height={2.1} rx={1.05} fill="rgba(255,255,255,0.9)" />
                </>
              )}
              <rect x={21} y={40} width={6} height={0.9} rx={0.45} fill="rgba(8, 36, 71, 0.55)" />
              {paused && (
                <rect x={16} y={6} width={16} height={36} rx={isIphone ? 3.4 : 2.5} fill="rgba(16, 18, 22, 0.48)" />
              )}
            </>
          )}
          {isIphone ? (
            <rect x={21} y={7} width={6} height={1.85} rx={0.92} fill="#151517" />
          ) : (
            <circle cx={24} cy={7.75} r={0.95} fill="#151517" />
          )}
        </>
      )}
    </svg>
  );
}

function PixelComputerPortrait({ kind, state, size = 48, label, className }: ComputerPortraitProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const look = useRef({ kind, state });
  look.current = { kind, state };
  const live = useRef<LiveComputer | null>(null);
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    live.current = { canvas: el, look: () => look.current };
    const stop = addLiveComputer(live.current);
    return () => {
      live.current = null;
      stop();
    };
  }, []);
  // The loop stands still with reduced motion: a new kind or state is drawn at once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw when what is drawn changes
  useLayoutEffect(() => {
    if (live.current) drawLiveComputer(live.current);
  }, [kind, state]);
  const cols = COMPUTER_ART[kind][1];
  return (
    <canvas
      ref={canvas}
      className={cx("ac-computer", className)}
      width={cols}
      height={COMPUTER_GRID}
      style={portraitBoxStyle(kind, size, true)}
      data-kind={kind}
      data-state={state}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}

const ICONS: Record<ComputerKind, IconName> = {
  mac: "computerMac",
  windows: "computerWindows",
  linux: "computerLinux",
};

/** A computer's line icon for 14–20 px, next to text (pickers, chips): pixels don't read that small. */
export function ComputerIcon({
  kind,
  size = 16,
  label,
  className,
}: {
  kind: ComputerKind;
  size?: 14 | 16 | 18 | 20;
  label?: string;
  className?: string;
}) {
  return <Icon name={ICONS[kind]} size={size} label={label} className={className} />;
}
