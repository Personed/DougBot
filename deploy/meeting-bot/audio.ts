import { existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * PulseAudio null-sink capture with speaker-change chunking & sample-clock drift correction
 * (docs/adr/doug-0126-meeting-bot.md).
 *
 * - Runs only AFTER the transparency gate is confirmed (never started before).
 * - Samples PCM 16 kHz mono (`parec` on `<sink>.monitor`, `module-suspend-on-idle` disabled).
 * - Tracks sample clock vs monotonic clock; drift > 200 ms inserts silence padding and emits `gap_marked`.
 * - Cuts WebM/Opus chunks on DOM speaker changes (min 3 s, target 6-12 s, max 20 s) with 300 ms overlap.
 * - Discards incoming audio immediately while `paused` (never queues paused audio).
 */

export const SAMPLE_RATE = 16_000;
export const BYTES_PER_SAMPLE = 2; // s16le mono
export const BYTES_PER_MS = (SAMPLE_RATE * BYTES_PER_SAMPLE) / 1000; // 32 bytes/ms
export const MIN_CHUNK_MS = 3_000;
export const TARGET_CHUNK_MS = 9_000;
export const MAX_CHUNK_MS = 20_000;
export const OVERLAP_MS = 300;
export const DRIFT_CORRECTION_MS = 200;

export interface AudioChunkReady {
  bytes: Uint8Array;
  contentType: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  speakers: Array<{ name: string; shareMs: number }>;
  confidence: "high" | "medium" | "low";
}

/** Simple RMS voice activity detector on 16-bit signed LE PCM. */
export function hasSpeechEnergy(pcm: Uint8Array, threshold = 180): boolean {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let sumSq = 0;
  const count = Math.floor(pcm.byteLength / 2);
  if (count === 0) return false;
  for (let i = 0; i < count; i += 4) {
    const s = view.getInt16(i * 2, true);
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, Math.ceil(count / 4)));
  return rms >= threshold;
}

/** Encodes raw 16 kHz mono s16le PCM to WebM/Opus (24 kbps) using ffmpeg. */
export async function encodePcmToWebmOpus(pcm: Uint8Array): Promise<Uint8Array> {
  const proc = Bun.spawn(
    [
      "ffmpeg",
      "-loglevel",
      "error",
      "-f",
      "s16le",
      "-ar",
      String(SAMPLE_RATE),
      "-ac",
      "1",
      "-i",
      "pipe:0",
      "-c:a",
      "libopus",
      "-b:a",
      "24k",
      "-application",
      "voip",
      "-f",
      "webm",
      "pipe:1",
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "ignore" },
  );
  proc.stdin.write(pcm);
  proc.stdin.end();
  const out = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
  await proc.exited;
  return out;
}

export class SpeakerAudioCapturer {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private paused = false;
  private stopped = false;
  private startedAtMonoMs = 0;
  private totalSamplesMs = 0;
  private chunkStartMs = 0;
  private pcmChunks: Uint8Array[] = [];
  private pcmBytes = 0;
  private overlapTail: Uint8Array = new Uint8Array(0);
  private currentSpeaker = "";
  private speakerMs = new Map<string, number>();
  private lastSpeakerTickMs = 0;

  constructor(
    private readonly sinkMonitor: string,
    private readonly callbacks: {
      onChunk: (chunk: AudioChunkReady) => void;
      onDriftGap: (startMs: number, endMs: number) => void;
    },
  ) {}

