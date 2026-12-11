import { type ArtifactDetail, useApi } from "@talos/client";
import { usePreviewGivesWay, VIEW_WAIT_MS } from "@talos/client/lib/preview-wait";
import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  PixelRatio,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { Text } from "@/ui";
import { useColors, useOrgId } from "../shared/hooks";
import { pdfPage, pdfPages } from "./device-files";
import { localCopy } from "./source";
import { ZoomableImage } from "./ZoomableImage";

/** A page is drawn at most this wide on the list, and this wide once opened to zoom. */
const LIST_PX = 1440;
const ZOOM_PX = 2400;
const GAP = 8;

/**
 * A PDF on Android, whose web view draws none: the app draws its pages itself (modules/device-files), one under the
 * other. A tap opens that page to zoom; a tap there, a drag or Back returns to the list. `onFailed`: a PDF the phone
 * can't read (a password, a broken file), which the screen then shows as its card.
 */
export function PdfPages({ detail, onFailed }: { detail: ArtifactDetail; onFailed: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const c = useColors();
  const window = useWindowDimensions();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [open, setOpen] = useState<number | null>(null);
  const pdf = useQuery({
    queryKey: ["org", orgId, "artifacts", "pdf-pages", detail.id, detail.shownVersion] as const,
    queryFn: async () => {
      const { uri } = await localCopy(api, orgId, detail, "view");
      return { uri, pages: await pdfPages(uri) };
    },
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: 1,
  });
  // A PDF the phone can't read, or one whose pages keep not coming: the file's card (`usePreviewGivesWay`).
  const failed = usePreviewGivesWay(!pdf.data, pdf.isError || pdf.data?.pages.length === 0, VIEW_WAIT_MS);
  useEffect(() => {
    if (failed) onFailed();
  }, [failed, onFailed]);
  useEffect(() => {
    if (open === null) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      setOpen(null);
      return true;
    });
    return () => sub.remove();
  }, [open]);
  const data = pdf.data;
  const width = size.width || window.width;
  const count = data?.pages.length ?? 0;

  return (
    <View
      style={[styles.fill, { backgroundColor: c.sunken }]}
      onLayout={(e) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
    >
      {data && size.width > 0 ? (
        <FlatList
          data={data.pages}
          keyExtractor={(_, i) => String(i)}
          initialNumToRender={2}
          windowSize={5}
          maxToRenderPerBatch={2}
          contentContainerStyle={styles.list}
          renderItem={({ item: ratio, index }) => (
            <Pressable
              onPress={() => setOpen(index)}
              accessibilityRole="imagebutton"
              accessibilityLabel={t("mobile.files.pageOf", { index: index + 1, count })}
              style={[styles.sheet, { width, height: Math.round(width * ratio) }]}
            >
              <Page uri={data.uri} index={index} px={Math.min(LIST_PX, Math.round(PixelRatio.get() * width))} />
            </Pressable>
          )}
        />
      ) : (
        <View style={styles.center}>
          <ActivityIndicator color={c.faint} />
        </View>
      )}
      {data && open !== null ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: c.sunken }]}>
          <OpenPage uri={data.uri} index={open} width={size.width} height={size.height} onClose={() => setOpen(null)} />
          <View pointerEvents="none" style={styles.place}>
            <Text variant="caption" tone="muted">
              {t("mobile.files.place", { index: open + 1, count })}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

function usePage(uri: string, index: number, px: number) {
  return useQuery({
    queryKey: ["pdf-page", uri, index, px] as const,
    queryFn: () => pdfPage(uri, index, px),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
  });
}

function Page({ uri, index, px }: { uri: string; index: number; px: number }) {
  const page = usePage(uri, index, px);
  return page.data ? (
    <Image source={{ uri: page.data }} style={StyleSheet.absoluteFill} contentFit="contain" />
  ) : page.isError ? null : (
    <View style={styles.center}>
      <ActivityIndicator />
    </View>
  );
}

function OpenPage({
  uri,
  index,
  width,
  height,
  onClose,
}: {
  uri: string;
  index: number;
  width: number;
  height: number;
  onClose: () => void;
}) {
  const drag = useSharedValue(0);
  const page = usePage(uri, index, ZOOM_PX);
  const failed = page.isError;
  useEffect(() => {
    if (failed) onClose();
  }, [failed, onClose]);
  return page.data ? (
    <ZoomableImage
      uri={page.data}
      headers={{}}
      cacheKey={page.data}
      width={width}
      height={height}
      drag={drag}
      onZoomChange={() => undefined}
      onTap={onClose}
      onDismiss={onClose}
    />
  ) : (
    <View style={styles.center}>
      <ActivityIndicator />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { gap: GAP, paddingBottom: 24 },
  // Paper: a page is white in both themes.
  sheet: { backgroundColor: "#FFFFFF" },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  place: { position: "absolute", left: 0, right: 0, bottom: 8, alignItems: "center" },
});
