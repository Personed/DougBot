import {
  AlphaType,
  Canvas,
  ColorType,
  createPicture,
  FilterMode,
  MipmapMode,
  Picture,
  type SkImage,
  Skia,
  Image as SkiaImage,
} from "@shopify/react-native-skia";
import { useMediaOverview } from "@talos/client";
import {
  DOUG_SHUT_ROW,
  ditherPass,
  dougCells,
  dougPlace,
  GEN_ADVANCE,
  GEN_GROUND,
  GEN_SCENE,
  GEN_SWEEP_LINE,
  GEN_TONES,
  type GenTone,
  genSceneScale,
  type PixelChar,
  paintWaiting,
  passRows,
  pixelWords,
  pixelWordsWidth,
  REVEAL_MS,
  REVEAL_PASSES,
  REVEAL_TOTAL_MS,
  waitProgress,
} from "@talos/ui/gen-reveal";
import { Image } from "expo-image";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useLoop } from "@/agent/loop";
import { Icon, IconButton, Text } from "@/ui";
import { useLightMotion } from "@/ui/motion/light";
import { router } from "@/ui/navigation";
import { openNewMedia } from "../media-gen/nav";
import { ModelLogo } from "../media-gen/parts";
import { useColors, useOrgId } from "../shared/hooks";
import { aspectRatio, genCardWidth } from "./gen-card-logic";
import { encodeFileList } from "./logic";
import { pictureCopy } from "./source";

/** How it was made, as the file's generation or the running one says it. */
export interface GenFacts {
  model: string;
  quality?: string | null;
  aspect?: string | null;
  seconds?: number | null;
  credits: number;
}

/** One picture or video of the card, as the web's `GenCard` takes it. */
export interface GenSlide {
  key: string;
  kind: "image" | "video";
  /** `loading`: not read yet, the ground alone. */
  state: "loading" | "waiting" | "done" | "failed";
  since: number;
  expectedMs: number;
  artifactId?: string | null;
  version?: number;
  facts?: GenFacts | null;
}

const GROUND = GEN_GROUND;
const hidden = { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const };

/**
 * A generated picture or video in its frame, as the web's `GenCard` (docs/adr/doug-0011-media-generation.md, addendum
 * 2026-12-08): the picture on a dark ground, the model's logo and name, how it was made, the price, and "Usar na
 * Mídia". While it is made, the Doug in pixels with its square filling with lime over "GERANDO SUA IMAGEM…"; when it
 * arrives, four dither passes before the photo. Several of one reply are one card, swiped through, with "1 / 4" and
 * dots. All of it is light motion (doug-0147's addendum 2026-12-07): still pictures moved by transforms and opacity on
 * the UI thread, never a frame clock, and nothing moves with Reduce Motion.
 */
export function GenCard({ slides, aspect }: { slides: GenSlide[]; aspect?: string | null }) {
  const c = useColors();
  const [column, setColumn] = useState(0);
  const [index, setIndex] = useState(0);
  const first = slides[0];
  const ratio = aspectRatio(first?.facts?.aspect ?? aspect);
  const width = genCardWidth(column, ratio);
  const height = Math.round(width / ratio);
  if (!first) return null;
  const at = Math.min(index, slides.length - 1);
  const current = slides[at] ?? first;
  const many = slides.length > 1;
  const onSwipe = (e: NativeSyntheticEvent<NativeScrollEvent>) =>
    setIndex(Math.round(e.nativeEvent.contentOffset.x / Math.max(1, width)));
  const done = slides.flatMap((s) =>
    s.state === "done" && s.kind === "image" && s.artifactId ? [{ id: s.artifactId, version: s.version }] : [],
  );
  return (
    <View onLayout={(e) => setColumn(e.nativeEvent.layout.width)} style={styles.wrap}>
      <View style={[styles.card, { width, backgroundColor: c.raised, borderColor: c.line2 }]}>
        <View style={{ width, height, backgroundColor: GROUND }}>
          <ScrollView
            horizontal
            pagingEnabled
            scrollEnabled={many}
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={onSwipe}
          >
            {slides.map((s, i) => (
              <View key={s.key} style={{ width, height }}>
                <SlideView slide={s} width={width} height={height} active={i === at} set={done} />
              </View>
            ))}
          </ScrollView>
          {many ? (
            <>
              <View style={styles.count} {...hidden}>
                <Text variant="caption" style={styles.countText}>
                  {at + 1} / {slides.length}
                </Text>
              </View>
              <View style={styles.dots} {...hidden}>
                {slides.map((s, i) => (
                  <View key={s.key} style={[styles.dot, i === at && styles.dotOn]} />
                ))}
              </View>
            </>
          ) : null}
          {current.state === "waiting" ? <Bar since={current.since} expectedMs={current.expectedMs} /> : null}
        </View>
        {current.facts ? <Foot slides={slides} current={current} /> : null}
      </View>
    </View>
  );
}

