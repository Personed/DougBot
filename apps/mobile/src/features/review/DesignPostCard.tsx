import { useApi, useDecideVideoReview, useVideoReviewOnce, type VideoReviewSummary } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import {
  CAPTION_FOLD,
  feedAspect,
  IG_GLYPHS,
  igInitials,
  postActions,
  postProfile,
} from "@talos/client/lib/instagram-post";
import { Image } from "expo-image";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Pressable, Text as RNText, ScrollView, StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { Button, Icon, useToast } from "@/ui";
import { useCardTop } from "../chat/look";
import { useOrgId } from "../shared/hooks";
import { successHaptic } from "../shared/parts";
import { DESIGN_HERO_WIDTH } from "./design-logic";
import { ownSource, useReviewWords } from "./media";
import { openReview } from "./ReviewsScreen";

/*
 * A design piece in a conversation as the Instagram post it becomes (the web's `DesignPost`): the client's profile, the
 * slides to swipe, the caption, then Aprovar and Pedir ajuste, which opens the piece in Revisão. Instagram's own dark
 * look, whatever the app's theme, so the piece reads as it will go out.
 */

const IG = { bg: "#000", ink: "#f5f5f5", muted: "#a8a8a8", line: "rgba(255,255,255,0.08)", dot: "#3897f0" };

const Glyph = ({ d }: { d: string }) => (
  <Svg width={22} height={22} viewBox="0 0 24 24" fill="none" accessible={false}>
    <Path d={d} stroke={IG.ink} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
  </Svg>
);

export function DesignPostCard({ review }: { review: VideoReviewSummary }) {
  const w = useReviewWords();
  const d = w.design;
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const toast = useToast();
  const top = useCardTop(8);
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(1);
  const [aspect, setAspect] = useState(0.8);
  const [more, setMore] = useState(false);
  const count = review.pageCount ?? 0;
  const version = review.coverVersion ?? review.version;
  const { name, handle } = postProfile(review, d.igUser);
  const can = postActions(review);
  const caption = (
    useVideoReviewOnce(orgId, review.id, review.status !== "archived").data?.portal?.caption ?? ""
  ).trim();
  const decide = useDecideVideoReview(orgId, review.id);
  // One source per slide: a new object each render starts the picture's fade over again.
  const sources = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => {
        const uri = api.videoReviews?.pageUrl?.(orgId, review.id, version, i + 1, { w: DESIGN_HERO_WIDTH }) ?? "";
        return uri ? ownSource(uri, uri) : null;
      }),
    [api, orgId, review.id, version, count],
  );
  const approve = () =>
    Alert.alert(w.decideTitle, w.approveConfirm, [
      { text: w.cancel, style: "cancel" },
      {
        text: w.approve,
        onPress: () =>
          decide.mutate(
            { decision: "approve" },
            {
              onSuccess: () => successHaptic(),
              onError: (e: unknown) => toast({ title: errorText(t, e), icon: "x" }),
            },
          ),
      },
    ]);
  const facts = [
    w.status[review.status],
    w.version(review.version),
    review.openNotes > 0 ? w.notesOpen(review.openNotes) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View style={[styles.wrap, top]} accessibilityLabel={d.igPost(name)}>
      <View style={styles.post}>
        <View style={styles.head}>
          <View style={styles.avatar}>
            <RNText style={styles.initials}>{igInitials(name)}</RNText>
          </View>
          <RNText style={styles.handle} numberOfLines={1}>
            {handle}
          </RNText>
          <Icon name="more" size={18} color={IG.ink} />
        </View>
        <View style={[styles.media, { aspectRatio: aspect }]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
          {width > 0 && (
            <ScrollView
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              onMomentumScrollEnd={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / width) + 1)}
            >
              {sources.map((source, i) => (
                <Pressable
                  // biome-ignore lint/suspicious/noArrayIndexKey: a slide is its place in the version, which never changes
                  key={i}
                  onPress={() => openReview(review.id)}
                  accessibilityRole="button"
                  accessibilityLabel={`${d.open}: ${d.slide(i + 1, count)}`}
                  style={{ width, height: "100%" }}
                >
                  {source && (
                    <Image
                      source={source}
                      cachePolicy="memory-disk"
                      recyclingKey={source.uri}
                      style={StyleSheet.absoluteFill}
                      contentFit="cover"
                      transition={120}
                      onLoad={(e) => {
                        if (i === 0) setAspect(feedAspect(e.source.width, e.source.height));
                      }}
                      accessibilityIgnoresInvertColors
                    />
                  )}
                </Pressable>
              ))}
            </ScrollView>
          )}
          {count > 1 && (
            <View style={styles.count} pointerEvents="none">
              <RNText style={styles.countText}>
                {page}/{count}
              </RNText>
            </View>
          )}
        </View>
        <View style={styles.actions} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Glyph d={IG_GLYPHS.heart} />
          <Glyph d={IG_GLYPHS.comment} />
          <Glyph d={IG_GLYPHS.send} />
          <View style={styles.dots}>
            {count > 1 &&
              Array.from({ length: count }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a slide's dot is its place, nothing else
                <View key={i} style={[styles.dot, i + 1 === page && styles.dotOn]} />
              ))}
          </View>
          <Glyph d={IG_GLYPHS.save} />
        </View>
        {caption ? (
          <Pressable onPress={() => setMore(true)} disabled={more || caption.length <= CAPTION_FOLD}>
            <RNText style={styles.caption} numberOfLines={more ? undefined : 2}>
              <RNText style={styles.bold}>{handle}</RNText> {caption}
            </RNText>
            {!more && caption.length > CAPTION_FOLD && <RNText style={styles.more}>{d.igMore}</RNText>}
          </Pressable>
        ) : (
          <View style={styles.end} />
        )}
      </View>
      <View style={styles.acts}>
        {can.approve && (
          <Button variant="primary" size="sm" label={w.approve} loading={decide.isPending} onPress={approve} />
        )}
        <Button
          variant={can.approve ? "secondary" : "primary"}
          size="sm"
          label={can.adjust ? d.adjust : d.open}
          onPress={() => openReview(review.id)}
        />
      </View>
      <RNText style={styles.facts}>{facts}</RNText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8, maxWidth: 380, width: "100%" },
  post: { borderRadius: 16, overflow: "hidden", backgroundColor: IG.bg, borderWidth: 1, borderColor: IG.line },
  head: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  avatar: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#5b3a22",
    borderWidth: 1.5,
    borderColor: "#d92e7f",
  },
  initials: { color: "#fff", fontSize: 11, fontWeight: "800" },
  handle: { flex: 1, color: IG.ink, fontSize: 14, fontWeight: "600" },
  media: { width: "100%", backgroundColor: "#111" },
  count: {
    position: "absolute",
    top: 12,
    right: 12,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: "rgba(0,0,0,0.65)",
  },
  countText: { color: "#fff", fontSize: 12, fontWeight: "700", fontVariant: ["tabular-nums"] },
  actions: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingVertical: 8 },
  dots: { flex: 1, flexDirection: "row", justifyContent: "center", gap: 4, marginRight: 34 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.3)" },
  dotOn: { backgroundColor: IG.dot },
  caption: { color: IG.ink, fontSize: 14, lineHeight: 19, paddingHorizontal: 12 },
  bold: { fontWeight: "600" },
  more: { color: IG.muted, fontSize: 14, paddingHorizontal: 12, paddingBottom: 12 },
  end: { height: 4 },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  facts: { color: "#8a8a8a", fontSize: 13 },
});
