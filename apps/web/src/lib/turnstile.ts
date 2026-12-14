import { createHumanCheck, type HumanAction } from "@talos/client/lib/human-check";

/** Turnstile's browser API, once its script has loaded. */
interface Turnstile {
  render(container: HTMLElement, options: Record<string, unknown>): string | null | undefined;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

/** Loaded from Cloudflare itself, never bundled or proxied: Cloudflare updates it in place. */
export const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
/** Turnstile's `flexible` widget is at least this wide: a narrower place takes the `compact` one. */
const FLEXIBLE_MIN_PX = 300;

let loading: Promise<Turnstile> | null = null;
/** Added once, by the first page that checks: pages that guard nothing never reach Cloudflare. */
function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("no turnstile")));
    script.onerror = () => {
      script.remove();
      reject(new Error("Turnstile didn't load"));
    };
    document.head.append(script);
  }).finally(() => {
    loading = null;
  });
  return loading;
}

export function browserCheck() {
  const tokens = createHumanCheck();
  let widget: { turnstile: Turnstile; id: string } | null = null;
  let failed = false;

  function mount(slot: HTMLElement, siteKey: string, action: HumanAction, language: string) {
    let gone = false;
    failed = false;
    loadTurnstile()
      .then((turnstile) => {
        if (gone) return;
        const width = slot.parentElement?.clientWidth ?? 0;
        const theme = slot.closest("[data-theme]")?.getAttribute("data-theme");
        const id = turnstile.render(slot, {
          sitekey: siteKey,
          action,
          appearance: "interaction-only",
          size: width > 0 && width < FLEXIBLE_MIN_PX ? "compact" : "flexible",
          theme: theme === "dark" || theme === "light" ? theme : "auto",
          language: language.toLowerCase(),
          "refresh-expired": "auto",
          "response-field": false,
          callback: (token: string) => !gone && tokens.give(token),
          "expired-callback": () => !gone && tokens.expire(),
          "error-callback": (code: string) => {
            if (!gone) tokens.fail(code);
            return true;
          },
          // The checkbox's moment: room of its own, and a call waits for the person's click.
          "before-interactive-callback": () => {
            Object.assign(slot.style, { display: "block", marginBlock: "8px" });
            tokens.hold();
          },
          "after-interactive-callback": () => Object.assign(slot.style, { display: "contents", marginBlock: "" }),
        });
        if (id) widget = { turnstile, id };
      })
      // The script didn't load, or Turnstile refused the widget's options.
      .catch(() => {
        if (gone) return;
        failed = true;
        tokens.fail();
      });
    return () => {
      gone = true;
      if (widget) widget.turnstile.remove(widget.id);
      widget = null;
      // A call still waiting on this widget goes on rather than spinning forever.
      tokens.fail();
      tokens.reset();
    };
  }
  return {
    mount,
    token: () => tokens.token(),
    reset() {
      tokens.reset();
      if (failed) tokens.fail();
      else if (widget) widget.turnstile.reset(widget.id);
    },
  };
}
