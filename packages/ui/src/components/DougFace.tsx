import { type CSSProperties, useMemo } from "react";
import { cx } from "../cx";
import {
  artFrame,
  artTransform,
  type DougArt,
  type DougFaceName,
  EYES_AT_REST,
  eyePathD,
  eyeShape,
  eyeStroke,
} from "../motion/doug-face";
import { DOUG_FACE_ART } from "../motion/doug-face-art.gen";

const uri = (svg: string) => `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
const ART = {
  logoGround: uri(DOUG_FACE_ART.logoGround),
  logoFigure: uri(DOUG_FACE_ART.logoFigure),
  headLight: uri(DOUG_FACE_ART.headLight),
  headDark: uri(DOUG_FACE_ART.headDark),
};

/**
 * The Doug's face that moves, on the web and the desktop (docs/adr/doug-0060-animations.md): the identity's still
 * drawing as images (decoded once, composited), his eyes drawn over it from `motion/doug-face` (the phone's numbers).
 * He blinks now and then, a face change opens behind a quick squash, a thinking face drifts its eyes, a sleeping one
 * breathes: CSS on transform only (`motion.css`), nothing with prefers-reduced-motion. Decoration unless `label` says
 * what it is.
 */
export function DougFace({
  size,
  art = "logo",
  face = "idle",
  alive = true,
  dark = false,
  seed = 1,
  label,
  className,
  style,
}: {
  size: number;
  /** The official logo (the green tile, the Doug peeking) or his head alone. */
  art?: DougArt;
  face?: DougFaceName;
  /** Blinks and the faces' loops; off for a still picture. */
  alive?: boolean;
  /** His head alone on a dark ground: green glass with ink eyes (the icon by night). */
  dark?: boolean;
  /** Two faces on a page blink out of step. */
  seed?: number;
  label?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const logo = art === "logo";
  const frame = artFrame(art);
  const eyes = useMemo(
    () =>
      [0, 1].map((i) => {
        const s = eyeStroke(eyeShape(face, i), EYES_AT_REST);
        return { d: eyePathD(s), width: s.width };
      }),
    [face],
  );
  const ink = !logo && dark ? "#0A0A0A" : "#FFFFFF";
  const delay = `${-((seed * 1.37) % 4.2).toFixed(2)}s`;
  return (
    <span
      className={cx("db-face", logo && "db-face--logo", alive && "db-face--alive", `db-face--${face}`, className)}
      style={{ width: size, height: size, ["--db-face-delay" as string]: delay, ...style }}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      {logo ? <img className="db-face__ground" src={ART.logoGround} alt="" draggable={false} decoding="async" /> : null}
      <span className="db-face__head">
        <img
          src={logo ? ART.logoFigure : dark ? ART.headDark : ART.headLight}
          alt=""
          draggable={false}
          decoding="async"
        />
        <svg viewBox={`0 0 ${frame.box} ${frame.box}`} aria-hidden="true" focusable="false">
          <g transform={artTransform(art)}>
            {eyes.map((e, i) => (
              // A face change remounts the eyes (the key), so they open into the new shape.
              <path
                // biome-ignore lint/suspicious/noArrayIndexKey: the two eyes, always in this order
                key={`${face}-${i}`}
                className="db-face__eye"
                d={e.d}
                stroke={ink}
                strokeWidth={e.width}
                strokeLinecap="round"
                fill="none"
              />
            ))}
          </g>
        </svg>
      </span>
    </span>
  );
}
