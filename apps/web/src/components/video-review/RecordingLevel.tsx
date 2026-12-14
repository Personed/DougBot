import { useTranslation } from "react-i18next";
import type { NoteRecorder } from "./recorder";

/**
 * What a note's microphone hears while it records, beside its Stop button: the red dot, the clock and the live wave
 * the composer draws (still bars with prefers-reduced-motion), so it's plain the microphone is on.
 */
export function RecordingLevel({ recorder }: { recorder: NoteRecorder }) {
  const { t } = useTranslation();
  if (!recorder.recording) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: what is being recorded, named as one
    <span className="vr-rec" role="group" aria-label={t("voice.recording")}>
      <span className="vr-rec__dot" aria-hidden="true" />
      <span ref={recorder.timer} className="vr-rec__time">
        0:00
      </span>
      <canvas ref={recorder.wave} className="vr-rec__wave" />
    </span>
  );
}
