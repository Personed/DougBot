import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { PhoneCall, PhoneCallerIdProfile, PhoneCallReadiness, PhoneLine } from "@talos/client";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { PhoneCallDialog } from "@/components/ConversationPill";
import { PhoneCallCardView } from "@/components/PhoneCallCard";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, renderPage, screen, settle } from "./render";

afterEach(() => cleanup());

const HOUSE_LINE: PhoneLine = {
  state: "ok",
  source: "house",
  hasHouseLine: true,
  capabilities: ["live", "end", "takeover_relay", "recording", "caller_id"],
  fromNumber: "+15555550100",
  mine: null,
  editable: true,
  engine: "qwen",
  engines: ["gpt-live", "qwen"],
  canChoose: true,
  credits: { perMinute: 100, balance: 1200 },
};

function apiWithPhone(options: {
  line?: PhoneLine;
  callerId?: PhoneCallerIdProfile;
  call?: PhoneCall;
  readiness?: PhoneCallReadiness;
}) {
  const state = seedState();
  const base = createFakeApi(state);
  let cidProfile: PhoneCallerIdProfile = options.callerId ?? {
    number: null,
    verified: false,
    useAsCallerId: true,
    pending: null,
  };
  let callState: PhoneCall = options.call ?? {
    id: "00000000-0000-4000-8000-000000000901",
    to: "+14155550199",
    fromNumber: "+14155550101",
    name: "Sam",
    status: "live",
    seconds: null,
    lines: [
      { who: "person", text: "Oi, aqui é o Sam." },
      { who: "agent", text: "Olá Sam! Posso confirmar para sexta?" },
    ],
    createdAt: "2026-12-04T21:00:00.000Z",
    answeredAt: "2026-12-04T21:00:05.000Z",
    takenOverBy: null,
    takenOverAt: null,
    hasRecording: false,
    canEnd: true,
    canTakeOver: true,
    endedAt: null,
  };

  return {
    ...base,
    liveVoice: {
      ...base.liveVoice,
      phoneLine: async () => options.line ?? HOUSE_LINE,
    },
    phoneCalls: {
      ready: async () =>
        options.readiness ?? {
          state: "ready",
          canSetUp: true,
          source: "house",
          fromNumber: "+15555550100",
          myNumber: "+14155550101",
          myNumberVerified: true,
          useMyNumber: true,
          canVerifyNumber: true,
          canTakeOver: true,
          canEndCall: true,
        },
      request: async () => ({ call: callState, channelId: ENG_ID, messageId: "m-call-1" }),
      get: async () => callState,
      end: async () => {
        callState = { ...callState, status: "wrapping_up" };
        return callState;
      },
      takeOver: async () => {
        callState = { ...callState, status: "taken_over", takenOverBy: "u-walter" };
        return {
          transport: "phone" as const,
          to: "+14155550101",
          call: callState,
        };
      },
      recordingUrl: (orgId: string, callId: string) =>
        `/api/app/organizations/${orgId}/phone-calls/${callId}/recording`,
      callerId: async () => cidProfile,
      verifyCallerId: async (_orgId: string, number: string) => {
        const expiresAt = "2026-12-04T22:00:00.000Z";
        cidProfile = {
          number,
          verified: false,
          useAsCallerId: true,
          pending: { number, code: "482910", expiresAt },
        };
        return { number, code: "482910", expiresAt };
      },
      setUseCallerId: async (enabled: boolean) => {
        cidProfile = { ...cidProfile, useAsCallerId: enabled };
        return { useAsCallerId: enabled };
      },
      myNumber: async () => ({ number: cidProfile.number }),
      saveMyNumber: async (number: string | null) => ({ number }),
    },
  };
}

