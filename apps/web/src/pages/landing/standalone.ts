import { element } from "./element";
import { bindLanding } from "./interactions";

const page = element(document, ".lp");
const form = element(page, "form");
const path = form.dataset.module || "";
const actions = (): Promise<typeof import("./actions")> => import(path);

const style = document.createElement("link");
style.rel = "stylesheet";
style.href = document.body.dataset.scenes || "";
function showScenes() {
  if (style.isConnected) return;
  style.onload = () => {
    const section = document.getElementById(location.hash.slice(1));
    if (section) section.scrollIntoView();
  };
  document.head.append(style);
}
if (location.hash || innerWidth > 850) showScenes();
else window.addEventListener("scroll", showScenes, { once: true, passive: true });

bindLanding(
  page,
  async (panel, tab) => {
    try {
      const { install } = await actions();
      if (tab.tabIndex === 0) install(panel, tab);
    } catch {
      if (tab.tabIndex === 0 && tab.dataset.target) location.assign(`/download?system=${tab.dataset.way}`);
    }
  },
  (hero, preference) => {
    page.onpointermove = async (event) => {
      if (event.pointerType !== "mouse" || !preference.matches) return;
      page.onpointermove = null;
      try {
        const { watchDoug } = await import(document.body.dataset.gaze || "");
        watchDoug(hero, preference, event);
      } catch {}
    };
  },
  showScenes,
);
const select = element(page, "select");
const url = new URL(location.href);
const switchTo = (code: string) => {
  url.searchParams.set("lang", code);
  location.replace(url.href);
};
select.onchange = () => {
  try {
    localStorage.setItem("agentes.locale", select.value);
    localStorage.setItem("agentes.locale.pending", "1");
  } catch {}
  switchTo(select.value);
};
if (!url.searchParams.has("lang")) {
  try {
    const saved = localStorage.getItem("agentes.locale");
    if (saved && saved !== page.lang && Array.from(select.options).some((option) => option.value === saved))
      switchTo(saved);
  } catch {}
}

if ("__agentesDesktop" in window && location.pathname === "/") location.replace("/login");
let loading: Promise<{ submit(): Promise<void> }> | undefined;
function load() {
  if (!loading) loading = actions().then(({ mount }) => mount(page, form));
  return loading;
}
form.addEventListener(
  "focusin",
  () => {
    load().catch(() => {
      loading = undefined;
    });
  },
  { once: true },
);
form.onsubmit = async (event) => {
  event.preventDefault();
  try {
    await (await load()).submit();
  } catch {
    loading = undefined;
    const alert = element(form, "[role=alert]");
    alert.hidden = false;
    alert.textContent = form.dataset.failed || "";
  }
};
