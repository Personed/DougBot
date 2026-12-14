import type { ArtifactDetail } from "@talos/client";
import { filesShown, MESSAGE_FILES_SHOWN, MESSAGE_VIDEOS_SHOWN } from "@talos/client/lib/artifacts";
import { formatBytes, pictureRatio } from "@talos/client/lib/files";
import { keepWhole } from "@talos/client/lib/format";
import type { GenerationLook } from "@talos/client/lib/generation-look";
import { PREVIEW_WAIT_MS, usePreviewGivesWay } from "@talos/client/lib/preview-wait";
import { Image } from "expo-image";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Platform, Pressable, Text as RNText, StyleSheet, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { Button, Icon, Text, useTheme } from "@/ui";
import { glassInk } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { ChoicesCard } from "../blocks/ChoicesCard";
import { LiveBlockCard } from "../blocks/LiveBlock";
import { PollCard } from "../blocks/PollCard";
import { useKeptWidth } from "../chat/look";
import { LiveFileCard } from "../live-files/LiveFileCard";
import { opensLive } from "../live-files/routes";
import { useColors, useOrgId } from "../shared/hooks";
import { useSurface } from "../shared/parts";
import { AttachmentTile } from "./AttachmentTile";
import { GenCard } from "./GenCard";
import { IMAGE_EXPECTED_MS } from "./ImageMaking";
import { ImageStack } from "./ImageStack";
import {
  encodeFileList,
  extensionOf,
  type FileInfo,
  fileInfo,
  IMAGE_EXT,
  singleImageBox,
  VIDEO_EXT,
  videoHeight,
} from "./logic";
import { pictureCopy, thumbSource, useArtifacts, useRemoteFile } from "./source";
import { VideoPlayer } from "./VideoPlayer";

/**
 * A message's files. Pictures alone: one inline, whole in a box of one shape, or several as a deck to swipe through
 * (`ImageStack`), tapping opens the viewer at that picture. Any other attachment: a tile across the row
 * (`AttachmentTile`: what it holds drawn small, its name, whole, with its kind and size under it), with the pictures
 * beside them as tiles of only the picture, two to a row (as on the web's phone width). A video plays right there (its
 * corner button opens the file screen). `align="end"`: the viewer's own message, its files sit on the right.
 */

export interface MessageFile {
  id: string;
  version?: number;
  title: string;
  deleted: boolean;
  /** A picture's size, from its ref on the message (`artifactsOf`). */
  width?: number;
  height?: number;
  /** A generated picture: how it was made, so it opens in its frame (`artifactsOf`). */
  generation?: GenerationLook;
}

/** Widest a picture block gets in a message. */
const MAX_WIDTH = 300;
/** A row of options (two or three pictures to pick from): the column's width, up to a tablet's reading width. */
const ROW_MAX_WIDTH = 420;
/** Between two tiles in a row. */
const GAP = 8;
/**
 * A picture's fade in as it comes: on the phones only. On the web (the screen harness) expo-image's fade matches its
 * pictures by identity, which a second run of its effect breaks, and a loaded picture stayed at no opacity, black.
 */
const FADE_MS = Platform.OS === "web" ? 0 : 160;

