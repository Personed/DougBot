import type { AppNotification } from "@talos/client";
import { deviceNoticeOf } from "@talos/client/lib/devices";
import { firstName } from "@talos/client/lib/format";
import { noticeLine } from "@talos/client/lib/island";
import { mediaWord } from "@talos/client/lib/media";
import { openTarget, targetPath } from "@talos/client/lib/notifications";
import { clipWhole } from "@talos/ui/clip";
import { useRouter } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect, useRef } from "react";
import { inDesktopApp, onDesktopIdle } from "./desktop-env";

export * from "./desktop-env";

/** What a phone gets pushed (apps/server push.ts), and so what the desktop app shows while in the background. */
const NOTICE_KINDS = [
  "mention",
  "dm",
  "agent_reply",
  "agent_question",
  "approval",
  "mission_stopped",
  "routine_failed",
  // What a routine was asked to tell its creator (doug-0165, addendum 2026-12-11): pushed to the phone too.
  "routine_finished",
  "run_failed",
  "routine_paused",
  "browser_handoff",
  "secret_request",
] as const;
type NoticeKind = (typeof NOTICE_KINDS)[number];
const isNoticeKind = (kind: string): kind is NoticeKind => (NOTICE_KINDS as readonly string[]).includes(kind);
const NOTICE_TITLE_MAX = 80;
const NOTICE_BODY_MAX = 180;

// Doug: cut on a whole character, never half of an emoji.
const oneLine = (text: string, max: number) => clipWhole(text.replace(/\s+/g, " ").trim(), max);

/**
 * The desktop app's notification for one that just arrived (`notification.upserted`): new and unread, of a
 * kind a phone would get pushed, or waiting on the person. Its page, which its click opens, is where the inbox
 * opens it (the message itself, in its conversation or thread), or the inbox when it has no page of its own. Merged
 * into one already there, read, or done: none. Someone's agent using a phone of the person's: "Lia is using Pixel 8",
 * what it does for whom, the phone's page, and `phoneId` for the notification's Stop (`agentName` names the agent).
 */
export function desktopNotice(
  t: TFunction,
  orgId: string,
  n: AppNotification,
  agentName?: (agentId: string) => string | undefined,
): { title: string; body: string; path: string; phoneId?: string } | null {
  if (n.readAt || n.doneAt || n.count > 1) return null;
  const device = n.kind === "device.in_use" ? deviceNoticeOf(n) : null;
  if (device?.phoneId) {
    const agent = device.agentId ? agentName?.(device.agentId) : undefined;
    const person = device.forName ? firstName(device.forName) : null;
    const doing = device.text?.trim() || null;
    const deviceName = device.device;
    return {
      title: oneLine(
        agent
          ? t("desktopNotice.deviceInUse", { agent, deviceName })
          : t("desktopNotice.deviceInUseAny", { deviceName }),
        NOTICE_TITLE_MAX,
      ),
      body: oneLine(
        doing && person
          ? t("desktopNotice.deviceDoingFor", { doing, person })
          : person
            ? t("desktopNotice.deviceFor", { person })
            : (doing ?? ""),
        NOTICE_BODY_MAX,
      ),
      path: `/org/${encodeURIComponent(orgId)}/settings/devices/phones/${encodeURIComponent(device.phoneId)}`,
      phoneId: device.phoneId,
    };
  }
  const kind = isNoticeKind(n.kind) ? n.kind : n.waiting ? "waiting" : null;
  if (!kind) return null;
  const target = openTarget(n);
  return {
    title: oneLine(t(`desktopNotice.${kind}`), NOTICE_TITLE_MAX),
    // The snippet, an approval's action, or the word for a GIF, a sticker or a voice message (ADR 0091, 0100).
    body: oneLine(
      noticeLine(n, (media) => mediaWord(t, media)),
      NOTICE_BODY_MAX,
    ),
    path: target ? targetPath(orgId, target) : `/org/${encodeURIComponent(orgId)}/notifications`,
  };
}

/** Schedules desktop idle preloading of the first agent and person DM routes. */
export function scheduleWarmDesktopDmRoutes(
  router: ReturnType<typeof useRouter>,
  orgId: string,
  firstAgentId?: string,
  firstPersonId?: string,
) {
  return onDesktopIdle(() => {
    if (firstAgentId) {
      void router
        .preloadRoute({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId, agentId: firstAgentId } })
        .catch(() => {});
    }
    if (firstPersonId) {
      void router
        .preloadRoute({ to: "/org/$orgId/dm/person/$userId", params: { orgId, userId: firstPersonId } })
        .catch(() => {});
    }
  });
}

/** Preloads split DM route chunks once per org during desktop idle time so first DM switches render without skeletons. */
export function useWarmDesktopDmRoutes(orgId: string, firstAgentId?: string, firstPersonId?: string) {
  const router = useRouter();
  const preloadedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!inDesktopApp() || (!firstAgentId && !firstPersonId) || preloadedForRef.current === orgId) return;
    preloadedForRef.current = orgId;
    return scheduleWarmDesktopDmRoutes(router, orgId, firstAgentId, firstPersonId);
  }, [orgId, router, firstAgentId, firstPersonId]);
}
