import { voiceClock } from "@talos/client/lib/voice";
import type { AudioSource } from "expo-audio";
import { memo, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { GestureDetector, useExclusiveGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Icon, Text, useTheme } from "@/ui";
import { GlassFill } from "@/ui/GlassFill";
import { glassBox, glassLook } from "@/ui/glass-look";
import { bubbleGlass } from "../chat/bubble-glass";
import { playedLime } from "./LiveWave";
import { nextSpeed } from "./logic";
import { playingId, seekPlayback, setPlaybackSpeed, startPlayback, stopPlayback, subscribePlayback } from "./playback";
import { BAR_GAP, BAR_W, barCount, barsOf, clockSeconds, fractionAt } from "./player-rules";
import { setVoiceSpeed, subscribeVoiceSpeed, voiceSpeed } from "./speed";

/** The wave's height and the round play button's size. */
const WAVE = 26;
const PLAY = 40;
const DOT = 12;
/** The list recycles rows: where each note stopped, and which were heard to the end, live outside them. */
const positions = new Map<string, number>();
const heard = new Set<string>();
/** The last tap on any play button: a slow answer for an earlier one never starts it. */
let asked = 0;

export interface VoicePlayerProps {
  /** The recording's id: what plays, and where it stopped. */
  id: string;
  durationMs: number;
  /** Its loudness, any scale (WhatsApp's 0 to 100, the app's 0 to 1); none: a calm shape of its own. */
  levels: readonly number[] | null | undefined;
  /** Mine: on my own bubble's glass. */
  mine: boolean;
  /** Where it plays from, asked at the tap; `gone` when the server no longer keeps it. */
  load: () => Promise<AudioSource | "gone">;
  /** Draws its own bubble (the app's conversations); off where the message's bubble is drawn around it (WhatsApp). */
  framed?: boolean;
  /** It can't play yet (still on its way) or anymore (`gone`). */
  disabled?: boolean;
  gone?: boolean;
  goneText?: string;
  /** Under the wave at its end: the time and the ticks (WhatsApp). */
  stamp?: ReactNode;
  /** At the right while it isn't playing: the sender's photo (WhatsApp). */
  aside?: ReactNode;
  /** Under it, past the play button: the words it says (the app's conversations). */
  below?: ReactNode;
  /** The lock screen's title while it plays (iOS). */
  title?: string;
  onGone?: () => void;
}

/**
 * The one voice note of the app (docs/adr/doug-0057-redesign-vidro-celular.md; the app's conversations, ADR 0100, and
 * WhatsApp's, docs/adr/doug-0034-whatsapp-files.md): a round glass play button, the recording's loudness as smooth
 * rounded bars with the part played in the brand's lime (its deep green in light) and a dot where it is, the clock
 * under it, and while it plays the speed (1×, 1,5×, 2×). Drag or tap the wave to go anywhere. The played part and the
 * dot move on the UI thread; only the clock's second redraws the row. One plays at a time in the whole app.
 */
export const VoicePlayer = memo(function VoicePlayer({
  id,
  durationMs,
  levels,
  mine,
  load,
  framed = false,
  disabled = false,
  gone = false,
  goneText,
  stamp,
  aside,
  below,
  title,
  onGone,
}: VoicePlayerProps) {
  const { t, i18n } = useTranslation();
  const { scheme, colors } = useTheme();
  const playing = useSyncExternalStore(subscribePlayback, playingId) === id;
  const rate = useSyncExternalStore(subscribeVoiceSpeed, voiceSpeed);
  const progress = useSharedValue(positions.get(id) ?? 0);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState(() => positions.get(id) ?? 0);
  const [broken, setBroken] = useState(false);
  const [done, setDone] = useState(() => heard.has(id));
  const lastSecond = useRef(-1);
  const count = barCount(width);
  const bars = useMemo(() => barsOf(levels, id, count), [levels, id, count]);
  const speedFormat = useMemo(
    () => new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }),
    [i18n.language],
  );

  // A recycled row takes on another note.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the row shows another recording
  useEffect(() => {
    const kept = positions.get(id) ?? 0;
    progress.value = kept;
    setAt(kept);
    setBroken(false);
    setDone(heard.has(id));
  }, [id]);
  // A speed picked on any row, or while this one was still starting, reaches it where it plays.
  useEffect(() => {
    if (playing) setPlaybackSpeed(id, rate);
  }, [playing, rate, id]);

  const report = (fraction: number) => {
    progress.value = fraction;
    positions.set(id, fraction);
    const second = Math.floor((fraction * durationMs) / 1000);
    if (second === lastSecond.current) return;
    lastSecond.current = second;
    setAt(fraction);
  };
  const ended = () => {
    positions.delete(id);
    heard.add(id);
    progress.value = 0;
    setAt(0);
    setDone(true);
  };
  const play = async (from: number) => {
    setBroken(false);
    const mineNow = ++asked;
    const source = await load().catch(() => null);
    // Another note was tapped while this one's address was asked for: the last tap plays.
    if (mineNow !== asked) return;
    if (source === "gone") {
      onGone?.();
      return;
    }
    if (!source) {
      setBroken(true);
      return;
    }
    await startPlayback({
      id,
      source,
      durationMs,
      from,
      speed: voiceSpeed(),
      onProgress: report,
      onEnd: ended,
      onError: () => setBroken(true),
      ...(title ? { title } : {}),
    }).catch(() => setBroken(true));
  };
  const toggle = () => {
    if (playing) stopPlayback();
    else void play(at >= 0.999 ? 0 : at);
  };
  // Going to a spot plays from there, as a tap on WhatsApp's wave does.
  const seek = (to: number) => {
    report(to);
    if (playing) seekPlayback(id, to);
    else void play(to);
  };

  const canPlay = !disabled && !gone;
  const pan = usePanGesture({
    enabled: canPlay,
    activeOffsetX: [-4, 4],
    failOffsetY: [-12, 12],
    onUpdate: (e) => {
      "worklet";
      progress.value = fractionAt(e.x, width);
    },
    onDeactivate: () => {
      "worklet";
      scheduleOnRN(seek, progress.value);
    },
  });
  const tap = useTapGesture({
    enabled: canPlay,
    onDeactivate: (e) => {
      "worklet";
      if (!e.canceled) scheduleOnRN(seek, fractionAt(e.x, width));
    },
  });
  const scrub = useExclusiveGestures(pan, tap);

  const lime = playedLime(scheme);
  const idle = scheme === "dark" ? "rgba(237, 237, 237, 0.32)" : "rgba(13, 14, 12, 0.24)";
  const played = useAnimatedStyle(() => ({ width: progress.value * width }));
  const dot = useAnimatedStyle(() => ({ transform: [{ translateX: progress.value * Math.max(0, width - DOT) }] }));
  const started = playing || at > 0;
  const seconds = clockSeconds(durationMs, at, started);
  const button = glassLook(scheme, "clear");
  const label = `${playing ? t("voice.stop") : t("voice.play")}, ${voiceClock(durationMs)}`;
  const glass = framed ? bubbleGlass(scheme, mine) : null;

  const row = (
    <View style={styles.row}>
      <Pressable
        onPress={toggle}
        disabled={!canPlay}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={({ pressed }) => [
          styles.play,
          glassBox(button, PLAY / 2),
          { opacity: canPlay ? (pressed ? 0.7 : 1) : 0.45 },
        ]}
      >
        <GlassFill look={button} />
        <View style={styles.center}>
          <Icon name={playing ? "pause" : "play"} size={17} color={colors.ink} />
        </View>
      </Pressable>
      <View style={styles.mid}>
        <GestureDetector gesture={scrub}>
          <View
            style={styles.wave}
            onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={label}
            accessibilityValue={{ min: 0, max: 100, now: Math.round(at * 100) }}
            accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
            onAccessibilityAction={(e) =>
              seek(Math.max(0, Math.min(0.999, at + (e.nativeEvent.actionName === "increment" ? 0.1 : -0.1))))
            }
          >
            <Bars bars={bars} color={gone ? colors.line2 : idle} />
            <Animated.View pointerEvents="none" style={[styles.played, played]}>
              <Bars bars={bars} color={lime} width={width} />
            </Animated.View>
            {width > 0 && canPlay ? (
              <Animated.View
                pointerEvents="none"
                style={[styles.dot, { backgroundColor: lime, opacity: done || started ? 1 : 0.85 }, dot]}
              />
            ) : null}
          </View>
        </GestureDetector>
        <View style={styles.foot}>
          <Text variant="caption" tone="muted" style={styles.clock}>
            {gone ? (goneText ?? "") : voiceClock(seconds * 1000)}
          </Text>
          {stamp ?? null}
        </View>
      </View>
      {playing ? (
        <Pressable
          onPress={() => setVoiceSpeed(nextSpeed(rate))}
          accessibilityRole="button"
          accessibilityLabel={t("voice.speed")}
          hitSlop={10}
          style={({ pressed }) => [styles.speed, glassBox(button, 13), pressed ? styles.pressed : null]}
        >
          <GlassFill look={button} />
          <Text variant="caption" style={styles.speedText}>{`${speedFormat.format(rate)}×`}</Text>
        </Pressable>
      ) : (
        (aside ?? null)
      )}
    </View>
  );

  return (
    <View style={framed ? [styles.frameBox, mine ? styles.frameMine : null] : null}>
      <View
        style={
          glass
            ? [
                styles.frame,
                mine ? styles.frameCutMine : styles.frameCutTheirs,
                { backgroundColor: glass.base, ...glass.look.rim, borderWidth: glass.look.rimWidth },
              ]
            : null
        }
      >
        {row}
        {below ? <View style={styles.below}>{below}</View> : null}
      </View>
      {broken ? (
        <Pressable onPress={toggle} accessibilityRole="button" hitSlop={10} style={styles.broken}>
          <Text variant="caption" tone="danger">
            {t("voice.cantPlay")}{" "}
          </Text>
          <Text variant="caption" style={styles.retry}>
            {t("common.retry")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
});

/** The bars of a wave in one color, spread over its width (drawn twice: at rest, and lime under the played part). */
const Bars = memo(function Bars({ bars, color, width }: { bars: number[]; color: string; width?: number }) {
  return (
    <View style={[styles.bars, width ? { width } : null]}>
      {bars.map((h, i) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of bars, by place
          key={i}
          style={[styles.bar, { height: Math.max(BAR_W, Math.round(h * WAVE)), backgroundColor: color }]}
        />
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  frameBox: { maxWidth: 320, alignSelf: "flex-start", gap: 4 },
  frameMine: { alignSelf: "flex-end" },
  frame: {
    width: 290,
    maxWidth: "100%",
    paddingVertical: 10,
    paddingLeft: 10,
    paddingRight: 12,
    borderRadius: 22,
    borderCurve: "continuous",
    overflow: "hidden",
    gap: 6,
  },
  frameCutMine: { borderBottomRightRadius: 8 },
  frameCutTheirs: { borderBottomLeftRadius: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  play: { width: PLAY, height: PLAY, borderRadius: PLAY / 2 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  mid: { flex: 1, minWidth: 0, paddingTop: 6 },
  wave: { height: WAVE + 4, justifyContent: "center" },
  bars: { height: WAVE + 4, flexDirection: "row", alignItems: "center", gap: BAR_GAP, overflow: "hidden" },
  bar: { width: BAR_W, borderRadius: BAR_W / 2 },
  played: { position: "absolute", left: 0, top: 0, bottom: 0, overflow: "hidden" },
  dot: { position: "absolute", left: 0, top: (WAVE + 4 - DOT) / 2, width: DOT, height: DOT, borderRadius: DOT / 2 },
  foot: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 1, minHeight: 16 },
  clock: { fontVariant: ["tabular-nums"] },
  speed: {
    minWidth: 44,
    height: 26,
    paddingHorizontal: 8,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  speedText: { fontVariant: ["tabular-nums"], fontWeight: "700" },
  pressed: { opacity: 0.6 },
  below: { paddingLeft: PLAY + 10 },
  broken: { flexDirection: "row", flexWrap: "wrap", paddingLeft: PLAY + 10 },
  retry: { fontWeight: "600", textDecorationLine: "underline" },
});
