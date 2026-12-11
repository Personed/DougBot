import { isAllowedNavigationUrl } from "../chrome";
import { isStopCommand } from "../gate";
import type { DriverFailureCode, MeetingPlatformDriver } from "./types";

/**
 * Microsoft Teams guest web driver (docs/adr/doug-0126-meeting-bot.md).
 * Validated against live `teams.live.com/light-meetings/launch`:
 * - Handles COOP/COEP renderer swaps transparently via `BrowserHandle`.
 * - Waits up to 90 s for Fluent UI pre-join hydration (`data-tid="prejoin-display-name-input"`).
 * - Sends display name without parentheses (`TALOS Notes`), toggles mic off, and turns the virtual logo camera on
 *   when enabled (Teams often starts the pre-join video toggle off; docs/adr/doug-0127-meetings-hub.md).
 * - Uses Send button (never Enter) and no `@` in notice text so Teams mention picker never hijacks input.
 */
/** One pre-join control as the page shows it: its test id, its label, and whether it is on. */
export interface TeamsPreJoinControl {
  tid: string;
  label: string;
  checked: boolean;
}

/**
 * Which pre-join controls to click (their indexes): the first mic control that is on (mic always off), and the first
 * camera control when its state differs from what is wanted (on with the logo camera, off without). One click per kind,
 * since Teams draws the same toggle as a switch and a button. Plain JavaScript inside so it runs in the page as is.
 */
export function teamsPreJoinClicks(controls: TeamsPreJoinControl[], useLogoCamera: boolean): number[] {
  const picks = [];
  let micDone = false;
  let camDone = false;
  for (let i = 0; i < controls.length; i++) {
    const c = controls[i];
    const text = `${c.tid} ${c.label}`;
    if (!micDone && /toggle-mute|microfone|microphone|\bmic\b|mic-/i.test(text)) {
      micDone = true;
      if (c.checked) picks.push(i);
    } else if (!camDone && /toggle-video|camera|câmera|c[aâ]mera|video/i.test(text)) {
      camDone = true;
      if (c.checked !== useLogoCamera) picks.push(i);
    }
  }
  return picks;
}

/** The page script that reads the pre-join toggles and clicks what `teamsPreJoinClicks` decides. */
export function teamsPreJoinTogglesScript(useLogoCamera: boolean): string {
  return `(() => {
    const decide = ${teamsPreJoinClicks.toString()};
    const els = [...document.querySelectorAll("input[type='checkbox'], [role='switch'], button")].filter((el) => {
      const text = (el.getAttribute("data-tid") || "") + " " + (el.getAttribute("aria-label") || el.getAttribute("title") || "");
      return /toggle-mute|toggle-video|micro|\\bmic|camera|câmera|video/i.test(text) && (el.hasAttribute("aria-checked") || el.hasAttribute("aria-pressed") || el.type === "checkbox");
    });
    const controls = els.map((el) => ({
      tid: el.getAttribute("data-tid") || "",
      label: (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim(),
      checked: el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-pressed") === "true" || el.checked === true,
    }));
    for (const i of decide(controls, ${JSON.stringify(useLogoCamera)})) els[i].click();
    return controls.length;
  })()`;
}

