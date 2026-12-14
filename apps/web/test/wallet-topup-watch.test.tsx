import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { MediaApi, MediaTopup, WalletView } from "@talos/client";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { PackPicker, useTopupReturnHere } from "@/components/wallet/PackPicker";
import { createFakeApi } from "./fake-api";
import { renderPage, screen } from "./render";

afterEach(() => {
  cleanup();
});

const PACKS: WalletView["packs"] = [{ id: "topup_v3_30", brl: 30, credits: 3000 }];

/** The wallet's page as far as a top-up goes: the packs and the line that waits on Mercado Pago. */
function Harness() {
  const { pending } = useTopupReturnHere(undefined, "/org/$orgId/wallet");
  return (
    <>
      <PackPicker packs={PACKS} returnTo="/org/o/wallet" />
      {pending && <p role="status">esperando</p>}
    </>
  );
}

describe("a recarga aberta nesta janela", () => {
  test("a janela que abriu o checkout acompanha a recarga e diz quando o crédito entrou, sem voltar do Mercado Pago", async () => {
    const api = createFakeApi();
    let status: MediaTopup["status"] = "pending";
    let asked = 0;
    const topup = (): MediaTopup => ({
      id: "tp_1",
      pack: "topup_v3_30",
      amountBrl: 30,
      credits: 3000,
      status,
      createdAt: new Date().toISOString(),
      approvedAt: status === "approved" ? new Date().toISOString() : null,
    });
    api.media = {
      topup: async () => ({ topup: topup(), checkoutUrl: "https://mp.test/checkout" }),
      topupStatus: async () => {
        asked++;
        return { topup: topup(), balance: status === "approved" ? 3010 : 10 };
      },
    } as unknown as MediaApi;
    // The checkout's tab: opened at the click, pointed at Mercado Pago once the server answers.
    const tab = { location: { href: "about:blank" }, close() {} };
    const open = window.open;
    window.open = (() => tab) as unknown as typeof window.open;
    try {
      const r = await renderPage(<Harness />, { api, org: true });
      await act(async () => {
        fireEvent.click(screen().getByRole("button", { name: /3\.000/ }));
      });
      await waitFor(() => expect(tab.location.href).toBe("https://mp.test/checkout"));
      // This window now asks for the top-up's status (which is what makes the server look the payment up).
      await waitFor(() => expect(screen().getByRole("status").textContent).toBe("esperando"));
      expect(asked).toBeGreaterThan(0);
      status = "approved";
      // The next ask (every 4 s in the app; the test's DOM keeps no timers for TanStack's interval) says approved.
      await act(async () => {
        await r.services.queryClient.refetchQueries({ type: "active" });
      });
      await waitFor(() => expect(screen().queryByRole("status")).toBeNull());
      await waitFor(() =>
        expect(r.services.toasts.get().map((t) => t.text)).toContain("Pagamento aprovado: +3.000 créditos."),
      );
    } finally {
      window.open = open;
    }
  }, 20_000);
});
