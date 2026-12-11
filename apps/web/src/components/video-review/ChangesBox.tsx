import { VIDEO_REVIEW_NOTE_KINDS, type VideoReviewNoteKind } from "@talos/client";
import { Button, Textarea } from "@talos/ui";
import { type ClipboardEvent, useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AttachEditor, type Attachments, carries, dropped } from "./Attachments";
import { RecordingLevel } from "./RecordingLevel";
import type { NoteRecorder } from "./recorder";
import { frameCode, type ReviewWords, timecode } from "./words";

/** Where the box's note goes: a point (or a stretch) of the video; null, the whole video. */
export interface ChangesAt {
  atMs: number;
  endMs: number | null;
  kind: VideoReviewNoteKind | null;
}

/**
 * "Pedir mudanças" (doug-0012, addendum 2026-11-27): the one box for what changes. Typed, or said with one tap on the
 * microphone (its live wave beside it), with a photo, a clip or a link if wanted; at the second the picture was tapped,
 * or about the whole video. "Enviar mudanças" sends it with every note of this version; "Salvar e continuar" keeps it
 * as a note and goes back to the video. The editor's tools add what it's about and the stretch's end. Esc closes it.
 */
export function ChangesBox({
  w,
  at,
  fps,
  tools,
  text,
  onText,
  files,
  recorder,
  transcribing,
  saving,
  sending,
  canSave,
  canSend,
  onKind,
  onMark,
  onPaste,
  onDropFiles,
  onTalk,
  onSave,
  onSend,
  onClose,
}: {
  w: ReviewWords;
  at: ChangesAt | null;
  fps: number;
  tools: boolean;
  text: string;
  onText: (text: string) => void;
  files: Attachments;
  recorder: NoteRecorder;
  transcribing: boolean;
  saving: boolean;
  sending: boolean;
  canSave: boolean;
  canSend: boolean;
  onKind: (kind: VideoReviewNoteKind) => void;
  onMark: () => void;
  onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  onDropFiles: (files: File[], links: string[]) => void;
  onTalk: () => void;
  onSave: () => void;
  onSend: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const box = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const atMs = at?.atMs ?? null;
  // Opened, or moved to another second: in sight, and ready. With a mouse the field takes the keys; on a touch screen
  // the box takes the focus instead, so no keyboard covers the microphone, one tap away.
  useEffect(() => {
    void atMs;
    box.current?.scrollIntoView?.({ block: "nearest" });
    const touch = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    (touch ? box.current : field.current)?.focus({ preventScroll: true });
  }, [atMs]);
  const where =
    at === null
      ? t("reviewHome.askWhole")
      : t("reviewHome.askAt", {
          time:
            at.endMs !== null
              ? `${tools ? frameCode(at.atMs, fps) : timecode(at.atMs)}–${tools ? frameCode(at.endMs, fps) : timecode(at.endMs)}`
              : tools
                ? frameCode(at.atMs, fps)
                : timecode(at.atMs),
        });
  return (
    <section
      ref={box}
      className="vr-ask"
      aria-labelledby={titleId}
      tabIndex={-1}
      onDragOver={(e) => {
        if (!carries(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(e) => {
        e.preventDefault();
        const { files: dropped_, links } = dropped(e.dataTransfer);
        onDropFiles(dropped_, links);
      }}
    >
      <div className="vr-ask__head">
        <h2 id={titleId} className="vr-notes__title">
          {t("reviewHome.askTitle")}
        </h2>
        <span className="vr-ask__where">{where}</span>
        <Button
          size="sm"
          variant="ghost"
          icon="close"
          iconOnly
          aria-label={w.cancel}
          disabled={recorder.recording}
          onClick={onClose}
        />
      </div>
      {tools && at && (
        <fieldset className="vr-kinds" aria-label={w.kindLabel}>
          {VIDEO_REVIEW_NOTE_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              className="vr-kind"
              aria-pressed={at.kind === kind}
              onClick={() => onKind(kind)}
            >
              {w.kinds[kind]}
            </button>
          ))}
        </fieldset>
      )}
      <Textarea
        ref={field}
        value={text}
        rows={3}
        aria-labelledby={titleId}
        placeholder={at?.kind === "broll" ? w.brollPlaceholder : t("reviewHome.askPlaceholder")}
        onChange={(e) => onText(e.target.value)}
        onPaste={onPaste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSend();
          }
        }}
      />
      <div className="vr-ask__row">
        <Button
          size="sm"
          variant={recorder.recording ? "danger" : "default"}
          icon={recorder.recording ? "stop" : "mic"}
          loading={transcribing}
          onClick={onTalk}
        >
          {transcribing ? w.transcribing : recorder.recording ? w.stop : w.talk}
        </Button>
        <RecordingLevel recorder={recorder} />
        {tools && at && (
          <Button size="sm" icon="flag" onClick={onMark}>
            {at.endMs !== null ? w.remark : w.markEnd}
          </Button>
        )}
      </div>
      <AttachEditor at={files} w={w} />
      <div className="vr-ask__acts">
        {canSave && (
          <Button loading={saving} disabled={recorder.recording} onClick={onSave}>
            {t("reviewHome.keepNote")}
          </Button>
        )}
        <Button variant="primary" icon="send" disabled={!canSend} loading={sending} onClick={onSend}>
          {t("reviewHome.sendChanges")}
        </Button>
      </div>
    </section>
  );
}
