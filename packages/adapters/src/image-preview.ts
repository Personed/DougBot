import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFfmpeg } from "./ffmpeg";

/**
 * A light copy of a picture, for a design review's slides and thumbnails (docs/adr/doug-0010-design-review.md):
 * scaled down to at most `width` pixels wide (never enlarged) and encoded as WebP (or JPEG if this ffmpeg build lacks
 * `libwebp`). The original stays untouched for zoom and download.
 */
export type ImagePreview = (
  bytes: Uint8Array,
  options: { width: number },
) => Promise<{ body: Uint8Array; contentType: string } | null>;

/** One ffmpeg preview call's longest wait: a still picture takes a fraction of a second. */
const PREVIEW_TIMEOUT_MS = 30_000;

/** ffmpeg's arguments for a WebP preview of `input` scaled down to at most `width` pixels wide. */
export function imagePreviewArgs(input: string, output: string, width: number): string[] {
  const w = Math.max(1, Math.round(width));
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    input,
    "-frames:v",
    "1",
    "-vf",
    `scale='min(${w},iw)':-2`,
    "-c:v",
    "libwebp",
    "-quality",
    "82",
    "-threads",
    "2",
    output,
  ];
}

/** ffmpeg's fallback arguments for a JPEG preview when `libwebp` is unavailable. */
export function imagePreviewJpegArgs(input: string, output: string, width: number): string[] {
  const w = Math.max(1, Math.round(width));
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    input,
    "-frames:v",
    "1",
    "-vf",
    `scale='min(${w},iw)':-2`,
    "-q:v",
    "4",
    "-f",
    "mjpeg",
    "-threads",
    "2",
    output,
  ];
}

async function runFfmpeg(binary: string, args: string[]): Promise<number> {
  const proc = Bun.spawn([binary, ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  const timer = setTimeout(() => proc.kill(), PREVIEW_TIMEOUT_MS);
  return proc.exited.finally(() => clearTimeout(timer));
}

const readOrNull = (path: string) =>
  readFile(path).then(
    (b) => (b.byteLength > 0 ? new Uint8Array(b) : null),
    () => null,
  );

/** ffmpeg on this server's path, or null: without it the apps receive the original picture. */
export function createFfmpegImagePreview(binary = findFfmpeg()): ImagePreview | null {
  if (!binary) return null;
  return async (bytes, { width }) => {
    const dir = await mkdtemp(join(tmpdir(), "img-preview-"));
    try {
      const input = join(dir, "in");
      await writeFile(input, bytes);
      const webp = join(dir, "out.webp");
      if ((await runFfmpeg(binary, imagePreviewArgs(input, webp, width))) === 0) {
        const body = await readOrNull(webp);
        if (body) return { body, contentType: "image/webp" };
      }
      const jpg = join(dir, "out.jpg");
      if ((await runFfmpeg(binary, imagePreviewJpegArgs(input, jpg, width))) === 0) {
        const body = await readOrNull(jpg);
        if (body) return { body, contentType: "image/jpeg" };
      }
      return null;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
