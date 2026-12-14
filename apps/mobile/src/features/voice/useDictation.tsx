import { Canvas, Fill, Shader } from "@shopify/react-native-skia";
import { type ArtifactRef, newClientId } from "@talos/client";
import { VOICE_MAX_MS, VOICE_MIN_MS, voiceClock } from "@talos/client/lib/voice";
import { useQueryClient } from "@tanstack/react-query";
import {
  getRecordingPermissionsAsync,
  type RecordingOptions,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from "expo-audio";
import { File } from "expo-file-system";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Alert, AppState, Linking, StyleSheet, View } from "react-native";
import { GestureDetector, useExclusiveGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { caught, showCaught } from "@/lib/caught";
import { haptics, Icon, PressScale, Text, useReducedMotion, useTheme, useToast } from "@/ui";
import { COMPOSER_FIELD } from "@/ui/Composer";
import { GlassFill } from "@/ui/GlassFill";
import { glassBox, glassLook } from "@/ui/glass-look";
import { clamp01W, DICTATION_BRIDGE_SHADER, shockwaveEnvelope, warningShiftRgb } from "@/ui/motion/vidro-lima";
import { getVidroEffect } from "@/ui/motion/vidro-skia";
import { holdDictation, onDictationRequest, takeDictation } from "./dictation-request";
import { LiveWave, RecordingDot, SlideHint } from "./LiveWave";
import { queueVoice } from "./outbox";
import {
  barsOf,
  METER_MS,
  type MicEvent,
  type MicPhase,
  meterLevel,
  micNext,
  micReplay,
  pushLevel,
} from "./player-rules";
import { useVoiceAllowed } from "./useVoiceAllowed";

/** Speech, small: one channel, levels on for the wave. */
const RECORDING: RecordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  sampleRate: 22_050,
  numberOfChannels: 1,
  bitRate: 48_000,
  isMeteringEnabled: true,
};
/** The field's buttons and their inset (`Composer`'s numbers). */
const { button: BUTTON, inset: INSET, gap: GAP, radius: RADIUS } = COMPOSER_FIELD;
/** A press this long on the microphone is a hold (WhatsApp's); shorter, a tap that records hands free. */
const HOLD_MS = 260;
/** How far the finger slides on the held microphone: left to drop the take, up to lock it (as WhatsApp's). */
export const SLIDE_CANCEL = 110;
export const SLIDE_LOCK = 80;
/** The held microphone grows by this much, and stays inside the screen (the field's end is 16 from its edge). */
const GROW = 0.25;
/** The bars a voice message keeps of its loudness (`meta.voice.peaks`). */
const PEAKS = 64;
const BRIDGE_LEFT_PAD = SLIDE_CANCEL + 44;
const BRIDGE_RIGHT_PAD = 64;
const BRIDGE_TOP_PAD = SLIDE_LOCK + 84;
const BRIDGE_BOTTOM_PAD = 64;
const BRIDGE_W = BRIDGE_LEFT_PAD + BUTTON + BRIDGE_RIGHT_PAD;
const BRIDGE_H = BRIDGE_TOP_PAD + BUTTON + BRIDGE_BOTTOM_PAD;
const BRIDGE_REST_X = BRIDGE_LEFT_PAD + BUTTON / 2;
const BRIDGE_REST_Y = BRIDGE_TOP_PAD + BUTTON / 2;
const LOCK_PILL_H = 64;
const LOCK_PILL_GAP = 14;

/** Converts normalized `[r, g, b]` tuple into opaque `rgb(...)` CSS color on UI thread. */
function rgbCss(r: number, g: number, b: number): string {
  "worklet";
  return `rgb(${Math.round(clamp01W(r) * 255)}, ${Math.round(clamp01W(g) * 255)}, ${Math.round(clamp01W(b) * 255)})`;
}

export type DictationPhase = "idle" | "message" | "sending" | "ready";
export type PreparedVoiceSend = { artifacts: ArtifactRef[]; replyTo: string | null } | null;

interface ReadyTake {
  uri: string;
  durationMs: number;
  peaks: number[];
  clientId: string;
  language: string | null;
}

