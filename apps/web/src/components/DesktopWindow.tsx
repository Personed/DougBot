import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { desktopPlatform } from "@/lib/desktop-env";

/*
 * The desktop app's window pieces that every page needs (ADR 0036), light enough for the error screen to load before
 * the first paint: the strip that drags a window with no title bar of its own, and Windows' caption buttons
 * (docs/adr/doug-0055-redesign-vidro.md: on Windows the window has no frame and the page draws them).
 */

/** Outside the workspace (sign-in, onboarding): an empty strip on top that drags the window, with Windows' buttons. */
export function DesktopDragStrip() {
  const windows = desktopPlatform() === "windows";
  return (
    <div className="titlebar-strip" data-tauri-drag-region="deep" aria-hidden={windows ? undefined : true}>
      {windows && <WindowButtons />}
    </div>
  );
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * The window's own commands (main.json lets the main window minimize, maximize and close itself, and nothing else of
 * the window): through Tauri's window plugin, for the window the page is in.
 */
function windowCommand(command: "minimize" | "toggle_maximize" | "close") {
  const tauri = (
    window as {
      __TAURI_INTERNALS__?: { invoke?: Invoke; metadata?: { currentWindow?: { label?: string } } };
    }
  ).__TAURI_INTERNALS__;
  if (typeof tauri?.invoke !== "function") return;
  const label = tauri.metadata?.currentWindow?.label ?? "main";
  void tauri.invoke(`plugin:window|${command}`, { label }).catch(() => {});
}

/**
 * Reads the window's real maximized state synced from Electron's main process (`data-maximized` set by `fitPage`),
 * falling back to outer vs. work-area dimensions only for older app builds that do not set the attribute.
 */
export function readMaximized(): boolean {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.getAttribute("data-maximized");
    if (attr === "true") return true;
    if (attr === "false") return false;
  }
  return (
    typeof window !== "undefined" &&
    window.outerWidth >= window.screen.availWidth &&
    window.outerHeight >= window.screen.availHeight
  );
}

/** Whether the window is maximized: the middle button restores it then. */
function useMaximized(): boolean {
  const [maximized, setMaximized] = useState(readMaximized);
  useEffect(() => {
    const sync = () => setMaximized(readMaximized());
    window.addEventListener("agentes:window-maximized", sync);
    window.addEventListener("resize", sync);
    return () => {
      window.removeEventListener("agentes:window-maximized", sync);
      window.removeEventListener("resize", sync);
    };
  }, []);
  return maximized;
}

/**
 * Windows' caption buttons, drawn by the page (the window has no frame there, main-window.ts): minimize, maximize or
 * restore, close; full height, Windows' widths and glyphs, the close one red under the pointer as the system's.
 */
export function WindowButtons() {
  const { t } = useTranslation();
  const maximized = useMaximized();
  const middle = maximized ? t("shell.titleBar.restore") : t("shell.titleBar.maximize");
  return (
    <div className="winbtns">
      <button
        type="button"
        className="winbtns__btn"
        aria-label={t("shell.titleBar.minimize")}
        title={t("shell.titleBar.minimize")}
        onClick={() => windowCommand("minimize")}
      >
        <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
          <path d="M0 5.5h10" />
        </svg>
      </button>
      <button
        type="button"
        className="winbtns__btn"
        aria-label={middle}
        title={middle}
        onClick={() => windowCommand("toggle_maximize")}
      >
        {maximized ? (
          <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
            <path d="M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z" />
          </svg>
        ) : (
          <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
            <path d="M.5.5h9v9h-9z" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="winbtns__btn winbtns__btn--close"
        aria-label={t("shell.titleBar.close")}
        title={t("shell.titleBar.close")}
        onClick={() => windowCommand("close")}
      >
        <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
          <path d="M.5.5l9 9M9.5.5l-9 9" />
        </svg>
      </button>
    </div>
  );
}
