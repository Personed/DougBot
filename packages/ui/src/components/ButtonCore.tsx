import { Slot } from "radix-ui";
import { type ButtonHTMLAttributes, type ComponentType, forwardRef, type MouseEvent, type ReactNode } from "react";
import { cx } from "../cx";
import type { IconName } from "../icons/Icon";
import { Kbd } from "./Kbd";

export type ButtonVariant = "default" | "primary" | "agent" | "danger" | "ghost" | "link";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "md" | "sm" | "lg";
  icon?: IconName;
  iconOnly?: boolean;
  block?: boolean;
  kbd?: string[];
  loading?: boolean;
  asChild?: boolean;
  children?: ReactNode;
}

const isWords = (children: ReactNode) =>
  (Array.isArray(children) ? children : [children]).every((c) => typeof c === "string" || typeof c === "number") &&
  children !== "";

/** Creates a Button component parameterized by its icon and spinner renderers so boot keeps non-boot assets lazy. */
export function createButton(
  RenderIcon: ComponentType<{ name: IconName }>,
  RenderSpinner: ComponentType<{ size?: number; className?: string }>,
) {
  return forwardRef<HTMLButtonElement, ButtonProps>(function Button(
    {
      variant = "default",
      size = "md",
      icon,
      iconOnly,
      block,
      asChild,
      loading,
      kbd,
      className,
      children,
      type = "button",
      disabled,
      ...rest
    },
    ref,
  ) {
    const leading = variant === "agent" && !icon ? "agent" : icon;
    const onlyIcon =
      iconOnly || (Boolean(leading) && !asChild && (children == null || children === false || children === "") && !kbd);
    const classes =
      variant === "link"
        ? cx("ac-link", "ac-link--action", loading && "ac-link--loading", className)
        : cx(
            "ac-btn",
            variant !== "default" && `ac-btn--${variant}`,
            size !== "md" && `ac-btn--${size}`,
            onlyIcon && "ac-btn--icon",
            block && "ac-btn--block",
            loading && "ac-btn--loading",
            className,
          );
    if (asChild) {
      const off = disabled && {
        "aria-disabled": true,
        tabIndex: -1,
        onClick: (event: MouseEvent) => event.preventDefault(),
      };
      return (
        <Slot.Root ref={ref} className={classes} {...rest} {...off}>
          {children}
        </Slot.Root>
      );
    }
    return (
      <button
        ref={ref}
        type={type}
        className={classes}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        {...rest}
      >
        {leading && <RenderIcon name={leading} />}
        {(!iconOnly || !leading) && (isWords(children) ? <span className="ac-btn__label">{children}</span> : children)}
        {!iconOnly && kbd && kbd.length > 0 && (
          <span className="ac-btn__kbd" aria-hidden="true">
            {kbd.map((k) => (
              <Kbd key={k}>{k}</Kbd>
            ))}
          </span>
        )}
        {loading && <RenderSpinner className="ac-btn__spinner" size={size === "sm" ? 14 : 16} />}
      </button>
    );
  });
}
