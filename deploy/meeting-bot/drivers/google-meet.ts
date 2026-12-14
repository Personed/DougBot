import { isAllowedNavigationUrl } from "../chrome";
import { isStopCommand } from "../gate";
import type { DriverFailureCode, MeetingPlatformDriver } from "./types";

/**
 * Google Meet guest web driver (docs/adr/doug-0126-meeting-bot.md).
 * Validated against live Google Meet:
 * - Handles guest flow ("Continuar como convidado" / "Continue as a guest").
 * - Always mutes microphone; leaves virtual logo camera on when `useLogoCamera` is enabled, else mutes camera.
 * - Fails closed on CAPTCHA, sign-in redirect, lobby denial, or closed/unreadable chat.
 * - Enforces top-level host allowlist.
 */
export const googleMeetDriver: MeetingPlatformDriver = {
  platform: "google_meet",

  async joinAndWaitLobby(browser, input, onState, isCancelled) {
    onState("joining");
    await browser.navigate(input.meetingUrl);
    await Bun.sleep(5000);

    const pre = await browser.eval<{ href: string; text: string }>(`(() => ({
      href: location.href,
      text: (document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 1000),
    }))()`);

    if (!isAllowedNavigationUrl("google_meet", pre.href)) return { ok: false, reason: "platform_changed" };
    if (/accounts\.google\.com/i.test(pre.href)) return { ok: false, reason: "signin_required" };
    if (/captcha|recaptcha|verify you are human|não sou um robô/i.test(pre.text))
      return { ok: false, reason: "captcha" };

    // Dismiss cookie / informational modals
    await browser.eval(`(() => {
      const re = /continuar sem|continue without|entendi|got it|dispensar|dismiss|aceitar tudo|accept all|rejeitar tudo|reject all/i;
      for (const b of document.querySelectorAll("button, [role=button]")) {
        const label = (b.innerText || b.getAttribute("aria-label") || "").trim();
        if (re.test(label)) b.click();
      }
    })()`);
    await Bun.sleep(800);

    // Mute microphone always; mute camera unless static TALOS logo virtual camera is enabled
    await browser.eval(`(() => {
      const keepCam = ${JSON.stringify(input.useLogoCamera)};
      for (const b of document.querySelectorAll("[role=button][data-is-muted='false'], button[data-is-muted='false']")) {
        const label = (b.getAttribute("aria-label") || "").trim();
        if (/microfone|microphone|micro/i.test(label)) b.click();
        else if (!keepCam && /câmera|camera|caméra/i.test(label)) b.click();
      }
    })()`);

    // Click "Continuar como convidado" / "Continue as a guest" when shown
    const clickedGuest = await browser.eval<boolean>(`(() => {
      const re = /continuar como convidado|continue as a? ?guest|continuer en tant qu/i;
      for (const b of document.querySelectorAll("button, [role=button]")) {
        const label = (b.innerText || b.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim();
        if (re.test(label)) { b.click(); return true; }
      }
      return false;
    })()`);
    if (clickedGuest) await Bun.sleep(1500);

    // Fill name and click "Pedir para participar" / "Ask to join" / "Join now"
    const clickedJoin = await browser.eval<boolean>(`(async () => {
      const input = document.querySelector("input[type='text'], input[placeholder*='nome' i], input[placeholder*='name' i], input[aria-label*='nome' i], input[aria-label*='name' i]");
      if (input) {
        input.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        setter.call(input, ${JSON.stringify(input.displayName)});
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await new Promise((r) => setTimeout(r, 400));
      const re = /pedir para participar|participar agora|ask to join|join now|demander à participer|participer maintenant/i;
      for (const b of document.querySelectorAll("button, [role=button]")) {
        const label = (b.innerText || b.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim();
        if (re.test(label) && !b.disabled) { b.click(); return true; }
      }
      return false;
    })()`);
    if (!clickedJoin) return { ok: false, reason: "platform_changed" };

    onState("in_lobby");
    const deadline = Date.now() + input.lobbyTimeoutSec * 1000;
    while (Date.now() < deadline) {
      if (isCancelled()) return { ok: false, reason: "denied" };
      const st = await browser.eval<{ href: string; inCall: boolean; denied: boolean; captcha: boolean }>(`(() => {
        const text = (document.body?.innerText || "").replace(/\\s+/g, " ").trim();
        const inCall = Boolean(document.querySelector(
          "button[aria-label*='Sair da chamada' i], button[aria-label*='Leave call' i], button[aria-label*='Quitter l' i]"
        ));
        const denied = /não pode participar|can't join|you cannot join|recusou|denied your request|someone in the call denied/i.test(text);
        const captcha = /captcha|recaptcha|verify you are human|não sou um robô/i.test(text);
        return { href: location.href, inCall, denied, captcha };
      })()`);
      if (!isAllowedNavigationUrl("google_meet", st.href)) return { ok: false, reason: "platform_changed" };
      if (/accounts\.google\.com/i.test(st.href)) return { ok: false, reason: "signin_required" };
      if (st.captcha) return { ok: false, reason: "captcha" };
      if (st.denied) return { ok: false, reason: "denied" };
      if (st.inCall) {
        onState("gating");
        return { ok: true };
      }
      await Bun.sleep(2000);
    }
    return { ok: false, reason: "lobby_timeout" satisfies DriverFailureCode };
  },

  async postAndConfirmNotice(browser, notice, sessionCode) {
    // Open chat panel if textarea is not already mounted
    await browser.eval(`(() => {
      if (document.querySelector("textarea")) return;
      const re = /conversar com todos|chat com todos|chat with everyone|mensagens na chamada|in-call messages|chat/i;
      for (const b of document.querySelectorAll("button, [role=button]")) {
        const label = (b.getAttribute("aria-label") || b.innerText || "").replace(/\\s+/g, " ").trim();
        if (re.test(label)) { b.click(); break; }
      }
    })()`);
    await Bun.sleep(1200);

    const res = await browser.eval<{ hasInput: boolean; confirmed: boolean; emptyAfter: boolean; hasError: boolean }>(
      `(async () => {
        const ta = document.querySelector("textarea[aria-label*='mensagem' i], textarea[aria-label*='message' i], textarea");
        if (!ta || ta.disabled) return { hasInput: false, confirmed: false, emptyAfter: false, hasError: false };
        ta.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
        setter.call(ta, ${JSON.stringify(notice)});
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 300));
        const sendBtn = [...document.querySelectorAll("button, [role=button]")].find((b) =>
          /enviar|send|envoyer/i.test((b.getAttribute("aria-label") || b.innerText || "").trim()) && !b.disabled
        );
        if (!sendBtn) return { hasInput: true, confirmed: false, emptyAfter: false, hasError: false };
        sendBtn.click();
        await new Promise((r) => setTimeout(r, 3000));
        const body = document.body?.innerText || "";
        return {
          hasInput: true,
          confirmed: body.includes(${JSON.stringify(sessionCode)}),
          emptyAfter: (ta.value || "").trim() === "",
          hasError: /não enviada|failed to send|tentar novamente|retry/i.test(body),
        };
      })()`,
    );

    if (!res.hasInput) return { ok: false, reason: "chat_closed" };
    if (!res.confirmed || !res.emptyAfter || res.hasError) return { ok: false, reason: "notice_unconfirmed" };
    return { ok: true };
  },

  async observeRoom(browser, sessionCode) {
    const raw = await browser.eval<{
      inCall: boolean;
      chatReadable: boolean;
      chatLines: string[];
      activeSpeaker: string;
      participants: Array<{ id: string | null; name: string }>;
    }>(`(() => {
      const inCall = Boolean(document.querySelector(
        "button[aria-label*='Sair da chamada' i], button[aria-label*='Leave call' i], button[aria-label*='Quitter l' i]"
      ));
      const ta = document.querySelector("textarea");
      const chatReadable = Boolean(ta && !ta.disabled);
      const chatLines = (document.body?.innerText || "").split("\\n").map((l) => l.trim()).filter(Boolean).slice(-60);
      const tiles = [...document.querySelectorAll("[data-participant-id]")];
      const participants = tiles.map((el) => ({
        id: el.getAttribute("data-participant-id"),
        name: (el.querySelector("[data-self-name], [class*='name'], span")?.textContent || el.textContent || "").trim().slice(0, 80),
      })).filter((p) => p.name);
      // Detect active speaker indicator in Meet tiles
      let activeSpeaker = "";
      for (const el of tiles) {
        if (el.querySelector("[aria-label*='falando' i], [aria-label*='speaking' i]") || el.getAttribute("data-is-speaking") === "true") {
          activeSpeaker = (el.querySelector("[data-self-name], span")?.textContent || "").trim().slice(0, 80);
          if (activeSpeaker) break;
        }
      }
      return { inCall, chatReadable, chatLines, activeSpeaker, participants };
    })()`);

    const stopRequested = raw.chatLines.some((line) => isStopCommand(line, sessionCode));
    return {
      inCall: raw.inCall,
      activeSpeaker: raw.activeSpeaker,
      participants: raw.participants.length > 0 ? raw.participants : null,
      totalCount: raw.participants.length,
      chat: { chatReadable: raw.chatReadable, stopRequested },
    };
  },

  async leaveCall(browser) {
    await browser
      .eval(`(() => {
        const btn = document.querySelector("button[aria-label*='Sair da chamada' i], button[aria-label*='Leave call' i], button[aria-label*='Quitter l' i]");
        if (btn) btn.click();
      })()`)
      .catch(() => {});
  },
};
