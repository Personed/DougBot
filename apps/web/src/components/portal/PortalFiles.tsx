import type { PortalCardFile, PortalCardReviewFile } from "@talos/client";
import { useArtifacts } from "@talos/client";
import { fileIcon, previewKindOfName } from "@talos/client/lib/files";
import { PORTAL_SEND_FILES } from "@talos/client/lib/portal";
import { Button, Checkbox, Chip, Dialog, DialogBody, DialogFooter, EmptyState, Icon, SearchField } from "@talos/ui";
import { type ReactNode, useDeferredValue, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useMaybeArtifactViewer } from "@/components/artifacts/ArtifactViewer";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { MediaViewerDialog, type MediaViewerItem } from "./MediaViewerDialog";

/** What a pick may be: pictures and videos (what goes for approval), or a picture alone (a reel's cover). */
type Accept = "media" | "image";
const fits = (name: string, accept: Accept) => {
  const kind = previewKindOfName(name);
  return accept === "image" ? kind === "image" : kind === "image" || kind === "video";
};

/** The list with the file at `i` one place up (-1) or down (+1). */
const moved = (files: PortalCardFile[], i: number, by: -1 | 1) => {
  const next = [...files];
  const [file] = next.splice(i, 1);
  if (file) next.splice(i + by, 0, file);
  return next;
};

/**
 * A form's group that isn't one control (a list of files with its button): the field's label over it, naming it, and
 * what is wrong with it under it. A `Field` wires one control of the form's height, which this is not.
 */
