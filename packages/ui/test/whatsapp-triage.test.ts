import { describe, expect, test } from "bun:test";
import { compileBlock, parseBlockSpec, type Value, viewBlock } from "../src/blocks/spec";
import example from "./whatsapp-triage.fixture.json";

const compiled = compileBlock(parseBlockSpec(example, { reserveServerState: true }));
const fictionalDraft = (state: Record<string, Value>) => {
  const view = viewBlock(compiled, state, { locale: "pt-BR", thousand: "mil" });
  expect(view.errors).toEqual([]);
  const drafts = view.parts.filter((part) => part.kind === "channel_draft");
  expect(drafts).toHaveLength(1);
  const draft = drafts[0];
  if (!draft) throw new Error("No draft");
  expect(draft.approveLabel).toBe("Pedir revisão ao TALOS");
  expect(draft.approveSay).toContain("sem ");
  return draft;
};

describe("the fictional WhatsApp triage", () => {
  test("starts with the budget and its default discount", () => {
    expect(fictionalDraft({})).toMatchObject({ to: "Marina", stateKey: "orcamento", editable: false });
    expect(fictionalDraft({}).text).toContain("R$ 950");
  });

  test.each(Array.from({ length: 11 }, (_, n) => [n]))("previews a %i percent discount", (desconto) => {
    const currency = (1000 - desconto * 10).toLocaleString("pt-BR");
    expect(fictionalDraft({ desconto }).text).toContain(`R$ ${currency}`);
  });

  test.each(["14h", "15h30", "17h"])("suggests %s without booking", (horario) => {
    const draft = fictionalDraft({ contato: "Caio", horario });
    expect(draft.to).toBe("Caio");
    expect(draft.text).toContain(`Amanhã às ${horario}`);
    expect(draft.approveSay).toContain("sem agendar");
  });

  test("starts the missing-order draft without a selected tone", () => {
    const draft = fictionalDraft({ contato: "Júlia" });
    expect(draft).toMatchObject({ to: "Júlia", activeTone: null, editable: true });
    expect(draft.text).toContain("Sinto muito");
  });

  test.each([
    [0, "Sinto muito"],
    [1, "Vou conferir o status"],
  ] as const)("applies tone %i", (tone, words) => {
    const draft = fictionalDraft({ contato: "Júlia", entrega: { tone } });
    expect(draft.activeTone).toBe(tone);
    expect(draft.text).toContain(words);
  });

  const text = "Júlia, vou consultar a transportadora.";
  test("returns the edited text with the request for review", () => {
    const draft = fictionalDraft({ contato: "Júlia", entrega: { tone: 1, text } });
    expect(draft.text).toBe(text);
    expect(draft.approveSay).toContain(text);
  });

  test.each([
    ["Marina", "orcamento", "R$ 920"],
    ["Caio", "reuniao", "14h"],
    ["Júlia", "entrega", text],
  ])("keeps edits separate when switching to %s", (contato, stateKey, expected) => {
    const draft = fictionalDraft({ contato, desconto: 8, horario: "14h", entrega: { tone: 1, text } });
    expect(draft).toMatchObject({ to: contato, stateKey });
    expect(draft.text).toContain(expected);
  });
});
