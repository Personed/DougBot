import type { NotificationCount } from "@talos/client";

/** At most this many ids in one `POST /api/app/push/stale` call (matches `PUSH_STALE_MAX` on the server). */
export const STALE_PUSH_BATCH = 100;

/**
 * Splits unique non-empty notification ids into batches of at most `size` for `api.push.stale`. Pure, so it is
 * unit-tested without Expo Notifications.
 */
export function stalePushBatches(ids: readonly string[], size = STALE_PUSH_BATCH): string[][] {
  const unique = [...new Set(ids.filter((id) => id.length > 0))];
  const out: string[][] = [];
  for (let i = 0; i < unique.length; i += size) out.push(unique.slice(i, i + size));
  return out;
}

/** Whether the badge went down: something was read or resolved without its own per-item event (e.g. `readAll`). */
export function countsDropped(before: NotificationCount | undefined, after: NotificationCount): boolean {
  return before !== undefined && (after.unread < before.unread || after.waiting < before.waiting);
}

/** Presented notification identifiers whose `notificationId` is in `staleIds`. */
export function matchingPresentedIds(
  presented: readonly { identifier: string; notificationId?: string }[],
  staleIds: ReadonlySet<string>,
): string[] {
  return presented
    .filter((item) => item.notificationId !== undefined && staleIds.has(item.notificationId))
    .map((item) => item.identifier);
}
