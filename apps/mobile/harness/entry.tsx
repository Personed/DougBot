/**
 * The screen harness's start (harness/README.md): expo-router's own `renderRootComponent`, after Skia's CanvasKit is
 * loaded. Skia's web build needs CanvasKit before any module that draws with it is evaluated, and the app's routes
 * are evaluated only when the root renders, so loading it first is enough. Then the phone's own chrome over the page
 * (the status bar and the home bar the mockups draw), so a screenshot compares with its mockup frame for frame. Only
 * with `TALOS_HARNESS=1` on the web (metro.config.js); a build never reaches this file.
 */
import { LoadSkiaWeb } from "@shopify/react-native-skia/lib/module/web";
// Resolved to expo-router's own file: the alias skips what is imported from harness/.
import { renderRootComponent as render } from "expo-router/build/renderRootComponent";
import { HARNESS_INSETS } from "./web/safe-area";

const SIGNAL =
  '<svg viewBox="0 0 24 24" width="17" height="17"><path d="M2 18h3v3H2zM8 14h3v7H8zM14 10h3v11h-3zM20 6h3v15h-3z" fill="currentColor"/></svg>';
const BATTERY =
  '<svg viewBox="0 0 26 14" width="26" height="14" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="1" y="1" width="21" height="12" rx="3"/><rect x="3" y="3" width="15" height="8" rx="1.5" fill="currentColor" stroke="none"/></svg>';

/** The status bar and the home bar, as the mockups draw them (`.sb`, `.home`), over everything and never in the way. */
function phoneChrome() {
  const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const ink = dark ? "#f2f3ef" : "#0d0e0c";
  const bar = document.createElement("div");
  bar.setAttribute(
    "style",
    `position:fixed;left:0;right:0;top:0;height:${HARNESS_INSETS.top}px;display:flex;align-items:flex-end;justify-content:space-between;padding:0 30px 8px;box-sizing:border-box;font:600 14.5px/1.45 Inter,sans-serif;color:${ink};z-index:2147483646;pointer-events:none`,
  );
  bar.innerHTML = `<span>9:41</span><span style="display:flex;gap:6px;align-items:center">${SIGNAL}${BATTERY}</span>`;
  const home = document.createElement("div");
  home.setAttribute(
    "style",
    `position:fixed;bottom:8px;left:50%;transform:translateX(-50%);width:134px;height:5px;border-radius:3px;background:${ink};z-index:2147483646;pointer-events:none`,
  );
  document.body.append(bar, home);
  // Expo's error toasts would cover the screen being looked at; the console keeps every message.
  const quiet = document.createElement("style");
  quiet.textContent = "#error-toast{display:none!important}";
  document.head.append(quiet);
}

export function renderRootComponent(component: Parameters<typeof render>[0]) {
  if (new URLSearchParams(location.search).get("chrome") !== "0") phoneChrome();
  void LoadSkiaWeb({ locateFile: () => "/canvaskit.wasm" }).then(() => render(component));
}
