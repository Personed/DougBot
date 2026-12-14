import type {
  PortalCardFile,
  PortalCardReviewFile,
  PortalClientColor,
  PortalColumn,
  PortalState,
  PortalStatus,
} from "@talos/client";
import { useApi } from "@talos/client";
import { portalClientInitials } from "@talos/client/lib/portal";
import { Image } from "expo-image";
import { useState } from "react";
import { Pressable, Text as RNText, ScrollView, StyleSheet, View } from "react-native";
import { Chip, Icon, systemText, Text, useTheme, weights } from "@/ui";
import { BUTTON_LABEL, BUTTON_SIZES } from "@/ui/Button";
import { glassLook } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { ownSource } from "../review/media";
import { useColors, useOrgId, useWhen } from "../shared/hooks";
import { Tile } from "../shared/parts";
import { usePersonPhoto } from "../shared/photo";
import { usePortalWords } from "./hooks";
import { CLIENT_COLOR, coverOf, fileKind, inApprovalLook, STATUS_LOOK, stageDot } from "./model";
import type { PortalWords } from "./words";

/** Opens a client's board, one card, or one post at the portal no card stands for. */
export const openClient = (client: string) => router.push(`/portal/client/${encodeURIComponent(client)}`);
export const openCard = (client: string, cardId: string) =>
  router.push(`/portal/card/${encodeURIComponent(cardId)}?client=${encodeURIComponent(client)}`);
export const openPost = (client: string, itemId: string) =>
  router.push(`/portal/post/${encodeURIComponent(itemId)}?client=${encodeURIComponent(client)}`);

/**
 * A client's mark (ADR 9001 §13, §16), as the web draws it: the logo the team gave it, else its initials on its
 * colour, or on a hue of its name when it has none. A logo that fails to load falls back to the initials.
 */
export function ClientMark({
  client,
  logo,
  color,
  size = 40,
}: {
  client: string;
  logo?: string | null | undefined;
  color?: PortalClientColor | null | undefined;
  size?: number;
}) {
  const source = usePersonPhoto(logo ?? null);
  const [failed, setFailed] = useState(false);
  const { scheme } = useTheme();
  const radius = Math.round(size * 0.3);
  if (source && !failed) {
    return (
      <Image
        source={source}
        onError={() => setFailed(true)}
        contentFit="cover"
        style={{ width: size, height: size, borderRadius: radius }}
        accessibilityIgnoresInvertColors
      />
    );
  }
  const paint = color ? CLIENT_COLOR[color] : null;
  // No logo and no color of the team's: neutral glass with its initials (rule 7, only the brand's colors), never a hue.
  const glass = glassLook(scheme, "plate");
  return (
    <View
      style={[
        styles.mark,
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: paint?.bg ?? glass.fill[1],
          ...(paint ? { borderColor: "transparent" } : glass.rim),
        },
      ]}
    >
      <Text variant="footnote" style={[styles.markText, paint ? { color: paint.ink } : null]}>
        {portalClientInitials(client)}
      </Text>
    </View>
  );
}

/** How many a group holds, at the end of its header's line. */
export function HeaderCount({ count }: { count: number }) {
  return (
    <Text variant="footnote" tone="faint" style={styles.count}>
      {String(count)}
    </Text>
  );
}

/** Where a piece of work is (ADR 9001 §8): the stage's word after a dot in its colour. Automatic: nobody types it. */
export function StageChip({ stage }: { stage: PortalColumn }) {
  const w = usePortalWords();
  const { scheme } = useTheme();
  return (
    <Chip
      label={stage === "posted" ? w.status.published : w.columns[stage]}
      leading={<View style={[styles.dot, { backgroundColor: stageDot(stage, scheme === "dark") }]} />}
    />
  );
}

/**
 * The board's stage mark (the redesign's `.sdot`, the Quadro's cards and a card's own screen): the stage's dot in the
 * brand's colors, then a word, the stage's own unless `label` says another (the type, in a column that already names
 * the stage). No tinted pill: the card is the plate.
 */
