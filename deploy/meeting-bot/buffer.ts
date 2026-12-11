/**
 * Bounded per-session event & audio buffer (max 64 MiB in tmpfs / memory) for pull delivery
 * (docs/adr/doug-0126-meeting-bot.md). Audio chunks are freed only after the server calls `POST /ack`.
 */

export const MAX_SESSION_BUFFER_BYTES = 64 * 1024 * 1024;

export interface BufferedEvent {
  seq: number;
  at: string;
  kind: string;
  [key: string]: unknown;
}

export interface BufferedAudio {
  bytes: Uint8Array;
  contentType: string;
}

export class SessionBuffer {
  private events: BufferedEvent[] = [];
  private audio = new Map<number, BufferedAudio>();
  private totalAudioBytes = 0;
  private nextSeq = 0;
  private ackedSeq = 0;
  private waiters = new Set<() => void>();

  constructor(private readonly maxAudioBytes = MAX_SESSION_BUFFER_BYTES) {}

  get lastSeq(): number {
    return this.nextSeq;
  }

  get audioBytesBuffered(): number {
    return this.totalAudioBytes;
  }

  push(event: Omit<BufferedEvent, "seq" | "at">, audio?: BufferedAudio): number {
    const seq = ++this.nextSeq;
    this.events.push({ ...event, seq, at: new Date().toISOString() });
    if (audio) {
      // Evict oldest unacked chunks if buffer would exceed 64 MiB cap
      while (this.totalAudioBytes + audio.bytes.byteLength > this.maxAudioBytes && this.audio.size > 0) {
        const oldestKey = this.audio.keys().next().value;
        if (oldestKey === undefined) break;
        const old = this.audio.get(oldestKey);
        if (old) this.totalAudioBytes -= old.bytes.byteLength;
        this.audio.delete(oldestKey);
      }
      this.audio.set(seq, audio);
      this.totalAudioBytes += audio.bytes.byteLength;
    }
    for (const wake of this.waiters) wake();
    this.waiters.clear();
    return seq;
  }

  eventsAfter(afterSeq: number): BufferedEvent[] {
    return this.events.filter((e) => e.seq > afterSeq);
  }

  async waitForEvents(afterSeq: number, waitMs: number): Promise<BufferedEvent[]> {
    const existing = this.eventsAfter(afterSeq);
    if (existing.length > 0 || waitMs <= 0) return existing;
    await new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.waiters.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, waitMs);
      this.waiters.add(wake);
    });
    return this.eventsAfter(afterSeq);
  }

  getAudio(seq: number): BufferedAudio | null {
    return this.audio.get(seq) ?? null;
  }

  ack(seq: number) {
    if (seq <= this.ackedSeq) return;
    this.ackedSeq = seq;
    this.events = this.events.filter((e) => e.seq > seq);
    for (const [k, chunk] of this.audio) {
      if (k <= seq) {
        this.totalAudioBytes -= chunk.bytes.byteLength;
        this.audio.delete(k);
      }
    }
  }

  clear() {
    this.events = [];
    this.audio.clear();
    this.totalAudioBytes = 0;
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }
}
