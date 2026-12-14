import { type BillingFrom, useApi, useAuthConfig } from "@talos/client";
import { Button, type ButtonProps } from "@talos/ui";
import { useMutation } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { openPixCheckout } from "@/components/PixCheckout";
import { navigateAway } from "@/lib/navigate";
import { useToast } from "@/lib/toast";

/**
 * Opens the workspace's billing path: first-party Pix in a modal here (ADR 9015), or a minted external billing link
 * in the address bar (ADR 0079). The external link opens once and lasts minutes; its service sends the person back
 * to the page they opened it from.
 */
export function useOpenBilling(orgId: string, from: BillingFrom, plan?: string) {
  const { t } = useTranslation();
  const api = useApi();
  const toast = useToast();
  const provider = useAuthConfig().data?.billingProvider;
  const here = useRouterState({ select: (s) => s.location.pathname });
  return useMutation({
    mutationFn: async () => {
      if (provider === "mercadopago") {
        openPixCheckout(orgId, plan);
        return null;
      }
      const { url } = await api.orgs.billingLink(orgId, from, here, plan);
      navigateAway(url);
      return null;
    },
    onError: () => toast.show(t("billing.failed"), "error"),
    meta: { silent: true },
  });
}

/**
 * Opens the workspace's plan and billing, signed in, minted on the click; with an external service `plan` goes
 * straight to that plan's checkout, and with first-party Pix it preselects that plan in the modal.
 */
export function BillingLinkButton({
  orgId,
  from,
  plan,
  children,
  ...button
}: { orgId: string; from: BillingFrom; plan?: string } & Omit<ButtonProps, "onClick" | "loading">) {
  const open = useOpenBilling(orgId, from, plan);
  return (
    <Button {...button} loading={open.isPending} onClick={() => open.mutate()}>
      {children}
    </Button>
  );
}
