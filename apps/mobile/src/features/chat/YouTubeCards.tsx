import { useYouTubeVideo } from "@talos/client";
import {
  type YouTubeLink,
  youtubeLinksIn,
  youtubePictureUrl,
  youtubeTime,
  youtubeWatchUrl,
} from "@talos/client/lib/youtube";
import { Image } from "expo-image";
import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { appHeaders, lastCookie } from "@/lib/auth";
import { openLink } from "@/lib/open-link";
import { serverUrl } from "@/lib/server";
import { Icon, Text } from "@/ui";
import { useColors, useOrgId } from "../shared/hooks";

/**
 * The YouTube videos a message links to, as cards under its words (docs/adr/doug-0150-youtube-cards.md), the web's
 * `YouTubeCards` on the phone: the picture, title and channel from our server, with the session like every picture of
 * ours. A tap opens the video in YouTube's app (or site) at the same second, where the phone plays it best. A video
 * YouTube doesn't show leaves its link as it was.
 */
export const YouTubeCards = memo(function YouTubeCards({ body }: { body: string }) {
  const links = useMemo(() => youtubeLinksIn(body), [body]);
  if (links.length === 0) return null;
  return (
    <View style={styles.list}>
      {links.map((link) => (
        <YouTubeCard key={link.id} link={link} />
      ))}
    </View>
  );
});

/** A card's width at most: a chat video's tile. */
const CARD_MAX = 420;

function YouTubeCard({ link }: { link: YouTubeLink }) {
  const { t } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const video = useYouTubeVideo(orgId, link.id);
  const [noPicture, setNoPicture] = useState(false);
  const source = useMemo(() => {
    const uri = youtubePictureUrl(orgId, link.id, serverUrl());
    return { uri, headers: appHeaders(lastCookie()), cacheKey: uri };
  }, [orgId, link.id]);
  if (video.data === null) return null;
  const title = video.data?.title || t("chat.youtube.video");
  return (
    <Pressable
      onPress={() => openLink(youtubeWatchUrl(link))}
      accessibilityRole="link"
      accessibilityLabel={t("chat.youtube.play", { title })}
      style={[styles.card, { backgroundColor: c.raised, borderColor: c.line }]}
    >
      <View style={styles.stage}>
        {noPicture ? null : (
          <Image
            source={source}
            recyclingKey={source.cacheKey}
            cachePolicy="disk"
            contentFit="cover"
            transition={120}
            style={StyleSheet.absoluteFill}
            accessible={false}
            onError={() => setNoPicture(true)}
          />
        )}
        <View style={styles.center} pointerEvents="none">
          <View style={[styles.play, { backgroundColor: c.raised }]}>
            <Icon name="play" size={24} color={c.ink} />
          </View>
        </View>
        {link.start > 0 ? (
          <View style={styles.from} pointerEvents="none">
            <Text variant="footnote" style={styles.fromText}>
              {youtubeTime(link.start)}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={styles.text}>
        {video.isPending ? (
          <View style={[styles.ghost, { backgroundColor: c.sunken }]} />
        ) : (
          <Text variant="body" tone="ink" style={styles.title}>
            {title}
          </Text>
        )}
        <Text variant="footnote" tone="muted">
          {video.data?.channel ? t("chat.youtube.on", { channel: video.data.channel }) : t("chat.youtube.site")}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  list: { gap: 8, marginTop: 12 },
  card: {
    width: "100%",
    maxWidth: CARD_MAX,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  stage: { width: "100%", aspectRatio: 16 / 9, backgroundColor: "#000" },
  center: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  play: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center" },
  from: {
    position: "absolute",
    right: 8,
    bottom: 8,
    paddingHorizontal: 4,
    borderRadius: 4,
    backgroundColor: "rgba(0,0,0,0.72)",
  },
  fromText: { color: "#fff", fontVariant: ["tabular-nums"] },
  text: { padding: 12, gap: 2 },
  title: { fontWeight: "600" },
  ghost: { height: 16, width: "70%", borderRadius: 4 },
});