function Foot({ slides, current }: { slides: GenSlide[]; current: GenSlide }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const facts = current.facts;
  const models = useMediaOverview(orgId, Boolean(facts)).data?.models;
  if (!facts) return null;
  const label = models?.find((m) => m.id === facts.model)?.label ?? "";
  const many = slides.length > 1;
  const what =
    current.state === "waiting"
      ? t("mediaGen.making")
      : many
        ? t(current.kind === "video" ? "mediaGen.nVideos" : "mediaGen.nImages", { count: slides.length })
        : t(current.kind === "video" ? "mediaGen.video" : "mediaGen.image");
  // A phone's card is narrow: the quality stays in the picture's screen.
  const line = [
    what,
    facts.aspect,
    current.kind === "video" && facts.seconds ? t("mediaGen.secondsValue", { count: facts.seconds }) : null,
  ].filter(Boolean);
  const credits = slides.reduce((sum, s) => sum + (s.facts?.credits ?? 0), 0);
  const words = t("mediaGen.credits", { count: credits, formatted: "\u0000" }).split("\u0000").join(" ").trim();
  const ready = current.state === "done" && current.artifactId;
  return (
    <View style={[styles.foot, { borderTopColor: c.line }]}>
      <View style={[styles.face, { backgroundColor: c.sunken, borderColor: c.line }]} {...hidden}>
        <ModelLogo id={facts.model} label={label} />
      </View>
      <View style={styles.lines}>
        {label ? (
          <Text variant="subhead" style={styles.model}>
            {label}
          </Text>
        ) : null}
        <Text variant="caption" tone="muted">
          {line.join(" · ")}
        </Text>
      </View>
      <View
        style={styles.cost}
        accessible
        accessibilityLabel={t("mediaGen.credits", { count: credits, formatted: credits.toLocaleString(i18n.language) })}
      >
        <Text variant="title" style={styles.costNumber}>
          {credits.toLocaleString(i18n.language)}
        </Text>
        <Text variant="caption" tone="muted">
          {words}
        </Text>
      </View>
      <IconButton
        icon="sparkle"
        small
        label={t("mediaGen.useInMedia")}
        disabled={!ready}
        onPress={() => {
          if (ready && current.artifactId) openNewMedia({ kind: current.kind, ref: current.artifactId });
        }}
      />
    </View>
  );
}

function SlideView({
  slide,
  width,
  height,
  active,
  set,
}: {
  slide: GenSlide;
  width: number;
  height: number;
  active: boolean;
  set: { id: string; version?: number }[];
}) {
  const { t } = useTranslation();
  const light = useLightMotion();
  // Made while on screen: it arrives in passes. One already done is simply there.
  const [arriving, setArriving] = useState(false);
  const was = useRef(slide.state);
  useEffect(() => {
    if (was.current === "waiting" && slide.state === "done" && light) setArriving(true);
    was.current = slide.state;
  }, [slide.state, light]);
  if (slide.state === "loading") return null;
  if (slide.state === "failed")
    return (
      <View style={styles.failed} accessibilityRole="text">
        <Icon name="info" size={16} color={GEN_TONES.words} />
        <Text variant="caption" style={styles.failedText}>
          {t(slide.kind === "video" ? "mediaGen.videoFailed" : "mediaGen.imageFailed")}
        </Text>
      </View>
    );
  if (slide.state === "waiting" || !slide.artifactId)
    return <Waiting kind={slide.kind} width={width} height={height} active={active} />;
  const id = slide.artifactId;
  const open = () =>
    router.push({
      pathname: slide.kind === "video" ? "/file/[id]" : "/images",
      params:
        slide.kind === "video"
          ? { id }
          : {
              files: encodeFileList(set.length ? set : [{ id, version: slide.version }]),
              at: String(
                Math.max(
                  0,
                  set.findIndex((s) => s.id === id),
                ),
              ),
            },
    } as never);
  return (
    <Photo
      id={id}
      version={slide.version}
      kind={slide.kind}
      width={width}
      height={height}
      onPress={open}
      arriving={arriving && slide.kind === "image"}
      onArrived={() => setArriving(false)}
    />
  );
}

