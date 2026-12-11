import { useVideoReviews } from "@talos/client";
import { labShape } from "@talos/client/lib/simple-mode";
import { useTranslation } from "react-i18next";
import { usePortalOn, useToSchedule } from "@/features/portal/hooks";
import { pendingBadge } from "@/features/portal/schedule";
import { useUnreadConversations, useUnreadThreads, useWaitingCount } from "@/features/shared/queries";
import { useOrg } from "@/providers/org";
import { noticesButton, type ResolvedPlace, resolvedPlaces } from "./places";

/**
 * The places of the tab bar resolved with live unread/waiting counts and portal visibility.
 * Shared by both `app/(app)/(tabs)/_layout.tsx` (native iOS/Android) and `app/(app)/(tabs)/_layout.web.tsx` (web)
 * so order, labels, icons and badges can never drift across platforms.
 */
export function useTabPlaces(): ResolvedPlace[] {
  const { t } = useTranslation();
  const unread = useUnreadConversations() + useUnreadThreads();
  const toSchedule = useToSchedule().items.length;
  const toReview = (useVideoReviews(useOrg().orgId).data ?? []).filter((r) => r.status === "in_review").length;
  const portalOn = usePortalOn();
  return resolvedPlaces(t, { chats: unread, portal: toSchedule, review: toReview, tools: 0 }, portalOn);
}

/**
 * The top bar's button for what waits on the person (`noticesButton`): what waits on their decision and what is ready to
 * schedule, the count the bar's fifth place carried; the bell in the lab's shape, Decisões' check with Modo Dev.
 */
export function useNoticesButton() {
  const { t } = useTranslation();
  const count = pendingBadge(useWaitingCount(), useToSchedule().items.length);
  return noticesButton(t, count, labShape(useOrg().org));
}
