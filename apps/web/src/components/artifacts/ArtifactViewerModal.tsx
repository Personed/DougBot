import type { ArtifactContent, ArtifactDetail } from "@talos/client";
import {
  isLiveFileKind,
  useArtifact,
  useArtifactBlob,
  useArtifactVersions,
  useChannels,
  useSaveArtifact,
} from "@talos/client";
import { artifactText, KIND_ICON } from "@talos/client/lib/artifacts";
import { errorText } from "@talos/client/lib/errors";
import { fileIcon, formatBytes, isPreviewImage, previewKind } from "@talos/client/lib/files";
import { keepWhole, relativeTime } from "@talos/client/lib/format";
import {
  Alert,
  Button,
  Chip,
  cx,
  DetailsDialog,
  Field,
  FormActions,
  Icon,
  Input,
  Locked,
  Menu,
  MenuItem,
} from "@talos/ui";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { openLivePage } from "@/components/live/open";
import { SaveAsApp } from "@/components/local-apps/SaveAsApp";
import { useOrg } from "@/components/org-context";
import { useLocalAppsOn } from "@/components/SidebarSetup";
import { useMatchMedia } from "@/hooks/useMatchMedia";
import { copyText } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import { ArtifactMoreMenu, type DownloadFormat, useArtifactDownload, useDeleteArtifact } from "./ArtifactActions";
import { useAuthorName, type ViewerItem } from "./ArtifactViewer";
import { ImageLightbox } from "./ImageLightbox";
import { useFileShare } from "./ShareDialog";
import { UploadButton, useDriveUpload } from "./Upload";
import { ArtifactContentView, TableEditor } from "./views";

const SHEET_QUERY = "(max-width: 640px)";

