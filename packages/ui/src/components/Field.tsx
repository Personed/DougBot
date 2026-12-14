import {
  forwardRef,
  type ReactNode,
  type RefObject,
  type TextareaHTMLAttributes,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import { cx } from "../cx";
import { FieldContext, type InputProps, useFieldControl } from "./FieldCore";
import { InfoHint } from "./InfoHint";
import { SearchField } from "./Toolbar";

export {
  FieldContext,
  FormActions,
  FormStack,
  Input,
  type InputProps,
  Locked,
  PickerHeading,
  useFieldControl,
  useLocked,
} from "./FieldCore";

export interface FieldProps {
  label: ReactNode;
  /** Defaults to a generated id. The control picks it up automatically. */
  id?: string;
  /**
   * Under the control only a format example ("ex.: https://acme.com/webhook") or a line that must stay in sight while
   * it is filled in. What the field is for goes behind the ⓘ (`hint`).
   */
  example?: ReactNode;
  /** Shown instead of `example`; marks the control `aria-invalid`. */
  error?: ReactNode;
  /** Something next to the label (e.g. "Esqueci minha senha"). */
  labelAside?: ReactNode;
  /** An ⓘ right after the label with what the field is for (plain sentences); it also describes the control. */
  hint?: { name: string; text: ReactNode };
  /** The control is a group of its own (`Segmented`): the label names it by `aria-labelledby`. */
  group?: boolean;
  className?: string;
  style?: React.CSSProperties;
  children: ReactNode;
}

/** A form field: always-visible label, optional ⓘ hint, a format example or an error under it, wired to its control. */
export function Field({ label, id, example, error, labelAside, hint, group, className, style, children }: FieldProps) {
  const generated = useId();
  const controlId = id ?? `f${generated.replace(/:/g, "")}`;
  const helpId = `${controlId}-help`;
  const hintId = `${controlId}-hint`;
  const showError = error !== undefined && error !== null && error !== false;
  const showHelp = !showError && example !== undefined && example !== null && example !== false;
  const describedBy = [showError || showHelp ? helpId : "", hint ? hintId : ""].filter(Boolean).join(" ");
  const labelId = `${controlId}-label`;
  const labelOnly = group ? (
    <span className="ac-field__label" id={labelId}>
      {label}
    </span>
  ) : (
    <label className="ac-field__label" htmlFor={controlId}>
      {label}
    </label>
  );
  // The ⓘ sits outside the <label>: the label stays the control's name, and pressing the ⓘ never reaches the control.
  const labelEl = hint ? (
    <span className="ac-hintline">
      {labelOnly}
      <InfoHint name={hint.name} id={hintId}>
        {hint.text}
      </InfoHint>
    </span>
  ) : (
    labelOnly
  );
  return (
    <FieldContext.Provider
      value={{
        id: controlId,
        describedBy: describedBy || undefined,
        invalid: showError,
        labelledBy: group ? labelId : undefined,
      }}
    >
      <div className={cx("ac-field", className)} style={style}>
        {labelAside ? (
          <div className="ac-field__label-row">
            {labelEl}
            {labelAside}
          </div>
        ) : (
          labelEl
        )}
        {children}
        {showHelp && (
          <span id={helpId} className="ac-field__example">
            {example}
          </span>
        )}
        {showError && (
          <span id={helpId} className="ac-field__error" role="alert">
            {error}
          </span>
        )}
      </div>
    </FieldContext.Provider>
  );
}

/** A border-box height that fits the text: `scrollHeight` leaves the border out. */
function fitText(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

/**
 * Whether the engine sizes a field to its text by itself (`field-sizing: content`): then typing reads no layout at
 * all. A validating engine refuses a made-up value; one that says yes to anything (a test DOM, which lays nothing
 * out) gets the measured way.
 */
export function nativeFieldSizing(): boolean {
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function") return false;
  try {
    return CSS.supports("field-sizing", "content") && !CSS.supports("field-sizing", "not-a-sizing");
  } catch {
    return false;
  }
}

/**
 * The box's own rows stay its floor under `field-sizing: content` (which drops `rows`), with a stylesheet's
 * `min-height` kept when it asks for more. Style only: reading it lays nothing out.
 */
function rowsFloor(el: HTMLTextAreaElement): string {
  const cs = getComputedStyle(el);
  const px = (v: string) => Number.parseFloat(v) || 0;
  const edges =
    cs.boxSizing === "border-box"
      ? px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth)
      : 0;
  const rows = `calc(${Math.max(1, el.rows || 1)}lh + ${edges}px)`;
  const own = cs.minHeight;
  return own && own !== "auto" && own !== "none" && px(own) > 0 ? `max(${own}, ${rows})` : rows;
}

/**
 * A textarea as tall as its text (up to its CSS max-height). Where the engine sizes fields itself
 * (`field-sizing: content`) the box is handed to it and nothing is measured on a key; elsewhere it is measured again
 * when the text changes and when a new width rewraps it (a window resize, a sidebar opening). `on` false leaves its
 * height alone.
 */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string, on = true) {
  const prevLenRef = useRef<number>(-1);
  const sizedRef = useRef(false);
  const widthRef = useRef(0);
  const nativeRef = useRef(false);
  // First: the effects below read whether the engine took the box over.
  useLayoutEffect(() => {
    const el = ref.current;
    nativeRef.current = false;
    if (!on || !el || !nativeFieldSizing()) return;
    nativeRef.current = true;
    const before = {
      sizing: el.style.getPropertyValue("field-sizing"),
      minHeight: el.style.minHeight,
      height: el.style.height,
    };
    // A height the measured way left behind would pin the box.
    if (sizedRef.current) el.style.height = "";
    el.style.setProperty("field-sizing", "content");
    if (!before.minHeight) el.style.minHeight = rowsFloor(el);
    return () => {
      nativeRef.current = false;
      if (before.sizing) el.style.setProperty("field-sizing", before.sizing);
      else el.style.removeProperty("field-sizing");
      el.style.minHeight = before.minHeight;
      el.style.height = before.height;
      sizedRef.current = false;
      prevLenRef.current = -1;
    };
  }, [ref, on]);
  useLayoutEffect(() => {
    const prevLen = prevLenRef.current;
    prevLenRef.current = value.length;
    if (!on || !ref.current || nativeRef.current) return;
    const el = ref.current;
    // Skip forced reflow on short single-line append keystrokes that trivially fit the known box width.
    if (
      sizedRef.current &&
      prevLen >= 0 &&
      value.length > 0 &&
      value.length >= prevLen &&
      !value.includes("\n") &&
      widthRef.current > 0 &&
      value.length * 14 < widthRef.current - 32
    ) {
      return;
    }
    // Skip expensive height reset + synchronous reflow on single-line append keystrokes that already fit.
    if (
      sizedRef.current &&
      prevLen >= 0 &&
      value.length >= prevLen &&
      !value.includes("\n") &&
      el.scrollHeight <= el.clientHeight
    ) {
      return;
    }
    fitText(el);
    sizedRef.current = true;
  }, [ref, value, on]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el || nativeRef.current || typeof ResizeObserver === "undefined") return;
    widthRef.current = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === widthRef.current) return;
      widthRef.current = el.clientWidth;
      fitText(el);
      sizedRef.current = true;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, on]);
}

