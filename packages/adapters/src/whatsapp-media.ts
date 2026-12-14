/**
 * What a file needs before WhatsApp takes it as media, and what a voice message needs before an iPhone plays it
 * (docs/adr/doug-0034-whatsapp-files.md, addendum 2026-11-21), made by ffmpeg on this server.
 *
 * The whatsmeow gateway checks the bytes, not the name: a video goes as one only when it really is an MP4, and a
 * picture only when it is a JPEG, a PNG or a WebP. An iPhone's video is a QuickTime file (often HEVC) and its photo a
 * HEIC, so as they come they could only go as documents. And WhatsApp's voice messages are Ogg Opus, which an
 * iPhone's player can't open: the app gets them as AAC in an M4A.
 */
import { findFfmpeg } from "./ffmpeg";

/** What ffmpeg read of a file: its container, its first video and audio codecs, its length and picture size. */
export interface MediaProbe {
  /** ffmpeg's names for the container (`mov,mp4,m4a,3gp,3g2,mj2`, `matroska,webm`); null: unread. */
  container: string | null;
  video: string | null;
  audio: string | null;
  seconds: number | null;
  width: number | null;
  height: number | null;
}

export interface WhatsAppMediaTools {
  probe(path: string): Promise<MediaProbe>;
  /** `input` as an MP4 WhatsApp plays: streams copied (`transcode` false) or made H.264 + AAC. True: written. */
  video(input: string, output: string, options: { transcode: boolean; gif?: boolean }): Promise<boolean>;
  /** A picture of another type (HEIC, AVIF, BMP, TIFF) as a JPEG. */
  picture(input: string, output: string): Promise<boolean>;
  /** A recording as AAC in an M4A, which every phone plays. */
  voice(input: string, output: string): Promise<boolean>;
  /** A recording as mono Ogg Opus, which Meta Cloud API requires for native WhatsApp voice notes. */
  oggVoice(input: string, output: string): Promise<boolean>;
  /** 64 loudness bars (0..100), matching WhatsApp's native voice waveform; null when unread. */
  waveform(input: string): Promise<number[] | null>;
  /** A video's first frame as a small JPEG: the picture a video shows before it plays. */
  poster(input: string, output: string): Promise<boolean>;
}

/**
 * The longest side a video made here keeps: WhatsApp's own apps send at most 720p-ish (1280), which keeps a long video
 * a video instead of a document.
 */
export const VIDEO_LONG_SIDE = 1280;

/** `Duration: 00:01:02.50` in seconds; null when absent. */
const durationOf = (out: string) => {
  const m = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(out);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
};

/** What ffmpeg prints when it opens a file (`ffmpeg -i file`), read into a `MediaProbe`. */
export function probeOf(out: string): MediaProbe {
  const container = /Input #0,\s*([^,]+(?:,[^,\s]+)*),\s*from/.exec(out)?.[1]?.trim() ?? null;
  const videoLine = /Stream #0:\d+[^:]*:\s*Video:\s*([^\n]+)/.exec(out)?.[1] ?? null;
  const audioLine = /Stream #0:\d+[^:]*:\s*Audio:\s*([^\n]+)/.exec(out)?.[1] ?? null;
  const codec = (line: string | null) => (line ? (/^([a-z0-9_]+)/i.exec(line)?.[1]?.toLowerCase() ?? null) : null);
  const size = videoLine ? /\b(\d{2,5})x(\d{2,5})\b/.exec(videoLine) : null;
  return {
    container,
    video: codec(videoLine),
    audio: codec(audioLine),
    seconds: durationOf(out),
    width: size ? Number(size[1]) : null,
    height: size ? Number(size[2]) : null,
  };
}

/**
 * What a video needs to go as a WhatsApp video: a new container around the same streams (`remux`: H.264 with AAC or
 * no sound, an iPhone's QuickTime included, a second's work), or new streams (`transcode`: HEVC, VP9, …, which some
 * phones on the other side can't play). ffmpeg names a .mov and an .mp4 alike (`mov,mp4,…`), and the gateway reads
 * the file's brand, so even an MP4 is written again with ffmpeg's own: copying costs little and leaves no doubt.
 */
export function videoNeeds(probe: MediaProbe): "remux" | "transcode" {
  const audioOk = probe.audio === null || probe.audio === "aac";
  return probe.video === "h264" && audioOk ? "remux" : "transcode";
}

const base = (input: string) => ["-hide_banner", "-loglevel", "error", "-y", "-i", input];

/** ffmpeg's arguments for `input` as an MP4 WhatsApp plays, its index at the front. */
export function videoArgs(input: string, output: string, options: { transcode: boolean; gif?: boolean }): string[] {
  const side = VIDEO_LONG_SIDE;
  const streams = options.gif ? ["-map", "0:v:0", "-an"] : ["-map", "0:v:0", "-map", "0:a:0?"];
  const codecs = options.transcode
    ? [
        "-vf",
        `scale='if(gt(iw,ih),min(${side},iw),-2)':'if(gt(iw,ih),-2,min(${side},ih))'`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-profile:v",
        "high",
        "-pix_fmt",
        "yuv420p",
        ...(options.gif ? [] : ["-c:a", "aac", "-b:a", "128k", "-ac", "2"]),
        // A server that also answers people: two threads, never all of them.
        "-threads",
        "2",
      ]
    : ["-c", "copy"];
  return [...base(input), ...streams, ...codecs, "-movflags", "+faststart", "-f", "mp4", output];
}

/** ffmpeg's arguments for a picture as a JPEG (its first frame, for a HEIC's grid or an animated one). */
export const pictureArgs = (input: string, output: string) => [
  ...base(input),
  "-frames:v",
  "1",
  "-q:v",
  "3",
  "-f",
  "mjpeg",
  output,
];

