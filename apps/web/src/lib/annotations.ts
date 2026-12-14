import type { PageAnnotation, PageRef, PageViewport } from "@talos/client/lib/page-ref";
import { useSyncExternalStore } from "react";

/**
 * Shared visual annotation composer state and canvas compositing helper
 * (docs/adr/doug-0087-browser-annotation-mode.md). Used both by the Chrome extension side panel (Part A) and by the
 * Agent Browser live card (Part B) so both feed the exact same `meta.page` + screenshot attachment flow.
 */

export interface PendingAnnotatedPage {
  page: PageRef;
  /** Composited JPEG screenshot with numbered bounding boxes `#1..#N`, uploaded on send via `api.artifacts.upload`. */
  screenshot: File | null;
  /** Object URL for previewing `screenshot` above the composer; revoked when replaced or dropped. */
  previewUrl: string | null;
}

let pending: PendingAnnotatedPage | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function revokePreview(entry: PendingAnnotatedPage | null) {
  if (entry?.previewUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(entry.previewUrl);
    } catch {
      // ignore in non-browser tests
    }
  }
}

export function setPendingAnnotatedPage(page: PageRef, screenshot: File | null = null) {
  revokePreview(pending);
  let previewUrl: string | null = null;
  if (screenshot && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    try {
      previewUrl = URL.createObjectURL(screenshot);
    } catch {
      previewUrl = null;
    }
  }
  pending = { page, screenshot, previewUrl };
  emit();
}

export function updatePendingPinNote(index: number, note: string) {
  if (!pending?.page.annotations) return;
  const trimmed = note.slice(0, 1000);
  const next = pending.page.annotations.map((pin) => (pin.index === index ? { ...pin, note: trimmed } : pin));
  pending = { ...pending, page: { ...pending.page, annotations: next } };
  emit();
}

export function removePendingPin(index: number) {
  if (!pending?.page.annotations) return;
  const remaining = pending.page.annotations
    .filter((pin) => pin.index !== index)
    .map((pin, i) => ({ ...pin, index: i + 1 }));
  if (remaining.length === 0) {
    dropPendingAnnotatedPage();
    return;
  }
  pending = { ...pending, page: { ...pending.page, annotations: remaining } };
  emit();
}

export function dropPendingAnnotatedPage() {
  if (!pending) return;
  revokePreview(pending);
  pending = null;
  emit();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => pending;

export function usePendingAnnotatedPage(): PendingAnnotatedPage | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** Short human-readable label for a pinned element (`<Component>`, `tag#id`, `tag.class`, or selector). */
export function annotationSummaryLabel(pin: PageAnnotation): string {
  if (pin.framework?.component) return `<${pin.framework.component}>`;
  if (pin.id) return `${pin.tag}#${pin.id}`;
  if (pin.classes?.length) return `${pin.tag}.${pin.classes[0]}`;
  if (pin.dataTestId) return `[data-testid="${pin.dataTestId}"]`;
  return pin.selector.length > 36 ? `${pin.selector.slice(0, 35)}…` : pin.selector;
}

/**
 * Composites bounding boxes and numbered badges `#1..#N` onto an HTML image (e.g. `LivePicture`'s `<img>` in
 * `BrowserCard`) and returns a JPEG Blob ready for `api.artifacts.upload`.
 */
export async function drawAnnotationsOnImage(
  img: HTMLImageElement,
  viewport: PageViewport,
  annotations: PageAnnotation[],
): Promise<Blob> {
  const maxSide = 1600;
  const rawW = img.naturalWidth || viewport.width;
  const rawH = img.naturalHeight || viewport.height;
  const down = Math.min(1, maxSide / Math.max(rawW, rawH));
  const cw = Math.max(1, Math.round(rawW * down));
  const ch = Math.max(1, Math.round(rawH * down));

  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");

  ctx.drawImage(img, 0, 0, cw, ch);
  const sx = cw / Math.max(1, viewport.width);
  const sy = ch / Math.max(1, viewport.height);
  const scale = Math.max(0.75, Math.min(2, (sx + sy) / 2));

  for (const pin of annotations) {
    const x = pin.rect.x * sx;
    const y = pin.rect.y * sy;
    const w = pin.rect.width * sx;
    const h = pin.rect.height * sy;
    if (w <= 0 || h <= 0) continue;

    ctx.save();
    ctx.fillStyle = "rgba(224, 79, 51, 0.14)";
    ctx.strokeStyle = "#e04f33";
    ctx.lineWidth = Math.max(2, 2.25 * scale);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);

    const radius = Math.round(13 * scale);
    const bx = Math.max(radius + 3, Math.min(cw - radius - 3, x));
    const by = Math.max(radius + 3, Math.min(ch - radius - 3, y));
    ctx.beginPath();
    ctx.arc(bx, by, radius, 0, Math.PI * 2);
    ctx.fillStyle = "#e04f33";
    ctx.fill();
    ctx.lineWidth = Math.max(2, 2 * scale);
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = `700 ${Math.round(12 * scale)}px Geist, -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(pin.index), bx, by + 0.5);
    ctx.restore();
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("canvas export failed"))), "image/jpeg", 0.82);
  });
}