/**
 * How much a text field holds, in place of a native `maxLength`, which drops pasted or dictated text past it without
 * a word: here nothing is ever cut, and the screen holds its submit while `overLimit` says so.
 */
export interface TextLimit {
  max: number;
  /** For the counter's digits: "90.120 / 100.000". */
  locale: string;
  /** The line past the limit, given the length: its size, the limit, then the way out. */
  over: (length: number) => ReactNode;
}

/** A field shows how much it holds from this share of its limit. Mirror: `LIMIT_NEAR` in packages/client message-length.ts. */
const LIMIT_NEAR = 0.9;

/** Counted as the server counts it (trimmed). */
export const overLimit = (value: string, limit: TextLimit | undefined) =>
  limit !== undefined && value.trim().length > limit.max;

/** Whether `LimitLine` shows anything for this value: from 90% of the limit. */
export const limitShown = (value: string, limit: TextLimit | undefined) =>
  limit !== undefined && value.trim().length >= limit.max * LIMIT_NEAR;

/**
 * Under a field with a limit (`Textarea`'s `limit`, or beside a bare textarea): nothing below 90% of it, then a quiet
 * counter, past it the field's error line.
 */
export function LimitLine({ id, value, limit }: { id?: string; value: string; limit: TextLimit }) {
  if (!limitShown(value, limit)) return null;
  const length = value.trim().length;
  if (length > limit.max)
    return (
      <span id={id} className="ac-limit ac-field__error" aria-live="polite">
        {limit.over(length)}
      </span>
    );
  const digits = new Intl.NumberFormat(limit.locale);
  return (
    <span id={id} className="ac-limit ac-limit--count">
      {digits.format(length)} / {digits.format(limit.max)}
    </span>
  );
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
  /** As tall as its text (a controlled `value`), growing and shrinking with it, up to a set height, then it scrolls. */
  autoGrow?: boolean;
  /** How much it holds (a controlled `value`); never with `maxLength`. */
  limit?: TextLimit;
}

