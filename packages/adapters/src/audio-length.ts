import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFfmpeg } from "./ffmpeg";

/**
 * A recording as the wallet relay bills and sends it (docs/adr/doug-0135-doug-wallet.md §8.6): one pass of ffmpeg
 * decodes one audio stream, chosen explicitly (the file's first, `0:a:0`, whatever its disposition says), to 16 kHz
 * mono samples with timestamps rewritten from the sample count, counts those samples (what the wallet pays by), and
 * encodes the same samples as Ogg/Opus (what the engine hears). The original never reaches an engine, so what is
 * measured and what is heard are the same samples by construction: another stream, a container that says less, or
 * timestamps that squeeze the sound can't make an engine hear more than was billed. A recording that can't be decoded
 * and encoded within the deadline is refused (`unreadable`, `late`), never sent unmeasured.
 *
 * Ogg/Opus rather than FLAC: at `SPEECH_OPUS_BITRATE` an hour is about 11 MB, under every engine's upload limit
 * (OpenAI's and Groq's 25 MB the smallest), while 16 kHz FLAC runs near 60 MB an hour; Opus at 24 kbit/s keeps
 * wideband speech (8 kHz of audio bandwidth, all the 16 kHz samples hold) with no loss transcription notices. Every
 * engine in `speech.ts` takes `audio/ogg`.
 */
export type SpeechAudio = (audio: Uint8Array, o?: { maxSeconds?: number }) => Promise<SpeechAudioResult>;

export type SpeechAudioResult =
  | {
      ok: true;
      /** The samples counted: what is billed. */
      seconds: number;
      /** Those samples as Ogg/Opus: what the engine is sent. */
      audio: Uint8Array;
      contentType: "audio/ogg";
    }
  /** `unreadable`: nothing decoded; `late`: past the deadline; `unavailable`: no ffmpeg on this server. */
  | { ok: false; why: "unreadable" | "late" | "unavailable" };

/** What the decoder writes for counting: 16 kHz, one channel, 16-bit samples. */
export const SPEECH_SAMPLE_RATE = 16_000;
const BYTES_PER_SECOND = SPEECH_SAMPLE_RATE * 2;
/** Opus's speech bitrate for the engine's copy. */
export const SPEECH_OPUS_BITRATE = "24k";

/**
 * The containers ffmpeg may read here: the recordings the relay takes. Never a playlist or a list of other files
 * (`hls`, `concat`, …), and only the file given (`-protocol_whitelist file`).
 */
const DEMUXERS = "mov,matroska,ogg,mp3,wav,flac,aac,amr,amrnb,amrwb,caf,aiff,w64,asf,mpegts";

/** The longest a recording may take to decode and encode: one of the longest voice clips, on a busy server. */
const DECODE_MS = 60_000;

/**
 * The lowest bitrate a recording is taken at: 6 kbit/s, under any voice codec a phone or browser records with (Opus
 * voice notes run 12 to 32 kbit/s, AMR-NB's lowest mode 4.75 plus its framing). It bounds what a file can hold before
 * it is decoded: the relay holds the price of that many seconds first, and stops reading there
 * (docs/adr/doug-0135-doug-wallet.md §8.6, addendum 2026-12-05).
 */
export const SPEECH_MIN_BYTES_PER_SECOND = 750;

/** The longest a recording of `bytes` can be, at `SPEECH_MIN_BYTES_PER_SECOND`; at least a second. */
export const maxSecondsOfBytes = (bytes: number) => Math.max(1, Math.ceil(bytes / SPEECH_MIN_BYTES_PER_SECOND));

/** Seconds from the bytes of 16 kHz mono 16-bit samples. */
export const secondsOfSamples = (bytes: number) => bytes / BYTES_PER_SECOND;

/** Counts the bytes of a stream without keeping them. */
async function countBytes(stream: ReadableStream<Uint8Array>): Promise<number> {
  let total = 0;
  for await (const chunk of stream) total += chunk.byteLength;
  return total;
}

/** ffmpeg on this server's path (the image has it, with libopus); without it nothing can be measured or sent. */
export function createFfmpegSpeechAudio(
  binary: string | null = findFfmpeg(),
  o: { deadlineMs?: number } = {},
): SpeechAudio {
  return async (audio, limits) => {
    // Past the most the caller paid for, decoding stops a second later: what reads longer is refused by its caller,
    // and never decoded to the end (a file made to unpack into hours).
    const cut = limits?.maxSeconds ? ["-t", String(limits.maxSeconds + 1)] : [];
    if (!binary) return { ok: false, why: "unavailable" };
    // On disk, never the decoded sound in memory: the input, and the Opus copy (about 3 KB a second).
    const dir = await mkdtemp(join(tmpdir(), "speech-audio-"));
    try {
      const input = join(dir, "in");
      const output = join(dir, "out.ogg");
      await writeFile(input, audio);
      const proc = Bun.spawn(
        [
          binary,
          "-hide_banner",
          "-nostdin",
          "-nostats",
          "-loglevel",
          "error",
          "-protocol_whitelist",
          "file",
          "-format_whitelist",
          DEMUXERS,
          // One thread for the decoder, the filters and each output: a decode never takes more than one core of the
          // relay's host (docs/adr/doug-0135-doug-wallet.md §8.6).
          "-threads",
          "1",
          "-filter_complex_threads",
          "1",
          "-i",
          input,
          // One stream, chosen here: the first audio stream, never ffmpeg's own pick by disposition. Timestamps
          // rewritten from the sample count before anything reads them; then the same samples go twice.
          "-filter_complex",
          `[0:a:0]asetpts=N/SR/TB,aresample=${SPEECH_SAMPLE_RATE},aformat=sample_fmts=s16:channel_layouts=mono,asplit=2[count][heard]`,
          "-map",
          "[count]",
          "-threads",
          "1",
          ...cut,
          "-f",
          "s16le",
          "pipe:1",
          "-map",
          "[heard]",
          "-threads",
          "1",
          "-c:a",
          "libopus",
          "-b:a",
          SPEECH_OPUS_BITRATE,
          "-application",
          "voip",
          "-map_metadata",
          "-1",
          ...cut,
          "-f",
          "ogg",
          output,
        ],
        { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
      );
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        proc.kill();
      }, o.deadlineMs ?? DECODE_MS);
      const [decodedBytes, , code] = await Promise.all([
        countBytes(proc.stdout),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      clearTimeout(timer);
      if (late) return { ok: false, why: "late" };
      if (code !== 0 || decodedBytes === 0) return { ok: false, why: "unreadable" };
      const heard = new Uint8Array(await readFile(output));
      if (heard.byteLength === 0) return { ok: false, why: "unreadable" };
      return { ok: true, seconds: secondsOfSamples(decodedBytes), audio: heard, contentType: "audio/ogg" };
    } catch {
      return { ok: false, why: "unreadable" };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
