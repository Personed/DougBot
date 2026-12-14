import { isStrictEmail } from "@talos/client/lib/auth-text";
import { humanCheckHeaders, withHumanCheck } from "@talos/client/lib/human-check";
import { browserCheck } from "../../lib/turnstile";
import { element } from "./element";

async function loadKey(): Promise<string | null> {
  const response = await fetch("/api/app/auth-config");
  if (!response.ok) throw new Error();
  const { turnstileSiteKey } = await response.json();
  if (turnstileSiteKey !== null && typeof turnstileSiteKey !== "string") throw new Error();
  return turnstileSiteKey;
}

export function bindWaitlist(form: HTMLFormElement, locale: string, done: () => void, siteKey?: string | null) {
  const email = element(form, "input");
  const button = element(form, "button");
  const alert = element(form, "[role=alert]");
  const messages = form.dataset;
  const errors: Record<string, string | undefined> = {
    invalid_email: messages.invalid,
    human_check: messages.check,
    human_check_blocked: messages.blocked,
    rate_limited: messages.limited,
  };
  let live = true;
  let unmount: (() => void) | undefined;
  let pending: ReturnType<typeof prepare> | undefined;
  async function prepare() {
    const key = siteKey === undefined ? await loadKey() : siteKey;
    if (!key || !live) return null;
    const check = browserCheck();
    unmount = check.mount(element(form, ".human-check"), key, "waitlist", locale);
    return check;
  }
  const start = () =>
    (pending ??= prepare().catch((error) => {
      pending = undefined;
      throw error;
    }));
  const report = (message: string) => {
    alert.hidden = !message;
    alert.textContent = message;
    email.setAttribute("aria-invalid", String(message === messages.invalid));
    if (message) email.focus();
  };
  email.oninput = () => report("");
  email.onfocus = () => {
    start().catch(() => {});
  };
  async function submit() {
    if (button.disabled) return;
    const address = email.value.trim();
    if (!isStrictEmail(address)) return report(messages.invalid || "");
    report("");
    button.disabled = email.readOnly = true;
    button.setAttribute("aria-busy", "true");
    try {
      await withHumanCheck(await start(), async (token) => {
        if (!live) return;
        const response = await fetch("/api/waitlist", {
          method: "POST",
          headers: { "content-type": "application/json", ...humanCheckHeaders(token) },
          body: JSON.stringify({ email: address, locale }),
        });
        if (!response.ok) throw (await response.json()).error;
      });
      if (live) done();
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (live) report((code && errors[code]) || messages.failed || "");
    } finally {
      button.disabled = email.readOnly = false;
      button.removeAttribute("aria-busy");
    }
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    void submit();
  };
  if (document.activeElement === email) start().catch(() => {});
  function dispose() {
    live = false;
    unmount?.();
    email.onfocus = email.oninput = form.onsubmit = null;
  }
  return { dispose, submit };
}