function FileGroup({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset brings the browser's own frame and legend placement
    <div className="portal-files" role="group" aria-labelledby={id}>
      <span className="ac-field__label" id={id}>
        {label}
      </span>
      {children}
      {error && (
        <p className="ac-field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * A file's face in a list of attachments: the server's thumbnail (a picture's copy or a video's first frame) when
 * available, else its kind's icon. The tile has its size before the picture arrives.
 */
function FileThumb({ file }: { file: PortalCardFile }) {
  const api = useApi();
  const { org } = useOrg();
  const kind = previewKindOfName(file.name);
  const hasThumb = kind === "image" || kind === "video";
  const [failedId, setFailedId] = useState<string | null>(null);
  const failed = failedId === file.id;
  const src = hasThumb ? api.artifacts.pictureUrl(org.id, file.id, { size: "thumb" }) : null;
  return (
    <span className="portal-files__thumb">
      {src && !failed ? (
        <>
          <img src={src} alt="" loading="lazy" onError={() => setFailedId(file.id)} />
          {kind === "video" && (
            <span className="portal-files__play" aria-hidden="true">
              <Icon name="play" size={14} />
            </span>
          )}
        </>
      ) : (
        <Icon name={fileIcon(file.name)} size={18} />
      )}
    </span>
  );
}

/**
 * The files that go up with a card or a send (ADR 9001), in the order a carousel shows them: each with its place
 * (up, down) and a way out, then "Add from the Drive". Only uploaded files of the workspace's Drive can go.
 * Clicking a media row (video or image) opens it in an in-place modal viewer; other file types keep their existing
 * open behavior.
 */
export function PortalFiles({
  label,
  files,
  onChange,
  error,
  max = PORTAL_SEND_FILES,
  preview = false,
  inReview = [],
  readOnly = false,
}: {
  label: string;
  files: PortalCardFile[];
  onChange: (files: PortalCardFile[]) => void;
  /** Why these files can't go as they are. */
  error?: string;
  max?: number;
  /** Attachments to look at (a card opened): each with its picture, small, and a way to open it. */
  preview?: boolean;
  /**
   * The card's pieces still in the team's Review (ADR 9001, addendum 2026-11-23): shown first, with their tag, to look
   * at only; the approved version joins the attachments by itself. One already among them is not repeated.
   */
  inReview?: PortalCardReviewFile[];
  /** View-only mode: hides add, reorder and remove controls while keeping attachment viewing enabled. */
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const { org } = useOrg();
  const [picking, setPicking] = useState(false);
  const [mediaIndex, setMediaIndex] = useState<number | null>(null);
  const viewer = useMaybeArtifactViewer();
  const attached = new Set(files.map((f) => f.id));
  const pending = inReview.filter((f) => f.status !== "approved" && !attached.has(f.id));
  const mediaItems = useMemo<MediaViewerItem[]>(() => {
    const out: MediaViewerItem[] = [];
    for (const file of [...pending, ...files]) {
      const kind = previewKindOfName(file.name);
      if (kind === "video") {
        out.push({ id: file.id, name: file.name, kind: "video", url: api.artifacts.fileUrl(org.id, file.id) });
      } else if (kind === "image") {
        out.push({
          id: file.id,
          name: file.name,
          kind: "image",
          url: api.artifacts.pictureUrl(org.id, file.id, { size: "view" }),
        });
      }
    }
    return out;
  }, [pending, files, api, org.id]);

  const openAttachment = (file: PortalCardFile, trigger: HTMLButtonElement) => {
    const idx = mediaItems.findIndex((m) => m.id === file.id);
    if (idx >= 0) {
      // Focus the trigger row first so the kit's Dialog captures it and returns focus here on close.
      trigger.focus();
      setMediaIndex(idx);
      return;
    }
    if (viewer) viewer.open(file.id);
    else window.open(api.artifacts.fileUrl(org.id, file.id), "_blank", "noopener,noreferrer");
  };

  const activeIndex = mediaIndex !== null && mediaIndex < mediaItems.length ? mediaIndex : null;
  const mediaLabels = useMemo(
    () => ({
      close: t("common.close"),
      previous: t("portal.detail.previousAttachment"),
      next: t("portal.detail.nextAttachment"),
      open: t("portal.detail.openInNewTab"),
      place: (index: number, count: number) => t("portal.detail.attachmentPlace", { index, count }),
    }),
    [t],
  );

  return (
    <FileGroup label={label} error={error}>
      {pending.length > 0 && (
        <ol className="portal-files__list">
          {pending.map((file) => (
            <li key={file.id} className="portal-files__row" data-preview>
              <button
                type="button"
                className="portal-files__open"
                aria-label={t("portal.detail.viewFile", { name: file.name })}
                onClick={(e) => openAttachment(file, e.currentTarget)}
              >
                <FileThumb file={file} />
                <span className="portal-files__name">{file.name}</span>
              </button>
              <span className="portal-files__acts">
                <Chip icon={file.status === "changes" ? "edit" : "waiting"} tone="waiting">
                  {t(`portal.teamReview.file.${file.status}`)}
                </Chip>
                {viewer && (
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    icon="external"
                    aria-label={t("portal.detail.openFile", { name: file.name })}
                    title={t("portal.detail.openFile", { name: file.name })}
                    onClick={() => viewer.open(file.id)}
                  />
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
      {files.length > 0 && (
        <ol className="portal-files__list">
          {files.map((file, i) => (
            <li key={file.id} className="portal-files__row" data-preview={preview || undefined}>
              <button
                type="button"
                className="portal-files__open"
                aria-label={t("portal.detail.viewFile", { name: file.name })}
                onClick={(e) => openAttachment(file, e.currentTarget)}
              >
                {preview ? <FileThumb file={file} /> : <Icon name={fileIcon(file.name)} size={16} />}
                <span className="portal-files__name">{file.name}</span>
              </button>
              <span className="portal-files__acts">
                {preview && viewer && (
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    icon="external"
                    aria-label={t("portal.detail.openFile", { name: file.name })}
                    title={t("portal.detail.openFile", { name: file.name })}
                    onClick={() => viewer.open(file.id)}
                  />
                )}
                {!readOnly && files.length > 1 && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="chevronUp"
                      aria-label={`${t("contextMenu.moveUp")}: ${file.name}`}
                      disabled={i === 0}
                      onClick={() => onChange(moved(files, i, -1))}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="chevronDown"
                      aria-label={`${t("contextMenu.moveDown")}: ${file.name}`}
                      disabled={i === files.length - 1}
                      onClick={() => onChange(moved(files, i, 1))}
                    />
                  </>
                )}
                {!readOnly && (
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    icon="close"
                    aria-label={t("common.removeName", { name: file.name })}
                    onClick={() => onChange(files.filter((f) => f.id !== file.id))}
                  />
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
      {!readOnly && files.length < max && (
        <Button icon="drive" onClick={() => setPicking(true)}>
          {t("portal.form.addFiles")}
        </Button>
      )}
      <DriveFilePicker
        open={picking}
        taken={files}
        room={max - files.length}
        onClose={() => setPicking(false)}
        onPick={(picked) => onChange([...files, ...picked])}
      />
      <MediaViewerDialog
        items={mediaItems}
        index={activeIndex}
        onIndexChange={setMediaIndex}
        onClose={() => setMediaIndex(null)}
        labels={mediaLabels}
      />
    </FileGroup>
  );
}

/** A reel's cover: one picture of the Drive, or none. */
export function PortalCover({
  label,
  cover,
  onChange,
}: {
  label: string;
  cover: PortalCardFile | null;
  onChange: (cover: PortalCardFile | null) => void;
}) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  return (
    <FileGroup label={label}>
      {cover ? (
        <ol className="portal-files__list">
          <li className="portal-files__row">
            <Icon name="image" size={16} />
            <span className="portal-files__name">{cover.name}</span>
            <span className="portal-files__acts">
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="close"
                aria-label={t("common.removeName", { name: cover.name })}
                onClick={() => onChange(null)}
              />
            </span>
          </li>
        </ol>
      ) : (
        <Button icon="image" onClick={() => setPicking(true)}>
          {t("portal.form.chooseCover")}
        </Button>
      )}
      <DriveFilePicker
        open={picking}
        accept="image"
        taken={[]}
        room={1}
        onClose={() => setPicking(false)}
        onPick={(picked) => onChange(picked[0] ?? null)}
      />
    </FileGroup>
  );
}

/**
 * The Drive's uploaded files to pick from, newest first, with a search: only pictures and videos show (what a
 * client approves), the ones already picked left out. `room`: how many more fit; with room for one, a press picks.
 */
function DriveFilePicker({
  open,
  accept = "media",
  taken,
  room,
  onClose,
  onPick,
}: {
  open: boolean;
  accept?: Accept;
  taken: PortalCardFile[];
  room: number;
  onClose: () => void;
  onPick: (files: PortalCardFile[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("portal.picker.title")}
      closeLabel={t("common.close")}
      width={600}
    >
      {open && <PickerBody accept={accept} taken={taken} room={room} onClose={onClose} onPick={onPick} />}
    </Dialog>
  );
}

function PickerBody({
  accept,
  taken,
  room,
  onClose,
  onPick,
}: {
  accept: Accept;
  taken: PortalCardFile[];
  room: number;
  onClose: () => void;
  onPick: (files: PortalCardFile[]) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [q, setQ] = useState("");
  const words = useDeferredValue(q.trim());
  const list = useArtifacts(org.id, { kind: "file", sort: "recent", ...(words ? { q: words } : {}) });
  const [picked, setPicked] = useState<PortalCardFile[]>([]);
  const has = new Set(taken.map((f) => f.id));
  const files = (list.artifacts ?? []).filter((a) => a.kind === "file" && !has.has(a.id) && fits(a.title, accept));
  const full = picked.length >= room;
  const toggle = (file: PortalCardFile, on: boolean) =>
    setPicked((now) => (on ? [...now.filter((f) => f.id !== file.id), file] : now.filter((f) => f.id !== file.id)));
  return (
    <>
      <DialogBody className="portal-pick">
        <SearchField
          size="sm"
          value={q}
          placeholder={t("portal.picker.search")}
          aria-label={t("portal.picker.search")}
          onChange={(e) => setQ(e.target.value)}
        />
        {list.isLoading && <LoadingList count={4} avatar={false} />}
        {list.isError && !list.artifacts && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
        {list.artifacts && files.length === 0 && (
          <EmptyState size="inline" icon="drive">
            {t("portal.picker.empty")}
          </EmptyState>
        )}
        {files.length > 0 && (
          <ul className="portal-pick__list">
            {files.map((a) => {
              const file = { id: a.id, name: a.title };
              const on = picked.some((f) => f.id === a.id);
              const boxId = `portal-pick-${a.id}`;
              return (
                <li key={a.id} className="portal-pick__row">
                  <Checkbox
                    id={boxId}
                    checked={on}
                    disabled={!on && full && room > 1}
                    onCheckedChange={(next) => (room === 1 && next ? setPicked([file]) : toggle(file, next))}
                  />
                  <label htmlFor={boxId} className="portal-pick__name">
                    <Icon name={fileIcon(a.title)} size={16} />
                    <span>{a.title}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {list.hasNextPage && (
          <Button size="sm" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {t("portal.picker.more")}
          </Button>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button
          variant="primary"
          disabled={picked.length === 0}
          onClick={() => {
            onPick(picked);
            onClose();
          }}
        >
          {t("portal.picker.add", { count: picked.length || 1 })}
        </Button>
      </DialogFooter>
    </>
  );
}