/** What a hold on the microphone means where the finger is now. */
export function holdAt(dx: number, dy: number): "hold" | "cancel" | "lock" {
  "worklet";
  if (-dx >= SLIDE_CANCEL && -dx > -dy) return "cancel";
  if (-dy >= SLIDE_LOCK) return "lock";
  return "hold";
}

const removeFile = (uri: string | null) => {
  if (!uri) return;
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {}
};

/**
 * The microphone of the conversation's field (ADR 0100 and its addendum of 2026-11-24; the recording strip of
 * docs/adr/doug-0057-redesign-vidro-celular.md). It always records a voice message: what goes is the audio, and the
 * agent reads its words, which the server makes out (`voice.transcribe`). Nothing is dictated into the field.
 *
 * - **a tap records hands free**: the take starts locked, and the trash or send (the same button) end it;
 * - **a hold records as WhatsApp's**: let go and it goes; slide left to drop it; slide up to lock it.
 *
 * Either way it goes through `queueVoice`, which keeps it until the server took it. Both draw on the field's own glass:
 * a small red dot, the clock, and the microphone's level as rounded lime bars, moved on the UI thread from the
 * recorder's metering (`METER_MS`). Null where voice is off.
 */
export function useDictation(input: {
  orgId: string;
  channelId: string;
  enabled: boolean;
  /** The agent this conversation is with, if one. */
  agentId?: string | null;
  /** A thread's root, where a voice message goes into the thread. */
  threadId?: string | null;
  /** Who records (the bubble's author until the server's message replaces it). */
  authorId?: string | null;
  /**
   * The microphone at rest wears the green glass of the field's main button: in a conversation it takes the place the
   * live-voice button had, so the green button records a voice message (live voice is the handset in the bar).
   */
  green?: boolean;
  /** Uploads pending files and consumes any active quote right before queueing the voice message. */
  prepareSend?: () => Promise<PreparedVoiceSend>;
  /** Whether files are currently waiting to go with the next message (shows a spinner while uploading). */
  hasAttachments?: boolean;
  /** Called once the recording is queued (e.g. scroll conversation to end). */
  onSent?: () => void;
}): { mic: React.ReactNode; overlay: React.ReactNode | null; active: boolean } | null {
  const {
    orgId,
    channelId,
    enabled,
    agentId = null,
    threadId = null,
    authorId = null,
    green: atRestGreen = false,
    prepareSend,
    hasAttachments = false,
    onSent,
  } = input;
  const { t, i18n } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const qc = useQueryClient();
  const toast = useToast();
  const reduced = useReducedMotion();
  const { allowed } = useVoiceAllowed(orgId, enabled);
  const recorder = useAudioRecorder(RECORDING);
  const [phase, setPhaseState] = useState<DictationPhase>("idle");
  const [mic, setMicState] = useState<MicPhase>("idle");
  const [seconds, setSeconds] = useState(0);
  const phaseRef = useRef<DictationPhase>("idle");
  const micRef = useRef<MicPhase>("idle");
  /** A finished recording kept while pending files upload, or when an upload fails so it can be retried or deleted. */
  const savedTake = useRef<ReadyTake | null>(null);
  const mounted = useRef(true);
  /** Every reading of the take, for the voice message's bars. */
  const all = useRef<number[]>([]);
  /** The live wave's readings, read by each bar on the UI thread. */
  const levels = useSharedValue<number[]>([]);
  const dx = useSharedValue(0);
  const dy = useSharedValue(0);
  const sendPulse = useSharedValue(0);
  const bridgeRipple = useSharedValue(0);
  const bridgeRippleCancel = useSharedValue(0);
  const [rippleUntil, setRippleUntil] = useState(false);
  const rippleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fireBridgeRipple = useCallback(
    (isCancel: boolean) => {
      if (reduced) return;
      if (rippleTimer.current) clearTimeout(rippleTimer.current);
      setRippleUntil(true);
      bridgeRippleCancel.value = isCancel ? 1 : 0;
      bridgeRipple.value = 0.001;
      bridgeRipple.value = withTiming(1, { duration: 420, easing: Easing.out(Easing.cubic) });
      rippleTimer.current = setTimeout(() => {
        rippleTimer.current = null;
        if (mounted.current) setRippleUntil(false);
      }, 440);
    },
    [bridgeRipple, bridgeRippleCancel, reduced],
  );
  useEffect(
    () => () => {
      if (rippleTimer.current) clearTimeout(rippleTimer.current);
      cancelAnimation(bridgeRipple);
    },
    [bridgeRipple],
  );
  const ms = useRef(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  /**
   * The recorder is starting; what the person did meanwhile (`early`: slid up to lock, let go, slid away) is played
   * back in order as soon as it records. A lock dropped here left the take held with no finger on it and nothing
   * that could end it.
   */
  const starting = useRef(false);
  const early = useRef<MicEvent[]>([]);
  const say = (key: string) => toast({ title: t(key), icon: "mic" });
  const latest = useRef({ allowed, say, t, language: i18n.language, prepareSend, hasAttachments, onSent });
  latest.current = { allowed, say, t, language: i18n.language, prepareSend, hasAttachments, onSent };

  const setPhase = useCallback((next: DictationPhase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);
  const setMic = useCallback((next: MicPhase) => {
    micRef.current = next;
    setMicState(next);
  }, []);
  const stopTimer = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);
  const reset = useCallback(() => {
    stopTimer();
    savedTake.current = null;
    all.current = [];
    levels.value = [];
    ms.current = 0;
    early.current = [];
    setSeconds(0);
    setMic("idle");
    setPhase("idle");
    void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);
  }, [levels, setMic, setPhase, stopTimer]);

  /** The recorder stopped; its file, if anything was recorded. */
  const stopRecorder = useCallback(async () => {
    stopTimer();
    try {
      await recorder.stop();
    } catch {}
    return recorder.uri ?? null;
  }, [recorder, stopTimer]);

  const cancel = useCallback(async () => {
    if (starting.current) {
      early.current.push("cancel");
      return;
    }
    if (phaseRef.current === "ready") {
      haptics.light();
      fireBridgeRipple(true);
      removeFile(savedTake.current?.uri ?? null);
      savedTake.current = null;
      reset();
      return;
    }
    if (phaseRef.current !== "message") return;
    haptics.light();
    fireBridgeRipple(true);
    removeFile(await stopRecorder());
    reset();
  }, [fireBridgeRipple, reset, stopRecorder]);

  /** Prepares attachments/quote and queues the recording; keeps the take in `ready` if preparation fails. */
  const deliverTake = useCallback(
    async (take: ReadyTake) => {
      if (phaseRef.current === "sending") return;
      savedTake.current = take;
      if (latest.current.hasAttachments) setPhase("sending");
      const prepared = latest.current.prepareSend
        ? await latest.current.prepareSend().catch((error: unknown) => {
            showCaught("voice.prepare", error);
            return null;
          })
        : { artifacts: [], replyTo: null };
      if (!prepared) {
        if (!mounted.current) {
          removeFile(take.uri);
          savedTake.current = null;
          return;
        }
        savedTake.current = take;
        setMic("locked");
        setPhase("ready");
        return;
      }
      savedTake.current = null;
      haptics.light();
      fireBridgeRipple(false);
      if (!reduced) {
        sendPulse.value = 0.001;
        sendPulse.value = withTiming(1, { duration: 380, easing: Easing.out(Easing.cubic) });
      }
      try {
        queueVoice(
          qc,
          take.uri,
          {
            clientId: take.clientId,
            orgId,
            channelId,
            threadId,
            replyTo: prepared.replyTo,
            authorId: authorId ?? "",
            durationMs: take.durationMs,
            peaks: take.peaks,
            language: take.language,
            ...(prepared.artifacts.length > 0 ? { artifacts: prepared.artifacts } : {}),
          },
          (reason) =>
            toast({ title: latest.current.t(reason === "limit" ? "voice.limit" : "voice.notSent"), icon: "x" }),
        );
        latest.current.onSent?.();
      } catch (error) {
        removeFile(take.uri);
        showCaught("voice.queue", error);
      }
      if (mounted.current) reset();
    },
    [authorId, channelId, fireBridgeRipple, orgId, qc, reduced, reset, sendPulse, setMic, setPhase, threadId, toast],
  );

  /** The voice message goes: kept on the phone and queued until the server takes it. */
  const sendMessage = useCallback(async () => {
    const length = ms.current;
    const uri = await stopRecorder();
    if (!uri || length < VOICE_MIN_MS) {
      removeFile(uri);
      reset();
      latest.current.say("voice.tooShort");
      return;
    }
    const clientId = newClientId();
    const take: ReadyTake = {
      uri,
      durationMs: Math.round(length),
      peaks: barsOf(all.current, clientId, PEAKS),
      clientId,
      language: latest.current.language?.slice(0, 2) ?? null,
    };
    await deliverTake(take);
  }, [deliverTake, reset, stopRecorder]);

  /** A hold's step: the next phase, and what it ends in. */
  const onMic = useCallback(
    (event: MicEvent) => {
      if (starting.current) {
        // Before the recorder started: kept, and played back once it records (`startMessage`).
        early.current.push(event);
        return;
      }
      if (phaseRef.current === "ready") {
        if (event === "drop") {
          haptics.firm();
          void cancel();
        }
        return;
      }
      if (phaseRef.current !== "message") return;
      const next = micNext(micRef.current, event);
      if (next.phase === "locked" && micRef.current !== "locked") haptics.medium();
      // Set first: the release that follows a slide away finds the take already ended, not still held.
      setMic(next.phase);
      if (next.outcome === "send") void sendMessage();
      else if (next.outcome === "drop") {
        haptics.firm();
        void cancel();
      }
    },
    [cancel, sendMessage, setMic],
  );

  const tickNow = useCallback(() => {
    const status = recorder.getStatus();
    // A call or Siri took the microphone: what was said goes.
    if (!status.isRecording && status.durationMillis > 0) {
      onMic("full");
      return;
    }
    ms.current = status.durationMillis;
    const level = meterLevel(status.metering);
    all.current.push(level);
    levels.value = pushLevel(levels.value, level);
    const whole = Math.floor(ms.current / 1000);
    setSeconds((s) => (s === whole ? s : whole));
    if (ms.current >= VOICE_MAX_MS) onMic("full");
  }, [levels, onMic, recorder]);
  const tick = useCallback(() => {
    // On a timer: whatever it throws stops the recording, never the app (`showCaught`).
    try {
      tickNow();
    } catch (error) {
      stopTimer();
      showCaught("dictation.tick", error);
    }
  }, [tickNow, stopTimer]);

  /** Starts the recorder; false when it couldn't (no microphone, or the question was asked now). */
  const begin = useCallback(
    async (asked: boolean) => {
      const { say } = latest.current;
      if (latest.current.allowed === false) {
        haptics.warning();
        say("voice.limit");
        return false;
      }
      const known = await getRecordingPermissionsAsync();
      if (!known.granted) {
        const answer = known.canAskAgain ? await requestRecordingPermissionsAsync() : known;
        if (!answer.granted && !answer.canAskAgain) {
          const { t: tr } = latest.current;
          Alert.alert(tr("voice.micBlocked"), tr("voice.micBlockedHint"), [
            { text: tr("voice.notNow"), style: "cancel" },
            { text: tr("voice.openSettings"), onPress: () => void Linking.openSettings() },
          ]);
        }
        // Asked now: the next touch records. A button outside the app was the touch: it goes on.
        if (!asked || !answer.granted) return false;
      }
      haptics.medium();
      levels.value = [];
      all.current = [];
      setPhase("message");
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, interruptionMode: "doNotMix" });
      await recorder.prepareToRecordAsync();
      recorder.record();
      timer.current = setInterval(tick, METER_MS);
      return true;
    },
    [levels, recorder, setPhase, tick],
  );

  /** A take starts: held (`hold`), or hands free from a tap (`locked`). */
  const startMessage = useCallback(
    async (as: "hold" | "locked", asked = false) => {
      if (phaseRef.current !== "idle" || starting.current) return;
      early.current = [];
      starting.current = true;
      setMic(as);
      try {
        if (!(await begin(asked))) {
          starting.current = false;
          reset();
          return;
        }
      } catch {
        starting.current = false;
        haptics.warning();
        latest.current.say("voice.notSent");
        await stopRecorder();
        reset();
        return;
      }
      starting.current = false;
      // What happened while it started, in order: locked stays locked; let go or slid away, nothing worth keeping.
      const { phase: now, outcome } = micReplay(as, early.current.splice(0));
      if (outcome) {
        removeFile(await stopRecorder());
        reset();
        if (outcome === "send") latest.current.say("mobile.voice.holdToRecord");
        return;
      }
      if (now !== micRef.current) {
        if (now === "locked") haptics.medium();
        setMic(now);
      }
    },
    [begin, reset, setMic, stopRecorder],
  );

  // Opened by "Ditar para o agente": records at once, as a tap on the microphone would.
  useEffect(() => {
    if (!enabled) return;
    const take = () => {
      if (takeDictation(channelId)) void startMessage("locked", true);
    };
    take();
    return onDictationRequest(take);
  }, [enabled, channelId, startMessage]);

  // Recording hands free or held: the button that started it, pressed again, sends it
  // (docs/adr/doug-0155-iphone-action-button-dictation.md), as the conversation's own send would, with its own haptic.
  const sendFromButton = useRef<() => Promise<boolean> | false>(() => false);
  sendFromButton.current = () => {
    if (starting.current || phaseRef.current !== "message" || micRef.current === "idle") return false;
    // A success, not a tap: felt with the phone in a pocket, apart from the light tap of a send on screen.
    haptics.success();
    // Ended whatever holds it (locked, or a finger still on it), as a call taking the microphone does ("full").
    setMic("idle");
    return sendMessage().then(
      () => true,
      () => true,
    );
  };
  useEffect(() => {
    if (phase !== "message") return;
    return holdDictation(channelId, agentId, () => sendFromButton.current());
  }, [phase, channelId, agentId]);

  // Sent to the background: what was said goes, as when the person sends it.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background" && phaseRef.current === "message") onMic("full");
    });
    return () => sub.remove();
  }, [onMic]);
  // Leaving the conversation: a recording nobody finished is kept nowhere.
  useEffect(
    () => () => {
      mounted.current = false;
      stopTimer();
      if (phaseRef.current === "message") {
        void recorder
          .stop()
          .then(() => removeFile(recorder.uri ?? null))
          .catch(() => undefined);
      } else if (phaseRef.current === "ready" && savedTake.current) {
        removeFile(savedTake.current.uri);
        savedTake.current = null;
      }
    },
    [recorder, stopTimer],
  );

  // The microphone's two gestures: a tap (record hands free, or send a locked take) and a hold (record while held).
  const decided = useSharedValue(0);
  // Whatever a press throws stops the recording, never the app (`caught`).
  const tapNow = caught("dictation.press", () => {
    if (phaseRef.current === "sending") return;
    if (phaseRef.current === "ready" && savedTake.current) {
      void deliverTake(savedTake.current);
      return;
    }
    // A tap on a take whose finger is gone sends it, held or locked: a take is never left with no way to end it.
    if (phaseRef.current === "message" && micRef.current !== "idle")
      onMic(micRef.current === "locked" ? "send" : "release");
    else if (phaseRef.current === "idle") void startMessage("locked");
  });
  const holdStart = () => void startMessage("hold");
  const holdEvent = (event: MicEvent) => onMic(event);
  const tap = useTapGesture({
    enabled: phase !== "sending",
    onDeactivate: (e) => {
      "worklet";
      if (!e.canceled) scheduleOnRN(tapNow);
    },
  });
  const hold = usePanGesture({
    enabled: phase === "idle" || phase === "message",
    activateAfterLongPress: HOLD_MS,
    maxPointers: 1,
    onActivate: () => {
      "worklet";
      decided.value = 0;
      dx.value = 0;
      dy.value = 0;
      scheduleOnRN(holdStart);
    },
    onUpdate: (e) => {
      "worklet";
      if (decided.value !== 0) return;
      dx.value = Math.min(0, e.translationX);
      dy.value = Math.min(0, e.translationY);
      const where = holdAt(e.translationX, e.translationY);
      if (where === "cancel") {
        decided.value = 1;
        scheduleOnRN(holdEvent, "cancel");
      } else if (where === "lock") {
        decided.value = 2;
        scheduleOnRN(holdEvent, "lock");
      }
    },
    onDeactivate: () => {
      "worklet";
      decided.value = 0;
      dx.value = withSpring(0);
      dy.value = withSpring(0);
      // Always told: after a lock or a slide away it changes nothing (`micNext`), and a lock still waiting on the
      // recorder needs the release after it, in order.
      scheduleOnRN(holdEvent, "release");
    },
  });
  const gesture = useExclusiveGestures(hold, tap);

  if (!enabled) return null;

  const message = phase === "message";
  const sending = phase === "sending";
  const ready = phase === "ready";
  const active = phase !== "idle";
  const held = message && mic === "hold";
  const locked = message && mic === "locked";
  const green = glassLook(scheme, "green");

  const micNode = (
    <MicKey
      gesture={gesture}
      grown={held}
      recording={message || ready}
      rippling={rippleUntil}
      loading={sending}
      reduced={reduced}
      dx={dx}
      dy={dy}
      levels={levels}
      sendPulse={sendPulse}
      bridgeRipple={bridgeRipple}
      bridgeRippleCancel={bridgeRippleCancel}
      scheme={scheme}
      label={locked || ready ? t("mobile.voice.sendTake") : `${t("voice.record")}. ${t("mobile.voice.holdToRecord")}`}
      fill={held || locked || ready || sending || atRestGreen ? green : null}
      ink={held || locked || ready || sending || atRestGreen ? green.ink : c.ink2}
      icon={locked || ready ? "send" : "mic"}
      lock={held ? <LockPill dy={dy} /> : null}
    />
  );

  const clock = (
    <Text variant="subhead" style={[styles.time, { color: c.ink }]} numberOfLines={1}>
      {voiceClock(seconds * 1000)}
    </Text>
  );
  const overlay = active ? (
    <View
      style={styles.overlay}
      accessibilityLiveRegion="polite"
      accessibilityLabel={t("mobile.voice.recordingMessage")}
    >
      {locked || ready ? (
        <GlassRound
          label={t("mobile.voice.deleteTake")}
          onPress={() => onMic("drop")}
          icon="trash"
          ink={c.danger}
          scheme={scheme}
        />
      ) : null}
      <View style={styles.lead}>
        {message ? <RecordingDot /> : null}
        {clock}
      </View>
      <View style={styles.wave}>
        <LiveWave levels={levels} />
      </View>
      {held ? (
        <SlideHint dx={dx} reach={SLIDE_CANCEL}>
          <Icon name="left" size={14} color={c.muted} />
          <Text variant="footnote" tone="muted" numberOfLines={1}>
            {t("mobile.voice.slideCancel")}
          </Text>
        </SlideHint>
      ) : null}
    </View>
  ) : null;

  return { mic: micNode, overlay, active };
}

