import { loadLanguage, reloadOnLanguageChange } from "./lang";
import { originPattern, serverOrigin } from "./protocol";
import {
  AGENT_GROUP_COLLAPSE_KEY,
  AGENT_GROUPING_KEY,
  AGENT_IDLE_CLOSE_KEY,
  AGENT_MODE_KEY,
  AGENT_MUTE_TABS_KEY,
  AGENT_NOTIFY_HANDOFF_KEY,
  AGENT_WINDOW_KEY,
  SERVER_KEY,
  type WorkerSnapshot,
} from "./settings";
import { el, followTheme, t } from "./setup";
import {
  brandHeader,
  createStatusRelay,
  flashButtonLabel,
  openSidePanelFromCurrentWindow,
  segmentedControl,
  settingRow,
  switchControl,
} from "./status-ui";

/**
 * Unified Settings page (`options.html`, `open_in_tab: true`):
 * One hairline-sectioned card with live connection status, server configuration,
 * agent tab placement/grouping/collapsing/idle-cleanup/mute preferences, approval mode &
 * optional notifications, plus a collapsible Advanced diagnostics drawer.
 */

const root = document.getElementById("root") as HTMLElement;
await loadLanguage();
reloadOnLanguageChange();
document.documentElement.lang ||= chrome.i18n.getUILanguage();
document.title = `TALOS — ${t("settingsPage")}`;
followTheme();

let advancedOpen = false;
let serverFeedback = "";
let serverFeedbackTone: "neutral" | "ok" | "warn" = "neutral";
let closeTabsBtn: HTMLButtonElement | null = null;
let copyDiagBtn: HTMLButtonElement | null = null;

const relay = createStatusRelay((snapshot) => render(snapshot));

relay.onMessage((message) => {
  if (message.type === "closed-agent-tabs" && closeTabsBtn) {
    const label = message.count > 0 ? t("settingsClosedTabs", String(message.count)) : t("settingsNoAgentTabs");
    flashButtonLabel(closeTabsBtn, label, t("settingsCloseAgentTabs"));
  } else if (message.type === "diagnostics" && copyDiagBtn) {
    const btn = copyDiagBtn;
    void navigator.clipboard.writeText(message.report).then(() => {
      flashButtonLabel(btn, t("settingsCopied"), t("settingsCopyDiagnostics"));
    });
  }
});

window.addEventListener("focus", () => relay.send({ type: "refresh" }));

/** The server's own source archive, when it offers it (docs/adr/doug-0125-source-offer.md); read once per server. */
let source: { server: string; url: string | null } | null = null;

