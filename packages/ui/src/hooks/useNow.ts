import { useEffect, useState } from "react";
import { onSight, sight } from "../sight";

/**
 * The time now, moving on every `every` ms (a countdown, the minutes a request has left); `false`: still. A
 * function picks the pace from the time it last read (a countdown repaints faster near its end). Pauses while nobody
 * looks (`away` or `hidden`) and refreshes once sight returns (ADR 0228).
 */
export function useNow(every: number | false | ((now: number) => number | false)) {
  const [now, setNow] = useState(() => Date.now());
  const ms = typeof every === "function" ? every(now) : every;
  useEffect(() => {
    if (ms === false) return;
    let id: ReturnType<typeof setInterval> | null = null;
    const sync = (s = sight()) => {
      if (s === "away" || s === "hidden") {
        if (id) {
          clearInterval(id);
          id = null;
        }
        return;
      }
      setNow(Date.now());
      if (!id) id = setInterval(() => setNow(Date.now()), ms);
    };
    sync();
    const off = onSight(sync);
    return () => {
      off();
      if (id) clearInterval(id);
    };
  }, [ms]);
  return now;
}
