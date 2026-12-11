import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { authConfigQuery } from "../api/boot-queries";
import type { ApiClient } from "../api/client";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";
import { WALLET_UNREACHED_ASK_MS, walletUnreached } from "./logic";
import type { WalletServiceId, WalletView } from "./types";

/** Doug Wallet (docs/adr/doug-0135-doug-wallet.md §9): the balance, what it pays here and its history. */

export const walletKeys = {
  all: (orgId: string) => ["org", orgId, "wallet"] as const,
  view: (orgId: string) => ["org", orgId, "wallet", "view"] as const,
  history: (orgId: string) => ["org", orgId, "wallet", "history"] as const,
};

const walletOf = (api: ApiClient) => {
  if (!api.wallet) throw new ApiError(404, "wallet.off", "This server has no wallet");
  return api.wallet;
};

export const useWallet = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: walletKeys.view(orgId),
    queryFn: () => walletOf(api).view(orgId),
    enabled,
    retry: false,
  });
};

/**
 * The server's way to the wallet, asked again by itself while the server hasn't reached it: the wallet's page, which
 * turns into the wallet once it has.
 */
export const useWalletReach = () => {
  const api = useApi();
  return useQuery({
    ...authConfigQuery(api),
    refetchOnMount: "always",
    refetchInterval: (q) => (walletUnreached(q.state.data) ? WALLET_UNREACHED_ASK_MS : false),
  });
};

/** Switches a service; the answer is the view again, so the page shows it at once. */
export const useSetWalletService = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ service, on }: { service: WalletServiceId; on: boolean }): Promise<WalletView> =>
      walletOf(api).setService(orgId, service, on),
    onSuccess: (view) => qc.setQueryData(walletKeys.view(orgId), view),
    onSettled: () => qc.invalidateQueries({ queryKey: walletKeys.view(orgId) }),
  });
};

export const useWalletHistory = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: walletKeys.history(orgId),
    queryFn: () => walletOf(api).history(orgId),
    enabled,
    retry: false,
  });
};