export function MessageFiles({
  files: all,
  align = "start",
  pick,
  saved = 0,
  onUse,
  onChange,
}: {
  files: MessageFile[];
  align?: "start" | "end";
  /**
   * An agent's options (pictures side by side): the one it marked (`meta.pick`); undefined for a person's files. With
   * no mark (null), the first picture is the one it offers.
   */
  pick?: string | null;
  /** How many of these files its proof saved in the Drive: "Salvei as 3 em Arquivos" under them. */
  saved?: number;
  /** The conversation's open offer: "Usar a 1ª" answers with the pick, "Mudar algo" answers it in the field. */
  onUse?: (n: number) => void;
  onChange?: () => void;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  // The first `MESSAGE_FILES_SHOWN` (two when the names say more than three videos, which run the full width), then
  // "+ N files" that opens `/images` when the rest are all pictures, else reveals the rest in place. Folded files load nothing.
  const [whole, setWhole] = useState(false);
  const videoNames = all.filter((f) => VIDEO_EXT.has(extensionOf(f.title))).length;
  const canFold = !whole && !(pick !== undefined && all.length <= ROW_MAX);
  const files = canFold
    ? all.slice(
        0,
        filesShown(all.length, videoNames > MESSAGE_VIDEOS_SHOWN + 1 ? MESSAGE_VIDEOS_SHOWN : MESSAGE_FILES_SHOWN),
      )
    : all;
  const hidden = all.length - files.length;
  const openRest = () => {
    const rest = all.slice(files.length).filter((f) => !f.deleted);
    const first = rest[0];
    if (!first || !rest.every((f) => IMAGE_EXT.has(extensionOf(f.title)))) {
      setWhole(true);
      return;
    }
    const imgs = all.flatMap((f) =>
      !f.deleted && IMAGE_EXT.has(extensionOf(f.title)) ? [{ id: f.id, version: f.version }] : [],
    );
    const at = Math.max(
      0,
      imgs.findIndex((i) => i.id === first.id),
    );
    router.push({ pathname: "/images", params: { files: encodeFileList(imgs), at: String(at) } });
  };
  const live = files.filter((f) => !f.deleted);
  const queries = useArtifacts(
    orgId,
    live.map((f) => (f.version !== undefined ? { id: f.id, version: f.version } : { id: f.id })),
  );
  // The room the files have, kept across the list's unmounts: a row coming back draws its pictures at their size from
  // its first frame, not at the widest and then narrower (shorter), moving the rows under it.
  const [width, onWidth] = useKeptWidth(`files:${align}`);

  const images: { file: MessageFile; detail: ArtifactDetail | undefined }[] = [];
  // What lives in the conversation isn't a file: the thing itself (ADR 0113).
  const blocks: ArtifactDetail[] = [];
  // A live file is its own card: a preview of it as it is now, opening its screen (ADR 0196 §9).
  const liveFiles: ArtifactDetail[] = [];
  const videos: { file: MessageFile; detail: ArtifactDetail | undefined }[] = [];
  const others: { file: MessageFile; detail: ArtifactDetail | undefined; failed: boolean }[] = [];
  live.forEach((file, i) => {
    const q = queries[i];
    const detail = q?.data;
    if (detail?.kind === "block" || detail?.kind === "poll" || detail?.kind === "choices") {
      blocks.push(detail);
      return;
    }
    if (detail && opensLive(detail.kind)) {
      liveFiles.push(detail);
      return;
    }
    // Until it loads, a name like "print.png" already says it's a picture (no jump into the grid).
    const isImage = detail
      ? fileInfo(detail).view === "image"
      : !q?.isError && (file.generation?.kind === "image" || IMAGE_EXT.has(extensionOf(file.title)));
    const isVideo = detail ? fileInfo(detail).view === "video" : !q?.isError && VIDEO_EXT.has(extensionOf(file.title));
    if (isImage) images.push({ file, detail });
    else if (isVideo) videos.push({ file, detail });
    else others.push({ file, detail, failed: Boolean(q?.isError) });
  });
  const removed = files.filter((f) => f.deleted);
  const blockWidth = Math.min(width || MAX_WIDTH, MAX_WIDTH);
  // Options side by side take the words' whole column (the mockups' `.posts`), each tall as a post stands.
  const rowWidth = width > 0 ? Math.min(width, ROW_MAX_WIDTH) : blockWidth;
  // Beside other attachments, pictures are tiles too: one grid, never a deck next to a file.
  const tiles =
    others.length > 0
      ? [
          ...images.map((i) => ({ ...i, failed: false, picture: true })),
          ...others.map((o) => ({ ...o, picture: false })),
        ]
      : [];
  const pictures = tiles.length > 0 ? [] : images;
  // A file's name wraps whole, which half a row would take a word a line: a file takes the row, pictures two to a row.
  const halfWidth = Math.floor((blockWidth - GAP) / 2);

  const [only] = pictures;
  // How it was made: the reply's link says it from the first frame, the file's details otherwise (an older reply).
  const onlyMade = only ? (only.file.generation ?? only.detail?.generation ?? null) : null;
  // An agent's options: the picture it marked, else the first; a person's pictures are no offer.
  const chosenAt =
    pick === undefined || pictures.length < 2 || pictures.length > ROW_MAX
      ? -1
      : Math.max(
          0,
          pictures.findIndex((p) => p.file.id === pick),
        );
  const chosen = chosenAt >= 0 ? (pictures[chosenAt]?.file.id ?? null) : null;
  // A lone picture of known size: its own shape from the first frame (its file's details, else its ref).
  const onlyBox = only
    ? singleImageBox(
        blockWidth,
        pictureRatio(only.detail?.content.kind === "file" ? only.detail.content : null) ?? pictureRatio(only.file),
      )
    : null;
  // Opening a file or a picture is plain navigation: the press shows it, with no haptic.
  const openOnly = () => {
    if (!only) return;
    router.push({
      pathname: "/images",
      params: {
        files: encodeFileList([{ id: only.file.id, version: only.detail?.shownVersion ?? only.file.version }]),
        at: "0",
      },
    });
  };

  return (
    <View onLayout={onWidth} style={[styles.wrap, align === "end" && styles.end]}>
      {/* Two or three pictures side by side (the redesign's `.posts`: options to pick from at a glance); more stack. */}
      {pictures.length > 1 && pictures.length <= ROW_MAX ? (
        <PictureRow pictures={pictures} width={rowWidth} chosen={chosen} />
      ) : null}
      {chosenAt >= 0 && onUse && onChange ? (
        // The offer's two answers, under the options (the mockups' `.pick`): the green one uses the checked picture.
        <View style={[styles.pickActs, { width: rowWidth }]}>
          <View style={styles.pickMain}>
            <Button
              variant="primary"
              wide
              label={t("mobile.vidro.chat.pick.use", { n: chosenAt + 1 })}
              onPress={() => onUse(chosenAt + 1)}
            />
          </View>
          <Button variant="secondary" label={t("mobile.vidro.chat.pick.change")} onPress={onChange} />
        </View>
      ) : null}
      {saved > 0 && pictures.length > 1 ? <SavedLine count={saved} /> : null}
      {pictures.length > ROW_MAX ? <ImageStack images={pictures} width={blockWidth} /> : null}
      {/* A lone generated picture in its frame, with its model, its price and "Usar na Mídia" (ADR doug-0011). */}
      {onlyMade && only && pictures.length === 1 ? (
        <GenCard
          slides={[
            {
              key: only.file.id,
              kind: onlyMade.kind,
              state: "done",
              since: Date.parse(onlyMade.createdAt),
              expectedMs: IMAGE_EXPECTED_MS,
              artifactId: only.file.id,
              version: only.detail?.shownVersion ?? only.file.version,
              facts: onlyMade,
            },
          ]}
        />
      ) : only && onlyBox && pictures.length === 1 ? (
        <View style={{ width: onlyBox.width }}>
          <InlineImage
            file={only.file}
            detail={only.detail}
            box={onlyBox}
            label={only.detail?.title || only.file.title}
            onPress={openOnly}
          />
        </View>
      ) : null}
      {videos.map(({ file, detail }) => (
        <InlineVideo key={file.id} file={file} detail={detail} width={blockWidth} />
      ))}
      {blocks.map((b) =>
        b.kind === "poll" ? (
          <PollCard key={b.id} id={b.id} version={b.shownVersion} />
        ) : b.kind === "choices" ? (
          <ChoicesCard key={b.id} id={b.id} version={b.shownVersion} />
        ) : (
          <LiveBlockCard key={b.id} id={b.id} version={b.shownVersion} />
        ),
      )}
      {liveFiles.map((d) => (
        <LiveFileCard key={d.id} detail={d} width={blockWidth} />
      ))}
      {tiles.length > 0 ? (
        <View style={[styles.grid, { width: blockWidth }, align === "end" && styles.gridEnd]}>
          {tiles.map(({ file, detail, failed, picture }) => (
            <AttachmentTile
              key={file.id}
              file={file}
              detail={detail}
              failed={failed}
              picture={picture}
              width={picture ? halfWidth : blockWidth}
              rowWidth={blockWidth}
              single={tiles.length === 1}
            />
          ))}
        </View>
      ) : null}
      {removed.map((file) => (
        <RemovedCard key={file.id} />
      ))}
      {hidden > 0 ? (
        <View style={{ width: blockWidth }}>
          <Button variant="secondary" wide label={t("artifacts.moreFiles", { count: hidden })} onPress={openRest} />
        </View>
      ) : null}
    </View>
  );
}

function InlineImage({
  file,
  detail,
  box: { width, height },
  label,
  onPress,
}: {
  file: MessageFile;
  detail: ArtifactDetail | undefined;
  box: { width: number; height: number };
  label: string;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const c = useColors();
  const version = detail?.shownVersion ?? file.version;
  const picture = usePictureSource(orgId, file.id, version);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="imagebutton"
      accessibilityLabel={label || t("mobile.files.openImage")}
      accessibilityHint={t("mobile.files.openImage")}
      style={({ pressed }) => [
        styles.shot,
        { width, height, backgroundColor: c.sunken, borderColor: c.line2 },
        pressed && styles.pressed,
      ]}
    >
      <PictureUnder shown={picture.shown} size={22} />
      <Image
        source={picture.source}
        placeholder={picture.placeholder}
        placeholderContentFit="contain"
        recyclingKey={picture.key}
        contentFit="contain"
        transition={FADE_MS}
        style={StyleSheet.absoluteFill}
        onDisplay={picture.onDisplay}
        onError={picture.onError}
        accessible={false}
      />
    </Pressable>
  );
}

/**
 * How a picture of a message draws: its small copy at once (`thumbSource`), the full file once its link comes, back to
 * the small copy if the full one fails; `shown` once either is on screen (the glyph under it leaves then).
 */
function usePictureSource(orgId: string, id: string, version: number | undefined) {
  // The light copy first (a WebP at most 640 px): a phone's 12 MP photo was downloaded whole for a 300-point tile.
  // The full file's link only when the server has no copy of this one (a format it doesn't redraw).
  const [copyFailed, setCopyFailed] = useState(false);
  const link = useRemoteFile(orgId, copyFailed ? id : null, version);
  const [fullFailed, setFullFailed] = useState(false);
  const [shown, setShown] = useState(false);
  const thumb = useMemo(() => thumbSource(orgId, id), [orgId, id]);
  const copy = useMemo(() => pictureCopy(orgId, id, "tile", version), [orgId, id, version]);
  const key = `${id}@${version ?? "latest"}`;
  const full = link.data ? { uri: link.data.uri, headers: link.data.headers, cacheKey: key } : null;
  const source = !copyFailed ? copy : full && !fullFailed ? full : thumb;
  return {
    source,
    // The small copy stands in while the picture comes, never while it is the picture itself: the same address
    // as both left the web's image (one animation key for the two) at no opacity, a black tile.
    placeholder: source === thumb ? undefined : thumb,
    key,
    shown,
    onDisplay: () => setShown(true),
    // Only the picture's own failure counts: a server with no small copy still shows the picture once its link comes.
    onError: () => {
      if (source === copy) setCopyFailed(true);
      else if (full && source === full) setFullFailed(true);
    },
  };
}

/** The image glyph under a picture: what shows while it comes or when it can't (offline), never a black tile. */
function PictureUnder({ shown, size }: { shown: boolean; size: number }) {
  const c = useColors();
  if (shown) return null;
  return (
    <View style={styles.center} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Icon name="image" size={size} color={c.faint} />
    </View>
  );
}

/** The most pictures drawn side by side; past it they stack (`ImageStack`). */
const ROW_MAX = 3;
/** A picture in the row stands (the mockups' `.post`: 150 tall at about 104 wide). */
const ROW_RATIO = 1.44;

/** Two or three pictures in one row, each as tall as a post stands, tapping one opens the viewer at it. */
function PictureRow({
  pictures,
  width,
  chosen = null,
}: {
  pictures: { file: MessageFile; detail: ArtifactDetail | undefined }[];
  width: number;
  /** The option the agent offers: a lime rim and its check. */
  chosen?: string | null;
}) {
  const each = Math.floor((width - GAP * (pictures.length - 1)) / pictures.length);
  const list = encodeFileList(
    pictures.map((p) => ({ id: p.file.id, version: p.detail?.shownVersion ?? p.file.version })),
  );
  return (
    <View style={[styles.row, { width }]}>
      {pictures.map((p, i) => (
        <RowPicture
          key={p.file.id}
          file={p.file}
          detail={p.detail}
          width={each}
          height={Math.round(Math.min(each * ROW_RATIO, 180))}
          chosen={p.file.id === chosen}
          onPress={() => router.push({ pathname: "/images", params: { files: list, at: String(i) } })}
        />
      ))}
    </View>
  );
}

function RowPicture({
  file,
  detail,
  width,
  height,
  chosen = false,
  onPress,
}: {
  file: MessageFile;
  detail: ArtifactDetail | undefined;
  width: number;
  height: number;
  chosen?: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const c = useColors();
  const version = detail?.shownVersion ?? file.version;
  // Every option draws its small copy at once, the agent's pick included (it shared its file with a decision's
  // thumbnail and used to come last, black on the way).
  const picture = usePictureSource(orgId, file.id, version);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="imagebutton"
      accessibilityLabel={detail?.title || file.title || t("mobile.files.openImage")}
      style={({ pressed }) => [
        styles.post,
        { width, height, backgroundColor: c.sunken, borderColor: c.line2 },
        pressed && styles.pressed,
      ]}
    >
      <PictureUnder shown={picture.shown} size={20} />
      <Image
        source={picture.source}
        placeholder={picture.placeholder}
        placeholderContentFit="cover"
        recyclingKey={picture.key}
        contentFit="cover"
        transition={FADE_MS}
        style={StyleSheet.absoluteFill}
        onDisplay={picture.onDisplay}
        onError={picture.onError}
        accessible={false}
      />
      {/* The pick's lime rim over the picture, never a change to the tile's own box: the picture under it keeps its
          place and never draws again when the pick arrives. */}
      {chosen ? <View pointerEvents="none" style={styles.chosen} /> : null}
      {chosen ? (
        <View style={styles.check}>
          <Icon name="check" size={12} color="#0A0A0A" />
        </View>
      ) : null}
    </Pressable>
  );
}

/** "Salvei as 3 em Arquivos": the files' proof (doug-0040), one quiet line with the lime check, under the options. */
function SavedLine({ count }: { count: number }) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const lime = scheme === "dark" ? "#D97706" : ink.green;
  return (
    <View style={styles.saved}>
      <View style={[styles.savedDot, { borderColor: lime }]}>
        <Icon name="check" size={9} color={lime} />
      </View>
      <RNText style={[styles.savedText, { color: ink.ink3 }]}>
        {count === 1 ? t("mobile.vidro.chat.pick.savedOne") : t("mobile.vidro.chat.pick.saved", { count })}
      </RNText>
    </View>
  );
}

