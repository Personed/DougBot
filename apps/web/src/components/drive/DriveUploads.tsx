import { fileIcon } from "@talos/client/lib/files";
import { Button, DougPeek, Icon, Spinner } from "@talos/ui";
import { type DragEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import type { UploadItem } from "@/components/artifacts/Upload";

/**
 * Drag files from the computer onto the Drive. `over` while something is
 * dragged over the page (a counter: children fire enter/leave too).
 */
export function useFileDrop(onFiles: (files: File[]) => void, enabled: boolean) {
  const [depth, setDepth] = useState(0);
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const props = enabled
    ? {
        onDragEnter: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setDepth((d) => d + 1);
        },
        onDragOver: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        },
        onDragLeave: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          setDepth((d) => Math.max(0, d - 1));
        },
        onDrop: (e: DragEvent) => {
          if (!hasFiles(e)) return;
          e.preventDefault();
          setDepth(0);
          const files = Array.from(e.dataTransfer?.files ?? []);
          if (files.length > 0) onFiles(files);
        },
      }
    : {};
  return { over: enabled && depth > 0, props };
}

/** The whole page while files are dragged over it. */
export function DropOverlay() {
  const { t } = useTranslation();
  return (
    <div className="drive-dropzone" aria-hidden="true">
      <div className="drive-dropzone__in">
        {/* The Doug peeks over the edge, his eyes on the file (docs/adr/doug-0060-animations.md, addendum 2026-11-30). */}
        <span className="drive-dropzone__doug">
          <DougPeek alert />
        </span>
        <b>{t("files.dropHint")}</b>
        <span>{t("drive.dropText")}</span>
      </div>
    </div>
  );
}

/** Glass card at the bottom: the batch being sent, file by file. */
export function UploadProgress({
  queue,
  busy = true,
  onRetry,
  onHide,
}: {
  queue: UploadItem[];
  busy?: boolean;
  onRetry?: () => void;
  onHide: () => void;
}) {
  const { t } = useTranslation();
  const hasFailed = !busy && queue.some((item) => item.status === "failed");
  const status = {
    waiting: t("drive.uploadWaiting"),
    sending: t("drive.uploadSending"),
    done: t("drive.uploadDone"),
    failed: t("drive.uploadFailed"),
  };
  return (
    <div className="drive-uploads" role="status">
      <div className="drive-uploads__head">
        {busy ? <Spinner /> : <Icon name="alert" size={16} />}
        <b>{t("drive.uploading", { count: queue.length })}</b>
        {hasFailed && onRetry && (
          <Button size="sm" variant="ghost" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="close"
          aria-label={t("drive.hideUploads")}
          title={t("drive.hideUploads")}
          onClick={onHide}
        />
      </div>
      <ul>
        {queue.map((item, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: one batch, in order (names may repeat)
          <li key={i} className="drive-uploads__row" data-status={item.status}>
            <Icon name={item.status === "done" ? "check" : fileIcon(item.name)} size={16} />
            <span className="drive-uploads__name">{item.name}</span>
            <span className="drive-uploads__status">{status[item.status]}</span>
            <span className="drive-uploads__track" aria-hidden="true">
              <i />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
