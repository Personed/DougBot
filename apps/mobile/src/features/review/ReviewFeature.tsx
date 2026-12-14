import {
  useApi,
  useDecideVideoReview,
  useVideoReview,
  type VideoReviewNote,
  type VideoReviewSummary,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Pressable, Text as RNText, StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { DB_FONTES } from "@/brand/tokens";
import { Button, Icon, useTheme, useToast } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk } from "@/ui/glass-look";
import { useMeId, useOrgId } from "../shared/hooks";
import { successHaptic } from "../shared/parts";
import { DESIGN_HERO_WIDTH, designCoverUrl, reviewThumbnailKind } from "./design-logic";
import { notePins, noteTime } from "./logic";
import { ownSource, useReviewWords } from "./media";

/** How many of the newest version's notes the tab shows; the rest are on the review's own screen. */
const NOTES_SHOWN = 3;

/**
 * The first piece to see, on the Revisão tab (the redesign's `rev`, docs/adr/doug-0057-redesign-vidro-celular.md): its glass
 * card with the play mark (a design piece shows its first slide), its title, version and who made it; the timeline with
 * a numbered silver pin per note at its moment, lime up to the last one already handled; the newest notes (their
 * moment in a lime tag, who wrote them and whether they were handled); then "Aprovar" (after the same question as the
 * review's own screen) and "Comentar no vídeo", which opens the review where notes are written on the frame.
 */
