import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { en, ptBR } from "@talos/i18n";
import i18next from "i18next";
import { voiceCreditsBody } from "../../src/features/voice/credits-words";
import { creditsHref } from "../../src/features/wallet/logic";

/**
 * Voice messages with an empty wallet on the phone (a self-hosted test of 5 December 2026): they say why, with the
 * balance, and offer to add credits where this phone adds them. The iPhone app shows the balance and sells nothing.
 */
const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8").replace(/\s+/g, " ");

const words = async (lng: "pt-BR" | "en") => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng, resources: { "pt-BR": { translation: ptBR }, en: { translation: en } } });
  return i18n.t.bind(i18n);
};

describe("voice messages waiting for credits, on the phone", () => {
  test("the reason and the balance, in words that ask for nothing", async () => {
    const body = voiceCreditsBody(await words("pt-BR"), "pt-BR", 0);
    // Zero's number is the wallet's own ("0 crédito", as its page says it).
    expect(body).toBe("O áudio precisa de crédito para virar texto. Saldo: 0 crédito.");
    expect(body).not.toMatch(/adicion|compr|recarreg/i);
    expect(voiceCreditsBody(await words("en"), "en", null)).toBe("Audio needs credits to become text.");
  });

  test("the way to add them is the one every phone button takes, which the iPhone doesn't have", () => {
    expect(creditsHref("wallet", false)).toBeNull();
    const credits = src("features/voice/useVoiceCredits.ts");
    expect(credits).toContain("const open = useOpenCredits();");
    expect(credits).toContain("add: view?.canTopUp ? open : null");
    expect(src("features/chat/useLiveVoiceButton.ts")).toContain("const credits = useVoiceCredits();");
    expect(src("features/shortcuts/TalkScreen.tsx")).toContain(
      '"dictate-off": [...(addCredits ? [{ label: t("wallet.add"), run: addCredits }] : []), toWrite]',
    );
  });
});