/** The picture (a video's first frame), whole on the ground; a tap opens it. */
function Photo({
  id,
  version,
  kind,
  width,
  height,
  onPress,
  arriving,
  onArrived,
}: {
  id: string;
  version?: number;
  kind: "image" | "video";
  width: number;
  height: number;
  onPress: () => void;
  arriving: boolean;
  onArrived: () => void;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const source = useMemo(
    () => pictureCopy(orgId, id, kind === "video" ? "poster" : "view", version),
    [orgId, id, kind, version],
  );
  return (
    <View style={{ width, height }}>
      <PressableFill onPress={onPress} label={t(kind === "video" ? "mediaGen.video" : "mediaGen.image")}>
        <Image
          source={source}
          recyclingKey={source.cacheKey}
          contentFit="contain"
          transition={160}
          style={StyleSheet.absoluteFill}
          accessible={false}
        />
        {kind === "video" ? (
          <View style={styles.play} {...hidden}>
            <Icon name="play" size={20} color="#fff" />
          </View>
        ) : null}
      </PressableFill>
      {arriving ? <Arrival source={source} width={width} height={height} onDone={onArrived} /> : null}
    </View>
  );
}

function PressableFill({ onPress, label, children }: { onPress: () => void; label: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      accessibilityHint={t("mobile.files.openImage")}
      style={StyleSheet.absoluteFill}
    >
      {children}
    </Pressable>
  );
}

type Rect = [number, number, number, number];

/** The wait's still parts, recorded once per size: the halo, the Doug's square dim and lit, its head, its eyes, the words. */
function waitRects(width: number, height: number, words: readonly PixelChar[] | null) {
  // The scene shrinks with a small card, as on the web.
  const scene = genSceneScale(width, height);
  const halo: Rect[] = [];
  // The halo as one frame of the web's (still here: it doesn't breathe on the phone).
  paintWaiting(
    (tone: GenTone, x, y, w, h) => {
      if (tone === "halo") halo.push([x, y, w, h]);
    },
    { t: 0, width, height, unit: scene, words: null },
  );
  const place = dougPlace(width, height, scene);
  const cellRect = ([i, j]: [number, number]): Rect => [i * place.cell, j * place.cell, place.cell, place.cell];
  const lime = dougCells("l").map(cellRect);
  const head = [...dougCells("h"), ...dougCells("e")].map(cellRect);
  const eyes = dougCells("e").map(cellRect);
  const shut = dougCells("e")
    .filter(([, j]) => j === DOUG_SHUT_ROW)
    .map(cellRect);
  const px = GEN_SCENE.fontPx * scene;
  const letters: Rect[] = [];
  const x0 = words ? Math.round((width - pixelWordsWidth(words) * px) / 2) : 0;
  const s = Math.max(1, px - 0.5);
  words?.forEach((cells, k) => {
    for (const [i, j] of cells) letters.push([x0 + (k * GEN_ADVANCE + i) * px, place.wordsY + j * px, s, s]);
  });
  // The three dots after the words, where the web counts them.
  const dots: Rect[] = words
    ? [0, 1, 2].map((d) => [x0 + ((words.length + d) * GEN_ADVANCE + 2) * px, place.wordsY + 6 * px, s, s])
    : [];
  return { halo, lime, head, eyes, shut, letters, dots, place };
}

function picture(rects: Rect[], color: string, w: number, h: number) {
  return createPicture(
    (canvas) => {
      const paint = Skia.Paint();
      paint.setColor(Skia.Color(color));
      for (const [x, y, rw, rh] of rects) canvas.drawRect(Skia.XYWHRect(x, y, rw, rh), paint);
    },
    { width: w, height: h },
  );
}

/**
 * The wait: the still parts drawn once (halo, dim square, head, words), the lime rising over the square in a
 * clip moved from below, the eyes looking and blinking, the dots counting, each a light loop (`useLoop`).
 */
function Waiting({
  kind,
  width,
  height,
  active,
}: {
  kind: "image" | "video";
  width: number;
  height: number;
  active: boolean;
}) {
  const { t } = useTranslation();
  const label = t(kind === "video" ? "mediaGen.makingVideo" : "mediaGen.makingImage");
  const words = useMemo(() => pixelWords(label), [label]);
  const r = useMemo(() => waitRects(width, height, words), [width, height, words]);
  const size = r.place.size;
  const pics = useMemo(
    () => ({
      still: createPicture(
        (canvas) => {
          const paint = Skia.Paint();
          const fill = (rects: Rect[], color: string, dx = 0, dy = 0) => {
            paint.setColor(Skia.Color(color));
            for (const [x, y, rw, rh] of rects) canvas.drawRect(Skia.XYWHRect(x + dx, y + dy, rw, rh), paint);
          };
          fill(r.halo, GEN_TONES.halo);
          fill(r.lime, GEN_TONES.limeDim, r.place.x, r.place.y);
          fill(r.letters, GEN_TONES.words);
        },
        { width, height },
      ),
      lime: picture(r.lime, GEN_TONES.lime, size, size),
      head: picture(r.head, GEN_TONES.head, size, size),
      eyes: picture(r.eyes, GEN_TONES.eye, size, size),
      shut: picture(r.shut, GEN_TONES.eye, size, size),
    }),
    [r, width, height, size],
  );
  const fill = useLoop(4200, active);
  const eyes = useLoop(5600, active);
  const dots = useLoop(1200, active);
  const cell = r.place.cell;
  // Still (Reduce Motion, off screen): the lime halfway, the eyes in the middle, the three dots.
  const limeStyle = useAnimatedStyle(() => {
    const f = fill.value === 0 ? 0.55 : Math.min(1, fill.value * 1.15);
    return { transform: [{ translateY: size * (1 - f) }] };
  });
  const limeInner = useAnimatedStyle(() => {
    const f = fill.value === 0 ? 0.55 : Math.min(1, fill.value * 1.15);
    return { transform: [{ translateY: -size * (1 - f) }] };
  });
  const lookOf = (p: number) => {
    "worklet";
    const t = p * 5.6;
    return { blink: t % 2.8 > 2.66, look: [0, -1, 0, 1][Math.floor(t / 1.4) % 4] ?? 0 };
  };
  const openStyle = useAnimatedStyle(() => {
    const e = lookOf(eyes.value);
    return { opacity: e.blink ? 0 : 1, transform: [{ translateX: e.look * cell }] };
  });
  const shutStyle = useAnimatedStyle(() => {
    const e = lookOf(eyes.value);
    return { opacity: e.blink ? 1 : 0, transform: [{ translateX: e.look * cell }] };
  });
  // One dot, then two, then three; all three when still.
  const secondDot = useAnimatedStyle(() => ({ opacity: dots.value === 0 || dots.value * 3 >= 1 ? 1 : 0 }));
  const thirdDot = useAnimatedStyle(() => ({ opacity: dots.value === 0 || dots.value * 3 >= 2 ? 1 : 0 }));
  const dotStyles = [null, secondDot, thirdDot];
  const box = { position: "absolute" as const, left: r.place.x, top: r.place.y, width: size, height: size };
  return (
    <View style={{ width, height }} accessible accessibilityRole="progressbar" accessibilityLabel={label}>
      <View style={StyleSheet.absoluteFill} {...hidden}>
        <Canvas style={{ width, height }}>
          <Picture picture={pics.still} />
        </Canvas>
        <Animated.View style={[box, styles.clip, limeStyle]}>
          <Animated.View style={limeInner}>
            <Canvas style={{ width: size, height: size }}>
              <Picture picture={pics.lime} />
            </Canvas>
          </Animated.View>
        </Animated.View>
        <View style={box}>
          <Canvas style={{ width: size, height: size }}>
            <Picture picture={pics.head} />
          </Canvas>
        </View>
        <Animated.View style={[box, openStyle]}>
          <Canvas style={{ width: size, height: size }}>
            <Picture picture={pics.eyes} />
          </Canvas>
        </Animated.View>
        <Animated.View style={[box, shutStyle]}>
          <Canvas style={{ width: size, height: size }}>
            <Picture picture={pics.shut} />
          </Canvas>
        </Animated.View>
        {r.dots.map(([x, y, w, h], i) => (
          <Animated.View
            // biome-ignore lint/suspicious/noArrayIndexKey: three fixed dots
            key={i}
            style={[
              { position: "absolute", left: x, top: y, width: w, height: h, backgroundColor: GEN_TONES.words },
              dotStyles[i],
            ]}
          />
        ))}
      </View>
      {words ? null : (
        <Text variant="caption" style={[styles.words, { top: r.place.wordsY }]} {...hidden}>
          {label}
        </Text>
      )}
    </View>
  );
}

/** The thin bar on the picture's foot while it is made: it steps on twice a second, never full by itself. */
function Bar({ since, expectedMs }: { since: number; expectedMs: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 2000);
    return () => clearInterval(timer);
  }, []);
  const p = waitProgress(now - since, expectedMs);
  return (
    <View style={styles.bar} {...hidden}>
      <View style={[styles.barFill, { width: `${Math.round(p * 1000) / 10}%` }]} />
    </View>
  );
}

