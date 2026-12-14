import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeWhatsAppWaveform,
  videoNeeds,
  type WhatsAppFileKind,
  type WhatsAppMediaTools,
  type WhatsAppMessage,
  whatsappMediaOf,
  whatsappWaveOf,
} from "@talos/adapters";

/**
 * How a file a person sends goes out as WhatsApp's own app sends it (docs/adr/doug-0034-whatsapp-files.md, addendum
 * 2026-11-21): a photo as a photo, a video as a video, a recording as a voice message, anything else as a document,
 * by what the file is and not by the name the phone gave it. What the gateway refuses as media (an iPhone's QuickTime
 * video, a HEIC photo) is made into what it takes first; a video past what WhatsApp sends as a video goes as a
 * document, and the app says so.
 */

/** The most a person may send: WhatsApp's own limit for a file, as a document. */
export const WHATSAPP_SEND_FILE_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** The largest video WhatsApp's apps send as a video (at about 720p); past it they send it as a document. */
export const WHATSAPP_VIDEO_MAX_BYTES = 100 * 1024 * 1024;
/** The largest photo WhatsApp takes as a photo. */
export const WHATSAPP_IMAGE_MAX_BYTES = 16 * 1024 * 1024;

/** Meta Cloud API media limits (strictly enforced by Graph API uploads). */
export const META_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const META_VIDEO_MAX_BYTES = 16 * 1024 * 1024;
export const META_AUDIO_MAX_BYTES = 16 * 1024 * 1024;
export const META_DOCUMENT_MAX_BYTES = 100 * 1024 * 1024;

/** Pictures the gateway takes as they are. */
const IMAGE_AS_IS = new Set(["image/jpeg", "image/png", "image/webp"]);
/** Pictures that go as a photo once made a JPEG here. */
const IMAGE_MADE = new Set(["image/heic", "image/heif", "image/avif", "image/bmp", "image/tiff"]);
/** Pictures Meta Cloud API takes as an image (WebP must become JPEG). */
const META_IMAGE_AS_IS = new Set(["image/jpeg", "image/png"]);
const META_IMAGE_MADE = new Set([...IMAGE_MADE, "image/webp"]);
/** Audio types Meta Cloud API accepts natively on `/media`. */
const META_AUDIO_AS_IS = new Set(["audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/amr"]);

/** Why a file the person sent as a photo or a video went as a document. */
export type WhatsAppDocumentWhy = "too_large" | "format";

/** What is done to a file before it goes: nothing, made a JPEG, made an MP4 (`video`), a GIF looping MP4, or Ogg Opus. */
export type WhatsAppPrep = "none" | "picture" | "video" | "gif" | "ogg";

export interface WhatsAppSendPlan {
  kind: WhatsAppFileKind;
  prep: WhatsAppPrep;
  /** Set when it goes as a document though it was a photo or a video. */
  why: WhatsAppDocumentWhy | null;
}

/** A file's type without its parameters, lower case. */
export const bareType = (mimeType: string) => mimeType.split(";")[0]?.trim().toLowerCase() ?? "";

export interface AudioFacts {
  seconds: number | null;
  waveform: number[] | null;
}

/** Reads positive integer duration in seconds using `tools.probe`; null when unreadable. */
export async function probeAudioSeconds(
  tools: Pick<WhatsAppMediaTools, "probe">,
  path: string,
): Promise<number | null> {
  const probed = await tools.probe(path).catch(() => null);
  return probed?.seconds && probed.seconds > 0 ? Math.max(1, Math.round(probed.seconds)) : null;
}

/** Reads duration (seconds) and 64 loudness bars (`0..100`) from an audio file on disk. */
export async function probeAudioFacts(tools: WhatsAppMediaTools, path: string): Promise<AudioFacts> {
  const [seconds, waveform] = await Promise.all([
    probeAudioSeconds(tools, path),
    tools.waveform(path).catch(() => null),
  ]);
  return { seconds, waveform };
}

/**
 * Merges measured `seconds` and 64-bar `waveform` into `raw.audioMessage` only where missing (never overwrites
 * The gateway's own waveform or positive duration). Returns `raw` unchanged when nothing was added.
 */
export function withAudioMetadata(
  raw: Record<string, unknown> | null,
  facts: AudioFacts,
): Record<string, unknown> | null {
  if (!raw) return raw;
  const part =
    raw.audioMessage && typeof raw.audioMessage === "object" && !Array.isArray(raw.audioMessage)
      ? (raw.audioMessage as Record<string, unknown>)
      : null;
  if (!part) return raw;
  const hasWave =
    (typeof part.waveform === "string" && part.waveform.trim().length > 0) ||
    (typeof part.Waveform === "string" && part.Waveform.trim().length > 0);
  const hasSeconds = typeof part.seconds === "number" && part.seconds > 0;
  const nextWave = !hasWave && facts.waveform?.length ? encodeWhatsAppWaveform(facts.waveform) : null;
  const nextSeconds = !hasSeconds && facts.seconds && facts.seconds > 0 ? facts.seconds : null;
  if (!nextWave && !nextSeconds) return raw;
  return {
    ...raw,
    audioMessage: {
      ...part,
      ...(nextSeconds ? { seconds: nextSeconds } : {}),
      ...(nextWave ? { waveform: nextWave } : {}),
    },
  };
}

