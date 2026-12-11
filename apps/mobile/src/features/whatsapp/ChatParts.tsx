import type { WhatsAppQuote } from "@talos/client";
import { Image } from "expo-image";
import { memo, type ReactNode } from "react";
import { Pressable, Text as RNText, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import { Icon } from "@/ui";
import { haptics } from "@/ui/haptics";
import { clockOf, showPhone } from "./logic";
import { useWa, WA_FONT, type WaColors, WaGlyph } from "./look";
import { percentOf, quoteText, SWIPE_REPLY, sizeText, swipeAt } from "./media-rules";
import type { Upload } from "./uploads";
import { useWhatsAppWords } from "./words";

const SPRING = { damping: 20, stiffness: 280, mass: 0.9 };

/**
 * A message's row that replies when dragged to the right, as WhatsApp's: the bubble follows the finger (on the UI
 * thread), the reply arrow fills in past the point, a tick of the phone says it took, and letting go there replies.
 * A vertical move is the list's scroll, never this.
 */
export const SwipeToReply = memo(function SwipeToReply({
  onReply,
  enabled,
  children,
}: {
  onReply: () => void;
  enabled: boolean;
  children: ReactNode;
}) {
  const wa = useWa();
  const x = useSharedValue(0);
  const past = useSharedValue(0);
  const reply = () => onReply();
  const tick = () => haptics.light();
  const pan = usePanGesture({
    enabled,
    activeOffsetX: [-10_000, 14],
    failOffsetY: [-10, 10],
    onUpdate: (e) => {
      "worklet";
      x.value = swipeAt(e.translationX);
      const now = e.translationX >= SWIPE_REPLY ? 1 : 0;
      if (now === 1 && past.value === 0) scheduleOnRN(tick);
      past.value = now;
    },
    onDeactivate: () => {
      "worklet";
      if (past.value === 1) scheduleOnRN(reply);
      past.value = 0;
      x.value = withSpring(0, SPRING);
    },
  });
  const row = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const arrow = useAnimatedStyle(() => ({
    opacity: Math.min(1, x.value / SWIPE_REPLY),
    transform: [{ scale: 0.6 + 0.4 * Math.min(1, x.value / SWIPE_REPLY) }],
  }));
  return (
    <GestureDetector gesture={pan}>
      <View>
        <Animated.View pointerEvents="none" style={[styles.arrow, { backgroundColor: wa.dayFill }, arrow]}>
          <WaGlyph name="reply" size={18} color={wa.soft} weight={1.9} />
        </Animated.View>
        <Animated.View style={row}>{children}</Animated.View>
      </View>
    </GestureDetector>
  );
});

/** Who a quoted message is from, as WhatsApp heads the quote: "You", or the sender. */
export function quoteWho(
  quote: Pick<WhatsAppQuote, "fromMe" | "senderName" | "senderPhone">,
  you: string,
  other: string,
) {
  if (quote.fromMe) return you;
  return quote.senderName || showPhone(quote.senderPhone) || other;
}

/** The message a bubble answers, at its top: a bar, who wrote it, and its words (a tap goes to it). */
export const QuoteBlock = memo(function QuoteBlock({
  quote,
  other,
  onPress,
}: {
  quote: WhatsAppQuote;
  /** The conversation's name: who "they" are in a one-to-one conversation. */
  other: string;
  onPress?: () => void;
}) {
  const wa = useWa();
  const w = useWhatsAppWords();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      style={[styles.quote, { backgroundColor: wa.quoteFill }]}
    >
      <View style={[styles.quoteBar, { backgroundColor: wa.quoteBar }]} />
      <View style={styles.quoteText}>
        <RNText numberOfLines={1} style={[styles.quoteWho, { color: wa.read }]}>
          {quoteWho(quote, w.reply.you, other)}
        </RNText>
        <RNText numberOfLines={2} style={[styles.quoteBody, { color: wa.sub }]}>
          {quoteText(quote, w)}
        </RNText>
      </View>
    </Pressable>
  );
});

