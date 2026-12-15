import {
  Canvas,
  Circle,
  Group,
  Path,
  Skia,
  LinearGradient as SkiaLinearGradient,
  vec,
} from "@shopify/react-native-skia";
import { type ChartSpec, chartShares, chartTable, formatChartValue } from "@talos/client/lib/chart";
import { linePoints } from "@talos/ui/sky/chart";
import { LinearGradient } from "expo-linear-gradient";
import { memo, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, Pressable, ScrollView, StyleSheet, View } from "react-native";
import Animated, { Easing, FadeIn, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DB_FONTES } from "@/brand/tokens";
import { fonts, Icon, IconButton, PressScale, Text, useReducedMotion, useTheme } from "@/ui";
import { glassLook } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { withAlpha } from "@/ui/palette";
import { useColors } from "../shared/hooks";
import { areaFillPath, chartGlassSlices, chartGlassTones, donutArcPaths } from "./chart-look";
import { keepOpen, keptOpen } from "./kept-sizes";
import type { Inline } from "./logic";
import { Table } from "./MessageSpans";

/** Charts already drawn once (by their data): a row the list mounts again doesn't grow its chart in twice. */
const drawn = new Set<string>();
const keyOf = (spec: ChartSpec) => JSON.stringify([spec.type, spec.title, spec.labels, spec.series, spec.value]);

/** The chart open in full screen (a route can't carry the data in its URL). */
let opened: { spec: ChartSpec; accent: string } | null = null;

const EASE = Easing.out(Easing.cubic);

/**
 * A chart in a message (`TALOS` Vidro): glass pills, vector lines with translucent color wash, and crisp ring arcs
 * drawn in the writing bot's own color (never pixel dither). Tap a bar, point or slice for its value; "Tabela" flips
 * the card to the same data as a table; full screen opens a native form sheet with sticky controls over the scroll view.
 */
export const ChartCard = memo(function ChartCard({ spec, accent = "sky" }: { spec: ChartSpec; accent?: string }) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const cardLook = glassLook(scheme, "card");
  const tabLook = glassLook(scheme, "clear");
  const pillLook = glassLook(scheme, "plate");
  // Its data names it (`keyOf`): it grows in only the first time it shows, and flipped to its table it comes back as
  // the table when its row comes back into view (`keptOpen`), at the size the list kept for it.
  const [key] = useState(() => keyOf(spec));
  const [table, setTable] = useState(() => keptOpen(`chart-table:${key}`));
  const [still] = useState(() => {
    const seen = drawn.has(key);
    drawn.add(key);
    return seen;
  });
  const activeTab = table ? tabLook : pillLook;
  return (
    <View style={[styles.card, { backgroundColor: cardLook.solid, ...cardLook.rim, borderWidth: cardLook.rimWidth }]}>
      <View style={[styles.top, { borderBottomColor: c.line }]}>
        <View style={styles.titles}>
          <Text variant="label" tone="ink" style={styles.cardTitle}>
            {spec.title}
          </Text>
          {spec.subtitle ? (
            <Text variant="caption" tone="faint">
              {spec.subtitle}
            </Text>
          ) : null}
        </View>
        <PressScale
          to={0.92}
          onPress={() => {
            keepOpen(`chart-table:${key}`, !table);
            setTable(!table);
          }}
          accessibilityRole="switch"
          accessibilityState={{ checked: table }}
          // 30 tall in the card's head: the slop gives it the 44-point target, only up and down so it doesn't reach
          // into the full-screen button beside it.
          hitSlop={{ top: 7, bottom: 7 }}
          style={[styles.pill, { backgroundColor: activeTab.solid, ...activeTab.rim, borderWidth: activeTab.rimWidth }]}
          contentStyle={styles.center}
        >
          <Text variant="label" style={{ color: table ? activeTab.ink : c.muted }}>
            {t("mobile.chart.table")}
          </Text>
        </PressScale>
        <PressScale
          to={0.88}
          onPress={() => {
            opened = { spec, accent };
            router.push("/chart");
          }}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.code.fullScreen")}
          hitSlop={7}
          style={[styles.tool, { backgroundColor: pillLook.solid, ...pillLook.rim, borderWidth: pillLook.rimWidth }]}
          contentStyle={styles.center}
        >
          <Icon name="expand" size={16} color={c.muted} />
        </PressScale>
      </View>
      <View style={styles.body}>
        {table ? (
          <ChartTable spec={spec} surface={cardLook.solid} />
        ) : (
          <ChartView spec={spec} accent={accent} still={still} />
        )}
      </View>
    </View>
  );
});

