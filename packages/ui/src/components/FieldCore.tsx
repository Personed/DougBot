import {
  createContext,
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
} from "react";
import { cx } from "../cx";

export interface FieldContextValue {
  id: string;
  describedBy?: string;
  invalid: boolean;
  /** A `group` field's label, for a control a `<label>` can't name. */
  labelledBy?: string;
}

export const FieldContext = createContext<FieldContextValue | null>(null);

/** Wiring for a control inside a `Field`: id, `aria-describedby`, `aria-invalid`. */
export function useFieldControl(props: { id?: string; "aria-describedby"?: string; "aria-invalid"?: unknown }) {
  const field = useContext(FieldContext);
  const describedBy = [props["aria-describedby"], field?.describedBy].filter(Boolean).join(" ") || undefined;
  const invalid = props["aria-invalid"] === true || props["aria-invalid"] === "true" || field?.invalid === true;
  return {
    id: props.id ?? field?.id,
    "aria-describedby": describedBy,
    "aria-invalid": invalid || undefined,
    labelledBy: field?.labelledBy,
  };
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ className, invalid, ...rest }, ref) {
  const { labelledBy: _, ...wiring } = useFieldControl({ ...rest, "aria-invalid": invalid ?? rest["aria-invalid"] });
  return <input ref={ref} className={cx("ac-input", className)} {...rest} {...wiring} />;
});

/**
 * Fields under each other: every field, note and group the same `--form-gap` apart, more than a field's label and
 * help sit from its control (`--field-gap`). A dialog's `DialogBody` keeps the same rhythm.
 */
export function FormStack({ className, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cx("ac-form", className)} {...rest} />;
}

/** A form's buttons outside a dialog, the primary last, as `DialogFooter` lays them out in one. */
export function FormActions({
  note,
  className,
  children,
}: {
  note?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={cx("ac-form__actions", className)}>
      {note !== undefined && <span className="ac-dialog__foot-note">{note}</span>}
      {children}
    </div>
  );
}

const LockedContext = createContext(false);

/** True inside a `Locked` that's on: for what a fieldset can't reach, such as a contenteditable or a drop zone. */
export function useLocked() {
  return useContext(LockedContext);
}

/**
 * `<Locked when={sending}>` turns off every control inside, keeping its text, while its action runs or once its result
 * is final. A Cancel that really cancels stays outside. CSS says `:disabled`, never `[disabled]`, to see a fieldset's.
 */
export function Locked({ when, children }: { when: boolean; children: ReactNode }) {
  const outer = useLocked();
  const box = useRef<HTMLFieldSetElement>(null);
  const focused = useRef<HTMLElement | null>(null);
  if (when && !focused.current) {
    const active = document.activeElement;
    if (active instanceof HTMLElement && box.current?.contains(active)) focused.current = active;
  }
  useLayoutEffect(() => {
    if (when) return;
    const active = document.activeElement;
    if (!active || active === document.body) focused.current?.focus({ preventScroll: true });
    focused.current = null;
  }, [when]);
  return (
    <LockedContext.Provider value={when || outer}>
      <fieldset ref={box} className="ac-locked" disabled={when}>
        {children}
      </fieldset>
    </LockedContext.Provider>
  );
}

/**
 * A section's heading inside a picker's list ("Cargos"), with the line under it that says what picking one means: a
 * real gap between the two, as a field's label and its help have.
 */
export function PickerHeading({ label, description }: { label: ReactNode; description?: ReactNode }) {
  return (
    <div className="ac-picker-head">
      <span className="ac-field__label">{label}</span>
      {description && <span className="ac-picker-head__desc">{description}</span>}
    </div>
  );
}
