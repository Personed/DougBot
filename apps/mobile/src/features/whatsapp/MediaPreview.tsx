import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Modal,
  Pressable,
  Text as RNText,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { VideoPlayer } from "../files/VideoPlayer";
import { clockOf } from "./logic";
import { WA_FONT, WaGlyph } from "./look";
import { type OutgoingFile, outgoingNote, sizeText } from "./media-rules";
import { useWhatsAppWords } from "./words";

const WHITE = "#FFFFFF";
const DIM = "rgba(255,255,255,0.72)";
const LIME = "#D97706";
const INK = "#0A0A0A";
const THUMB = 56;

/**
 * What was picked, before it goes, as WhatsApp's preview: the photo or video large on black (a video plays), the row
 * of the rest to pick from or take out, one caption (it goes with the first, as WhatsApp's), "send as a document"
 * (full quality, as a file), and what WhatsApp will do with a video past 100 MB, said before it goes.
 */
export function MediaPreview({
  files,
  onClose,
  onSend,
}: {
  files: OutgoingFile[] | null;
  onClose: () => void;
  onSend: (files: OutgoingFile[], caption: string, asDocument: boolean) => void;
}) {
  const w = useWhatsAppWords();
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [list, setList] = useState<OutgoingFile[]>([]);
  const [at, setAt] = useState(0);
  const [caption, setCaption] = useState("");
  const [asDocument, setAsDocument] = useState(false);
  useEffect(() => {
    setList(files ?? []);
    setAt(0);
    setCaption("");
    setAsDocument(false);
  }, [files]);
  const shown = list[Math.min(at, list.length - 1)];
  const notes = list
    .map((f) => ({ f, note: outgoingNote(f) }))
    .filter((n): n is { f: OutgoingFile; note: "too_large" | "as_document" } => n.note !== null);
  const blocked = notes.some((n) => n.note === "too_large");
  const note = notes[0]
    ? notes[0].note === "too_large"
      ? w.preview.tooLarge(sizeText(notes[0].f.size, i18n.language))
      : asDocument
        ? null
        : w.preview.bigVideo(sizeText(notes[0].f.size, i18n.language))
    : null;
  const remove = (index: number) => {
    const next = list.filter((_, i) => i !== index);
    if (next.length === 0) {
      onClose();
      return;
    }
    setList(next);
    setAt((now) => Math.min(now, next.length - 1));
  };
  const stage = { width, height: Math.max(200, height - insets.top - insets.bottom - 240) };
  return (
    <Modal
      visible={files !== null}
      animationType="slide"
      presentationStyle="fullScreen"
      supportedOrientations={["portrait", "landscape"]}
      onRequestClose={onClose}
    >
      <View style={[styles.screen, { paddingTop: insets.top }]}>
        <View style={styles.top}>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.common.close")}
            hitSlop={8}
            style={styles.round}
          >
            <WaGlyph name="close" size={22} color={WHITE} weight={2} />
          </Pressable>
          <View style={styles.flex} />
          {shown ? (
            <Pressable
              onPress={() => remove(at)}
              accessibilityRole="button"
              accessibilityLabel={w.preview.remove}
              hitSlop={8}
              style={styles.round}
            >
              <WaGlyph name="trash" size={21} color={WHITE} weight={1.8} />
            </Pressable>
          ) : null}
        </View>
        <View style={[styles.stage, stage]}>
          {shown?.kind === "video" ? (
            <VideoPlayer key={shown.uri} source={{ uri: shown.uri }} name={shown.name} variant="inline" width={width} />
          ) : shown?.kind === "image" ? (
            <Image source={{ uri: shown.uri }} style={stage} contentFit="contain" />
          ) : shown ? (
            <View style={styles.doc}>
              <WaGlyph name="file" size={56} color={DIM} weight={1.4} />
              <RNText numberOfLines={2} style={styles.docName}>
                {shown.name}
              </RNText>
              <RNText style={styles.docSub}>
                {[shown.seconds ? clockOf(shown.seconds) : "", sizeText(shown.size, i18n.language)]
                  .filter(Boolean)
                  .join(" · ")}
              </RNText>
            </View>
          ) : null}
        </View>
        <KeyboardAvoidingView behavior="padding" style={styles.foot}>
          {list.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
              {list.map((f, i) => (
                <Pressable
                  key={f.uri}
                  onPress={() => setAt(i)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: i === at }}
                  accessibilityLabel={f.name}
                  style={[styles.thumb, i === at ? { borderColor: LIME } : null]}
                >
                  {f.kind === "image" ? (
                    <Image source={{ uri: f.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
                  ) : (
                    <WaGlyph name={f.kind === "video" ? "playBox" : "file"} size={24} color={WHITE} />
                  )}
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
          {note ? (
            <RNText accessibilityLiveRegion="polite" style={[styles.note, blocked ? styles.noteBad : null]}>
              {note}
            </RNText>
          ) : null}
          {list.some((f) => f.kind === "image" || f.kind === "video") ? (
            <Pressable
              onPress={() => setAsDocument((v) => !v)}
              accessibilityRole="switch"
              accessibilityState={{ checked: asDocument }}
              style={styles.toggle}
            >
              <View style={[styles.box, asDocument ? { backgroundColor: LIME, borderColor: LIME } : null]}>
                {asDocument ? <WaGlyph name="check" size={14} color={INK} weight={2.6} /> : null}
              </View>
              <View style={styles.flex}>
                <RNText style={styles.toggleText}>{w.preview.asDocument}</RNText>
                <RNText style={styles.toggleHint}>{w.preview.asDocumentHint}</RNText>
              </View>
            </Pressable>
          ) : null}
          <View style={[styles.compose, { paddingBottom: Math.max(insets.bottom, 10) }]}>
            <TextInput
              value={caption}
              onChangeText={setCaption}
              placeholder={w.preview.caption}
              placeholderTextColor={DIM}
              multiline
              maxLength={4096}
              style={styles.caption}
              accessibilityLabel={w.preview.caption}
            />
            <Pressable
              onPress={() => onSend(list, caption.trim(), asDocument)}
              disabled={blocked || list.length === 0}
              accessibilityRole="button"
              accessibilityLabel={w.preview.send(list.length)}
              style={({ pressed }) => [styles.send, { opacity: blocked ? 0.4 : pressed ? 0.85 : 1 }]}
            >
              <WaGlyph name="send" size={21} weight={2} color={INK} />
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#000" },
  top: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8, height: 52 },
  round: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  flex: { flex: 1, minWidth: 0 },
  stage: { alignItems: "center", justifyContent: "center" },
  doc: { alignItems: "center", gap: 8, paddingHorizontal: 32 },
  docName: { fontFamily: WA_FONT.s, fontSize: 16, color: WHITE, textAlign: "center" },
  docSub: { fontFamily: WA_FONT.r, fontSize: 13, color: DIM, fontVariant: ["tabular-nums"] },
  foot: { flex: 1, justifyContent: "flex-end" },
  strip: { gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  thumb: {
    width: THUMB,
    height: THUMB,
    borderRadius: 8,
    overflow: "hidden",
    borderWidth: 2,
    borderColor: "transparent",
    backgroundColor: "#1A1C1B",
    alignItems: "center",
    justifyContent: "center",
  },
  note: { fontFamily: WA_FONT.r, fontSize: 13.5, lineHeight: 19, color: DIM, paddingHorizontal: 16, paddingBottom: 6 },
  noteBad: { color: "#F2555A" },
  toggle: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, minHeight: 48 },
  box: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: DIM,
    alignItems: "center",
    justifyContent: "center",
  },
  toggleText: { fontFamily: WA_FONT.m, fontSize: 15, color: WHITE },
  toggleHint: { fontFamily: WA_FONT.r, fontSize: 12.5, color: DIM },
  compose: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 10, paddingTop: 6 },
  caption: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 11,
    paddingBottom: 11,
    fontFamily: WA_FONT.r,
    fontSize: 16,
    color: WHITE,
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  send: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: LIME,
  },
});
