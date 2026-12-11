import { authConfigQuery, hasWallet, walletUnreached } from "@talos/client/boot";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { WalletRouteView } from "@/pages/WalletPage";

/**
 * Doug Wallet (docs/adr/doug-0135-doug-wallet.md §9): the workspace's credits and what they pay; `?topup=<id>` is a
 * top-up coming back from the checkout, `?add=1` opens it on the packs (the rail's and a low-balance notice's way in). A server with no wallet (`AuthConfig.wallet` null) has no such page, except one
 * that has a wallet to come and hasn't reached it: its page says so.
 */
export const Route = createFileRoute("/org/$orgId/wallet")({
  loader: async ({ context }) => {
    const config = await context.queryClient.ensureQueryData(authConfigQuery(context.api));
    if (!hasWallet(config) && !walletUnreached(config)) throw notFound();
    return null;
  },
  validateSearch: (search: Record<string, unknown>): { topup?: string; add?: 1 } => ({
    ...(typeof search.topup === "string" && /^tp_[a-f0-9]{16}$/.test(search.topup) ? { topup: search.topup } : {}),
    ...(search.add === 1 || search.add === "1" ? { add: 1 as const } : {}),
  }),
  component: Wallet,
});

function Wallet() {
  return (
    <Main>
      <WalletRouteView />
    </Main>
  );
}
