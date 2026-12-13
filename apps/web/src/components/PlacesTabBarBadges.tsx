import { usePortalToSchedule, useVideoReviews } from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { useEffect } from "react";
import { useConversationInbox } from "@/hooks/useConversationInbox";
import type { MobileTabId } from "./mobile-tab-items";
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
  const { unread: conversations } = useConversationInbox();
  const toScheduleQuery = usePortalToSchedule(orgId, portalOn && can(org, "assign_work"));
  const reviews = useVideoReviews(orgId, true).data ?? [];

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
