import type { NotificationKind } from "@talos/client";
import { type OpenTarget, ROUTINE_TROUBLE, WIDGET_NOTICES } from "@talos/client/lib/notifications";
import type { PushOpenData } from "./push-open-core";

export * from "./push-open-core";

/**
 * Where a pushed notification goes when the notification itself can't be read (gone, or the server didn't
 * answer): the same places `openTarget` picks, from what the push carried. `null` = the inbox.
 */
export function fallbackTarget(data: PushOpenData): OpenTarget | null {
  const kind = data.kind;
  if (kind === "approval")
    return { to: "/org/$orgId/approvals", ...(data.approvalId ? { search: { open: data.approvalId } } : {}) };
  // A request is answered in People › Convites (ADR 0184). Someone who joined by an invitation (ADR 0090) opens a
  // conversation with them, from the notification (`openTarget`); a push names no person to talk to, so without it,
  // Members, where they now are.
  if (kind === "join_request") return { to: "/org/$orgId/settings/$section", params: { section: "invites" } };
  if (kind === "invitation_accepted") return { to: "/org/$orgId/settings/$section", params: { section: "members" } };
  // Settings › Computers is Devices now: its old address redirects there.
  if (kind === "machine_connected" || kind === "computer_ready")
    return { to: "/org/$orgId/settings/$section", params: { section: "computers" } };
  // A folder waits on this person's computer (the agent asked), which is where it is allowed: that computer.
  // Never the conversation it was asked from, which a push can't tell from a DM.
  if (kind === "device.folder_request")
    return { to: "/org/$orgId/settings/$section", params: { section: "computers" } };
  if (kind && ROUTINE_TROUBLE.has(kind as NotificationKind)) return { to: "/org/$orgId/routines" };
  // A board's notice (ADR 0135): its board with the widget open when the push names them, else the boards.
  if (kind && WIDGET_NOTICES.has(kind as NotificationKind))
    return data.dashboardId
      ? {
          to: "/org/$orgId/dashboards/$dashboardId",
          params: { dashboardId: data.dashboardId },
          ...(data.widgetId ? { search: { widget: data.widgetId } } : {}),
        }
      : { to: "/org/$orgId/dashboards" };
  // A help request's card may be in a DM, which a push can't tell from a channel (`/c/<dm id>` doesn't exist).
  if (kind === "browser_handoff") return null;
  const at = data.messageId ? { search: { m: data.messageId } } : {};
  if (data.boardId)
    return {
      to: "/org/$orgId/kanban/$boardId",
      params: { boardId: data.boardId },
      ...(data.cardId ? { search: { card: data.cardId } } : {}),
    };
  if (data.threadId) return { to: "/org/$orgId/threads/$threadId", params: { threadId: data.threadId }, ...at };
  if (data.channelId) return { to: "/org/$orgId/c/$channelId", params: { channelId: data.channelId }, ...at };
  if (data.missionId) return { to: "/org/$orgId/threads", search: { tab: "missions" } };
  return null;
}
