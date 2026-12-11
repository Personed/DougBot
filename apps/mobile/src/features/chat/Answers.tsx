import { answerPictureUrl, mapTileUrl, mayHavePicture } from "@talos/client/lib/answers";
import {
  type AnswerCard,
  type AnswerDirective,
  type AnswerSource,
  ratingText,
  reviewsText,
} from "@talos/ui/answer/cards";
import { type Box, PIN_DOT, placedPins } from "@talos/ui/answer/map";
import { Image } from "expo-image";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type ImageStyle,
  type LayoutChangeEvent,
  PanResponder,
  Pressable,
  ScrollView,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { appHeaders, lastCookie } from "@/lib/auth";
import { openLink } from "@/lib/open-link";
import { serverUrl } from "@/lib/server";
import { IconButton, Text, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { usePulse } from "@/ui/Skeleton";
import { useColors, useOrgId } from "../shared/hooks";
import { fitView, type MapView, tilesFor, zoomed } from "./answer-map";

/**
 * Rich answers on the phone (docs/adr/doug-0054-rich-answers.md), the web's `AnswerCards` in native views: where a
 * reply's line says `::card[…]`, `::images[…]` or `::map[…]`, the cards, a row of pictures or a map of the places it
 * found. Pictures and map tiles come from our server, with the session like every picture of ours, never straight
 * from the sites. A card not here yet (the reply still being written) shows its shape until it comes.
 */

/** The cards a reply's lines draw: its message's (`meta.cards`) or its live run's, and the run they came from. */
export interface ReplyAnswers {
  runId: string;
  cards: Record<string, AnswerCard | undefined>;
}

/** A picture narrower than this is a tracker or an icon, never a picture of the place. */
const PICTURE_MIN = 48;
/** A card's picture: the web's phone size. */
const CARD_PIC = 88;
/** The map in a conversation. */
const MAP_H = 240;
/** A picture's cell in the row: 4:3. */
const IMAGE_W = 160;
const IMAGE_H = 120;
/** The tiles' credit, as the tile service asks for it. */
const ATTRIBUTION = "© OpenStreetMap";

const sessionSource = (uri: string) => ({ uri, headers: appHeaders(lastCookie()), cacheKey: uri });

function usePictureSource(runId: string, card: AnswerCard) {
  const orgId = useOrgId();
  return useMemo(
    () => (runId && mayHavePicture(card) ? sessionSource(answerPictureUrl(orgId, runId, card.id, serverUrl())) : null),
    [orgId, runId, card],
  );
}

/** One `::card`, `::map` or `::images` line, with the cards it names. */
export const AnswerBlock = memo(function AnswerBlock({
  directive,
  answers,
}: {
  directive: AnswerDirective;
  answers: ReplyAnswers;
}) {
  const c = useColors();
  const named = directive.refs.map((id) => ({ id, card: answers.cards[id] }));
  if (directive.kind === "map") {
    const places = named.flatMap(({ card }) => (card && card.lat != null && card.lng != null ? [card] : []));
    if (places.length === 0) return named.some((n) => !n.card) ? <Ghost style={styles.mapGhost} /> : null;
    return <AnswerMap places={places} />;
  }
  if (directive.kind === "images") {
    return (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.images}>
        {named.map(({ id, card }) =>
          card ? <ImageCell key={id} card={card} runId={answers.runId} /> : <Ghost key={id} style={styles.imageCell} />,
        )}
      </ScrollView>
    );
  }
  return (
    <View>
      {named.map(({ id, card }, i) => (
        <View key={id} style={i > 0 ? [styles.cardEdge, { borderTopColor: c.line }] : undefined}>
          {card ? <AnswerCardView card={card} runId={answers.runId} /> : <CardGhost />}
        </View>
      ))}
    </View>
  );
});

