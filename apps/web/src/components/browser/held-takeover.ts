import type { BrowserHandoff, BrowserStep, ScreenKind } from "@talos/client";
import { HELD_STALE_MS, isHeldTakeover, useAgentBrowserHandoff } from "@talos/client";
import type { TFunction } from "i18next";
import { useOrg } from "@/components/org-context";
import { useStreams } from "@/realtime/context";

const BROWSER_STEPS = [
  "browser_do",
  "browser_open",
  "browser_back",
  "browser_tabs",
  "browser_read",
  "browser_click",
  "browser_fill",
  "browser_select",
  "browser_check",
  "browser_press",
  "browser_scroll",
  "browser_upload",
  "browser_type_secret",
  "browser_make_password",
  "browser_wait",
  "browser_screenshot",
  "take_screenshot",
  "browser_ask_person",
  "browser_close",
] as const;
const isStepTool = (tool: string): tool is (typeof BROWSER_STEPS)[number] =>
  (BROWSER_STEPS as readonly string[]).includes(tool);

/** The desktop's steps on its trail (`meta.desktop.steps`) with words of their own. */
const DESKTOP_STEPS = [
  "desktop_open_file",
  "desktop_read",
  "desktop_click",
  "desktop_double_click",
  "desktop_right_click",
  "desktop_focus",
  "desktop_fill",
  "desktop_type",
  "desktop_select",
  "desktop_check",
  "desktop_press",
  "desktop_scroll",
  "desktop_drag",
  "desktop_wait",
  "desktop_screenshot",
  "desktop_ask_person",
] as const;
const isDesktopStep = (tool: string): tool is (typeof DESKTOP_STEPS)[number] =>
  (DESKTOP_STEPS as readonly string[]).includes(tool);

/** One line of the log, in the person's words ("Abriu loja.exemplo", "Preencheu um campo"); the desktop's too. */
export function stepText(t: TFunction, s: BrowserStep, screen: ScreenKind = "browser"): string {
  if (screen === "desktop") {
    if (s.tool === "desktop_open")
      return s.detail
        ? t("desktop.watch.step.desktop_open", { detail: s.detail })
        : t("desktop.watch.step.desktop_open_plain");
    return isDesktopStep(s.tool) ? t(`desktop.watch.step.${s.tool}`) : t("desktop.watch.step.other");
  }
  if (s.tool === "browser_open")
    return s.detail
      ? t("browser.watch.step.browser_open", { detail: s.detail })
      : t("browser.watch.step.browser_open_plain");
  return isStepTool(s.tool) ? t(`browser.watch.step.${s.tool}`) : t("browser.watch.step.other");
}

/** The agent's open take over bound to this run, while the run has no live block here (`HeldBrowserCard`). */
export function useHeldTakeover(agentId: string, runId: string, enabled = true): BrowserHandoff | null {
  const { org } = useOrg();
  const open = useAgentBrowserHandoff(org.id, agentId, enabled, HELD_STALE_MS);
  const liveHere = useStreams((s) => Boolean(s.runs[runId]));
  return !liveHere && open.data && isHeldTakeover(open.data, runId) ? open.data : null;
}