  setPaused(paused: boolean) {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      // Discard any buffered unemitted audio immediately when entering paused state
      this.pcmChunks = [];
      this.pcmBytes = 0;
      this.overlapTail = new Uint8Array(0);
      this.speakerMs.clear();
    }
  }

  /** Called by the DOM poller (~250 ms) with the currently active speaker name(s). */
  observeSpeaker(speakerName: string) {
    const now = Date.now();
    if (this.lastSpeakerTickMs === 0) this.lastSpeakerTickMs = now;
    const dt = Math.max(0, Math.min(2000, now - this.lastSpeakerTickMs));
    this.lastSpeakerTickMs = now;

    if (this.paused) return;
    const norm = speakerName.trim();
    if (norm) {
      this.speakerMs.set(norm, (this.speakerMs.get(norm) ?? 0) + dt);
    }

    const bufferedMs = this.pcmBytes / BYTES_PER_MS;
    if (norm && this.currentSpeaker && norm !== this.currentSpeaker && bufferedMs >= MIN_CHUNK_MS) {
      void this.flushChunk();
    }
    if (norm) this.currentSpeaker = norm;
  }

  start() {
    if (this.proc || this.stopped) return;
    this.startedAtMonoMs = Date.now();
    this.chunkStartMs = 0;
    this.proc = Bun.spawn(
      [
        "parec",
        "--device",
        this.sinkMonitor,
        "--format=s16le",
        `--rate=${SAMPLE_RATE}`,
        "--channels=1",
        "--latency-msec=100",
      ],
      { stdout: "pipe", stderr: "ignore" },
    );
    void this.readLoop();
  }

  private async readLoop() {
    const stdout = this.proc?.stdout;
    if (!stdout || typeof stdout === "number") return;
    const reader = stdout.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || this.stopped) break;
        if (!value || value.byteLength === 0) continue;

        const chunkMs = value.byteLength / BYTES_PER_MS;
        this.totalSamplesMs += chunkMs;

        // Sample clock vs monotonic clock drift check (> 200 ms corrected with silence + gap)
        const monoElapsedMs = Date.now() - this.startedAtMonoMs;
        const driftMs = monoElapsedMs - this.totalSamplesMs;
        if (driftMs > DRIFT_CORRECTION_MS) {
          const padMs = Math.min(5000, Math.floor(driftMs));
          const gapStart = Math.round(this.totalSamplesMs);
          this.totalSamplesMs += padMs;
          if (!this.paused) {
            this.callbacks.onDriftGap(gapStart, Math.round(this.totalSamplesMs));
          }
        }

        if (this.paused) continue;

        this.pcmChunks.push(value);
        this.pcmBytes += value.byteLength;
        const bufferedMs = this.pcmBytes / BYTES_PER_MS;

        if (bufferedMs >= MAX_CHUNK_MS) {
          await this.flushChunk();
        } else if (bufferedMs >= TARGET_CHUNK_MS && !hasSpeechEnergy(value, 140)) {
          // Natural pause boundary between target (9 s) and max (20 s)
          await this.flushChunk();
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  async flushChunk() {
    if (this.pcmBytes < MIN_CHUNK_MS * BYTES_PER_MS * 0.5) return;
    const chunks = this.pcmChunks;
    const bodyBytes = this.pcmBytes;
    const tail = this.overlapTail;
    const startMs = Math.max(0, Math.round(this.chunkStartMs));
    const durationMs = Math.round((tail.byteLength + bodyBytes) / BYTES_PER_MS);
    const endMs = startMs + durationMs;

    this.pcmChunks = [];
    this.pcmBytes = 0;
    this.chunkStartMs = Math.max(0, endMs - OVERLAP_MS);

    const speakerSnapshot = [...this.speakerMs.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, shareMs]) => ({ name, shareMs }));
    this.speakerMs.clear();

    const combined = new Uint8Array(tail.byteLength + bodyBytes);
    combined.set(tail, 0);
    let offset = tail.byteLength;
    for (const c of chunks) {
      combined.set(c, offset);
      offset += c.byteLength;
    }

    const overlapBytes = Math.min(combined.byteLength, OVERLAP_MS * BYTES_PER_MS);
    this.overlapTail = combined.slice(combined.byteLength - overlapBytes);

    if (!hasSpeechEnergy(combined)) return; // Silence = zero STT cost

    const encoded = await encodePcmToWebmOpus(combined);
    if (encoded.byteLength === 0) return;

    const confidence: "high" | "medium" | "low" =
      speakerSnapshot.length === 1 ? "high" : speakerSnapshot.length > 1 ? "low" : "medium";
    this.callbacks.onChunk({
      bytes: encoded,
      contentType: "audio/webm",
      startMs,
      endMs,
      durationMs,
      speakers: speakerSnapshot.slice(0, 2),
      confidence,
    });
  }

  async stop() {
    this.stopped = true;
    if (!this.paused) await this.flushChunk().catch(() => {});
    try {
      this.proc?.kill();
    } catch {}
    this.proc = null;
  }
}

/** Starts a dedicated PulseAudio daemon with `module-suspend-on-idle` disabled and a null-sink. */
export async function ensurePulseNullSink(sinkName = "talos_meeting"): Promise<string | null> {
  const pulseDir = join(tmpdir(), "talos-pulse");
  try {
    const check = Bun.spawn(["which", "pulseaudio"], { stdout: "ignore", stderr: "ignore" });
    if ((await check.exited) !== 0) return null;
    const sockPath = join(pulseDir, "native");
    if (existsSync(sockPath)) {
      try {
        unlinkSync(sockPath);
      } catch {}
    }
    Bun.spawn(
      [
        "pulseaudio",
        "--start",
        "--exit-idle-time=-1",
        "--disallow-exit",
        "--load=module-null-sink sink_name=" + sinkName,
        "--load=module-native-protocol-unix",
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    await Bun.sleep(600);
    // Explicitly unload module-suspend-on-idle so the sample clock never stalls in silence
    await Bun.spawn(["pactl", "unload-module", "module-suspend-on-idle"], { stdout: "ignore", stderr: "ignore" })
      .exited;
    await Bun.spawn(["pactl", "set-default-sink", sinkName], { stdout: "ignore", stderr: "ignore" }).exited;
    return `${sinkName}.monitor`;
  } catch {
    return null;
  }
}
