import type { ComposerDictation } from "@talos/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { inDesktopApp } from "@/lib/desktop-env";

/** The longest a dictation records before it stops by itself (the server's voice messages take two minutes). */
const DICTATE_MAX_MS = 120_000;

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((e: {
        resultIndex: number;
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
      }) => void)
    | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type RecognitionCtor = new () => Recognition;

/**
 * The browser's own speech recognition (Chrome, Edge, Safari), where it has one. The desktop app's Chromium has the
 * name but not Google's speech service (every start ends in `not-allowed`): there only the workspace's voice dictates.
 */
export function browserRecognition(): RecognitionCtor | null {
  if (typeof window === "undefined" || inDesktopApp()) return null;
  const w = window as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** This browser can record audio to send (MediaRecorder with a microphone). */
function canRecord() {
  return (
    typeof window !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

/**
 * Dictation for the composer's microphone (docs/adr/doug-0055-redesign-vidro.md): what is said becomes text in the box,
 * to read and send. Where the workspace has voice (`server`), the recording goes to its speech engine
 * (`POST …/voice/dictate`, nothing stored or posted); otherwise the browser's own recognition listens, in the page's
 * language. Neither: undefined, and the box shows no microphone for it. `onError` says what went wrong in plain words.
 */
export function useDictation({
  orgId,
  channelId,
  server,
  onText,
  onError,
}: {
  orgId: string;
  channelId: string;
  server: boolean;
  onText: (text: string) => void;
  onError: (message: string) => void;
}): ComposerDictation | undefined {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const [state, setState] = useState<ComposerDictation["state"]>("idle");
  const viaServer = server && canRecord() && typeof api.voice?.dictate === "function";
  const Browser = browserRecognition();
  const latest = useRef({ onText, onError });
  latest.current = { onText, onError };
  /** Stops listening and drops what was heard (another conversation, the box gone). */
  const drop = useRef<(() => void) | null>(null);
  /** Stops listening and keeps what was heard: it goes into the box. */
  const finish = useRef<(() => void) | null>(null);

  // Another conversation, or the box gone: whatever listens stops, and nothing it heard is kept.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the conversation is what ends it
  useEffect(
    () => () => {
      drop.current?.();
      drop.current = null;
      finish.current = null;
      setState("idle");
    },
    [channelId],
  );

  const startServer = useCallback(async () => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      latest.current.onError(t("composer.dictation.blocked"));
      return;
    }
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    const started = performance.now();
    let dropped = false;
    const timer = setTimeout(() => recorder.state !== "inactive" && recorder.stop(), DICTATE_MAX_MS);
    recorder.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
    recorder.onstop = () => {
      clearTimeout(timer);
      drop.current = null;
      finish.current = null;
      for (const track of stream.getTracks()) track.stop();
      if (dropped) return;
      setState("working");
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      const dictate = api.voice.dictate;
      if (!dictate) return setState("idle");
      void dictate(orgId, channelId, {
        blob,
        durationMs: performance.now() - started,
        language: i18n.language.split("-")[0] ?? null,
      })
        .then(({ text }) => {
          if (text.trim()) latest.current.onText(text.trim());
          else latest.current.onError(t("composer.dictation.nothing"));
        })
        .catch(() => latest.current.onError(t("composer.dictation.failed")))
        .finally(() => setState("idle"));
    };
    drop.current = () => {
      dropped = true;
      if (recorder.state !== "inactive") recorder.stop();
    };
    finish.current = () => {
      if (recorder.state !== "inactive") recorder.stop();
    };
    recorder.start();
    setState("listening");
  }, [api, orgId, channelId, i18n.language, t]);

  const startBrowser = useCallback(() => {
    if (!Browser) return;
    const listen = new Browser();
    listen.lang = i18n.language;
    listen.continuous = true;
    listen.interimResults = false;
    const heard: string[] = [];
    let failed = false;
    listen.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        if (result?.isFinal && result[0]) heard.push(result[0].transcript.trim());
      }
    };
    listen.onerror = (e) => {
      failed = true;
      latest.current.onError(
        e.error === "not-allowed" || e.error === "service-not-allowed"
          ? t("composer.dictation.blocked")
          : e.error === "no-speech"
            ? t("composer.dictation.nothing")
            : t("composer.dictation.failed"),
      );
    };
    listen.onend = () => {
      drop.current = null;
      finish.current = null;
      setState("idle");
      const text = heard.filter(Boolean).join(" ");
      if (text) latest.current.onText(text);
      else if (!failed) latest.current.onError(t("composer.dictation.nothing"));
    };
    drop.current = () => {
      listen.onend = null;
      listen.abort();
    };
    // `stop`, not `abort`: the recognition gives what it heard, then ends.
    finish.current = () => listen.stop();
    try {
      listen.start();
      setState("listening");
    } catch {
      latest.current.onError(t("composer.dictation.failed"));
    }
  }, [Browser, i18n.language, t]);

  if (!viaServer && !Browser) return undefined;
  return {
    state,
    onToggle: () => {
      if (state === "working") return;
      if (state === "listening") return finish.current?.();
      if (viaServer) void startServer();
      else startBrowser();
    },
    labels: {
      start: t("composer.dictation.start"),
      stop: t("composer.dictation.stop"),
      working: t("composer.dictation.working"),
    },
  };
}
