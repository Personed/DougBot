import type { ReactNode } from "react";
import { cx } from "../cx";
import { BootIcon } from "../icons/BootIcon";
import type { IconName } from "../icons/Icon";

export interface BootEmptyStateProps {
  icon?: IconName;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
  art?: ReactNode;
  size?: "page" | "panel" | "inline";
}

/** Lightweight EmptyState for initial/error screens without pulling agent/sky/tooltip weights. */
export function BootEmptyState({ icon, title, children, actions, className, art, size }: BootEmptyStateProps) {
  return (
    <div className={cx("ac-empty", size && `ac-empty--${size}`, !!art && "ac-empty--art", className)}>
      {!!art && (
        <div className="ac-empty__art" aria-hidden="true">
          {art}
        </div>
      )}
      {icon && !art && (
        <span className="ac-empty__icon">
          <BootIcon name={icon} />
        </span>
      )}
      {title && <p className="ac-empty__title">{title}</p>}
      {children && <p className="ac-empty__text">{children}</p>}
      {actions && <div className="ac-empty__actions">{actions}</div>}
    </div>
  );
}
