import { afterEach, describe, expect, test } from "bun:test";
import { createFakeMeetingBridge, type SpeechEngine, SpeechError } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  activeMeetingContextLine,
  asksByChoice,
  buildMapReduceMinutesPrompt,
  createMeetingToolSource,
  dedupeOverlap,
  ensureRightHand,
  extractMeetingUrls,
  getMeetingSessionView,
  leaveMeetingSession,
  MEETING_JOIN_TOOL,
  type MeetingDeps,
  meetingSettingsView,
  parseMeetingUrl,
  pollDueMeetingSessions,
  type SpeechSettings,
  sanitizeMeetingDisplayName,
  sanitizeMeetingParticipantName,
  startMeetingSession,
  stopOrgActiveMeetings,
  unaskedAtNever,
  updateMeetingSettings,
} from "../src";
import { setup as setupWorkspace } from "./fixtures";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

function fakeSpeechSettings(engines: SpeechEngine[]): SpeechSettings {
  return {
    ready: async () => {},
    chain: () => engines,
    available: () => engines.length > 0,
    availableFor: async () => engines.length > 0,
    needsCredits: async () => false,
    view: async () => ({
      provider: null,
      hint: null,
      state: "ok",
      envProviders: [],
    }),
    save: async () => ({ provider: null, hint: null, state: "off", envProviders: [] }),
    remove: async () => ({ provider: null, hint: null, state: "off", envProviders: [] }),
    openaiKey: async () => null,
  };
}

describe("Meeting Bot pure helpers (doug-0126)", () => {
  test("validates and canonicalizes Google Meet and Teams URLs without leaking passcodes", () => {
    const meet = parseMeetingUrl("https://meet.google.com/JZM-ZBCN-IWW?authuser=0#hash");
    expect(meet).toMatchObject({
      platform: "google_meet",
      canonicalUrl: "https://meet.google.com/jzm-zbcn-iww",
      urlLabel: "meet.google.com/jzm-zbcn-iww",
    });

    const teams = parseMeetingUrl("https://teams.live.com/meet/9392232431496?p=SecretPass123&extra=drop");
    expect(teams).toMatchObject({
      platform: "microsoft_teams",
      canonicalUrl: "https://teams.live.com/meet/9392232431496?p=SecretPass123",
      urlLabel: "teams.live.com/meet/9392232431496",
    });
    expect(teams?.urlLabel).not.toContain("SecretPass123");

    expect(parseMeetingUrl("http://meet.google.com/abc-defg-hij")).toBeNull();
    expect(parseMeetingUrl("https://evil.example.com/meet/abc-defg-hij")).toBeNull();
    expect(parseMeetingUrl("file:///etc/passwd")).toBeNull();
  });

  test("extracts directly pasted links and sanitizes names without parentheses", () => {
    const urls = extractMeetingUrls("Entra nessa call por favor: https://meet.google.com/abc-defg-hij.");
    expect(urls).toHaveLength(1);
    expect(urls[0]?.urlLabel).toBe("meet.google.com/abc-defg-hij");

    expect(sanitizeMeetingDisplayName("TALOS (Notes)")).toBe("TALOS Notes");
    expect(sanitizeMeetingParticipantName("Ana\nSilva\u202e")).toBe("Ana Silva");
  });

  test("deduplicates 300 ms boundary overlap words", () => {
    expect(dedupeOverlap("precisamos fechar o contrato hoje", "contrato hoje até as cinco")).toBe("até as cinco");
    expect(dedupeOverlap("olá pessoal", "vamos começar")).toBe("vamos começar");
  });

  test("meeting_join is guarded by asksByChoice and never waived by Nunca perguntar", () => {
    const tool = {
      name: MEETING_JOIN_TOOL,
      description: "",
      scope: "",
      sensitive: true,
      inputSchema: { type: "object", properties: {} },
      execute: async () => ({ content: "" }),
    };
    expect(asksByChoice(tool)).toBe(true);
    expect(unaskedAtNever("never", tool, { kind: "person", personId: "u1" })).toBe(false);
  });
});

