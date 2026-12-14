import type { Message } from "@talos/client";
import { cacheMessageMeta } from "@talos/client";
import { type SignatureRequest, type SignDocumentCard, signDocumentState } from "@talos/client/lib/action-cards";
import { errorText } from "@talos/client/lib/errors";
import {
  addPoint,
  exportScale,
  hasSignature,
  inkBox,
  type PadPoint,
  type PadStroke,
  pngBase64,
  SIGNATURE_INK,
  SIGNATURE_PEN,
  strokePath,
} from "@talos/client/lib/signature-pad";
import { Button, Dialog, DialogBody, DialogFooter, EventPillAction } from "@talos/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import { RequestDone, RequestOpen, useExpired } from "@/components/RequestCard";
import { useDirectory } from "@/hooks/useDirectory";
import { inlineWords } from "@/lib/markdown";
import "./sign-document.css";

/**
 * "Assinar" (`request_signature`, docs/adr/doug-0171-draw-to-sign.md) as a waiting pill: for the person it was asked
 * of, Assinar opens the white box and Não assinar answers no; anyone else reads whose signature it waits on. Once
 * signed it opens the signed PDF the server saved in the conversation's files; declined and expired say so.
 */
export function SignDocumentCardView({ message, card }: { message: Message; card: SignDocumentCard }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [drawing, setDrawing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passed = useExpired(card.request.until);
  const state = passed && card.request.state === "waiting" ? "expired" : signDocumentState(card, me.user.id);
  const name = card.request.file.title;
  const title = t("actionCard.sign_document.title", { name });
  // The card turns as soon as the server answers: the event that says the same may come a moment later.
  const turned = (request: SignatureRequest) =>
    cacheMessageMeta(qc, org.id, message.channelId, message.id, (meta) => {
      const was = (meta.actionCard ?? {}) as { params?: Record<string, unknown> };
      return { actionCard: { ...was, params: { ...(was.params ?? {}), request } } };
    });
  const decline = useMutation({
    meta: { silent: true },
    mutationFn: () => api.signatures.decline(org.id, card.request.id),
    onMutate: () => setError(null),
    onSuccess: turned,
    onError: (err) => setError(errorText(t, err)),
  });

  if (state === "signed") {
    const signed = card.request.signedFile;
    return (
      <RequestDone
        done
        label={title}
        action={
          signed ? (
            <EventPillAction
              onClick={() =>
                void navigate({ to: "/org/$orgId/drive", params: { orgId: org.id }, search: { artifact: signed.id } })
              }
            >
              {t("actionCard.sign_document.open")}
            </EventPillAction>
          ) : undefined
        }
      >
        {t("actionCard.sign_document.signed")}: <b>{name}</b>
      </RequestDone>
    );
  }
  if (state === "declined" || state === "expired") {
    return (
      <RequestDone done={false} label={title}>
        {t(state === "declined" ? "actionCard.sign_document.declined" : "actionCard.sign_document.expired", { name })}
      </RequestDone>
    );
  }
  const mine = state === "open";
  const signer = card.forUserId ? dir.memberById.get(card.forUserId)?.name : undefined;
  return (
    <>
      <RequestOpen
        mine={mine}
        icon="edit"
        label={title}
        action={
          mine ? (
            <>
              <EventPillAction onClick={() => decline.mutate()} disabled={decline.isPending}>
                {t("actionCard.sign_document.decline")}
              </EventPillAction>
              <EventPillAction primary onClick={() => setDrawing(true)} disabled={decline.isPending}>
                {t("actionCard.sign_document.sign")}
              </EventPillAction>
            </>
          ) : undefined
        }
        below={
          card.why || error || (!mine && signer) ? (
            <>
              {card.why && <p>{inlineWords(card.why)}</p>}
              {!mine && signer && <p>{t("actionCard.sign_document.waitingFor", { name: signer })}</p>}
              {error && (
                <p className="sign-card__error" role="alert">
                  {error}
                </p>
              )}
            </>
          ) : undefined
        }
      >
        {title}
      </RequestOpen>
      {mine && (
        <SignatureDialog
          open={drawing}
          title={title}
          requestId={card.request.id}
          onClose={() => setDrawing(false)}
          onSigned={(request) => {
            turned(request);
            setDrawing(false);
          }}
        />
      )}
    </>
  );
}

/** The white box: Limpar starts over, Assinar e enviar sends the drawing cut to its ink. */
function SignatureDialog({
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
  const { org } = useOrg();
  const api = useApi();
  const [strokes, setStrokes] = useState<PadStroke[]>([]);
  const [error, setError] = useState<string | null>(null);
  const sign = useMutation({
    meta: { silent: true },
    mutationFn: (png: string) =>
      api.signatures.sign(org.id, requestId, {
        png,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    onMutate: () => setError(null),
    onSuccess: (request) => {
      setStrokes([]);
      onSigned(request);
    },
    onError: (err) => setError(errorText(t, err)),
  });
  const ready = hasSignature(strokes);
  const send = () => {
    const png = signaturePng(strokes);
    if (png) sign.mutate(png);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && !sign.isPending && onClose()}
      title={title}
      description={t("actionCard.sign_document.hint")}
      closeLabel={t("common.close")}
      width={560}
      unsaved={strokes.length > 0}
    >
      <DialogBody>
        <SignaturePad strokes={strokes} onChange={setStrokes} disabled={sign.isPending} />
        {error && (
          <p className="sign-card__error" role="alert">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" onClick={() => setStrokes([])} disabled={strokes.length === 0 || sign.isPending}>
          {t("actionCard.sign_document.clear")}
        </Button>
        <Button type="button" variant="primary" onClick={send} disabled={!ready} loading={sign.isPending}>
          {t("actionCard.sign_document.send")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** Pointer drawing on a canvas the size of its box, sharp on any screen. Mouse, pen and finger alike. */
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
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef<PadPoint[] | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  const draw = useCallback(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const ratio = window.devicePixelRatio || 1;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, el.width, el.height);
    paintStrokes(ctx, live.current ? [...strokes, live.current] : strokes);
  }, [strokes]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      el.width = Math.round(box.width * ratio);
      el.height = Math.round(box.height * ratio);
      setSize({ width: box.width, height: box.height });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (size.width > 0) draw();
  }, [draw, size]);

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>): PadPoint => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };

  return (
    <div className="sign-pad" data-empty={strokes.length === 0 || undefined}>
      <canvas
        ref={canvas}
        className="sign-pad__canvas"
        role="img"
        aria-label={t("actionCard.sign_document.pad")}
        onPointerDown={(e) => {
          if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          live.current = [pointAt(e)];
          draw();
        }}
        onPointerMove={(e) => {
          if (!live.current) return;
          // Coalesced events keep a quick stroke's curve: one move event can carry several points.
          const coalesced = e.nativeEvent.getCoalescedEvents?.() ?? [];
          const events = coalesced.length > 0 ? coalesced : [e.nativeEvent];
          const box = e.currentTarget.getBoundingClientRect();
          let moved = false;
          for (const ev of events)
            moved = addPoint(live.current, { x: ev.clientX - box.left, y: ev.clientY - box.top }) || moved;
          if (moved) draw();
        }}
        onPointerUp={() => {
          if (!live.current) return;
          const done = live.current;
          live.current = null;
          onChange([...strokes, done]);
        }}
        onPointerCancel={() => {
          live.current = null;
          draw();
        }}
      />
      <span className="sign-pad__line" aria-hidden="true" />
      <span className="sign-pad__hint" aria-hidden="true">
        {t("actionCard.sign_document.placeholder")}
      </span>
    </div>
  );
}

function paintStrokes(ctx: CanvasRenderingContext2D, strokes: readonly PadStroke[]) {
  ctx.strokeStyle = SIGNATURE_INK;
  ctx.lineWidth = SIGNATURE_PEN;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of strokes) {
    const d = strokePath(s);
    if (d) ctx.stroke(new Path2D(d));
  }
}

/** The drawing alone, on a clear ground, cut to its ink: the server places it on the paper. */
function signaturePng(strokes: readonly PadStroke[]): string | null {
  const box = inkBox(strokes);
  if (!box) return null;
  const scale = exportScale(box);
  const out = document.createElement("canvas");
  out.width = Math.ceil(box.width * scale);
  out.height = Math.ceil(box.height * scale);
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(scale, 0, 0, scale, -box.x * scale, -box.y * scale);
  paintStrokes(ctx, strokes);
  return pngBase64(out.toDataURL("image/png"));
}
