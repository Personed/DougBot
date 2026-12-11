import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMeetingEgress } from "../meeting-egress/proxy";
import { ensureTALOSLogoY4m, findTALOSLogoPng, logoCompositeArgs, renderTALOSCameraPpm } from "./avatar";
import { SessionBuffer } from "./buffer";
import {
  buildMeetingChromeFlags,
  FORBIDDEN_CHROME_FLAGS,
  isAllowedNavigationUrl,
  launchMeetingBrowser,
} from "./chrome";
import { teamsPreJoinClicks, teamsPreJoinTogglesScript } from "./drivers/microsoft-teams";
import { isStopCommand, nextLateJoinRepostAt, ParticipantTracker } from "./gate";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

describe("meeting-bot invariants (doug-0126)", () => {
  test("Chrome flags strictly forbid AutomationControlled and enforce disable_non_proxied_udp", () => {
    const flags = buildMeetingChromeFlags({
      userDataDir: "/tmp/test-profile",
      debugPort: 19222,
      proxyUrl: "http://meeting-egress:8091",
      logoY4mPath: "/tmp/logo.y4m",
    });
    for (const forbidden of FORBIDDEN_CHROME_FLAGS) {
      expect(flags.some((f) => f.includes(forbidden))).toBe(false);
    }
    expect(flags).toContain("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
    expect(flags).toContain("--use-file-for-fake-video-capture=/tmp/logo.y4m");
  });

  test("platform navigation allowlist rejects non-platform and dangerous schemes", () => {
    expect(isAllowedNavigationUrl("google_meet", "https://meet.google.com/abc-defg-hij")).toBe(true);
    expect(isAllowedNavigationUrl("microsoft_teams", "https://teams.live.com/meet/123456")).toBe(true);
    expect(isAllowedNavigationUrl("google_meet", "https://evil.example.com/")).toBe(false);
    expect(isAllowedNavigationUrl("google_meet", "file:///etc/passwd")).toBe(false);
    expect(isAllowedNavigationUrl("microsoft_teams", "data:text/html,hi")).toBe(false);
    expect(isAllowedNavigationUrl("google_meet", "chrome://settings")).toBe(false);
  });

  test("notes stop matches exact line ignoring case/spaces/@ and ignores bot own notice", () => {
    const code = "a1b2c3";
    expect(isStopCommand("notes stop", code)).toBe(true);
    expect(isStopCommand("  @Notes   STOP  ", code)).toBe(true);
    expect(isStopCommand("please notes stop now", code)).toBe(false);
    expect(isStopCommand(`TALOS Notes: envie notes stop [${code}]`, code)).toBe(false);
  });

  test("single late-joiner repost window guarantees <= 60 s worst case", () => {
    // Arrival 5 s after notice -> waits until lastNotice + 60 s
    expect(nextLateJoinRepostAt(5_000, 0)).toBe(60_000);
    // Arrival 90 s after notice -> batches for 10 s
    expect(nextLateJoinRepostAt(90_000, 0)).toBe(100_000);
  });

  test("ParticipantTracker handles platform IDs, duplicate names, and total-count fallback", () => {
    const t = new ParticipantTracker();
    t.seed([{ id: null, name: "João" }], 1);
    // Same single João -> not new
    expect(t.observe([{ id: null, name: "João" }], 1)).toBe(false);
    // Second João joins -> counts as new person!
    expect(
      t.observe(
        [
          { id: null, name: "João" },
          { id: null, name: "João" },
        ],
        2,
      ),
    ).toBe(true);
    // Unreadable roster -> increase in totalCount counts as new
    expect(t.observe(null, 3)).toBe(true);
  });

  test("SessionBuffer enforces byte cap and frees audio only after ack", () => {
    const buf = new SessionBuffer(10);
    const s1 = buf.push({ kind: "audio_ready" }, { bytes: new Uint8Array(6), contentType: "audio/webm" });
    const s2 = buf.push({ kind: "audio_ready" }, { bytes: new Uint8Array(6), contentType: "audio/webm" });
    // s1 evicted to stay <= 10 bytes
    expect(buf.getAudio(s1)).toBeNull();
    expect(buf.getAudio(s2)?.bytes.byteLength).toBe(6);
    buf.ack(s2);
    expect(buf.getAudio(s2)).toBeNull();
    expect(buf.audioBytesBuffered).toBe(0);
  });

  test("generates static 1 FPS TALOS logo .y4m virtual camera file", async () => {
    const ppm = renderTALOSCameraPpm();
    expect(ppm.byteLength).toBeGreaterThan(640 * 360 * 3);
    const dir = mkdtempSync(join(tmpdir(), "doug-logo-"));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    const y4m = await ensureTALOSLogoY4m(join(dir, "logo.y4m"));
    expect(y4m).not.toBeNull();
    expect(existsSync(y4m!)).toBe(true);
    expect(statSync(y4m!).size).toBeGreaterThan(100_000);
  });

  test("the camera uses the official logo PNG, and falls back to the procedural badge without it (doug-0127)", async () => {
    const png = findTALOSLogoPng();
    expect(png).not.toBeNull();
    expect(png!.endsWith(".png")).toBe(true);
    expect(logoCompositeArgs(png!, "/tmp/out.y4m")).toEqual(
      expect.arrayContaining(["-i", png!, "yuv4mpegpipe", "/tmp/out.y4m", "color=c=0x0a0a0a:s=640x360:r=1"]),
    );
    expect(findTALOSLogoPng(["/nope/missing.png"])).toBeNull();

    const dir = mkdtempSync(join(tmpdir(), "doug-logo-png-"));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    const fromPng = await ensureTALOSLogoY4m(join(dir, "png.y4m"), { logoPng: png });
    const fallback = await ensureTALOSLogoY4m(join(dir, "fallback.y4m"), { logoPng: join(dir, "missing.png") });
    expect(fromPng).not.toBeNull();
    expect(fallback).not.toBeNull();
    // One 640x360 4:2:0 frame either way, but different pictures: the PNG was used.
    expect(statSync(fromPng!).size).toBeGreaterThan(300_000);
    expect(statSync(fallback!).size).toBeGreaterThan(300_000);
    expect(Buffer.compare(readFileSync(fromPng!), readFileSync(fallback!))).not.toBe(0);
  });

  test("Teams pre-join: mic always off, logo camera turned on when it starts off (doug-0127)", () => {
    const off = (tid: string) => ({ tid, label: "", checked: false });
    const on = (tid: string) => ({ tid, label: "", checked: true });
    expect(teamsPreJoinClicks([on("toggle-mute"), off("toggle-video")], true)).toEqual([0, 1]);
    expect(teamsPreJoinClicks([on("toggle-mute"), on("toggle-video")], true)).toEqual([0]);
    expect(teamsPreJoinClicks([off("toggle-mute"), on("toggle-video")], false)).toEqual([1]);
    expect(teamsPreJoinClicks([off("toggle-mute"), off("toggle-video")], false)).toEqual([]);
    // The same toggle drawn twice (switch and button): one click per kind.
    expect(
      teamsPreJoinClicks(
        [
          { tid: "", label: "Câmera", checked: false },
          { tid: "toggle-video", label: "", checked: false },
          { tid: "", label: "Microfone", checked: true },
        ],
        true,
      ),
    ).toEqual([0, 2]);

    // The page script runs as is against the page's controls.
    const clicked: string[] = [];
    const el = (tid: string, checked: boolean) => ({
      type: "",
      checked: false,
      getAttribute: (name: string) =>
        name === "data-tid" ? tid : name === "aria-checked" ? String(checked) : name === "aria-label" ? "" : null,
      hasAttribute: (name: string) => name === "aria-checked",
      click: () => clicked.push(tid),
    });
    const fakeDocument = {
      querySelectorAll: () => [el("toggle-mute", true), el("toggle-video", false), el("prejoin-join-button", false)],
    };
    const run = new Function("document", `return ${teamsPreJoinTogglesScript(true)}`);
    expect(run(fakeDocument)).toBe(2);
    expect(clicked).toEqual(["toggle-mute", "toggle-video"]);
  });

  test("E2E CI fixture: Chrome + Xvfb + real RTCPeerConnection + TALOS logo camera + meeting-egress", async () => {
    // Runs automatically when google-chrome & Xvfb exist on the host (skips gracefully in minimal containers)
    const hasChrome =
      (await Bun.spawn(["which", "google-chrome"], { stdout: "ignore", stderr: "ignore" }).exited) === 0;
    const hasXvfb = (await Bun.spawn(["which", "Xvfb"], { stdout: "ignore", stderr: "ignore" }).exited) === 0;
    if (!hasChrome || !hasXvfb) return;

    const dir = mkdtempSync(join(tmpdir(), "doug-e2e-"));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    const logoPath = await ensureTALOSLogoY4m(join(dir, "logo.y4m"));

    const fixture = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(
          `<!doctype html><html><body>
            <video id="cam" autoplay muted playsinline></video>
            <script>
              window.__runRtc = async () => {
                const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
                const vTrack = stream.getVideoTracks()[0];
                const vSettings = vTrack ? vTrack.getSettings() : null;
                const pc1 = new RTCPeerConnection();
                const pc2 = new RTCPeerConnection();
                let udpCandidates = 0;
                pc1.onicecandidate = (e) => {
                  if (e.candidate) {
                    if (/ udp /i.test(e.candidate.candidate)) udpCandidates++;
                    pc2.addIceCandidate(e.candidate);
                  }
                };
                pc2.onicecandidate = (e) => e.candidate && pc1.addIceCandidate(e.candidate);
                for (const t of stream.getTracks()) pc1.addTrack(t, stream);
                const offer = await pc1.createOffer();
                await pc1.setLocalDescription(offer);
                await pc2.setRemoteDescription(offer);
                const ans = await pc2.createAnswer();
                await pc2.setLocalDescription(ans);
                await pc1.setRemoteDescription(ans);
                await new Promise((r) => setTimeout(r, 1500));
                let audioPkts = 0;
                const stats = await pc2.getStats();
                stats.forEach((s) => { if (s.type === "inbound-rtp" && s.kind === "audio") audioPkts += s.packetsReceived || 0; });
                return { width: vSettings?.width ?? 0, height: vSettings?.height ?? 0, audioPkts, udpCandidates, webdriver: navigator.webdriver };
              };
            </script></body></html>`,
          { headers: { "content-type": "text/html" } },
        );
      },
    });
    cleanups.push(async () => fixture.stop(true));

    const key = "e2e-bridge-secret-1234567890";
    const egress = await startMeetingEgress({
      bridgeKey: key,
      meetingBotUrl: "http://127.0.0.1:1",
      controlHost: "127.0.0.1",
      proxyHost: "127.0.0.1",
      allowedPorts: new Set([80, 443, fixture.port!]),
      allowLoopback: true,
    });
    cleanups.push(() => egress.close());

    await fetch(`http://127.0.0.1:${egress.controlPort}/v1/tunnels/e2e`, {
      method: "PUT",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ mode: "direct", proxyUser: "u", proxyPass: "p", ttlSec: 300 }),
    });

    // 1) Production policy: zero UDP leaks + 640x360 TALOS logo camera + webdriver=false
    const prodBrowser = await launchMeetingBrowser({
      proxyUrl: `http://127.0.0.1:${egress.proxyPort}`,
      proxyUser: "u",
      proxyPass: "p",
      displayNum: 171,
      debugPort: 19371,
      logoY4mPath: logoPath,
    });
    cleanups.push(() => prodBrowser.close());
    await prodBrowser.navigate(`http://127.0.0.1:${fixture.port}/`);
    await Bun.sleep(600);
    const prodRes = await prodBrowser.eval<{
      width: number;
      height: number;
      udpCandidates: number;
      webdriver: boolean;
    }>("window.__runRtc()");
    expect(prodRes.width).toBe(640);
    expect(prodRes.height).toBe(360);
    expect(prodRes.udpCandidates).toBe(0);
    expect(prodRes.webdriver).toBe(false);
    expect(await prodBrowser.pssMb()).toBeLessThan(1500);
    await prodBrowser.close();

    // 2) Local loopback RTCPeerConnection audio flow proof (no external TURN in CI)
    const rtcBrowser = await launchMeetingBrowser({
      proxyUrl: `http://127.0.0.1:${egress.proxyPort}`,
      proxyUser: "u",
      proxyPass: "p",
      displayNum: 172,
      debugPort: 19372,
      logoY4mPath: logoPath,
      allowLocalUdpForTest: true,
    });
    cleanups.push(() => rtcBrowser.close());
    await rtcBrowser.navigate(`http://127.0.0.1:${fixture.port}/`);
    await Bun.sleep(600);
    const rtcRes = await rtcBrowser.eval<{ width: number; height: number; audioPkts: number }>("window.__runRtc()");
    expect(rtcRes.width).toBe(640);
    expect(rtcRes.height).toBe(360);
    expect(rtcRes.audioPkts).toBeGreaterThan(20);
  }, 45_000);
});
