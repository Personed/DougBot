/** The wallet's page exists on this server: it said how it reaches the wallet (`AuthConfig.wallet`). */
export const hasWallet = (config: { wallet?: "direct" | "relay" | null } | null | undefined) =>
  config?.wallet === "direct" || config?.wallet === "relay";

/**
 * This server has a wallet to come and hasn't reached it yet (`AuthConfig.walletUnreached`): its page says that, and
 * nothing else changes (nothing offers credits there).
 */
export const walletUnreached = (
  config: { wallet?: "direct" | "relay" | null; walletUnreached?: boolean } | null | undefined,
) => !hasWallet(config) && config?.walletUnreached === true;
