import { type FromStatusPage, STATUS_PORT, type ToStatusPage, type WorkerSnapshot } from "./settings";
import { el } from "./setup";

/**
 * Shared UI primitives and live service-worker port connection for Onboarding & Settings pages.
 */

export interface StatusRelay {
  snapshot(): WorkerSnapshot | null;
  send(message: FromStatusPage): void;
  onMessage(listener: (message: ToStatusPage) => void): () => void;
}

export function createStatusRelay(onSnapshot: (snapshot: WorkerSnapshot) => void): StatusRelay {
  let latest: WorkerSnapshot | null = null;
  let port: chrome.runtime.Port | null = null;
  const listeners = new Set<(message: ToStatusPage) => void>();

  const connect = () => {
    const next = chrome.runtime.connect({ name: STATUS_PORT });
    port = next;
    next.onMessage.addListener((raw) => {
      const message = raw as ToStatusPage;
      if (!message || typeof message !== "object") return;
      if (message.type === "snapshot") {
        latest = message.snapshot;
        onSnapshot(message.snapshot);
      }
      for (const listener of listeners) listener(message);
    });
    next.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === next) setTimeout(connect, 300);
    });
  };
  connect();

  return {
    snapshot: () => latest,
    send: (message) => {
      try {
        port?.postMessage(message);
      } catch {
        // Reconnect loop will pick up on next cycle.
      }
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function brandHeader(pageLabel: string, rightLink?: { label: string; href: string }): HTMLElement {
  const end = rightLink
    ? el(
        "span",
        { className: "brand__end" },
        el("a", { className: "brand__link", href: rightLink.href }, rightLink.label),
      )
    : el("span", { className: "brand__end" });

  return el(
    "header",
    { className: "brand" },
    el("img", { className: "brand__icon", src: "icons/icon-48.png", width: 24, height: 24, alt: "" }),
    el("span", { className: "brand__name" }, "TALOS"),
    el("span", { className: "brand__page" }, pageLabel),
    end,
  );
}

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: string;
}

export function segmentedControl<T extends string | number>(
  ariaLabel: string,
  options: readonly SegmentedOption<T>[],
  current: T,
  onChange: (value: T) => void,
): HTMLElement {
  const group = el("div", { className: "segmented" });
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", ariaLabel);

  for (const opt of options) {
    const btn = el(
      "button",
      {
        type: "button",
        className: "segmented__btn",
        onclick: () => onChange(opt.value),
      },
      opt.label,
    );
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", String(opt.value === current));
    group.append(btn);
  }
  return group;
}

export function switchControl(
  ariaLabel: string,
  checked: boolean,
  onToggle: (next: boolean) => void,
): HTMLButtonElement {
  const btn = el("button", {
    type: "button",
    className: "switch",
    onclick: () => onToggle(!checked),
  });
  btn.setAttribute("role", "switch");
  btn.setAttribute("aria-label", ariaLabel);
  btn.setAttribute("aria-checked", String(checked));
  return btn;
}

export function settingRow(label: string, description: string, control: HTMLElement): HTMLElement {
  return el(
    "div",
    { className: "setting-row" },
    el(
      "div",
      { className: "setting-info" },
      el("span", { className: "setting-label" }, label),
      el("p", { className: "setting-desc" }, description),
    ),
    control,
  );
}

export function flashButtonLabel(button: HTMLButtonElement, doneLabel: string, restoreLabel: string) {
  button.textContent = doneLabel;
  setTimeout(() => {
    button.textContent = restoreLabel;
  }, 1_600);
}

/** The page's own tab (the setup and settings pages are tabs), known before any click. */
let ownTabId: number | undefined;
void chrome.tabs
  .getCurrent()
  .then((tab) => {
    ownTabId = tab?.id;
  })
  .catch(() => undefined);

/**
 * Opens the panel on this page's tab. Chrome opens a panel only while the click still counts as the person's, so
 * nothing is awaited before `open` (a tabs query first made the button do nothing).
 */
export function openSidePanelFromCurrentWindow(): Promise<boolean> {
  const tabId = ownTabId;
  if (tabId === undefined) return Promise.resolve(false);
  void chrome.sidePanel.setOptions({ tabId, path: `panel.html?tab=${tabId}`, enabled: true });
  return chrome.sidePanel.open({ tabId }).then(
    () => true,
    () => false,
  );
}
