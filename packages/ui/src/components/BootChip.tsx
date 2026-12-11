import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "../cx";
import { BootIcon } from "../icons/BootIcon";
import type { IconName } from "../icons/Icon";

export type BootChipTone = "neutral" | "waiting" | "done" | "info";

export interface BootChipProps extends HTMLAttributes<HTMLSpanElement> {
  /** A state is said with an icon and a word, never a colored dot; a value ("Issue: ACME-177") goes without. */
  icon?: IconName;
  /** In place of the icon: e.g. a `PixelSpinner` in the working agent's color. */
  lead?: ReactNode;
  /** `waiting` (attention) only for what waits on a person; `info` for a mark that points one out ("Recomendado"). */
  tone?: BootChipTone;
  children: ReactNode;
}

/** Lightweight `Chip` for `@talos/ui/boot` using `BootIcon` so the full `extra.ts` icon atlas stays lazy. */
export function BootChip({ icon, lead, tone = "neutral", className, children, ...rest }: BootChipProps) {
  return (
    <span className={cx("ac-chip", tone !== "neutral" && `ac-chip--${tone}`, className)} {...rest}>
      {lead ?? (icon && <BootIcon name={icon} size={14} />)}
      <span className="ac-chip__text">{children}</span>
    </span>
  );
}