/**
 * Fills missing `seconds` / `waveform` on an audio message's `raw` from pre-computed `known` facts or by reading
 * `path` with `tools`. Never overwrites gateway-supplied waveform or positive duration.
 */
export async function completeAudioRaw(
  raw: Record<string, unknown> | null,
  tools: WhatsAppMediaTools | null | undefined,
  path: string | null | undefined,
  known?: Partial<AudioFacts>,
): Promise<{ raw: Record<string, unknown> | null; seconds: number | null }> {
  const existingMedia = raw ? whatsappMediaOf(raw) : null;
  const existingWave = raw ? whatsappWaveOf(raw) : null;
  let seconds = existingMedia?.seconds ?? known?.seconds ?? null;
  let waveform = known?.waveform ?? null;
  if ((!existingWave || seconds === null) && (!waveform || seconds === null) && tools && path) {
    const measured = await probeAudioFacts(tools, path);
    seconds ??= measured.seconds;
    waveform ??= measured.waveform;
  }
  return { raw: withAudioMetadata(raw, { seconds, waveform }), seconds };
}

/** A file we sent as WhatsApp describes it, or as it was handed to the gateway when the gateway said nothing. */
export function sentMedia(
  raw: unknown,
  mimeType: string,
  fileName: string | null,
  seconds: number | null = null,
): NonNullable<WhatsAppMessage["media"]> {
  const told = raw ? whatsappMediaOf(raw) : null;
  const toldType = told && told.mimeType !== "application/octet-stream" ? told.mimeType : null;
  return { mimeType: toldType ?? mimeType, fileName, seconds: told?.seconds ?? seconds ?? null };
}

/**
 * How a file goes, from its type, size and provider: `voice` is a recording made in the app; `document` is the
 * person's own choice ("send as a document", which keeps a video's full quality). `canPrep`: this server has ffmpeg.
 */
export function planWhatsAppSend(input: {
  mimeType: string;
  size: number;
  voice?: boolean;
  document?: boolean;
  canPrep: boolean;
  provider?: "evolution" | "meta";
}): WhatsAppSendPlan {
  const type = bareType(input.mimeType);
  const doc = (why: WhatsAppDocumentWhy | null = null): WhatsAppSendPlan => ({ kind: "document", prep: "none", why });
  if (input.document) return doc();
  const isMeta = input.provider === "meta";
  const imageMax = isMeta ? META_IMAGE_MAX_BYTES : WHATSAPP_IMAGE_MAX_BYTES;
  const videoMax = isMeta ? META_VIDEO_MAX_BYTES : WHATSAPP_VIDEO_MAX_BYTES;

  if (input.voice || type.startsWith("audio/")) {
    if (!isMeta) {
      // The native gateway sends exactly what it is given: a recording made in the app must become WhatsApp's
      // voice-note format here. An ordinary music/audio file still goes as it is.
      if (input.voice && input.canPrep && type !== "audio/ogg") return { kind: "audio", prep: "ogg", why: null };
      return { kind: "audio", prep: "none", why: null };
    }
    if (input.size > META_AUDIO_MAX_BYTES) return doc("too_large");
    const metaAudioOk = META_AUDIO_AS_IS.has(type);
    if (input.voice || !metaAudioOk) {
      if (input.canPrep) return { kind: "audio", prep: "ogg", why: null };
      return metaAudioOk ? { kind: "audio", prep: "none", why: null } : doc("format");
    }
    return { kind: "audio", prep: "none", why: null };
  }
  if (type.startsWith("image/")) {
    if (type === "image/gif") {
      if (!input.canPrep) return doc("format");
      return input.size > videoMax ? doc("too_large") : { kind: "video", prep: "gif", why: null };
    }
    const imageAsIs = isMeta ? META_IMAGE_AS_IS : IMAGE_AS_IS;
    const imageMade = isMeta ? META_IMAGE_MADE : IMAGE_MADE;
    if (!imageAsIs.has(type) && !imageMade.has(type)) return doc();
    if (input.size > imageMax) return doc("too_large");
    if (imageAsIs.has(type)) return { kind: "image", prep: "none", why: null };
    return input.canPrep ? { kind: "image", prep: "picture", why: null } : doc("format");
  }
  if (type.startsWith("video/")) {
    if (input.size > videoMax) return doc("too_large");
    const rawOk = type === "video/mp4" || (isMeta && type === "video/3gpp");
    // An MP4 (or 3GPP on Meta) goes as it is where nothing can check it; anything else needs ffmpeg first.
    if (!input.canPrep) return rawOk ? { kind: "video", prep: "none", why: null } : doc("format");
    return { kind: "video", prep: "video", why: null };
  }
  return doc();
}

