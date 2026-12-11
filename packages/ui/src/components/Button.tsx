import type { ReactNode } from "react";
import { Icon, type IconName } from "../icons/Icon";
import { type ButtonProps, type ButtonVariant, createButton } from "./ButtonCore";
import { Spinner } from "./Spinner";

export type { ButtonProps, ButtonVariant };

export const Button = createButton(Icon, Spinner);

/**
 * A button's words that take turns ("Copiar link", then "Copiado"), each with its icon (in place of the button's own
 * `icon`): both stay in place, the other one unseen, so the button keeps the wider one's width and doesn't move under
 * the pointer when they change. The one shown sits in the middle with its icon beside it, the same padding at both ends.
 */
export function SwapLabel({
  label,
  alt,
  showAlt,
  icon,
  altIcon = icon,
}: {
  label: ReactNode;
  alt: ReactNode;
  showAlt: boolean;
  icon?: IconName;
  altIcon?: IconName;
}) {
  return (
    <span className="ac-swap">
      <span aria-hidden={showAlt || undefined}>
        {icon && <Icon name={icon} />}
        {label}
      </span>
      <span aria-hidden={!showAlt || undefined}>
        {altIcon && <Icon name={altIcon} />}
        {alt}
      </span>
    </span>
  );
}
