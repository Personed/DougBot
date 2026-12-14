import { loadLanguage, reloadOnLanguageChange } from "./lang";
import { originPattern, serverOrigin } from "./protocol";
import { SERVER_KEY, type WorkerSnapshot } from "./settings";
import { el, followTheme, t } from "./setup";
import { brandHeader, createStatusRelay, openSidePanelFromCurrentWindow } from "./status-ui";

/**
 * Guided first-run Onboarding page (`onboarding.html`):
 * A single calm card with a live stepped rail (1 → 2 → 3) whose numbers automatically become
 * checkmarks as the person connects their server, signs in, and opens the side panel.
 */

const root = document.getElementById("root") as HTMLElement;
document.documentElement.lang = chrome.i18n.getUILanguage();
document.title = `TALOS — ${t("onboardingPage")}`;
await loadLanguage();
reloadOnLanguageChange();
followTheme();

let editingServer = false;
let serverNote = "";
let serverNoteTone: "neutral" | "ok" | "warn" = "neutral";

const relay = createStatusRelay((snapshot) => render(snapshot));

// Automatically refresh session state when returning from the sign-in tab.
window.addEventListener("focus", () => relay.send({ type: "refresh" }));
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) relay.send({ type: "refresh" });
});
// A sign-in finished in another window, or with this tab left open beside it, never fires those: look again while
// the person still shows as signed out.
setInterval(() => {
  if (!document.hidden && relay.snapshot()?.connection === "signed-out") relay.send({ type: "refresh" });
}, 3000);

function hostOf(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function stepItem(
  num: number,
  state: "pending" | "active" | "done",
  title: string,
  content: HTMLElement[],
): HTMLLIElement {
  const item = el(
    "li",
    { className: "step" },
    el(
      "div",
      { className: "step__rail" },
      el("span", { className: "step__num" }, state === "done" ? "✓" : String(num)),
    ),
    el("div", { className: "step__body" }, el("h2", { className: "step__title" }, title), ...content),
  );
  item.dataset.state = state;
  return item;
}

let serverDraft: string | undefined;

function renderServerForm(current: string | null): HTMLElement {
  const input = el("input", {
    type: "url",
    id: "setup-server-address",
    className: "text-input",
    value: serverDraft ?? current ?? "",
    placeholder: "https://talos.app",
    spellcheck: false,
  });
  const note = el("p", { className: "note", id: "setup-server-feedback" }, serverNote);
  note.setAttribute("role", "status");
  input.setAttribute("aria-describedby", note.id);
  input.addEventListener("input", () => {
    serverDraft = input.value;
    input.removeAttribute("aria-invalid");
  });
  note.dataset.tone = serverNoteTone;

  const submitBtn = el("button", { type: "submit", className: "btn btn--primary" }, t("setupConnect"));
  const form = el(
    "form",
    { noValidate: true },
    el("label", { htmlFor: input.id }, t("setupField")),
    el("div", { className: "inline-form" }, input, submitBtn),
    note,
  );

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const origin = serverOrigin(input.value);
    if (!origin) {
      input.setAttribute("aria-invalid", "true");
      input.focus();
      serverNote = t("setupBadAddress");
      serverNoteTone = "warn";
      note.textContent = serverNote;
      note.dataset.tone = "warn";
      return;
    }
    serverNote = "";
    // Requested synchronously in the click handler so Chrome honours the user gesture.
    void chrome.permissions
      .request({ origins: [originPattern(origin)] })
      .then(async (granted) => {
        if (!granted) {
          serverNote = t("setupDenied");
          serverNoteTone = "warn";
          note.textContent = serverNote;
          note.dataset.tone = "warn";
          return;
        }
        editingServer = false;
        serverDraft = undefined;
        await chrome.storage.local.set({ [SERVER_KEY]: origin });
        relay.send({ type: "refresh" });
      })
      .catch(() => {
        serverNote = t("setupDenied");
        serverNoteTone = "warn";
        note.textContent = serverNote;
        note.dataset.tone = "warn";
      });
  });

  return form;
}