export function StagePill({ stage, label }: { stage: PortalColumn; label?: string }) {
  const w = usePortalWords();
  const c = useColors();
  const { scheme } = useTheme();
  return (
    <View style={styles.pill}>
      <View style={[styles.pillDot, { backgroundColor: stageDot(stage, scheme === "dark") }]} />
      <Text variant="caption" style={[styles.pillWord, { color: c.ink2 }]}>
        {label ?? (stage === "posted" ? w.status.published : w.columns[stage])}
      </Text>
    </View>
  );
}

/** A count's dot, in the stage it counts (the brand's colors). */
const countDot = (key: "open" | "approval" | "adjusting", dark: boolean) =>
  stageDot(key === "open" ? "doing" : key, dark);

/**
 * A client's counts (`clientCounts`) as small chips: a dot in the stage's color, the number and its words. Only what
 * came back from the client (adjusting) takes the waiting tone.
 */
export function CountChips({
  w,
  counts,
}: {
  w: PortalWords;
  counts: readonly { key: "open" | "approval" | "adjusting"; count: number }[];
}) {
  const c = useColors();
  const { scheme } = useTheme();
  const words = { open: w.open, approval: w.inApproval, adjusting: w.inAdjust };
  return (
    <View style={styles.counts}>
      {counts.map(({ key, count }) => {
        const wait = key === "adjusting";
        return (
          <View key={key} style={[styles.count1, { backgroundColor: wait ? `${c.amber}22` : c.chip }]}>
            <View style={[styles.pillDot, { backgroundColor: countDot(key, scheme === "dark") }]} />
            <Text variant="caption" style={[styles.countWord, { color: wait ? c.amberInk : c.ink2 }]}>
              {words[key](count)}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** Where a post stands at the portal; only an adjustment asked waits on the team. */
export function StatusChip({ status }: { status: PortalStatus }) {
  const w = usePortalWords();
  const look = STATUS_LOOK[status];
  return <Chip icon={look.icon} tone={look.wait ? "wait" : "neutral"} label={w.status[status]} />;
}

/**
 * Yellow status plate shown once a card or post has been uploaded and verified live in the portal waiting for client
 * approval.
 */
export function InPortalApprovalBadge({ size = "sm", wide = false }: { size?: "sm" | "md"; wide?: boolean }) {
  const { scheme } = useTheme();
  const w = usePortalWords();
  const look = inApprovalLook(scheme);
  const s = BUTTON_SIZES[size];
  return (
    <View
      accessibilityRole="text"
      accessibilityLabel={w.inPortalForApproval}
      style={[
        styles.inApproval,
        {
          minHeight: s.height,
          borderRadius: s.radius,
          paddingHorizontal: s.padding,
          backgroundColor: look.solid,
          ...look.rim,
          alignSelf: wide ? "stretch" : "flex-start",
        },
      ]}
    >
      <Icon name="clock" size={s.icon} color={look.ink} />
      <RNText
        {...BUTTON_LABEL}
        style={[systemText(s.text, weights.semibold), styles.inApprovalLabel, { color: look.ink }]}
      >
        {w.inPortalForApproval}
      </RNText>
    </View>
  );
}

/** A row's picture: the card's first picture, a play tile for a video, else the type's tile. */
export function CardCover({ files, size = 40 }: { files: readonly PortalCardFile[]; size?: number }) {
  const api = useApi();
  const orgId = useOrgId();
  const c = useColors();
  const cover = coverOf(files);
  if (cover?.kind === "image") {
    return (
      <Image
        source={ownSource(api.artifacts.fileUrl(orgId, cover.file.id))}
        style={{ width: size, height: Math.round(size * 1.25), borderRadius: 6, backgroundColor: c.sunken }}
        contentFit="cover"
        recyclingKey={cover.file.id}
        accessibilityIgnoresInvertColors
      />
    );
  }
  return <Tile icon={cover?.kind === "video" ? "play" : "image"} size={size} />;
}

/** Room a strip's tile takes: a portrait post (4:5), as feeds show them. */
const STRIP_W = 132;
const STRIP_H = 165;

/**
 * A card's files side by side, pictures as they are and a video as a play tile; a press opens the file full screen
 * (the app's own viewer, which plays videos and zooms pictures).
 */
export function FileStrip({
  files,
  inReview = [],
}: {
  files: readonly PortalCardFile[];
  /**
   * The card's pieces still in the team's Review (ADR 9001, addendum 2026-11-23): first, each with its tag; the approved
   * version joins the files by itself, so one already among them is not repeated.
   */
  inReview?: readonly PortalCardReviewFile[];
}) {
  const api = useApi();
  const orgId = useOrgId();
  const c = useColors();
  const w = usePortalWords();
  const attached = new Set(files.map((f) => f.id));
  const pending = inReview.filter((f) => f.status !== "approved" && !attached.has(f.id));
  const all: (PortalCardFile & { tag?: string })[] = [
    ...pending.map((f) => ({ id: f.id, name: f.name, tag: w.inReview[f.status] })),
    ...files,
  ];
  if (all.length === 0) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
      {all.map((file) => {
        const kind = fileKind(file);
        return (
          <Pressable
            key={file.id}
            onPress={() => router.push(`/file/${file.id}`)}
            accessibilityRole="imagebutton"
            accessibilityLabel={file.tag ? `${file.name}, ${file.tag}` : file.name}
            style={({ pressed }) => [styles.stripTile, { backgroundColor: c.sunken, opacity: pressed ? 0.8 : 1 }]}
          >
            {kind === "image" ? (
              <Image
                source={ownSource(api.artifacts.fileUrl(orgId, file.id))}
                style={styles.stripImage}
                contentFit="cover"
                recyclingKey={file.id}
                accessibilityIgnoresInvertColors
              />
            ) : (
              <View style={styles.stripOther}>
                <Icon name={kind === "video" ? "play" : "file"} size={28} color={c.muted} />
                <Text variant="caption" tone="muted" numberOfLines={2} style={styles.stripName}>
                  {file.name}
                </Text>
              </View>
            )}
            {file.tag && (
              <View style={styles.stripTag} pointerEvents="none">
                <Chip tone="wait" icon="clock" label={file.tag} />
              </View>
            )}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/**
 * While the portal doesn't answer, the server shows its last good read: one quiet line says so, with when, and how
 * many changes still wait to reach it.
 */
export function PortalNotice({ state }: { state: PortalState | undefined }) {
  const w = usePortalWords();
  const when = useWhen();
  if (!state || (!state.stale && state.queued === 0)) return null;
  const lines = [
    state.stale ? (state.readAt ? w.stale(when.short(state.readAt)) : w.staleNoTime) : null,
    state.queued > 0 ? w.queued(state.queued) : null,
  ].filter(Boolean);
  return (
    <Text variant="footnote" tone="muted" style={styles.notice}>
      {lines.join(" ")}
    </Text>
  );
}

const styles = StyleSheet.create({
  // The stage as its dot and word (`.sdot`): where the work is, at a glance.
  pill: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 5, minHeight: 18 },
  pillDot: { width: 7, height: 7, borderRadius: 3.5 },
  pillWord: { fontWeight: "600" },
  counts: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  count1: { flexDirection: "row", alignItems: "center", gap: 6, height: 24, paddingHorizontal: 8, borderRadius: 8 },
  countWord: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  mark: { alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth },
  markText: { fontWeight: "700", letterSpacing: 0.3 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  strip: { gap: 8, paddingHorizontal: 16 },
  stripTile: { width: STRIP_W, height: STRIP_H, borderRadius: 12, overflow: "hidden" },
  stripImage: { width: STRIP_W, height: STRIP_H },
  stripOther: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 10 },
  stripName: { textAlign: "center" },
  stripTag: { position: "absolute", top: 8, left: 8 },
  notice: { paddingHorizontal: 16 },
  count: { paddingTop: 20, paddingBottom: 8, fontVariant: ["tabular-nums"] },
  inApproval: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1,
  },
  inApprovalLabel: { flexShrink: 1, textAlign: "center", paddingVertical: 4 },
});
