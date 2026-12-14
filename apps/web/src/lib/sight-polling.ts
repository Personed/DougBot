import { onSight, sight } from "@talos/ui/boot";
import { focusManager } from "@tanstack/react-query";

/**
 * Binds TanStack Query's focus state to `watchSight` (`sight() === "present"`), pausing `refetchInterval` polling
 * whenever the user is `idle`, `away`, or `hidden` (ADR 0228). Returns the unsubscribe callback.
 */
export function bindPollingToSight(): () => void {
  let focused = sight() === "present";
  focusManager.setFocused(focused);
  const off = onSight((s) => {
    const next = s === "present";
    if (next === focused) return;
    focused = next;
    focusManager.setFocused(next);
  });
  return () => {
    off();
    focusManager.setFocused(undefined);
  };
}