/**
 * A video on a message: its first frame with a play key until it is pressed, then it plays in place (a player and its
 * buffering only for the one pressed: a task with ten videos made ten players fetching the originals as it opened).
 * One this phone can't play, or whose link doesn't come within `PREVIEW_WAIT_MS`, becomes the file's card.
 */
function InlineVideo({
  file,
  detail,
  width,
}: {
  file: MessageFile;
  detail: ArtifactDetail | undefined;
  width: number;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const c = useColors();
  const version = detail?.shownVersion ?? file.version;
  const [pressed, setPressed] = useState(false);
  const link = useRemoteFile(orgId, pressed ? file.id : null, version);
  const [failed, setFailed] = useState(false);
  const [posterGone, setPosterGone] = useState(false);
  const poster = useMemo(() => pictureCopy(orgId, file.id, "poster", version), [orgId, file.id, version]);
  // The link refreshes before it expires: the player keeps the one it started with (a new one buffered again).
  const [source, setSource] = useState<{ uri: string; headers?: Record<string, string> } | null>(null);
  if (pressed && !source && link.data)
    setSource({ uri: link.data.uri, ...(link.data.headers ? { headers: link.data.headers } : {}) });
  // Pressed and its link still not here past the wait, or it failed: the file's tile, which opens the file screen.
  const gaveWay = usePreviewGivesWay(pressed && !source, failed || link.isError, PREVIEW_WAIT_MS, `video:${file.id}`);
  if (gaveWay) return <AttachmentTile file={file} detail={detail} width={width} single />;
  const info = detail ? fileInfo(detail) : null;
  const name = info?.name || file.title;
  const open = () => {
    if (!detail) return;
    router.push({
      pathname: "/file/[id]",
      params: { id: file.id, ...(detail.shownVersion < detail.version ? { v: String(detail.shownVersion) } : {}) },
    });
  };
  const box = [styles.shot, styles.video, { width, height: videoHeight(width), borderColor: c.line2 }];
  if (source)
    return (
      <VideoPlayer
        source={source}
        name={name}
        width={width}
        autoPlay
        onOpen={detail ? open : undefined}
        onFailed={() => setFailed(true)}
      />
    );
  return (
    <Pressable
      onPress={() => setPressed(true)}
      accessibilityRole="button"
      accessibilityLabel={`${t("mobile.files.video.play")}: ${name}`}
      style={box}
    >
      {posterGone ? null : (
        <Image
          source={poster}
          cachePolicy="disk"
          recyclingKey={poster.cacheKey}
          contentFit="contain"
          transition={160}
          onError={() => setPosterGone(true)}
          style={StyleSheet.absoluteFill}
          accessible={false}
        />
      )}
      <View style={styles.center} pointerEvents="none">
        <View style={[styles.play, { backgroundColor: c.raised }]}>
          {pressed ? <ActivityIndicator color={c.ink} /> : <Icon name="play" size={24} color={c.ink} />}
        </View>
      </View>
    </Pressable>
  );
}

/** The type and size line: "Documento · 4 KB". */
export function useFileLine() {
  const { t, i18n } = useTranslation();
  // Each fact whole: a narrow line breaks between them, never inside "4 KB" or a name.
  return (info: FileInfo, extra: string[] = []) =>
    [
      t(`mobile.files.type.${info.type}`),
      ...(info.size !== null ? [formatBytes(i18n.language || "en", info.size)] : []),
      ...extra.filter(Boolean),
    ]
      .map(keepWhole)
      .join(" · ");
}

/** The file type's tile: the extension in capitals on a folded page (or the file icon without one). */
export function FileTile({ ext, size = "md" }: { ext: string; size?: "md" | "lg" }) {
  const c = useColors();
  const lg = size === "lg";
  return (
    <View
      style={[styles.tile, lg && styles.tileLg, { backgroundColor: c.sunken }]}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    >
      <View style={[styles.fold, lg && styles.foldLg, { backgroundColor: c.line2, borderColor: c.bg }]} />
      {ext ? (
        <Text variant="caption" tone="muted" style={[styles.ext, lg && styles.extLg]} numberOfLines={1}>
          {ext}
        </Text>
      ) : (
        <Icon name="file" size={lg ? 30 : 19} color={c.muted} />
      )}
    </View>
  );
}

function RemovedCard() {
  const { t } = useTranslation();
  const c = useColors();
  const surface = useSurface();
  return (
    <View style={[styles.card, surface]}>
      <View style={[styles.tile, { backgroundColor: c.sunken }]}>
        <Icon name="file" size={20} color={c.faint} />
      </View>
      <Text variant="body" tone="faint" style={styles.grow}>
        {t("mobile.chat.fileDeleted")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: "stretch", gap: 8 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
  gridEnd: { justifyContent: "flex-end" },
  end: { alignItems: "flex-end" },
  shot: { borderRadius: 14, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  // A video's place before it plays: the player's own shape (rounded, the bottom left corner cut) and black ground.
  video: { borderRadius: 16, borderBottomLeftRadius: 4, backgroundColor: "#000" },
  play: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    paddingLeft: 3,
    boxShadow: "0px 6px 12px rgba(0, 0, 0, 0.35)",
  },
  row: { flexDirection: "row", gap: GAP },
  post: { borderRadius: 14, overflow: "hidden", borderWidth: 1 },
  // The offered option: the lime rim (the mockups' `.post.pick`) and its check in the corner.
  chosen: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 13,
    borderColor: "#D97706",
    borderWidth: 2,
  },
  check: {
    position: "absolute",
    top: 8,
    right: 8,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: "#D97706",
    alignItems: "center",
    justifyContent: "center",
  },
  pickActs: { flexDirection: "row", gap: 8, marginTop: 10 },
  pickMain: { flex: 1 },
  // 11 under the buttons (the mockup's gap), their own touch room counted.
  saved: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  savedDot: {
    width: 15,
    height: 15,
    borderRadius: 8,
    borderWidth: 1.2,
    alignItems: "center",
    justifyContent: "center",
  },
  savedText: { fontFamily: DB_FONTES.texto400, fontSize: 12.5, lineHeight: 17 },
  center: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { opacity: 0.85 },
  card: {
    maxWidth: MAX_WIDTH,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    // As the pictures' beside it.
    borderRadius: 14,
  },
  tile: { width: 40, height: 48, borderRadius: 8, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  tileLg: { width: 84, height: 100, borderRadius: 14 },
  fold: {
    position: "absolute",
    top: -1,
    right: -1,
    width: 13,
    height: 13,
    borderBottomLeftRadius: 3,
    borderLeftWidth: 1,
    borderBottomWidth: 1,
  },
  foldLg: { width: 24, height: 24, borderBottomLeftRadius: 5 },
  ext: { fontSize: 10, fontWeight: "700", letterSpacing: 0.4 },
  extLg: { fontSize: 17, letterSpacing: 0.6 },
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
});
