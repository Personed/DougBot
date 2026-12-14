import { type CSSProperties, createElement, lazy, Suspense, type SVGProps } from "react";
import { cx } from "../cx";
import { bootExtraIcons } from "./boot-icons";
import type { IconName } from "./Icon";
import { sourceIcons } from "./source";
import type { IconShape } from "./types";

const BOOT_ICONS: Record<string, IconShape[]> = {
  ...sourceIcons,
  ...bootExtraIcons,
};

const LazyFullIcon = lazy(() => import("./Icon").then((m) => ({ default: m.Icon })));

export interface BootIconProps extends Omit<SVGProps<SVGSVGElement>, "name"> {
  name: IconName;
  size?: 14 | 16 | 18 | 20;
  label?: string;
  inline?: boolean;
}

/**
 * Lightweight icon renderer for boot/initial chunks: draws `sourceIcons` and `bootExtraIcons`
 * synchronously without statically importing `extra.ts` or `PixelSpinner`.
 */
export function BootIcon({ name, size = 20, label, inline, className, style, ...rest }: BootIconProps) {
  if (name === "spinner" || !Object.hasOwn(BOOT_ICONS, name)) {
    return (
      <Suspense fallback={<span aria-hidden="true" style={{ display: "inline-block", width: size, height: size }} />}>
        <LazyFullIcon
          name={name}
          size={size}
          label={label}
          inline={inline}
          className={className}
          style={style}
          {...rest}
        />
      </Suspense>
    );
  }
  const sized = size === 20 ? style : { width: size, height: size, ...style };
  const shapes = BOOT_ICONS[name] ?? [];
  return (
    <svg
      viewBox="0 0 20 20"
      className={cx("ac-icon", inline && "ac-icon--inline", className)}
      style={inline ? ({ "--glyph": `${size}px`, ...sized } as CSSProperties) : sized}
      aria-hidden={label ? undefined : true}
      role={label ? "img" : undefined}
      aria-label={label}
      focusable="false"
      {...rest}
    >
      {shapes.map(([tag, attrs], i) => createElement(tag, { key: i, ...attrs }))}
    </svg>
  );
}
