import type { TFunction } from "i18next";

/** The states and failure reasons the meeting bot reports (docs/adr/doug-0126-meeting-bot.md) that have words. */
const STATES = [
  "requested",
  "joining",
  "in_lobby",
  "gating",
  "live",
  "paused",
  "leaving",
  "ended",
  "interrupted",
  "failed",
] as const;

const FAILURES = [
  "captcha",
  "bot_blocked",
  "signin_required",
  "lobby_timeout",
  "denied",
  "chat_closed",
  "notice_unconfirmed",
  "chat_lost",
  "platform_changed",
  "media_unreachable",
  "egress_lost",
  "network",
  "bridge_lost",
  "worker_lost",
  "limit",
] as const;

export function meetingStatusText(t: TFunction, status: string): string {
  const known = STATES.find((s) => s === status);
  return known ? t(`meetings.status.${known}`) : status;
}

/** A reason from a newer bridge shows as it came, after "Motivo:". */
export function meetingFailureText(t: TFunction, reason: string): string {
  const known = FAILURES.find((f) => f === reason);
  return known ? t(`meetings.failure.${known}`) : t("meetings.card.reason", { reason });
}
