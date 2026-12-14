import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ensurePulseNullSink, SpeakerAudioCapturer } from "./audio";
import { ensureTALOSLogoY4m } from "./avatar";
import { SessionBuffer } from "./buffer";
import { type BrowserHandle, launchMeetingBrowser } from "./chrome";
import { googleMeetDriver } from "./drivers/google-meet";
import { microsoftTeamsDriver } from "./drivers/microsoft-teams";
import type { MeetingPlatformDriver } from "./drivers/types";
import { CHAT_LOST_TIMEOUT_MS, nextLateJoinRepostAt, ParticipantTracker, UNREADABLE_LIST_REPOST_MS } from "./gate";

/**
 * Single-session meeting-bot worker (docs/adr/doug-0126-meeting-bot.md).
 * Runs inside an isolated `internal: true` network (`meeting-media`) with zero API keys.
 * Listens on `:8092` exclusively for `meeting-egress` control forwarding.
 */

const PROTOCOL_VERSION = 1;
const WORKER_ID = process.env.MEETING_WORKER_ID || `meeting-bot-${randomUUID().slice(0, 8)}`;
const BOOT_ID = randomUUID();
const PROXY_URL = process.env.MEETING_EGRESS_PROXY_URL || "http://meeting-egress:8091";
const SERVER_ABSENT_LEAVE_MS = 10 * 60_000;
const MEMORY_RELOAD_MB = Number(process.env.MEETING_MEMORY_RELOAD_MB || 1700);
const LOGO_Y4M_PATH = process.env.MEETING_LOGO_Y4M || join("/tmp", "talos-notes-logo.y4m");

const DRIVERS: Record<string, MeetingPlatformDriver> = {
  google_meet: googleMeetDriver,
  microsoft_teams: microsoftTeamsDriver,
};

interface ActiveRun {
  sessionId: string;
  state: string;
  buffer: SessionBuffer;
  cancelled: boolean;
  lastPullMs: number;
  browser: BrowserHandle | null;
  capturer: SpeakerAudioCapturer | null;
  startedAtMs: number;
}

let active: ActiveRun | null = null;
const finishedBuffers = new Map<string, { state: string; buffer: SessionBuffer; finishedAtMs: number }>();

function pruneFinished() {
  const cutoff = Date.now() - 10 * 60_000;
  for (const [id, item] of finishedBuffers) {
    if (item.finishedAtMs < cutoff) {
      item.buffer.clear();
      finishedBuffers.delete(id);
    }
  }
}