const easeInOut = (x: number) => {
  "worklet";
  return x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2;
};

/** How far layer `n` (1 to 3 the passes after the first, 4 the photo) has swept down at `ms`, 0 to 1. */
const sweepOf = (ms: number, n: number) => {
  "worklet";
  if (ms < REVEAL_MS.open) return 0;
  const beat = REVEAL_MS.sweep + REVEAL_MS.hold;
  const k = (ms - REVEAL_MS.open) / beat;
  const from = Math.floor(k);
  if (from > n - 1) return 1;
  if (from < n - 1) return 0;
  return easeInOut(Math.min(1, ((k - from) * beat) / REVEAL_MS.sweep));
};

/** The picture's passes: read from its bytes, sampled to each pass's cells and dithered, as the web's. */
async function passImages(source: { uri: string; headers?: Record<string, string> }, w: number, h: number) {
  const res = await fetch(source.uri, { headers: source.headers });
  if (!res.ok) return null;
  const photo = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(new Uint8Array(await res.arrayBuffer())));
  if (!photo) return null;
  const out: SkImage[] = [];
  for (const p of REVEAL_PASSES) {
    const rows = passRows(p.cols, w, h);
    const surface = Skia.Surface.Make(p.cols, rows);
    if (!surface) return null;
    const canvas = surface.getCanvas();
    canvas.clear(Skia.Color(GROUND));
    const s = Math.min(p.cols / photo.width(), rows / photo.height());
    const dw = photo.width() * s;
    const dh = photo.height() * s;
    canvas.drawImageRect(
      photo,
      Skia.XYWHRect(0, 0, photo.width(), photo.height()),
      Skia.XYWHRect((p.cols - dw) / 2, (rows - dh) / 2, dw, dh),
      Skia.Paint(),
    );
    surface.flush();
    const info = { width: p.cols, height: rows, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul };
    const pixels = surface.makeImageSnapshot().readPixels(0, 0, info);
    if (!pixels) return null;
    const dithered = ditherPass(pixels, p.cols, rows, p.kind);
    const image = Skia.Image.MakeImage(
      { ...info, alphaType: AlphaType.Opaque },
      Skia.Data.fromBytes(new Uint8Array(dithered.buffer)),
      p.cols * 4,
    );
    if (!image) return null;
    out.push(image);
  }
  return out;
}

