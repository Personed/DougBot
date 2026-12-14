import { describe, expect, test } from "bun:test";
import { serverBody } from "@talos/client/lib/message-body";
import { proofLine, proofOf } from "@talos/client/lib/proof";
import { resources } from "@talos/i18n";
import { LOCALE_CODES } from "@talos/i18n/locale";
import { compileBlock, parseBlockSpec, viewBlock } from "@talos/ui/blocks/spec";
import i18next from "i18next";
import { FEATURES } from "../../src/features/i18n/locales";
import { withMobileKeys } from "../../src/i18n/merge";

/**
 * What the phone's next build gets of the solver work (docs/adr/doug-0038 to doug-0041 and the 2026-11-20 addendum
 * of ADR 0120): each piece in every language the app speaks, opening where the web opens it.
 */

const source = (path: string) => Bun.file(new URL(`../../src/${path}`, import.meta.url).pathname).text();

/** The app's `t` in one language, as it loads it: the shared strings with the phone's own. */
async function appT(code: string) {
  const i18n = i18next.createInstance();
  const shared = (resources as Record<string, { translation: Record<string, unknown> }>)[code]?.translation ?? {};
  const merged = withMobileKeys({ [code]: { translation: shared } }, { [code]: FEATURES[code as never] })[code];
  await i18n.init({ lng: code, resources: { [code]: merged ?? {} }, interpolation: { escapeValue: false } });
  return i18n.t;
}

describe("proof on delivery (doug-0040)", () => {
  test("files already shown as cards and tasks as chips aren't said again; the rest behind +N", () => {
    const meta = {
      artifacts: [{ id: "f1", version: 1, title: "relatorio.pdf" }],
      proof: [
        { kind: "file", label: "relatorio.pdf", ref: "f1" },
        { kind: "image", label: "", ref: "p1" },
        { kind: "task", label: "#42", ref: "42" },
        { kind: "link", label: "", ref: "https://acme.com/post" },
        { kind: "link", label: "x", ref: "javascript:alert(1)" },
        { kind: "action", label: "Email para Ana", ref: null },
      ],
    };
    const items = proofOf(meta);
    expect(items.map((i) => i.kind)).toEqual(["image", "task", "link", "action"]);
    expect(proofLine(items)).toMatchObject({ more: 1 });
    expect(proofLine(items, true)).toMatchObject({ more: 0 });
  });

  test("each chip opens what it names: a file's screen, the task, the page; an action opens nothing", async () => {
    const line = await source("features/chat/ProofLine.tsx");
    expect(line).toContain('router.push({ pathname: "/file/[id]", params: { id: ref } })');
    expect(line).toContain('item.kind === "task" && ref');
    expect(line).toContain("router.push(`/issues/");
    expect(line).toContain("openLink(ref)");
    // Theme colors only: right in dark mode too.
    expect(line).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    // Under the files it shows, only on an agent's reply.
    const row = await source("features/chat/MessageRow.tsx");
    expect(row.indexOf("<MessageFiles files={files} />")).toBeLessThan(row.indexOf("<ProofLine message={m} />"));
    // Calm chat keeps it under the words whatever the reply's look (ADR doug-0046 addendum 2026-12-04).
    expect(row).toContain('{isAgent && (calm || workLook !== "card") ? <ProofLine message={m} /> : null}');
  });
});

describe("every language the phone speaks", () => {
  test("the new words exist in each, never falling back to English", async () => {
    const en = await appT("en");
    const keys = [
      "deliveryProof.group",
      "deliveryProof.screenshot",
      "deliveryProof.showAll",
      "actionCard.connect_app.continuing",
      "actionCard.connect_app.asked",
      "actionCard.connect_app.expired",
      "actionCard.connect_app.connector",
      "question.answerHere",
      "mobile.activity.kind.admin_ask_connector",
      "chat.body.first_task_ask",
      "taskManager.tasks_other",
      "taskManager.actions.stopAllOf",
    ];
    for (const code of LOCALE_CODES) {
      const t = await appT(code);
      for (const key of keys) {
        const value = t(key, { names: "Ana", name: "Linear", service: "Linear", count: 2, org: "Acme" });
        expect(`${code} ${key}: ${value === key ? "missing" : "ok"}`).toBe(`${code} ${key}: ok`);
        if (code !== "en" && key !== "deliveryProof.screenshot")
          expect(`${code} ${key}: ${value}`).not.toBe(
            `${code} ${key}: ${en(key, { names: "Ana", name: "Linear", service: "Linear", count: 2, org: "Acme" })}`,
          );
      }
    }
  });

  test("the right hand's first-task ask reads in the person's language, not the server's English body", async () => {
    const english = "Let's start with something real: give me a boring task you do every week.";
    const pt = serverBody(await appT("pt-BR"), english, { bodyCode: "first_task_ask" });
    expect(pt).toContain("me passa uma tarefa chata que você faz toda semana");
    const es = serverBody(await appT("es"), english, { bodyCode: "first_task_ask" });
    expect(es).not.toBe(english);
    expect(es).not.toContain("boring task");
  });
});

describe("the learned line's routine offer (ADR 0120 addendum 2026-11-20)", () => {
  // As `offerSpec` (packages/engine/src/learned-words.ts) builds it: buttons that run on the server, a note after.
  const offer = {
    parts: [
      {
        type: "actions",
        align: "start",
        when: "!_acted.yes && !_acted.skip",
        buttons: [
          { label: "Sim, criar rotina", act: "yes", primary: true },
          { label: "Agora não", act: "skip" },
        ],
      },
      { type: "note", when: "_acted.yes", text: "Rotina criada: toda segunda às 9h. Ela está em Rotinas." },
      { type: "note", when: "_acted.skip", text: "Combinado. Fica guardado para quando você pedir." },
    ],
  };
  const words = { locale: "pt-BR", thousand: "mil" };

  test("the buttons are server actions the phone's block draws, and a press leaves only its note", async () => {
    const compiled = compileBlock(parseBlockSpec(offer));
    const open = viewBlock(compiled, {}, words);
    const row = open.parts.find((p) => p.kind === "actions");
    if (row?.kind !== "actions") throw new Error("no buttons");
    expect(row.chosen).toBe(true);
    expect(row.buttons.map((b) => [b.label, b.act, b.lead])).toEqual([
      ["Sim, criar rotina", "yes", true],
      ["Agora não", "skip", false],
    ]);
    expect(open.parts.some((p) => p.kind === "note")).toBe(false);
    // The server marks the press (`_acted`) for everyone: the buttons go, its note shows.
    const after = viewBlock(compiled, { _acted: { yes: "done" } }, words);
    expect(after.parts.map((p) => p.kind)).toEqual(["note"]);
    // The phone's block presses them through `POST …/blocks/{id}/acts/{act}` (`useBlockAct`), once.
    const block = await source("features/blocks/SpecBlock.tsx");
    expect(block).toContain("const acting = useBlockAct(orgId, id);");
    expect(block).toContain("if (b.act) copy.act(b.act);");
    expect(block).toContain("(b.act !== null && copy.acting)");
  });
});
