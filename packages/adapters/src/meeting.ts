import type { EgressUpstream } from "./machine-protocol";

/**
 * Optional adapter for external meeting calls (docs/adr/doug-0126-meeting-bot.md).
 * Strictly unidirectional pull (`talos -> meeting-egress -> meeting-bot`): no webhooks,
 * no provider API keys inside the browser container, and 1 session per container worker.
 */

export const MEETING_PROTOCOL_VERSION = 1;

export const MEETING_PLATFORMS = ["google_meet", "microsoft_teams"] as const;
export type MeetingPlatform = (typeof MEETING_PLATFORMS)[number];

export const MEETING_STATES = [
  "requested",
  "joining",
  "in_lobby",
  "gating",
  "live",
  "paused",
  "leaving",
  "ended",
  "interrupted",
  "failed",
] as const;
export type MeetingSessionState = (typeof MEETING_STATES)[number];

export const MEETING_TERMINAL_STATES: ReadonlySet<MeetingSessionState> = new Set(["ended", "interrupted", "failed"]);

export const MEETING_FAILURE_REASONS = [
  "captcha",
  "bot_blocked",
  "signin_required",
  "lobby_timeout",
  "denied",
  "chat_closed",
  "notice_unconfirmed",
  "chat_lost",
  "platform_changed",
  "media_unreachable",
  "egress_lost",
  "network",
  "bridge_lost",
  "worker_lost",
  "limit",
] as const;
export type MeetingFailureReason = (typeof MEETING_FAILURE_REASONS)[number];

export type MeetingSpeakerConfidence = "high" | "medium" | "low";

export interface MeetingParticipant {
  /** Platform-scoped id when readable, else null. */
  id: string | null;
  /** Sanitized single-line display name (<= 80 chars, untrusted external text). */
  name: string;
}

export interface MeetingAudioSpeakerShare {
  name: string;
  shareMs: number;
}

export type MeetingFeedEvent =
  | { seq: number; at: string; kind: "state_changed"; state: MeetingSessionState; reason?: MeetingFailureReason }
  | { seq: number; at: string; kind: "transparency_posted"; code: string }
  | { seq: number; at: string; kind: "transparency_reposted"; code: string; trigger: "late_join" | "periodic_fallback" }
  | { seq: number; at: string; kind: "participants_changed"; participants: MeetingParticipant[]; totalCount: number }
  | {
      seq: number;
      at: string;
      kind: "audio_ready";
      startMs: number;
      endMs: number;
      durationMs: number;
      contentType: string;
      speakers: MeetingAudioSpeakerShare[];
      confidence: MeetingSpeakerConfidence;
    }
  | { seq: number; at: string; kind: "stop_requested" }
  | {
      seq: number;
      at: string;
      kind: "gap_marked";
      reason: "paused" | "tab_reloaded" | "stt_failed" | "clock_drift";
      startMs: number;
      endMs: number;
    }
  | { seq: number; at: string; kind: "ended"; durationSeconds: number }
  | { seq: number; at: string; kind: "failed"; reason: MeetingFailureReason; durationSeconds: number };

export interface MeetingWorkerHealth {
  workerId: string;
  workerUrl: string;
  protocolVersion: number;
  bootId: string;
  busy: boolean;
  activeSessionId: string | null;
  platforms: MeetingPlatform[];
}

export interface MeetingTunnelRequest {
  sessionId: string;
  mode: "direct" | "strict_upstream";
  proxyUser: string;
  proxyPass: string;
  ttlSec: number;
  upstream?: EgressUpstream | null;
}

export interface MeetingStartRequest {
  sessionId: string;
  platform: MeetingPlatform;
  meetingUrl: string;
  displayName: string;
  transparencyNotice: string;
  sessionCode: string;
  lobbyTimeoutSec: number;
  maxDurationSec: number;
  emptyRoomTimeoutSec: number;
  proxyUser: string;
  proxyPass: string;
  useLogoCamera?: boolean;
}

export interface MeetingStartResult {
  workerId: string;
  workerUrl: string;
  bootId: string;
  state: MeetingSessionState;
}

export interface MeetingFeedResponse {
  bootId: string;
  state: MeetingSessionState;
  events: MeetingFeedEvent[];
}

export interface MeetingAudioChunk {
  bytes: Uint8Array;
  contentType: string;
}

export class MeetingBridgeError extends Error {
  constructor(
    readonly code: "unavailable" | "busy" | "not_found" | "protocol_mismatch" | "auth" | "failed",
    message: string,
  ) {
    super(message);
    this.name = "MeetingBridgeError";
  }
}