const NEAREST = { filter: FilterMode.Nearest, mipmap: MipmapMode.None } as const;

/**
 * The arrival over the photo: the passes stacked on the ground, the first coming in, each next one sweeping down, and
 * the photo under them uncovered last, from the top. Anything that fails leaves the photo as it is.
 */
function Arrival({
  source,
  width,
  height,
  onDone,
}: {
  source: { uri: string; headers?: Record<string, string> };
  width: number;
  height: number;
  onDone: () => void;
}) {
  const [passes, setPasses] = useState<SkImage[] | null>(null);
  const ms = useSharedValue(0);
  const finish = useRef(onDone);
  finish.current = onDone;
  useEffect(() => {
    let gone = false;
    const done = () => finish.current();
    passImages(source, width, height)
      .then((list) => {
        if (gone) return;
        if (!list) return finish.current();
        setPasses(list);
        ms.value = withTiming(
          REVEAL_TOTAL_MS,
          { duration: REVEAL_TOTAL_MS, easing: Easing.linear, reduceMotion: ReduceMotion.Never },
          (ended) => {
            if (ended) scheduleOnRN(done);
          },
        );
      })
      .catch(() => {
        if (!gone) finish.current();
      });
    return () => {
      gone = true;
    };
  }, [source, width, height, ms]);
  // The ground and the passes, uncovered from the top as the photo sweeps in last.
  const cover = useAnimatedStyle(() => ({ transform: [{ translateY: sweepOf(ms.value, 4) * height }] }));
  const coverInner = useAnimatedStyle(() => ({ transform: [{ translateY: -sweepOf(ms.value, 4) * height }] }));
  const firstIn = useAnimatedStyle(() => ({ opacity: Math.min(1, ms.value / REVEAL_MS.open) }));
  // Each pass after the first shows down to its edge: its clip moved up by what is still hidden, its picture back down.
  const outer1 = useAnimatedStyle(() => ({ transform: [{ translateY: (sweepOf(ms.value, 1) - 1) * height }] }));
  const inner1 = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - sweepOf(ms.value, 1)) * height }] }));
  const outer2 = useAnimatedStyle(() => ({ transform: [{ translateY: (sweepOf(ms.value, 2) - 1) * height }] }));
  const inner2 = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - sweepOf(ms.value, 2)) * height }] }));
  const outer3 = useAnimatedStyle(() => ({ transform: [{ translateY: (sweepOf(ms.value, 3) - 1) * height }] }));
  const inner3 = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - sweepOf(ms.value, 3)) * height }] }));
  const sweeps = [
    { outer: outer1, inner: inner1 },
    { outer: outer2, inner: inner2 },
    { outer: outer3, inner: inner3 },
  ];
  const line = useAnimatedStyle(() => {
    let y = 0;
    let moving = false;
    for (let n = 1; n <= 4; n++) {
      const e = sweepOf(ms.value, n);
      if (e > 0 && e < 1) {
        y = e * height;
        moving = true;
      }
    }
    return { opacity: moving ? 1 : 0, transform: [{ translateY: y - 1 }] };
  });
  const layer = (image: SkImage | undefined) =>
    image ? (
      <Canvas style={{ width, height }}>
        <SkiaImage image={image} x={0} y={0} width={width} height={height} fit="fill" sampling={NEAREST} />
      </Canvas>
    ) : null;
  return (
    <View style={[StyleSheet.absoluteFill, styles.clip]} pointerEvents="none" {...hidden}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.clip, cover]}>
        <Animated.View style={[{ width, height, backgroundColor: GROUND }, coverInner]}>
          {passes ? (
            <>
              <Animated.View style={[StyleSheet.absoluteFill, firstIn]}>{layer(passes[0])}</Animated.View>
              {sweeps.map((s, i) => (
                <Animated.View key={REVEAL_PASSES[i + 1]?.kind} style={[StyleSheet.absoluteFill, styles.clip, s.outer]}>
                  <Animated.View style={s.inner}>{layer(passes[i + 1])}</Animated.View>
                </Animated.View>
              ))}
            </>
          ) : null}
        </Animated.View>
      </Animated.View>
      <Animated.View style={[styles.line, line]} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: "stretch" },
  card: { borderRadius: 16, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  clip: { overflow: "hidden" },
  count: {
    position: "absolute",
    top: 12,
    right: 12,
    height: 24,
    paddingHorizontal: 8,
    borderRadius: 12,
    justifyContent: "center",
    backgroundColor: "rgba(14,16,18,0.55)",
  },
  countText: { color: "#fff", fontWeight: "600", fontVariant: ["tabular-nums"] },
  dots: {
    position: "absolute",
    bottom: 12,
    alignSelf: "center",
    flexDirection: "row",
    gap: 8,
    padding: 8,
    borderRadius: 999,
    backgroundColor: "rgba(14,16,18,0.45)",
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.45)" },
  dotOn: { width: 16, backgroundColor: "#fff" },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, height: 2 },
  barFill: { height: 2, backgroundColor: GEN_TONES.words },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  face: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  lines: { flex: 1, minWidth: 0 },
  model: { fontWeight: "600" },
  cost: { alignItems: "flex-end" },
  costNumber: { fontVariant: ["tabular-nums"] },
  failed: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 16 },
  failedText: { color: GEN_TONES.words, textAlign: "center" },
  words: { position: "absolute", left: 16, right: 16, textAlign: "center", color: GEN_TONES.words },
  play: {
    position: "absolute",
    alignSelf: "center",
    top: "50%",
    marginTop: -20,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(14,16,18,0.55)",
  },
  line: { position: "absolute", left: 0, right: 0, top: 0, height: 2, backgroundColor: GEN_SWEEP_LINE },
});