/** A pulsing shape where something is still on its way. */
function Ghost({ style }: { style: StyleProp<ViewStyle> }) {
  const c = useColors();
  const pulse = usePulse();
  return (
    <Animated.View
      style={[style, { backgroundColor: c.sunken }, pulse]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}

function CardGhost() {
  return (
    <View style={styles.card} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Ghost style={styles.pic} />
      <View style={styles.cardBody}>
        <Ghost style={[styles.ghostLine, styles.ghostLong]} />
        <Ghost style={[styles.ghostLine, styles.ghostShort]} />
      </View>
    </View>
  );
}

/** A picture from the server that steps aside when it has none, failed, or is too small to be one. */
function Picture({
  runId,
  card,
  style,
  onGone,
}: {
  runId: string;
  card: AnswerCard;
  style: StyleProp<ImageStyle>;
  /** Told when it has no picture after all: what holds it goes too. */
  onGone?: () => void;
}) {
  const source = usePictureSource(runId, card);
  const [off, setOff] = useState(false);
  const gone = () => {
    setOff(true);
    onGone?.();
  };
  if (!source || off) return null;
  return (
    <Image
      source={source}
      recyclingKey={source.cacheKey}
      contentFit="cover"
      transition={120}
      style={style}
      accessible={false}
      onError={gone}
      onLoad={(e) => {
        if (e.source.width > 0 && e.source.width < PICTURE_MIN) gone();
      }}
    />
  );
}

/** "★ 4,6 (2.830)". */
function Rating({ card }: { card: AnswerCard }) {
  const { i18n } = useTranslation();
  const c = useColors();
  if (card.rating == null) return null;
  return (
    <View style={styles.rating}>
      <Star size={13} color={c.ink} />
      <Text variant="footnote" tone="ink" style={styles.bold}>
        {ratingText(card.rating, i18n.language)}
      </Text>
      {card.reviews != null ? (
        <Text variant="footnote" tone="muted">
          ({reviewsText(card.reviews, i18n.language)})
        </Text>
      ) : null}
    </View>
  );
}

function AnswerCardView({ card, runId }: { card: AnswerCard; runId: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const sub = card.kind === "place" ? card.address : card.site;
  const facts = card.kind === "place" && (card.rating != null || Boolean(card.price) || card.open != null);
  const url = card.url;
  return (
    <View style={styles.card}>
      <Picture runId={runId} card={card} style={[styles.pic, { backgroundColor: c.sunken }]} />
      <View style={styles.cardBody}>
        {url ? (
          <Text
            variant="body"
            tone="ink"
            style={[styles.bold, styles.link]}
            accessibilityRole="link"
            onPress={() => openLink(url)}
            suppressHighlighting={false}
          >
            {card.title}
          </Text>
        ) : (
          <Text variant="body" tone="ink" style={styles.bold}>
            {card.title}
          </Text>
        )}
        {sub ? (
          <Text variant="footnote" tone="muted">
            {sub}
          </Text>
        ) : null}
        {facts ? (
          <View style={styles.facts}>
            <Rating card={card} />
            {card.price ? (
              <Text variant="footnote" style={[styles.bold, { color: c.success }]}>
                {card.price}
              </Text>
            ) : null}
            {card.open != null ? (
              <Text variant="footnote" tone="muted">
                {card.open ? t("channel.answers.openNow") : t("channel.answers.closedNow")}
              </Text>
            ) : null}
          </View>
        ) : null}
        {card.kind === "page" && card.text ? (
          <Text variant="footnote" tone="ink2" numberOfLines={2}>
            {card.text}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function ImageCell({ card, runId }: { card: AnswerCard; runId: string }) {
  const c = useColors();
  const url = card.url;
  // A picture that doesn't load leaves no empty plate in the row.
  const [gone, setGone] = useState(false);
  if (gone) return null;
  const picture = <Picture runId={runId} card={card} style={styles.fill} onGone={() => setGone(true)} />;
  const cell = [styles.imageCell, { backgroundColor: c.sunken }];
  if (!url) return <View style={cell}>{picture}</View>;
  return (
    <Pressable
      onPress={() => openLink(url)}
      accessibilityRole="link"
      accessibilityLabel={card.credit ?? card.title}
      style={({ pressed }) => [cell, pressed && styles.pressed]}
    >
      {picture}
    </Pressable>
  );
}

// ——— "Fontes" ———

/** "Fontes" under a reply: the sites it drew on, first letters in a row, the list when opened. */
export function AnswerSources({ sources }: { sources: AnswerSource[] }) {
  const { t } = useTranslation();
  const c = useColors();
  const [open, setOpen] = useState(false);
  if (sources.length === 0) return null;
  return (
    <View style={styles.sources}>
      <Pressable
        onPress={() => setOpen((o) => !o)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={HIT}
        style={({ pressed }) => [styles.sourcesPill, { borderColor: c.line }, pressed && styles.pressed]}
      >
        <View style={styles.marks} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {sources.slice(0, 3).map((s, i) => (
            <View
              key={s.site}
              style={[
                styles.mark,
                { backgroundColor: c.sunken, borderColor: c.bg },
                i > 0 ? styles.markOver : undefined,
              ]}
            >
              <Text variant="caption" tone="ink2" style={styles.bold}>
                {s.site.slice(0, 1).toUpperCase()}
              </Text>
            </View>
          ))}
        </View>
        <Text variant="footnote" tone="muted" style={styles.medium}>
          {t("channel.answers.sources")}
        </Text>
      </Pressable>
      {open ? (
        <View style={styles.sourceList}>
          {sources.map((s) => (
            <Pressable
              key={s.url}
              onPress={() => openLink(s.url)}
              accessibilityRole="link"
              style={({ pressed }) => [styles.sourceRow, pressed && styles.pressed]}
            >
              <Text variant="footnote" tone="ink" style={styles.link} numberOfLines={2}>
                {s.title || s.site}
              </Text>
              <Text variant="caption" tone="muted" numberOfLines={1}>
                {s.site}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** A footnote's line grown up and down to a finger's 44. */
const HIT = { top: 6, bottom: 6 };

// ——— The map ———

/** The places of the map the person expanded, for its screen (`/answer-map`): handed over as the chart's are. */
let expanded: { places: AnswerCard[] } | null = null;

function AnswerMap({ places }: { places: AnswerCard[] }) {
  const { t } = useTranslation();
  const c = useColors();
  return (
    <View style={[styles.map, { borderColor: c.line, backgroundColor: c.sunken }]}>
      <MapArea places={places} />
      <View style={styles.expand}>
        <IconButton
          icon="expand"
          plate
          small
          label={t("channel.answers.expandMap")}
          onPress={() => {
            expanded = { places };
            router.push("/answer-map");
          }}
        />
      </View>
    </View>
  );
}

/**
 * The tiles and the pins, in whatever box holds them. `interactive`: the expanded map, moved by a finger and zoomed by
 * its buttons; in a conversation it stays still (a finger there scrolls the conversation).
 */
/** Where the map's own controls sit (expand, zoom, the credit), with room around them: no pin goes under one. */
function mapControls(size: { w: number; h: number }, interactive: boolean): Box[] {
  return [
    interactive
      ? { l: size.w - 52, r: size.w, t: size.h - 128, b: size.h }
      : { l: size.w - 52, r: size.w, t: 0, b: 52 },
    { l: 0, r: 120, t: size.h - 22, b: size.h },
  ];
}

export function MapArea({ places, interactive = false }: { places: AnswerCard[]; interactive?: boolean }) {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const orgId = useOrgId();
  const [size, setSize] = useState({ w: 0, h: 0 });
  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width !== size.w || height !== size.h) setSize({ w: width, h: height });
  };
  const points = useMemo(() => places.map((p) => ({ card: p, lat: p.lat as number, lng: p.lng as number })), [places]);
  const fit = useMemo(() => (size.w > 0 ? fitView(points, size.w, size.h) : null), [points, size.w, size.h]);
  const [moved, setMoved] = useState<MapView | null>(null);
  const view = moved ?? fit;
  const [chosen, setChosen] = useState<string | null>(null);
  // The view at the finger's touch, kept outside React so a drag reads it at every move.
  const viewRef = useRef(view);
  viewRef.current = view;
  const start = useRef<MapView | null>(null);
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => interactive && Math.abs(g.dx) + Math.abs(g.dy) > 4,
        onPanResponderGrant: () => {
          start.current = viewRef.current;
        },
        onPanResponderMove: (_, g) => {
          const from = start.current;
          if (from) setMoved({ zoom: from.zoom, cx: from.cx - g.dx, cy: from.cy - g.dy });
        },
        onPanResponderRelease: () => {
          start.current = null;
        },
        onPanResponderTerminate: () => {
          start.current = null;
        },
      }),
    [interactive],
  );
  const tiles = view ? tilesFor(view, size.w, size.h) : [];
  return (
    <View style={styles.area} onLayout={onLayout} {...(interactive ? pan.panHandlers : {})}>
      {tiles.map((tile) => (
        <Image
          key={tile.key}
          source={sessionSource(mapTileUrl(orgId, tile.z, tile.x, tile.y, serverUrl()))}
          style={[styles.tile, { left: tile.left, top: tile.top }]}
          transition={100}
          accessible={false}
        />
      ))}
      {/* The tile service has one light look: in dark mode a veil of the ground dims it under the pins. */}
      {scheme === "dark" && tiles.length > 0 ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: c.bg, opacity: 0.45 }]} />
      ) : null}
      {view
        ? placedPins(points, view, size, chosen, mapControls(size, interactive)).map(({ p, x, y, shape, named }) => {
            const at = { x, y };
            const on = chosen === p.card.id;
            // Where pills would cover each other: a dot on the place, its pill on a tap.
            if (shape === "dot")
              return (
                <Pressable
                  key={p.card.id}
                  onPress={() => setChosen(p.card.id)}
                  accessibilityRole="button"
                  accessibilityLabel={p.card.title}
                  hitSlop={16}
                  style={[
                    styles.crowded,
                    { left: at.x - PIN_DOT / 2, top: at.y - PIN_DOT / 2, backgroundColor: c.ink, borderColor: c.bg },
                  ]}
                />
              );
            return (
              <Pressable
                key={p.card.id}
                onPress={() => setChosen(on ? null : p.card.id)}
                accessibilityRole="button"
                accessibilityLabel={p.card.title}
                accessibilityState={{ selected: on }}
                style={[styles.pin, { left: at.x - PIN_W / 2, top: at.y - PIN_H }, on && styles.pinOn]}
              >
                <View style={[styles.bubble, { backgroundColor: on ? c.ink : c.bg, borderColor: c.line }]}>
                  {p.card.rating != null ? (
                    <>
                      <Star size={12} color={on ? c.bg : c.ink} />
                      <Text
                        variant="caption"
                        style={[styles.bold, { color: on ? c.bg : c.ink }]}
                        maxFontSizeMultiplier={1.3}
                      >
                        {ratingText(p.card.rating, i18n.language)}
                      </Text>
                    </>
                  ) : (
                    <View style={[styles.dot, { backgroundColor: on ? c.bg : c.ink }]} />
                  )}
                </View>
                {/* Two places side by side would print one name over the other: the best rated keeps it. */}
                {named ? (
                  <Text
                    variant="caption"
                    tone="ink"
                    numberOfLines={2}
                    style={[styles.pinName, styles.bold, { textShadowColor: c.bg }]}
                    maxFontSizeMultiplier={1.3}
                  >
                    {p.card.title}
                  </Text>
                ) : null}
              </Pressable>
            );
          })
        : null}
      {interactive ? (
        <View style={styles.zoom}>
          <IconButton
            icon="plus"
            plate
            small
            label={t("channel.answers.zoomIn")}
            onPress={() => view && setMoved(zoomed(view, 1))}
          />
          <IconButton
            icon="plus"
            mark={<Minus color={c.ink2} />}
            plate
            small
            label={t("channel.answers.zoomOut")}
            onPress={() => view && setMoved(zoomed(view, -1))}
          />
        </View>
      ) : null}
      <Text
        variant="caption"
        tone="muted"
        style={[styles.credit, { textShadowColor: c.bg }]}
        maxFontSizeMultiplier={1.2}
      >
        {ATTRIBUTION}
      </Text>
    </View>
  );
}

/**
 * The expanded map (`/answer-map`, full screen): the same places, moved with a finger and zoomed with its buttons. With
 * nothing handed over (the app reopened on this screen) it goes back at once.
 */
export function AnswerMapScreen() {
  const { t } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  // Read once: the map the person opened stays this screen's even if another is expanded under it.
  const [map] = useState(expanded);
  useEffect(() => {
    if (!map) router.back();
  }, [map]);
  return (
    <View style={[styles.screen, { backgroundColor: c.bg, paddingTop: insets.top + 8 }]}>
      <View style={styles.screenTop}>
        <Text variant="title" style={styles.screenTitle} numberOfLines={1}>
          {t("channel.answers.mapTitle")}
        </Text>
        <IconButton icon="x" plate label={t("mobile.common.close")} onPress={() => router.back()} />
      </View>
      {map ? (
        <View
          style={[
            styles.screenMap,
            { borderColor: c.line, backgroundColor: c.sunken, marginBottom: insets.bottom + 16 },
          ]}
        >
          <MapArea places={map.places} interactive />
        </View>
      ) : null}
    </View>
  );
}

/** A pin's box, for centering it on its place: the bubble on the point, its name under. */
const PIN_W = 140;
const PIN_H = 28;

function Star({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      <Path d="m12 3.8 2.45 5.1 5.55.75-4.05 3.85 1 5.5L12 16.3 7.05 19l1-5.5L4 9.65l5.55-.75Z" fill={color} />
    </Svg>
  );
}

function Minus({ color }: { color: string }) {
  return (
    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Path d="M5 12h14" stroke={color} strokeWidth={1.7} strokeLinecap="round" />
    </Svg>
  );
}

const styles = StyleSheet.create({
  bold: { fontWeight: "700" },
  medium: { fontWeight: "600" },
  link: { textDecorationLine: "underline" },
  pressed: { opacity: 0.6 },
  fill: { width: "100%", height: "100%" },
  // The cards: picture left, words right, a hairline between two.
  card: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 12 },
  cardEdge: { borderTopWidth: StyleSheet.hairlineWidth },
  pic: { width: CARD_PIC, height: CARD_PIC, borderRadius: 12 },
  cardBody: { flex: 1, minWidth: 0, gap: 4 },
  facts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4 },
  rating: { flexDirection: "row", alignItems: "center", gap: 4 },
  ghostLine: { height: 14, borderRadius: 4 },
  ghostLong: { width: "70%" },
  ghostShort: { width: "45%" },
  // The pictures: a row that scrolls sideways.
  images: { gap: 8, paddingVertical: 4 },
  imageCell: { width: IMAGE_W, height: IMAGE_H, borderRadius: 12, overflow: "hidden" },
  // The map.
  map: {
    height: MAP_H,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  mapGhost: { height: MAP_H, borderRadius: 12 },
  area: { flex: 1, overflow: "hidden" },
  tile: { position: "absolute", width: 256, height: 256 },
  expand: { position: "absolute", top: 8, right: 8 },
  zoom: { position: "absolute", right: 8, bottom: 32, gap: 8 },
  pin: { position: "absolute", width: PIN_W, alignItems: "center", gap: 4 },
  pinOn: { zIndex: 2 },
  bubble: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: PIN_H,
    paddingHorizontal: 10,
    borderRadius: PIN_H / 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  crowded: { position: "absolute", width: PIN_DOT, height: PIN_DOT, borderRadius: PIN_DOT / 2, borderWidth: 2 },
  pinName: { textAlign: "center", textShadowRadius: 3, textShadowOffset: { width: 0, height: 0 } },
  credit: {
    position: "absolute",
    left: 8,
    bottom: 4,
    textShadowRadius: 3,
    textShadowOffset: { width: 0, height: 0 },
  },
  // The expanded map's screen: its title and close on one bar, the map under it to the screen's edges less 16.
  screen: { flex: 1, paddingHorizontal: 16, gap: 16 },
  screenTop: { flexDirection: "row", alignItems: "center", gap: 12 },
  screenTitle: { flex: 1 },
  screenMap: { flex: 1, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  // "Fontes".
  sources: { gap: 8 },
  sourcesPill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 32,
    paddingLeft: 4,
    paddingRight: 12,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  marks: { flexDirection: "row" },
  mark: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  markOver: { marginLeft: -8 },
  sourceList: { gap: 4 },
  sourceRow: { paddingVertical: 6, gap: 2 },
});
