import {
  MISSIONS_WAITING_COUNT,
  useMissionList,
  usePortalToSchedule,
  useUnreadThreads,
  useVideoReviews,
} from "@talos/client";
import { useChannels, useDms, useSidebarView } from "@talos/client/core-queries";
import { hiddenAgentIds } from "@talos/client/lib/audience";
import { can } from "@talos/client/lib/permissions";
import { useEffect, useMemo } from "react";
import { useDirectory } from "@/hooks/useDirectory";
import { countUnreadConversations, type MobileTabId } from "./mobile-tab-items";
import { useOrg } from "./org-context";
import { countToSchedule } from "./phone-places";
import { usePortalOn } from "./sidebar-setup-hooks";

/** Lazy badge fetcher for `PlacesTabBar` so query definitions never enter initial mobile/desktop chunks. */
export function PlacesTabBarBadges({
  orgId,
  onCounts,
  onPortalOn,
}: {
  orgId: string;
  onCounts: (counts: Record<MobileTabId, number>) => void;
  onPortalOn: (on: boolean) => void;
}) {
  const { org } = useOrg();
  const portalOn = usePortalOn();
  const dir = useDirectory(orgId);
  const channels = useChannels(orgId).data ?? [];
  const dms = useDms(orgId).data ?? [];
  const sidebarView = useSidebarView(orgId);
  const threadMarks = useUnreadThreads(orgId, true).data;
  const missions = useMissionList(orgId, MISSIONS_WAITING_COUNT, true).data;
  const toScheduleQuery = usePortalToSchedule(orgId, portalOn && can(org, "assign_work"));
  const reviews = useVideoReviews(orgId, true).data ?? [];

  const hiddenAgents = useMemo(() => {
    const all = hiddenAgentIds(org, dir.agents);
    for (const id of sidebarView.hiddenAgents ?? []) all.add(id);
    return all;
  }, [org, dir.agents, sidebarView.hiddenAgents]);

  const unreadConversations = dir.loading ? 0 : countUnreadConversations({ channels, dms, hiddenAgents });
  const waitingThreads = (threadMarks?.waiting ?? 0) + (missions?.counts.waitingYou ?? 0);
  const conversations = unreadConversations + waitingThreads;
  const portal = portalOn ? countToSchedule(toScheduleQuery.data?.items ?? []) : 0;
  const review = reviews.filter((r) => r.status === "in_review").length;

  useEffect(() => {
    onPortalOn(portalOn);
  }, [onPortalOn, portalOn]);

  useEffect(() => {
    onCounts({ conversations, portal, review, tools: 0 });
  }, [onCounts, conversations, portal, review]);

  return null;
}
