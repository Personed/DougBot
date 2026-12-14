import type { ModelUsage } from "./types";

/**
 * The list prices of the models an OpenCode Go key reaches, in nano-USD per token (US$ per million tokens × 1,000).
 * OpenCode's own catalog (models.dev, as cached by OpenCode 1.18.34 on 2026-12-10) reports them in US$ per million
 * tokens; this table is that report, converted once so every cost is an exact integer. A model that isn't here has no
 * known price: the apps show its tokens and no money, never a made-up amount.
 *
 * These are plan models: OpenCode Go is a subscription, so nobody pays this per call. The amount is what the same
 * tokens would cost at the provider's list price, which is what Settings › AI and usage already calls "≈ … at API
 * prices". The free models cost 0, a known price, not an unknown one.
 */
export interface PlanModelPrices {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Prices in nano-USD per token; `cacheWrite` is the provider's, else the input price. */
export const OPENCODE_GO_PRICES: Record<string, PlanModelPrices> = {
  "beam-contributor": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  "beam-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  "cat-jam-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  "claude-haiku-5-5": { input: 100, output: 500, cacheRead: 10, cacheWrite: 125 },
  "crouton-alpha-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  "deepseek-v4-pro": { input: 660, output: 1980, cacheRead: 22, cacheWrite: 660 },
  "deepseek-v4.1-flash": { input: 150, output: 600, cacheRead: 3, cacheWrite: 150 },
  "gemini-4-argon": { input: 4000, output: 20000, cacheRead: 200, cacheWrite: 4000 },
  "gemini-4-argon-contributor": { input: 4000, output: 20000, cacheRead: 200, cacheWrite: 4000 },
  "glm-5.2": { input: 1400, output: 4400, cacheRead: 260, cacheWrite: 1400 },
  "glm-5.3": { input: 1400, output: 4400, cacheRead: 260, cacheWrite: 1400 },
  "glm-5.3-flash": { input: 150, output: 500, cacheRead: 30, cacheWrite: 150 },
  "glm-5.4": { input: 1400, output: 4400, cacheRead: 260, cacheWrite: 1400 },
  "gpt-5.6-luna": { input: 200, output: 1200, cacheRead: 20, cacheWrite: 250 },
  "gpt-6-luna": { input: 100, output: 500, cacheRead: 10, cacheWrite: 125 },
  "grok-4.7": { input: 2000, output: 6000, cacheRead: 500, cacheWrite: 2000 },
  "hungerg-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  hy3: { input: 140, output: 580, cacheRead: 35, cacheWrite: 140 },
  hy4: { input: 834, output: 2501, cacheRead: 42, cacheWrite: 834 },
  "hy4-flash": { input: 70, output: 281, cacheRead: 3, cacheWrite: 70 },
  "hy4-preview": { input: 834, output: 2501, cacheRead: 42, cacheWrite: 834 },
  "iceman-contributor-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  "kimi-k3": { input: 3000, output: 15000, cacheRead: 300, cacheWrite: 3000 },
  "kimi-k3.1-pro": { input: 2000, output: 10000, cacheRead: 200, cacheWrite: 2000 },
  "longcat-2.0": { input: 300, output: 1200, cacheRead: 6, cacheWrite: 300 },
  "longcat-2.5": { input: 300, output: 1200, cacheRead: 6, cacheWrite: 0 },
  "longcat-2.5-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  "longcat-2.5-preview-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  "mimo-v2.5": { input: 140, output: 280, cacheRead: 3, cacheWrite: 140 },
  "mimo-v2.5-pro": { input: 435, output: 870, cacheRead: 4, cacheWrite: 435 },
  "mimo-v2.6-flash": { input: 140, output: 280, cacheRead: 3, cacheWrite: 140 },
  "mimo-v2.6-pro": { input: 435, output: 870, cacheRead: 4, cacheWrite: 435 },
  "minimax-m2.7": { input: 300, output: 1200, cacheRead: 60, cacheWrite: 375 },
  "minimax-m3": { input: 300, output: 1200, cacheRead: 60, cacheWrite: 300 },
  "minimax-m3.1-flash": { input: 150, output: 600, cacheRead: 15, cacheWrite: 150 },
  "minimax-m3.1-flash-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  "minimax-m4": { input: 800, output: 3100, cacheRead: 50, cacheWrite: 800 },
  "muse-ember-1.1-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  "muse-spark-1.2-contributor": { input: 100, output: 200, cacheRead: 2, cacheWrite: 100 },
  "muse-spark-1.3-contributor": { input: 100, output: 200, cacheRead: 2, cacheWrite: 100 },
  "qwen3.7-plus": { input: 400, output: 1600, cacheRead: 40, cacheWrite: 500 },
  "qwen3.8-flash": { input: 150, output: 470, cacheRead: 16, cacheWrite: 200 },
  "qwen3.8-max": { input: 2000, output: 6000, cacheRead: 250, cacheWrite: 2500 },
  "qwen4-max": { input: 1500, output: 4500, cacheRead: 75, cacheWrite: 1875 },
  "space-bunny": { input: 150, output: 600, cacheRead: 30, cacheWrite: 0 },
  "step-5": { input: 1000, output: 2700, cacheRead: 100, cacheWrite: 1000 },
  "step-5-preview": { input: 1000, output: 2700, cacheRead: 100, cacheWrite: 1000 },
  "step-5-preview-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  "subq-savant-1.4-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

/**
 * The prices of `model` when it is an OpenCode Go model (`opencode-go/<id>` or its bare id), else null. A model of
 * another plan (Claude Code, Codex) is priced by `MODEL_CATALOG` instead, before this table is asked.
 */
export function planModelPricesOf(model: string | null | undefined): PlanModelPrices | null {
  if (!model) return null;
  const id = model.startsWith("opencode-go/") ? model.slice("opencode-go/".length) : model;
  return OPENCODE_GO_PRICES[id] ?? null;
}

/** What a plan model's tokens would cost at list prices, in nano-USD; null when the model has no known price. */
export function planModelCostNanoUsd(
  model: string | null | undefined,
  usage: Pick<ModelUsage, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">,
): number | null {
  const prices = planModelPricesOf(model);
  if (!prices) return null;
  return (
    usage.inputTokens * prices.input +
    usage.outputTokens * prices.output +
    usage.cacheReadTokens * prices.cacheRead +
    usage.cacheWriteTokens * prices.cacheWrite
  );
}

/** US$ per million tokens, the way a price is shown ("0.07"), for the tip behind a summary. */
export function planModelPriceText(model: string | null | undefined): { input: number; output: number } | null {
  const prices = planModelPricesOf(model);
  if (!prices) return null;
  return { input: prices.input / 1000, output: prices.output / 1000 };
}
