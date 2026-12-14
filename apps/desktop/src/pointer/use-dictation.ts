import { useCallback, useEffect, useRef, useState } from "react";
import { useHost } from "../app";
import type { PointerTranscribeInput } from "../host/types";

type Destination = Pick<PointerTranscribeInput, "server" | "orgId" | "agentId" | "channelId">;
type VoiceState = "idle" | "starting" | "recording" | "transcribing";

function stopStream(stream?: MediaStream) {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

function audioData(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export function useDictation(
  target: Destination | null,
  pt: boolean,
  onResult: (text: string, channel: string) => void,
  onError: (message: string | null) => void,
) {
  const host = useHost();
  const [state, setState] = useState<VoiceState>("idle");
  const [seconds, setSeconds] = useState(0);
  const started = useRef(0);
  const attempt = useRef(0);
  const recorder = useRef<MediaRecorder | null>(null);

  const discard = useCallback(() => {
    attempt.current++;
    if (recorder.current) {
      recorder.current.onstop = null;
      stopStream(recorder.current.stream);
      recorder.current = null;
    }
  }, []);
  useEffect(() => discard, [discard]);

  useEffect(() => {
    if (state !== "recording") return;
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started.current) / 1000)), 250);
    return () => clearInterval(timer);
  }, [state]);

  const cancel = () => {
    discard();
    setState("idle");
  };

  const toggle = async () => {
    if (!target) return;
    const current = attempt.current;
    const transcribe = async (blob?: Blob) => {
      if (attempt.current !== current) return;
      setState("transcribing");
      try {
        const audioBase64 = blob ? await audioData(blob) : "AA==";
        if (attempt.current !== current) return;
        const result = await host.pointerTranscribe({
          ...target,
          audioBase64,
          mimeType: blob?.type || "audio/webm",
          durationMs: Math.max(300, Date.now() - started.current),
          language: pt ? "pt" : "en",
        });
        if (attempt.current !== current) return;
        if (result.text.trim()) onResult(result.text.trim(), result.channelId);
        else onError(pt ? "Não ouvi sua voz. Tente ditar de novo." : "I didn’t hear you. Try dictating again.");
      } catch {
        if (attempt.current === current)
          onError(pt ? "Não consegui transcrever. Tente de novo." : "Couldn’t transcribe. Try again.");
      } finally {
        if (attempt.current === current) setState("idle");
      }
    };
    if (state === "recording") {
      setState("transcribing");
      if (host.fake) await transcribe();
      else if (recorder.current?.state === "recording") recorder.current.stop();
      return;
    }
    if (state !== "idle") return;
    onError(null);
    setSeconds(0);
    if (!host.fake) {
      setState("starting");
      let stream: MediaStream | undefined;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (attempt.current !== current) {
          stopStream(stream);
          return;
        }
        const mimeType = ["audio/webm;codecs=opus", "audio/webm"].find((type) => MediaRecorder.isTypeSupported(type));
        const capture = new MediaRecorder(stream, { mimeType });
        recorder.current = capture;
        const chunks: Blob[] = [];
        capture.ondataavailable = (event) => {
          if (event.data.size) chunks.push(event.data);
        };
        capture.onstop = () => {
          stopStream(capture.stream);
          recorder.current = null;
          void transcribe(new Blob(chunks, { type: capture.mimeType || "audio/webm" }));
        };
        capture.start();
      } catch {
        stopStream(stream);
        if (attempt.current !== current) return;
        cancel();
        onError(pt ? "Permita o acesso ao microfone para ditar." : "Allow microphone access to dictate.");
        return;
      }
    }
    started.current = Date.now();
    setState("recording");
  };

  return { state, toggle, cancel, time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` };
}