/** The reactions under a bubble, as WhatsApp's pill: each emoji once and how many (mine outlined), a tap opens the menu. */
export const ReactionPill = memo(function ReactionPill({
  reactions,
  mine,
  onPress,
}: {
  reactions: { emoji: string; count: number; mine: boolean }[];
  /** On my bubble: the pill hangs at its left. */
  mine: boolean;
  onPress: () => void;
}) {
  const wa = useWa();
  const w = useWhatsAppWords();
  if (reactions.length === 0) return null;
  const total = reactions.reduce((sum, r) => sum + r.count, 0);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${w.menu.reactions}: ${reactions.map((r) => `${r.emoji} ${r.count}`).join(", ")}`}
      hitSlop={6}
      style={[
        styles.pill,
        mine ? styles.pillMine : styles.pillTheirs,
        { backgroundColor: wa.dayFill, borderColor: reactions.some((r) => r.mine) ? wa.read : wa.line },
      ]}
    >
      <RNText style={styles.pillEmoji}>
        {reactions
          .slice(0, 3)
          .map((r) => r.emoji)
          .join("")}
      </RNText>
      {total > 1 ? <RNText style={[styles.pillCount, { color: wa.sub }]}>{total}</RNText> : null}
    </Pressable>
  );
});

/** Above the field while replying: the message being answered, and the × that drops the reply. */
export function ReplyBar({ quote, other, onCancel }: { quote: WhatsAppQuote; other: string; onCancel: () => void }) {
  const wa = useWa();
  const w = useWhatsAppWords();
  return (
    <View style={[styles.replyBar, { backgroundColor: wa.bar, borderColor: wa.stripEdge }]}>
      <View style={[styles.quoteBar, { backgroundColor: wa.quoteBar }]} />
      <View style={styles.quoteText}>
        <RNText numberOfLines={1} style={[styles.quoteWho, { color: wa.read }]}>
          {quoteWho(quote, w.reply.you, other)}
        </RNText>
        <RNText numberOfLines={1} style={[styles.quoteBody, { color: wa.sub }]}>
          {quoteText(quote, w)}
        </RNText>
      </View>
      <Pressable
        onPress={onCancel}
        accessibilityRole="button"
        accessibilityLabel={w.reply.cancel}
        hitSlop={8}
        style={styles.replyClose}
      >
        <WaGlyph name="close" size={18} color={wa.soft} weight={2} />
      </Pressable>
    </View>
  );
}

/** The round button over the list's foot while reading further up: to the latest, with how many came meanwhile. */
export function JumpButton({ count, onPress, bottom }: { count: number; onPress: () => void; bottom: number }) {
  const wa = useWa();
  const w = useWhatsAppWords();
  return (
    <View pointerEvents="box-none" style={[styles.jumpWrap, { bottom }]}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={count > 0 ? `${w.jump.bottom}, ${w.jump.count(count)}` : w.jump.bottom}
        style={({ pressed }) => [
          styles.jump,
          { backgroundColor: wa.bar, borderColor: wa.stripEdge, opacity: pressed ? 0.85 : 1 },
        ]}
      >
        <WaGlyph name="down" size={22} color={wa.soft} weight={2} />
        {count > 0 ? (
          <View style={[styles.jumpCount, { backgroundColor: wa.green }]}>
            <RNText style={[styles.jumpCountText, { color: wa.onGreen }]}>{count > 99 ? "99+" : count}</RNText>
          </View>
        ) : null}
      </Pressable>
    </View>
  );
}

/** A ring that fills as an upload goes, with the × that cancels it in its middle (WhatsApp's). */
function Ring({ share, wa, size = 48 }: { share: number; wa: WaColors; size?: number }) {
  const r = (size - 4) / 2;
  const around = 2 * Math.PI * r;
  const done = percentOf(share) / 100;
  const mid = size / 2;
  return (
    <View style={[styles.ring, { width: size, height: size, borderRadius: mid }]}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={mid} cy={mid} r={r} stroke="rgba(255,255,255,0.28)" strokeWidth={3} fill="none" />
        <Circle
          cx={mid}
          cy={mid}
          r={r}
          stroke={wa.green}
          strokeWidth={3}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={`${around * done} ${around}`}
          transform={`rotate(-90 ${mid} ${mid})`}
        />
      </Svg>
      <WaGlyph name="close" size={18} color="#FFFFFF" weight={2.2} />
    </View>
  );
}

/**
 * A file on its way, at the conversation's bottom as WhatsApp shows one: the photo itself (a video or a file by its
 * kind), how much went, × to cancel; failed, a tap tries again.
 */
export const UploadBubble = memo(function UploadBubble({
  upload,
  onCancel,
  onRetry,
}: {
  upload: Upload;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const wa = useWa();
  const w = useWhatsAppWords();
  const failed = upload.state === "failed";
  const picture = upload.file.kind === "image" && !upload.asDocument;
  const label = failed ? w.upload.failed : w.upload.sending(percentOf(upload.sent));
  return (
    <View style={[styles.uploadRow]}>
      <View style={[styles.uploadBubble, { backgroundColor: wa.bubbleOut, borderColor: wa.bubbleOutEdge }]}>
        {picture ? (
          <View style={styles.uploadPicture}>
            <Image source={{ uri: upload.file.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
            <View style={[StyleSheet.absoluteFill, styles.uploadDim]} />
            <Pressable
              onPress={failed ? onRetry : onCancel}
              accessibilityRole="button"
              accessibilityLabel={failed ? w.upload.retry : `${w.upload.cancel}. ${label}`}
              style={styles.uploadCenter}
            >
              {failed ? <Icon name="replay" size={26} color="#FFFFFF" /> : <Ring share={upload.sent} wa={wa} />}
            </Pressable>
          </View>
        ) : (
          <View style={styles.uploadFile}>
            <Pressable
              onPress={failed ? onRetry : onCancel}
              accessibilityRole="button"
              accessibilityLabel={failed ? w.upload.retry : `${w.upload.cancel}. ${label}`}
              style={[styles.uploadKnob, { backgroundColor: "rgba(0,0,0,0.35)" }]}
            >
              {failed ? (
                <Icon name="replay" size={22} color="#FFFFFF" />
              ) : (
                <Ring share={upload.sent} wa={wa} size={42} />
              )}
            </Pressable>
            <View style={styles.uploadText}>
              <RNText numberOfLines={1} style={[styles.uploadName, { color: wa.ink }]}>
                {upload.voice ? w.kind.audio : upload.file.name}
              </RNText>
              <RNText numberOfLines={1} style={[styles.uploadSub, { color: wa.metaOut }]}>
                {upload.file.seconds
                  ? `${clockOf(upload.file.seconds)} · ${sizeText(upload.file.size)}`
                  : sizeText(upload.file.size)}
              </RNText>
            </View>
          </View>
        )}
        {upload.caption ? <RNText style={[styles.uploadCaption, { color: wa.ink }]}>{upload.caption}</RNText> : null}
        <RNText
          accessibilityLiveRegion="polite"
          style={[styles.uploadState, { color: failed ? wa.danger : wa.metaOut }]}
        >
          {label}
        </RNText>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  arrow: {
    position: "absolute",
    left: 6,
    top: "50%",
    marginTop: -16,
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  quote: { flexDirection: "row", borderRadius: 7, overflow: "hidden", marginBottom: 5, minHeight: 44 },
  quoteBar: { width: 4 },
  quoteText: { flex: 1, minWidth: 0, paddingHorizontal: 8, paddingVertical: 5, justifyContent: "center" },
  quoteWho: { fontFamily: WA_FONT.s, fontSize: 13, lineHeight: 17 },
  quoteBody: { fontFamily: WA_FONT.r, fontSize: 13.5, lineHeight: 18 },
  pill: {
    position: "absolute",
    bottom: -14,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    height: 24,
    paddingHorizontal: 6,
    borderRadius: 12,
    borderWidth: 1,
  },
  pillMine: { right: 10 },
  pillTheirs: { left: 10 },
  pillEmoji: { fontSize: 14 },
  pillCount: { fontFamily: WA_FONT.m, fontSize: 12, fontVariant: ["tabular-nums"] },
  replyBar: {
    flexDirection: "row",
    alignItems: "stretch",
    minHeight: 52,
    borderRadius: 12,
    borderWidth: 1,
    overflow: "hidden",
    marginHorizontal: 2,
  },
  replyClose: { width: 44, alignItems: "center", justifyContent: "center" },
  jumpWrap: { position: "absolute", right: 12 },
  jump: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  jumpCount: {
    position: "absolute",
    top: -8,
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  jumpCountText: { fontFamily: WA_FONT.b, fontSize: 11.5, fontVariant: ["tabular-nums"] },
  ring: { alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.35)" },
  uploadRow: { alignItems: "flex-end", paddingRight: 6, marginTop: 6 },
  uploadBubble: { maxWidth: "80%", minWidth: 220, borderRadius: 9, borderWidth: 1, padding: 4 },
  uploadPicture: { width: 240, height: 240, borderRadius: 6, overflow: "hidden" },
  uploadDim: { backgroundColor: "rgba(0,0,0,0.25)" },
  uploadCenter: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  uploadFile: { flexDirection: "row", alignItems: "center", gap: 10, padding: 6 },
  uploadKnob: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  uploadText: { flex: 1, minWidth: 0, gap: 2 },
  uploadName: { fontFamily: WA_FONT.m, fontSize: 14.5 },
  uploadSub: { fontFamily: WA_FONT.r, fontSize: 12, fontVariant: ["tabular-nums"] },
  uploadCaption: { fontFamily: WA_FONT.r, fontSize: 15.5, lineHeight: 21, paddingHorizontal: 6, paddingTop: 6 },
  uploadState: { fontFamily: WA_FONT.r, fontSize: 11.5, alignSelf: "flex-end", paddingHorizontal: 6, paddingTop: 3 },
});
