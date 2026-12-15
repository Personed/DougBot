import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createFakeMeetingBridge } from "@talos/adapters";
import { actionCardOf } from "@talos/client/lib/action-cards";
import { eq, schema } from "@talos/db";
import { createChannel, type ExternalCalendarClient, pollDueMeetingSessions } from "@talos/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let activeServer: TestServer | null = null;
afterEach(async () => {
  if (activeServer) {
    await activeServer.close();
    activeServer = null;
  }
});

describe("meeting bot routes (ADR doug-0126)", () => {
  test("reports unavailable when no meeting bridge is attached", async () => {
    const t = await createTestServer();
    activeServer = t;
    const owner = browser(t);
    await signUp(owner, "owner@example.com");
    const { orgId, channelId } = await seedOrg(owner);

    const statusRes = await owner(`/api/app/organizations/${orgId}/meetings/status`);
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as {
      available: boolean;
      workersOnline: number;
      displayName: string;
      useLogoCamera: boolean;
    };
    expect(status.available).toBe(false);
    expect(status.workersOnline).toBe(0);
    expect(status.displayName).toBe("TALOS Notes");
    expect(status.useLogoCamera).toBe(true);

    const joinRes = await owner(`/api/app/organizations/${orgId}/meetings/join`, {
      json: { meetingUrl: "https://meet.google.com/abc-defg-hij", channelId },
    });
    expect(joinRes.status).toBe(400);
  });

  test("end-to-end settings, join, live card, STT transcription, leave, minutes doc and permissions", async () => {
    const bridge = createFakeMeetingBridge();
    const fakeSpeechFetch = (async () =>
      new Response(JSON.stringify({ text: "Alinhamento semanal: fechar entrega da sprint sexta-feira." }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

    const t = await createTestServer({
      meeting: bridge,
      env: { LOCAL_SPEECH_URL: "http://local-speech.test" },
      speechFetch: fakeSpeechFetch,
    });
    activeServer = t;

    const owner = browser(t);
    await signUp(owner, "owner@example.com");
    const { orgId, channelId } = await seedOrg(owner);
    const member = await joinByInvitation(t, owner, orgId, "member@example.com", { role: "member" });

    // Non-admin member cannot change workspace meeting settings
    const denied = await member(`/api/app/organizations/${orgId}/meetings/settings`, {
      method: "PUT",
      json: { displayName: "Outro Nome" },
    });
    expect(denied.status).toBe(403);

    // Owner updates meeting settings with TALOS Notes branding & virtual logo camera
    const updated = await owner(`/api/app/organizations/${orgId}/meetings/settings`, {
      method: "PUT",
      json: {
        displayName: "TALOS Notes",
        useLogoCamera: true,
        speechMode: "local_only",
        platforms: { google_meet: true, microsoft_teams: true },
      },
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      available: true,
      workersOnline: 1,
      displayName: "TALOS Notes",
      useLogoCamera: true,
      speechMode: "local_only",
      platforms: { google_meet: true, microsoft_teams: true },
    });

    // Rejects invalid meeting URL
    const badUrl = await member(`/api/app/organizations/${orgId}/meetings/join`, {
      json: { meetingUrl: "https://evil.example.com/abc-defg-hij", channelId },
    });
    expect(badUrl.status).toBe(400);

    // Member joins a valid Google Meet room
    const joined = await member(`/api/app/organizations/${orgId}/meetings/join`, {
      json: {
        meetingUrl: "https://meet.google.com/jzm-zbcn-iww",
        channelId,
        title: "Daily de Produto",
      },
    });
    expect(joined.status).toBe(200);
    const joinedBody = (await joined.json()) as {
      deduplicated: boolean;
      session: { id: string; platform: string; status: string; displayName: string; title: string };
    };
    expect(joinedBody.deduplicated).toBe(false);
    expect(joinedBody.session.platform).toBe("google_meet");
    expect(joinedBody.session.displayName).toBe("TALOS Notes");
    expect(joinedBody.session.title).toBe("Daily de Produto");

    // Verify bridge received useLogoCamera=true and TALOS Notes display name
    const startedReq = bridge.started.get(joinedBody.session.id);
    expect(startedReq).toBeDefined();
    expect(startedReq?.displayName).toBe("TALOS Notes");
    expect(startedReq?.useLogoCamera).toBe(true);

    // Verify a live meeting ActionCard message was posted in #general
    const msgsRes = await member(`/api/app/organizations/${orgId}/channels/${channelId}/messages`);
    expect(msgsRes.status).toBe(200);
    const msgsBody = (await msgsRes.json()) as {
      messages: { id: string; content: string; meta?: Record<string, unknown> | null }[];
    };
    const meetingCard = msgsBody.messages.map((m) => actionCardOf(m.meta)).find((card) => card?.kind === "meeting");
    expect(meetingCard).toBeDefined();
    expect(meetingCard?.kind === "meeting" && meetingCard.meeting.sessionId).toBe(joinedBody.session.id);

    // Simulate transparency posted + active live state + audio chunk delivered by worker
    bridge.pushEvent(joinedBody.session.id, { kind: "transparency_posted", code: "abc123" });
    bridge.pushEvent(joinedBody.session.id, { kind: "state_changed", state: "live" });
    bridge.pushEvent(joinedBody.session.id, {
      kind: "participants_changed",
      participants: [{ id: "p1", name: "Ana" }],
      totalCount: 1,
    });
    bridge.pushEvent(joinedBody.session.id, {
      kind: "audio_ready",
      startMs: 0,
      endMs: 12_000,
      durationMs: 12_000,
      contentType: "audio/ogg",
      speakers: [{ name: "Ana", shareMs: 12_000 }],
      confidence: "high",
      audio: new Uint8Array(Buffer.from("OggS-fake-opus-payload")),
    });

    // Run poll loop once
    await pollDueMeetingSessions(t.engine.meetings, "test-worker", { waitSec: 0 });

    // Inspect session detail & transcript via HTTP
    const detailRes = await member(`/api/app/organizations/${orgId}/meetings/${joinedBody.session.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      id: string;
      status: string;
      transparencyPostedAt: string | null;
      participants: { name: string }[];
      recentSegments?: { seq: number; speakerName: string; text: string }[];
    };
    expect(detail.status).toBe("live");
    expect(detail.transparencyPostedAt).toBeTruthy();
    expect(detail.participants.some((p) => p.name === "Ana")).toBe(true);
    expect(detail.recentSegments?.length).toBe(1);
    expect(detail.recentSegments?.[0]?.speakerName).toBe("Ana");
    expect(detail.recentSegments?.[0]?.text).toContain("Alinhamento semanal");

    // List sessions
    const listRes = await member(`/api/app/organizations/${orgId}/meetings`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { sessions: { id: string }[] };
    expect(listBody.sessions.some((s) => s.id === joinedBody.session.id)).toBe(true);

    // Leave meeting -> marks leaving, next poll sees worker ended event and creates Drive document
    const leaveRes = await member(`/api/app/organizations/${orgId}/meetings/${joinedBody.session.id}/leave`, {
      json: {},
    });
    expect(leaveRes.status).toBe(200);
    expect(bridge.leaveCalls).toContain(joinedBody.session.id);

    await pollDueMeetingSessions(t.engine.meetings, "test-worker", { waitSec: 0 });
    const endedRes = await member(`/api/app/organizations/${orgId}/meetings/${joinedBody.session.id}`);
    expect(endedRes.status).toBe(200);
    const ended = (await endedRes.json()) as {
      id: string;
      status: string;
      transcriptArtifactId: string | null;
    };
    expect(ended.status).toBe("ended");
    expect(ended.transcriptArtifactId).toBeTruthy();

    // Phase 2 of doug-0127: the minutes were written when the call ended, by code (no model in this server).
    const sessionBase = `/api/app/organizations/${orgId}/meetings/${joinedBody.session.id}`;
    const endedFull = (await (await member(sessionBase)).json()) as {
      templateId: string;
      summaryJson: { templateId: string; talkShare: { speakerName: string; sharePct: number }[] } | null;
    };
    expect(endedFull.templateId).toBe("executive");
    expect(endedFull.summaryJson?.talkShare).toEqual([
      { speakerName: "Ana", segmentCount: 1, durationMs: 12_000, sharePct: 100 },
    ] as never);

    const summaryRes = await member(`${sessionBase}/summary`, { json: { templateId: "daily" } });
    expect(summaryRes.status).toBe(200);
    const summarized = (await summaryRes.json()) as {
      templateId: string;
      summaryJson: { highlights: { label: string }[]; actionItems: { id: string; title: string }[] };
    };
    expect(summarized.templateId).toBe("daily");
    expect(summarized.summaryJson.highlights.map((h) => h.label)).toEqual(["Concluído", "Em andamento", "Bloqueios"]);
    expect((await member(`${sessionBase}/summary`, { json: { templateId: "retro" } })).status).toBe(400);

    // "fechar entrega da sprint sexta-feira" is a next step: it goes to Tarefas once.
    const item = summarized.summaryJson.actionItems[0]!;
    expect(item).toBeDefined();
    const sendPath = `${sessionBase}/action-items/${encodeURIComponent(item.id)}/send-to-project`;
    const sentRes = await member(sendPath, { json: {} });
    expect(sentRes.status).toBe(200);
    const sentBody = (await sentRes.json()) as { issueId: string; issueNumber: number; created: boolean };
    expect(sentBody.created).toBe(true);
    const again = (await (await member(sendPath, { json: {} })).json()) as typeof sentBody;
    expect(again).toMatchObject({ issueId: sentBody.issueId, issueNumber: sentBody.issueNumber, created: false });
    const issueRes = await member(`/api/app/organizations/${orgId}/issues/${sentBody.issueId}`);
    expect(issueRes.status).toBe(200);
    expect(((await issueRes.json()) as { number: number; title: string }).title).toBe(item.title);
    expect((await member(`${sessionBase}/action-items/nope/send-to-project`, { json: {} })).status).toBe(404);

    const emailRes = await member(`${sessionBase}/follow-up`, { json: { channel: "email", recipientHint: "Ana" } });
    expect(emailRes.status).toBe(200);
    const email = (await emailRes.json()) as { channel: string; subject: string | null; body: string };
    expect(email.channel).toBe("email");
    expect(email.subject).toContain("Daily de Produto");
    expect(email.body).toContain("Olá, Ana!");
    const zap = (await (await member(`${sessionBase}/follow-up`, { json: { channel: "whatsapp" } })).json()) as {
      subject: string | null;
    };
    expect(zap.subject).toBeNull();
    expect((await member(`${sessionBase}/follow-up`, { json: { channel: "sms" } })).status).toBe(400);

    // Another workspace's address and no session read nothing of it.
    const otherSession = `/api/app/organizations/00000000-0000-4000-8000-000000000099/meetings/${joinedBody.session.id}`;
    expect((await owner(`${otherSession}/summary`, { json: {} })).status).toBe(404);
    expect((await owner(`${otherSession}/follow-up`, { json: { channel: "email" } })).status).toBe(404);
    expect((await owner(`${otherSession}/action-items/${item.id}/send-to-project`, { json: {} })).status).toBe(404);
    expect((await browser(t)(`${sessionBase}/summary`, { json: {} })).status).toBe(401);

    // Cross-org isolation: a different orgId cannot access this session, and unauthenticated requests get 401
    const crossRead = await owner(
      `/api/app/organizations/00000000-0000-4000-8000-000000000099/meetings/${joinedBody.session.id}`,
    );
    expect(crossRead.status).toBe(404);
    const anonRead = await browser(t)(`/api/app/organizations/${orgId}/meetings/${joinedBody.session.id}`);
    expect(anonRead.status).toBe(401);
  });

  test("Meetings hub routes (doug-0127): agenda, schedule, reschedule, auto-join, rules, cancel, library, isolation", async () => {
    const start = new Date(Date.now() + 6 * 3_600_000);
    const fakeGoogle: ExternalCalendarClient = {
      provider: "google_calendar",
      accountLabel: "owner@example.com",
      list: async () => [
        {
          id: "g-1",
          title: "Cliente via Google",
          description: "Passcode: Sigilo42",
          start,
          end: new Date(start.getTime() + 3_600_000),
          attendees: [{ email: "cliente@outside.io", name: "Cliente" }],
          isPrivate: false,
          linkTexts: ["https://teams.live.com/meet/9392232431496?p=Sigilo42"],
        },
      ],
    };
    const t = await createTestServer({ meetingCalendarClients: async () => [fakeGoogle] });
    activeServer = t;
    const owner = browser(t);
    await signUp(owner, "owner@example.com");
    const { orgId } = await seedOrg(owner);
    const base = `/api/app/organizations/${orgId}/meetings`;

    const upcomingRes = await owner(`${base}/upcoming`);
    expect(upcomingRes.status).toBe(200);
    const upcoming = (await upcomingRes.json()) as {
      meetings: { id: string; title: string; platform: string; description: string; autoJoin: { reason: string } }[];
      connections: { provider: string; connected: boolean }[];
      rules: { autoJoinMode: string };
      bridgeAvailable: boolean;
    };
    expect(upcoming.connections.map((c) => [c.provider, c.connected])).toEqual([
      ["internal", true],
      ["google_calendar", true],
      ["microsoft_teams", false],
    ]);
    expect(upcoming.meetings.map((m) => m.title)).toEqual(["Cliente via Google"]);
    expect(upcoming.meetings[0]?.platform).toBe("microsoft_teams");
    expect(JSON.stringify(upcoming)).not.toContain("Sigilo42");
    expect(upcoming.rules.autoJoinMode).toBe("manual");
    expect(upcoming.bridgeAvailable).toBe(false);

    const scheduled = await owner(`${base}/schedule`, {
      json: {
        title: "Planejamento",
        startAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
        durationMinutes: 30,
        attendees: ["parceiro@outside.io"],
        calendar: "internal",
        meetingUrl: "https://meet.google.com/abc-defg-hij",
      },
    });
    expect(scheduled.status).toBe(200);
    const made = (await scheduled.json()) as { id: string; provider: string; platform: string };
    expect(made).toMatchObject({ provider: "internal", platform: "google_meet" });

    const badSchedule = await owner(`${base}/schedule`, {
      json: { title: "X", startAt: new Date().toISOString(), calendar: "internal", meetingUrl: "https://zoom.us/j/1" },
    });
    expect(badSchedule.status).toBe(400);

    const moved = await owner(`${base}/upcoming/${made.id}`, {
      method: "PATCH",
      json: { title: "Planejamento Q1", durationMinutes: 60 },
    });
    expect(moved.status).toBe(200);
    const movedBody = (await moved.json()) as { title: string; startAt: string; endAt: string };
    expect(movedBody.title).toBe("Planejamento Q1");
    expect(new Date(movedBody.endAt).getTime() - new Date(movedBody.startAt).getTime()).toBe(3_600_000);

    const always = await owner(`${base}/upcoming/${made.id}/auto-join`, {
      method: "PUT",
      json: { override: "always" },
    });
    expect(always.status).toBe(200);
    expect(((await always.json()) as { autoJoin: { willAutoJoin: boolean } }).autoJoin.willAutoJoin).toBe(true);

    const rules = await owner(`${base}/hub-rules`, {
      method: "PUT",
      json: { autoJoinMode: "auto_external", leadMinutes: 5 },
    });
    expect(rules.status).toBe(200);
    expect(await (await owner(`${base}/hub-rules`)).json()).toMatchObject({
      autoJoinMode: "auto_external",
      leadMinutes: 5,
      skipPrivate: true,
    });
    const badRules = await owner(`${base}/hub-rules`, { method: "PUT", json: { autoJoinMode: "sometimes" } });
    expect(badRules.status).toBe(400);

    const synced = await owner(`${base}/upcoming/sync`, { json: {} });
    expect(synced.status).toBe(200);
    const syncedBody = (await synced.json()) as { meetings: { title: string; autoJoin: { reason: string } }[] };
    expect(syncedBody.meetings.map((m) => m.title)).toEqual(["Cliente via Google", "Planejamento Q1"]);
    expect(syncedBody.meetings[0]?.autoJoin.reason).toBe("external");

    // Without a bridge, joining says so.
    const join = await owner(`${base}/upcoming/${made.id}/join`, { json: {} });
    expect(join.status).toBe(400);

    // The briefing before a call (phase 2): the person's own event only.
    const briefingRes = await owner(`${base}/upcoming/${made.id}/briefing`);
    expect(briefingRes.status).toBe(200);
    const briefing = (await briefingRes.json()) as { attendeeCount: number; relatedSessions: unknown[] };
    expect(briefing.relatedSessions).toEqual([]);
    expect(briefing.attendeeCount).toBeGreaterThan(0);
    expect((await owner(`${base}/upcoming/${made.id}/briefing?refresh=true`)).status).toBe(200);
    expect((await browser(t)(`${base}/upcoming/${made.id}/briefing`)).status).toBe(401);

    const library = await owner(`${base}/library?q=nada`);
    expect(library.status).toBe(200);
    expect(await library.json()).toEqual({ sessions: [], totals: { meetings: 0, minutes: 0 } });

    // Someone outside the workspace reads nothing; a member can't touch the owner's meeting.
    const otherOrg = "/api/app/organizations/00000000-0000-4000-8000-000000000099/meetings";
    expect((await owner(`${otherOrg}/upcoming`)).status).toBe(403);
    expect((await owner(`${otherOrg}/upcoming/${made.id}`, { method: "DELETE" })).status).toBe(403);
    expect((await browser(t)(`${base}/upcoming`)).status).toBe(401);
    const member = await joinByInvitation(t, owner, orgId, "member@example.com", { role: "member" });
    expect((await member(`${base}/upcoming/${made.id}/briefing`)).status).toBe(404);
    expect((await owner(`${otherOrg}/upcoming/${made.id}/briefing`)).status).toBe(403);
    const memberCancel = await member(`${base}/upcoming/${made.id}`, { method: "DELETE" });
    expect(memberCancel.status).toBe(404);
    expect(((await (await member(`${base}/upcoming`)).json()) as { meetings: unknown[] }).meetings).toHaveLength(1);

    const canceled = await owner(`${base}/upcoming/${made.id}`, { method: "DELETE" });
    expect(canceled.status).toBe(200);
    expect(await canceled.json()).toEqual({ id: made.id, canceled: true });
    expect((await owner(`${base}/upcoming/${made.id}`, { method: "DELETE" })).status).toBe(404);
  });

  test("search, ask and insights across meetings (doug-0127 phase 3): ranked, cited, private meetings isolated", async () => {
    const t = await createTestServer();
    activeServer = t;
    const owner = browser(t);
    await signUp(owner, "owner@example.com");
    const { orgId, channelId, agentId } = await seedOrg(owner);
    const member = await joinByInvitation(t, owner, orgId, "member@example.com", { role: "member" });
    const base = `/api/app/organizations/${orgId}/meetings`;
    const [ownerRow] = await t.db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
    if (!ownerRow) throw new Error("no owner");
    const secret = await createChannel(t.db, ownerRow.id, orgId, { name: "diretoria", visibility: "private" });

    const seed = async (channel: string, title: string, lines: [string, string][]) => {
      const [first, second] = lines;
      if (!first || !second) throw new Error("meeting seed needs two lines");
      const id = randomUUID();
      const ended = new Date(Date.now() - 86_400_000);
      await t.db.insert(schema.meetingSessions).values({
        id,
        orgId,
        agentId,
        channelId: channel,
        platform: "google_meet",
        urlHash: randomUUID(),
        urlCiphertext: "sealed",
        urlWrappedDataKey: "sealed",
        urlKekId: "kek",
        urlLabel: "meet.google.com/abc-defg-hij",
        title,
        status: "ended",
        sessionCode: "abc123",
        durationSeconds: 600,
        startedAt: new Date(ended.getTime() - 600_000),
        endedAt: ended,
        summaryJson: {
          templateId: "executive",
          generatedAt: ended.toISOString(),
          overview: title,
          highlights: [],
          decisions: [{ id: "d-1", text: first[1], quoteSeq: 1 }],
          actionItems: [
            {
              id: "a-2",
              title: second[1],
              ownerHint: null,
              dueHint: null,
              quoteSeq: 2,
              issueId: null,
              issueNumber: null,
            },
          ],
          topics: ["piloto"],
          talkShare: [],
        },
      });
      await t.db.insert(schema.meetingSegments).values(
        lines.map(([who, text], i) => ({
          id: randomUUID(),
          orgId,
          sessionId: id,
          seq: i + 1,
          speakerName: who,
          text,
          startMs: i * 10_000,
          endMs: i * 10_000 + 9_000,
        })),
      );
      return id;
    };
    const open = await seed(channelId, "Cliente Acme", [
      ["Ana", "Fechamos o piloto da Acme por 30 dias."],
      ["Carlos", "Vou enviar o contrato do piloto amanhã."],
    ]);
    const hidden = await seed(secret.id, "Diretoria Acme", [
      ["Rui", "Decidimos cancelar o piloto da Acme em segredo."],
      ["Rui", "Vou avisar o jurídico sobre o piloto."],
    ]);

    const search = await owner(`${base}/search?q=${encodeURIComponent("piloto Acme")}&limit=10`);
    expect(search.status).toBe(200);
    const ownerHits = ((await search.json()) as { hits: { sessionId: string; seq: number }[] }).hits;
    expect(new Set(ownerHits.map((h) => h.sessionId))).toEqual(new Set([open, hidden]));

    const memberSearch = await member(`${base}/search?q=${encodeURIComponent("piloto segredo")}`);
    expect(memberSearch.status).toBe(200);
    const memberBody = await memberSearch.text();
    expect(memberBody).toContain(open);
    expect(memberBody).not.toContain(hidden);
    expect(memberBody).not.toContain("segredo");
    expect((await owner(`${base}/search?q=x&platform=zoom`)).status).toBe(400);

    // The workspace's small model (the test server's fake one) answers through the gateway, with the citations.
    const ask = await member(`${base}/ask`, { json: { question: "O que fechamos sobre o piloto?" } });
    expect(ask.status).toBe(200);
    const answer = (await ask.json()) as { mode: string; answer: string; citations: { sessionId: string }[] };
    expect(answer.mode).toBe("llm");
    expect(answer.answer.length).toBeGreaterThan(0);
    expect(answer.citations.map((c) => c.sessionId)).toEqual([open, open]);
    expect(JSON.stringify(answer)).not.toContain("segredo");
    const empty = await member(`${base}/ask`, { json: { question: "orçamento de marketing" } });
    expect(((await empty.json()) as { mode: string }).mode).toBe("empty");
    expect((await member(`${base}/ask`, { json: { question: "" } })).status).toBe(400);

    const insights = await member(`${base}/insights?range=7d`);
    expect(insights.status).toBe(200);
    const digest = (await insights.json()) as {
      range: string;
      totals: { sessionsCount: number; decisionsCount: number; openActionItemsCount: number };
      openActionItems: { sessionId: string; itemId: string }[];
      topTopics: { topic: string; count: number }[];
    };
    expect(digest.range).toBe("7d");
    expect(digest.totals).toMatchObject({ sessionsCount: 1, decisionsCount: 1, openActionItemsCount: 1 });
    expect(digest.topTopics).toEqual([{ topic: "piloto", count: 1 }]);
    expect(JSON.stringify(digest)).not.toContain(hidden);
    const ownerDigest = (await (await owner(`${base}/insights`)).json()) as { totals: { sessionsCount: number } };
    expect(ownerDigest.totals.sessionsCount).toBe(2);
    expect((await owner(`${base}/insights?range=1y`)).status).toBe(400);

    // An open step goes to Projects from the digest, and leaves it.
    const item = digest.openActionItems[0]!;
    const sent = await member(`${base}/${item.sessionId}/action-items/${item.itemId}/send-to-project`, { json: {} });
    expect(sent.status).toBe(200);
    const after = (await (await member(`${base}/insights?range=7d`)).json()) as { openActionItems: unknown[] };
    expect(after.openActionItems).toEqual([]);

    // Outside the workspace, or signed out, nothing.
    const otherOrg = "/api/app/organizations/00000000-0000-4000-8000-000000000099/meetings";
    expect((await owner(`${otherOrg}/search?q=piloto`)).status).toBe(403);
    expect((await owner(`${otherOrg}/ask`, { json: { question: "piloto" } })).status).toBe(403);
    expect((await owner(`${otherOrg}/insights`)).status).toBe(403);
    expect((await browser(t)(`${base}/search?q=piloto`)).status).toBe(401);
    expect((await browser(t)(`${base}/insights`)).status).toBe(401);
  });
});