/** A round button of clear glass on the field (the trash of a locked message). */
export function GlassRound({
  label,
  onPress,
  icon,
  ink,
  scheme,
}: {
  label: string;
  onPress: () => void;
  icon: "x" | "trash";
  ink: string;
  scheme: "dark" | "light";
}) {
  const look = glassLook(scheme, "clear");
  return (
    <PressScale
      to={0.9}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      style={[styles.button, glassBox(look, BUTTON / 2)]}
    >
      <GlassFill look={look} />
      <View style={styles.center}>
        <Icon name={icon} size={18} color={ink} />
      </View>
    </PressScale>
  );
}

/**
 * The microphone at the field's end, one view from the first touch to the last (the hold's gesture lives on it): the
 * field's quiet mic; held, the green glass grown a quarter (inside the screen) following the finger; locked, send.
 */
function MicKey({
  gesture,
  grown,
  recording = false,
  rippling = false,
  loading = false,
  reduced,
  dx,
  dy,
  levels,
  sendPulse,
  bridgeRipple,
  bridgeRippleCancel,
  scheme,
  label,
  fill,
  ink,
  icon,
  lock,
}: {
  gesture: ReturnType<typeof useExclusiveGestures>;
  grown: boolean;
  recording?: boolean;
  rippling?: boolean;
  loading?: boolean;
  reduced: boolean;
  dx: SharedValue<number>;
  dy: SharedValue<number>;
  levels: SharedValue<number[]>;
  sendPulse: SharedValue<number>;
  bridgeRipple: SharedValue<number>;
  bridgeRippleCancel: SharedValue<number>;
  scheme: "dark" | "light";
  label: string;
  fill: ReturnType<typeof glassLook> | null;
  ink: string;
  icon: "mic" | "send";
  lock: React.ReactNode;
}) {
  const grow = useSharedValue(0);
  const bridgeClock = useSharedValue(0);
  const darkFlag = scheme === "dark" ? 1 : 0;
  const bridgeEffect = getVidroEffect("dictation-bridge", DICTATION_BRIDGE_SHADER);
  const showBridge = (grown || recording || rippling) && !reduced && Boolean(bridgeEffect);
  const isRecording = recording ? 1 : 0;

  useEffect(() => {
    grow.value = reduced ? (grown ? 1 : 0) : withSpring(grown ? 1 : 0, { damping: 18, stiffness: 260 });
  }, [grown, reduced, grow]);

  useFrameCallback((frame) => {
    bridgeClock.value += (frame.timeSincePreviousFrame ?? 16) / 1000;
  }, showBridge);

  const bridgeUniforms = useDerivedValue(() => {
    const all = levels.value;
    const rawVoice = all.length > 0 ? (all[all.length - 1] ?? 0) : 0;
    const voice = clamp01W(rawVoice);
    const pullX = clamp01W(-dx.value / SLIDE_CANCEL);
    const pullY = clamp01W(-dy.value / SLIDE_LOCK);
    const tx = grow.value * (Math.max(dx.value, -SLIDE_CANCEL) - 4);
    const ty = grow.value * Math.max(dy.value, -SLIDE_LOCK);
    const lockShift = Math.max(dy.value * 0.5, -SLIDE_LOCK / 2);
    const lockCy = BRIDGE_TOP_PAD - LOCK_PILL_GAP - LOCK_PILL_H / 2 + lockShift;
    const activeAlpha = Math.max(grow.value, isRecording);
    return {
      uSize: [BRIDGE_W, BRIDGE_H] as [number, number],
      uRestCenter: [BRIDGE_REST_X, BRIDGE_REST_Y] as [number, number],
      uOrbCenter: [BRIDGE_REST_X + tx, BRIDGE_REST_Y + ty] as [number, number],
      uOrbR: (BUTTON / 2) * (1 + GROW * grow.value),
      uLockCenter: [BRIDGE_REST_X, lockCy] as [number, number],
      uLockR: (BUTTON - 4) * 0.5,
      uPullX: pullX,
      uPullY: pullY,
      uVoice: voice,
      uTime: bridgeClock.value,
      uRipple: bridgeRipple.value,
      uRippleCancel: bridgeRippleCancel.value,
      uDark: darkFlag,
      uAlpha: activeAlpha,
    };
  });

  // It follows the finger only while held: when the Skia crystal orb is live, yield background fill so the glossy
  // liquid droplet & sminPoly bridges shine cleanly right behind the icon instead of being occluded by flat paint.
  const style = useAnimatedStyle(() => {
    const pullX = grown ? clamp01W(-dx.value / SLIDE_CANCEL) : 0;
    const tx = grow.value * (Math.max(dx.value, -SLIDE_CANCEL) - 4);
    const ty = grow.value * Math.max(dy.value, -SLIDE_LOCK);
    const tint = grown && pullX > 0.02 ? warningShiftRgb(pullX, darkFlag > 0.5) : null;
    const yieldFill = Boolean(bridgeEffect) && !reduced && (grow.value > 0.05 || isRecording > 0);
    return {
      ...(yieldFill
        ? { backgroundColor: "transparent" }
        : tint
          ? { backgroundColor: rgbCss(tint[0], tint[1], tint[2]) }
          : null),
      transform: [{ translateX: tx }, { translateY: ty }, { scale: 1 + GROW * grow.value }],
    };
  });

  const pulseStyle = useAnimatedStyle(() => {
    const env = shockwaveEnvelope(sendPulse.value);
    return {
      opacity: bridgeEffect ? 0 : env.opacity * 0.72,
      transform: [{ scale: env.scale * 0.7 }],
    };
  });

  return (
    <View style={styles.micWrap}>
      {showBridge && bridgeEffect ? (
        <Canvas pointerEvents="none" style={styles.bridgeCanvas}>
          <Fill>
            <Shader source={bridgeEffect} uniforms={bridgeUniforms} />
          </Fill>
        </Canvas>
      ) : null}
      <Animated.View pointerEvents="none" style={[styles.sendRing, pulseStyle]} />
      {lock}
      <GestureDetector gesture={gesture}>
        <Animated.View
          accessible
          accessibilityRole="button"
          accessibilityLabel={label}
          // The field's green circle as its other main buttons are (`Composer`): one solid fill on a true circle, no
          // per-side rim or clip, which iOS cut at the edges, grown a quarter while held too.
          style={[styles.button, fill ? { backgroundColor: fill.solid } : null, style]}
        >
          <View style={styles.center}>
            {loading ? <ActivityIndicator size="small" color={ink} /> : <Icon name={icon} size={20} color={ink} />}
          </View>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

/** Above the held microphone: the lock and its arrow, in clear frosted glass, rising with upward bounce glow. */
export function LockPill({ dy }: { dy: SharedValue<number> }) {
  const { scheme, colors } = useTheme();
  const look = glassLook(scheme, "clear");
  const restBottomRim = look.rim.borderBottomColor;
  const { t } = useTranslation();
  const style = useAnimatedStyle(() => {
    const pullY = clamp01W(-dy.value / SLIDE_LOCK);
    return {
      transform: [{ translateY: Math.max(dy.value * 0.5, -SLIDE_LOCK / 2) }, { scale: 1 + 0.08 * pullY }],
      opacity: Math.max(0.18, 1 - pullY * 0.82),
      borderBottomColor: pullY > 0.12 ? "#D97706" : restBottomRim,
    };
  });
  return (
    <Animated.View
      style={[
        styles.lock,
        glassBox(look, 18),
        { backgroundColor: scheme === "dark" ? "rgba(28, 30, 29, 0.76)" : "rgba(255, 255, 255, 0.84)" },
        style,
      ]}
      accessibilityLabel={t("mobile.voice.lockHint")}
    >
      <GlassFill look={look} />
      <Icon name="lock" size={16} color={colors.ink2} />
      <Icon name="up" size={14} color={colors.muted} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  button: { width: BUTTON, height: BUTTON, borderRadius: BUTTON / 2, borderCurve: "circular" },
  micWrap: { width: BUTTON, height: BUTTON },
  bridgeCanvas: {
    position: "absolute",
    left: -BRIDGE_LEFT_PAD,
    top: -BRIDGE_TOP_PAD,
    width: BRIDGE_W,
    height: BRIDGE_H,
  },
  sendRing: {
    position: "absolute",
    left: 0,
    top: 0,
    width: BUTTON,
    height: BUTTON,
    borderRadius: BUTTON / 2,
    borderWidth: 2,
    borderColor: "#D97706",
  },
  // Over the field's words and its other buttons, leaving the microphone's place (the field's end) free. No surface of
  // its own: the field hides what is under it and its glass shows through, the same look on each platform.
  overlay: {
    ...StyleSheet.absoluteFill,
    borderRadius: RADIUS,
    flexDirection: "row",
    alignItems: "center",
    gap: GAP + 2,
    paddingVertical: INSET,
    paddingLeft: INSET + 4,
    paddingRight: INSET + BUTTON + GAP + 4,
  },
  lead: { flexDirection: "row", alignItems: "center", gap: 7 },
  wave: { flex: 1, minWidth: 0, height: BUTTON, flexDirection: "row", alignItems: "center" },
  time: { flexShrink: 0, fontVariant: ["tabular-nums"], fontWeight: "600" },
  lock: {
    position: "absolute",
    bottom: BUTTON + 14,
    left: 2,
    width: BUTTON - 4,
    height: 64,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    overflow: "hidden",
  },
});