/** A file ready to go: where it is, its type and size, and what it went as (it may have become a document). */
export interface PreparedFile {
  path: string;
  mimeType: string;
  size: number;
  kind: WhatsAppFileKind;
  why: WhatsAppDocumentWhy | null;
  gif: boolean;
  /** A new name's ending when it became another type (`.jpg`, `.mp4`, `.ogg`); null: the same file. */
  ext: string | null;
  /** Duration in seconds when measured during audio encoding; null/undefined otherwise. */
  seconds?: number | null;
  /** 64 loudness bars (`0..100`) when measured during audio encoding; null/undefined otherwise. */
  waveform?: number[] | null;
  /** Removes what was made here (never the file it came from). */
  done(): Promise<void>;
}

/**
 * Prepares `path` as `plan` says, with ffmpeg: a picture made a JPEG, a video an MP4 (streams copied when they are
 * H.264 and AAC, made again otherwise, at most 720p as WhatsApp sends them), or a recording made mono Ogg Opus for
 * Meta Cloud API. What can't be made goes as it came (as a document `format` when incompatible), and media still too
 * large once made goes as the original, as a document (`too_large`).
 */
export async function prepareWhatsAppFile(
  tools: WhatsAppMediaTools | null | undefined,
  file: { path: string; mimeType: string; size: number },
  plan: WhatsAppSendPlan,
  options?: { provider?: "evolution" | "meta" },
): Promise<PreparedFile> {
  const isMeta = options?.provider === "meta";
  const imageMax = isMeta ? META_IMAGE_MAX_BYTES : WHATSAPP_IMAGE_MAX_BYTES;
  const videoMax = isMeta ? META_VIDEO_MAX_BYTES : WHATSAPP_VIDEO_MAX_BYTES;
  const asIs = (kind: WhatsAppFileKind, why: WhatsAppDocumentWhy | null): PreparedFile => ({
    path: file.path,
    mimeType: file.mimeType,
    size: file.size,
    kind,
    why,
    gif: false,
    ext: null,
    done: async () => {},
  });
  if (plan.prep === "none" || !tools) return asIs(plan.prep === "none" ? plan.kind : "document", plan.why ?? null);
  const dir = await mkdtemp(join(tmpdir(), "wa-send-"));
  const done = () => rm(dir, { recursive: true, force: true }).catch(() => undefined);
  try {
    if (plan.prep === "picture") {
      const out = join(dir, "photo.jpg");
      if (!(await tools.picture(file.path, out))) {
        await done();
        return asIs("document", "format");
      }
      const size = Bun.file(out).size;
      if (size > imageMax) {
        await done();
        return asIs("document", "too_large");
      }
      return { path: out, mimeType: "image/jpeg", size, kind: "image", why: null, gif: false, ext: "jpg", done };
    }
    if (plan.prep === "ogg") {
      const out = join(dir, "voice.ogg");
      if (!(await tools.oggVoice(file.path, out))) {
        await done();
        const type = bareType(file.mimeType);
        // The native gateway sends an ordinary audio file as it is; only Meta needs the Ogg/Opus form.
        const rawAudio = (!isMeta && type.startsWith("audio/")) || (isMeta && META_AUDIO_AS_IS.has(type));
        return asIs(rawAudio ? "audio" : "document", rawAudio ? null : "format");
      }
      const size = Bun.file(out).size;
      if (size > META_AUDIO_MAX_BYTES) {
        await done();
        return asIs("document", "too_large");
      }
      const { seconds, waveform } = await probeAudioFacts(tools, out);
      return {
        path: out,
        mimeType: "audio/ogg",
        size,
        kind: "audio",
        why: null,
        gif: false,
        ext: "ogg",
        seconds,
        waveform,
        done,
      };
    }
    const out = join(dir, "video.mp4");
    const gif = plan.prep === "gif";
    const transcode = gif || videoNeeds(await tools.probe(file.path)) === "transcode";
    if (!(await tools.video(file.path, out, { transcode, gif }))) {
      await done();
      return asIs("document", "format");
    }
    const size = Bun.file(out).size;
    if (size > videoMax) {
      await done();
      return asIs("document", "too_large");
    }
    return { path: out, mimeType: "video/mp4", size, kind: "video", why: null, gif, ext: "mp4", done };
  } catch (error) {
    await done();
    throw error;
  }
}

/** A file's name with a new ending, as it became another type (`IMG_0001.HEIC` → `IMG_0001.jpg`). */
export function renamed(fileName: string, ext: string | null) {
  if (!ext) return fileName;
  const dot = fileName.lastIndexOf(".");
  return `${dot > 0 ? fileName.slice(0, dot) : fileName}.${ext}`;
}
