import { type CSSProperties, type HTMLAttributes, lazy, type ReactNode, Suspense, useSyncExternalStore } from "react";
import { BRAND_NAME, brandName, subscribeBrand } from "../brand/doug";
import { DOUG_LOGO_SVG } from "../brand/doug-logo.gen";
import type { TALOSEstado } from "../brand/talos-avatar.js";
import { TALOS_HELMET_URL } from "../brand/talos-helmet";
import { cx } from "../cx";

const LazyBotFace = lazy(() => import("./BotFace").then((m) => ({ default: m.BotFace })));

const DOUG = { bot: "doug" } as const;

/**
 * The official logo (docs/adr/doug-0055-redesign-vidro.md): the green piece with the Doug peeking from its corner, drawn
 * by the app icons' drawer (scripts/doug-logo.ts). An image, so the browser decodes it once for every place it shows.
 */
export const DOUG_LOGO_URL = `data:image/svg+xml;utf8,${encodeURIComponent(DOUG_LOGO_SVG)}`;

/** The logo as a picture: the Doug's avatar everywhere and the product's mark. Decoration unless `label` says it. */
export function DougLogoImage({
  size,
  className,
  label,
  fill = false,
}: {
  size?: number;
  className?: string;
  label?: string;
  /** Fills its box (the mark's own size), so the picture never grows past it where no style sizes it. */
  fill?: boolean;
}) {
  return (
    <img
      src={TALOS_HELMET_URL}
      className={cx("db-logo", className)}
      width={size}
      height={size}
      alt={label ?? ""}
      aria-hidden={label ? undefined : true}
      style={fill ? { width: "100%", height: "100%", display: "block" } : undefined}
      draggable={false}
      decoding="async"
    />
  );
}

/**
 * The Doug close up (IDENTIDADE.md §2–3): the product's mark, drawn by the identity's code, never an image. No light
 * on the floor: it sits beside words.
 */
export function DougMark({
  size,
  className,
  label,
  style,
  estado,
  ...rest
}: {
  size?: number;
  className?: string;
  label?: string;
  /** His state (§2): at work while something loads. */
  estado?: TALOSEstado;
} & Omit<HTMLAttributes<HTMLSpanElement>, "children">) {
  const shared = {
    ...rest,
    className: cx("ac-logo__mark", className),
    style: size ? { width: size, height: size, ...style } : style,
  };
  // At rest the mark is the official logo; a state (the boot's Doug at work) keeps the drawn, living head.
  const face = estado ? (
    <Suspense fallback={<DougLogoImage fill />}>
      <LazyBotFace bot={DOUG} estado={estado} guess={size ?? 32} marca />
    </Suspense>
  ) : (
    <DougLogoImage fill />
  );
  return label ? (
    <span {...shared} role="img" aria-label={label}>
      {face}
    </span>
  ) : (
    <span {...shared} aria-hidden="true">
      {face}
    </span>
  );
}

/** The product's mark wherever the app showed its own (kept as `LogoMark` so every caller follows the brand). */
export const LogoMark = DougMark;

export interface LogoProps {
  /** Kept for callers: both variants show the signature. */
  variant?: "main" | "expanded";
  /** One-color version. */
  mono?: boolean;
  /** The name's size in px; the Doug is 1.42 times it, 0.36 of it away (IDENTIDADE.md §3). */
  size?: number;
  className?: string;
  style?: CSSProperties;
}

/**
 * A name in the signature's weight. The build's own is the identity's markup, word for word: `<b>TALOS</b>`.
 * A client's name (ADR doug-0032) only keeps its split at its first space, so "Padaria Aurora" reads "Padaria" 800
 * + "Aurora" 500, and a name of one word is all 800.
 */
const SignatureName = ({ name }: { name: string }) => {
  if (name === BRAND_NAME) {
    return <b>TALOS</b>;
  }
  const at = name.indexOf(" ");
  return at < 0 ? (
    <b>{name}</b>
  ) : (
    <>
      <b>{name.slice(0, at)}</b>
      {name.slice(at)}
    </>
  );
};

/**
 * The signature's name alone, without the Doug beside it (the boot screens, where the Doug walks into his tile above
 * it): the same two weights, following a client's name (ADR doug-0032).
 */
export function LogoWord({ className, ...rest }: Omit<HTMLAttributes<HTMLSpanElement>, "children">) {
  const name = useSyncExternalStore(subscribeBrand, brandName, brandName);
  return (
    <span {...rest} className={className}>
      <SignatureName name={name} />
    </span>
  );
}

/**
 * The signature (IDENTIDADE.md §3): the Doug close up and the name, side by side, live text in Space Grotesk
 * (TALOS 700, one color). No box, no seal, no shadow. Its accessible name is the brand's: the client's, on a server
 * deployed for one (ADR doug-0032), which it follows on its own (`subscribeBrand`) wherever it is drawn, since the
 * name arrives after the first paint.
 */
export function Logo({ mono, size = 22, className, style, mark }: LogoProps & { mark?: ReactNode }) {
  const name = useSyncExternalStore(subscribeBrand, brandName, brandName);
  return (
    <span
      className={cx("ac-logo", "db-assina", mono && "ac-logo--mono", className)}
      style={{ "--t": `${size}px`, ...style } as CSSProperties}
      role="img"
      aria-label={name}
    >
      {mark ? (
        <span className="ac-logo__mark" aria-hidden="true">
          {mark}
        </span>
      ) : (
        <span className="ac-logo__mark" aria-hidden="true">
          <img
            src={TALOS_HELMET_URL}
            className="db-logo"
            alt=""
            style={{ width: "100%", height: "100%", display: "block" }}
          />
        </span>
      )}
      <span className="ac-logo__word" aria-hidden="true">
        <SignatureName name={name} />
      </span>
    </span>
  );
}
