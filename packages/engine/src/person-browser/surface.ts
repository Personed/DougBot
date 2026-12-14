import { observeSnapshot, type ScreenActOutcome, type ScreenObservation, type ScreenSurface } from "../screen";
import type { TabLook, TabReply } from "./link";

/**
 * The person's tab as a screen (docs/adr/doug-0079-person-browser.md): each action of a plan is one call to their
 * TALOS panel, which acts in the tab with Chrome's debugger, waits for the page to settle and reads it again in the
 * same round trip, as a desktop's `desktop.act` does. The page is read by the panel in the screen layer's form, so
 * targets in words, checks and reports work as on the agent's own browser.
 */

export interface PersonTabLink {
  look(): Promise<Extract<TabReply, { ok: true }>>;
  act(action: Parameters<ScreenSurface["perform"]>[0], settle: boolean): Promise<Extract<TabReply, { ok: true }>>;
  capture(): Promise<Extract<TabReply, { ok: true }>>;
}

export const observationOfTab = (look: TabLook): ScreenObservation =>
  observeSnapshot({ text: look.snapshot, url: look.url, title: look.title });

/** What the person's browser never does for an agent, and why (the agent reads it as the step's failure). */
function refusal(action: Parameters<ScreenSurface["perform"]>[0]): string | null {
  switch (action.kind) {
    case "type_secret":
      return "passwords aren't typed in the person's browser: they sign in themselves (they're usually signed in already)";
    case "launch":
    case "open_file":
      return "the person's browser opens web pages only";
    case "drag":
      return "dragging isn't done in the person's browser yet: do it another way or ask them";
    default:
      return null;
  }
}

export function personTabSurface(options: {
  link: PersonTabLink;
  onLook?: (o: ScreenObservation) => void;
}): ScreenSurface {
  const { link } = options;
  const seen = (o: ScreenObservation) => {
    options.onLook?.(o);
    return o;
  };
  return {
    async observe() {
      const r = await link.look();
      if (!r.look) throw new Error("the person's browser didn't return the page");
      return seen(observationOfTab(r.look));
    },
    async perform(action, { settle }): Promise<ScreenActOutcome> {
      const refused = refusal(action);
      if (refused) return { ok: false, error: refused };
      try {
        const r = await link.act(action, settle);
        return { ok: true, observation: r.look ? seen(observationOfTab(r.look)) : null };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    async capture() {
      try {
        const r = await link.capture();
        if (!r.image) return null;
        const { data, width, height } = r.image;
        return { data, width, height, viewport: { width, height } };
      } catch {
        return null;
      }
    },
  };
}
