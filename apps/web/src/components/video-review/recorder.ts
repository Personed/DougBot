import { useVoiceRecorder } from "@talos/ui";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

/**
 * The microphone for one note: tap to start, tap again to stop and send it to be transcribed. The composer's own
 * recorder underneath (`useVoiceRecorder`), so a note shows the same live wave and clock while it records
 * (`RecordingLevel`); Enter also stops and sends it, Esc drops it.
 */
export function useNoteRecorder(
  onTake: (blob: Blob, fileName: string) => void,
  onBlocked: () => void,
  onNotice?: (words: string) => void,
) {
  const { t } = useTranslation();
  const wave = useRef<HTMLCanvasElement | null>(null);
  const take = useRef(onTake);
  take.current = onTake;
  const rec = useVoiceRecorder(
    {
      onTake: (it) => take.current(it.blob, it.contentType.includes("mp4") ? "nota.m4a" : "nota.webm"),
      onNotice: (notice) => {
        if (notice === "blocked" || notice === "noMic") onBlocked();
        else if (notice !== "deleted") onNotice?.(t(`voice.${notice}`));
      },
    },
    wave,
  );
  return {
    /** Recording, or the browser still opening the microphone: the button already stops. */
    recording: rec.phase !== "idle",
    start: () => rec.begin(),
    // Still opening the microphone: nothing to send, and the microphone isn't left on.
    stop: () => (rec.phase === "starting" ? rec.discard(false) : void rec.send()),
    /** For `RecordingLevel`: the wave's canvas and the clock. */
    wave,
    timer: rec.timer,
  };
}

export type NoteRecorder = ReturnType<typeof useNoteRecorder>;
