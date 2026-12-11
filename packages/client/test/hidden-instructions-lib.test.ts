import { describe, expect, test } from "bun:test";
import { resources } from "@talos/i18n";
import { LOCALE_CODES } from "@talos/i18n/locale";
import type { TFunction } from "i18next";
import i18next from "i18next";
import { hiddenInstructionsLine, hiddenSitesOf } from "../src/lib/hidden-instructions";

/** Pages that hid instructions for AI agents (ADR 0117, addendum): the line under an agent's reply. */
const lang = (lng: string): TFunction => {
  const instance = i18next.createInstance();
  void instance.init({ lng, fallbackLng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });
  return instance.t;
};

describe("hiddenSitesOf", () => {
  test("hosts only, each once, at most five", () => {
    expect(hiddenSitesOf({ hiddenInstructions: ["a.com", "a.com", "b.com/x?y=1", "<script>", 4, "c.org"] })).toEqual([
      "a.com",
      "c.org",
    ]);
    expect(hiddenSitesOf({ hiddenInstructions: Array.from({ length: 8 }, (_, i) => `s${i}.com`) })).toHaveLength(5);
    expect(hiddenSitesOf({ hiddenInstructions: "a.com" })).toEqual([]);
    expect(hiddenSitesOf(null)).toEqual([]);
  });
});

describe("hiddenInstructionsLine", () => {
  test("one site or several, in the reader's language", () => {
    const one = { hiddenInstructions: ["exemplo.com"] };
    const two = { hiddenInstructions: ["exemplo.com", "outro.com"] };
    expect(hiddenInstructionsLine(lang("pt-BR"), one)).toBe(
      "exemplo.com tinha instruções ocultas para agentes de IA. Elas foram ignoradas.",
    );
    expect(hiddenInstructionsLine(lang("pt-BR"), two)).toBe(
      "exemplo.com e outro.com tinham instruções ocultas para agentes de IA. Elas foram ignoradas.",
    );
    expect(hiddenInstructionsLine(lang("en"), two)).toBe(
      "exemplo.com and outro.com had hidden instructions for AI agents. They were ignored.",
    );
    expect(hiddenInstructionsLine(lang("en"), {})).toBeNull();
  });

  test("every language names the sites", () => {
    for (const code of LOCALE_CODES) {
      for (const sites of [["exemplo.com"], ["exemplo.com", "outro.com"]]) {
        const line = hiddenInstructionsLine(lang(code), { hiddenInstructions: sites }) ?? "";
        expect({ code, named: sites.every((s) => line.includes(s)), left: line.includes("{{") }).toEqual({
          code,
          named: true,
          left: false,
        });
      }
    }
  });
});