export interface MeetingBridge {
  readonly name: string;
  /** Lists configured worker endpoints' health. Unreachable workers are omitted rather than throwing. */
  health(): Promise<MeetingWorkerHealth[]>;
  /**
   * Provisions the per-session egress tunnel and creates the session atomically on the first free worker
   * (`PUT /v1/sessions/:id`; a 409 busy worker advances to the next configured worker).
   */
  startSession(tunnel: MeetingTunnelRequest, session: MeetingStartRequest): Promise<MeetingStartResult>;
  /** Long-polls events after `afterSeq` on the worker bound to `workerUrl`. */
  pullFeed(workerUrl: string, sessionId: string, afterSeq: number, waitSec?: number): Promise<MeetingFeedResponse>;
  /** Downloads one WebM/Opus audio chunk referenced by an `audio_ready` event. */
  fetchAudio(workerUrl: string, sessionId: string, seq: number): Promise<MeetingAudioChunk>;
  /** Confirms persistence up to `seq`, allowing the sidecar to free its tmpfs buffer. */
  ack(workerUrl: string, sessionId: string, seq: number): Promise<void>;
  /** Requests a graceful exit and final flush. */
  leave(workerUrl: string, sessionId: string): Promise<void>;
  /** Cleans up any remaining sidecar state and tears down the egress tunnel. */
  cleanup(workerUrl: string, sessionId: string): Promise<void>;
}

/**
 * HTTP client for the self-hosted `(meeting-egress, meeting-bot)` pair pool (ADR doug-0126).
 * `workerUrls` accepts one or more comma-separated base URLs (`http://meeting-egress:8090`).
 */