/**
 * The full screen chart (`/chart`, a native form sheet): ScrollView at the root with `stickyHeaderIndices={[0]}` so
 * iOS's formSheet tracks the scroll view properly and never overlaps content over the close button and title.
 */
export function ChartSheet() {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const cardLook = glassLook(scheme, "card");
  const cardSurface = { backgroundColor: cardLook.solid, ...cardLook.rim, borderWidth: cardLook.rimWidth };
  const chart = opened;
  if (!chart) {
    return (
      <View style={[styles.sheet, styles.gone, { backgroundColor: c.grouped }]}>
        <Text variant="body" tone="muted">
          {t("mobile.chart.gone")}
        </Text>
      </View>
    );
  }
  return (
    <ScrollView
      stickyHeaderIndices={[0]}
      style={[styles.sheetScroll, { backgroundColor: c.grouped }]}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{ paddingBottom: 32 + insets.bottom }}
    >
      <View style={[styles.sheetBar, { backgroundColor: c.grouped }]}>
        <View style={styles.sheetTop}>
          <IconButton icon="x" plate label={t("mobile.common.close")} onPress={() => router.back()} />
        </View>
      </View>
      <Text variant="title" style={styles.sheetTitle}>
        {chart.spec.title}
      </Text>
      <View style={styles.sheetBody}>
        {chart.spec.subtitle ? (
          <Text variant="footnote" tone="faint">
            {chart.spec.subtitle}
          </Text>
        ) : null}
        <View style={[styles.sheetCard, styles.sheetChartCard, cardSurface]}>
          <ChartView spec={chart.spec} accent={chart.accent} big />
        </View>
        <View style={[styles.sheetCard, cardSurface]}>
          <ChartTable spec={chart.spec} surface={cardLook.solid} bare />
        </View>
      </View>
    </ScrollView>
  );
}

/** The chart itself, with no card around it: a message's chart card, and a chart inside a live block (ADR 0113). */
export function ChartView({
  spec,
  accent,
  big = false,
  still = false,
}: {
  spec: ChartSpec;
  accent: string;
  big?: boolean;
  /** Drawn at once, without growing in (already seen). */
  still?: boolean;
}) {
  switch (spec.type) {
    case "bar":
      return <Bars spec={spec} accent={accent} big={big} still={still} />;
    case "line":
      return <Line spec={spec} accent={accent} big={big} still={still} />;
    case "pie":
      return <Pie spec={spec} accent={accent} big={big} />;
    default:
      return <BigNumber spec={spec} accent={accent} big={big} still={still} />;
  }
}

export function ChartTable({ spec, surface, bare = false }: { spec: ChartSpec; surface: string; bare?: boolean }) {
  const { t, i18n } = useTranslation();
  const { header, rows } = chartTable(spec, i18n.language, {
    item: t("mobile.chart.item"),
    share: t("mobile.chart.share"),
  });
  const cell = (text: string): Inline[] => [{ kind: "text", text }];
  return (
    <Table
      header={header.map(cell)}
      rows={rows.map((r) => r.map(cell))}
      align={header.map((_, j) => (j ? "right" : "left"))}
      surface={surface}
      bare={bare}
    />
  );
}

/* ---------- pieces ---------- */

function useWidth(): [number, (e: LayoutChangeEvent) => void] {
  const [width, setWidth] = useState(0);
  return [width, (e) => setWidth(Math.round(e.nativeEvent.layout.width))];
}

/** What was tapped, under the chart ("first_trip_soft · 15%"). */
function Picked({ text }: { text: string | null }) {
  const reduced = useReducedMotion();
  if (!text) return null;
  return (
    <Animated.View key={text} entering={reduced ? undefined : FadeIn.duration(160)}>
      <Text variant="footnote" tone="muted" style={styles.picked} numberOfLines={1}>
        {text}
      </Text>
    </Animated.View>
  );
}

/* ---------- bars ---------- */

