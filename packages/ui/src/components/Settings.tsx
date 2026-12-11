import { type ReactNode, useId } from "react";
import { cx } from "../cx";
import { Icon, type IconName } from "../icons/Icon";
import { InfoHint } from "./InfoHint";

/**
 * Settings in a dialog: sections with a title and
 * one line, rows with a control on the right, quiet notes under a list, a
 * grouped list with hairline rows, and "Mais opções" folded by default. One
 * rhythm (8/12/16/24), body 14px, meta 13px, few boxes.
 */

export function SettingsSection({
  title,
  description,
  className,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={cx("ac-setsec", className)} aria-labelledby={title ? id : undefined}>
      {(title || description) && (
        <div className="ac-setsec__head">
          {title && (
            <h3 className="ac-setsec__title" id={id}>
              {title}
            </h3>
          )}
          {description && <p className="ac-setsec__desc">{description}</p>}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * A quiet line with an icon under a list (an example, a rule that always holds, a count, a lock reason). `action`: its
 * one way out (a button), laid out as an action line: beside the words while they fit on one line, else under them.
 * `success`: what just went right (an AI connected, a key saved, a test passed), in the ink with its icon in the kit's
 * round tick (`.ac-tick`), so it reads as done, not as a hint.
 */
export function SettingNote({
  icon,
  quiet,
  danger,
  live,
  success,
  className,
  action,
  children,
}: {
  icon: IconName;
  /** Fainter (a count). */
  quiet?: boolean;
  /** In the danger tone: something stopped (an AI account at its limit). */
  danger?: boolean;
  /** It changes with the choice above (announced politely, fades in). */
  live?: boolean;
  /** Something that just went right: the ink, and the icon in a round tick. */
  success?: boolean;
  className?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const note = (
    <p
      className={cx(
        "ac-setnote ac-iconline",
        quiet && "ac-setnote--quiet",
        danger && "ac-setnote--danger",
        live && "ac-setnote--live",
        success && "ac-setnote--success",
        className,
      )}
      aria-live={live ? "polite" : undefined}
    >
      {success ? (
        <span className="ac-tick ac-setnote__tick" aria-hidden="true">
          <Icon name={icon} size={14} />
        </span>
      ) : (
        <Icon name={icon} size={14} />
      )}
      <span>{children}</span>
    </p>
  );
  if (!action) return note;
  return (
    <div className="ac-actline ac-setnote-line">
      {note}
      <span>{action}</span>
    </div>
  );
}

/**
 * A setting without a box: its title (and an ⓘ with what it does) at the start, its control (a switch, a button) at
 * the end, centred on each other. A line under the title only for what must stay in sight (`status`).
 */
export function SettingRow({
  title,
  hint,
  status,
  htmlFor,
  children,
}: {
  title: ReactNode;
  /** What the setting does, behind an ⓘ beside the title: plain sentences only. */
  hint?: { name: string; text: ReactNode };
  /** Why the control is off or what it waits on: stays in sight under the title. */
  status?: ReactNode;
  /** The control's id: the title becomes its label. */
  htmlFor?: string;
  children?: ReactNode;
}) {
  const label = htmlFor ? (
    <label className="ac-setrow__title" htmlFor={htmlFor}>
      {title}
    </label>
  ) : (
    <b className="ac-setrow__title">{title}</b>
  );
  return (
    <div className="ac-setrow">
      <span className="ac-setrow__text">
        {hint ? (
          // The ⓘ sits outside the <label>: pressing it never reaches the control.
          <span className="ac-hintline">
            {label}
            <InfoHint name={hint.name}>{hint.text}</InfoHint>
          </span>
        ) : (
          label
        )}
        {status && <small className="ac-setrow__status">{status}</small>}
      </span>
      {children && <span className="ac-setrow__end">{children}</span>}
    </div>
  );
}

/** "Mais opções": a toggle that shows the advanced sections. */
export function SettingsMore({
  title,
  description,
  open,
  onOpenChange,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="ac-setsec ac-setmore">
      <button
        type="button"
        className="ac-setmore__toggle"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpenChange(!open)}
      >
        <span className="ac-setmore__text">
          <b className="ac-setmore__title">{title}</b>
          {description && <small className="ac-setmore__desc">{description}</small>}
        </span>
        <Icon name="chevronDown" size={16} className="ac-setmore__chev" />
      </button>
      <div className="ac-setmore__body" id={id} hidden={!open}>
        {open && children}
      </div>
    </section>
  );
}