export const microsoftTeamsDriver: MeetingPlatformDriver = {
  platform: "microsoft_teams",

  async joinAndWaitLobby(browser, input, onState, isCancelled) {
    onState("joining");
    await browser.navigate(input.meetingUrl);
    await Bun.sleep(5000);

    // Handle possible "Continue on this browser" launcher screen
    for (let step = 0; step < 3; step++) {
      const clicked = await browser.eval<boolean>(`(() => {
        const re = /continuar neste navegador|continue on this browser|ingressar na web|join on the web|continuer sur ce navigateur/i;
        for (const el of document.querySelectorAll("button, a, [role=button]")) {
          const label = (el.innerText || el.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim();
          if (re.test(label)) { el.click(); return true; }
        }
        return false;
      })()`);
      if (!clicked) break;
      await Bun.sleep(4000);
    }

    // Wait up to 90 s for Teams pre-join input to hydrate
    let ready = false;
    for (let i = 0; i < 45; i++) {
      if (isCancelled()) return { ok: false, reason: "denied" };
      const st = await browser.eval<{ href: string; text: string; hasInput: boolean }>(`(() => {
        const inp = document.querySelector("input[data-tid='prejoin-display-name-input'], input[placeholder*='nome' i], input[placeholder*='name' i], input[type='text']");
        return {
          href: location.href,
          text: (document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 800),
          hasInput: Boolean(inp),
        };
      })()`);
      if (!isAllowedNavigationUrl("microsoft_teams", st.href)) return { ok: false, reason: "platform_changed" };
      if (/login\.microsoftonline\.com|login\.live\.com/i.test(st.href))
        return { ok: false, reason: "signin_required" };
      if (/captcha|verify you are human|não sou um robô/i.test(st.text)) return { ok: false, reason: "captcha" };
      if (st.hasInput) {
        ready = true;
        break;
      }
      await Bun.sleep(2000);
    }
    if (!ready) return { ok: false, reason: "platform_changed" };

    // Mic always off; the camera on with the static TALOS logo when enabled (clicked on if it starts off), else off.
    await browser.eval(teamsPreJoinTogglesScript(input.useLogoCamera));

    const clickedJoin = await browser.eval<boolean>(`(async () => {
      const inp = document.querySelector("input[data-tid='prejoin-display-name-input'], input[placeholder*='nome' i], input[placeholder*='name' i], input[type='text']");
      if (inp) {
        inp.focus();
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        setter.call(inp, ${JSON.stringify(input.displayName)});
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        inp.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await new Promise((r) => setTimeout(r, 400));
      const btn =
        document.querySelector("button[data-tid='prejoin-join-button']") ||
        [...document.querySelectorAll("button, [role=button]")].find((b) =>
          /ingressar agora|participar agora|join now|rejoindre maintenant/i.test((b.innerText || b.getAttribute("aria-label") || "").trim()) && !b.disabled
        );
      if (btn) { btn.click(); return true; }
      return false;
    })()`);
    if (!clickedJoin) return { ok: false, reason: "platform_changed" };

    onState("in_lobby");
    const deadline = Date.now() + input.lobbyTimeoutSec * 1000;
    while (Date.now() < deadline) {
      if (isCancelled()) return { ok: false, reason: "denied" };
      const st = await browser.eval<{
        href: string;
        inCall: boolean;
        blocked: boolean;
        denied: boolean;
        captcha: boolean;
      }>(`(() => {
        const text = (document.body?.innerText || "").replace(/\\s+/g, " ").trim();
        const inCall = Boolean(document.querySelector(
          "button[data-tid='call-hangup'], button[id='hangup-button'], button[aria-label*='Sair' i], button[aria-label*='Leave' i], button[aria-label*='Hang up' i], button[aria-label*='Desligar' i]"
        ));
        const blocked = /external bots|bots externos|not allowed to join|blocked by organization/i.test(text);
        const denied = /recusou|denied|não pode ingressar|can't join|removido|removed from the meeting/i.test(text);
        const captcha = /captcha|verify you are human|não sou um robô/i.test(text);
        return { href: location.href, inCall, blocked, denied, captcha };
      })()`);
      if (!isAllowedNavigationUrl("microsoft_teams", st.href)) return { ok: false, reason: "platform_changed" };
      if (/login\.microsoftonline\.com|login\.live\.com/i.test(st.href))
        return { ok: false, reason: "signin_required" };
      if (st.captcha) return { ok: false, reason: "captcha" };
      if (st.blocked) return { ok: false, reason: "bot_blocked" };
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
    await browser.eval(`(() => {
      if (document.querySelector("[role='textbox'][contenteditable='true'], textarea")) return;
      const btn =
        document.querySelector("button[data-tid='chat-button'], button[id='chat-button']") ||
        [...document.querySelectorAll("button, [role=button]")].find((b) =>
          /^chat$|^bate-papo$|mostrar conversa|show conversation|open chat/i.test((b.getAttribute("aria-label") || b.innerText || "").replace(/\\s+/g, " ").trim())
        );
      if (btn) btn.click();
    })()`);
    await Bun.sleep(1500);

    const res = await browser.eval<{ hasInput: boolean; confirmed: boolean; emptyAfter: boolean; hasError: boolean }>(
      `(async () => {
        const editor =
          document.querySelector("div[data-tid='ckeditor'] [contenteditable='true']") ||
          document.querySelector("[role='textbox'][contenteditable='true']") ||
          document.querySelector("[contenteditable='true']") ||
          document.querySelector("textarea");
        if (!editor) return { hasInput: false, confirmed: false, emptyAfter: false, hasError: false };
        editor.focus();
        if (editor.tagName === "TEXTAREA") {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
          setter.call(editor, ${JSON.stringify(notice)});
          editor.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          document.execCommand("insertText", false, ${JSON.stringify(notice)});
        }
        await new Promise((r) => setTimeout(r, 400));
        const sendBtn =
          document.querySelector("button[data-tid='newMessageCommands-send']") ||
          [...document.querySelectorAll("button, [role=button]")].find((b) =>
            /enviar|send|envoyer/i.test((b.getAttribute("aria-label") || b.getAttribute("title") || b.innerText || "").trim()) && !b.disabled
          );
        if (!sendBtn) return { hasInput: true, confirmed: false, emptyAfter: false, hasError: false };
        sendBtn.click();
        await new Promise((r) => setTimeout(r, 3000));
        const body = document.body?.innerText || "";
        const remaining = editor.tagName === "TEXTAREA" ? (editor.value || "").trim() : (editor.innerText || "").trim();
        return {
          hasInput: true,
          confirmed: body.includes(${JSON.stringify(sessionCode)}),
          emptyAfter: remaining === "",
          hasError: /falha ao enviar|failed to send|tentar novamente|retry/i.test(body),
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
        "button[data-tid='call-hangup'], button[id='hangup-button'], button[aria-label*='Sair' i], button[aria-label*='Leave' i], button[aria-label*='Desligar' i]"
      ));
      const editor = document.querySelector("[role='textbox'][contenteditable='true'], [contenteditable='true'], textarea");
      const chatReadable = Boolean(editor);
      const chatLines = (document.body?.innerText || "").split("\\n").map((l) => l.trim()).filter(Boolean).slice(-60);
      const tiles = [...document.querySelectorAll("[data-tid='roster-participant'], [data-cid='calling-participant-stream']")];
      const participants = tiles.map((el) => ({
        id: el.getAttribute("data-participant-id") || el.getAttribute("id") || null,
        name: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 80),
      })).filter((p) => p.name);
      let activeSpeaker = "";
      for (const el of tiles) {
        if (el.getAttribute("data-is-speaking") === "true" || /speaking|falando/i.test(el.className || "")) {
          activeSpeaker = (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 80);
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
        const btn = document.querySelector("button[data-tid='call-hangup'], button[id='hangup-button'], button[aria-label*='Sair' i], button[aria-label*='Leave' i], button[aria-label*='Desligar' i]");
        if (btn) btn.click();
      })()`)
      .catch(() => {});
  },
};