export function ArtifactViewer({
  id,
  version,
  set,
  details = false,
  onVersion,
  onMove,
  onClose,
}: {
  id: string;
  version?: number | undefined;
  /** A picture opens with its details beside it (Mídia). */
  details?: boolean | undefined;
  /** The pictures it moves through (`ImageSet`): ‹ and › on the stage's sides, ← and →, a swipe, "2 de 4". */
  set?: ViewerItem[] | undefined;
  onVersion: (version: number | undefined) => void;
  onMove: (item: ViewerItem) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const authorName = useAuthorName();
  const localAppsOn = useLocalAppsOn();
  const channels = useChannels(org.id);
  const query = useArtifact(org.id, id, version);
  const [editing, setEditing] = useState(false);
  const remover = useDeleteArtifact(onClose);
  const a = query.data;
  const navigate = useNavigate();
  const search = useRouterState({ select: (s) => s.location.search }) as Record<string, unknown>;
  const searchArtifact = search.artifact;
  // Opened before its kind was known (a link, a notification): a live file goes to its own page (ADR 0196 §9), in
  // place of the Drive's link to it when that is what opened it.
  const liveId = a && isLiveFileKind(a.kind) ? a.id : null;
  useEffect(() => {
    if (!liveId) return;
    onClose();
    openLivePage(navigate, org.id, liveId, { version, replace: searchArtifact === liveId });
  }, [liveId, onClose, navigate, org.id, version, searchArtifact]);
  const channel = a?.channelId ? channels.data?.find((c) => c.id === a.channelId) : undefined;
  const old = a ? a.shownVersion < a.version : false;
  const uploader = useDriveUpload((saved) => {
    toast.show(t("artifacts.saved", { version: saved.version }));
    onVersion(undefined);
  });
  const downloads = useArtifactDownload();
  const share = useFileShare();
  const save = (format?: DownloadFormat) => {
    if (a) void downloads.save(a, format, a.shownVersion, a.content);
  };
  const download = () => save();
  const formats = a ? downloads.formats(a.kind) : [];
  // The whole text of what's shown (a text or code file, a document, a page's source), copied in one click.
  const text = a && !editing ? artifactText(a.content) : undefined;
  // A table is saved whole as a new version; a document is a live file edited on its own page (ADR 0200).
  const canEditNow = Boolean(a?.canEdit && !old && !editing && a?.kind === "table");
  const canSaveApp = Boolean(
    localAppsOn &&
      a &&
      (a.kind === "html" || (a.content.kind === "block" && !a.content.spec && Boolean(a.content.html?.trim()))),
  );
  // A snapshot (a screenshot, a photo) has no versions: no history beside it, no "Enviar nova versão" (ADR 0019).
  const versioned = a?.versioned !== false;
  const canUploadVersion = Boolean(a?.canEdit && !old && a?.kind === "file" && versioned);
  // A picture or a video takes the whole viewer: its versions open beside it only when asked.
  const image =
    a?.content.kind === "file" && (previewKind(a.content.contentType) === "video" || isPreviewImage(a.content));
  const [versionsOpen, setVersionsOpen] = useState(false);
  const sideVersions = versioned && (!image || versionsOpen);
  const focusVersions = () =>
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".artifact-viewer__versions button")?.focus());
  // Each action's words: on a phone its icon alone (the words stay its name), so the title keeps room to read.
  const words = (text: string) => <span className="artifact-action__label">{text}</span>;
  // Where this picture is among its message's, and the ones beside it.
  const at = set ? set.findIndex((i) => i.id === id) : -1;
  const prev = at > 0 ? set?.[at - 1] : undefined;
  const next = at >= 0 ? set?.[at + 1] : undefined;
  const [moved, setMoved] = useState<"prev" | "next" | null>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const move = (dir: 1 | -1) => {
    const item = dir === 1 ? next : prev;
    if (!item) return;
    flushSync(() => {
      setMoved(dir === 1 ? "next" : "prev");
      onMove(item);
    });
    // The focus stays in the viewer: what had it left with the old picture (its stage, or the button that ran out at
    // the first or the last one), so it goes to a button that moves on.
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const [ahead, back] = dir === 1 ? [nextRef, prevRef] : [prevRef, nextRef];
    (ahead.current ?? back.current)?.focus();
  };
  // A tile of the strip: straight to that one, the way the picture leaves following the order.
  const jump = (item: ViewerItem) => {
    const to = set?.findIndex((i) => i.id === item.id) ?? -1;
    if (to < 0 || to === at) return;
    flushSync(() => {
      setMoved(to > at ? "next" : "prev");
      onMove(item);
    });
  };
  const moveRef = useRef(move);
  moveRef.current = move;
  const many = at >= 0;
  // "2 de 4": beside Baixar, or leading the line under the title on a phone's sheet.
  const place = many && set ? t("files.nav.place", { index: at + 1, count: set.length }) : null;
  const sheet = useMatchMedia(SHEET_QUERY);
  // ← and → wherever the focus is in the viewer; a zoomed picture takes them first, to move around in it.
  useEffect(() => {
    if (!many) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (!viewerRef.current?.closest('[role="dialog"]')?.contains(e.target as Node)) return;
      e.preventDefault();
      moveRef.current(e.key === "ArrowRight" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [many]);
  const actions = a && (
    <>
      {place && !sheet && (
        <span className="artifact-sheet__place tabular" aria-live="polite">
          {place}
        </span>
      )}
      {a.kind === "file" ? (
        <Button
          size="sm"
          variant="ghost"
          icon="download"
          className="artifact-download"
          title={t("artifacts.download")}
          onClick={download}
        >
          {words(t("artifacts.download"))}
        </Button>
      ) : (
        <Menu
          align="end"
          label={t("artifacts.downloadMenu")}
          trigger={
            <Button
              size="sm"
              variant="ghost"
              icon="download"
              className="artifact-download"
              title={t("artifacts.downloadMenu")}
            >
              {words(t("artifacts.downloadMenu"))}
            </Button>
          }
        >
          {formats.map((f) => (
            <MenuItem key={f.key} icon={f.icon} onSelect={() => save(f.format)}>
              {f.label}
            </MenuItem>
          ))}
        </Menu>
      )}
      {a.inDrive !== false && (
        <Button
          size="sm"
          variant="ghost"
          icon="personAdd"
          className="artifact-share"
          title={t("share.button")}
          onClick={() => share.open(a)}
        >
          {words(t("share.button"))}
        </Button>
      )}
      {text && (
        <Button
          size="sm"
          variant="ghost"
          icon="copy"
          className="artifact-copy"
          title={t("contextMenu.copyText")}
          onClick={() => void copyText(text, () => toast.show(t("contextMenu.textCopied")))}
        >
          {words(t("contextMenu.copyText"))}
        </Button>
      )}
      {canUploadVersion && (
        <UploadButton
          variant="ghost"
          labelClassName="artifact-action__label"
          label={uploader.busy ? t("files.uploadingVersion") : t("files.uploadVersion")}
          busy={uploader.busy}
          onFiles={(files) => void uploader.upload(files.slice(0, 1), { artifactId: a.id })}
        />
      )}
      {canSaveApp && a && (
        <SaveAsApp
          orgId={org.id}
          artifactId={a.id}
          onSaved={(saved) => {
            onClose();
            void navigate({ to: "/org/$orgId/apps/$appId", params: { orgId: org.id, appId: saved.id } });
          }}
        />
      )}
      {canEditNow && (
        <Button
          size="sm"
          variant="ghost"
          icon="edit"
          className="artifact-edit"
          title={t("artifacts.edit")}
          onClick={() => setEditing(true)}
        >
          {words(t("artifacts.edit"))}
        </Button>
      )}
      {image && versioned && (
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="waiting"
          aria-label={t("artifacts.history")}
          title={t("artifacts.history")}
          aria-pressed={versionsOpen}
          onClick={() => setVersionsOpen(!versionsOpen)}
        />
      )}
      <ArtifactMoreMenu
        artifact={a}
        onVersions={
          versioned
            ? () => {
                setVersionsOpen(true);
                focusVersions();
              }
            : undefined
        }
        onDelete={() => remover.ask(a)}
      />
    </>
  );
  // On its way to its own page.
  if (liveId) return null;
  // A picture or a clip opens as a gallery shows it, the file first (`ImageLightbox`).
  if (image && a && a.content.kind === "file") {
    const video = previewKind(a.content.contentType) === "video";
    return (
      <ImageLightbox
        artifact={a}
        picture={video ? null : api.artifacts.pictureUrl(org.id, a.id, { version: a.shownVersion, size: "view" })}
        video={video}
        details={details}
        set={many ? set : undefined}
        at={at}
        viewerRef={viewerRef}
        moved={moved}
        prevRef={prevRef}
        nextRef={nextRef}
        onMove={move}
        onJump={jump}
        onDownload={download}
        onShare={a.inDrive !== false ? () => share.open(a) : null}
        onClose={onClose}
        notes={
          old && (
            <div className="row lightbox__old" role="status">
              <span className="small">{t("artifacts.viewing", { version: a.shownVersion, latest: a.version })}</span>
              <Button size="sm" onClick={() => onVersion(undefined)}>
                {t("artifacts.backToLatest")}
              </Button>
            </div>
          )
        }
        content={
          // A picture of the set starts afresh: fitted, its zoom gone.
          <ArtifactContentView
            key={a.id}
            content={a.content}
            title={a.title}
            source={{ id: a.id, version: a.shownVersion, currentVersion: a.version, agentId: a.createdBy.id }}
            onSwipe={many ? move : undefined}
            onPull={onClose}
          />
        }
        preload={set?.map((item, i) =>
          Math.abs(i - at) <= PRELOAD_AHEAD ? (
            <Preload key={item.id} item={item} bytes={item === prev || item === next} />
          ) : null,
        )}
        versions={versioned && a.version > 1 ? <Versions artifact={a} onVersion={onVersion} /> : null}
        more={<ArtifactMoreMenu artifact={a} onDelete={() => remover.ask(a)} />}
        dialogs={
          <>
            {remover.dialog}
            {share.dialog}
          </>
        }
      />
    );
  }
  return (
    <DetailsDialog
      open
      size="xl"
      fill={image}
      onOpenChange={(o) => !o && onClose()}
      closeLabel={t("artifacts.close")}
      className={image ? "artifact-sheet artifact-sheet--image" : "artifact-sheet"}
      title={
        a ? (
          <span className="artifact-sheet__title" title={a.title}>
            {a.title}
          </span>
        ) : (
          t("artifacts.loading")
        )
      }
      icon={
        a ? (
          <Icon
            name={a.content.kind === "file" ? fileIcon(a.content.name, a.content.contentType) : KIND_ICON[a.kind]}
          />
        ) : undefined
      }
      subtitle={
        a
          ? [
              place && sheet ? place : null,
              // Each fact whole: a narrow head breaks the line between facts, never inside one.
              t(a.content.kind === "file" ? "artifacts.subtitleSize" : "artifacts.subtitle", {
                kind: keepWhole(t(`artifacts.kind.${a.kind}`)),
                name: keepWhole(authorName(a.createdBy)),
                where: keepWhole(channel ? `#${channel.name}` : t("artifacts.noChannel")),
                when: keepWhole(relativeTime(t, i18n.language, a.updatedAt)),
                size: a.content.kind === "file" ? keepWhole(formatBytes(i18n.language, a.content.size)) : "",
              }),
            ]
              .filter(Boolean)
              .join(" · ")
          : undefined
      }
      actions={actions}
    >
      {query.isError && <Alert>{t("artifacts.notFound")}</Alert>}
      {a && (
        <div
          ref={viewerRef}
          className={cx(
            "artifact-viewer",
            !sideVersions && "artifact-viewer--single",
            image && "artifact-viewer--image",
          )}
          data-moved={moved ?? undefined}
        >
          <div className="artifact-viewer__main">
            {old && (
              <div className="row artifact-viewer__old" role="status">
                <span className="small">{t("artifacts.viewing", { version: a.shownVersion, latest: a.version })}</span>
                <Button size="sm" onClick={() => onVersion(undefined)}>
                  {t("artifacts.backToLatest")}
                </Button>
              </div>
            )}
            {prev && (
              <Button
                ref={prevRef}
                className="artifact-nav artifact-nav--prev"
                iconOnly
                icon="chevronLeft"
                aria-label={t("files.nav.previous")}
                title={t("files.nav.previous")}
                onClick={() => move(-1)}
              />
            )}
            {editing ? (
              <Editor
                artifact={a}
                onDone={(saved) => {
                  setEditing(false);
                  if (saved) onVersion(undefined);
                }}
              />
            ) : (
              // A picture of the set starts afresh: fitted, its zoom gone.
              <ArtifactContentView
                key={a.id}
                content={a.content}
                title={a.title}
                source={{ id: a.id, version: a.shownVersion, currentVersion: a.version, agentId: a.createdBy.id }}
                onSwipe={many ? move : undefined}
                onPull={onClose}
              />
            )}
            {next && (
              <Button
                ref={nextRef}
                className="artifact-nav artifact-nav--next"
                iconOnly
                icon="chevronRight"
                aria-label={t("files.nav.next")}
                title={t("files.nav.next")}
                onClick={() => move(1)}
              />
            )}
            {set?.map((item, i) =>
              Math.abs(i - at) <= PRELOAD_AHEAD ? (
                <Preload key={item.id} item={item} bytes={item === prev || item === next} />
              ) : null,
            )}
          </div>
          {sideVersions && <Versions artifact={a} onVersion={onVersion} />}
        </div>
      )}
      {remover.dialog}
      {share.dialog}
    </DetailsDialog>
  );
}

/** How far either side of the one shown the set loads ahead: a message's "+ N files" set can hold a hundred. */
const PRELOAD_AHEAD = 3;

/**
 * A file of the set near the one shown loads ahead: its details (the head follows at once, however fast the moves),
 * and a picture's bytes when it is beside the one shown (the picture is there at once too). A video's never: it loads
 * on its own page.
 */
function Preload({ item, bytes }: { item: ViewerItem; bytes: boolean }) {
  const { org } = useOrg();
  const a = useArtifact(org.id, item.id, item.version).data;
  const picture = a?.content.kind === "file" && isPreviewImage(a.content);
  useArtifactBlob(org.id, item.id, a?.shownVersion ?? 0, bytes && picture);
  return null;
}

function Versions({ artifact, onVersion }: { artifact: ArtifactDetail; onVersion: (v: number | undefined) => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const versions = useArtifactVersions(org.id, artifact.id);
  const authorName = useAuthorName();
  return (
    <nav className="artifact-viewer__versions" aria-label={t("artifacts.history")}>
      <h3 className="ac-eyebrow">{t("artifacts.history")}</h3>
      <ol>
        {(versions.data ?? []).map((v) => {
          const current = v.version === artifact.shownVersion;
          return (
            <li key={v.version}>
              <button
                type="button"
                className="ac-navcard"
                aria-current={current ? "true" : undefined}
                onClick={() => onVersion(v.version === artifact.version ? undefined : v.version)}
              >
                <span className="artifact-viewer__vhead">
                  <span className="artifact-viewer__vname">
                    {t("artifacts.versionBy", {
                      version: v.version,
                      name: authorName(v.author),
                      when: relativeTime(t, i18n.language, v.createdAt),
                    })}
                  </span>
                  {v.version === artifact.version && <Chip icon="check">{t("artifacts.latest")}</Chip>}
                </span>
                <span className="small muted">{v.note ?? t("artifacts.noNote")}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Editor({ artifact, onDone }: { artifact: ArtifactDetail; onDone: (saved: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const save = useSaveArtifact(org.id, artifact.id);
  const [content, setContent] = useState<ArtifactContent>(artifact.content);
  const [note, setNote] = useState("");
  const [stale, setStale] = useState(false);
  return (
    <form
      className="ac-form"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(
          { content, note: note.trim() || null, baseVersion: artifact.version },
          {
            onSuccess: (saved) => {
              toast.show(t("artifacts.saved", { version: saved.version }));
              onDone(true);
            },
            onError: (error) => {
              if ((error as { status?: number }).status === 409) setStale(true);
              else toast.show(errorText(t, error, i18n.language), "error");
            },
          },
        );
      }}
    >
      <p className="small muted">{t("artifacts.editing", { version: artifact.version + 1 })}</p>
      <Locked when={save.isPending}>
        {content.kind === "table" && (
          <TableEditor
            columns={content.columns}
            rows={content.rows}
            onChange={(rows) => setContent({ ...content, rows })}
          />
        )}
        <Field label={t("artifacts.note")} id="artifact-note">
          <Input value={note} placeholder={t("artifacts.notePlaceholder")} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </Locked>
      {stale && (
        <div className="stack-4" style={{ gap: 8 }}>
          <Alert>{t("artifacts.stale")}</Alert>
          <div className="row">
            <Button type="button" size="sm" onClick={() => onDone(true)}>
              {t("artifacts.backToLatest")}
            </Button>
          </div>
        </div>
      )}
      <FormActions>
        <Button type="button" onClick={() => onDone(false)}>
          {t("artifacts.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={stale} loading={save.isPending}>
          {t("artifacts.save")}
        </Button>
      </FormActions>
    </form>
  );
}
