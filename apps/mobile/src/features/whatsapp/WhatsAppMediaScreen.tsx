import { useWhatsAppMessages, type WhatsAppMessage, whatsappFileUrl, whatsappThumbUrl } from "@talos/client";
import { formatClock } from "@talos/client/lib/format";
import { mediaKindOf } from "@talos/client/lib/whatsapp-media-kind";
import { Image } from "expo-image";
import { StatusBar } from "expo-status-bar";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  Text as RNText,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { ScrollView } from "react-native-gesture-handler";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { goBack } from "@/ui/navigation";
import { VideoPlayer } from "../files/VideoPlayer";
import { ZoomableImage } from "../files/ZoomableImage";
import { useDirectory, useOrgId, useWhen } from "../shared/hooks";
import { ownFile, showPhone } from "./logic";
import { WA_FONT, WaGlyph } from "./look";
import { viewerItems, viewerStart } from "./media-rules";
import { useWhatsAppWords } from "./words";

const WHITE = "#FFFFFF";
const DIM = "rgba(255,255,255,0.72)";

/**
 * A conversation's photos and videos full screen, as WhatsApp opens them: black, who sent it and when on top with
 * "3 of 12", swipe sideways between them all, pinch or double tap to zoom a photo, a video playing with its bar
 * (play, the timeline to scrub, time, sound), drag down to close. A tap hides and shows the bar. Only the one on
 * screen and its neighbors load; only the one on screen plays.
 */
export function WhatsAppMediaScreen({
  accountId,
  chatId,
  messageId,
}: {
  accountId: string;
  chatId: string;
  messageId: string;
}) {
  const { t, i18n } = useTranslation();
  const w = useWhatsAppWords();
  const orgId = useOrgId();
  const dir = useDirectory();
  const when = useWhen();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const query = useWhatsAppMessages(orgId, accountId, chatId);
  const items = useMemo(() => viewerItems(query.data?.pages.flatMap((p) => p.messages) ?? []), [query.data]);
  // The item on screen, by id: older pages loading in front of it never move what the person looks at (F42 of the
  // redesign's QA: opened cold, the viewer used to land on the first item).
  const start = viewerStart(items, messageId, {
    loading: query.isLoading,
    hasOlder: Boolean(query.hasNextPage),
    fetchingOlder: query.isFetchingNextPage,
  });
  const [shownId, setShownId] = useState<string | null>(null);
  const wantsOlder = start === "older";
  const fetchOlder = query.fetchNextPage;
  useEffect(() => {
    if (wantsOlder) void fetchOlder();
  }, [wantsOlder, fetchOlder]);
  const opened = typeof start === "object" ? start.at : null;
  const found = shownId ? items.findIndex((m) => m.id === shownId) : -1;
  const index = found >= 0 ? found : (opened ?? 0);
  const [zoomed, setZoomed] = useState(false);
  const [chrome, setChrome] = useState(true);
  const drag = useSharedValue(0);
  const pager = useRef(null);
  const close = () => goBack();
  const current = items[index];
  const title = useMemo(() => {
    const chat = query.data?.pages[0]?.chat;
    if (!current) return "";
    if (current.fromMe) {
      const author = current.sentByAgentId
        ? dir.nameOf({ type: "agent", id: current.sentByAgentId })
        : current.sentByUserId
          ? dir.nameOf({ type: "person", id: current.sentByUserId })
          : "";
      return author || w.you;
    }
    return current.senderName || showPhone(current.senderPhone) || chat?.name || w.unknown;
  }, [current, dir, w, query.data]);
  const sub = current
    ? [
        `${when.day(current.at)} ${formatClock(i18n.language, current.at)}`,
        items.length > 1 ? w.media.place(index + 1, items.length) : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  const onPage = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / width);
    if (i !== index && i >= 0 && i < items.length) setShownId(items[i]?.id ?? null);
  };
  const backdrop = useAnimatedStyle(() => ({ opacity: 1 - Math.min(Math.abs(drag.value) / (height * 0.6), 0.85) }));
  const bar = useAnimatedStyle(() => ({ opacity: (chrome ? 1 : 0) * (1 - Math.min(Math.abs(drag.value) / 80, 1)) }));

  return (
    <View style={styles.screen}>
      <StatusBar style="light" hidden={!chrome} animated />
      <Animated.View style={[StyleSheet.absoluteFill, styles.black, backdrop]} />
      {opened !== null && items.length > 0 ? (
        <ScrollView
          // Opened once the tapped item is known, at its place; and again at the same item if older pages came.
          key={`${items.length}`}
          ref={pager}
          horizontal
          pagingEnabled
          scrollEnabled={!zoomed && items.length > 1}
          showsHorizontalScrollIndicator={false}
          contentOffset={{ x: index * width, y: 0 }}
          onMomentumScrollEnd={onPage}
          style={StyleSheet.absoluteFill}
        >
          {items.map((m, i) => (
            <Page
              key={m.id}
              message={m}
              accountId={accountId}
              width={width}
              height={height}
              drag={drag}
              near={Math.abs(i - index) <= 1}
              here={i === index}
              onZoomChange={setZoomed}
              onTap={() => setChrome((v) => !v)}
              onDismiss={close}
            />
          ))}
        </ScrollView>
      ) : null}
      <Animated.View
        pointerEvents={chrome ? "box-none" : "none"}
        style={[styles.top, { paddingTop: insets.top + 6 }, bar]}
      >
        <Pressable
          onPress={close}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.close")}
          hitSlop={8}
          style={styles.close}
        >
          <WaGlyph name="close" size={22} color={WHITE} weight={2} />
        </Pressable>
        <View style={styles.titles}>
          <RNText numberOfLines={1} style={styles.title}>
            {title}
          </RNText>
          {sub ? (
            <RNText numberOfLines={1} style={styles.sub}>
              {sub}
            </RNText>
          ) : null}
        </View>
      </Animated.View>
      {current?.body && current.kind === "image" && chrome ? (
        <View pointerEvents="none" style={[styles.caption, { paddingBottom: insets.bottom + 16 }]}>
          <RNText numberOfLines={4} style={styles.captionText}>
            {current.body}
          </RNText>
        </View>
      ) : null}
    </View>
  );
}