/**
 * Keeps a controlled textarea's default text as its value. React writes `defaultValue` (the box's text node) on every
 * change of `value`: a change of the page's tree under its `:has()` rules, which restyled the whole conversation around
 * the composer on every key (40 ms a key in a long one). No form here is ever reset, so nothing reads the default.
 */
export function useStillDefaultText(box: RefObject<HTMLTextAreaElement | null>) {
  // After every render: a box shown again (the composer after a voice note) is a new element.
  useLayoutEffect(() => {
    const el = box.current;
    if (el && !Object.hasOwn(el, "defaultValue"))
      Object.defineProperty(el, "defaultValue", { configurable: true, get: () => el.value, set: () => {} });
  });
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, invalid, rows = 4, autoGrow = false, limit, ...rest },
  ref,
) {
  const value = String(rest.value ?? "");
  const lineId = `${useId().replace(/:/g, "")}-limit`;
  const { labelledBy: _, ...wiring } = useFieldControl({
    ...rest,
    "aria-describedby": limitShown(value, limit) ? cx(rest["aria-describedby"], lineId) : rest["aria-describedby"],
    "aria-invalid": overLimit(value, limit) || (invalid ?? rest["aria-invalid"]),
  });
  const box = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => box.current as HTMLTextAreaElement, []);
  useAutoGrow(box, value, autoGrow);
  useStillDefaultText(box);
  const area = (
    <textarea
      ref={box}
      rows={rows}
      className={cx("ac-input", autoGrow && "ac-input--grow", className)}
      {...rest}
      {...wiring}
    />
  );
  if (!limit) return area;
  return (
    <>
      {area}
      <LimitLine id={lineId} value={value} limit={limit} />
    </>
  );
});

/**
 * Input with a fixed prefix, e.g. "agentes.chat/" + address, or a small action inside its end (a ghost `sm` icon
 * button: the + that adds what's typed).
 */
export const AffixInput = forwardRef<HTMLInputElement, InputProps & { prefix?: ReactNode; action?: ReactNode }>(
  function AffixInput({ prefix, action, className, invalid, ...rest }, ref) {
    const { labelledBy: _, ...wiring } = useFieldControl({ ...rest, "aria-invalid": invalid ?? rest["aria-invalid"] });
    return (
      <div className={cx("ac-input-affix", className)}>
        {prefix && <span className="ac-input-affix__prefix">{prefix}</span>}
        <input ref={ref} {...rest} {...wiring} />
        {action && <span className="ac-input-affix__action">{action}</span>}
      </div>
    );
  },
);

/**
 * Search box above a list: the shared SearchField (a field of the ruler; `size="sm"` in
 * dialogs and panels). Kept under this name for existing screens.
 */
export const SearchInput = SearchField;