export const FeaturedReview = memo(function FeaturedReview({
  review: r,
  canDecide,
  onOpen,
}: {
  review: VideoReviewSummary;
  canDecide: boolean;
  onOpen: (id: string) => void;
}) {
  const w = useReviewWords();
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const api = useApi();
  const orgId = useOrgId();
  const toast = useToast();
  const meId = useMeId();
  const loaded = useVideoReview(orgId, r.id);
  const full = loaded.data;
  const decide = useDecideVideoReview(orgId, r.id);
  const notes = (full?.notes ?? []).filter((n) => n.version === r.version);
  const pins = notePins(notes);
  const who = r.agent?.name ?? r.sender?.name ?? "";
  // The mock's `.vid` lines: the title with its version once ("Vista Mar · versão 3"), then who made it and for whom.
  const facts = [who, r.client].filter(Boolean).join(" · ");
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
  const dark = scheme === "dark";
  const thumb = reviewThumbnailKind(r);
  const coverUri = designCoverUrl(api.videoReviews?.pageUrl, orgId, r, DESIGN_HERO_WIDTH);
  const [coverFailed, setCoverFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset error state when another cover arrives
  useEffect(() => {
    setCoverFailed(false);
  }, [coverUri]);
  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={() => onOpen(r.id)}
        accessibilityRole="button"
        accessibilityLabel={t("mobile.vidro.board.review.open", { title: r.title })}
      >
        <GlassCard radius={22} style={styles.video}>
          {/* Dark backing keeps white text readable for videos and while a design slide loads. */}
          <LinearGradient
            pointerEvents="none"
            colors={dark ? ["#3B3F43", "#1C1D1F", "#141516"] : ["#5B5F63", "#2F3236", "#24262A"]}
            start={{ x: 0.1, y: 0 }}
            end={{ x: 0.9, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          {thumb.kind === "design-image" && coverUri && !coverFailed ? (
            <Image
              source={ownSource(coverUri, coverUri)}
              cachePolicy="memory-disk"
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              recyclingKey={coverUri}
              onError={() => setCoverFailed(true)}
            />
          ) : null}
          <LinearGradient
            pointerEvents="none"
            colors={["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0.55)"]}
            locations={[0.45, 1]}
            style={StyleSheet.absoluteFill}
          />
          {thumb.showPlay ? (
            <View style={styles.play}>
              <GlassCard kind="clear" radius={29} style={styles.playFace}>
                {/* The mock's solid white triangle (`.vid .pl:after`), on the dark picture in both themes. */}
                <Svg width={16} height={20} viewBox="0 0 16 20">
                  <Path d="M0 0L16 10L0 20Z" fill="#FFFFFF" />
                </Svg>
              </GlassCard>
            </View>
          ) : null}
          <View style={styles.videoWords}>
            <RNText numberOfLines={2} style={styles.videoTitle}>
              {`${r.title} · ${t("mobile.vidro.board.review.versionNumber", { n: r.version })}`}
            </RNText>
            <RNText numberOfLines={1} style={styles.videoSub}>
              {facts}
            </RNText>
          </View>
        </GlassCard>
      </Pressable>
      {pins.length > 0 ? (
        <View style={styles.scrub} accessibilityElementsHidden importantForAccessibility="no">
          <View
            style={[styles.track, { backgroundColor: dark ? "rgba(255, 255, 255, 0.1)" : "rgba(13, 14, 12, 0.1)" }]}
          />
          <LinearGradient
            colors={["#FBBF24", "#D97706"]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={[styles.progress, { width: `${Math.round(lastHandled(pins) * 100)}%` }]}
          />
          {pins.map((p, i) => (
            <View key={p.id} style={[styles.pin, { left: `${Math.round(p.at * 100)}%` }]}>
              <LinearGradient
                colors={["#FAFAFA", "#71717A"]}
                start={{ x: 0.1, y: 0 }}
                end={{ x: 0.9, y: 1 }}
                style={StyleSheet.absoluteFill}
              />
              <RNText style={styles.pinWord}>{String(i + 1)}</RNText>
            </View>
          ))}
        </View>
      ) : null}
      {/* While the notes load, no card: "no comments" only once they came, and a failure says so. */}
      {full || loaded.isError ? (
        <GlassCard radius={22} style={styles.notes}>
          {!full ? (
            <RNText style={[styles.noteSub, styles.none, { color: ink.ink3 }]}>
              {t("mobile.vidro.board.review.notesFailed")}
            </RNText>
          ) : notes.length === 0 ? (
            <RNText style={[styles.noteSub, styles.none, { color: ink.ink3 }]}>
              {t("mobile.vidro.board.review.noNotes")}
            </RNText>
          ) : (
            notes
              .slice(0, NOTES_SHOWN)
              .map((n, i) => (
                <NoteRow
                  key={n.id}
                  note={n}
                  first={i === 0}
                  whole={t("mobile.vidro.board.review.whole")}
                  fromClient={t("mobile.vidro.board.review.fromClient")}
                  mine={!!meId && n.author?.id === meId}
                  you={t("mobile.vidro.chat.you")}
                />
              ))
          )}
        </GlassCard>
      ) : null}
      <View style={styles.acts}>
        {canDecide && r.status === "in_review" ? (
          <View style={styles.main}>
            <Button variant="primary" label={w.approve} onPress={approve} loading={decide.isPending} wide />
          </View>
        ) : null}
        <Button variant="secondary" label={t("mobile.vidro.board.review.comment")} onPress={() => onOpen(r.id)} />
      </View>
    </View>
  );
});

/** Where the lime runs to: the last note already handled (sent to whoever makes the next version). */
const lastHandled = (pins: readonly { at: number; sent: boolean }[]) =>
  pins.reduce((x, p) => (p.sent ? Math.max(x, p.at) : x), 0);

function NoteRow({
  note,
  first,
  whole,
  fromClient,
  mine,
  you,
}: {
  note: VideoReviewNote;
  first: boolean;
  whole: string;
  fromClient: string;
  /** I wrote it: "Você", as the mock's own comment. */
  mine: boolean;
  you: string;
}) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const dark = scheme === "dark";
  const who = note.fromClient ? fromClient : mine ? you : (note.author?.name ?? "");
  return (
    <View style={[styles.note, first ? null : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: ink.hair }]}>
      <View style={[styles.tc, dark ? styles.tcDark : styles.tcLight]}>
        <RNText style={[styles.tcWord, { color: dark ? "#F59E0B" : "#92400e" }]}>
          {note.atMs === null ? whole : noteTime(note.atMs)}
        </RNText>
      </View>
      <View style={styles.noteWords}>
        <RNText numberOfLines={3} style={[styles.noteBody, { color: ink.ink }]}>
          {note.body}
        </RNText>
        {who ? (
          <View style={styles.noteWho}>
            <RNText numberOfLines={1} style={[styles.noteSub, { color: ink.ink3 }]}>
              {who}
            </RNText>
            {note.sent ? <Icon name="check" size={12} color={ink.ink3} /> : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  // The mockup's `.vid`: 210 tall, 22 round, the play mark in its middle, the words at its foot.
  video: { height: 210, justifyContent: "flex-end" },
  play: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center" },
  playFace: { width: 58, height: 58, alignItems: "center", justifyContent: "center", paddingLeft: 4 },
  videoWords: { padding: 14, gap: 2 },
  videoTitle: { color: "#FFFFFF", fontFamily: DB_FONTES.texto600, fontSize: 15, lineHeight: 20 },
  videoSub: { color: "rgba(255, 255, 255, 0.72)", fontFamily: DB_FONTES.texto400, fontSize: 12.5 },
  // The timeline (`.scrub`): a 4 track, the lime part, the 22 pins on it.
  scrub: { height: 30, marginHorizontal: 13 },
  track: { position: "absolute", left: 0, right: 0, top: 13, height: 4, borderRadius: 2 },
  progress: { position: "absolute", left: 0, top: 13, height: 4, borderRadius: 2 },
  pin: {
    position: "absolute",
    top: 4,
    width: 22,
    height: 22,
    marginLeft: -11,
    borderRadius: 11,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  pinWord: { color: "#0A0A0A", fontFamily: DB_FONTES.texto700, fontSize: 10 },
  notes: { paddingHorizontal: 14, paddingVertical: 4 },
  none: { paddingVertical: 12 },
  note: { flexDirection: "row", gap: 10, paddingVertical: 10 },
  tc: { borderRadius: 7, paddingHorizontal: 7, paddingVertical: 2, alignSelf: "flex-start" },
  tcDark: { backgroundColor: "rgba(217, 119, 6, 0.1)" },
  tcLight: { backgroundColor: "rgba(217, 119, 6, 0.45)", borderWidth: 1, borderColor: "#FFFFFF" },
  tcWord: { fontFamily: DB_FONTES.titulo800, fontSize: 12 },
  noteWords: { flex: 1, minWidth: 0, gap: 2 },
  noteBody: { fontFamily: DB_FONTES.texto400, fontSize: 14.5, lineHeight: 20 },
  noteWho: { flexDirection: "row", alignItems: "center", gap: 4 },
  noteSub: { fontFamily: DB_FONTES.texto400, fontSize: 12 },
  acts: { flexDirection: "row", alignItems: "center", gap: 8 },
  main: { flex: 1 },
});