describe("native phone calls UI (docs/adr/doug-0035-phone-calls.md)", () => {
  test("PhoneLineCard shows built-in house line and 1-step Verified Caller ID flow", async () => {
    const api = apiWithPhone({});
    await renderApp(`/org/${ORG_ID}/settings/voice`, { api });
    await settle(6);

    const region = screen().getByRole("region", { name: "Ligações por telefone" });
    expect(region.textContent).toContain("Pronto para ligar com a linha integrada do TALOS.");
    expect(region.textContent).toContain("Ligar com o seu número");

    const numInput = within(region).getByLabelText("Seu número") as HTMLInputElement;
    await act(async () => fireEvent.change(numInput, { target: { value: "+1 415 555-0101" } }));
    await act(async () => fireEvent.click(within(region).getByRole("button", { name: "Ligar com o código" })));
    await settle(6);

    await waitFor(() => expect(region.textContent).toContain("482 910"));
    expect(within(region).getByRole("button", { name: "Enviar outro código" })).toBeTruthy();

    cleanup();
    const verifiedApi = apiWithPhone({
      callerId: {
        number: "+5511999990101",
        verified: true,
        useAsCallerId: true,
        pending: null,
      },
    });
    await renderApp(`/org/${ORG_ID}/settings/voice`, { api: verifiedApi });
    await settle(6);

    const verifiedRegion = screen().getByRole("region", { name: "Ligações por telefone" });
    expect(verifiedRegion.textContent).toContain("Verificado");
    expect(verifiedRegion.textContent).toContain(
      "Ligações para números do Brasil (+55) saem pelo número do Doug porque as operadoras bloqueiam número externo.",
    );
    const toggle = within(verifiedRegion).getByRole("switch", { name: "Mostrar meu número nas ligações" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  test("PhoneCallCardView renders live streaming bubbles, controls, and ended recording player", async () => {
    const liveApi = apiWithPhone({});
    await renderPage(
      <PhoneCallCardView
        card={{
          kind: "phone_call",
          call: { id: "00000000-0000-4000-8000-000000000901", target: "other", to: "+14155550199", name: "Sam" },
        }}
      />,
      { api: liveApi, org: true },
    );
    await settle(6);

    await waitFor(() => expect(document.body.textContent).toContain("Ao vivo ·"));
    expect(document.body.textContent).toContain("De +14155550101");
    expect(document.body.textContent).toContain("Oi, aqui é o Sam.");
    expect(document.body.textContent).toContain("Olá Sam! Posso confirmar para sexta?");
    expect(screen().getByRole("button", { name: "Assumir" })).toBeTruthy();
    expect(screen().getByRole("button", { name: "Encerrar" })).toBeTruthy();

    cleanup();
    const endedApi = apiWithPhone({
      call: {
        id: "00000000-0000-4000-8000-000000000902",
        to: "+14155550199",
        fromNumber: "+14155550101",
        name: "Sam",
        status: "ended",
        seconds: 120,
        lines: [
          { who: "agent", text: "Olá Sam!" },
          { who: "person", text: "Oi Doug!" },
        ],
        createdAt: "2026-12-04T21:00:00.000Z",
        answeredAt: "2026-12-04T21:00:05.000Z",
        takenOverBy: null,
        takenOverAt: null,
        hasRecording: true,
        canEnd: false,
        canTakeOver: false,
        endedAt: "2026-12-04T21:02:05.000Z",
      },
    });
    await renderPage(
      <PhoneCallCardView
        card={{
          kind: "phone_call",
          call: { id: "00000000-0000-4000-8000-000000000902", target: "other", to: "+14155550199", name: "Sam" },
        }}
      />,
      { api: endedApi, org: true },
    );
    await settle(6);

    await waitFor(() => expect(document.body.textContent).toContain("Terminou · 2 min"));
    const audio = document.querySelector("audio");
    expect(audio?.getAttribute("src")).toContain("/phone-calls/00000000-0000-4000-8000-000000000902/recording");
    const speedBtn = screen().getByRole("button", { name: "1x" });
    await act(async () => fireEvent.click(speedBtn));
    expect(speedBtn.textContent).toBe("1.5x");
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Ver a conversa" })));
    expect(document.body.textContent).toContain("Oi Doug!");
  });

  test("PhoneCallDialog switches caller-ID hint between US and Brazil (+55)", async () => {
    const api = apiWithPhone({});
    await renderPage(<PhoneCallDialog target="other" channelId={ENG_ID} onClose={() => {}} />, { api, org: true });
    await settle(6);

    const numberInput = screen().getByLabelText("Número") as HTMLInputElement;
    await act(async () => fireEvent.change(numberInput, { target: { value: "+1 415 555-0199" } }));
    expect(document.body.textContent).toContain("Esta ligação vai mostrar o seu número (+14155550101).");

    await act(async () => fireEvent.change(numberInput, { target: { value: "+55 11 99999-8888" } }));
    expect(document.body.textContent).toContain(
      "Ligações para o Brasil (+55) saem de +15555550100 porque as operadoras bloqueiam número externo.",
    );
  });
});