function Bars({ spec, accent, big, still }: { spec: ChartSpec; accent: string; big: boolean; still: boolean }) {
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const wellLook = glassLook(scheme, "well");
  const values = spec.series[0]?.values ?? [];
  const max = Math.max(0, ...values) || 1;
  const [rail, onRail] = useWidth();
  const [picked, setPicked] = useState<number | null>(null);
  const railHeight = big ? 12 : 9;
  return (
    <View style={styles.bars}>
      {spec.labels.map((label, i) => {
        const value = values[i] ?? 0;
        const lead = value === max && value > 0;
        return (
          <Pressable
            // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one chart, in order
            key={i}
            onPress={() => setPicked((p) => (p === i ? null : i))}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${formatChartValue(value, spec.unit, i18n.language)}`}
            style={({ pressed }) => [
              styles.barRow,
              picked !== null && picked !== i ? styles.dim : null,
              pressed && styles.pressed,
            ]}
          >
            <View style={styles.barHead}>
              <Text
                variant="footnote"
                numberOfLines={2}
                style={[styles.barLabel, { color: lead ? c.ink : c.ink2, fontWeight: lead ? "600" : "500" }]}
              >
                {label}
              </Text>
              <Text
                variant="footnote"
                style={[styles.barValue, { color: lead ? c.ink : c.ink2, fontWeight: lead ? "600" : "500" }]}
              >
                {formatChartValue(value, spec.unit, i18n.language)}
              </Text>
            </View>
            <View
              style={[
                styles.rail,
                {
                  height: railHeight,
                  backgroundColor: wellLook.solid,
                  ...wellLook.rim,
                  borderWidth: wellLook.rimWidth,
                },
              ]}
              onLayout={i === 0 ? onRail : undefined}
            >
              <Bar
                width={rail * (Math.max(0, value) / max)}
                height={railHeight}
                accent={accent}
                lead={lead}
                still={still}
              />
            </View>
          </Pressable>
        );
      })}
      <Picked
        text={
          picked === null
            ? null
            : `${spec.labels[picked]} · ${formatChartValue(values[picked] ?? 0, spec.unit, i18n.language)}`
        }
      />
    </View>
  );
}

function Bar({
  width,
  height,
  accent,
  lead,
  still,
}: {
  width: number;
  height: number;
  accent: string;
  lead: boolean;
  still: boolean;
}) {
  const { scheme } = useTheme();
  const dark = scheme === "dark";
  const reduced = useReducedMotion() || still;
  const tones = useMemo(() => chartGlassTones(accent, dark), [accent, dark]);
  const grown = useSharedValue(reduced ? width : 0);
  useEffect(() => {
    grown.value = reduced ? width : withTiming(width, { duration: 550, easing: EASE });
  }, [width, reduced, grown]);
  const style = useAnimatedStyle(() => ({ width: grown.value }));
  return (
    <Animated.View
      style={[
        styles.fill,
        {
          height,
          backgroundColor: tones.fill,
          opacity: lead ? 1 : 0.72,
        },
        style,
      ]}
    >
      {width > 0 ? (
        <LinearGradient
          pointerEvents="none"
          colors={["rgba(255,255,255,0.34)", "rgba(255,255,255,0)", "rgba(0,0,0,0.20)"]}
          locations={[0, 0.48, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 0, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
    </Animated.View>
  );
}

/* ---------- line ---------- */

/** Smooth spline line and translucent glass gradient wash under it; `spark` draws it bare (trend). */
export function Line({
  spec,
  accent,
  big,
  spark = false,
  height,
  still = false,
}: {
  spec: ChartSpec;
  accent: string;
  big: boolean;
  spark?: boolean;
  height?: number;
  still?: boolean;
}) {
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const dark = scheme === "dark";
  const cardLook = glassLook(scheme, "card");
  const reduced = useReducedMotion() || still;
  const [width, onLayout] = useWidth();
  const h = height ?? (big ? 240 : 150);
  const values = spec.series[0]?.values ?? [];
  const [picked, setPicked] = useState<number | null>(null);
  const points = useMemo(
    () => (width > 10 && values.length > 1 ? linePoints(values, width, h) : []),
    [width, h, values],
  );
  const strokeSvg = useMemo(() => areaFillPath(points, h), [points, h]);
  const stroke = useMemo(
    () =>
      points.length > 1
        ? Skia.Path.MakeFromSVGString(strokeSvg.slice(0, strokeSvg.lastIndexOf(` L${points[points.length - 1]?.[0]},`)))
        : null,
    [points, strokeSvg],
  );
  const areaPath = useMemo(() => (strokeSvg ? Skia.Path.MakeFromSVGString(strokeSvg) : null), [strokeSvg]);
  const gridPaths = useMemo(() => {
    if (spark || width <= 10) return [];
    return [0.25, 0.5, 0.75].flatMap((k) => {
      const path = Skia.Path.MakeFromSVGString(`M0,${Math.round(h * k)} H${width}`);
      return path ? [path] : [];
    });
  }, [spark, width, h]);
  const ink = chartGlassTones(accent, dark).stroke;
  const drawn = useSharedValue(reduced ? 1 : 0);
  useEffect(() => {
    if (!stroke) return;
    drawn.value = reduced ? 1 : withTiming(1, { duration: 700, easing: EASE });
  }, [stroke, reduced, drawn]);
  const peak = values.indexOf(Math.max(...values));
  const pick = (x: number) => {
    let i = 0;
    points.forEach((p, j) => {
      if (Math.abs(p[0] - x) < Math.abs((points[i]?.[0] ?? 0) - x)) i = j;
    });
    setPicked((p) => (p === i ? null : i));
  };
  return (
    <View>
      <Pressable
        onLayout={onLayout}
        onPress={spark ? undefined : (e) => pick(e.nativeEvent.locationX)}
        style={{ height: h }}
      >
        {width > 0 && stroke ? (
          <Canvas style={{ width, height: h }}>
            {gridPaths.map((p, k) => (
              <Path
                // biome-ignore lint/suspicious/noArrayIndexKey: fixed three horizontal guides
                key={k}
                path={p}
                color={c.line}
                style="stroke"
                strokeWidth={StyleSheet.hairlineWidth}
              />
            ))}
            {areaPath ? (
              <Path path={areaPath}>
                <SkiaLinearGradient
                  start={vec(0, 0)}
                  end={vec(0, h)}
                  colors={[withAlpha(ink, dark ? 0.3 : 0.24), withAlpha(ink, 0)]}
                />
              </Path>
            ) : null}
            <Path
              path={stroke}
              color={ink}
              style="stroke"
              strokeWidth={big ? 3 : 2.4}
              strokeCap="round"
              strokeJoin="round"
              end={drawn}
            />
            {!spark &&
              points.map(([x, y], i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the points, in order
                <Group key={i}>
                  <Circle
                    cx={x}
                    cy={y}
                    r={i === peak || i === picked ? 4.5 : 3}
                    color={i === peak ? ink : cardLook.solid}
                  />
                  <Circle
                    cx={x}
                    cy={y}
                    r={i === peak || i === picked ? 4.5 : 3}
                    color={ink}
                    style="stroke"
                    strokeWidth={2}
                  />
                </Group>
              ))}
          </Canvas>
        ) : null}
      </Pressable>
      {!spark ? (
        <>
          <View style={styles.xLabels}>
            {spec.labels.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the labels, in order
              <Text key={i} variant="caption" tone="faint">
                {l}
              </Text>
            ))}
          </View>
          <Picked
            text={
              picked === null
                ? null
                : `${spec.labels[picked]} · ${formatChartValue(values[picked] ?? 0, spec.unit, i18n.language)}`
            }
          />
        </>
      ) : null}
    </View>
  );
}

/* ---------- pie ---------- */

function Pie({ spec, accent, big }: { spec: ChartSpec; accent: string; big: boolean }) {
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const dark = scheme === "dark";
  const wellLook = glassLook(scheme, "well");
  const size = big ? 200 : 128;
  const strokeWidth = Math.round(size * 0.2);
  const center = size / 2;
  const r = center - strokeWidth / 2;
  const shares = useMemo(() => chartShares(spec), [spec]);
  const slices = useMemo(() => chartGlassSlices(accent, dark), [accent, dark]);
  const values = spec.series[0]?.values ?? [];
  const total = values.reduce((a, b) => a + b, 0);
  const [picked, setPicked] = useState<number | null>(null);
  const arcPaths = useMemo(
    () =>
      donutArcPaths(size, shares, strokeWidth).flatMap((a) => {
        const path = Skia.Path.MakeFromSVGString(a.d);
        return path ? [{ index: a.index, path }] : [];
      }),
    [size, shares, strokeWidth],
  );
  return (
    <View>
      <View style={styles.pie}>
        <View style={{ width: size, height: size }}>
          <Canvas style={{ width: size, height: size }}>
            <Circle cx={center} cy={center} r={r} style="stroke" strokeWidth={strokeWidth} color={wellLook.solid} />
            {arcPaths.map((a) => (
              <Path
                key={a.index}
                path={a.path}
                style="stroke"
                strokeWidth={strokeWidth}
                strokeCap="butt"
                color={slices[a.index % slices.length]}
              />
            ))}
            <Circle cx={center} cy={center} r={r} style="stroke" strokeWidth={strokeWidth}>
              <SkiaLinearGradient
                start={vec(0, 0)}
                end={vec(0, size)}
                colors={["rgba(255,255,255,0.26)", "rgba(255,255,255,0)", "rgba(0,0,0,0.22)"]}
                positions={[0, 0.48, 1]}
              />
            </Circle>
          </Canvas>
          <View style={[StyleSheet.absoluteFill, styles.pieCenter]} pointerEvents="none">
            <Text variant="title" tone="ink" style={styles.num}>
              {formatChartValue(total, spec.unit, i18n.language)}
            </Text>
            <Text variant="caption" tone="faint">
              {spec.series[0]?.name}
            </Text>
          </View>
        </View>
        <View style={styles.legend}>
          {spec.labels.map((label, i) => (
            <Pressable
              // biome-ignore lint/suspicious/noArrayIndexKey: the slices, in order
              key={i}
              onPress={() => setPicked((p) => (p === i ? null : i))}
              style={({ pressed }) => [
                styles.legendRow,
                picked !== null && picked !== i ? styles.dim : null,
                pressed && styles.pressed,
              ]}
            >
              <View style={[styles.swatch, { backgroundColor: slices[i % slices.length] }]} />
              <Text variant="footnote" tone="ink2" numberOfLines={1} style={styles.flex}>
                {label}
              </Text>
              <Text variant="footnote" tone="ink" style={styles.num}>
                {formatChartValue(Math.round((shares[i] ?? 0) * 100), "%", i18n.language)}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
      <Picked
        text={
          picked === null
            ? null
            : `${spec.labels[picked]} · ${formatChartValue(values[picked] ?? 0, spec.unit, i18n.language)}`
        }
      />
    </View>
  );
}

/* ---------- number ---------- */

function BigNumber({ spec, accent, big, still }: { spec: ChartSpec; accent: string; big: boolean; still: boolean }) {
  const { i18n } = useTranslation();
  const c = useColors();
  const hasLine = spec.labels.length > 1 && (spec.series[0]?.values.length ?? 0) > 1;
  return (
    <View style={styles.number}>
      <View>
        <Text style={[styles.numValue, { color: c.ink, fontSize: big ? 64 : 40, lineHeight: big ? 68 : 44 }]}>
          {formatChartValue(spec.value ?? 0, spec.unit, i18n.language)}
        </Text>
        {spec.delta ? (
          <Text variant="label" style={{ color: c.ok }}>
            {spec.delta}
          </Text>
        ) : null}
      </View>
      {hasLine ? (
        <View style={styles.flex}>
          <Line spec={spec} accent={accent} big={big} spark height={big ? 100 : 52} still={still} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, overflow: "hidden" },
  top: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 16,
    paddingRight: 10,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  titles: { flex: 1, gap: 2, minWidth: 0 },
  cardTitle: { fontFamily: DB_FONTES.titulo700, fontSize: 15, lineHeight: 20, fontWeight: "700" },
  pill: { minHeight: 30, paddingHorizontal: 12, borderRadius: 999 },
  tool: { height: 30, width: 32, borderRadius: 999 },
  center: { alignItems: "center", justifyContent: "center" },
  body: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 14 },
  bars: { gap: 12 },
  barRow: { gap: 6 },
  barHead: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  dim: { opacity: 0.5 },
  pressed: { opacity: 0.6 },
  barLabel: { flex: 1, minWidth: 0 },
  rail: { alignSelf: "stretch", borderRadius: 999, overflow: "hidden" },
  fill: { borderRadius: 999, overflow: "hidden" },
  barValue: { fontFamily: fonts.mono, textAlign: "right", fontVariant: ["tabular-nums"] },
  xLabels: { flexDirection: "row", justifyContent: "space-between", paddingTop: 6, paddingHorizontal: 2 },
  picked: { paddingTop: 8, fontVariant: ["tabular-nums"] },
  pie: { flexDirection: "row", alignItems: "center", gap: 16 },
  pieCenter: { alignItems: "center", justifyContent: "center" },
  legend: { flex: 1, gap: 6 },
  legendRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  swatch: { width: 9, height: 9, borderRadius: 999 },
  num: { fontVariant: ["tabular-nums"] },
  flex: { flex: 1 },
  number: { flexDirection: "row", alignItems: "flex-end", gap: 14 },
  numValue: { fontWeight: "700", letterSpacing: -0.5, fontVariant: ["tabular-nums"] },
  sheet: { flex: 1, paddingTop: 14 },
  sheetScroll: { flex: 1 },
  sheetBar: { paddingTop: 18, paddingBottom: 8 },
  gone: { alignItems: "center", justifyContent: "center", padding: 24 },
  sheetTop: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14 },
  sheetTitle: { paddingHorizontal: 16, paddingTop: 4 },
  sheetBody: { paddingHorizontal: 16, paddingTop: 12, gap: 16 },
  sheetCard: { borderRadius: 18, overflow: "hidden" },
  sheetChartCard: { padding: 16 },
});
