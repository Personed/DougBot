import type { WhatsAppMessage } from "@talos/client";
import { VoicePlayer } from "@talos/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { setVoiceSpeed, useVoiceSpeed } from "@/lib/voice-speed";

/** A voice message WhatsApp gave no bars for: an even line the progress runs along (no invented shape). */
const FLAT = Array.from({ length: 40 }, () => 0.3);

/**
 * A WhatsApp voice message as WhatsApp Web plays it: play and pause, its wave to seek along, the time and the speed, at
 * the kit player's width (ADR 0100's `VoicePlayer`, the same as a voice message in the chat). The wave is WhatsApp's
 * own bars (`wave`, 0 to 100) when it sent them; the length its `seconds`, else read from the file's head before it
 * plays. `onGone`: the file can't be had (the bubble says so instead).
 */
export function WhatsAppVoice({ message, url, onGone }: { message: WhatsAppMessage; url: string; onGone: () => void }) {
  const { t } = useTranslation();
  const speed = useVoiceSpeed();
  const known = message.media?.seconds ? message.media.seconds * 1000 : 0;
  const [read, setRead] = useState(0);
  const gone = useRef(onGone);
  gone.current = onGone;
  // No length from WhatsApp: the file's head says it (only its metadata is fetched).
  useEffect(() => {
    if (known) return;
    const probe = new Audio();
    probe.preload = "metadata";
    const done = () => {
      if (Number.isFinite(probe.duration) && probe.duration > 0) setRead(Math.round(probe.duration * 1000));
    };
    const failed = () => gone.current();
    probe.addEventListener("loadedmetadata", done);
    probe.addEventListener("error", failed);
    probe.src = url;
    return () => {
      probe.removeEventListener("loadedmetadata", done);
      probe.removeEventListener("error", failed);
      probe.removeAttribute("src");
    };
  }, [known, url]);
  const peaks = useMemo(
    () => (message.wave && message.wave.length > 0 ? message.wave.map((v) => Math.max(0, Math.min(1, v / 100))) : FLAT),
    [message.wave],
  );
  return (
    <VoicePlayer
      className="wa-bubble__voice"
      src={url}
      peaks={peaks}
      durationMs={known || read || 1000}
      speed={speed}
      onSpeed={setVoiceSpeed}
      labels={{
        play: t("voice.play"),
        pause: t("voice.pausePlay"),
        seek: t("voice.seek"),
        speed: (s) => t("voice.speedAt", { speed: s }),
        expired: t("voice.expired"),
        showText: t("voice.showText"),
        hideText: t("voice.hideText"),
        cantPlay: t("voice.cantPlay"),
        retry: t("common.retry"),
      }}
    />
  );
}
