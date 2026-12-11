import { type WhatsAppMessage, whatsappFileUrl, whatsappThumbUrl } from "@talos/client";
import { mediaKindOf } from "@talos/client/lib/whatsapp-media-kind";
import { Image } from "expo-image";
import { memo, useMemo, useState } from "react";
import { Pressable, Text as RNText, StyleSheet, View } from "react-native";
import { SPOKEN_ELSEWHERE, spokenActions } from "@/ui/a11y";
import { VideoPlayer } from "../files/VideoPlayer";
import { useOrgId } from "../shared/hooks";
import { clockOf, ownFile } from "./logic";
import { useWa, WA_FONT, WaGlyph } from "./look";
import { boxOf } from "./media-rules";
import { useWhatsAppWords } from "./words";

/** A photo's or a video's width in a bubble, and the album's. */
export const MEDIA_W = 240;
const GAP = 3;
// Inside a 20-round bubble with 3 of room: the corners follow it (concentric).
const RADIUS = 17;

/**
 * A photo in a bubble, its box drawn at its own shape before it loads (WhatsApp tells the size), so the
 * conversation doesn't jump as pictures arrive. A tap opens the viewer.
 */
export const PictureBubble = memo(function PictureBubble({
  message: m,
  accountId,
  onOpen,
  onLongPress,
  onGone,
}: {
  message: WhatsAppMessage;
  accountId: string;
  onOpen: () => void;
  onLongPress: () => void;
  /** WhatsApp no longer has it: the bubble names it instead. */
  onGone: () => void;
}) {
  const orgId = useOrgId();
  const wa = useWa();
  const w = useWhatsAppWords();
  const [ratio, setRatio] = useState<{ width: number; height: number } | null>(m.size ?? null);
  const box = boxOf(ratio, MEDIA_W);
  const source = useMemo(
    () => ownFile((base) => whatsappFileUrl(orgId, accountId, m.id, base)),
    [orgId, accountId, m.id],
  );
  return (
    <Pressable
      onPress={onOpen}
      onLongPress={onLongPress}
      delayLongPress={320}
      accessibilityRole="imagebutton"
      accessibilityLabel={m.body ? `${w.kind.image}: ${m.body}` : w.chat.openPhoto}
    >
      <Image
        source={source}
        recyclingKey={m.id}
        style={[styles.picture, box, { backgroundColor: wa.field }]}
        contentFit="cover"
        transition={120}
        onLoad={(e) => {
          if (!ratio && e.source.width > 0 && e.source.height > 0) {
            setRatio({ width: e.source.width, height: e.source.height });
          }
        }}
        onError={onGone}
      />
    </Pressable>
  );
});

/**
 * A video in a bubble, as WhatsApp's: its first frame at its own shape, its length in the corner and the play key in
 * the middle. Play starts it here, with its bar (the timeline to scrub, the sound, full screen); a tap on the picture
 * opens it full screen among the conversation's photos and videos.
 */
export const VideoBubble = memo(function VideoBubble({
  message: m,
  accountId,
  onOpen,
  onLongPress,
}: {
  message: WhatsAppMessage;
  accountId: string;
  onOpen: () => void;
  onLongPress: () => void;
}) {
  const orgId = useOrgId();
  const wa = useWa();
  const w = useWhatsAppWords();
  const [playing, setPlaying] = useState(false);
  const [broken, setBroken] = useState(false);
  const [noThumb, setNoThumb] = useState(false);
  const box = boxOf(m.size, MEDIA_W, 135, 320);
  const length = m.media?.seconds ? clockOf(m.media.seconds) : "";
  const file = useMemo(
    () => ownFile((base) => whatsappFileUrl(orgId, accountId, m.id, base)),
    [orgId, accountId, m.id],
  );
  const play = () => {
    setBroken(false);
    setPlaying(true);
  };
  if (playing && !broken) {
    return (
      <View style={[styles.picture, { width: MEDIA_W, overflow: "hidden" }]}>
        <VideoPlayer
          source={file}
          name={w.kind.video}
          variant="inline"
          width={MEDIA_W}
          autoPlay
          onOpen={onOpen}
          onFailed={() => setBroken(true)}
        />
      </View>
    );
  }
  return (
    <Pressable
      onPress={onOpen}
      onLongPress={onLongPress}
      delayLongPress={320}
      accessibilityRole="button"
      accessibilityLabel={w.media.open}
      // Its play button is offered as an action, never swallowed by the bubble (`spokenActions`).
      {...spokenActions([
        { name: "play", label: broken ? w.media.cantPlay : w.media.playVideo(length), run: play },
        onLongPress ? { name: "longpress", label: w.menu.open, run: onLongPress } : null,
      ])}
      style={[styles.picture, box, styles.video]}
    >
      {m.thumb && !noThumb ? (
        <Image
          source={ownFile((base) => whatsappThumbUrl(orgId, accountId, m.id, base))}
          recyclingKey={`${m.id}:thumb`}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          onError={() => setNoThumb(true)}
        />
      ) : null}
      <Pressable
        {...SPOKEN_ELSEWHERE}
        onPress={play}
        accessibilityRole="button"
        accessibilityLabel={broken ? w.media.cantPlay : w.media.playVideo(length)}
        hitSlop={12}
        style={styles.play}
      >
        <WaGlyph name="playSolid" size={30} color="#FFFFFF" fill="#FFFFFF" weight={0.6} />
      </Pressable>
      {length ? (
        <View style={styles.length}>
          <WaGlyph name="playBox" size={14} color="#FFFFFF" weight={1.8} />
          <RNText style={styles.lengthText}>{length}</RNText>
        </View>
      ) : null}
      {broken ? (
        <View style={[styles.brokenNote, { backgroundColor: wa.scrim }]}>
          <RNText style={styles.lengthText}>{w.media.cantPlay}</RNText>
        </View>
      ) : null}
    </Pressable>
  );
});

