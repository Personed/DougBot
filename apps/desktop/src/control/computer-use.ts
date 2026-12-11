/**
 * Agents using this computer's screen or a browser, on the menu bar's popover (the Mac's parity with the tray of
 * Windows and Linux, `electron/main/computer-use.ts`): a runner on protocol `COMPUTER_USE_STOP_PROTOCOL` or later
 * lists them (`computerUse.list`) and lets go of one (`computerUse.stop`) while every other agent and its own
 * turn go on. An older runner is never asked: its rows stay as they were (the person's apps with `apps.stop`,
 * the browser with its own Parar) and the general pause still stops everyone.
 */
import { COMPUTER_USE_STOP_PROTOCOL, type ComputerUseAgent } from "@talos/adapters/machine-protocol";
import type { ControlAppUse, ControlBrowser } from "@talos/adapters/runner-control";
import type { Home } from "./store";

/** How often the open popover looks again (the runner says nothing when an agent stops using the screen). */
export const COMPUTER_USE_POLL_MS = 15_000;

/** Whether this home's runner lists and stops agents one by one. */
export const speaksComputerUse = (home: Pick<Home, "hello" | "status">): boolean =>
  home.status?.paired === true && (home.hello?.protocol ?? 0) >= COMPUTER_USE_STOP_PROTOCOL;

/** What the popover shows for one home: the computer-use rows, and the app uses and browsers left as they were. */
export interface ComputerUseView {
  agents: ComputerUseAgent[];
  uses: ControlAppUse[];
  browsers: ControlBrowser[];
}

/**
 * One row per agent the runner lists, except an agent only in its browser that already has a browser row (that
 * row has Ver and its own Parar). An agent with a row here drops its person's-apps row: this Stop covers them.
 */
export function computerUseView(
  listed: readonly ComputerUseAgent[] | undefined,
  uses: readonly ControlAppUse[],
  browsers: readonly ControlBrowser[],
): ComputerUseView {
  if (!listed) return { agents: [], uses: [...uses], browsers: [...browsers] };
  const inBrowser = new Set(browsers.map((b) => b.agentId));
  const agents = listed.filter((a) => !(inBrowser.has(a.agentId) && a.using.every((u) => u === "browser")));
  const shown = new Set(agents.map((a) => a.agentId));
  return { agents, uses: uses.filter((u) => !shown.has(u.agentId)), browsers: [...browsers] };
}

/** The same lists, compared by what a row shows (so a poll that found nothing new renders nothing). */
export function sameComputerUse(a: readonly ComputerUseAgent[], b: readonly ComputerUseAgent[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i];
    return !!y && x.agentId === y.agentId && x.agentName === y.agentName && x.using.join() === y.using.join();
  });
}
