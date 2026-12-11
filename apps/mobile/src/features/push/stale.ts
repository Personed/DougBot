import type { ApiClient } from "@talos/client";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { readPushData } from "@/lib/push-payload";
import { placeAccounts, placeKey, signedInServers } from "@/lib/server";
import { pushPlace } from "@/lib/server-choice";
import { countsDropped, matchingPresentedIds, stalePushBatches } from "./stale-logic";

export { countsDropped };

/**
 * Dismisses delivered push notifications on this phone whose server notification id is in `ids` (e.g. right after
 * "Marcar tudo como lido" or "Concluir todas"). Quiet on web and on any system error.
 */
export async function clearPresentedPushes(ids: readonly string[]): Promise<void> {
  if (Platform.OS === "web" || ids.length === 0) return;
  try {
    const stale = new Set(ids.filter((id) => id.length > 0));
    if (stale.size === 0) return;
    const shown = await Notifications.getPresentedNotificationsAsync();
    const targets = matchingPresentedIds(
      shown.map((n) => ({
        identifier: n.request.identifier,
        notificationId: readPushData(n.request.content.data).notificationId,
      })),
      stale,
    );
    await Promise.all(targets.map((id) => Notifications.dismissNotificationAsync(id).catch(() => {})));
  } catch {
    // Quiet: the next foreground sweep tries again.
  }
}

/**
 * Asks the server (`POST /api/app/push/stale`, `stalePushNotifications`) which delivered push notifications on this
 * phone for the current account/server are already read, done, snoozed or gone, and dismisses those. Never throws.
 */
export async function sweepStalePushes(api: Pick<ApiClient, "push">): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    const shown = await Notifications.getPresentedNotificationsAsync();
    const here = shown
      .map((n) => {
        const data = readPushData(n.request.content.data);
        const place = pushPlace(data.server, placeKey(), signedInServers(), {
          user: data.user,
          accounts: placeAccounts(),
        });
        return place.kind === "here" && data.notificationId
          ? { identifier: n.request.identifier, notificationId: data.notificationId }
          : null;
      })
      .filter((x): x is { identifier: string; notificationId: string } => x !== null);
    if (here.length === 0) return;
    const stale = new Set<string>();
    for (const batch of stalePushBatches(here.map((h) => h.notificationId))) {
      for (const id of await api.push.stale(batch)) stale.add(id);
    }
    const targets = matchingPresentedIds(here, stale);
    await Promise.all(targets.map((id) => Notifications.dismissNotificationAsync(id).catch(() => {})));
  } catch {
    // Quiet: the next sweep tries again.
  }
}