/**
 * Four or more photos and videos sent together, as WhatsApp's album: a 2×2 grid, the last tile saying how many more.
 * A tile opens the viewer on its own picture.
 */
export const AlbumGrid = memo(function AlbumGrid({
  messages,
  accountId,
  onOpen,
  onLongPress,
}: {
  messages: WhatsAppMessage[];
  accountId: string;
  onOpen: (messageId: string) => void;
  onLongPress: (message: WhatsAppMessage) => void;
}) {
  const orgId = useOrgId();
  const wa = useWa();
  const w = useWhatsAppWords();
  const tile = (MEDIA_W - GAP) / 2;
  const shown = messages.slice(0, 4);
  const more = messages.length - shown.length;
  return (
    <View style={[styles.grid, { width: MEDIA_W }]} accessibilityLabel={w.media.album(messages.length)}>
      {shown.map((m, i) => {
        const video = mediaKindOf(m) === "video";
        const source = ownFile((base) =>
          video && m.thumb
            ? whatsappThumbUrl(orgId, accountId, m.id, base)
            : whatsappFileUrl(orgId, accountId, m.id, base),
        );
        const last = i === 3 && more > 0;
        return (
          <Pressable
            key={m.id}
            onPress={() => onOpen(m.id)}
            onLongPress={() => onLongPress(m)}
            delayLongPress={320}
            accessibilityRole="imagebutton"
            accessibilityLabel={last ? `${w.media.more(more)}, ${w.media.open}` : w.kind[video ? "video" : "image"]}
            style={[styles.tile, { width: tile, height: tile, backgroundColor: wa.field }]}
          >
            {!video || m.thumb ? (
              <Image source={source} recyclingKey={m.id} style={StyleSheet.absoluteFill} contentFit="cover" />
            ) : null}
            {video ? (
              <View style={styles.tileCenter}>
                <WaGlyph name="playSolid" size={22} color="#FFFFFF" fill="#FFFFFF" weight={0.6} />
              </View>
            ) : null}
            {last ? (
              <View style={[styles.tileCenter, { backgroundColor: wa.scrim }]}>
                <RNText style={styles.more}>{w.media.more(more)}</RNText>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  picture: { borderRadius: RADIUS },
  video: { backgroundColor: "#141614", overflow: "hidden", alignItems: "center", justifyContent: "center" },
  play: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "rgba(0,0,0,0.5)",
    alignItems: "center",
    justifyContent: "center",
  },
  length: {
    position: "absolute",
    left: 8,
    bottom: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  lengthText: { fontFamily: WA_FONT.m, fontSize: 12, color: "#FFFFFF", fontVariant: ["tabular-nums"] },
  brokenNote: { position: "absolute", top: 8, left: 8, right: 8, padding: 6, borderRadius: 8 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
  tile: { borderRadius: RADIUS, overflow: "hidden" },
  tileCenter: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  more: { fontFamily: WA_FONT.b, fontSize: 24, color: "#FFFFFF" },
});
