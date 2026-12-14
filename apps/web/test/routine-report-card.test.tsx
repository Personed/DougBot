import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Message } from "@talos/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** A routine's report in parts (`meta.routineReport`): a card with what it is about, why it came and its three parts. */

afterEach(() => cleanup());

const REPORT = {
  checked: ["Gmail desde 26/11: nada do Studio"],
  missing: ["Comprovante de protocolo", "Passaportes completos"],
  next: ["Te mando as 3 pendências na DM"],
  blocked: "Não consigo abrir o checklist privado.",
};

const agentMessage = (id: string, meta: Record<string, unknown>, body: string): Message =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    meta,
    createdAt: new Date(Date.now() - 60_000).toISOString(),
  }) as Message;

async function open(messages: (routineId: string) => Message[]) {
  const state = seedState();
  const api = createFakeApi(state);
  const routine = await api.routines.create(ORG_ID, {
    name: "Documentos do mês",
    agentId: ADA_ID,
    prompt: "Cobre os documentos.",
    target: { type: "channel", channelId: ENG_ID },
    trigger: { type: "schedule", phrase: "toda segunda às 9h" },
  } as never);
  // Its creator: me (the fake leaves it out).
  const list = api.routines.list.bind(api.routines);
  api.routines.list = async (...args: Parameters<typeof list>) =>
    (await list(...args)).map((r) => ({ ...r, createdByUserId: state.me?.user.id ?? null }));
  state.messages = messages(routine.id);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  return routine;
}

const card = () => document.querySelector(".rrc") as HTMLElement;

