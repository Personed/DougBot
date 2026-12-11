import { isPhoneCallActive, useApi, useEndPhoneCall, usePhoneCall, useTakeOverPhoneCall } from "@talos/client";
import type { PhoneCallCard } from "@talos/client/lib/action-cards";
import { errorText } from "@talos/client/lib/errors";
import { Button, Icon } from "@talos/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openPhoneTakeoverLeg, type PhoneTakeoverLeg } from "@/live-voice/phone-takeover";
import { type ReadSpectrum, VoiceWave } from "@/live-voice/VoiceWave";
import { useOrg } from "./org-context";

const SPEEDS = [1, 1.5, 2] as const;

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

/**
 * Live phone call card in the conversation (docs/adr/doug-0035-phone-calls.md):
 * shows call status and ticking timer, VoiceWave, streaming conversation bubbles while live,
 * Take over (in-app PCM relay or phone bridge) and End call controls, plus an inline recording player once ended.
 */
export function PhoneCallCardView({ card }: { card: PhoneCallCard }) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const { org } = useOrg();
  const call = usePhoneCall(org.id, card.call.id).data;
  const endCall = useEndPhoneCall(org.id, card.call.id);
  const takeOver = useTakeOverPhoneCall(org.id, card.call.id);

  const [open, setOpen] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [muted, setMuted] = useState(false);
  const [relayActive, setRelayActive] = useState(false);
  const [ctrlError, setCtrlError] = useState<string | null>(null);

  const legRef = useRef<PhoneTakeoverLeg | null>(null);
  const chatEndRef = useRef<HTMLOListElement | null>(null);

  const status = call?.status ?? "calling";
  const active = isPhoneCallActive(status);
  const who = card.call.target === "me" ? t("places.call.you") : (card.call.name ?? card.call.to);
  const speaker = who.charAt(0).toLocaleUpperCase(i18n.language) + who.slice(1);
  const minutes = call?.seconds ? Math.max(1, Math.round(call.seconds / 60)) : null;
  const lines = call?.lines ?? [];

  // Live MM:SS clock while the call is active.
  useEffect(() => {
    if (!active) return;
    const anchor = Date.parse(call?.answeredAt ?? call?.createdAt ?? "") || Date.now();
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - anchor) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [active, call?.answeredAt, call?.createdAt]);

  // Stop the in-app audio relay if the call ends or unmounts.
  const stopRelay = useCallback(() => {
    legRef.current?.stop();
    legRef.current = null;
    setRelayActive(false);
    setMuted(false);
  }, []);

  useEffect(() => {
    if (!active && legRef.current) stopRelay();
  }, [active, stopRelay]);

  useEffect(() => stopRelay, [stopRelay]);

  // Auto-scroll live transcript bubbles as new lines arrive.
  useEffect(() => {
    if (active && lines.length > 0 && chatEndRef.current) {
      chatEndRef.current.scrollTop = chatEndRef.current.scrollHeight;
    }
  }, [active, lines.length]);

  const lastSpeaker = lines.at(-1)?.who ?? null;
  const readSpectrum: ReadSpectrum = useCallback(
    (me, them) => {
      if (legRef.current) {
        legRef.current.readSpectrum(me, them);
        return;
      }
      const phase = performance.now() / 160;
      if (status === "live" || status === "taken_over") {
        const target = lastSpeaker === "agent" || lastSpeaker === "owner" ? me : them;
        for (let i = 0; i < target.length; i++) {
          target[i] = 0.12 + 0.14 * Math.abs(Math.sin(phase + i * 0.45));
        }
      }
    },
    [lastSpeaker, status],
  );

  const handleEnd = () => {
    setCtrlError(null);
    stopRelay();
    endCall.mutate(undefined, { onError: (e) => setCtrlError(errorText(t, e)) });
  };

  const handleTakeOver = () => {
    setCtrlError(null);
    takeOver.mutate(undefined, {
      onSuccess: async (res) => {
        if (res.transport === "relay") {
          try {
            const leg = await openPhoneTakeoverLeg(res, () => {
              legRef.current = null;
              setRelayActive(false);
              setMuted(false);
            });
            legRef.current = leg;
            setRelayActive(true);
          } catch {
            setCtrlError(t("places.call.micUnavailable"));
          }
        }
      },
      onError: (e) => setCtrlError(errorText(t, e)),
    });
  };

  const toggleMute = () => {
    if (!legRef.current) return;
    const next = !muted;
    legRef.current.setMuted(next);
    setMuted(next);
  };

  const clock = formatClock(elapsed);
  const statusLine =
    status === "calling"
      ? t("places.call.calling", { number: card.call.to })
      : status === "live"
        ? t("places.call.liveAt", { time: clock })
        : status === "taken_over"
          ? t("places.call.takenOverAt", { time: clock })
          : status === "wrapping_up"
            ? t("places.call.wrappingUp")
            : status === "ended"
              ? t("places.call.ended", { count: minutes ?? 1 })
              : t("places.call.failed");

  const speakerLabel = (w: "agent" | "person" | "owner") =>
    w === "agent" ? "Doug" : w === "owner" ? t("places.call.youLabel") : speaker;

  const recordingSrc =
    status === "ended" && call?.hasRecording && api.phoneCalls?.recordingUrl
      ? api.phoneCalls.recordingUrl(org.id, call.id)
      : null;

  return (
    <div className="vd-callcard vd-card" data-status={status}>
      <div className="vd-callcard__head">
        <span className="vd-callcard__icon">
          <Icon name="phone" size={18} />
        </span>
        <div className="vd-callcard__text">
          <b className="ac-captop">{t("places.call.cardTitle", { who })}</b>
          <small>
            {statusLine}
            {status === "calling" && elapsed > 0 ? ` · ${clock}` : ""}
          </small>
        </div>
        {active && <span className="vd-callcard__live" aria-hidden="true" />}
      </div>
      {call?.fromNumber && (
        <p className="vd-callcard__from">{t("places.call.fromLine", { number: call.fromNumber })}</p>
      )}

      {(status === "calling" || status === "live" || status === "taken_over") && (
        <div className="vd-callcard__wave">
          <VoiceWave read={readSpectrum} pitch={8} className="lv-wave--bar" />
        </div>
      )}

      {active && lines.length > 0 && (
        <ol ref={chatEndRef} className="vd-callcard__chat" aria-live="polite">
          {lines.map((l, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: streamed call lines append in chronological order
            <li key={i} className="vd-callcard__msg" data-who={l.who}>
              <span className="vd-callcard__who">{speakerLabel(l.who)}</span>
              <span>{l.text}</span>
            </li>
          ))}
        </ol>
      )}

      {recordingSrc && <RecordingPlayer src={recordingSrc} />}

      {!active && lines.length > 0 && (
        <>
          <button type="button" className="vd-callcard__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t("places.call.hideTranscript") : t("places.call.showTranscript")}
          </button>
          {open && (
            <ol className="vd-callcard__lines">
              {lines.map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the call's lines, in order, never reordered
                <li key={i} data-who={l.who}>
                  <b>{speakerLabel(l.who)}</b> {l.text}
                </li>
              ))}
            </ol>
          )}
        </>
      )}

      {active && (call?.canTakeOver || call?.canEnd || relayActive) && (
        <div className="vd-callcard__foot">
          {relayActive ? (
            <Button size="sm" variant={muted ? "primary" : "default"} onClick={toggleMute}>
              <Icon name="mic" size={14} />
              {t(muted ? "places.call.unmute" : "places.call.mute")}
            </Button>
          ) : (
            call?.canTakeOver && (
              <Button size="sm" variant="default" loading={takeOver.isPending} onClick={handleTakeOver}>
                <Icon name="mic" size={14} />
                {t("places.call.takeOver")}
              </Button>
            )
          )}
          {call?.canEnd && (
            <Button size="sm" variant="danger" loading={endCall.isPending} onClick={handleEnd}>
              {t("places.call.endCall")}
            </Button>
          )}
        </div>
      )}

      {ctrlError && <p className="vd-callcard__error">{ctrlError}</p>}
    </div>
  );
}