async function runSession(
  run: ActiveRun,
  req: {
    platform: "google_meet" | "microsoft_teams";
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
  },
) {
  const driver = DRIVERS[req.platform];
  if (!driver) {
    run.state = "failed";
    run.buffer.push({ kind: "failed", reason: "platform_changed", durationSeconds: 0 });
    return;
  }

  const sinkMonitor = await ensurePulseNullSink("talos_meeting");
  const logoPath = req.useLogoCamera !== false ? await ensureTALOSLogoY4m(LOGO_Y4M_PATH) : null;
  const displayNum = 90 + Math.floor(Math.random() * 60);
  const debugPort = 19200 + Math.floor(Math.random() * 500);

  const setState = (state: string, reason?: string) => {
    run.state = state;
    run.buffer.push({ kind: "state_changed", state, ...(reason ? { reason } : {}) });
  };

  try {
    run.browser = await launchMeetingBrowser({
      proxyUrl: PROXY_URL,
      proxyUser: req.proxyUser,
      proxyPass: req.proxyPass,
      displayNum,
      debugPort,
      pulseSink: sinkMonitor ? "talos_meeting" : undefined,
      logoY4mPath: logoPath,
    });

    const joined = await driver.joinAndWaitLobby(
      run.browser,
      {
        meetingUrl: req.meetingUrl,
        displayName: req.displayName,
        transparencyNotice: req.transparencyNotice,
        sessionCode: req.sessionCode,
        lobbyTimeoutSec: req.lobbyTimeoutSec,
        useLogoCamera: Boolean(logoPath),
      },
      (s) => setState(s),
      () => run.cancelled,
    );

    if (!joined.ok) {
      run.state = "failed";
      run.buffer.push({ kind: "failed", reason: joined.reason, durationSeconds: 0 });
      return;
    }

    const joinedAtMs = Date.now();
    // Transparency Gate (fail-closed): audio capture process does NOT exist before confirmation!
    const gate = await driver.postAndConfirmNotice(run.browser, req.transparencyNotice, req.sessionCode);
    if (!gate.ok) {
      await driver.leaveCall(run.browser);
      run.state = "failed";
      run.buffer.push({ kind: "failed", reason: gate.reason, durationSeconds: 0 });
      return;
    }

    let lastNoticeMs = Date.now();
    run.buffer.push({ kind: "transparency_posted", code: req.sessionCode });
    setState("live");

    // Only start PulseAudio capture AFTER the transparency gate passes
    if (sinkMonitor) {
      run.capturer = new SpeakerAudioCapturer(sinkMonitor, {
        onChunk: (chunk) => {
          run.buffer.push(
            {
              kind: "audio_ready",
              startMs: chunk.startMs,
              endMs: chunk.endMs,
              durationMs: chunk.durationMs,
              contentType: chunk.contentType,
              speakers: chunk.speakers,
              confidence: chunk.confidence,
            },
            { bytes: chunk.bytes, contentType: chunk.contentType },
          );
        },
        onDriftGap: (startMs, endMs) => {
          run.buffer.push({ kind: "gap_marked", reason: "clock_drift", startMs, endMs });
        },
      });
      run.capturer.start();
    }

    const tracker = new ParticipantTracker();
    let pendingLateJoinAtMs: number | null = null;
    let chatLostSinceMs: number | null = null;
    let aloneSinceMs: number | null = null;
    let reloadedOnce = false;
    let pausedSinceMs: number | null = null;
    const hardDeadlineMs = Date.now() + req.maxDurationSec * 1000;

    while (!run.cancelled) {
      const now = Date.now();
      if (now >= hardDeadlineMs) {
        await driver.leaveCall(run.browser);
        run.state = "failed";
        run.buffer.push({
          kind: "failed",
          reason: "limit",
          durationSeconds: Math.round((now - joinedAtMs) / 1000),
        });
        return;
      }
      if (now - run.lastPullMs > SERVER_ABSENT_LEAVE_MS) {
        await driver.leaveCall(run.browser);
        run.state = "failed";
        run.buffer.push({
          kind: "failed",
          reason: "bridge_lost",
          durationSeconds: Math.round((now - joinedAtMs) / 1000),
        });
        return;
      }

      const snap = await driver.observeRoom(run.browser, req.sessionCode, joinedAtMs);
      if (!snap.inCall) break;

      if (snap.chat.stopRequested) {
        run.buffer.push({ kind: "stop_requested" });
        run.capturer?.setPaused(true);
        await driver.leaveCall(run.browser);
        break;
      }

      // Continuous chat readability gate: 30 s unreadable -> fail closed and leave
      if (!snap.chat.chatReadable) {
        if (chatLostSinceMs === null) chatLostSinceMs = now;
        run.capturer?.setPaused(true);
        if (run.state !== "paused") setState("paused", "chat_lost");
        if (now - chatLostSinceMs >= CHAT_LOST_TIMEOUT_MS) {
          await driver.leaveCall(run.browser);
          run.state = "failed";
          run.buffer.push({
            kind: "failed",
            reason: "chat_lost",
            durationSeconds: Math.round((now - joinedAtMs) / 1000),
          });
          return;
        }
      } else {
        chatLostSinceMs = null;
        if (run.state === "paused" && pausedSinceMs === null) {
          run.capturer?.setPaused(false);
          setState("live");
        }
      }

      if (snap.activeSpeaker) {
        run.capturer?.observeSpeaker(snap.activeSpeaker);
      }

      // Track participants + late-joiner single window (`max(arrival + 10 s, lastNotice + 60 s)`)
      if (snap.participants) {
        if (tracker.observe(snap.participants, snap.totalCount)) {
          run.buffer.push({
            kind: "participants_changed",
            participants: snap.participants,
            totalCount: snap.totalCount,
          });
          if (pendingLateJoinAtMs === null) pendingLateJoinAtMs = now;
        }
      }

      const needsLateRepost =
        pendingLateJoinAtMs !== null && now >= nextLateJoinRepostAt(pendingLateJoinAtMs, lastNoticeMs);
      const needsFallbackRepost = snap.participants === null && now - lastNoticeMs >= UNREADABLE_LIST_REPOST_MS;

      if (needsLateRepost || needsFallbackRepost) {
        const repost = await driver.postAndConfirmNotice(run.browser, req.transparencyNotice, req.sessionCode);
        if (repost.ok) {
          lastNoticeMs = Date.now();
          pendingLateJoinAtMs = null;
          pausedSinceMs = null;
          run.capturer?.setPaused(false);
          if (run.state === "paused") setState("live");
          run.buffer.push({
            kind: "transparency_reposted",
            code: req.sessionCode,
            trigger: needsLateRepost ? "late_join" : "periodic_fallback",
          });
        } else {
          run.capturer?.setPaused(true);
          if (pausedSinceMs === null) pausedSinceMs = now;
          if (run.state !== "paused") setState("paused", repost.reason);
          if (now - pausedSinceMs >= 120_000) {
            await driver.leaveCall(run.browser);
            run.state = "failed";
            run.buffer.push({
              kind: "failed",
              reason: repost.reason,
              durationSeconds: Math.round((now - joinedAtMs) / 1000),
            });
            return;
          }
        }
      }

      // Empty room auto-leave (<= 1 participant means only the bot remains)
      if (snap.totalCount > 0 && snap.totalCount <= 1) {
        if (aloneSinceMs === null) aloneSinceMs = now;
        if (now - aloneSinceMs >= req.emptyRoomTimeoutSec * 1000) {
          await driver.leaveCall(run.browser);
          break;
        }
      } else {
        aloneSinceMs = null;
      }

      // Memory watchdog: reload tab once if PSS crosses threshold
      const pss = await run.browser.pssMb();
      if (pss >= MEMORY_RELOAD_MB && !reloadedOnce) {
        reloadedOnce = true;
        const reloadStart = now - joinedAtMs;
        run.capturer?.setPaused(true);
        await run.browser.reload();
        await Bun.sleep(4000);
        const regate = await driver.postAndConfirmNotice(run.browser, req.transparencyNotice, req.sessionCode);
        if (!regate.ok) {
          await driver.leaveCall(run.browser);
          run.state = "failed";
          run.buffer.push({
            kind: "failed",
            reason: regate.reason,
            durationSeconds: Math.round((Date.now() - joinedAtMs) / 1000),
          });
          return;
        }
        run.buffer.push({
          kind: "gap_marked",
          reason: "tab_reloaded",
          startMs: reloadStart,
          endMs: Date.now() - joinedAtMs,
        });
        run.capturer?.setPaused(false);
      }

      await Bun.sleep(1000);
    }

    await run.capturer?.stop();
    await driver.leaveCall(run.browser);
    run.state = "ended";
    run.buffer.push({ kind: "ended", durationSeconds: Math.round((Date.now() - joinedAtMs) / 1000) });
  } catch {
    run.state = "failed";
    run.buffer.push({
      kind: "failed",
      reason: "network",
      durationSeconds: Math.round((Date.now() - run.startedAtMs) / 1000),
    });
  } finally {
    await run.capturer?.stop().catch(() => {});
    await run.browser?.close().catch(() => {});
    run.capturer = null;
    run.browser = null;
    if (active?.sessionId === run.sessionId) {
      finishedBuffers.set(run.sessionId, { state: run.state, buffer: run.buffer, finishedAtMs: Date.now() });
      active = null;
    }
    pruneFinished();
  }
}