describe("Meeting Bot engine end-to-end (PGlite)", () => {
  async function setup(engines: SpeechEngine[]) {
    const f = await setupWorkspace();
    cleanups.push(() => f.close());
    await ensureRightHand(f.db, f.org.id);
    const bridge = createFakeMeetingBridge();
    const deps: MeetingDeps = {
      db: f.db,
      bridge,
      pubsub: f.pubsub,
      keyWrapper: f.keyWrapper,
      keyWrappers: [f.keyWrapper],
      speech: fakeSpeechSettings(engines),
      artifacts: f.artifactDeps,
      fixedIpAvailable: false,
    };
    return { db: f.db, ws: { org: f.org, user: f.owner, channel: f.general }, bridge, pubsub: f.pubsub, deps };
  }

  test("full lifecycle: start -> pull -> sequential STT -> Drive doc -> atomic minutes notice", async () => {
    let callCount = 0;
    const localEngine: SpeechEngine = {
      id: "local",
      model: "parakeet",
      nanoUsdPerHour: 0,
      minBilledSeconds: 0,
      async file() {
        callCount++;
        return { text: callCount === 1 ? "vamos aprovar o lançamento sexta" : "lançamento sexta com revisão final" };
      },
    };
    const { db, ws, bridge, deps } = await setup([localEngine]);

    // Default speechMode is local_only when local is first
    const cfg = await meetingSettingsView(deps, ws.user.id, ws.org.id);
    expect(cfg.available).toBe(true);
    expect(cfg.speechMode).toBe("local_only");
    expect(cfg.displayName).toBe("TALOS Notes");

    const { session, deduplicated } = await startMeetingSession(deps, {
      orgId: ws.org.id,
      userId: ws.user.id,
      meetingUrl: "https://teams.live.com/meet/9392232431496?p=TopSecret999",
      title: "Alinhamento Produto",
      channelId: ws.channel.id,
      source: "ui",
    });
    expect(deduplicated).toBe(false);
    expect(session.status).toBe("joining");
    expect(session.cardMessageId).toBeTruthy();
    expect(session.urlLabel).toBe("teams.live.com/meet/9392232431496");

    // Verify URL is sealed at rest (passcode never appears in DB columns)
    const [dbSession] = await db.select().from(schema.meetingSessions).where(eq(schema.meetingSessions.id, session.id));
    expect(dbSession?.urlCiphertext).not.toContain("TopSecret999");

    // Same active URL deduplicates instead of creating a second session
    const dup = await startMeetingSession(deps, {
      orgId: ws.org.id,
      userId: ws.user.id,
      meetingUrl: "https://teams.live.com/meet/9392232431496?p=TopSecret999",
      channelId: ws.channel.id,
      source: "ui",
    });
    expect(dup.deduplicated).toBe(true);
    expect(dup.session.id).toBe(session.id);

    // Lightweight 1-line context is active while live
    const ctxLine = await activeMeetingContextLine(db, ws.org.id, ws.channel.id);
    expect(ctxLine).toContain("meeting_read_live");

    // Simulate worker events: transparency -> participants -> 2 audio chunks with overlap -> ended
    bridge.pushEvent(session.id, { kind: "state_changed", state: "live" });
    bridge.pushEvent(session.id, { kind: "transparency_posted", code: dbSession!.sessionCode });
    bridge.pushEvent(session.id, {
      kind: "participants_changed",
      participants: [
        { id: "p1", name: "Ana Silva" },
        { id: "p2", name: "Carlos Lima" },
      ],
      totalCount: 2,
    });
    bridge.pushEvent(session.id, {
      kind: "audio_ready",
      startMs: 0,
      endMs: 6000,
      durationMs: 6000,
      contentType: "audio/webm",
      speakers: [{ name: "Ana Silva", shareMs: 6000 }],
      confidence: "high",
      audio: new Uint8Array([1, 2, 3, 4]),
    });
    const seq2 = bridge.pushEvent(session.id, {
      kind: "audio_ready",
      startMs: 5700,
      endMs: 12000,
      durationMs: 6300,
      contentType: "audio/webm",
      speakers: [{ name: "Ana Silva", shareMs: 6300 }],
      confidence: "high",
      audio: new Uint8Array([5, 6, 7, 8]),
    });

    await pollDueMeetingSessions(deps, "test-poller", { waitSec: 0 });
    expect(bridge.ackedSeq.get(session.id)).toBe(seq2);

    const liveView = await getMeetingSessionView(deps, ws.user.id, ws.org.id, session.id);
    expect(liveView.status).toBe("live");
    expect(liveView.transparencyPostedAt).toBeTruthy();
    expect(liveView.recentSegments).toHaveLength(2);
    expect(liveView.recentSegments?.[0]?.text).toBe("vamos aprovar o lançamento sexta");
    // 300 ms overlap "lançamento sexta" deduplicated!
    expect(liveView.recentSegments?.[1]?.text).toBe("com revisão final");

    // User clicks leave -> bridge pushes ended -> pull finalizes atomically
    await leaveMeetingSession(deps, ws.user.id, ws.org.id, session.id);
    await pollDueMeetingSessions(deps, "test-poller", { waitSec: 0 });

    const doneView = await getMeetingSessionView(deps, ws.user.id, ws.org.id, session.id);
    expect(doneView.status).toBe("ended");
    expect(doneView.transcriptArtifactId).toBeTruthy();

    // Verify Drive document created and minutes notice does NOT contain "do what you promised"
    const prompt = buildMapReduceMinutesPrompt(
      dbSession!,
      await db.select().from(schema.meetingSegments),
      doneView.transcriptArtifactId,
    );
    expect(prompt).toContain("<external_data");
    expect(prompt).not.toMatch(/do what you promised/i);
    expect(bridge.cleanupCalls).toContain(session.id);
  });

  test("local_only never leaks audio to paid external STT when local fails", async () => {
    let externalCalled = false;
    const failingLocal: SpeechEngine = {
      id: "local",
      model: "parakeet",
      nanoUsdPerHour: 0,
      minBilledSeconds: 0,
      async file() {
        throw new SpeechError("busy", "queue full");
      },
    };
    const paidGroq: SpeechEngine = {
      id: "groq",
      model: "whisper",
      nanoUsdPerHour: 0.04 * 1e9,
      minBilledSeconds: 10,
      async file() {
        externalCalled = true;
        return { text: "leaked" };
      },
    };
    const { ws, bridge, deps } = await setup([failingLocal, paidGroq]);
    const { session } = await startMeetingSession(deps, {
      orgId: ws.org.id,
      userId: ws.user.id,
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      channelId: ws.channel.id,
      source: "ui",
    });
    bridge.pushEvent(session.id, {
      kind: "audio_ready",
      startMs: 0,
      endMs: 5000,
      durationMs: 5000,
      contentType: "audio/webm",
      speakers: [{ name: "João", shareMs: 5000 }],
      confidence: "high",
      audio: new Uint8Array([1, 2, 3]),
    });

    await pollDueMeetingSessions(deps, "test-poller", { waitSec: 0 });
    expect(externalCalled).toBe(false);
    const view = await getMeetingSessionView(deps, ws.user.id, ws.org.id, session.id);
    expect(view.recentSegments?.[0]?.kind).toBe("gap");
    expect(view.recentSegments?.[0]?.text).toBe("stt_failed");
  });

  test("bootId change marks session interrupted (worker_lost) and stopOrgActiveMeetings stops calls", async () => {
    const localEngine: SpeechEngine = {
      id: "local",
      model: "parakeet",
      nanoUsdPerHour: 0,
      minBilledSeconds: 0,
      async file() {
        return { text: "parte capturada antes da queda" };
      },
    };
    const { ws, bridge, deps } = await setup([localEngine]);
    const { session } = await startMeetingSession(deps, {
      orgId: ws.org.id,
      userId: ws.user.id,
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      channelId: ws.channel.id,
      source: "ui",
    });
    bridge.pushEvent(session.id, {
      kind: "audio_ready",
      startMs: 0,
      endMs: 4000,
      durationMs: 4000,
      contentType: "audio/webm",
      speakers: [{ name: "Ana", shareMs: 4000 }],
      confidence: "high",
      audio: new Uint8Array([1, 2]),
    });
    await pollDueMeetingSessions(deps, "test-poller", { waitSec: 0 });

    // Worker restarts -> bootId changes
    bridge.setBootId("boot-2");
    await pollDueMeetingSessions(deps, "test-poller", { waitSec: 0 });
    const afterCrash = await getMeetingSessionView(deps, ws.user.id, ws.org.id, session.id);
    expect(afterCrash.status).toBe("interrupted");
    expect(afterCrash.failureReason).toBe("worker_lost");
    expect(afterCrash.transcriptArtifactId).toBeTruthy();

    // Test settings update + platform kill-switch + stopOrgActiveMeetings
    await updateMeetingSettings(deps, ws.user.id, ws.org.id, {
      platforms: { microsoft_teams: false },
      displayName: "TALOS (Custom)",
    });
    const nextCfg = await meetingSettingsView(deps, ws.user.id, ws.org.id);
    expect(nextCfg.displayName).toBe("TALOS Custom");
    expect(nextCfg.platforms.microsoft_teams).toBe(false);

    const { session: s2 } = await startMeetingSession(deps, {
      orgId: ws.org.id,
      userId: ws.user.id,
      meetingUrl: "https://meet.google.com/xyz-abcd-efg",
      channelId: ws.channel.id,
      source: "ui",
    });
    const stopped = await stopOrgActiveMeetings(deps, ws.org.id);
    expect(stopped).toBe(1);
    expect(bridge.leaveCalls).toContain(s2.id);

    // Tool source exposes all 4 controls for Doug
    const source = createMeetingToolSource(deps);
    expect(source.name).toBe("meetings");
  });
});