function RecordingPlayer({ src }: { src: string }) {
  const { t } = useTranslation();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(0);

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  };

  const cycleSpeed = () => {
    const next = (speedIdx + 1) % SPEEDS.length;
    setSpeedIdx(next);
    if (audioRef.current) audioRef.current.playbackRate = SPEEDS[next] ?? 1;
  };

  return (
    <div className="vd-callcard__player">
      {/* biome-ignore lint/a11y/useMediaCaption: call transcript is shown right alongside the recording player */}
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d)) setDuration(d);
        }}
      />
      <Button
        size="sm"
        variant="default"
        icon={playing ? "pause" : "play"}
        iconOnly
        aria-label={t(playing ? "places.call.pauseRecording" : "places.call.playRecording")}
        onClick={toggle}
      />
      <input
        type="range"
        className="vd-callcard__scrub"
        min={0}
        max={duration || 1}
        step={0.1}
        value={Math.min(current, duration || 1)}
        aria-label={t("places.call.recordingProgress")}
        onChange={(e) => {
          const next = Number(e.target.value);
          if (audioRef.current) audioRef.current.currentTime = next;
          setCurrent(next);
        }}
      />
      <span className="vd-callcard__ptime">
        {formatClock(current)}/{formatClock(duration)}
      </span>
      <Button size="sm" variant="ghost" onClick={cycleSpeed}>
        {SPEEDS[speedIdx] ?? 1}x
      </Button>
    </div>
  );
}