export function startMeetingBotServer(port = Number(process.env.PORT || 8092)) {
  return Bun.serve({
    hostname: process.env.HOST || "0.0.0.0",
    port,
    async fetch(req) {
      const url = new URL(req.url);

      if (req.method === "GET" && url.pathname === "/health") {
        return Response.json({
          protocolVersion: PROTOCOL_VERSION,
          workerId: WORKER_ID,
          bootId: BOOT_ID,
          busy: active !== null,
          activeSessionId: active?.sessionId ?? null,
          platforms: ["google_meet", "microsoft_teams"],
        });
      }

      const sessionMatch = /^\/v1\/sessions\/([^/]+)(?:\/(feed|ack|leave)|\/audio\/(\d+))?$/.exec(url.pathname);
      if (!sessionMatch?.[1]) return Response.json({ error: "not_found" }, { status: 404 });
      const sessionId = decodeURIComponent(sessionMatch[1]);
      const action = sessionMatch[2];
      const audioSeq = sessionMatch[3] ? Number(sessionMatch[3]) : null;

      if (!action && audioSeq === null && req.method === "PUT") {
        if (active && active.sessionId !== sessionId) {
          return Response.json({ error: "busy", activeSessionId: active.sessionId }, { status: 409 });
        }
        if (active && active.sessionId === sessionId) {
          return Response.json({ workerId: WORKER_ID, bootId: BOOT_ID, state: active.state });
        }
        const body = (await req.json()) as Parameters<typeof runSession>[1];
        const run: ActiveRun = {
          sessionId,
          state: "joining",
          buffer: new SessionBuffer(),
          cancelled: false,
          lastPullMs: Date.now(),
          browser: null,
          capturer: null,
          startedAtMs: Date.now(),
        };
        active = run;
        void runSession(run, body);
        return Response.json({ workerId: WORKER_ID, bootId: BOOT_ID, state: run.state }, { status: 201 });
      }

      const target = active?.sessionId === sessionId ? active : finishedBuffers.get(sessionId);
      if (!target) {
        if (req.method === "DELETE") return Response.json({ ok: true });
        return Response.json({ error: "not_found" }, { status: 404 });
      }

      if (action === "feed" && req.method === "GET") {
        if (active?.sessionId === sessionId) active.lastPullMs = Date.now();
        const afterSeq = Number(url.searchParams.get("after") || 0);
        const waitSec = Math.max(0, Math.min(25, Number(url.searchParams.get("wait") || 0)));
        const events = await target.buffer.waitForEvents(afterSeq, waitSec * 1000);
        return Response.json({ bootId: BOOT_ID, state: target.state, events });
      }

      if (audioSeq !== null && req.method === "GET") {
        const chunk = target.buffer.getAudio(audioSeq);
        if (!chunk) return Response.json({ error: "not_found" }, { status: 404 });
        return new Response(chunk.bytes as Uint8Array<ArrayBuffer>, {
          headers: { "content-type": chunk.contentType },
        });
      }

      if (action === "ack" && req.method === "POST") {
        const { seq } = (await req.json().catch(() => ({ seq: 0 }))) as { seq?: number };
        if (typeof seq === "number") target.buffer.ack(seq);
        return Response.json({ ok: true });
      }

      if (action === "leave" && req.method === "POST") {
        if (active?.sessionId === sessionId) {
          active.cancelled = true;
          active.state = "leaving";
        }
        return Response.json({ ok: true });
      }

      if (!action && audioSeq === null && req.method === "DELETE") {
        if (active?.sessionId === sessionId) active.cancelled = true;
        finishedBuffers.get(sessionId)?.buffer.clear();
        finishedBuffers.delete(sessionId);
        return Response.json({ ok: true });
      }

      return Response.json({ error: "method_not_allowed" }, { status: 405 });
    },
  });
}

if (import.meta.main) {
  const srv = startMeetingBotServer();
  console.log(`meeting-bot (${WORKER_ID}) listening on :${srv.port}`);
}