function render(snapshot: WorkerSnapshot) {
  const step1Done =
    Boolean(snapshot.server) &&
    snapshot.connection !== "unconfigured" &&
    snapshot.connection !== "permission-needed" &&
    !editingServer;
  const step2Done = step1Done && snapshot.connection === "connected";

  // Step 1 — Server connection
  const step1Body: HTMLElement[] = step1Done
    ? [
        el(
          "div",
          { className: "step__done-row" },
          el("span", { className: "step__done-pill" }, t("onboardingServerConnected", hostOf(snapshot.server))),
          el(
            "button",
            {
              type: "button",
              className: "btn btn--ghost",
              onclick: () => {
                editingServer = true;
                render(snapshot);
              },
            },
            t("changeServer"),
          ),
        ),
      ]
    : [el("p", { className: "step__lead" }, t("setupLead")), renderServerForm(snapshot.server)];

  // Step 2 — Sign in
  const step2Body: HTMLElement[] = !step1Done
    ? [el("p", { className: "step__lead" }, t("onboardingSignInWait"))]
    : step2Done
      ? [
          el(
            "div",
            { className: "step__done-row" },
            el("span", { className: "step__done-pill" }, t("onboardingSignedIn")),
          ),
        ]
      : snapshot.connection === "offline"
        ? [
            el("p", { className: "step__lead" }, t("offline", hostOf(snapshot.server))),
            el(
              "div",
              { className: "action-strip" },
              el(
                "button",
                { type: "button", className: "btn btn--primary", onclick: () => relay.send({ type: "refresh" }) },
                t("retry"),
              ),
            ),
          ]
        : [
            el("p", { className: "step__lead" }, t("signInLead")),
            el(
              "div",
              { className: "action-strip" },
              el(
                "button",
                {
                  type: "button",
                  className: "btn btn--primary",
                  onclick: () => {
                    if (snapshot.server) void chrome.tabs.create({ url: `${snapshot.server}/login` });
                  },
                },
                t("signInOpen"),
              ),
              el(
                "button",
                { type: "button", className: "btn btn--secondary", onclick: () => relay.send({ type: "refresh" }) },
                t("signInDone"),
              ),
            ),
          ];

  // Step 3 — Start using the side panel
  const openPanelBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn--primary",
      disabled: !step2Done,
      onclick: () => void openSidePanelFromCurrentWindow(),
    },
    t("onboardingOpenPanel"),
  );
  const openSettingsBtn = el("a", { className: "btn btn--secondary", href: "options.html" }, t("settingsPage"));
  openSettingsBtn.style.textDecoration = "none";

  const tip1 = el("li", {}, el("strong", {}, `${t("onboardingTipReadTitle")}: `), t("onboardingTipReadBody"));
  const tip2 = el("li", {}, el("strong", {}, `${t("onboardingTipAnnotateTitle")}: `), t("onboardingTipAnnotateBody"));
  const tip3 = el("li", {}, el("strong", {}, `${t("onboardingTipAgentsTitle")}: `), t("onboardingTipAgentsBody"));

  const step3Body: HTMLElement[] = [
    el("p", { className: "step__lead" }, t("onboardingReadyLead")),
    el("ul", { className: "tips" }, tip1, tip2, tip3),
    el("div", { className: "action-strip" }, openPanelBtn, openSettingsBtn),
  ];

  const card = el(
    "section",
    { className: "card" },
    el("div", { className: "onboard-head" }, el("h1", {}, t("onboardingTitle")), el("p", {}, t("onboardingSubtitle"))),
    el(
      "ol",
      { className: "steps" },
      stepItem(1, step1Done ? "done" : "active", t("onboardingStep1"), step1Body),
      stepItem(2, step2Done ? "done" : step1Done ? "active" : "pending", t("onboardingStep2"), step2Body),
      stepItem(3, step2Done ? "active" : "pending", t("onboardingStep3"), step3Body),
    ),
  );

  root.replaceChildren(brandHeader(t("onboardingPage"), { label: t("settingsPage"), href: "options.html" }), card);
}
