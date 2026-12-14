import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFfmpeg } from "./ffmpeg";

/**
 * An agent's photo animated in one state, as a light looping GIF (docs/adr/doug-0167-animated-agent-pictures.md): the
 * middle square of the generated video, `AVATAR_GIF.side` pixels on a side, `AVATAR_GIF.fps` frames a second, at most
 * `AVATAR_GIF.seconds`, on one palette of `AVATAR_GIF.colors` made for the clip. `bounce` plays the clip forward and back
 * for a model that can't end on the first frame, so the loop never jumps.
 */
export type AvatarGif = (
  video: Uint8Array,
  options: { loop: "frames" | "bounce"; seconds?: number },
) => Promise<Uint8Array>;

/**
 * The GIF's numbers. 160 px covers the largest face that moves (the 112 px hero) on a 1.5x screen; 12 frames a second
 * keeps a breath smooth; 96 colors on a per-clip palette keep a face's skin without banding. A 3 s clip lands near
 * 300 KB, a bounce of 2.5 s near the same.
 */
export const AVATAR_GIF = { side: 160, fps: 12, seconds: 3, bounceSeconds: 2.5, colors: 96 } as const;
/**
 * The most an animated state weighs, made here or sent by a person: past it the clip is made again smaller and with
 * fewer colors (`GIF_STEPS`), and one still over it after the last step is refused (`AvatarGifTooHeavy`).
 */
export const AVATAR_GIF_MAX_BYTES = 600 * 1024;
/** The longest a GIF a person sends keeps: a loop, not a film. */
export const AVATAR_GIF_UPLOAD_SECONDS = 6;
/** Each try after the first, smaller each time. */
const GIF_STEPS = [
  { side: AVATAR_GIF.side, colors: AVATAR_GIF.colors, fps: AVATAR_GIF.fps },
  { side: 128, colors: 64, fps: AVATAR_GIF.fps },
  { side: 112, colors: 48, fps: 10 },
  { side: 96, colors: 32, fps: 8 },
] as const;

/** A clip that stays over `AVATAR_GIF_MAX_BYTES` at the smallest step. */
export class AvatarGifTooHeavy extends Error {
  constructor(readonly bytes: number) {
    super(`The GIF stays at ${bytes} bytes, over ${AVATAR_GIF_MAX_BYTES}`);
    this.name = "AvatarGifTooHeavy";
  }
}
/** The longest one conversion may take. */
const GIF_TIMEOUT_MS = 90_000;

/** ffmpeg's arguments for the GIF of `input`, written to `output`. */
export function avatarGifArgs(
  input: string,
  output: string,
  options: { loop: "frames" | "bounce"; seconds?: number; side?: number; colors?: number; fps?: number },
): string[] {
  const side = options.side ?? AVATAR_GIF.side;
  const colors = options.colors ?? AVATAR_GIF.colors;
  const fps = options.fps ?? AVATAR_GIF.fps;
  const seconds = options.seconds ?? (options.loop === "bounce" ? AVATAR_GIF.bounceSeconds : AVATAR_GIF.seconds);
  // The middle square, scaled down, at a steady rate; a bounce adds the clip played backwards.
  const base = `trim=0:${seconds},setpts=PTS-STARTPTS,crop='min(iw,ih)':'min(iw,ih)',scale=${side}:${side}:flags=lanczos,fps=${fps}`;
  const clip =
    options.loop === "bounce"
      ? `[0:v]${base},split[f][b];[b]reverse[r];[f][r]concat=n=2:v=1:a=0[v]`
      : `[0:v]${base}[v]`;
  const palette = `[v]split[p][q];[p]palettegen=max_colors=${colors}:stats_mode=diff[pal];[q][pal]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    input,
    "-filter_complex",
    `${clip};${palette}`,
    "-an",
    // Forever.
    "-loop",
    "0",
    "-threads",
    "2",
    output,
  ];
}

/** ffmpeg on this server's path, or null: without it the photo stays still. */
export function createFfmpegAvatarGif(binary = findFfmpeg()): AvatarGif | null {
  if (!binary) return null;
  const run = async (args: string[]) => {
    const proc = Bun.spawn([binary, ...args], { stdout: "ignore", stderr: "pipe" });
    const timer = setTimeout(() => proc.kill(), GIF_TIMEOUT_MS);
    const code = await proc.exited.finally(() => clearTimeout(timer));
    if (code !== 0) {
      const why = (await new Response(proc.stderr).text()).trim().slice(-400);
      throw new Error(`ffmpeg ended with ${code}: ${why}`);
    }
  };
  return async (video, options) => {
    const dir = await mkdtemp(join(tmpdir(), "avatar-gif-"));
    try {
      // ffmpeg reads the file by its bytes (an MP4, a WebM, a GIF), whatever its name says.
      const input = join(dir, "in");
      const output = join(dir, "out.gif");
      await writeFile(input, video);
      // A busy clip (a lot of change between frames) can come out heavy: again, smaller and with fewer colors.
      let size = 0;
      for (const step of GIF_STEPS) {
        await run(avatarGifArgs(input, output, { ...options, ...step }));
        const gif = new Uint8Array(await readFile(output));
        if (gif.byteLength <= AVATAR_GIF_MAX_BYTES) return gif;
        size = gif.byteLength;
      }
      throw new AvatarGifTooHeavy(size);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