/** ffmpeg's arguments for a recording as AAC in an M4A, mono at 64k: a voice, not music. */
export const voiceArgs = (input: string, output: string) => [
  ...base(input),
  "-vn",
  "-c:a",
  "aac",
  "-b:a",
  "64k",
  "-ac",
  "1",
  "-movflags",
  "+faststart",
  "-f",
  "ipod",
  output,
];

/** ffmpeg's arguments for a recording as mono Ogg Opus at 32k, as Meta Cloud API requires for voice notes. */
export const oggVoiceArgs = (input: string, output: string) => [
  ...base(input),
  "-vn",
  "-c:a",
  "libopus",
  "-b:a",
  "32k",
  "-ac",
  "1",
  "-ar",
  "48000",
  "-application",
  "voip",
  "-f",
  "ogg",
  output,
];

/** ffmpeg's arguments for a video's first frame as a JPEG with its long side at 480. */
export const posterArgs = (input: string, output: string) => [
  ...base(input),
  "-frames:v",
  "1",
  "-vf",
  "scale='if(gt(iw,ih),min(480,iw),-2)':'if(gt(iw,ih),-2,min(480,ih))'",
  "-q:v",
  "5",
  "-f",
  "mjpeg",
  output,
];

/** Number of loudness bars WhatsApp stores in a voice note's `waveform` payload. */
export const WHATSAPP_WAVEFORM_BARS = 64;
const WAVEFORM_PCM_MAX_BYTES = 16 * 1024 * 1024;

/** ffmpeg's arguments for mono 8 kHz signed 16-bit PCM on stdout, to compute a voice waveform. */
export const waveformArgs = (input: string) => [
  ...base(input),
  "-vn",
  "-ac",
  "1",
  "-ar",
  "8000",
  "-f",
  "s16le",
  "pipe:1",
];

/** Computes `bars` loudness values (0..100, as WhatsApp draws them) from 16-bit signed LE PCM bytes. */
export function waveformFromPcm(pcm: Uint8Array, bars = WHATSAPP_WAVEFORM_BARS): number[] | null {
  const samples = Math.floor(pcm.byteLength / 2);
  if (samples === 0 || bars <= 0) return null;
  const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2);
  const rms = new Array<number>(bars).fill(0);
  let peak = 0;
  for (let bar = 0; bar < bars; bar++) {
    const start = Math.min(samples - 1, Math.floor((bar * samples) / bars));
    const end = Math.max(start + 1, Math.min(samples, Math.floor(((bar + 1) * samples) / bars)));
    let sum = 0;
    for (let i = start; i < end; i++) {
      const sample = view.getInt16(i * 2, true) / 32768;
      sum += sample * sample;
    }
    const level = Math.sqrt(sum / (end - start));
    rms[bar] = level;
    if (level > peak) peak = level;
  }
  if (peak < 1e-4) return rms.map(() => 0);
  return rms.map((level) => Math.min(100, Math.max(0, Math.round((level / peak) ** 0.75 * 100))));
}

/** Encodes loudness bars (`0..100`) into WhatsApp's base64 `waveform` byte array. */
export function encodeWhatsAppWaveform(bars: readonly number[]): string {
  return Buffer.from(Uint8Array.from(bars, (bar) => Math.min(100, Math.max(0, Math.round(bar))))).toString("base64");
}

/** One ffmpeg call's longest wait: a long video made H.264 again on two threads. */
const LONG_MS = 30 * 60_000;
const SHORT_MS = 60_000;

async function run(binary: string, args: string[], timeoutMs: number) {
  const proc = Bun.spawn([binary, ...args], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]).finally(() =>
    clearTimeout(timer),
  );
  return { code, err };
}

async function runStdout(
  binary: string,
  args: string[],
  timeoutMs: number,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const proc = Bun.spawn([binary, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  let timedOut = false;
  let capped = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);
  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = proc.stdout.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const room = maxBytes - total;
      if (room <= 0) {
        capped = true;
        proc.kill();
        break;
      }
      const slice = value.byteLength > room ? value.subarray(0, room) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (value.byteLength > room) {
        capped = true;
        proc.kill();
        break;
      }
    }
    const code = await proc.exited;
    if (timedOut || (!capped && code !== 0) || total === 0) return null;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

const wrote = async (path: string) => {
  const file = Bun.file(path);
  return (await file.exists()) && file.size > 0;
};

/** ffmpeg on this server's path, or null: without it files go as they came (a video that isn't MP4 as a document). */
export function createFfmpegWhatsAppMedia(binary = findFfmpeg()): WhatsAppMediaTools | null {
  if (!binary) return null;
  const make = async (args: string[], output: string, timeoutMs: number) =>
    (await run(binary, args, timeoutMs)).code === 0 && (await wrote(output));
  return {
    // Opening it with no output prints what it is and ends with an error: only what it printed is read.
    probe: async (path) => probeOf((await run(binary, ["-hide_banner", "-i", path], SHORT_MS)).err),
    video: (input, output, options) =>
      make(videoArgs(input, output, options), output, options.transcode ? LONG_MS : SHORT_MS * 5),
    picture: (input, output) => make(pictureArgs(input, output), output, SHORT_MS),
    voice: (input, output) => make(voiceArgs(input, output), output, SHORT_MS * 2),
    oggVoice: (input, output) => make(oggVoiceArgs(input, output), output, SHORT_MS * 2),
    waveform: async (input) => {
      const pcm = await runStdout(binary, waveformArgs(input), SHORT_MS, WAVEFORM_PCM_MAX_BYTES);
      return pcm ? waveformFromPcm(pcm) : null;
    },
    poster: (input, output) => make(posterArgs(input, output), output, SHORT_MS),
  };
}
