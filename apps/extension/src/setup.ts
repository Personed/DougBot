import { chosenMessage } from "./lang";
import { originPattern, serverOrigin } from "./protocol";

/** The person's theme from the panel's "···": light or dark for good; absent, the system's. */
export const THEME_KEY = "uiTheme";

/**
 * The identity's theme (`tokens.css`): the one the person chose in the panel, else the system's, kept in step when
 * either changes.
 */
export function followTheme() {
  const media = window.matchMedia("(prefers-color-scheme: light)");
  let chosen: "light" | "dark" | null = null;
  const apply = () => {
    document.documentElement.dataset.theme = chosen ?? (media.matches ? "light" : "dark");
  };
  apply();
  media.addEventListener("change", apply);
  const read = (value: unknown) => {
    chosen = value === "light" || value === "dark" ? value : null;
    apply();
  };
  void chrome.storage.local.get(THEME_KEY).then(
    (v) => read(v[THEME_KEY]),
    () => undefined,
  );
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && THEME_KEY in changes) read(changes[THEME_KEY]?.newValue);
  });
}

/** Where the server's origin is kept (`chrome.storage.local`). */
export const SERVER_KEY = "server";

export const t = (name: string, sub?: string | string[]) =>
  chosenMessage(name, sub) ?? (chrome.i18n.getMessage(name, sub) || name);

export async function savedServer(): Promise<string | null> {
  const value = (await chrome.storage.local.get(SERVER_KEY))[SERVER_KEY];
  return typeof value === "string" ? serverOrigin(value) : null;
}

/** An element with its class and children (text or elements), the extension's whole UI kit. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/**
 * "Conectar ao TALOS": the server's address, and Chrome's permission to reach it, asked on the click (a request needs
 * the person's gesture). Saved once allowed; `onSaved` gets the origin.
 */
export function setupForm(current: string | null, onSaved: (origin: string) => void): HTMLElement {
  const input = el("input", {
    type: "url",
    id: "server",
    value: current ?? "https://talos.app",
    spellcheck: false,
  });
  const note = el("p", { className: "note", role: "alert" } as Partial<HTMLParagraphElement>);
  const button = el("button", { type: "submit", className: "primary" }, t("setupConnect"));
  const form = el(
    "form",
    { className: "view" },
    el("h1", {}, t("setupTitle")),
    el("p", { className: "lead" }, t("setupLead")),
    el("label", { htmlFor: "server" }, t("setupField")),
    input,
    note,
    button,
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const origin = serverOrigin(input.value);
    if (!origin) {
      note.textContent = t("setupBadAddress");
      return;
    }
    note.textContent = "";
    // Asked straight from the click: Chrome refuses a request made after an await.
    void chrome.permissions.request({ origins: [originPattern(origin)] }).then(async (granted) => {
      if (!granted) {
        note.textContent = t("setupDenied");
        return;
      }
      await chrome.storage.local.set({ [SERVER_KEY]: origin });
      onSaved(origin);
    });
  });
  return form;
}