export function createHttpMeetingBridge(options: {
  workerUrls: string[];
  apiKey: string;
  fetch?: typeof fetch;
}): MeetingBridge {
  const http = options.fetch ?? fetch;
  const urls = options.workerUrls.map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean);
  const headers = (extra: Record<string, string> = {}): Record<string, string> => ({
    authorization: `Bearer ${options.apiKey}`,
    ...extra,
  });

  async function probeWorker(workerUrl: string): Promise<MeetingWorkerHealth | null> {
    try {
      const res = await http(`${workerUrl}/health`, {
        headers: headers(),
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as {
        protocolVersion?: number;
        workerId?: string;
        bootId?: string;
        busy?: boolean;
        activeSessionId?: string | null;
        platforms?: string[];
      };
      if (typeof body.protocolVersion !== "number" || typeof body.bootId !== "string") return null;
      return {
        workerId: body.workerId || workerUrl,
        workerUrl,
        protocolVersion: body.protocolVersion,
        bootId: body.bootId,
        busy: Boolean(body.busy),
        activeSessionId: body.activeSessionId ?? null,
        platforms: (Array.isArray(body.platforms) ? body.platforms : []).filter((p): p is MeetingPlatform =>
          (MEETING_PLATFORMS as readonly string[]).includes(p),
        ),
      };
    } catch {
      return null;
    }
  }

  return {
    name: "http-meeting-bridge",
    async health() {
      const results = await Promise.all(urls.map(probeWorker));
      return results.filter((r): r is MeetingWorkerHealth => r !== null);
    },

    async startSession(tunnel, session) {
      if (urls.length === 0) {
        throw new MeetingBridgeError("unavailable", "No meeting worker configured.");
      }
      const probed = await Promise.all(urls.map(async (u) => ({ url: u, health: await probeWorker(u) })));
      // Prefer healthy non-busy workers matching protocolVersion first; try remaining reachable workers if needed.
      const candidates = probed
        .filter((p) => p.health !== null)
        .sort((a, b) => Number(a.health!.busy) - Number(b.health!.busy));

      if (candidates.length === 0) {
        throw new MeetingBridgeError("unavailable", "No meeting worker answered /health.");
      }

      let sawBusy = false;
      let sawProtocolMismatch = false;
      for (const candidate of candidates) {
        const h = candidate.health!;
        if (h.protocolVersion !== MEETING_PROTOCOL_VERSION) {
          sawProtocolMismatch = true;
          continue;
        }
        const tunnelRes = await http(`${candidate.url}/v1/tunnels/${encodeURIComponent(tunnel.sessionId)}`, {
          method: "PUT",
          headers: headers({ "content-type": "application/json" }),
          body: JSON.stringify(tunnel),
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null);
        if (!tunnelRes?.ok) {
          if (tunnelRes?.status === 401 || tunnelRes?.status === 403) {
            throw new MeetingBridgeError("auth", "Meeting egress rejected MEETING_BRIDGE_KEY.");
          }
          continue;
        }

        const startRes = await http(`${candidate.url}/v1/sessions/${encodeURIComponent(session.sessionId)}`, {
          method: "PUT",
          headers: headers({ "content-type": "application/json" }),
          body: JSON.stringify(session),
          signal: AbortSignal.timeout(15_000),
        }).catch(() => null);

        if (startRes?.status === 409) {
          sawBusy = true;
          await http(`${candidate.url}/v1/tunnels/${encodeURIComponent(tunnel.sessionId)}`, {
            method: "DELETE",
            headers: headers(),
            signal: AbortSignal.timeout(5_000),
          }).catch(() => {});
          continue;
        }
        if (!startRes?.ok) {
          await http(`${candidate.url}/v1/tunnels/${encodeURIComponent(tunnel.sessionId)}`, {
            method: "DELETE",
            headers: headers(),
            signal: AbortSignal.timeout(5_000),
          }).catch(() => {});
          if (startRes?.status === 401 || startRes?.status === 403) {
            throw new MeetingBridgeError("auth", "Meeting worker rejected MEETING_BRIDGE_KEY.");
          }
          continue;
        }

        const body = (await startRes.json()) as {
          workerId?: string;
          bootId?: string;
          state?: MeetingSessionState;
        };
        return {
          workerId: body.workerId || h.workerId,
          workerUrl: candidate.url,
          bootId: body.bootId || h.bootId,
          state: body.state || "joining",
        };
      }

      if (sawBusy) {
        throw new MeetingBridgeError("busy", "Every meeting worker is currently running another call.");
      }
      if (sawProtocolMismatch) {
        throw new MeetingBridgeError(
          "protocol_mismatch",
          `Meeting worker protocolVersion does not match expected v${MEETING_PROTOCOL_VERSION}.`,
        );
      }
      throw new MeetingBridgeError("failed", "Could not start the meeting session on any worker.");
    },

    async pullFeed(workerUrl, sessionId, afterSeq, waitSec = 20) {
      const base = workerUrl.replace(/\/+$/, "");
      const res = await http(
        `${base}/v1/sessions/${encodeURIComponent(sessionId)}/feed?after=${afterSeq}&wait=${waitSec}`,
        {
          headers: headers(),
          signal: AbortSignal.timeout((waitSec + 10) * 1000),
        },
      );
      if (res.status === 404) throw new MeetingBridgeError("not_found", "Meeting session not found on worker.");
      if (res.status === 401 || res.status === 403) throw new MeetingBridgeError("auth", "Meeting worker auth failed.");
      if (!res.ok) throw new MeetingBridgeError("failed", `Meeting feed returned ${res.status}.`);
      return (await res.json()) as MeetingFeedResponse;
    },

    async fetchAudio(workerUrl, sessionId, seq) {
      const base = workerUrl.replace(/\/+$/, "");
      const res = await http(`${base}/v1/sessions/${encodeURIComponent(sessionId)}/audio/${seq}`, {
        headers: headers(),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 404) throw new MeetingBridgeError("not_found", `Audio chunk ${seq} not found.`);
      if (!res.ok) throw new MeetingBridgeError("failed", `Audio chunk fetch returned ${res.status}.`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const contentType = res.headers.get("content-type") || "audio/webm";
      return { bytes, contentType };
    },

    async ack(workerUrl, sessionId, seq) {
      const base = workerUrl.replace(/\/+$/, "");
      const res = await http(`${base}/v1/sessions/${encodeURIComponent(sessionId)}/ack`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ seq }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok && res.status !== 404) {
        throw new MeetingBridgeError("failed", `Meeting ack returned ${res.status}.`);
      }
    },

    async leave(workerUrl, sessionId) {
      const base = workerUrl.replace(/\/+$/, "");
      const res = await http(`${base}/v1/sessions/${encodeURIComponent(sessionId)}/leave`, {
        method: "POST",
        headers: headers(),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok && res.status !== 404) {
        throw new MeetingBridgeError("failed", `Meeting leave returned ${res.status}.`);
      }
    },

    async cleanup(workerUrl, sessionId) {
      const base = workerUrl.replace(/\/+$/, "");
      await Promise.all([
        http(`${base}/v1/sessions/${encodeURIComponent(sessionId)}`, {
          method: "DELETE",
          headers: headers(),
          signal: AbortSignal.timeout(5_000),
        }).catch(() => {}),
        http(`${base}/v1/tunnels/${encodeURIComponent(sessionId)}`, {
          method: "DELETE",
          headers: headers(),
          signal: AbortSignal.timeout(5_000),
        }).catch(() => {}),
      ]);
    },
  };
}

/** In-memory fake `MeetingBridge` for PGlite unit and integration tests (no Docker, no network). */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type FakeMeetingEventInput = DistributiveOmit<MeetingFeedEvent, "seq" | "at"> & { audio?: Uint8Array };

export interface FakeMeetingBridge extends MeetingBridge {
  readonly tunnels: Map<string, MeetingTunnelRequest>;
  readonly started: Map<string, MeetingStartRequest>;
  readonly ackedSeq: Map<string, number>;
  readonly leaveCalls: string[];
  readonly cleanupCalls: string[];
  pushEvent(sessionId: string, event: FakeMeetingEventInput): number;
  setBootId(bootId: string): void;
  setBusy(busy: boolean): void;
}

export function createFakeMeetingBridge(
  options: { workerId?: string; workerUrl?: string; bootId?: string; platforms?: MeetingPlatform[] } = {},
): FakeMeetingBridge {
  const workerId = options.workerId ?? "fake-worker-1";
  const workerUrl = options.workerUrl ?? "http://fake-meeting-egress:8090";
  const platforms = options.platforms ?? ["google_meet", "microsoft_teams"];
  let bootId = options.bootId ?? "boot-1";
  let forcedBusy = false;

  const tunnels = new Map<string, MeetingTunnelRequest>();
  const started = new Map<string, MeetingStartRequest>();
  const states = new Map<string, MeetingSessionState>();
  const eventsBySession = new Map<string, MeetingFeedEvent[]>();
  const audioByKey = new Map<string, MeetingAudioChunk>();
  const ackedSeq = new Map<string, number>();
  const leaveCalls: string[] = [];
  const cleanupCalls: string[] = [];
  let activeSessionId: string | null = null;

  const bridge: FakeMeetingBridge = {
    name: "fake-meeting-bridge",
    tunnels,
    started,
    ackedSeq,
    leaveCalls,
    cleanupCalls,
    setBootId(next) {
      bootId = next;
    },
    setBusy(next) {
      forcedBusy = next;
    },
    pushEvent(sessionId, raw) {
      const list = eventsBySession.get(sessionId) ?? [];
      const seq = list.length + 1;
      const { audio, ...rest } = raw as Record<string, unknown> & { audio?: Uint8Array };
      const ev = { ...rest, seq, at: new Date().toISOString() } as MeetingFeedEvent;
      list.push(ev);
      eventsBySession.set(sessionId, list);
      if (ev.kind === "audio_ready" && audio) {
        audioByKey.set(`${sessionId}:${seq}`, { bytes: audio, contentType: ev.contentType || "audio/webm" });
      }
      if (ev.kind === "state_changed") states.set(sessionId, ev.state);
      if (ev.kind === "ended") {
        states.set(sessionId, "ended");
        if (activeSessionId === sessionId) activeSessionId = null;
      }
      if (ev.kind === "failed") {
        states.set(sessionId, "failed");
        if (activeSessionId === sessionId) activeSessionId = null;
      }
      return seq;
    },
    async health() {
      return [
        {
          workerId,
          workerUrl,
          protocolVersion: MEETING_PROTOCOL_VERSION,
          bootId,
          busy: forcedBusy || activeSessionId !== null,
          activeSessionId,
          platforms,
        },
      ];
    },
    async startSession(tunnel, session) {
      if (forcedBusy || (activeSessionId !== null && activeSessionId !== session.sessionId)) {
        throw new MeetingBridgeError("busy", "Fake worker is busy.");
      }
      tunnels.set(tunnel.sessionId, tunnel);
      started.set(session.sessionId, session);
      activeSessionId = session.sessionId;
      states.set(session.sessionId, "joining");
      if (!eventsBySession.has(session.sessionId)) eventsBySession.set(session.sessionId, []);
      return { workerId, workerUrl, bootId, state: "joining" };
    },
    async pullFeed(_workerUrl, sessionId, afterSeq) {
      const list = eventsBySession.get(sessionId);
      if (!list) throw new MeetingBridgeError("not_found", "Session not found.");
      return {
        bootId,
        state: states.get(sessionId) ?? "joining",
        events: list.filter((e) => e.seq > afterSeq),
      };
    },
    async fetchAudio(_workerUrl, sessionId, seq) {
      const chunk = audioByKey.get(`${sessionId}:${seq}`);
      if (!chunk) throw new MeetingBridgeError("not_found", `Audio ${seq} missing.`);
      return chunk;
    },
    async ack(_workerUrl, sessionId, seq) {
      ackedSeq.set(sessionId, Math.max(ackedSeq.get(sessionId) ?? 0, seq));
      for (const [k] of audioByKey) {
        const [sid, s] = k.split(":");
        if (sid === sessionId && Number(s) <= seq) audioByKey.delete(k);
      }
    },
    async leave(_workerUrl, sessionId) {
      leaveCalls.push(sessionId);
      if (states.has(sessionId) && !MEETING_TERMINAL_STATES.has(states.get(sessionId)!)) {
        bridge.pushEvent(sessionId, { kind: "ended", durationSeconds: 60 });
      }
    },
    async cleanup(_workerUrl, sessionId) {
      cleanupCalls.push(sessionId);
      tunnels.delete(sessionId);
      if (activeSessionId === sessionId) activeSessionId = null;
    },
  };
  return bridge;
}
