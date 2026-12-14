import { useEffect, useRef, useState } from "react";

/**
 * A tab's name edited in place (a spreadsheet's sheet, a conversation's session): it opens with the name selected,
 * Enter or leaving keeps what was typed, Esc goes back (`null`). The caller may refuse a name, and the field stays for
 * another try. Its look is the caller's (`className`), sized to what it holds.
 */
export function RenameField({
  name,
  label,
  className,
  maxLength,
  minSize = 6,
  onDone,
}: {
  name: string;
  label: string;
  className: string;
  maxLength: number;
  /** The fewest characters wide it stands. */
  minSize?: number;
  onDone(name: string | null): void;
}) {
  const [value, setValue] = useState(name);
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next);
    // Refused: the field stays for another try.
    requestAnimationFrame(() => {
      done.current = false;
    });
  };
  return (
    <input
      ref={field}
      className={className}
      aria-label={label}
      value={value}
      maxLength={maxLength}
      size={Math.max(minSize, value.length + 1)}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          finish(value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      }}
      onBlur={() => finish(value)}
    />
  );
}