describe("a routine's report in parts", () => {
  test("its message shows a card: the routine's mark and name, its parts, what blocks it, the full text on demand", async () => {
    await open((id) => [
      agentMessage(
        "m1",
        { routine: { id, name: "Documentos do mês", runId: "rr1" }, routineReport: REPORT },
        "Relatório completo de hoje.",
      ),
    ]);
    expect(card()).toBeTruthy();
    expect(card().querySelector(".rrc__title b")?.textContent).toBe("Documentos do mês");
    expect(card().querySelector(".rrc__mark")).toBeTruthy();
    // Why it came: who set it up (me here), and when it runs.
    expect(card().querySelector(".rrc__why")?.textContent).toMatch(/^Você criou em /);
    expect(card().querySelector(".rrc__when")?.textContent).toBeTruthy();
    expect([...card().querySelectorAll(".rrc__part dt")].map((d) => d.textContent)).toEqual([
      "Conferido",
      "Falta",
      "Próximo",
    ]);
    expect([...card().querySelectorAll('[data-part="missing"] li')].map((li) => li.textContent)).toEqual(
      REPORT.missing,
    );
    expect(card().querySelector(".rrc__blocked")?.textContent).toContain("checklist privado");
    // Its words and the old tag stay out until asked for.
    expect(document.querySelector(".msg-reminder--link")).toBeNull();
    expect(screen().queryByText("Relatório completo de hoje.")).toBeNull();
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /Ver relatório completo/ })));
    expect(screen().getByText("Relatório completo de hoje.")).toBeTruthy();
    expect(screen().getByText("Ver rotina")).toBeTruthy();
  });

  test("its numbers first: one tile each, what it counts, its value and a note coloured by good or bad news", async () => {
    const metrics = [
      { label: "Vendas", value: "0", note: "▼ 1 vs ontem", tone: "bad" },
      { label: "Gasto depois do imposto", value: "R$ 12.391,09", note: "R$ 402,11 no mês inteiro" },
      { label: "Retorno", value: "1,10×", note: "por real investido" },
      { label: "CTR", value: "3,74%", note: "▲ 0,4 pp", tone: "good" },
    ];
    await open((id) => [
      agentMessage(
        "m1",
        {
          routine: { id, name: "Documentos do mês", runId: "rr1" },
          routineReport: { ...REPORT, metrics, headline: "Sem venda hoje: 2 cartões recusados e 2 Pix expirados." },
        },
        "Relatório completo de hoje.",
      ),
    ]);
    const tiles = [...card().querySelectorAll(".rrc__metric")];
    expect(tiles.map((t) => t.querySelector("dt")?.textContent)).toEqual(metrics.map((m) => m.label));
    expect(tiles.map((t) => t.querySelector(".rrc__value")?.textContent)).toEqual(metrics.map((m) => m.value));
    expect(tiles.map((t) => t.getAttribute("data-tone"))).toEqual(["bad", null, null, "good"]);
    // The scoreboard before the headline and the lists.
    const order = [...card().children].map((el) => el.className);
    expect(order.indexOf("rrc__board")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("rrc__board")).toBeLessThan(order.indexOf("rrc__headline"));
    expect(order.indexOf("rrc__headline")).toBeLessThan(order.indexOf("rrc__parts"));
  });

  test("nothing new: one line with its headline, no parts", async () => {
    await open((id) => [
      agentMessage(
        "m2",
        {
          routine: { id, name: "Documentos do mês", runId: "rr2" },
          routineReport: { checked: [], missing: [], next: [], nothingNew: true, headline: "Nada novo desde ontem." },
        },
        "Conferi tudo de novo.",
      ),
    ]);
    expect(card().classList.contains("rrc--quiet")).toBe(true);
    expect(card().querySelector(".rrc__headline")?.textContent).toBe("Nada novo desde ontem.");
    expect(card().querySelector(".rrc__parts")).toBeNull();
    expect(card().querySelector(".rrc__link")?.textContent).toContain("Ver rotina");
  });

  test("reports expand independently, with long values and no controls for an unavailable routine", async () => {
    const long = "Conciliação".repeat(16);
    await open((id) =>
      [id, "unavailable"].map((routineId, index) =>
        agentMessage(
          `delivery-${index}`,
          {
            routine: { id: routineId, name: long, runId: `run-${index}` },
            routineReport: {
              ...REPORT,
              metrics: [{ label: long, value: "R$ 128.329.987.104,68", note: long }],
              blocked: long,
            },
          },
          `Texto da entrega ${index}`,
        ),
      ),
    );
    const cards = [...document.querySelectorAll(".rrc")];
    expect(cards).toHaveLength(2);
    expect(cards[1]?.querySelector(".rrc__acts .ac-btn, .rrc__link")).toBeNull();
    const [first, second] = screen().getAllByRole("button", { name: /Ver relatório completo/ });
    if (!first || !second) throw Error("Missing report control");
    await act(async () => fireEvent.click(first));
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(second.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(first.getAttribute("aria-controls") ?? "")?.textContent).toContain(
      "Texto da entrega 0",
    );
    await act(async () => fireEvent.click(second));
    expect(second.getAttribute("aria-controls")).not.toBe(first.getAttribute("aria-controls"));
    await act(async () => fireEvent.click(first));
    expect(screen().queryByText("Texto da entrega 0")).toBeNull();
    expect(screen().getByText("Texto da entrega 1")).toBeTruthy();
  });

  test("a report that woke the agent shows the same card in place of the notice's line", async () => {
    await open((id) => [
      agentMessage(
        "m3",
        {
          notice: {
            kind: "routine_handoff",
            text: "Faltam documentos.",
            from: "Routine «Documentos do mês»",
            refs: { routineId: id, routineName: "Documentos do mês", routineRunId: "rr3" },
          },
          routineReport: REPORT,
        },
        "Faltam documentos.",
      ),
    ]);
    expect(card()).toBeTruthy();
    expect(screen().queryByText(/entregou um relatório/)).toBeNull();
  });

  test("an older report without parts keeps its tag and its words", async () => {
    await open((id) => [
      agentMessage("m4", { routine: { id, name: "Documentos do mês", runId: "rr4" } }, "Relatório antigo."),
    ]);
    expect(card()).toBeNull();
    expect(screen().getByText("Relatório antigo.")).toBeTruthy();
  });
});
