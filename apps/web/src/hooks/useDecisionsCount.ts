import { useNotificationCount, useOverview, useWaitingOnMe } from "@talos/client";
import { useOrg } from "@/components/org-context";

/**
 * Decisões' one count (docs/adr/doug-0055-redesign-vidro.md §9), read the same way by the sidebar, the page's "Tudo",
 * the home's widget and the phone's tab bar, so they never disagree. Everything that waits on me: the approvals I may
 * decide, the proposals, and the rest that waits (a question, a
 * secret, a device). An approval is in both lists and counts once. Until the waiting list loads, the larger of the
 * server's two counts; null until either arrives (nothing is said while loading, never a "0").
 */
export function useDecisionsCount(): number | null {
  const { org } = useOrg();
  const overview = useOverview(org.id).data;
  const notificationCount = useNotificationCount(org.id).data;
  const waitingItems = useWaitingOnMe(org.id).data?.items;
  const pending = (overview?.approvalsWaitingForMe ?? 0) + (overview?.proposalsWaitingForMe ?? 0);
  if (waitingItems && overview)
    return pending + waitingItems.filter((i) => i.kind !== "approval" && i.kind !== "proposal_waiting").length;
  if (!overview && !notificationCount) return null;
  return Math.max(notificationCount?.waiting ?? 0, pending);
}
