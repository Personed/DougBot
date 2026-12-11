import { useApi } from "@talos/client";
import type { MeetingCard } from "@talos/client/lib/action-cards";
import { formatDuration } from "@talos/client/lib/work";
import { Button, Chip, Icon } from "@talos/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { meetingFailureText, meetingStatusText } from "./words";

/**
 * Live meeting card inside a conversation (`meta.meeting`, docs/adr/doug-0126-meeting-bot.md).
 * Polls while active, displays transparency gate confirmation, late-joiner 60 s window note,
 * observed participants, recent segments, a direct Leave button, and the Drive transcript link.
 */

const TERMINAL = new Set(["ended", "interrupted", "failed"]);

function fmtTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function MeetingLiveCard({ card }: { card: MeetingCard }) {
  const { t } = useTranslation();
  const api = useApi();
  const { org } = useOrg();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);

  const queryKey = ["meeting", org.id, card.meeting.sessionId];
  const { data: session } = useQuery({
    queryKey,
    enabled: Boolean(api.meetings),
    queryFn: () => api.meetings!.get(org.id, card.meeting.sessionId, 40),
    refetchInterval: (q) => {
      const st = q.state.data?.status;
      return st && TERMINAL.has(st) ? false : 4_000;
    },
  });

  const leave = useMutation({
    mutationFn: () => api.meetings!.leave(org.id, card.meeting.sessionId),
    onSuccess: (updated) => {
      qc.setQueryData(queryKey, updated);
    },
  });

  const status = session?.status ?? "joining";
  const active = !TERMINAL.has(status);
  const platformLabel = card.meeting.platform === "microsoft_teams" ? "Microsoft Teams" : "Google Meet";
  const took = session && session.durationSeconds > 0 ? formatDuration(t, session.durationSeconds * 1000) : null;
  const segments = session?.recentSegments ?? [];
  const participants = session?.participants ?? [];

  return (
    <div className="vd-callcard vd-card" data-status={active ? "calling" : status === "failed" ? "failed" : "ended"}>
      <div className="vd-callcard__head">
        <span className="vd-callcard__icon">
          <Icon name="sound" size={18} />
        </span>
        <div className="vd-callcard__text">
          <b>{card.meeting.title || `${card.meeting.displayName} · ${platformLabel}`}</b>
          <small>
            {meetingStatusText(t, status)}
            {took ? ` · ${took}` : ""}
            {` · ${card.meeting.urlLabel}`}
          </small>
        </div>
        {active && (
          <Button size="sm" variant="danger" loading={leave.isPending} onClick={() => leave.mutate()}>
            {t("meetings.card.leave")}
          </Button>
        )}
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
        <Chip tone={session?.transparencyPostedAt ? "done" : "neutral"}>
          {session?.transparencyPostedAt ? t("meetings.card.noticeConfirmed") : t("meetings.card.noticeWaiting")}
        </Chip>
        {participants.length > 0 && (
          <Chip tone="neutral">{t("meetings.card.participants", { n: participants.length })}</Chip>
        )}
        {session?.egressMode === "fixed_ip" && <Chip tone="neutral">{t("meetings.card.fixedIp")}</Chip>}
        {session?.speechMode === "local_only" && <Chip tone="neutral">{t("meetings.card.localSpeech")}</Chip>}
      </div>

      {active && session?.transparencyPostedAt && (
        <small style={{ display: "block", marginTop: 6, opacity: 0.72 }}>
          <Trans i18nKey="meetings.card.lateJoiners" components={{ code: <code className="ac-inlinecode" /> }} />
        </small>
      )}

      {session?.failureReason && (
        <small style={{ display: "block", marginTop: 6 }}>{meetingFailureText(t, session.failureReason)}</small>
      )}

      {session?.transcriptArtifactId && (
        <div style={{ marginTop: 8 }}>
          <Link to="/org/$orgId/drive/$fileId" params={{ orgId: org.id, fileId: session.transcriptArtifactId }}>
            {t("meetings.card.transcript")}
          </Link>
        </div>
      )}

      {segments.length > 0 && (
        <>
          <button type="button" className="vd-callcard__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t("meetings.card.hideTranscript") : t("meetings.card.showTranscript", { n: segments.length })}
          </button>
          {open && (
            <ol className="vd-callcard__lines">
              {segments.map((seg) => (
                <li key={seg.id}>
                  <b>
                    [{fmtTime(seg.startMs)}]{" "}
                    {seg.kind === "gap" ? t("meetings.card.gap") : seg.speakerName || t("meetings.card.participant")}
                  </b>{" "}
                  {seg.text}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  );
}
