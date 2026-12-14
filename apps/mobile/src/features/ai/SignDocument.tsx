import { ImageFormat, PaintStyle, Skia, StrokeCap, StrokeJoin } from "@shopify/react-native-skia";
import { cacheMessageMeta, type Message, useApi } from "@talos/client";
import { type SignatureRequest, type SignDocumentCard, signDocumentState } from "@talos/client/lib/action-cards";
import { errorText } from "@talos/client/lib/errors";
import {
  addPoint,
  exportScale,
  hasSignature,
  inkBox,
  type PadPoint,
  type PadStroke,
  SIGNATURE_INK,
  SIGNATURE_PEN,
  strokePath,
} from "@talos/client/lib/signature-pad";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type GestureResponderEvent, StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useOrg } from "@/providers/org";
import { Button, EventPillAction, EventPillText, Sheet, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { AskDone, AskWaiting } from "../chat/asks";
import { useDirectory, useMeId } from "../shared/hooks";

/**
 * The Sign card (`request_signature`, docs/adr/doug-0171-draw-to-sign.md), as on the web: for the person it was asked
 * of, Assinar opens a sheet with the white box and Não assinar answers no; anyone else reads whose signature it waits
 * on. Signed, it opens the signed PDF; declined or expired, one line.
 */
export function SignDocument({ message, card }: { message: Message; card: SignDocumentCard }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const meId = useMeId();
  const dir = useDirectory();
  const [drawing, setDrawing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = signDocumentState(card, meId);
  const name = card.request.file.title;
  const title = t("actionCard.sign_document.title", { name });
  const turned = (request: SignatureRequest) =>
    cacheMessageMeta(qc, orgId, message.channelId, message.id, (meta) => {
      const was = (meta.actionCard ?? {}) as { params?: Record<string, unknown> };
      return { actionCard: { ...was, params: { ...(was.params ?? {}), request } } };
    });
  const decline = useMutation({
    meta: { silent: true },
    mutationFn: () => api.signatures.decline(orgId, card.request.id),
    onMutate: () => setError(null),
    onSuccess: turned,
    onError: (err) => setError(errorText(t, err)),
  });

  if (state === "signed") {
    const signed = card.request.signedFile;
    return (
      <View>
        <AskDone
          done
          words={`${t("actionCard.sign_document.signed")}: ${name}`}
          actions={
            signed ? (
              <EventPillAction
                label={t("actionCard.sign_document.open")}
                onPress={() => router.push(`/file/${signed.id}` as never)}
              />
            ) : null
          }
        />
      </View>
    );
  }
  if (state === "declined" || state === "expired") {
    return (
      <View>
        <AskDone
          done={false}
          words={t(state === "declined" ? "actionCard.sign_document.declined" : "actionCard.sign_document.expired", {
            name,
          })}
        />
      </View>
    );
  }
  const mine = state === "open";
  const signer = card.forUserId ? (dir.memberById.get(card.forUserId)?.name ?? null) : null;
  return (
    <>
      <AskWaiting
        forMe={mine}
        mark="pen"
        words={title}
        actions={
          mine ? (
            <>
              <EventPillAction
                key="no"
                label={t("actionCard.sign_document.decline")}
                onPress={() => decline.mutate()}
                loading={decline.isPending}
              />
              <EventPillAction
                key="sign"
                primary
                label={t("actionCard.sign_document.sign")}
                onPress={() => setDrawing(true)}
                disabled={decline.isPending}
              />
            </>
          ) : null
        }
        below={
          card.why || error || (!mine && signer) ? (
            <EventPillText>
              {card.why ? <Text variant="footnote">{card.why}</Text> : null}
              {!mine && signer ? (
                <Text variant="footnote" tone="muted">
                  {t("actionCard.sign_document.waitingFor", { name: signer })}
                </Text>
              ) : null}
              {error ? (
                <Text variant="footnote" tone="danger" accessibilityRole="alert">
                  {error}
                </Text>
              ) : null}
            </EventPillText>
          ) : null
        }
      />
      {mine ? (
        <SignSheet
          open={drawing}
          title={title}
          requestId={card.request.id}
          onClose={() => setDrawing(false)}
          onSigned={(request) => {
            turned(request);
            setDrawing(false);
          }}
        />
      ) : null}
    </>
  );
}

function SignSheet({
  open,
  title,
  requestId,
  onClose,
  onSigned,
}: {
  open: boolean;
  title: string;
  requestId: string;
  onClose: () => void;
  onSigned: (request: SignatureRequest) => void;
}) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const api = useApi();
  const [strokes, setStrokes] = useState<PadStroke[]>([]);
  const [error, setError] = useState<string | null>(null);
  const sign = useMutation({
    meta: { silent: true },
    mutationFn: (png: string) =>
      api.signatures.sign(orgId, requestId, { png, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    onMutate: () => setError(null),
    onSuccess: (request) => {
      setStrokes([]);
      onSigned(request);
    },
    onError: (err) => setError(errorText(t, err)),
  });
  const send = () => {
    const png = signaturePng(strokes);
    if (png) sign.mutate(png);
  };
  return (
    <Sheet open={open} onClose={() => !sign.isPending && onClose()} solid>
      <View style={styles.sheet}>
        <Text variant="title" tone="ink">
          {title}
        </Text>
        <Text variant="footnote" tone="muted">
          {t("actionCard.sign_document.hint")}
        </Text>
        <SignaturePad strokes={strokes} onChange={setStrokes} disabled={sign.isPending} />
        {error ? (
          <Text variant="footnote" tone="danger" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
        <View style={styles.actions}>
          <View style={styles.action}>
            <Button
              variant="secondary"
              label={t("actionCard.sign_document.clear")}
              onPress={() => setStrokes([])}
              disabled={strokes.length === 0 || sign.isPending}
            />
          </View>
          <View style={styles.action}>
            <Button
              variant="primary"
              label={t("actionCard.sign_document.send")}
              onPress={send}
              disabled={!hasSignature(strokes)}
              loading={sign.isPending}
            />
          </View>
        </View>
      </View>
    </Sheet>
  );
}

/**
 * The white box, drawn with a finger: it takes the touch as soon as it starts and keeps it, so the sheet neither
 * scrolls nor slides away under a stroke.
 */
function SignaturePad({
  strokes,
  onChange,
  disabled,
}: {
  strokes: PadStroke[];
  onChange: (strokes: PadStroke[]) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const live = useRef<PadPoint[] | null>(null);
  const [, redraw] = useState(0);
  const at = (e: GestureResponderEvent): PadPoint => ({ x: e.nativeEvent.locationX, y: e.nativeEvent.locationY });
  const shown = live.current ? [...strokes, live.current] : strokes;
  return (
    <View
      style={styles.pad}
      accessible
      accessibilityLabel={t("actionCard.sign_document.pad")}
      onStartShouldSetResponder={() => !disabled}
      onMoveShouldSetResponder={() => !disabled}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e) => {
        live.current = [at(e)];
        redraw((n) => n + 1);
      }}
      onResponderMove={(e) => {
        if (live.current && addPoint(live.current, at(e))) redraw((n) => n + 1);
      }}
      onResponderRelease={() => {
        const done = live.current;
        live.current = null;
        if (done) onChange([...strokes, done]);
      }}
      onResponderTerminate={() => {
        live.current = null;
        redraw((n) => n + 1);
      }}
    >
      <View style={styles.line} pointerEvents="none" />
      {shown.length === 0 ? (
        <Text variant="footnote" style={styles.hint} pointerEvents="none">
          {t("actionCard.sign_document.placeholder")}
        </Text>
      ) : null}
      <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
        {shown.map((s, i) => (
          <Path
            // biome-ignore lint/suspicious/noArrayIndexKey: strokes only grow at the end and clear all at once.
            key={i}
            d={strokePath(s)}
            stroke={SIGNATURE_INK}
            strokeWidth={SIGNATURE_PEN}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        ))}
      </Svg>
    </View>
  );
}

/** The drawing alone on a clear ground, cut to its ink, as a PNG's base64: the server places it on the paper. */
function signaturePng(strokes: readonly PadStroke[]): string | null {
  const box = inkBox(strokes);
  if (!box) return null;
  const scale = exportScale(box);
  const surface = Skia.Surface.Make(Math.ceil(box.width * scale), Math.ceil(box.height * scale));
  if (!surface) return null;
  const canvas = surface.getCanvas();
  canvas.scale(scale, scale);
  canvas.translate(-box.x, -box.y);
  const paint = Skia.Paint();
  paint.setColor(Skia.Color(SIGNATURE_INK));
  paint.setStyle(PaintStyle.Stroke);
  paint.setStrokeWidth(SIGNATURE_PEN);
  paint.setStrokeCap(StrokeCap.Round);
  paint.setStrokeJoin(StrokeJoin.Round);
  paint.setAntiAlias(true);
  for (const s of strokes) {
    const path = Skia.Path.MakeFromSVGString(strokePath(s));
    if (path) canvas.drawPath(path, paint);
  }
  surface.flush();
  return surface.makeImageSnapshot().encodeToBase64(ImageFormat.PNG, 100) || null;
}

const styles = StyleSheet.create({
  sheet: { gap: 12, paddingHorizontal: 16, paddingBottom: 16 },
  // White paper and dark ink in both themes: it stands for the page the signature goes on.
  pad: {
    width: "100%",
    aspectRatio: 1.6,
    borderRadius: 16,
    backgroundColor: "#fff",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(23, 23, 22, 0.18)",
    overflow: "hidden",
  },
  line: {
    position: "absolute",
    left: 24,
    right: 24,
    bottom: "28%",
    height: 1,
    backgroundColor: "rgba(23, 23, 22, 0.18)",
  },
  hint: { position: "absolute", left: 24, bottom: "31%", color: "#6b6b66" },
  actions: { flexDirection: "row", gap: 8 },
  action: { flex: 1 },
});