function readSource(server: string) {
  source = { server, url: null };
  void fetch(`${server}/api/app/auth-config`, { credentials: "omit" })
    .then((res) => (res.ok ? (res.json() as Promise<{ sourceDownload?: unknown }>) : null))
    .then((config) => {
      const url = config?.sourceDownload;
      if (source?.server !== server || typeof url !== "string" || !/^https?:\/\//.test(url)) return;
      source = { server, url };
      const snapshot = relay.snapshot();
      if (snapshot) render(snapshot);
    })
    .catch(() => undefined);
}

function sourceLine(server: string | null): HTMLElement[] {
  if (!server) return [];
  if (source?.server !== server) readSource(server);
  if (!source?.url) return [];
  const link = el("a", { href: source.url, target: "_blank", rel: "noreferrer" }, t("settingsSourceCode"));
  return [el("p", { className: "note note--source" }, link)];
}

function hostOf(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function saveSetting(key: string, value: unknown) {
  void chrome.storage.local.set({ [key]: value });
}

function statusHeading(snapshot: WorkerSnapshot): { title: string; subtitle: string; cta?: HTMLElement } {
  if (snapshot.connection === "connected") {
    const sub = snapshot.workingAgent
      ? t("agentWorking", snapshot.workingAgent)
      : snapshot.agentAllowed
        ? t("agentAllowed")
        : hostOf(snapshot.server);
    return {
      title: t("statusConnected"),
      subtitle: sub,
      cta: el(
        "button",
        {
          type: "button",
          className: "btn btn--primary",
          onclick: () => void openSidePanelFromCurrentWindow(),
        },
        t("onboardingOpenPanel"),
      ),
    };
  }
  if (snapshot.connection === "signed-out") {
    return {
      title: t("statusSignedOut"),
      subtitle: hostOf(snapshot.server),
      cta: el(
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
    };
  }
  if (snapshot.connection === "offline") {
    return {
      title: t("statusOffline"),
      subtitle: t("offline", hostOf(snapshot.server)),
      cta: el(
        "button",
        { type: "button", className: "btn btn--secondary", onclick: () => relay.send({ type: "refresh" }) },
        t("retry"),
      ),
    };
  }
  return {
    title: t("statusUnconfigured"),
    subtitle: t("setupLead"),
  };
}

function buildServerSection(snapshot: WorkerSnapshot): HTMLElement {
  const input = el("input", {
    type: "url",
    className: "text-input",
    value: snapshot.server ?? "https://talos.app",
    placeholder: "https://talos.app",
    spellcheck: false,
  });
  const note = el("p", { className: "note" }, serverFeedback);
  note.dataset.tone = serverFeedbackTone;

  const form = el(
    "form",
    {},
    el(
      "div",
      { className: "inline-form" },
      input,
      el("button", { type: "submit", className: "btn btn--secondary" }, t("settingsSaveServer")),
    ),
    note,
  );

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const origin = serverOrigin(input.value);
    if (!origin) {
      serverFeedback = t("setupBadAddress");
      serverFeedbackTone = "warn";
      note.textContent = serverFeedback;
      note.dataset.tone = "warn";
      return;
    }
    void chrome.permissions.request({ origins: [originPattern(origin)] }).then(async (granted) => {
      if (!granted) {
        serverFeedback = t("setupDenied");
        serverFeedbackTone = "warn";
        note.textContent = serverFeedback;
        note.dataset.tone = "warn";
        return;
      }
      serverFeedback = t("settingsServerSaved");
      serverFeedbackTone = "ok";
      await chrome.storage.local.set({ [SERVER_KEY]: origin });
      relay.send({ type: "refresh" });
    });
  });

  return el(
    "div",
    { className: "card-section" },
    el("h2", { className: "section-title" }, t("settingsSectionServer")),
    form,
  );
}

function buildAgentTabsSection(snapshot: WorkerSnapshot): HTMLElement {
  const s = snapshot.settings;

  const windowControl = segmentedControl(
    t("settingsWindowLabel"),
    [
      { value: "current", label: t("settingsWindowCurrent") },
      { value: "separate", label: t("settingsWindowSeparate") },
    ],
    s.agentTabWindow,
    (v) => saveSetting(AGENT_WINDOW_KEY, v),
  );

  const groupingControl = segmentedControl(
    t("settingsGroupingLabel"),
    [
      { value: "shared", label: t("settingsGroupingShared") },
      { value: "agent", label: t("settingsGroupingAgent") },
      { value: "none", label: t("settingsGroupingNone") },
    ],
    s.agentGrouping,
    (v) => saveSetting(AGENT_GROUPING_KEY, v),
  );

  const collapseControl = segmentedControl(
    t("settingsCollapseLabel"),
    [
      { value: "auto", label: t("settingsCollapseAuto") },
      { value: "off", label: t("settingsCollapseOff") },
    ],
    s.agentGroupCollapse,
    (v) => saveSetting(AGENT_GROUP_COLLAPSE_KEY, v),
  );

  const idleControl = segmentedControl(
    t("settingsIdleLabel"),
    [
      { value: 10, label: t("settingsIdle10") },
      { value: 30, label: t("settingsIdle30") },
      { value: 60, label: t("settingsIdle60") },
      { value: 0, label: t("settingsIdleNever") },
    ],
    s.agentIdleCloseMinutes,
    (v) => saveSetting(AGENT_IDLE_CLOSE_KEY, v),
  );

  const muteControl = switchControl(t("settingsMuteLabel"), s.agentMuteTabs === "on", (next) => {
    saveSetting(AGENT_MUTE_TABS_KEY, next ? "on" : "off");
  });

  const rows: HTMLElement[] = [
    settingRow(t("settingsWindowLabel"), t("settingsWindowDesc"), windowControl),
    settingRow(t("settingsGroupingLabel"), t("settingsGroupingDesc"), groupingControl),
  ];
  if (s.agentGrouping !== "none") {
    rows.push(settingRow(t("settingsCollapseLabel"), t("settingsCollapseDesc"), collapseControl));
  }
  rows.push(
    settingRow(t("settingsIdleLabel"), t("settingsIdleDesc"), idleControl),
    settingRow(t("settingsMuteLabel"), t("settingsMuteDesc"), muteControl),
  );

  return el(
    "div",
    { className: "card-section" },
    el("h2", { className: "section-title" }, t("settingsSectionTabs")),
    ...rows,
  );
}

function buildApprovalsSection(snapshot: WorkerSnapshot): HTMLElement {
  const s = snapshot.settings;

  const modeControl = segmentedControl(
    t("settingsApprovalModeLabel"),
    [
      { value: "approve", label: t("modeApprove") },
      { value: "auto", label: t("modeAuto") },
    ],
    s.agentMode,
    (v) => saveSetting(AGENT_MODE_KEY, v),
  );

  const notifyControl = switchControl(t("settingsNotifyLabel"), s.agentNotifyHandoff === "on", (next) => {
    if (!next) {
      saveSetting(AGENT_NOTIFY_HANDOFF_KEY, "off");
      return;
    }
    // Optional permission requested directly in the click gesture so Chrome allows it.
    void chrome.permissions
      .request({ permissions: ["notifications"] })
      .then((granted) => {
        if (granted) saveSetting(AGENT_NOTIFY_HANDOFF_KEY, "on");
      })
      .catch(() => undefined);
  });

  return el(
    "div",
    { className: "card-section" },
    el("h2", { className: "section-title" }, t("settingsSectionApprovals")),
    settingRow(t("settingsApprovalModeLabel"), t("settingsApprovalModeDesc"), modeControl),
    settingRow(t("settingsNotifyLabel"), t("settingsNotifyDesc"), notifyControl),
  );
}

function buildAdvancedSection(snapshot: WorkerSnapshot): HTMLElement {
  const details = el("details", { className: "advanced" });
  details.open = advancedOpen;
  details.addEventListener("toggle", () => {
    advancedOpen = details.open;
  });

  const metaItem = (label: string, value: string) =>
    el(
      "div",
      { className: "meta-item" },
      el("span", { className: "meta-item__label" }, label),
      el("span", { className: "meta-item__val", title: value }, value),
    );

  closeTabsBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn--secondary",
      onclick: () => relay.send({ type: "close-agent-tabs" }),
    },
    t("settingsCloseAgentTabs"),
  );

  copyDiagBtn = el(
    "button",
    {
      type: "button",
      className: "btn btn--secondary",
      onclick: () => relay.send({ type: "copy-diagnostics" }),
    },
    t("settingsCopyDiagnostics"),
  );

  const actions: HTMLElement[] = [closeTabsBtn, copyDiagBtn];
  if (snapshot.agentAllowed || snapshot.attachedTabCount > 0) {
    actions.unshift(
      el(
        "button",
        {
          type: "button",
          className: "btn btn--secondary",
          onclick: () => relay.send({ type: "stop-agents" }),
        },
        t("agentStop"),
      ),
    );
  }

  details.append(
    el("summary", {}, t("settingsSectionAdvanced")),
    el(
      "div",
      { className: "advanced__body" },
      el(
        "div",
        { className: "meta-grid" },
        metaItem(t("settingsMetaVersion"), `v${snapshot.version}`),
        metaItem(t("settingsMetaAgentTabs"), String(snapshot.agentTabCount)),
        metaItem(t("settingsMetaAttached"), String(snapshot.attachedTabCount)),
        metaItem(t("settingsMetaExtId"), snapshot.extensionId),
      ),
      el("div", { className: "action-strip" }, ...actions),
    ),
  );

  return el("div", { className: "card-section" }, details);
}

function render(snapshot: WorkerSnapshot) {
  const status = statusHeading(snapshot);
  const dot = el("span", { className: "status-dot" });
  dot.dataset.state = snapshot.connection;

  const statusActions: HTMLElement[] = [];
  if (status.cta) statusActions.push(status.cta);

  const hero = el(
    "div",
    { className: "card-section" },
    el(
      "div",
      { className: "status-hero" },
      dot,
      el(
        "div",
        { className: "status-meta" },
        el("h1", { className: "status-title" }, status.title),
        el("p", { className: "status-sub" }, status.subtitle),
      ),
      el("div", { className: "status-actions" }, ...statusActions),
    ),
  );

  const card = el(
    "section",
    { className: "card" },
    hero,
    buildServerSection(snapshot),
    buildAgentTabsSection(snapshot),
    buildApprovalsSection(snapshot),
    buildAdvancedSection(snapshot),
  );

  root.replaceChildren(
    brandHeader(t("settingsPage"), { label: t("onboardingPage"), href: "onboarding.html" }),
    card,
    ...sourceLine(snapshot.server),
  );
}
