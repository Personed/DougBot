import { reviewLinksIn, useApi, useVideoReviews } from "@talos/client";
import { showsAsPost } from "@talos/client/lib/instagram-post";
import { Image } from "expo-image";
import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Button, Icon, Text } from "@/ui";
import { useCardTop } from "../chat/look";
import { useColors, useOrgId } from "../shared/hooks";
import { useSurface } from "../shared/parts";
import { DesignPostCard } from "./DesignPostCard";
import { DESIGN_THUMB_WIDTH, designCoverUrl } from "./design-logic";
import { reviewIdsOf } from "./logic";
import { ownSource, useReviewWords } from "./media";
import { openReview } from "./ReviewsScreen";

/**
 * Under a message that points at a video in review (docs/adr/doug-0007-video-review.md): the link the agent posted
 * with `send_for_review`, or the decision a person sent. One card per video, with its version and where it stands,
 * and "Revisar", which opens the Revisor here in the app.
 */
export function ReviewChatCards({ body, meta }: { body: string; meta: unknown }) {
  const orgId = useOrgId();
  const ids = reviewIdsOf(reviewLinksIn(body), orgId, meta);
  if (ids.length === 0) return null;
  return (
    <>
      {ids.map((id) => (
        <ReviewChatCard key={id} id={id} />
      ))}
    </>
  );
}

function ReviewChatCard({ id }: { id: string }) {
  const w = useReviewWords();
  const c = useColors();
  const surface = useSurface();
  const top = useCardTop(8);
  const orgId = useOrgId();
  const api = useApi();
  // From the list every card shares (read every 30 s), not a poll per card.
  const r = useVideoReviews(orgId).data?.find((x) => x.id === id);
  const coverUri = r ? designCoverUrl(api.videoReviews?.pageUrl, orgId, r, DESIGN_THUMB_WIDTH) : "";
  const [coverFailed, setCoverFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset error state when another cover arrives
  useEffect(() => {
    setCoverFailed(false);
  }, [coverUri]);
  // One source per cover: a new object each render starts the picture's fade over again.
  const coverSource = useMemo(() => (coverUri ? ownSource(coverUri, coverUri) : null), [coverUri]);
  // A review this person may not see (another conversation's), or one gone: no card, the link stays as it is.
  if (!r) return null;
  // A design piece with its slides shows as the Instagram post it becomes (docs/adr/doug-0010-design-review.md).
  if (showsAsPost(r)) return <DesignPostCard review={r} />;
  // The redesign's compact card (a decision's row, `.row2`): the piece small, its title on two lines at most, where it
  // stands and for whom on one, and the one action at the end.
  const facts = [w.status[r.status], r.client, w.version(r.version)].filter(Boolean).join(" · ");
  const design = r.medium === "design";
  const cover =
    coverSource && !coverFailed ? (
      <Image
        source={coverSource}
        cachePolicy="memory-disk"
        recyclingKey={coverUri}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        transition={120}
        onError={() => setCoverFailed(true)}
        accessibilityIgnoresInvertColors
      />
    ) : (
      <Icon name={design ? "image" : "play"} size={20} color={c.muted} />
    );
  return (
    <View style={[styles.card, surface, top]}>
      <Pressable
        onPress={() => openReview(r.id)}
        accessibilityRole="button"
        accessibilityLabel={`${design ? w.design.open : w.openVideo}: ${r.title}`}
        style={[styles.cover, { backgroundColor: c.sunken }]}
      >
        {cover}
      </Pressable>
      <View style={styles.words}>
        <Text variant="body" style={styles.bold} numberOfLines={2}>
          {r.title}
        </Text>
        <Text variant="footnote" tone="muted" numberOfLines={1}>
          {facts}
        </Text>
      </View>
      <Button
        variant={r.status === "in_review" ? "primary" : "secondary"}
        size="sm"
        label={w.open}
        hint={design ? w.design.open : w.openVideo}
        onPress={() => openReview(r.id)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 22 },
  cover: {
    width: 52,
    height: 52,
    borderRadius: 14,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  words: { flex: 1, minWidth: 0, gap: 2 },
  bold: { fontWeight: "600" },
});
