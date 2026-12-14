import { useNotificationCount, usePortalToSchedule } from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { useEffect } from "react";
import { useOrg } from "./org-context";
import { countToSchedule } from "./phone-places";
import { usePortalOn } from "./sidebar-setup-hooks";

/** Lazy badge fetcher for `PhoneNotices` so phone-bar chrome never pulls `queries.ts` or fires eager badge requests on boot. */
export function PhoneNoticesBadge({ orgId, onCount }: { orgId: string; onCount: (count: number) => void }) {
  const { org } = useOrg();
  const portalOn = usePortalOn();
  const waiting = useNotificationCount(orgId).data?.waiting ?? 0;
  const toSchedule = usePortalToSchedule(orgId, portalOn && can(org, "assign_work"));
  const count = waiting + (portalOn ? countToSchedule(toSchedule.data?.items ?? []) : 0);

  useEffect(() => {
    onCount(count);
  }, [count, onCount]);

  return null;
}
