import { useRef, useState } from "react";

/**
 * A step bar's level while it saves: the one just let go of (or keyed) is held while the promise `onValueChange`
 * returned runs. Going back to the old level meanwhile and then forward again reads as a bar that doesn't obey. Only
 * the last save ends it, so an earlier one landing in between moves nothing; one that failed leaves the bar at `value`.
 */
export function useHeldStep<V extends string>(
  value: V | null,
  steps: readonly { value: V }[],
  // biome-ignore lint/suspicious/noConfusingVoidType: a handler that saves nothing returns nothing
  onValueChange: (value: V) => void | Promise<unknown>,
) {
  const [held, setHeld] = useState<number | null>(null);
  const saves = useRef(0);
  const choose = (i: number) => {
    const at = Math.min(steps.length - 1, Math.max(0, i));
    const next = steps[at];
    if (!next || next.value === (held === null ? value : steps[held]?.value)) return;
    const saving = onValueChange(next.value);
    if (!saving) return;
    const save = ++saves.current;
    setHeld(at);
    const done = () => {
      if (saves.current === save) setHeld(null);
    };
    saving.then(done, done);
  };
  return { held, choose };
}
