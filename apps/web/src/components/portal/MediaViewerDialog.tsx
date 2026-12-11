import { fileIcon } from "@talos/client/lib/files";
import { Button, Dialog, DialogBody, Icon } from "@talos/ui";
import { useCallback, useEffect, useRef } from "react";
import "./media-viewer.css";

export interface MediaViewerItem {
  id: string;
  name: string;
  kind: "video" | "image" | "file";
  /** Server-served file URL (authenticated artifact route or client portal token route). */
  url: string;
  /** Optional poster image URL for a video attachment. */
  poster?: string | null;
}

export interface MediaViewerLabels {
  close: string;
  previous: string;
  next: string;
  open: string;
  place: (index: number, count: number) => string;
}

/**
 * In-place modal viewer for a portal card's or public post's media attachments, built on the kit's `Dialog` (focus
 * trap, Esc and outside-click close, focus returned to the trigger row). Plays videos with native controls and sound
 * on, fits images at original aspect, and steps through multiple attachments with buttons or Left/Right arrow keys.
 */
export function MediaViewerDialog({
  items,
  index,
  onIndexChange,
  onClose,
  labels,
}: {
  items: readonly MediaViewerItem[];
  /** Active attachment index in `items`; null closes the modal. */
  index: number | null;
  onIndexChange: (next: number) => void;
  onClose: () => void;
  labels: MediaViewerLabels;
}) {
  const open = index !== null && items[index] !== undefined;
  const item = open ? (items[index] as MediaViewerItem) : null;
  const many = items.length > 1;
  const hasPrev = open && index > 0;
  const hasNext = open && index < items.length - 1;
  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);

  const move = useCallback(
    (dir: -1 | 1) => {
      if (index === null) return;
      const next = index + dir;
      if (next < 0 || next >= items.length) return;
      const active = document.activeElement;
      onIndexChange(next);
      // If a navigation button hit the start or end and becomes disabled, move focus to the opposite one so it stays in the dialog.
      if (active === prevRef.current && next === 0) {
        requestAnimationFrame(() => nextRef.current?.focus());
      } else if (active === nextRef.current && next === items.length - 1) {
        requestAnimationFrame(() => prevRef.current?.focus());
      }
    },
    [index, items.length, onIndexChange],
  );

  useEffect(() => {
    if (!open || !many) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.target instanceof HTMLElement && e.target.matches("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      move(e.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, many, move]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={item?.name ?? ""}
      subtitle={many && index !== null ? labels.place(index + 1, items.length) : undefined}
      closeLabel={labels.close}
      width={960}
      className="portal-viewer"
      actions={
        item ? (
          <Button
            asChild
            size="sm"
            variant="ghost"
            iconOnly
            className="ac-btn--glyph"
            aria-label={labels.open}
            title={labels.open}
          >
            <a href={item.url} target="_blank" rel="noopener noreferrer">
              <Icon name="external" />
            </a>
          </Button>
        ) : undefined
      }
    >
      {item && (
        <DialogBody className="portal-viewer__body">
          <div className="portal-viewer__stage">
            {many && (
              <Button
                ref={prevRef}
                size="sm"
                iconOnly
                icon="chevronLeft"
                className="portal-viewer__nav portal-viewer__nav--prev"
                aria-label={labels.previous}
                title={labels.previous}
                disabled={!hasPrev}
                onClick={() => move(-1)}
              />
            )}
            <div className="portal-viewer__media">
              {item.kind === "video" ? (
                // biome-ignore lint/a11y/useMediaCaption: uploaded card attachments arrive as raw files without caption tracks
                <video
                  key={item.id}
                  className="portal-viewer__video"
                  src={item.url}
                  poster={item.poster ?? undefined}
                  controls
                  autoPlay
                  playsInline
                  preload="metadata"
                />
              ) : item.kind === "image" ? (
                <img key={item.id} className="portal-viewer__image" src={item.url} alt={item.name} />
              ) : (
                <div className="portal-viewer__fallback">
                  <Icon name={fileIcon(item.name)} size={20} />
                  <p className="portal-viewer__fallback-name">{item.name}</p>
                  <Button asChild>
                    <a href={item.url} target="_blank" rel="noopener noreferrer">
                      <Icon name="external" />
                      {labels.open}
                    </a>
                  </Button>
                </div>
              )}
            </div>
            {many && (
              <Button
                ref={nextRef}
                size="sm"
                iconOnly
                icon="chevronRight"
                className="portal-viewer__nav portal-viewer__nav--next"
                aria-label={labels.next}
                title={labels.next}
                disabled={!hasNext}
                onClick={() => move(1)}
              />
            )}
          </div>
        </DialogBody>
      )}
    </Dialog>
  );
}
