import { downloadSearch, systemOfParam } from "../../components/install/system";
import { element } from "./element";
import { bindWaitlist } from "./waitlist";

export function mount(page: HTMLElement, form: HTMLFormElement) {
  const listener = bindWaitlist(form, page.lang, () => {
    listener.dispose();
    form.remove();
    for (const text of page.querySelectorAll<HTMLElement>("[data-done]")) text.textContent = text.dataset.done || "";
    element(page, "#lista h2").focus();
  });
  return listener;
}

export function install(panel: HTMLElement, tab: HTMLButtonElement, arm = tab.dataset.way === "mac") {
  const { target, title, amd64, arm64 } = tab.dataset;
  const system = systemOfParam(tab.dataset.way);
  const desktop = element(panel, ".lp-desktop");
  desktop.hidden = !target;
  element(panel, ".lp-server").hidden = !!target;
  if (!target || !system) return;
  element(desktop, "h3").textContent = title || "";
  const arch = element(desktop, "button");
  arch.textContent = (arm ? arch.dataset.x64 : arch.dataset.arm) || "";
  arch.onclick = () => install(panel, tab, !arm);
  const version = element(desktop, "[data-version]");
  version.textContent = "";
  const search = downloadSearch(system, arm);
  const link = (container: HTMLElement, text: string) => {
    const anchor = document.createElement("a");
    anchor.href = `/download?system=${system}${search.arch ? `&arch=${search.arch}` : ""}`;
    anchor.textContent = text;
    container.textContent = "";
    container.append(anchor);
    return anchor;
  };
  const guide = element(desktop, "[data-guide]");
  link(guide, guide.dataset.guide || "");
  const button = link(element(desktop, "[data-download-link]"), (arm ? arm64 : amd64) || "");
  button.className = "ac-btn ac-btn--primary";
  fetch(`/api/desktop/latest?target=${target}&arch=${arm ? "aarch64" : "x86_64"}`)
    .then((response) => response.ok && response.json())
    .then((release) => {
      if (!release || !button.isConnected) return;
      const url = release.latestUrl || release.url;
      if (typeof url !== "string" || !/^(?:https?:\/\/|\/[^/])/.test(url)) return;
      button.href = url;
      button.download = "";
      version.textContent = release.version;
    })
    .catch(() => {});
}
