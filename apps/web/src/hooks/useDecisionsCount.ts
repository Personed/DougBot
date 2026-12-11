import { useNotificationCount, useOverview, useSidebarItems, useWaitingOnMe } from "@talos/client";
import { inSidebarList, sidebarPlace } from "@talos/client/lib/sidebar-items";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import { useOrg } from "@/components/org-context";

/**
 * Decisões' one count (docs/adr/doug-0055-redesign-vidro.md §9), read the same way by the sidebar, the page's "Tudo",
 * the home's widget and the phone's tab bar, so they never disagree. Everything that waits on me: the approvals I may
 * decide, the proposals (unless the person gave them a row of their own), and the rest that waits (a question, a
 * secret, a device). An approval is in both lists and counts once. Until the waiting list loads, the larger of the
 * server's two counts; null until either arrives (nothing is said while loading, never a "0").
 */
export function useDecisionsCount(): number | null {
  const { org } = useOrg();
  const overview = useOverview(org.id).data;
  const notificationCount = useNotificationCount(org.id).data;
  const waitingItems = useWaitingOnMe(org.id).data?.items;
  const sidebarItems = useSidebarItems(org.id).data;
  const proposalsWaiting = overview?.proposalsWaitingForMe ?? 0;
  const proposalsRow = inSidebarList(sidebarPlace(sidebarItems, "proposals", isPersonal(org)), proposalsWaiting);
  const pending = (overview?.approvalsWaitingForMe ?? 0) + (proposalsRow ? 0 : proposalsWaiting);
  if (waitingItems && overview) return pending + waitingItems.filter((i) => i.kind !== "approval").length;
  if (!overview && !notificationCount) return null;
  return Math.max(notificationCount?.waiting ?? 0, pending);
}
