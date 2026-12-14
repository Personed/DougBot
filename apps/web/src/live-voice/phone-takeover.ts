import type { PhoneTakeOverResult } from "@talos/client";
import { CAPTURE_WORKLET, echoSafe } from "./leg-house";
import type { ReadSpectrum } from "./VoiceWave";
import { foldBands } from "./voice-wave";

const LEAD_S = 0.06;

export interface PhoneTakeoverLeg {
  setMuted(muted: boolean): void;
  readSpectrum: ReadSpectrum;
  stop(): void;
}

/**
 * Opens an in-app bidirectional 16-bit PCM audio leg for taking over a live Doug phone call
 * over `/api/phone-calls/relay?ticket=`. Uses the shared AudioWorklet capture and WebRTC loopback
 * echo cancellation from `leg-house.ts`, and feeds live frequency bands to `VoiceWave`.
 */
export async function openPhoneTakeoverLeg(
  relay: Extract<PhoneTakeOverResult, { transport: "relay" }>,
  onClose: () => void,
): Promise<PhoneTakeoverLeg> {
  const micStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const track = micStream.getAudioTracks()[0];
  if (!track) {
    for (const t of micStream.getTracks()) t.stop();
    throw new Error("no microphone");
  }

  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${scheme}//${location.host}${relay.path}?ticket=${encodeURIComponent(relay.ticket)}`);
  ws.binaryType = "arraybuffer";

  const ctx = new AudioContext();
  const workletUrl = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: "application/javascript" }));
  let loop: { stream: MediaStream; close(): void } | null = null;
  let audioEl: HTMLAudioElement | null = null;
  let muted = false;
  let stopped = false;
  let playhead = 0;
  const playing = new Set<AudioBufferSourceNode>();

  const finish = () => {
    if (stopped) return;
    stopped = true;
    for (const node of playing) {
      try {
        node.stop();
      } catch {}
    }
    playing.clear();
    try {
      ws.close();
    } catch {}
    try {
      track.stop();
    } catch {}
    loop?.close();
    if (audioEl) {
      audioEl.pause();
      audioEl.srcObject = null;
      audioEl = null;
    }
    URL.revokeObjectURL(workletUrl);
    void ctx.close().catch(() => {});
    onClose();
  };

  try {
    await Promise.all([
      new Promise<void>((done, fail) => {
        ws.addEventListener("open", () => done(), { once: true });
        ws.addEventListener("error", () => fail(new Error("relay")), { once: true });
        ws.addEventListener("close", () => fail(new Error("relay")), { once: true });
      }),
      ctx.audioWorklet.addModule(workletUrl),
    ]);
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});

    const out = ctx.createMediaStreamDestination();
    const meAnalyser = ctx.createAnalyser();
    meAnalyser.fftSize = 256;
    const themAnalyser = ctx.createAnalyser();
    themAnalyser.fftSize = 256;

    const source = ctx.createMediaStreamSource(new MediaStream([track]));
    source.connect(meAnalyser);

    const capture = new AudioWorkletNode(ctx, "talos-pcm", {
      processorOptions: { rate: relay.sampleRate },
      numberOfInputs: 1,
      numberOfOutputs: 0,
    });
    capture.port.onmessage = (e) => {
      if (!stopped && !muted && ws.readyState === WebSocket.OPEN) ws.send(e.data as ArrayBuffer);
    };
    source.connect(capture);

    const played = await echoSafe(out.stream);
    loop = played;
    audioEl = new Audio();
    audioEl.autoplay = true;
    audioEl.srcObject = played.stream;
    void audioEl.play().catch(() => {});

    const meBins = new Uint8Array(meAnalyser.frequencyBinCount);
    const themBins = new Uint8Array(themAnalyser.frequencyBinCount);

    ws.addEventListener("message", (e) => {
      if (stopped || typeof e.data === "string") return;
      const pcm = new Int16Array(e.data as ArrayBuffer);
      if (pcm.length === 0) return;
      const buffer = ctx.createBuffer(1, pcm.length, relay.sampleRate);
      const ch = buffer.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) ch[i] = (pcm[i] ?? 0) / 0x8000;
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(themAnalyser);
      node.connect(out);
      const at = Math.max(playhead, ctx.currentTime + LEAD_S);
      node.start(at);
      playhead = at + buffer.duration;
      playing.add(node);
      node.onended = () => playing.delete(node);
    });
    ws.addEventListener("close", finish);

    return {
      setMuted(next: boolean) {
        muted = next;
        track.enabled = !next;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: next ? "mute" : "unmute" }));
        }
      },
      readSpectrum(me, them) {
        if (stopped) return;
        if (!muted) {
          meAnalyser.getByteFrequencyData(meBins);
          foldBands(meBins, ctx.sampleRate, me);
        }
        themAnalyser.getByteFrequencyData(themBins);
        foldBands(themBins, ctx.sampleRate, them);
      },
      stop: finish,
    };
  } catch (error) {
    finish();
    throw error;
  }
}