/** One photo or video of the pager. */
const Page = memo(function Page({
  message: m,
  accountId,
  width,
  height,
  drag,
  near,
  here,
  onZoomChange,
  onTap,
  onDismiss,
}: {
  message: WhatsAppMessage;
  accountId: string;
  width: number;
  height: number;
  drag: SharedValue<number>;
  near: boolean;
  here: boolean;
  onZoomChange: (zoomed: boolean) => void;
  onTap: () => void;
  onDismiss: () => void;
}) {
  const orgId = useOrgId();
  const w = useWhatsAppWords();
  const [broken, setBroken] = useState(false);
  const file = useMemo(
    () => ownFile((base) => whatsappFileUrl(orgId, accountId, m.id, base)),
    [orgId, accountId, m.id],
  );
  const box = { width, height, alignItems: "center" as const, justifyContent: "center" as const };
  if (!near) return <View style={box} />;
  if (mediaKindOf(m) === "video") {
    if (here && !broken) {
      return (
        <View style={box}>
          <VideoPlayer source={file} name={w.kind.video} variant="screen" onFailed={() => setBroken(true)} />
        </View>
      );
    }
    return (
      <View style={box}>
        {m.thumb ? (
          <Image
            source={ownFile((base) => whatsappThumbUrl(orgId, accountId, m.id, base))}
            style={{ width, height: width }}
            contentFit="contain"
          />
        ) : null}
        {broken ? <RNText style={styles.broken}>{w.media.cantPlay}</RNText> : null}
      </View>
    );
  }
  return (
    <View style={box}>
      <ZoomableImage
        uri={file.uri}
        headers={file.headers}
        cacheKey={`whatsapp:${m.id}`}
        width={width}
        height={height}
        drag={drag}
        onZoomChange={onZoomChange}
        onTap={onTap}
        onDismiss={onDismiss}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "transparent" },
  black: { backgroundColor: "#000" },
  top: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 8,
    paddingBottom: 10,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  close: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  titles: { flex: 1, minWidth: 0 },
  title: { fontFamily: WA_FONT.s, fontSize: 16, color: WHITE },
  sub: { fontFamily: WA_FONT.r, fontSize: 12.5, color: DIM },
  caption: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingTop: 12,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  captionText: { fontFamily: WA_FONT.r, fontSize: 15, lineHeight: 21, color: WHITE },
  broken: { fontFamily: WA_FONT.r, fontSize: 14, color: DIM, marginTop: 12 },
});
