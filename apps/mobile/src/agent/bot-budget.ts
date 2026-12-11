/**
 * Phone live-avatar budget (docs/adr/doug-0083-bot-alive.md addendum for mobile).
 *
 * Uses the same priority ranking controller as the web (`@talos/ui/motion/bot-budget`):
 *  - Visible faces on the focused screen take glass (`vidro`, full Skia gradients + live eyes + body motion) up to
 *    `MOBILE_GLASS_ALIVE`;
 *  - The next visible faces take flat (`chapado`, lightweight flat Skia + live eyes + body motion) up to
 *    `MOBILE_ALIVE_MAX`;
 *  - Any excess, off-screen faces, blurred screens (`LivePause`), tiny inline receipts, or Reduce Motion stay still
 *    (`parado`, cached kit SVG — zero Skia canvas, zero frame cost).
 *
 * Working agents (thinking, working, asking, celebrating) always get priority over resting faces, followed by larger
 * faces (profile, headers, conversation rows), so long scrolling lists (200+ rows) keep a steady 60 fps.
 */
import { type BotBudgetHandle, type BotTier, botBudgetPriority, createBotBudget } from "@talos/ui/brand/bot-budget";

export type { BotBudgetHandle, BotTier };
export { botBudgetPriority };

/** Maximum simultaneous live glass Skia faces on the phone. */
export const MOBILE_GLASS_ALIVE = 10;
/** Maximum simultaneous live Skia faces (glass + flat) on the phone; past this, faces render as static kit SVGs. */
export const MOBILE_ALIVE_MAX = 20;

const mobileBudget = createBotBudget(() => ({
  glassLimit: MOBILE_GLASS_ALIVE,
  aliveLimit: MOBILE_ALIVE_MAX,
}));

export function joinMobileBotBudget(
  key: unknown,
  opts: { priority: number; visible: boolean; onTier: (tier: BotTier) => void },
): BotBudgetHandle {
  return mobileBudget.join(key, opts);
}

/** Forces immediate budget assignment (used by tests and benchmarks). */
export function assignMobileBotBudget(): void {
  mobileBudget.assign();
}

/** Current mobile budget counts: `{ vidro, chapado, parado, offscreen }`. */
export function mobileBotBudgetCounts(): Record<BotTier, number> & { offscreen: number } {
  return mobileBudget.counts();
}

/** Resets all entries (tests). */
export function resetMobileBotBudget(): void {
  mobileBudget.reset();
}
